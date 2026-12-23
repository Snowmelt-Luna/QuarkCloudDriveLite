//! 无账号端到端验收：登录 → 文件管理 → 上传（含分片/秒传）→ 下载（含断点续传）。

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use quark_core::TransferEngine;
use quark_protocol::{ClientConfig, QrPoll, QuarkClient};
use quark_store::{Store, TransferState};
use quark_testkit::{FakeConfig, FakeServer, TEST_COOKIE};
use sha2::{Digest, Sha256};

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("qdr-e2e-{tag}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn path(&self) -> &PathBuf {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn client_for(server: &FakeServer, cookie: Option<&str>) -> QuarkClient {
    QuarkClient::new(ClientConfig::local(&server.base_url()), cookie).unwrap()
}

async fn wait_terminal(store: &Store, id: &str) -> TransferState {
    for _ in 0..500 {
        let task = store.get_task(id).unwrap().unwrap();
        if task.state.is_terminal() {
            return task.state;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let task = store.get_task(id).unwrap().unwrap();
    panic!("等待任务超时: {:?} err={:?}", task.state, task.error);
}

fn sha256_hex(data: &[u8]) -> String {
    hex_encode(&Sha256::digest(data))
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[tokio::test]
async fn qr_login_exchanges_cookie_and_lists_member() {
    let server = FakeServer::start().await.unwrap();
    let client = client_for(&server, None);

    let token = client.qr_token().await.unwrap();
    assert_eq!(token, "qr_test_token");
    assert_eq!(client.qr_poll(&token).await.unwrap(), QrPoll::Waiting);

    server.state.lock().unwrap().qr_ready = true;
    let poll = client.qr_poll(&token).await.unwrap();
    let QrPoll::Confirmed { service_ticket } = poll else {
        panic!("应已确认登录: {poll:?}");
    };
    let session = client.exchange_ticket(&service_ticket).await.unwrap();
    assert!(session.cookies.iter().any(|(k, v)| k == "__pus" && v == "test-session"));
    assert!(session.cookies.iter().any(|(k, _)| k == "__puus"));
    assert_eq!(session.account.unwrap().nickname, "测试用户");

    // 换到 Cookie 后业务接口可用
    let member = client.member().await.unwrap();
    assert_eq!(member.member_type, "NORMAL");
    assert_eq!(member.capacity, 1_073_741_824);
    let account = client.account_info().await.unwrap();
    assert_eq!(account.nickname, "测试用户");
}

#[tokio::test]
async fn business_api_requires_login() {
    let server = FakeServer::start().await.unwrap();
    let anonymous = client_for(&server, None);
    let err = anonymous.member().await.unwrap_err();
    match err {
        quark_protocol::ProtocolError::Unauthorized { code, .. } => {
            assert_eq!(code, 31001);
            assert!(err.is_auth_expired());
        }
        other => panic!("应返回鉴权错误: {other:?}"),
    }
}

#[tokio::test]
async fn folder_create_rename_list_delete() {
    let server = FakeServer::start().await.unwrap();
    let client = client_for(&server, Some(TEST_COOKIE));

    let fid = client.create_folder("0", "工作资料").await.unwrap();
    let page = client.list_dir("0", 1, 50).await.unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].file_name, "工作资料");
    assert!(page.items[0].is_dir());

    client.rename(&fid, "工作资料-2026").await.unwrap();
    let page = client.list_dir("0", 1, 50).await.unwrap();
    assert_eq!(page.items[0].file_name, "工作资料-2026");

    client.delete(&[fid.clone()]).await.unwrap();
    let page = client.list_dir("0", 1, 50).await.unwrap();
    assert!(page.items.is_empty());
}

#[tokio::test]
async fn upload_roundtrip_and_download_resume() {
    let server = FakeServer::start_with(FakeConfig { part_size: 16 }).await.unwrap();
    let dir = TempDir::new("roundtrip");
    let src_path = dir.path().join("报告.bin");
    // 50 字节 → 4 个分片（16/16/16/2）
    let content: Vec<u8> = (0..50u8).map(|i| i.wrapping_mul(7).wrapping_add(3)).collect();
    std::fs::write(&src_path, &content).unwrap();

    let client = Arc::new(client_for(&server, Some(TEST_COOKIE)));
    let store = Arc::new(Store::open_in_memory().unwrap());
    let engine = TransferEngine::new(client.clone(), store.clone());

    let task = engine.enqueue_upload(&src_path, "0", None).await.unwrap();
    assert_eq!(wait_terminal(&store, &task.id).await, TransferState::Done);
    let done = store.get_task(&task.id).unwrap().unwrap();
    assert_eq!(done.transferred, 50);
    assert!(done.fid.is_some());
    let remote_fid = done.fid.unwrap();

    // 服务端确实收到 4 个分片
    {
        let st = server.state.lock().unwrap();
        assert_eq!(st.files.len(), 1);
        let file = st.files.get(&remote_fid).unwrap();
        assert_eq!(file.content, content);
        assert_eq!(st.uploads.len(), 1);
        let upload = st.uploads.values().next().unwrap();
        assert_eq!(upload.parts.len(), 4);
    }

    // 下载到新目录
    let download_dir = dir.path().join("out");
    let dl = engine
        .enqueue_download(&remote_fid, "报告.bin", 50, "0", &download_dir, None, None)
        .await
        .unwrap();
    let dl_state = wait_terminal(&store, &dl.id).await;
    let dl_task = store.get_task(&dl.id).unwrap().unwrap();
    assert_eq!(dl_state, TransferState::Done, "下载失败: {:?}", dl_task.error);
    let dest = download_dir.join("报告.bin");
    let got = std::fs::read(&dest).unwrap();
    assert_eq!(sha256_hex(&got), sha256_hex(&content));
    let dl_done = store.get_task(&dl.id).unwrap().unwrap();
    assert_eq!(dl_done.transferred, 50);

    // 断点续传：预先放好前 20 字节，引擎应从 20 开始 Range 续传并得到完整文件
    let resume_dir = dir.path().join("resume");
    std::fs::create_dir_all(&resume_dir).unwrap();
    let resume_path = resume_dir.join("报告.bin");
    std::fs::write(&resume_path, &content[..20]).unwrap();
    let dl2 = engine
        .enqueue_download(&remote_fid, "报告.bin", 50, "0", &resume_dir, None, None)
        .await
        .unwrap();
    assert_eq!(wait_terminal(&store, &dl2.id).await, TransferState::Done);
    let got2 = std::fs::read(&resume_path).unwrap();
    assert_eq!(got2, content);
}

#[tokio::test]
async fn rapid_upload_skips_parts() {
    let server = FakeServer::start().await.unwrap();
    let dir = TempDir::new("rapid");
    let src_path = dir.path().join("已存在.txt");
    std::fs::write(&src_path, b"hello world").unwrap();
    let digest = quark_core::hash_file(&src_path).unwrap();
    server.state.lock().unwrap().rapid_md5s.insert(digest.md5.clone());

    let client = Arc::new(client_for(&server, Some(TEST_COOKIE)));
    let store = Arc::new(Store::open_in_memory().unwrap());
    let engine = TransferEngine::new(client.clone(), store.clone());

    let task = engine.enqueue_upload(&src_path, "0", None).await.unwrap();
    assert_eq!(wait_terminal(&store, &task.id).await, TransferState::Done);
    let done = store.get_task(&task.id).unwrap().unwrap();
    assert!(done.fid.is_some());
    let st = server.state.lock().unwrap();
    assert!(
        st.uploads.values().all(|u| u.parts.is_empty()),
        "秒传不应上传任何分片"
    );
    assert_eq!(st.files.len(), 1);
    assert_eq!(
        st.files.values().next().unwrap().fid,
        done.fid.clone().unwrap()
    );
}

/// 多连接 Range 并行下载：大文件走分片并发拉取并合并，内容与上传源一致。
#[tokio::test]
async fn large_download_uses_multi_connection_ranges() {
    let server = FakeServer::start().await.unwrap();
    let client = Arc::new(client_for(&server, Some(TEST_COOKIE)));
    let store = Arc::new(Store::open_in_memory().unwrap());
    let engine = TransferEngine::new(client, store.clone());
    engine.set_download_connections(3);

    // 生成 1.3 MiB 可校验内容（超过多连接阈值）
    let tmp = TempDir::new("parallel");
    let src_dir = tmp.path().join("src");
    let out_dir = tmp.path().join("out");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::create_dir_all(&out_dir).unwrap();
    let mut data = Vec::with_capacity(1_300_000);
    for i in 0..1_300_000u32 {
        data.push(((i * 31 + 7) % 251) as u8);
    }
    let src = src_dir.join("big.bin");
    std::fs::write(&src, &data).unwrap();

    let up = engine.enqueue_upload(&src, "0", None).await.unwrap();
    assert_eq!(wait_terminal(&store, &up.id).await, TransferState::Done);
    let fid = server.state.lock().unwrap().files.values().next().unwrap().fid.clone();

    let dl = engine
        .enqueue_download(&fid, "big.bin", data.len() as u64, "0", &out_dir, None, None)
        .await
        .unwrap();
    assert_eq!(wait_terminal(&store, &dl.id).await, TransferState::Done);

    let got = std::fs::read(out_dir.join("big.bin")).unwrap();
    assert_eq!(got.len(), data.len());
    assert_eq!(sha256_hex(&got), sha256_hex(&data), "并行分片下载内容需与源一致");
    assert!(!out_dir.join("big.bin.qdrpart").exists(), "临时分片文件应已清理");
    assert!(
        !out_dir.join("big.bin.qdrpart.state").exists(),
        "并行下载状态文件应已清理"
    );
}

/// 并行下载暂停后恢复：保留已完成分片并从断点继续，而不是从头重下。
#[tokio::test]
async fn parallel_download_pause_and_resume_keeps_progress() {
    let server = FakeServer::start().await.unwrap();
    let client = Arc::new(client_for(&server, Some(TEST_COOKIE)));
    let store = Arc::new(Store::open_in_memory().unwrap());
    let engine = TransferEngine::new(client, store.clone());
    engine.set_download_connections(3);

    // 生成 2 MiB 内容（超过多连接阈值），通过上传写入假网盘
    let tmp = TempDir::new("resume-parallel");
    let src_dir = tmp.path().join("src");
    let out_dir = tmp.path().join("out");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::create_dir_all(&out_dir).unwrap();
    let size = 2 * 1024 * 1024usize;
    let mut data = Vec::with_capacity(size);
    for i in 0..size as u32 {
        data.push(((i * 17 + 5) % 251) as u8);
    }
    let src = src_dir.join("resume.bin");
    std::fs::write(&src, &data).unwrap();
    let up = engine.enqueue_upload(&src, "0", None).await.unwrap();
    assert_eq!(wait_terminal(&store, &up.id).await, TransferState::Done);
    let fid = server
        .state
        .lock()
        .unwrap()
        .files
        .values()
        .next()
        .unwrap()
        .fid
        .clone();

    // 限速让下载持续足够久，以便中途暂停
    engine.set_rate_limit_bps(128 * 1024);
    let dl = engine
        .enqueue_download(&fid, "resume.bin", data.len() as u64, "0", &out_dir, None, None)
        .await
        .unwrap();

    // 等有了一定进度再暂停
    let mut progressed = false;
    for _ in 0..400 {
        let t = store.get_task(&dl.id).unwrap().unwrap();
        if t.transferred >= 64 * 1024 {
            progressed = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(progressed, "暂停前应已产生进度");
    engine.pause_task(&dl.id).await.unwrap();

    // 等待暂停落稳，并确认状态文件保留了非零进度、临时分片文件未被删除
    let part_path = out_dir.join("resume.bin.qdrpart");
    let state_path = out_dir.join("resume.bin.qdrpart.state");
    let mut saved_done = 0u64;
    for _ in 0..500 {
        let t = store.get_task(&dl.id).unwrap().unwrap();
        if t.state == TransferState::Paused {
            if let Ok(raw) = std::fs::read(&state_path) {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&raw) {
                    let sum: u64 = v["done"]
                        .as_array()
                        .map(|a| a.iter().filter_map(|x| x.as_u64()).sum())
                        .unwrap_or(0);
                    if sum > 0 {
                        saved_done = sum;
                        break;
                    }
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(saved_done > 0, "暂停后应保留分片进度状态文件");
    assert!(part_path.exists(), "暂停后应保留 .qdrpart 临时文件");
    assert!(
        !out_dir.join("resume.bin").exists(),
        "暂停时不应产出半成品目标文件"
    );

    // 解除限速后恢复：应从断点继续并完成
    engine.set_rate_limit_bps(0);
    engine.resume_task(&dl.id).await.unwrap();
    assert_eq!(wait_terminal(&store, &dl.id).await, TransferState::Done);
    let got = std::fs::read(out_dir.join("resume.bin")).unwrap();
    assert_eq!(sha256_hex(&got), sha256_hex(&data), "恢复下载内容需与源一致");
    assert!(
        !part_path.exists() && !state_path.exists(),
        "完成后应清理临时文件与状态文件"
    );
}

/// 扩展文件管理契约：全盘搜索、移动、复制、回收站列表/恢复/彻底删除。
#[tokio::test]
async fn search_move_copy_and_recycle_contract() {
    let server = FakeServer::start_with(FakeConfig { part_size: 16 }).await.unwrap();
    let client = client_for(&server, Some(TEST_COOKIE));
    let store = Arc::new(Store::open_in_memory().unwrap());
    let engine = TransferEngine::new(Arc::new(client_for(&server, Some(TEST_COOKIE))), store.clone());

    let dir_a = client.create_folder("0", "目录A").await.unwrap();
    let dir_b = client.create_folder("0", "目录B").await.unwrap();

    let tmp = TempDir::new("mgmt");
    let src = tmp.path().join("搜索目标.txt");
    std::fs::write(&src, b"quark lite contract test").unwrap();
    let up = engine.enqueue_upload(&src, &dir_a, None).await.unwrap();
    assert_eq!(wait_terminal(&store, &up.id).await, TransferState::Done);
    let file_fid = server.state.lock().unwrap().files.values().next().unwrap().fid.clone();

    // 全盘搜索命中文件名
    let found = client.search_files("搜索目标", 1, 20).await.unwrap();
    assert_eq!(found.total, 1);
    assert_eq!(found.items[0].fid, file_fid);
    assert_eq!(found.items[0].file_name, "搜索目标.txt");

    // 移动到目录B
    client.move_files(&[file_fid.clone()], &dir_b).await.unwrap();
    assert!(client.list_dir(&dir_a, 1, 50).await.unwrap().items.is_empty());
    let b_items = client.list_dir(&dir_b, 1, 50).await.unwrap().items;
    assert_eq!(b_items.len(), 1);
    assert_eq!(b_items[0].fid, file_fid);

    // 复制回目录A（假服务生成副本条目）
    client.copy_files(&[file_fid.clone()], &dir_a).await.unwrap();
    let a_items = client.list_dir(&dir_a, 1, 50).await.unwrap().items;
    assert_eq!(a_items.len(), 1);
    assert!(a_items[0].file_name.contains("副本"));

    // 删除后进入回收站，可恢复、可彻底删除
    client.delete(&[file_fid.clone()]).await.unwrap();
    let recycle = client.list_recycle(1, 50).await.unwrap();
    assert!(recycle.total >= 1);
    let rec = recycle
        .items
        .iter()
        .find(|i| i.fid == file_fid)
        .expect("回收站应包含被删除文件");
    let record_id = rec.record_id.clone().expect("回收站条目应有 record_id");
    assert!(rec.move_recycle_at.is_some());

    client.recycle_restore(&[record_id.clone()]).await.unwrap();
    let b_items = client.list_dir(&dir_b, 1, 50).await.unwrap().items;
    assert!(b_items.iter().any(|i| i.fid == file_fid), "恢复后应回到原目录");

    let page = client.list_recycle(1, 50).await.unwrap();
    assert!(page.items.iter().all(|i| i.record_id.as_deref() != Some(record_id.as_str())));

    client.recycle_remove(&[record_id]).await.unwrap();
    let page = client.list_recycle(1, 50).await.unwrap();
    assert_eq!(page.total, 0);
}

/// 下载完整性校验：正确 MD5/SHA1 通过；错误校验值使任务失败并清理坏文件。
#[tokio::test]
async fn download_checksum_verification() {
    use md5::{Digest, Md5};
    use sha1::Sha1;

    let server = FakeServer::start().await.unwrap();
    let client = Arc::new(client_for(&server, Some(TEST_COOKIE)));
    let store = Arc::new(Store::open_in_memory().unwrap());
    let engine = TransferEngine::new(client, store.clone());

    let tmp = TempDir::new("checksum");
    let src = tmp.path().join("源.bin");
    let content = b"quark cloud drive lite checksum contract".to_vec();
    std::fs::write(&src, &content).unwrap();
    let up = engine.enqueue_upload(&src, "0", None).await.unwrap();
    assert_eq!(wait_terminal(&store, &up.id).await, TransferState::Done);
    let fid = server.state.lock().unwrap().files.values().next().unwrap().fid.clone();
    let good_md5 = hex::encode(Md5::digest(&content));
    let good_sha1 = hex::encode(Sha1::digest(&content));

    let ok_dir = tmp.path().join("ok");
    std::fs::create_dir_all(&ok_dir).unwrap();
    let ok_task = engine
        .enqueue_download(
            &fid,
            "源.bin",
            content.len() as u64,
            "0",
            &ok_dir,
            Some(&good_md5),
            Some(&good_sha1),
        )
        .await
        .unwrap();
    assert_eq!(wait_terminal(&store, &ok_task.id).await, TransferState::Done);
    assert_eq!(std::fs::read(ok_dir.join("源.bin")).unwrap(), content);

    let bad_dir = tmp.path().join("bad");
    std::fs::create_dir_all(&bad_dir).unwrap();
    let bad_task = engine
        .enqueue_download(
            &fid,
            "源.bin",
            content.len() as u64,
            "0",
            &bad_dir,
            Some(&good_md5),
            Some("0000000000000000000000000000000000000000"),
        )
        .await
        .unwrap();
    assert_eq!(wait_terminal(&store, &bad_task.id).await, TransferState::Failed);
    let failed = store.get_task(&bad_task.id).unwrap().unwrap();
    assert!(
        failed.error.as_deref().unwrap_or_default().contains("SHA1"),
        "期望 SHA1 校验失败，实际 state={:?} error={:?}",
        failed.state,
        failed.error
    );
    assert!(!bad_dir.join("源.bin").exists(), "校验失败应删除损坏文件");
}

//! 传输引擎：上传/下载任务的入队、执行、暂停、恢复、取消与进度事件。
//!
//! 设计要点：
//! - 任务元数据全部落 SQLite（[`quark_store::Store`]），重启后由上层调用
//!   [`TransferEngine::recover_interrupted`] 恢复；
//! - 下载按"本地文件已有长度"做断点续传，直链失效自动重新获取并继续 Range；
//! - 上传先算 MD5/SHA1 → 预检秒传 → 分片直传（分片级重试）→ 完成合并；
//! - 所有对外状态变化通过 `broadcast` 事件推给 UI/CLI 订阅者。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use futures_util::StreamExt;
use md5::{Digest, Md5};
use quark_protocol::{ProtocolError, QuarkClient, UploadPrepared};
use quark_store::{Store, TransferKind, TransferState, TransferTask};
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::{broadcast, Mutex};
use tokio_util::sync::CancellationToken;

use crate::error::{CoreError, Result};
use crate::hash::hash_file_async;

const DEFAULT_MAX_RETRIES: u32 = 3;
const RETRY_BASE_DELAY_MS: u64 = 300;
/// 多连接下载的最小文件尺寸：小于该值走单连接（避免大量小文件产生多余 Range 请求）。
const PARALLEL_MIN_SIZE: u64 = 1024 * 1024;
/// 默认单文件并行连接数：实测服务端单连接限速 ~0.5 MB/s，多连接线性叠加，
/// 默认 8 连接可让 SVIP/普通账号都明显提速；上限 16。
const DEFAULT_CONNECTIONS: u32 = 8;
const MAX_CONNECTIONS: u32 = 16;
const DEFAULT_MAX_TASKS: u32 = 2;

/// 引擎运行参数（可在设置页调整，进程内生效）。
#[derive(Debug, Clone)]
pub struct EngineSettings {
    /// 单文件并行下载连接数（1–8，默认 3）
    pub connections: u32,
    /// 全局限速（字节/秒，0 = 不限速）
    pub rate_limit_bps: u64,
    /// 同时执行的传输任务数上限（1–8，默认 2）
    pub max_tasks: u32,
}

/// 传输引擎推送给订阅者的事件。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TransferEvent {
    Progress {
        task_id: String,
        transferred: u64,
        total_size: u64,
    },
    StateChanged {
        task_id: String,
        state: TransferState,
        error: Option<String>,
    },
}

/// 传输引擎。通过 [`TransferEngine::new`] 获得 `Arc<Self>`。
pub struct TransferEngine {
    client: Arc<QuarkClient>,
    store: Arc<Store>,
    events: broadcast::Sender<TransferEvent>,
    controls: Mutex<HashMap<String, CancellationToken>>,
    max_retries: u32,
    settings: std::sync::RwLock<EngineSettings>,
    /// 串行化调度决策，避免并发入队时超发任务
    schedule_lock: Mutex<()>,
}

impl TransferEngine {
    pub fn new(client: Arc<QuarkClient>, store: Arc<Store>) -> Arc<Self> {
        let (events, _) = broadcast::channel(512);
        Arc::new(Self {
            client,
            store,
            events,
            controls: Mutex::new(HashMap::new()),
            max_retries: DEFAULT_MAX_RETRIES,
            settings: std::sync::RwLock::new(EngineSettings {
                connections: DEFAULT_CONNECTIONS,
                rate_limit_bps: 0,
                max_tasks: DEFAULT_MAX_TASKS,
            }),
            schedule_lock: Mutex::new(()),
        })
    }

    /// 当前引擎运行参数。
    pub fn settings(&self) -> EngineSettings {
        self.settings.read().unwrap().clone()
    }

    /// 设置单文件并行下载连接数（夹在 1–16）。
    pub fn set_download_connections(&self, n: u32) {
        self.settings.write().unwrap().connections = n.clamp(1, MAX_CONNECTIONS);
    }

    /// 设置全局限速（字节/秒，0 表示不限速）。
    pub fn set_rate_limit_bps(&self, bps: u64) {
        self.settings.write().unwrap().rate_limit_bps = bps;
    }

    /// 设置同时执行的传输任务数上限（夹在 1–8）。
    pub fn set_max_tasks(&self, n: u32) {
        self.settings.write().unwrap().max_tasks = n.clamp(1, 8);
    }

    /// 订阅进度/状态事件。
    pub fn subscribe(&self) -> broadcast::Receiver<TransferEvent> {
        self.events.subscribe()
    }

    pub fn store(&self) -> &Arc<Store> {
        &self.store
    }

    pub fn client(&self) -> &Arc<QuarkClient> {
        &self.client
    }

    fn emit(&self, ev: TransferEvent) {
        // 没有订阅者时忽略发送失败
        let _ = self.events.send(ev);
    }

    fn set_state(&self, task_id: &str, state: TransferState, error: Option<&str>) -> Result<()> {
        self.store.update_task_state(task_id, state, error)?;
        self.emit(TransferEvent::StateChanged {
            task_id: task_id.to_string(),
            state,
            error: error.map(str::to_string),
        });
        Ok(())
    }

    // ---------- 入队 ----------

    /// 入队一个下载任务并开始执行，返回已落库的任务。
    /// `expected_md5` / `expected_sha1` 为云端条目提供的校验值，下载完成后流式核验。
    #[allow(clippy::too_many_arguments)]
    pub async fn enqueue_download(
        self: &Arc<Self>,
        fid: &str,
        file_name: &str,
        size: u64,
        parent_fid: &str,
        dest_dir: &Path,
        expected_md5: Option<&str>,
        expected_sha1: Option<&str>,
    ) -> Result<TransferTask> {
        let safe_name = sanitize_file_name(file_name);
        let dest = dest_dir.join(&safe_name);
        let mut task = TransferTask::new(
            TransferKind::Download,
            Some(fid.to_string()),
            &safe_name,
            dest.to_string_lossy().to_string(),
            parent_fid,
            size,
        );
        let md5 = expected_md5.map(str::trim).filter(|s| !s.is_empty());
        let sha1 = expected_sha1.map(str::trim).filter(|s| !s.is_empty());
        if md5.is_some() || sha1.is_some() {
            let extra = serde_json::json!({ "md5": md5, "sha1": sha1 }).to_string();
            task.extra = Some(extra.clone());
        }
        self.store.insert_task(&task)?;
        self.emit(TransferEvent::StateChanged {
            task_id: task.id.clone(),
            state: TransferState::Queued,
            error: None,
        });
        self.start_task(&task.id).await?;
        Ok(task)
    }

    /// 入队一个上传任务并开始执行。
    pub async fn enqueue_upload(
        self: &Arc<Self>,
        src: &Path,
        parent_fid: &str,
        remote_name: Option<&str>,
    ) -> Result<TransferTask> {
        let meta = tokio::fs::metadata(src).await?;
        if !meta.is_file() {
            return Err(CoreError::InvalidArgument(format!(
                "仅支持上传单个文件: {}",
                src.display()
            )));
        }
        let local_name = src
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .ok_or_else(|| CoreError::InvalidArgument("无效的本地文件路径".to_string()))?;
        let file_name = remote_name.unwrap_or(&local_name).to_string();
        let task = TransferTask::new(
            TransferKind::Upload,
            None,
            file_name,
            src.to_string_lossy().to_string(),
            parent_fid,
            meta.len(),
        );
        self.store.insert_task(&task)?;
        self.emit(TransferEvent::StateChanged {
            task_id: task.id.clone(),
            state: TransferState::Queued,
            error: None,
        });
        self.start_task(&task.id).await?;
        Ok(task)
    }

    // ---------- 控制 ----------

    /// 把任务加入队列并尝试调度（受最大同时任务数限制；已在运行则幂等返回）。
    pub async fn start_task(self: &Arc<Self>, task_id: &str) -> Result<()> {
        let task = self
            .store
            .get_task(task_id)?
            .ok_or_else(|| CoreError::TaskNotFound(task_id.to_string()))?;
        if task.state == TransferState::Done {
            return Ok(());
        }
        if self.controls.lock().await.contains_key(task_id) {
            return Ok(());
        }
        if task.state != TransferState::Queued {
            self.set_state(task_id, TransferState::Queued, None)?;
        }
        self.schedule().await;
        Ok(())
    }

    /// 调度器：在并发上限内按入队顺序拉起 `queued` 任务；任务结束/暂停后由回调再次触发。
    ///
    /// 返回装箱 Future 是为了打断 spawn → schedule → spawn 的异步递归类型。
    pub fn schedule(self: &Arc<Self>) -> futures_util::future::BoxFuture<'static, ()> {
        let engine = Arc::clone(self);
        Box::pin(async move {
            let _guard = engine.schedule_lock.lock().await;
            let max = engine.settings().max_tasks.max(1) as usize;
            loop {
                if engine.controls.lock().await.len() >= max {
                    break;
                }
                let queued = match engine.store.tasks_in_states(&[TransferState::Queued]) {
                    Ok(mut list) => {
                        list.sort_by(|a, b| {
                            a.created_at
                                .cmp(&b.created_at)
                                .then_with(|| a.id.cmp(&b.id))
                        });
                        list
                    }
                    Err(_) => break,
                };
                let Some(task) = queued.into_iter().next() else {
                    break;
                };
                let token = CancellationToken::new();
                {
                    let mut controls = engine.controls.lock().await;
                    if controls.len() >= max {
                        break;
                    }
                    if controls.contains_key(&task.id) {
                        // 异常状态下已在运行，直接中止本轮调度避免死循环
                        break;
                    }
                    controls.insert(task.id.clone(), token.clone());
                }
                if engine
                    .set_state(&task.id, TransferState::Running, None)
                    .is_err()
                {
                    engine.controls.lock().await.remove(&task.id);
                    break;
                }

                let runner = Arc::clone(&engine);
                let id = task.id.clone();
                tokio::spawn(async move {
                    let result = runner.run_task(&task, token.clone()).await;
                    runner.controls.lock().await.remove(&id);
                    match result {
                        Ok(()) => {
                            let total = runner
                                .store
                                .get_task(&id)
                                .ok()
                                .flatten()
                                .map(|t| t.total_size)
                                .unwrap_or(task.total_size);
                            let _ = runner.store.update_task_progress(&id, total, total);
                            let _ = runner.set_state(&id, TransferState::Done, None);
                        }
                        Err(CoreError::Cancelled) => {
                            // pause/cancel 已经写好目标状态；若仍是 running（例如内部取消），按暂停处理
                            if let Ok(Some(current)) = runner.store.get_task(&id) {
                                if current.state == TransferState::Running {
                                    let _ = runner.set_state(&id, TransferState::Paused, None);
                                }
                            }
                        }
                        Err(err) => {
                            let _ =
                                runner.set_state(&id, TransferState::Failed, Some(&err.to_string()));
                        }
                    }
                    // 腾出并发槽位后继续拉起队列中的后续任务
                    runner.schedule().await;
                });
            }
        })
    }

    /// 暂停：落库为 paused 并中断当前 IO；下次 `resume_task` 从断点继续。
    pub async fn pause_task(&self, task_id: &str) -> Result<()> {
        self.set_state(task_id, TransferState::Paused, None)?;
        if let Some(tok) = self.controls.lock().await.get(task_id) {
            tok.cancel();
        }
        Ok(())
    }

    /// 取消：终止任务；已下载的分片文件保留，上传已传分片不清理。
    pub async fn cancel_task(&self, task_id: &str) -> Result<()> {
        self.set_state(task_id, TransferState::Cancelled, None)?;
        if let Some(tok) = self.controls.lock().await.get(task_id) {
            tok.cancel();
        }
        Ok(())
    }

    /// 从暂停/失败/取消状态恢复（重新进入队列，受并发上限约束）。
    pub async fn resume_task(self: &Arc<Self>, task_id: &str) -> Result<()> {
        let task = self
            .store
            .get_task(task_id)?
            .ok_or_else(|| CoreError::TaskNotFound(task_id.to_string()))?;
        if matches!(task.state, TransferState::Running | TransferState::Done) {
            return Ok(());
        }
        self.start_task(task_id).await
    }

    /// 暂停所有排队/运行中的任务。
    pub async fn pause_all(&self) -> Result<usize> {
        let mut n = 0usize;
        for state in [TransferState::Running, TransferState::Queued] {
            for task in self.store.tasks_in_states(&[state])? {
                let _ = self.pause_task(&task.id).await;
                n += 1;
            }
        }
        Ok(n)
    }

    /// 恢复所有暂停/失败/取消的任务（按队列并发上限执行）。
    pub async fn resume_all(self: &Arc<Self>) -> Result<usize> {
        let mut n = 0usize;
        for state in [
            TransferState::Paused,
            TransferState::Failed,
            TransferState::Cancelled,
        ] {
            for task in self.store.tasks_in_states(&[state])? {
                if self.start_task(&task.id).await.is_ok() {
                    n += 1;
                }
            }
        }
        Ok(n)
    }

    /// 进程启动时调用：把残留的 running 任务重置为 paused，并自动恢复它们（按队列并发上限）。
    pub async fn recover_interrupted(self: &Arc<Self>) -> Result<usize> {
        let n = self.store.reset_running_to_paused()?;
        let paused = self.store.tasks_in_states(&[TransferState::Paused])?;
        for task in &paused {
            let _ = self.start_task(&task.id).await;
        }
        Ok(n)
    }

    /// 退出前优雅暂停：暂停全部运行/排队任务，并等待工作线程退出（落盘断点状态）最多 `timeout`。
    /// 返回被暂停的任务数。
    pub async fn pause_all_and_wait(&self, timeout: Duration) -> usize {
        let n = self.pause_all().await.unwrap_or(0);
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if self.controls.lock().await.is_empty() {
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        n
    }

    // ---------- 执行 ----------

    async fn run_task(&self, task: &TransferTask, token: CancellationToken) -> Result<()> {
        match task.kind {
            TransferKind::Download => self.run_download(task, token).await,
            TransferKind::Upload => self.run_upload(task, token).await,
        }
    }

    async fn run_download(&self, task: &TransferTask, token: CancellationToken) -> Result<()> {
        let fid = task
            .fid
            .clone()
            .ok_or_else(|| CoreError::InvalidArgument("下载任务缺少 fid".to_string()))?;
        let dest = PathBuf::from(&task.local_path);
        if let Some(parent) = dest.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }

        let first_entry = self.client.download_info(&fid).await?;
        let total = if task.total_size > 0 {
            task.total_size
        } else {
            first_entry.size
        };

        // 断点：以本地文件已有长度为起点
        let mut offset = tokio::fs::metadata(&dest).await.map(|m| m.len()).unwrap_or(0);
        if total > 0 && offset > total {
            tokio::fs::remove_file(&dest).await?;
            offset = 0;
        }
        if total > 0 && offset == total {
            self.verify_download(task, &dest).await?;
            self.store.update_task_progress(&task.id, offset, total)?;
            self.emit(TransferEvent::Progress {
                task_id: task.id.clone(),
                transferred: offset,
                total_size: total,
            });
            return Ok(());
        }

        // 大文件且本地无历史分片：走多连接 Range 并行下载（M3 增强）；
        // 若存在上次暂停/中断留下且校验匹配的 `.qdrpart` + 状态文件，即使当前连接数为 1 也续跑并行路径
        let cfg = self.settings();
        let (parallel_part, parallel_state) = part_paths(&dest);
        let can_resume_parallel = offset == 0
            && total >= PARALLEL_MIN_SIZE
            && tokio::fs::metadata(&parallel_part)
                .await
                .map(|m| m.len() == total)
                .unwrap_or(false)
            && PartState::load(&parallel_state, total, parallel_chunk_size(total)).is_some();
        if offset == 0 && total >= PARALLEL_MIN_SIZE && (cfg.connections > 1 || can_resume_parallel) {
            self.run_download_parallel(task, &fid, total, &dest, cfg.connections.max(1), &token)
                .await?;
            if let Err(err) = self.verify_download(task, &dest).await {
                let _ = tokio::fs::remove_file(&parallel_part).await;
                let _ = tokio::fs::remove_file(&parallel_state).await;
                return Err(err);
            }
            return Ok(());
        }

        // 走单连接前清理残留的并行临时文件与状态，避免孤儿文件
        let _ = tokio::fs::remove_file(&parallel_part).await;
        let _ = tokio::fs::remove_file(&parallel_state).await;

        let max_attempts = self.max_retries.max(1);
        let mut entry = first_entry;
        let mut last_saved = offset;
        let mut last_progress_at = std::time::Instant::now();
        for attempt in 1..=max_attempts {
            if token.is_cancelled() {
                return Err(CoreError::Cancelled);
            }
            if attempt > 1 {
                // 直链过期/连接中断后重新获取直链
                tokio::time::sleep(Duration::from_millis(
                    RETRY_BASE_DELAY_MS * attempt as u64,
                ))
                .await;
                entry = self.client.download_info(&fid).await?;
            }
            let range_start = if offset > 0 { Some(offset) } else { None };
            let resp = self.client.fetch_download(&entry, range_start).await?;
            let mut file = tokio::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&dest)
                .await?;
            let mut stream = resp.bytes_stream();

            let mut interrupted: Option<CoreError> = None;
            loop {
                if token.is_cancelled() {
                    return Err(CoreError::Cancelled);
                }
                match stream.next().await {
                    None => break,
                    Some(Err(e)) => {
                        interrupted = Some(CoreError::Protocol(ProtocolError::from(e)));
                        break;
                    }
                    Some(Ok(chunk)) => {
                        file.write_all(&chunk).await?;
                        offset += chunk.len() as u64;
                        // 进度写库与事件推送节流：每 512 KB 或 250ms 一次，避免每个网络 chunk 都写 SQLite
                        let now = std::time::Instant::now();
                        if offset.saturating_sub(last_saved) >= 512 * 1024
                            || now.duration_since(last_progress_at).as_millis() >= 250
                        {
                            self.store.update_task_progress(&task.id, offset, total)?;
                            self.emit(TransferEvent::Progress {
                                task_id: task.id.clone(),
                                transferred: offset,
                                total_size: total,
                            });
                            last_saved = offset;
                            last_progress_at = now;
                        }
                        self.throttle(chunk.len() as u64).await;
                    }
                }
            }
            // 确保缓冲数据刷入 OS，再读取文件长度/校验，避免 metadata 读到旧长度触发重复追加
            file.flush().await?;
            if let Some(err) = interrupted {
                if attempt < max_attempts {
                    offset = tokio::fs::metadata(&dest).await.map(|m| m.len()).unwrap_or(offset);
                    continue;
                }
                return Err(err);
            }

            // 流正常结束：校验长度
            let final_len = tokio::fs::metadata(&dest).await?.len();
            if total > 0 && final_len < total {
                offset = final_len;
                if attempt < max_attempts {
                    continue;
                }
                return Err(CoreError::SizeMismatch {
                    expected: total,
                    actual: final_len,
                });
            }
            if total > 0 && final_len > total {
                return Err(CoreError::SizeMismatch {
                    expected: total,
                    actual: final_len,
                });
            }
            // 完成后强制落库最终进度并广播一次，避免节流导致 UI/任务表停在旧值
            let final_total = if total > 0 { total } else { final_len };
            self.store
                .update_task_progress(&task.id, final_len, final_total)?;
            self.emit(TransferEvent::Progress {
                task_id: task.id.clone(),
                transferred: final_len,
                total_size: final_total,
            });
            self.verify_download(task, &dest).await?;
            return Ok(());
        }
        Err(CoreError::InvalidArgument("下载重试次数耗尽".to_string()))
    }

    /// 若任务带有云端 MD5/SHA1，则对最终文件流式计算并比对；
    /// 不一致时删除坏文件并返回 `ChecksumMismatch`，避免静默产出损坏内容。
    async fn verify_download(&self, task: &TransferTask, path: &Path) -> Result<()> {
        #[derive(Deserialize, Default)]
        struct Expected {
            md5: Option<String>,
            sha1: Option<String>,
        }
        let expected: Expected = task
            .extra
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default();
        let want_md5 = expected.md5.map(|s| s.to_ascii_lowercase()).filter(|s| !s.is_empty());
        let want_sha1 = expected
            .sha1
            .map(|s| s.to_ascii_lowercase())
            .filter(|s| !s.is_empty());
        if want_md5.is_none() && want_sha1.is_none() {
            return Ok(());
        }

        let mut file = tokio::fs::File::open(path).await?;
        let mut md5 = Md5::new();
        let mut sha1 = Sha1::new();
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = file.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            md5.update(&buf[..n]);
            sha1.update(&buf[..n]);
        }
        let got_md5 = hex::encode(md5.finalize());
        let got_sha1 = hex::encode(sha1.finalize());
        let mismatch = want_sha1
            .as_ref()
            .map(|w| ("SHA1", w.clone(), got_sha1.clone()))
            .filter(|(_, w, g)| w != g)
            .or_else(|| {
                want_md5
                    .as_ref()
                    .map(|w| ("MD5", w.clone(), got_md5.clone()))
                    .filter(|(_, w, g)| w != g)
            });
        if let Some((algo, expected, actual)) = mismatch {
            let _ = tokio::fs::remove_file(path).await;
            return Err(CoreError::ChecksumMismatch {
                algo,
                expected,
                actual,
            });
        }
        Ok(())
    }

    /// 全局限速：每次读取到 `n` 字节后按限速睡眠对应时长（0 表示不限速）。
    async fn throttle(&self, n: u64) {
        let bps = self.settings().rate_limit_bps;
        if bps == 0 || n == 0 {
            return;
        }
        let millis = (n as f64 / bps as f64 * 1000.0).round() as u64;
        if millis > 0 {
            tokio::time::sleep(Duration::from_millis(millis.min(5_000))).await;
        }
    }

    /// 多连接 Range 并行下载：按固定分片大小切分文件，worker 池并发拉取未完成分片，写入同目录
    /// `.qdrpart` 临时文件；每个分片已落盘字节数持久化到 `.qdrpart.state`。暂停/取消/失败时保留
    /// 临时文件与状态文件，恢复时只补下未完成区间；全部完成后原子改名到目标路径并清理临时文件。
    async fn run_download_parallel(
        &self,
        task: &TransferTask,
        fid: &str,
        total: u64,
        dest: &Path,
        connections: u32,
        token: &CancellationToken,
    ) -> Result<()> {
        use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
        use std::sync::{Arc as StdArc, Mutex as StdMutex};

        let (part_path, state_path) = part_paths(dest);
        let chunk_size = parallel_chunk_size(total);
        let part_ok = tokio::fs::metadata(&part_path)
            .await
            .map(|m| m.len() == total)
            .unwrap_or(false);
        let state = match (part_ok, PartState::load(&state_path, total, chunk_size)) {
            (true, Some(st)) => st,
            _ => {
                // 无可用断点：重建分片文件与零进度状态
                let _ = tokio::fs::remove_file(&state_path).await;
                let mut f = tokio::fs::File::create(&part_path).await?;
                f.set_len(total).await?;
                f.flush().await?;
                PartState::new(total, chunk_size)
            }
        };
        let resumed = state.done_total();
        if resumed > 0 {
            // 对齐任务表与 UI 进度，避免显示大于实际可续传的字节数
            let done = resumed.min(total);
            self.store.update_task_progress(&task.id, done, total)?;
            self.emit(TransferEvent::Progress {
                task_id: task.id.clone(),
                transferred: done,
                total_size: total,
            });
        }
        let state = StdArc::new(StdMutex::new(state));
        if let Ok(guard) = state.lock() {
            let _ = guard.save(&state_path);
        }

        let n = connections.clamp(1, MAX_CONNECTIONS) as usize;
        let chunk_count = total.div_ceil(chunk_size) as usize;
        let next_idx = StdArc::new(AtomicUsize::new(0));
        let last_persist = StdArc::new(AtomicU64::new(0));
        let started_at = std::time::Instant::now();
        let max_attempts = self.max_retries.max(1).max(3);
        let mut handles = Vec::new();

        for _ in 0..n {
            let client = self.client.clone();
            let store = self.store.clone();
            let events = self.events.clone();
            let part_path = part_path.clone();
            let state_path = state_path.clone();
            let state = state.clone();
            let next_idx = next_idx.clone();
            let last_persist = last_persist.clone();
            let token = token.clone();
            let task_id = task.id.clone();
            let fid = fid.to_string();
            let rate_bps = self.settings().rate_limit_bps;

            let handle = tokio::spawn(async move {
                let mut entry: Option<quark_protocol::DownloadEntry> = None;
                loop {
                    if token.is_cancelled() {
                        return Err(CoreError::Cancelled);
                    }
                    let idx = next_idx.fetch_add(1, Ordering::SeqCst);
                    if idx >= chunk_count {
                        return Ok(());
                    }
                    let (chunk_start, chunk_end) = chunk_bounds(total, chunk_size, idx);
                    let chunk_len = chunk_end - chunk_start + 1;
                    let mut chunk_done = {
                        let guard = state.lock().unwrap();
                        guard.done[idx].min(chunk_len)
                    };
                    while chunk_done < chunk_len {
                        if token.is_cancelled() {
                            return Err(CoreError::Cancelled);
                        }
                        let mut last_err: Option<CoreError> = None;
                        let mut chunk_finished = false;
                        for attempt in 1..=max_attempts {
                            if token.is_cancelled() {
                                return Err(CoreError::Cancelled);
                            }
                            if attempt > 1 {
                                tokio::time::sleep(Duration::from_millis(
                                    RETRY_BASE_DELAY_MS * attempt as u64,
                                ))
                                .await;
                                entry = None;
                            }
                            let mut pos = chunk_start + chunk_done;
                            if pos > chunk_end {
                                chunk_finished = true;
                                break;
                            }
                            let entry_ref = match entry.clone() {
                                Some(e) => e,
                                None => {
                                    let fresh = match client.download_info(&fid).await {
                                        Ok(e) => e,
                                        Err(e) => {
                                            last_err = Some(CoreError::Protocol(e));
                                            continue;
                                        }
                                    };
                                    entry = Some(fresh.clone());
                                    fresh
                                }
                            };
                            let resp = match client
                                .fetch_download_range(&entry_ref, pos, chunk_end)
                                .await
                            {
                                Ok(r) => r,
                                Err(e) => {
                                    last_err = Some(CoreError::Protocol(e));
                                    entry = None;
                                    continue;
                                }
                            };
                            // 服务端必须真正支持 Range（206）；否则只有整文件请求（200）才能接受
                            if resp.status().as_u16() != 206
                                && !(pos == 0 && chunk_end + 1 == total)
                            {
                                last_err = Some(CoreError::InvalidArgument(
                                    "服务端未返回 206，无法多连接分片下载".to_string(),
                                ));
                                continue;
                            }

                            let mut file = tokio::fs::OpenOptions::new()
                                .write(true)
                                .open(&part_path)
                                .await?;
                            file.seek(std::io::SeekFrom::Start(pos)).await?;
                            let mut stream = resp.bytes_stream();
                            let mut interrupted = false;
                            while pos <= chunk_end {
                                let next = tokio::select! {
                                    _ = token.cancelled() => {
                                        // 暂停/取消：先刷盘再记录分片内进度，恢复时从这里继续
                                        let _ = file.flush().await;
                                        let mut guard = state.lock().unwrap();
                                        guard.done[idx] = pos - chunk_start;
                                        return Err(CoreError::Cancelled);
                                    }
                                    v = stream.next() => v,
                                };
                                match next {
                                    None => break,
                                    Some(Err(_)) => {
                                        interrupted = true;
                                        break;
                                    }
                                    Some(Ok(chunk)) => {
                                        let remain = (chunk_end - pos + 1) as usize;
                                        let data = if chunk.len() > remain {
                                            chunk.slice(0..remain)
                                        } else {
                                            chunk
                                        };
                                        if data.is_empty() {
                                            break;
                                        }
                                        file.write_all(&data).await?;
                                        pos += data.len() as u64;
                                        let total_done = {
                                            let mut guard = state.lock().unwrap();
                                            guard.done[idx] = pos - chunk_start;
                                            guard.done_total()
                                        };
                                        // 进度事件与任务表更新全局限流到约 300ms 一次
                                        let elapsed_ms =
                                            started_at.elapsed().as_millis() as u64;
                                        let prev = last_persist.load(Ordering::Relaxed);
                                        if elapsed_ms.saturating_sub(prev) >= 300
                                            && last_persist
                                                .compare_exchange(
                                                    prev,
                                                    elapsed_ms,
                                                    Ordering::Relaxed,
                                                    Ordering::Relaxed,
                                                )
                                                .is_ok()
                                        {
                                            let done = total_done.min(total);
                                            let _ =
                                                store.update_task_progress(&task_id, done, total);
                                            let _ = events.send(TransferEvent::Progress {
                                                task_id: task_id.clone(),
                                                transferred: done,
                                                total_size: total,
                                            });
                                        }
                                        if rate_bps > 0 {
                                            let ms = (data.len() as f64
                                                / rate_bps as f64
                                                * 1000.0)
                                                .round() as u64;
                                            if ms > 0 {
                                                tokio::select! {
                                                    _ = token.cancelled() => {
                                                        let _ = file.flush().await;
                                                        let mut guard = state.lock().unwrap();
                                                        guard.done[idx] = pos - chunk_start;
                                                        return Err(CoreError::Cancelled);
                                                    }
                                                    _ = tokio::time::sleep(Duration::from_millis(ms.min(5_000))) => {}
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            // 分片写入后先 flush，再记录分片进度并落盘状态文件
                            file.flush().await?;
                            chunk_done = pos - chunk_start;
                            {
                                let mut guard = state.lock().unwrap();
                                guard.done[idx] = chunk_done;
                                let _ = guard.save(&state_path);
                            }
                            if token.is_cancelled() {
                                return Err(CoreError::Cancelled);
                            }
                            if interrupted || pos <= chunk_end {
                                last_err = Some(CoreError::InvalidArgument(format!(
                                    "分片 {chunk_start}-{chunk_end} 下载不完整（到 {pos}）"
                                )));
                                entry = None;
                                continue;
                            }
                            chunk_finished = true;
                            break;
                        }
                        if chunk_finished {
                            break;
                        }
                        return Err(last_err.unwrap_or_else(|| {
                            CoreError::InvalidArgument("分片重试次数耗尽".to_string())
                        }));
                    }
                }
            });
            handles.push(handle);
        }

        let mut first_err: Option<CoreError> = None;
        for h in handles {
            match h.await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => {
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                }
                Err(_) => {
                    if first_err.is_none() {
                        first_err = Some(CoreError::InvalidArgument("分片任务异常终止".into()));
                    }
                }
            }
        }
        // 无论成功、暂停还是失败，都先把内存中的最新分片进度落盘
        if let Ok(guard) = state.lock() {
            let _ = guard.save(&state_path);
        }
        if let Some(e) = first_err {
            // 暂停/取消/失败保留 `.qdrpart` 与状态文件，恢复或重试时从断点继续
            return Err(e);
        }
        // 原子改名到最终目标并清理状态文件
        if dest.exists() {
            let _ = tokio::fs::remove_file(dest).await;
        }
        tokio::fs::rename(&part_path, dest).await?;
        let _ = tokio::fs::remove_file(&state_path).await;
        self.store.update_task_progress(&task.id, total, total)?;
        self.emit(TransferEvent::Progress {
            task_id: task.id.clone(),
            transferred: total,
            total_size: total,
        });
        Ok(())
    }

    async fn run_upload(&self, task: &TransferTask, token: CancellationToken) -> Result<()> {
        let src = PathBuf::from(&task.local_path);
        let meta = tokio::fs::metadata(&src).await?;
        let file_size = meta.len();
        self.store.update_task_progress(&task.id, 0, file_size)?;

        // 1. 本地哈希
        let digest = hash_file_async(src.clone()).await?;
        let total = digest.size;
        if token.is_cancelled() {
            return Err(CoreError::Cancelled);
        }

        // 2. 上传预检：分配 fid / task_id / OSS 会话（finish=true 直接秒传）
        let prepared = self
            .client
            .upload_prepare(&task.parent_fid, &task.file_name, total)
            .await?;

        let session = match prepared {
            UploadPrepared::Rapid { fid } => {
                self.store.update_task_fid(&task.id, Some(&fid))?;
                self.store.update_task_progress(&task.id, total, total)?;
                self.emit(TransferEvent::Progress {
                    task_id: task.id.clone(),
                    transferred: total,
                    total_size: total,
                });
                return Ok(());
            }
            UploadPrepared::NeedUpload(session) => session,
        };

        // 预检已分配云端 fid，先写回任务
        if !session.fid.is_empty() {
            self.store.update_task_fid(&task.id, Some(&session.fid))?;
        }

        // 3. 秒传哈希校验（云端已有同内容文件时无需分片）
        if total > 0
            && self
                .client
                .upload_hash(&digest.md5, &digest.sha1, &session.task_id)
                .await?
        {
            self.store.update_task_progress(&task.id, total, total)?;
            self.emit(TransferEvent::Progress {
                task_id: task.id.clone(),
                transferred: total,
                total_size: total,
            });
            return Ok(());
        }

        // 4. 分片上传（分片级重试）
        let mut etags: Vec<String> = Vec::with_capacity(session.part_count as usize);
        let part_size = session.part_size.max(1);

        for part_number in 1..=session.part_count {
            if token.is_cancelled() {
                return Err(CoreError::Cancelled);
            }
            let start = (part_number as u64 - 1) * part_size;
            if start >= total {
                break;
            }
            let len = (total - start).min(part_size) as usize;
            let data = read_file_range(&src, start, len).await?;

            let max_attempts = self.max_retries.max(1);
            let mut last_err: Option<CoreError> = None;
            let mut etag: Option<String> = None;
            for attempt in 1..=max_attempts {
                if token.is_cancelled() {
                    return Err(CoreError::Cancelled);
                }
                let res = self
                    .client
                    .upload_part(&session, part_number, data.clone())
                    .await;
                match res {
                    Ok(e) => {
                        etag = Some(e);
                        break;
                    }
                    Err(e) => {
                        last_err = Some(CoreError::Protocol(e));
                        if attempt < max_attempts {
                            tokio::time::sleep(Duration::from_millis(
                                RETRY_BASE_DELAY_MS * attempt as u64,
                            ))
                            .await;
                        }
                    }
                }
            }
            let etag = match etag {
                Some(e) => e,
                None => {
                    return Err(last_err.unwrap_or_else(|| {
                        CoreError::InvalidArgument("分片上传失败且无错误信息".to_string())
                    }))
                }
            };
            etags.push(etag);
            self.throttle(len as u64).await;
            let done = (start + len as u64).min(total);
            self.store.update_task_progress(&task.id, done, total)?;
            self.emit(TransferEvent::Progress {
                task_id: task.id.clone(),
                transferred: done,
                total_size: total,
            });
        }

        // 5. 合并分片（CompleteMultipartUpload）
        if total > 0 {
            self.client.upload_commit(&session, &etags).await?;
        }
        // 6. 通知业务侧完成
        self.client
            .upload_finish(&session.obj_key, &session.task_id)
            .await?;
        Ok(())
    }
}

/// 并行下载状态：记录每个分片已落盘字节数，支持暂停/中断后从断点续传。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct PartState {
    total: u64,
    chunk_size: u64,
    /// 每个分片已落盘字节数（0..=分片长度）
    done: Vec<u64>,
}

impl PartState {
    fn new(total: u64, chunk_size: u64) -> Self {
        let chunks = total.div_ceil(chunk_size) as usize;
        Self {
            total,
            chunk_size,
            done: vec![0; chunks],
        }
    }

    /// 读取并校验状态文件；total/分片大小/分片数不一致或文件损坏时返回 None。
    fn load(path: &Path, total: u64, chunk_size: u64) -> Option<Self> {
        let raw = std::fs::read(path).ok()?;
        let state: PartState = serde_json::from_slice(&raw).ok()?;
        let chunks = total.div_ceil(chunk_size) as usize;
        if state.total != total || state.chunk_size != chunk_size || state.done.len() != chunks {
            return None;
        }
        Some(state)
    }

    /// 原子落盘（先写 `.tmp` 再 rename），避免中断留下半截状态文件。
    fn save(&self, path: &Path) -> std::io::Result<()> {
        let mut tmp = path.as_os_str().to_os_string();
        tmp.push(".tmp");
        let tmp = PathBuf::from(tmp);
        let bytes = serde_json::to_vec(self)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        std::fs::write(&tmp, bytes)?;
        std::fs::rename(&tmp, path)
    }

    fn done_total(&self) -> u64 {
        self.done.iter().sum()
    }
}

/// 并行下载分片大小：只依赖文件总大小，保证暂停恢复/进程重启后分片边界一致。
fn parallel_chunk_size(total: u64) -> u64 {
    if total <= 64 * 1024 * 1024 {
        1024 * 1024
    } else if total <= 512 * 1024 * 1024 {
        4 * 1024 * 1024
    } else {
        8 * 1024 * 1024
    }
}

/// 并行下载临时文件路径：`<dest>.qdrpart` 数据文件与 `<dest>.qdrpart.state` 进度状态文件。
fn part_paths(dest: &Path) -> (PathBuf, PathBuf) {
    let with_suffix = |suffix: &str| -> PathBuf {
        let mut p = dest.as_os_str().to_os_string();
        p.push(suffix);
        PathBuf::from(p)
    };
    (with_suffix(".qdrpart"), with_suffix(".qdrpart.state"))
}

fn chunk_bounds(total: u64, chunk_size: u64, idx: usize) -> (u64, u64) {
    let start = idx as u64 * chunk_size;
    let end = (start + chunk_size).min(total) - 1;
    (start, end)
}

/// 读取文件指定区间到内存。
async fn read_file_range(path: &Path, start: u64, len: usize) -> Result<Bytes> {
    let mut file = tokio::fs::File::open(path).await?;
    file.seek(std::io::SeekFrom::Start(start)).await?;
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf).await?;
    Ok(Bytes::from(buf))
}

/// 清洗文件名：去掉路径分隔符与 Windows 非法字符，避免目录穿越。
pub fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        "unnamed".to_string()
    } else {
        trimmed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_path_traversal() {
        let s = sanitize_file_name("../../etc/passwd");
        assert!(!s.contains('/') && !s.contains('\\'));
        assert_eq!(s, "_.._etc_passwd");
        assert_eq!(sanitize_file_name("a/b\\c:d*e?f"), "a_b_c_d_e_f");
        assert_eq!(sanitize_file_name("   "), "unnamed");
        assert_eq!(sanitize_file_name("正常 文件.txt"), "正常 文件.txt");
    }
}

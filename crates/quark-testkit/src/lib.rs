//! 本地假夸克服务：不依赖真实账号即可跑通登录、列目录、上传、下载全链路。
//!
//! 契约与 2026-12-22 真账号实测后的 `quark-protocol` 保持一致：
//! - 上传：`file/upload/pre` → `file/update/hash` → `file/upload/auth` + OSS 分片 PUT →
//!   CompleteMultipartUpload（POST 同 URL）→ `file/upload/finish`
//! - 下载：`POST file/download` body `{"fids":[...]}`（需带官方客户端 UA，否则模拟网页端 23018 限制）
//! - 列表：总数在顶层 `metadata._total`

use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::body::{Body, Bytes};
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

/// 测试用固定票据：登录用此 st 换取 Cookie。
pub const TEST_TICKET: &str = "test-ticket";
/// 测试用固定 Cookie 中的 __pus 值。
pub const TEST_SESSION: &str = "test-session";
/// 测试账号默认 Cookie。
pub const TEST_COOKIE: &str = "__pus=test-session; __kps=kps-test; __uid=u-1; __puus=puus-test";

/// 假服务配置。
#[derive(Debug, Clone)]
pub struct FakeConfig {
    /// 上传分片大小（字节），测试可分小值以覆盖多分片。
    pub part_size: u64,
}

impl Default for FakeConfig {
    fn default() -> Self {
        Self {
            part_size: 8 * 1024 * 1024,
        }
    }
}

#[derive(Debug, Clone)]
pub struct FakeFile {
    pub fid: String,
    pub pdir_fid: String,
    pub file_name: String,
    pub content: Vec<u8>,
    pub md5: String,
    pub sha1: String,
    pub updated_at: u64,
}

#[derive(Debug, Clone)]
pub struct FakeFolder {
    pub fid: String,
    pub pdir_fid: String,
    pub file_name: String,
    pub updated_at: u64,
}

#[derive(Debug, Clone)]
pub struct FakeUpload {
    pub upload_id: String,
    pub task_id: String,
    pub fid: String,
    pub pdir_fid: String,
    pub file_name: String,
    pub size: u64,
    pub obj_key: String,
    pub part_size: u64,
    pub part_count: u32,
    pub parts: BTreeMap<u32, Vec<u8>>,
    pub assembled: Option<Vec<u8>>,
    pub finished: bool,
    pub md5: String,
    pub sha1: String,
}

/// 回收站条目（假服务把被删除的文件/目录存进这里，便于契约测试恢复与彻底删除）。
#[derive(Debug, Clone)]
pub struct FakeRecycleItem {
    pub record_id: String,
    pub fid: String,
    pub pdir_fid: String,
    pub file_name: String,
    pub is_dir: bool,
    pub content: Vec<u8>,
    pub md5: String,
    pub sha1: String,
    pub format_type: String,
    pub updated_at: u64,
    pub deleted_at_ms: u64,
}

/// 假服务共享状态。
pub struct FakeState {
    pub base_url: String,
    pub part_size: u64,
    /// true 时扫码轮询返回已确认
    pub qr_ready: bool,
    /// 命中这些 MD5 的上传秒传校验直接返回 finish
    pub rapid_md5s: HashSet<String>,
    pub next_id: u64,
    pub files: BTreeMap<String, FakeFile>,
    pub folders: BTreeMap<String, FakeFolder>,
    pub uploads: HashMap<String, FakeUpload>,
    /// 回收站：record_id → 条目
    pub recycled: BTreeMap<String, FakeRecycleItem>,
}

impl FakeState {
    pub fn new(base_url: String, part_size: u64) -> Self {
        let mut folders = BTreeMap::new();
        folders.insert(
            "0".to_string(),
            FakeFolder {
                fid: "0".into(),
                pdir_fid: String::new(),
                file_name: "root".into(),
                updated_at: 0,
            },
        );
        Self {
            base_url,
            part_size,
            qr_ready: false,
            rapid_md5s: HashSet::new(),
            next_id: 1,
            files: BTreeMap::new(),
            folders,
            uploads: HashMap::new(),
            recycled: BTreeMap::new(),
        }
    }

    fn next_id(&mut self, prefix: &str) -> String {
        let id = format!("{prefix}-{}", self.next_id);
        self.next_id += 1;
        id
    }

    pub fn used_capacity(&self) -> u64 {
        self.files.values().map(|f| f.content.len() as u64).sum()
    }
}

/// 假服务句柄：drop 或调用 [`FakeServer::shutdown`] 停止服务。
pub struct FakeServer {
    pub addr: SocketAddr,
    pub state: Arc<Mutex<FakeState>>,
    shutdown: Option<oneshot::Sender<()>>,
    handle: Option<JoinHandle<()>>,
}

impl FakeServer {
    /// 用默认配置在随机端口启动。
    pub async fn start() -> std::io::Result<Self> {
        Self::start_with(FakeConfig::default()).await
    }

    /// 用指定配置在随机端口启动。
    pub async fn start_with(cfg: FakeConfig) -> std::io::Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let base_url = format!("http://127.0.0.1:{}", addr.port());
        let state = Arc::new(Mutex::new(FakeState::new(base_url, cfg.part_size)));
        let app = router(state.clone());
        let (tx, rx) = oneshot::channel::<()>();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await;
        });
        Ok(Self {
            addr,
            state,
            shutdown: Some(tx),
            handle: Some(handle),
        })
    }

    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.addr.port())
    }

    /// 优雅关闭。
    pub async fn shutdown(mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(handle) = self.handle.take() {
            let _ = handle.await;
        }
    }
}

impl Drop for FakeServer {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
    }
}

pub fn router(state: Arc<Mutex<FakeState>>) -> Router {
    Router::new()
        // 登录（CAS）
        .route("/cas/ajax/getTokenForQrcodeLogin", get(qr_token))
        .route("/cas/ajax/getServiceTicketByQrcodeToken", get(qr_ticket))
        .route("/account/info", get(account_info))
        // 业务 API
        .route("/1/clouddrive/member", get(member))
        .route("/1/clouddrive/file/sort", get(file_sort))
        .route("/1/clouddrive/file", post(file_create))
        .route("/1/clouddrive/file/rename", post(file_rename))
        .route("/1/clouddrive/file/delete", post(file_delete))
        .route("/1/clouddrive/file/search", get(file_search))
        .route("/1/clouddrive/file/move", post(file_move))
        .route("/1/clouddrive/file/copy", post(file_copy))
        .route("/1/clouddrive/file/recycle/list", get(recycle_list))
        .route("/1/clouddrive/file/recycle/recover", post(recycle_recover))
        .route("/1/clouddrive/file/recycle/remove", post(recycle_remove))
        .route("/1/clouddrive/file/download", post(file_download))
        .route("/1/clouddrive/file/upload/pre", post(upload_pre))
        .route("/1/clouddrive/file/update/hash", post(upload_hash))
        .route("/1/clouddrive/file/upload/auth", post(upload_auth))
        .route("/1/clouddrive/file/upload/finish", post(upload_finish))
        // 假 OSS：PUT 分片 / POST CompleteMultipartUpload
        .route("/oss/{upload_id}/{obj_key}", put(oss_put_part).post(oss_commit))
        // 假 CDN
        .route("/cdn/{fid}", get(cdn_get))
        .with_state(state)
}

// ---------- 响应辅助 ----------

fn ok<T: serde::Serialize>(data: T) -> Json<Value> {
    Json(json!({ "status": 200, "code": 0, "message": "ok", "data": data }))
}

fn fail(status: i64, code: i64, message: &str) -> Json<Value> {
    Json(json!({ "status": status, "code": code, "message": message, "data": null }))
}

fn is_authed(headers: &HeaderMap) -> bool {
    headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .map(|c| c.contains(&format!("__pus={TEST_SESSION}")))
        .unwrap_or(false)
}

macro_rules! require_auth {
    ($headers:expr) => {
        if !is_authed(&$headers) {
            return fail(401, 31001, "not login");
        }
    };
}

fn str_field(body: &Value, key: &str) -> String {
    body[key].as_str().unwrap_or("").to_string()
}

// ---------- 登录 ----------

async fn qr_token(State(_state): State<Arc<Mutex<FakeState>>>) -> Json<Value> {
    Json(json!({
        "status": 2000000,
        "message": "ok",
        "data": { "members": { "token": "qr_test_token" } }
    }))
}

async fn qr_ticket(State(state): State<Arc<Mutex<FakeState>>>) -> Json<Value> {
    let ready = state.lock().unwrap().qr_ready;
    if ready {
        Json(json!({
            "status": 2000000,
            "message": "ok",
            "data": { "members": { "service_ticket": TEST_TICKET } }
        }))
    } else {
        Json(json!({ "status": 50004001, "message": "waiting for scan" }))
    }
}

async fn account_info(
    State(state): State<Arc<Mutex<FakeState>>>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let via_ticket = q.get("st").map(|s| s.as_str());
    let valid = match via_ticket {
        Some(st) => st == TEST_TICKET,
        None => is_authed(&headers),
    };
    if !valid {
        return Json(json!({ "success": false, "message": "not login" })).into_response();
    }
    let data = json!({
        "nickname": "测试用户",
        "avatar": "",
        "uid": "u-1",
        "mobile": "138****0000"
    });
    let mut resp =
        Json(json!({ "status": 200, "code": 0, "message": "ok", "data": data })).into_response();
    if via_ticket.is_some() {
        let h = resp.headers_mut();
        h.append(
            header::SET_COOKIE,
            format!("__pus={TEST_SESSION}; Path=/; HttpOnly; Secure")
                .parse()
                .unwrap(),
        );
        h.append(
            header::SET_COOKIE,
            "__kps=kps-test; Path=/; HttpOnly".parse().unwrap(),
        );
        h.append(header::SET_COOKIE, "__uid=u-1; Path=/".parse().unwrap());
        h.append(
            header::SET_COOKIE,
            "__puus=puus-test; Path=/; HttpOnly".parse().unwrap(),
        );
    }
    let _ = state;
    resp
}

// ---------- 业务：会员 ----------

async fn member(State(state): State<Arc<Mutex<FakeState>>>, headers: HeaderMap) -> Json<Value> {
    require_auth!(headers);
    let st = state.lock().unwrap();
    ok(json!({
        "member_type": "NORMAL",
        "total_capacity": 1073741824u64,
        "use_capacity": st.used_capacity()
    }))
}

// ---------- 业务：文件 ----------

fn file_to_json(f: &FakeFile) -> Value {
    json!({
        "fid": f.fid,
        "pdir_fid": f.pdir_fid,
        "file_name": f.file_name,
        "dir": false,
        "size": f.content.len() as u64,
        "file_type": 1,
        "created_at": f.updated_at,
        "updated_at": f.updated_at,
        "md5": f.md5,
        "sha1": f.sha1
    })
}

fn folder_to_json(f: &FakeFolder) -> Value {
    json!({
        "fid": f.fid,
        "pdir_fid": f.pdir_fid,
        "file_name": f.file_name,
        "dir": true,
        "size": 0,
        "file_type": 0,
        "created_at": f.updated_at,
        "updated_at": f.updated_at
    })
}

async fn file_sort(
    State(state): State<Arc<Mutex<FakeState>>>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Json<Value> {
    require_auth!(headers);
    let pdir = q.get("pdir_fid").cloned().unwrap_or_else(|| "0".to_string());
    let page: usize = q
        .get("_page")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1)
        .max(1);
    let size: usize = q
        .get("_size")
        .and_then(|v| v.parse().ok())
        .unwrap_or(100)
        .clamp(1, 100);
    let st = state.lock().unwrap();
    if pdir != "0" && !st.folders.contains_key(&pdir) {
        return fail(404, 31003, "parent folder not found");
    }
    let mut items: Vec<Value> = Vec::new();
    for folder in st.folders.values() {
        if folder.pdir_fid == pdir && folder.fid != "0" {
            items.push(folder_to_json(folder));
        }
    }
    for file in st.files.values() {
        if file.pdir_fid == pdir {
            items.push(file_to_json(file));
        }
    }
    items.sort_by(|a, b| {
        let ad = a["dir"].as_bool().unwrap_or(false);
        let bd = b["dir"].as_bool().unwrap_or(false);
        bd.cmp(&ad).then_with(|| {
            a["file_name"]
                .as_str()
                .unwrap_or("")
                .cmp(b["file_name"].as_str().unwrap_or(""))
        })
    });
    let total = items.len() as u64;
    let start = (page - 1) * size;
    let page_items: Vec<Value> = items.into_iter().skip(start).take(size).collect();
    let count = page_items.len() as u64;
    // 对齐真实接口：total 在顶层 metadata._total，data.list 仅含当前页
    Json(json!({
        "status": 200,
        "code": 0,
        "message": "ok",
        "data": { "list": page_items, "total": total },
        "metadata": { "_total": total, "_count": count, "_page": page, "_size": size }
    }))
}

async fn file_create(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    let pdir = body["pdir_fid"].as_str().unwrap_or("0").to_string();
    let name = str_field(&body, "file_name");
    if name.is_empty() {
        return fail(400, 31002, "empty file_name");
    }
    let mut st = state.lock().unwrap();
    if !st.folders.contains_key(&pdir) {
        return fail(404, 31003, "parent folder not found");
    }
    let fid = st.next_id("dir");
    let folder = FakeFolder {
        fid: fid.clone(),
        pdir_fid: pdir,
        file_name: name,
        updated_at: 1_767_000_000,
    };
    st.folders.insert(fid.clone(), folder);
    ok(json!({ "fid": fid }))
}

async fn file_rename(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    let fid = str_field(&body, "fid");
    let name = str_field(&body, "file_name");
    let mut st = state.lock().unwrap();
    if let Some(f) = st.files.get_mut(&fid) {
        f.file_name = name;
        return ok(json!({}));
    }
    if let Some(d) = st.folders.get_mut(&fid) {
        d.file_name = name;
        return ok(json!({}));
    }
    fail(404, 31004, "fid not found")
}

async fn file_delete(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    // 真实接口字段：action_type / exclude_fids / filelist
    let fids: Vec<String> = body["filelist"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let mut st = state.lock().unwrap();
    for fid in &fids {
        if let Some(f) = st.files.remove(fid) {
            let record_id = format!("rec-{}", f.fid);
            st.recycled.insert(
                record_id.clone(),
                FakeRecycleItem {
                    record_id,
                    fid: f.fid.clone(),
                    pdir_fid: f.pdir_fid.clone(),
                    file_name: f.file_name.clone(),
                    is_dir: false,
                    content: f.content.clone(),
                    md5: f.md5.clone(),
                    sha1: f.sha1.clone(),
                    format_type: "application/octet-stream".into(),
                    updated_at: f.updated_at,
                    deleted_at_ms: 1_767_000_000_000,
                },
            );
        }
        if let Some(d) = st.folders.remove(fid) {
            let record_id = format!("rec-{}", d.fid);
            st.recycled.insert(
                record_id.clone(),
                FakeRecycleItem {
                    record_id,
                    fid: d.fid.clone(),
                    pdir_fid: d.pdir_fid.clone(),
                    file_name: d.file_name.clone(),
                    is_dir: true,
                    content: Vec::new(),
                    md5: String::new(),
                    sha1: String::new(),
                    format_type: String::new(),
                    updated_at: d.updated_at,
                    deleted_at_ms: 1_767_000_000_000,
                },
            );
        }
    }
    ok(json!({ "task_id": "task-del-1" }))
}

fn recycle_item_to_json(it: &FakeRecycleItem) -> Value {
    json!({
        "record_id": it.record_id,
        "fid": it.fid,
        "pdir_fid": it.pdir_fid,
        "file_name": it.file_name,
        "file_type": if it.is_dir { 0 } else { 1 },
        "dir": it.is_dir,
        "size": it.content.len() as u64,
        "format_type": it.format_type,
        "created_at": it.updated_at * 1000,
        "updated_at": it.updated_at * 1000,
        "move_recycle_at": it.deleted_at_ms,
        "include_items": 0
    })
}

async fn file_search(
    State(state): State<Arc<Mutex<FakeState>>>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Json<Value> {
    require_auth!(headers);
    let keyword = q.get("q").cloned().unwrap_or_default().to_lowercase();
    let page: usize = q
        .get("_page")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1)
        .max(1);
    let size: usize = q
        .get("_size")
        .and_then(|v| v.parse().ok())
        .unwrap_or(100)
        .clamp(1, 100);
    let st = state.lock().unwrap();
    let mut items: Vec<Value> = Vec::new();
    for folder in st.folders.values() {
        if folder.fid != "0" && folder.file_name.to_lowercase().contains(&keyword) {
            items.push(folder_to_json(folder));
        }
    }
    for file in st.files.values() {
        if file.file_name.to_lowercase().contains(&keyword) {
            items.push(file_to_json(file));
        }
    }
    let total = items.len() as u64;
    let start = (page - 1) * size;
    let page_items: Vec<Value> = items.into_iter().skip(start).take(size).collect();
    let count = page_items.len() as u64;
    Json(json!({
        "status": 200,
        "code": 0,
        "message": "ok",
        "data": { "list": page_items },
        "metadata": { "_total": total, "_count": count, "_page": page, "_size": size }
    }))
}

async fn file_move(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    let to_pdir = str_field(&body, "to_pdir_fid");
    let fids: Vec<String> = body["filelist"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let mut st = state.lock().unwrap();
    if !st.folders.contains_key(&to_pdir) {
        return fail(404, 31003, "target folder not found");
    }
    let mut moved = 0usize;
    for fid in &fids {
        if let Some(f) = st.files.get_mut(fid) {
            f.pdir_fid = to_pdir.clone();
            f.updated_at += 1;
            moved += 1;
        } else if let Some(d) = st.folders.get_mut(fid) {
            d.pdir_fid = to_pdir.clone();
            d.updated_at += 1;
            moved += 1;
        }
    }
    ok(json!({ "task_id": "task-move-1", "finish": true, "moved": moved }))
}

async fn file_copy(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    let to_pdir = str_field(&body, "to_pdir_fid");
    let fids: Vec<String> = body["filelist"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let mut st = state.lock().unwrap();
    if !st.folders.contains_key(&to_pdir) {
        return fail(404, 31003, "target folder not found");
    }
    let mut created = 0usize;
    for fid in &fids {
        let src_file = st.files.get(fid).cloned();
        if let Some(f) = src_file {
            let new_fid = st.next_id("copy");
            let copy = FakeFile {
                fid: new_fid.clone(),
                pdir_fid: to_pdir.clone(),
                file_name: format!("{} (副本)", f.file_name),
                ..f
            };
            st.files.insert(new_fid, copy);
            created += 1;
            continue;
        }
        let src_dir = st.folders.get(fid).cloned();
        if let Some(d) = src_dir {
            let new_fid = st.next_id("copy");
            let copy = FakeFolder {
                fid: new_fid.clone(),
                pdir_fid: to_pdir.clone(),
                file_name: format!("{} (副本)", d.file_name),
                updated_at: d.updated_at,
            };
            st.folders.insert(new_fid, copy);
            created += 1;
        }
    }
    ok(json!({ "task_id": "task-copy-1", "created": created }))
}

async fn recycle_list(
    State(state): State<Arc<Mutex<FakeState>>>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Json<Value> {
    require_auth!(headers);
    let page: usize = q
        .get("_page")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1)
        .max(1);
    let size: usize = q
        .get("_size")
        .and_then(|v| v.parse().ok())
        .unwrap_or(100)
        .clamp(1, 100);
    let st = state.lock().unwrap();
    let all: Vec<Value> = st.recycled.values().map(recycle_item_to_json).collect();
    let total = all.len() as u64;
    let start = (page - 1) * size;
    let page_items: Vec<Value> = all.into_iter().skip(start).take(size).collect();
    let count = page_items.len() as u64;
    Json(json!({
        "status": 200,
        "code": 0,
        "message": "ok",
        "data": { "list": page_items, "total": total },
        "metadata": { "_total": total, "_count": count, "_page": page, "_size": size }
    }))
}

fn record_list_of(body: &Value) -> Vec<String> {
    body["record_list"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

async fn recycle_recover(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    if body.get("select_mode").and_then(Value::as_i64).is_none() {
        return fail(400, 14001, "Bad Parameter: [select_mode should not be null]");
    }
    let record_ids = record_list_of(&body);
    let mut st = state.lock().unwrap();
    let mut restored = 0usize;
    for rid in &record_ids {
        let Some(it) = st.recycled.remove(rid) else { continue };
        let target_dir = if st.folders.contains_key(&it.pdir_fid) {
            it.pdir_fid.clone()
        } else {
            "0".to_string()
        };
        if it.is_dir {
            st.folders.insert(
                it.fid.clone(),
                FakeFolder {
                    fid: it.fid.clone(),
                    pdir_fid: target_dir,
                    file_name: it.file_name.clone(),
                    updated_at: it.updated_at,
                },
            );
        } else {
            st.files.insert(
                it.fid.clone(),
                FakeFile {
                    fid: it.fid.clone(),
                    pdir_fid: target_dir,
                    file_name: it.file_name.clone(),
                    content: it.content.clone(),
                    md5: it.md5.clone(),
                    sha1: it.sha1.clone(),
                    updated_at: it.updated_at,
                },
            );
        }
        restored += 1;
    }
    ok(json!({ "task_id": "task-recover-1", "finish": false, "restored": restored }))
}

async fn recycle_remove(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    if body.get("select_mode").and_then(Value::as_i64).is_none() {
        return fail(400, 14001, "Bad Parameter: [select_mode should not be null]");
    }
    let record_ids = record_list_of(&body);
    let mut st = state.lock().unwrap();
    let mut removed = 0usize;
    for rid in &record_ids {
        if st.recycled.remove(rid).is_some() {
            removed += 1;
        }
    }
    ok(json!({ "task_id": "task-remove-1", "removed": removed }))
}

async fn file_download(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    // 契约：网页端 UA 对大文件返回 23018；下载链路必须带官方客户端 UA
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !ua.contains("quark-cloud-drive/") {
        return fail(400, 23018, "download file size limit");
    }
    let fids: Vec<String> = body["fids"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let st = state.lock().unwrap();
    let mut entries = Vec::new();
    for fid in &fids {
        let Some(file) = st.files.get(fid) else {
            return fail(404, 31005, "file not found");
        };
        entries.push(json!({
            "fid": file.fid,
            "file_name": file.file_name,
            "size": file.content.len() as u64,
            "download_url": format!("{}/cdn/{}", st.base_url, file.fid),
            "expires_at": 4_102_444_800u64
        }));
    }
    if entries.is_empty() {
        return fail(400, 31002, "empty fids");
    }
    ok(Value::Array(entries))
}

// ---------- 业务：上传 ----------

async fn upload_pre(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    let pdir_fid = body["pdir_fid"].as_str().unwrap_or("0").to_string();
    let file_name = str_field(&body, "file_name");
    let size = body["size"].as_u64().unwrap_or(0);
    let mut st = state.lock().unwrap();
    if !st.folders.contains_key(&pdir_fid) {
        return fail(404, 31003, "parent folder not found");
    }
    let fid = st.next_id("file");
    let task_id = st.next_id("task");
    let upload_id = st.next_id("up");
    let obj_key = format!("obj-{fid}");
    let part_size = st.part_size.max(1);
    let part_count = size.div_ceil(part_size) as u32;
    let upload_url = format!("{}/oss/{upload_id}", st.base_url);
    st.uploads.insert(
        upload_id.clone(),
        FakeUpload {
            upload_id: upload_id.clone(),
            task_id: task_id.clone(),
            fid: fid.clone(),
            pdir_fid: pdir_fid.clone(),
            file_name: file_name.clone(),
            size,
            obj_key: obj_key.clone(),
            part_size,
            part_count,
            parts: BTreeMap::new(),
            assembled: None,
            finished: false,
            md5: String::new(),
            sha1: String::new(),
        },
    );
    Json(json!({
        "status": 200,
        "code": 0,
        "message": "ok",
        "data": {
            "finish": false,
            "fid": fid,
            "task_id": task_id,
            "upload_id": upload_id,
            "auth_info": "fake-auth-info",
            "upload_url": upload_url,
            "obj_key": obj_key,
            "bucket": "fake-bucket",
            "format_type": "",
            "callback": { "callbackUrl": "https://fake.local/cb", "callbackBody": "{}" }
        },
        "metadata": { "part_size": part_size, "part_thread": 1 }
    }))
}

async fn upload_hash(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    let md5 = str_field(&body, "md5");
    let sha1 = str_field(&body, "sha1");
    let task_id = str_field(&body, "task_id");
    let mut st = state.lock().unwrap();
    let Some(upload) = st.uploads.values().find(|u| u.task_id == task_id).cloned() else {
        return fail(404, 31006, "upload session not found");
    };
    if st.rapid_md5s.contains(&md5) && !md5.is_empty() {
        // 秒传：按预检分配的 fid 直接落一个空壳文件（测试只验证流程与 fid）
        let file = FakeFile {
            fid: upload.fid.clone(),
            pdir_fid: upload.pdir_fid.clone(),
            file_name: upload.file_name.clone(),
            content: Vec::new(),
            md5,
            sha1,
            updated_at: 1_767_000_000,
        };
        if let Some(u) = st.uploads.get_mut(&upload.upload_id) {
            u.md5 = file.md5.clone();
            u.sha1 = file.sha1.clone();
            u.finished = true;
        }
        st.files.insert(file.fid.clone(), file);
        return ok(json!({ "finish": true }));
    }
    if let Some(u) = st.uploads.get_mut(&upload.upload_id) {
        u.md5 = md5;
        u.sha1 = sha1;
    }
    ok(json!({ "finish": false }))
}

async fn upload_auth(
    State(_state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(_body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    ok(json!({ "auth_key": "fake-oss-auth-key" }))
}

async fn oss_put_part(
    State(state): State<Arc<Mutex<FakeState>>>,
    Path((upload_id, _obj_key)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    let part_number: u32 = q
        .get("partNumber")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let mut st = state.lock().unwrap();
    let Some(upload) = st.uploads.get_mut(&upload_id) else {
        return (StatusCode::NOT_FOUND, "upload session not found").into_response();
    };
    if part_number == 0 || part_number > upload.part_count {
        return (StatusCode::BAD_REQUEST, "invalid part number").into_response();
    }
    if body.len() as u64 > upload.part_size {
        return (StatusCode::BAD_REQUEST, "part too large").into_response();
    }
    let etag = format!("\"etag-{part_number}-{}\"", body.len());
    upload.parts.insert(part_number, body.to_vec());
    Response::builder()
        .status(StatusCode::OK)
        .header(header::ETAG, etag)
        .body(Body::empty())
        .unwrap()
}

async fn oss_commit(
    State(state): State<Arc<Mutex<FakeState>>>,
    Path((upload_id, _obj_key)): Path<(String, String)>,
    _body: Bytes,
) -> Response {
    let mut st = state.lock().unwrap();
    let Some(upload) = st.uploads.get_mut(&upload_id) else {
        return (StatusCode::NOT_FOUND, "upload session not found").into_response();
    };
    let mut content = Vec::with_capacity(upload.size as usize);
    if upload.size > 0 {
        for n in 1..=upload.part_count {
            let Some(part) = upload.parts.get(&n) else {
                return (StatusCode::BAD_REQUEST, format!("missing part {n}")).into_response();
            };
            content.extend_from_slice(part);
        }
    }
    if content.len() as u64 != upload.size {
        return (StatusCode::BAD_REQUEST, "size mismatch").into_response();
    }
    upload.assembled = Some(content);
    (
        StatusCode::OK,
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><CompleteMultipartUploadResult><ETag>\"fake\"</ETag></CompleteMultipartUploadResult>",
    )
        .into_response()
}

async fn upload_finish(
    State(state): State<Arc<Mutex<FakeState>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    require_auth!(headers);
    let obj_key = str_field(&body, "obj_key");
    let task_id = str_field(&body, "task_id");
    let mut st = state.lock().unwrap();
    let Some(upload) = st
        .uploads
        .values()
        .find(|u| u.task_id == task_id && u.obj_key == obj_key)
        .cloned()
    else {
        return fail(404, 31006, "upload session not found");
    };
    let Some(content) = upload.assembled.clone() else {
        return fail(400, 31008, "upload not committed");
    };
    if let Some(u) = st.uploads.get_mut(&upload.upload_id) {
        u.finished = true;
    }
    let file = FakeFile {
        fid: upload.fid.clone(),
        pdir_fid: upload.pdir_fid.clone(),
        file_name: upload.file_name.clone(),
        content,
        md5: upload.md5.clone(),
        sha1: upload.sha1.clone(),
        updated_at: 1_767_000_000,
    };
    st.files.insert(file.fid.clone(), file.clone());
    ok(json!({
        "fid": file.fid,
        "file_name": file.file_name,
        "size": file.content.len() as u64,
        "md5": file.md5
    }))
}

// ---------- CDN ----------

async fn cdn_get(
    State(state): State<Arc<Mutex<FakeState>>>,
    Path(fid): Path<String>,
    headers: HeaderMap,
) -> Response {
    let st = state.lock().unwrap();
    let Some(file) = st.files.get(&fid) else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    let total = file.content.len() as u64;
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("bytes="))
        .map(|rest| {
            let mut it = rest.split('-');
            let start = it.next().and_then(|n| n.trim().parse::<u64>().ok());
            let end = it.next().and_then(|n| n.trim().parse::<u64>().ok());
            (start, end)
        });
    match range {
        Some((Some(start), end)) if start < total => {
            let end = end.map(|e| e.min(total - 1)).unwrap_or(total - 1);
            if end < start {
                return (
                    StatusCode::RANGE_NOT_SATISFIABLE,
                    format!("bytes */{total}"),
                )
                    .into_response();
            }
            let body = file.content[start as usize..=end as usize].to_vec();
            let mut resp = (StatusCode::PARTIAL_CONTENT, body).into_response();
            resp.headers_mut().insert(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end}/{total}")
                    .parse()
                    .unwrap(),
            );
            resp
        }
        Some(_) if total == 0 => (StatusCode::OK, Vec::<u8>::new()).into_response(),
        Some(_) => (
            StatusCode::RANGE_NOT_SATISFIABLE,
            format!("bytes */{total}"),
        )
            .into_response(),
        None => (StatusCode::OK, file.content.clone()).into_response(),
    }
}

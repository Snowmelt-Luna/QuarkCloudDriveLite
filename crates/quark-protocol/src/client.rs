//! 夸克网盘异步 HTTP 客户端。

use std::collections::BTreeMap;
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use bytes::Bytes;
use md5::{Digest, Md5};
use reqwest::header::{HeaderMap, RANGE, SET_COOKIE};
use reqwest::{RequestBuilder, Response};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use url::Url;

use crate::cookie::{merge_set_cookies, parse_cookie_header, serialize_cookie_header};
use crate::endpoints::*;
use crate::error::{classify_api, ProtocolError, Result};
use crate::model::*;

const DEFAULT_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Quark-Clouddrive-Lite/1.1";

/// 下载链路专用的官方桌面客户端 UA（与官方客户端 7.7.0.839 抓包一致）。
/// 夸克网页端 UA 调用 `/file/download` 时存在 ~100MB 文件大小限制（code 23018），
/// 即使会员也会被拒；改用官方客户端身份获取直链与分片下载属于身份协商，
/// 不绕过会员、限速、付费能力或人机校验。
const DOWNLOAD_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 QuarkPC/7.7.0.839 QuarkCloudDrivePC/7.7.0.839 quark-cloud-drive/2.5.40";

/// 官方客户端下载请求携带的公共参数（抓包实证）。
const DOWNLOAD_CLIENT_QUERY: &[(&str, &str)] = &[
    ("pr", "ucpro"),
    ("fr", "pc"),
    ("sys", "win32"),
    ("ve", "7.7.0.839"),
    ("uc_param_str", "dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt"),
    ("device_model", "LENOVO"),
    ("ch", "pckk@product_pcweb_mini"),
    ("bi", "999"),
    ("nt", "99"),
    ("nw", "0"),
    ("pf", "7010"),
    ("la", "zh-CN"),
    ("where_entry", "task_init"),
];

/// 客户端配置：默认指向夸克线上域名，测试时可整体指向本地 testkit。
#[derive(Debug, Clone)]
pub struct ClientConfig {
    pub api_base: String,
    pub cas_base: String,
    pub biz_base: String,
    pub user_agent: String,
    /// 网络代理配置（默认跟随系统代理）
    pub proxy: crate::proxy::ProxySettings,
}

impl Default for ClientConfig {
    fn default() -> Self {
        Self {
            api_base: API_BASE.to_string(),
            cas_base: CAS_BASE.to_string(),
            biz_base: BIZ_BASE.to_string(),
            user_agent: DEFAULT_USER_AGENT.to_string(),
            proxy: crate::proxy::ProxySettings::default(),
        }
    }
}

impl ClientConfig {
    /// 将三个域全部指向同一个本地地址（quark-testkit 假服务）。
    pub fn local(base: &str) -> Self {
        let base = base.trim_end_matches('/').to_string();
        Self {
            api_base: format!("{base}/1/clouddrive"),
            cas_base: base.clone(),
            biz_base: base,
            user_agent: DEFAULT_USER_AGENT.to_string(),
            // 本地假服务直连，避免受系统代理或环境变量影响测试稳定性
            proxy: crate::proxy::ProxySettings::new(crate::proxy::ProxyMode::Direct),
        }
    }
}

/// 夸克网盘客户端：持有 HTTP 连接池与可轮换的 Cookie 会话。
/// HTTP 客户端可在运行时按代理设置重建（`apply_proxy`）。
pub struct QuarkClient {
    http: RwLock<reqwest::Client>,
    cfg: ClientConfig,
    jar: RwLock<BTreeMap<String, String>>,
}

impl std::fmt::Debug for QuarkClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("QuarkClient")
            .field("api_base", &self.cfg.api_base)
            .field("cookie_keys", &self.cookie_names())
            .finish()
    }
}

impl QuarkClient {
    /// 用可选的 Cookie 字符串（`a=1; b=2`）构造客户端。
    pub fn new(cfg: ClientConfig, cookie: Option<&str>) -> Result<Self> {
        let http = crate::proxy::build_http_client(&cfg.proxy, &cfg.user_agent)?;
        let jar = cookie.map(parse_cookie_header).unwrap_or_default();
        Ok(Self {
            http: RwLock::new(http),
            cfg,
            jar: RwLock::new(jar),
        })
    }

    /// 运行时切换网络代理：校验并重建内部 HTTP 客户端，后续请求立即生效。
    pub fn apply_proxy(
        &self,
        proxy: crate::proxy::ProxySettings,
    ) -> std::result::Result<(), String> {
        proxy.validate()?;
        let fresh = crate::proxy::build_http_client(&proxy, &self.cfg.user_agent)
            .map_err(|e| format!("应用代理失败：{e}"))?;
        *self.http.write().unwrap() = fresh;
        Ok(())
    }

    /// 用默认线上配置构造客户端。
    pub fn from_cookie(cookie: Option<&str>) -> Result<Self> {
        Self::new(ClientConfig::default(), cookie)
    }

    pub fn config(&self) -> &ClientConfig {
        &self.cfg
    }

    /// 当前生效的 HTTP 客户端快照（内部为克隆共享连接池，代价很低）。
    pub fn http(&self) -> reqwest::Client {
        self.http.read().unwrap().clone()
    }

    // ---------- Cookie 会话 ----------

    pub fn set_cookie_raw(&self, raw: &str) {
        *self.jar.write().unwrap() = parse_cookie_header(raw);
    }

    pub fn cookie_names(&self) -> Vec<String> {
        self.jar.read().unwrap().keys().cloned().collect()
    }

    pub fn cookie_string(&self) -> String {
        serialize_cookie_header(&self.jar.read().unwrap())
    }

    pub fn has_cookie(&self, name: &str) -> bool {
        self.jar
            .read()
            .unwrap()
            .get(name)
            .map(|v| !v.is_empty())
            .unwrap_or(false)
    }

    /// 把响应的 Set-Cookie（如轮换后的 `__puus`）合并回会话。
    fn absorb_set_cookies(&self, headers: &HeaderMap) -> Vec<String> {
        let values: Vec<String> = headers
            .get_all(SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok().map(str::to_string))
            .collect();
        if values.is_empty() {
            return Vec::new();
        }
        merge_set_cookies(&mut self.jar.write().unwrap(), &values)
    }

    // ---------- URL 与请求辅助 ----------

    fn raw_url(&self, base: &str, path: &str, query: &[(&str, &str)]) -> Result<Url> {
        let mut url = Url::parse(&format!("{}{}", base.trim_end_matches('/'), path))?;
        if !query.is_empty() {
            let mut pairs = url.query_pairs_mut();
            for (k, v) in query {
                pairs.append_pair(k, v);
            }
        }
        Ok(url)
    }

    fn api_url(&self, path: &str, query: &[(&str, &str)]) -> Result<Url> {
        let mut all: Vec<(&str, &str)> = PUBLIC_QUERY.to_vec();
        all.extend_from_slice(query);
        self.raw_url(&self.cfg.api_base, path, &all)
    }

    /// Cookie 只发给夸克自有域（以及本地 testkit 地址），不发给第三方域。
    fn should_send_cookie(&self, url: &str) -> bool {
        let Ok(u) = Url::parse(url) else {
            return false;
        };
        let Some(host) = u.host_str() else {
            return false;
        };
        host == "quark.cn"
            || host.ends_with(".quark.cn")
            || host == "localhost"
            || host == "127.0.0.1"
    }

    fn attach_cookie(&self, rb: RequestBuilder, url: &str) -> RequestBuilder {
        if !self.should_send_cookie(url) {
            return rb;
        }
        let cookie = self.cookie_string();
        if cookie.is_empty() {
            rb
        } else {
            rb.header(reqwest::header::COOKIE, cookie)
        }
    }

    /// 仅对下载链路覆盖为官方客户端 UA（取直链与 CDN 分片）。
    fn with_download_ua(&self, rb: RequestBuilder) -> RequestBuilder {
        rb.header(reqwest::header::USER_AGENT, DOWNLOAD_USER_AGENT)
    }

    fn with_cookie(&self, rb: RequestBuilder) -> RequestBuilder {
        let cookie = self.cookie_string();
        if cookie.is_empty() {
            rb
        } else {
            rb.header(reqwest::header::COOKIE, cookie)
        }
    }

    fn unpack<T>(env: ApiEnvelope<T>) -> Result<T> {
        if env.status != 200 || env.code != 0 {
            return Err(classify_api(env.status, env.code, env.message));
        }
        env.data
            .ok_or_else(|| ProtocolError::MissingData(format!("status={}, path data", env.status)))
    }

    async fn send_envelope<T: DeserializeOwned>(
        &self,
        rb: RequestBuilder,
    ) -> Result<ApiEnvelope<T>> {
        let resp = rb.send().await?;
        let status = resp.status();
        let headers = resp.headers().clone();
        self.absorb_set_cookies(&headers);
        let bytes = resp.bytes().await?;
        if !status.is_success() {
            let text = String::from_utf8_lossy(&bytes);
            return Err(classify_api(
                status.as_u16() as i64,
                -1,
                format!("HTTP {status}: {}", truncate(&text, 200)),
            ));
        }
        let env: ApiEnvelope<T> = serde_json::from_slice(&bytes)?;
        Ok(env)
    }

    async fn send_json<T: DeserializeOwned>(&self, rb: RequestBuilder) -> Result<T> {
        let env = self.send_envelope::<T>(rb).await?;
        Self::unpack(env)
    }

    /// 对不关心 data 的接口（重命名等），允许 data 缺失。
    async fn send_no_data(&self, rb: RequestBuilder) -> Result<()> {
        let resp = rb.send().await?;
        let status = resp.status();
        let headers = resp.headers().clone();
        self.absorb_set_cookies(&headers);
        let bytes = resp.bytes().await?;
        if !status.is_success() {
            let text = String::from_utf8_lossy(&bytes);
            return Err(classify_api(
                status.as_u16() as i64,
                -1,
                format!("HTTP {status}: {}", truncate(&text, 200)),
            ));
        }
        let env: ApiEnvelope<Value> = serde_json::from_slice(&bytes)?;
        if env.status != 200 || env.code != 0 {
            return Err(classify_api(env.status, env.code, env.message));
        }
        Ok(())
    }

    // ---------- 账号 ----------

    /// 会员类型与容量信息。
    pub async fn member(&self) -> Result<MemberInfo> {
        let url = self.api_url(PATH_MEMBER, &[])?;
        let rb = self.with_cookie(self.http().get(url));
        self.send_json(rb).await
    }

    /// 基于当前 Cookie 获取账号信息。
    pub async fn account_info(&self) -> Result<AccountInfo> {
        let url = self.raw_url(&self.cfg.biz_base, PATH_ACCOUNT_INFO, &[])?;
        let rb = self.with_cookie(self.http().get(url));
        let resp = rb.send().await?;
        let status = resp.status();
        let headers = resp.headers().clone();
        self.absorb_set_cookies(&headers);
        let bytes = resp.bytes().await?;
        if !status.is_success() {
            return Err(ProtocolError::Api {
                status: status.as_u16() as i64,
                code: -1,
                message: format!("HTTP {status}"),
            });
        }
        let v: Value = serde_json::from_slice(&bytes)?;
        parse_account_response(&v)
    }

    // ---------- 登录（扫码） ----------

    /// 申请一次性二维码登录 token。
    pub async fn qr_token(&self) -> Result<String> {
        let request_id = pseudo_uuid();
        let url = self.raw_url(
            &self.cfg.cas_base,
            PATH_QR_TOKEN,
            &[
                ("client_id", QR_CLIENT_ID),
                ("v", "1.2"),
                ("request_id", &request_id),
            ],
        )?;
        let resp = self.http().get(url).send().await?;
        let bytes = resp.bytes().await?;
        let v: Value = serde_json::from_slice(&bytes)?;
        let status = v.get("status").and_then(Value::as_i64).unwrap_or(-1);
        if status != 2_000_000 {
            return Err(ProtocolError::Api {
                status,
                code: v.get("code").and_then(Value::as_i64).unwrap_or(-1),
                message: v
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("获取二维码 token 失败")
                    .to_string(),
            });
        }
        v.pointer("/data/members/token")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| ProtocolError::MissingData("data.members.token".to_string()))
    }

    /// 轮询扫码状态。
    pub async fn qr_poll(&self, token: &str) -> Result<QrPoll> {
        let request_id = pseudo_uuid();
        let url = self.raw_url(
            &self.cfg.cas_base,
            PATH_QR_TICKET,
            &[
                ("token", token),
                ("client_id", QR_CLIENT_ID),
                ("v", "1.2"),
                ("request_id", &request_id),
            ],
        )?;
        let resp = self.http().get(url).send().await?;
        let bytes = resp.bytes().await?;
        let v: Value = serde_json::from_slice(&bytes)?;
        let status = v.get("status").and_then(Value::as_i64).unwrap_or(-1);
        match status {
            2_000_000 => {
                let ticket = v
                    .pointer("/data/members/service_ticket")
                    .and_then(Value::as_str)
                    .ok_or_else(|| ProtocolError::MissingData("service_ticket".to_string()))?;
                Ok(QrPoll::Confirmed {
                    service_ticket: ticket.to_string(),
                })
            }
            5_000_4001 => Ok(QrPoll::Waiting),
            5_000_4002 => Ok(QrPoll::Expired),
            5_000_4004 => Ok(QrPoll::Cancelled),
            other => Err(ProtocolError::Api {
                status: other,
                code: v.get("code").and_then(Value::as_i64).unwrap_or(-1),
                message: v
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("扫码轮询返回未知状态")
                    .to_string(),
            }),
        }
    }

    /// 用 service ticket 换取登录 Cookie，并合并进当前会话。
    pub async fn exchange_ticket(&self, service_ticket: &str) -> Result<LoginSession> {
        let url = self.raw_url(
            &self.cfg.biz_base,
            PATH_ACCOUNT_INFO,
            &[("st", service_ticket), ("lw", "scan")],
        )?;
        let resp = self.http().get(url).send().await?;
        let status = resp.status();
        let headers = resp.headers().clone();
        self.absorb_set_cookies(&headers);
        let bytes = resp.bytes().await?;
        if !status.is_success() {
            return Err(ProtocolError::Api {
                status: status.as_u16() as i64,
                code: -1,
                message: format!("HTTP {status}"),
            });
        }
        let v: Value = serde_json::from_slice(&bytes)?;
        let account = parse_account_response(&v).ok();
        let cookies: Vec<(String, String)> = self
            .jar
            .read()
            .unwrap()
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        if cookies.is_empty() {
            return Err(ProtocolError::NotAuthenticated);
        }
        Ok(LoginSession { cookies, account })
    }

    // ---------- 文件管理 ----------

    /// 列出目录内容（`pdir_fid = "0"` 为根目录）。
    pub async fn list_dir(&self, pdir_fid: &str, page: u32, size: u32) -> Result<ListPage> {
        let page_s = page.max(1).to_string();
        let size_s = size.clamp(1, 100).to_string();
        let url = self.api_url(
            PATH_FILE_SORT,
            &[
                ("pdir_fid", pdir_fid),
                ("_page", &page_s),
                ("_size", &size_s),
                ("_fetch_total", "1"),
                ("_sort", "file_type:asc,updated_at:desc"),
            ],
        )?;
        let rb = self.with_cookie(self.http().get(url));
        let env = self.send_envelope::<ListData>(rb).await?;
        // 真实接口的 total 在顶层 metadata._total；假服务同时兼容 data.total
        let meta_total = env
            .metadata
            .as_ref()
            .and_then(|m| m.get("_total"))
            .and_then(serde_json::Value::as_u64);
        let mut data = Self::unpack(env)?;
        normalize_items(&mut data.list);
        let items_len = data.list.len() as u64;
        Ok(ListPage {
            total: meta_total.or(data.total).unwrap_or(items_len),
            items: data.list,
            page: page.max(1),
            size: size_s.parse().unwrap_or(100),
        })
    }

    /// 全盘搜索（服务端按文件名/内容关键词检索，跨目录）。
    pub async fn search_files(&self, keyword: &str, page: u32, size: u32) -> Result<ListPage> {
        let page_s = page.max(1).to_string();
        let size_s = size.clamp(1, 100).to_string();
        let url = self.api_url(
            PATH_FILE_SEARCH,
            &[
                ("q", keyword),
                ("_page", &page_s),
                ("_size", &size_s),
                ("_fetch_total", "1"),
            ],
        )?;
        let rb = self.with_cookie(self.http().get(url));
        let env = self.send_envelope::<ListData>(rb).await?;
        let meta_total = env
            .metadata
            .as_ref()
            .and_then(|m| m.get("_total"))
            .and_then(serde_json::Value::as_u64);
        let mut data = Self::unpack(env)?;
        normalize_items(&mut data.list);
        let items_len = data.list.len() as u64;
        Ok(ListPage {
            total: meta_total.or(data.total).unwrap_or(items_len),
            items: data.list,
            page: page.max(1),
            size: size_s.parse().unwrap_or(100),
        })
    }

    /// 移动文件/目录到目标目录。
    pub async fn move_files(&self, fids: &[String], to_pdir_fid: &str) -> Result<TaskAccepted> {
        let url = self.api_url(PATH_FILE_MOVE, &[])?;
        let body = json!({
            "action_type": 1,
            "exclude_fids": [],
            "filelist": fids,
            "to_pdir_fid": to_pdir_fid,
        });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        self.send_json(rb).await
    }

    /// 复制文件/目录到目标目录（返回异步 task_id）。
    pub async fn copy_files(&self, fids: &[String], to_pdir_fid: &str) -> Result<TaskAccepted> {
        let url = self.api_url(PATH_FILE_COPY, &[])?;
        let body = json!({
            "filelist": fids,
            "to_pdir_fid": to_pdir_fid,
        });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        self.send_json(rb).await
    }

    // ---------- 回收站 ----------

    /// 回收站列表（`data.list` + `data.total`，条目是回收站记录，带 record_id / move_recycle_at）。
    pub async fn list_recycle(&self, page: u32, size: u32) -> Result<ListPage> {
        let page_s = page.max(1).to_string();
        let size_s = size.clamp(1, 100).to_string();
        let url = self.api_url(
            PATH_RECYCLE_LIST,
            &[
                ("_page", &page_s),
                ("_size", &size_s),
                ("_fetch_total", "1"),
                ("_sort", "updated_at:desc"),
            ],
        )?;
        let rb = self.with_cookie(self.http().get(url));
        let env = self.send_envelope::<ListData>(rb).await?;
        let meta_total = env
            .metadata
            .as_ref()
            .and_then(|m| m.get("_total").or_else(|| m.get("_count")))
            .and_then(serde_json::Value::as_u64);
        let mut data = Self::unpack(env)?;
        normalize_items(&mut data.list);
        let items_len = data.list.len() as u64;
        Ok(ListPage {
            total: data.total.or(meta_total).unwrap_or(items_len),
            items: data.list,
            page: page.max(1),
            size: size_s.parse().unwrap_or(100),
        })
    }

    async fn recycle_action(&self, path: &str, record_ids: &[String]) -> Result<()> {
        if record_ids.is_empty() {
            return Ok(());
        }
        let url = self.api_url(path, &[])?;
        let body = json!({
            "select_mode": 2,
            "record_list": record_ids,
        });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        self.send_no_data(rb).await
    }

    /// 从回收站恢复条目（按 record_id）。
    pub async fn recycle_restore(&self, record_ids: &[String]) -> Result<()> {
        self.recycle_action(PATH_RECYCLE_RECOVER, record_ids).await
    }

    /// 从回收站彻底删除条目（按 record_id，不可恢复）。
    pub async fn recycle_remove(&self, record_ids: &[String]) -> Result<()> {
        self.recycle_action(PATH_RECYCLE_REMOVE, record_ids).await
    }

    /// 新建目录。
    pub async fn create_folder(&self, pdir_fid: &str, file_name: &str) -> Result<String> {
        let url = self.api_url(PATH_FILE_CREATE, &[])?;
        let body = json!({
            "pdir_fid": pdir_fid,
            "file_name": file_name,
            "dir_path": "",
            "dir_init_lock": false,
        });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        let data: CreateFolderData = self.send_json(rb).await?;
        Ok(data.fid)
    }

    /// 重命名文件/目录。
    pub async fn rename(&self, fid: &str, new_name: &str) -> Result<()> {
        let url = self.api_url(PATH_FILE_RENAME, &[("uc_param_str", "")])?;
        let body = json!({ "fid": fid, "file_name": new_name });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        self.send_no_data(rb).await
    }

    /// 删除文件/目录（服务端语义为移入回收站）。
    pub async fn delete(&self, fids: &[String]) -> Result<TaskAccepted> {
        let url = self.api_url(PATH_FILE_DELETE, &[])?;
        let body = json!({
            "action_type": 2,
            "exclude_fids": [],
            "filelist": fids,
        });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        self.send_json(rb).await
    }

    // ---------- 下载 ----------

    /// 获取文件下载信息（直链）。
    ///
    /// 真实接口为 `POST /file/download`，请求体 `{"fids": [...]}`，返回同序的入口数组。
    pub async fn download_info(&self, fid: &str) -> Result<DownloadEntry> {
        // 使用官方桌面客户端的公共参数（抓包实证，见 DOWNLOAD_CLIENT_QUERY）
        let url = self.raw_url(&self.cfg.api_base, PATH_FILE_DOWNLOAD, DOWNLOAD_CLIENT_QUERY)?;
        let body = json!({
            "fids": [fid],
            "dns_sw": "open",
            "cn_sw": "open",
            "ab_tag": "_",
            "support_error_code": ["41060"],
        });
        let rb = self.with_download_ua(self.with_cookie(self.http().post(url).json(&body)));
        let list: Vec<DownloadEntry> = self.send_json(rb).await?;
        list.into_iter()
            .next()
            .ok_or_else(|| ProtocolError::MissingData(format!("download entry for fid={fid}")))
    }

    /// 带可选 Range 的下载请求；返回的 `Response` 可 `.bytes_stream()` 流式读取。
    pub async fn fetch_download(
        &self,
        entry: &DownloadEntry,
        range_start: Option<u64>,
    ) -> Result<Response> {
        let mut rb = self.http().get(&entry.download_url);
        if let Some(start) = range_start {
            rb = rb.header(RANGE, format!("bytes={start}-"));
        }
        rb = self.with_download_ua(self.attach_cookie(rb, &entry.download_url));
        let resp = rb.send().await?;
        let status = resp.status();
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(ProtocolError::Api {
                status: status.as_u16() as i64,
                code: -1,
                message: format!("下载直链返回 HTTP {status}: {}", truncate(&text, 200)),
            });
        }
        Ok(resp)
    }

    /// 带闭区间 Range（`bytes=start-end`）的下载请求，用于多连接并行分片下载。
    /// 成功返回 206（或 200 表示服务端忽略 Range，由调用方按长度校验兜底）。
    pub async fn fetch_download_range(
        &self,
        entry: &DownloadEntry,
        start: u64,
        end: u64,
    ) -> Result<Response> {
        let mut rb = self.http().get(&entry.download_url)
            .header(RANGE, format!("bytes={start}-{end}"));
        rb = self.with_download_ua(self.attach_cookie(rb, &entry.download_url));
        let resp = rb.send().await?;
        let status = resp.status();
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(ProtocolError::Api {
                status: status.as_u16() as i64,
                code: -1,
                message: format!("分片下载返回 HTTP {status}: {}", truncate(&text, 200)),
            });
        }
        Ok(resp)
    }

    // ---------- 分享 ----------

    /// 解析分享链接：返回 pwd_id / stoken / 标题与根目录条目。
    pub async fn share_parse(&self, pwd_id: &str, passcode: Option<&str>) -> Result<ShareParsed> {
        let pass = passcode.unwrap_or("");
        let url = self.api_url(PATH_SHARE_INFO, &[("pwd_id", pwd_id), ("passcode", pass)])?;
        let rb = self.with_cookie(self.http().get(url));
        let env = self.send_envelope::<Value>(rb).await?;
        if env.status != 200 || env.code != 0 {
            return Err(ProtocolError::Api {
                status: env.status,
                code: env.code,
                message: env.message,
            });
        }
        let data = env.data.clone().unwrap_or(Value::Null);
        let pick = |keys: &[&str]| -> String {
            for k in keys {
                if let Some(s) = data.get(*k).and_then(Value::as_str) {
                    if !s.is_empty() {
                        return s.to_string();
                    }
                }
            }
            String::new()
        };
        let mut parsed = ShareParsed {
            pwd_id: pick(&["pwd_id"]),
            stoken: pick(&["stoken"]),
            title: pick(&["title", "share_name"]),
            passcode: pick(&["passcode"]).chars().take(8).collect(),
            files: Vec::new(),
        };
        if parsed.pwd_id.is_empty() {
            parsed.pwd_id = pwd_id.to_string();
        }
        // 根目录列表：部分返回直接在 data.list 里，也允许额外调用 /share/sort
        if let Some(arr) = data.get("list").and_then(Value::as_array) {
            if let Ok(mut items) = serde_json::from_value::<Vec<FileItem>>(Value::Array(arr.clone())) {
                normalize_items(&mut items);
                parsed.files = items;
            }
        }
        if parsed.files.is_empty() && !parsed.stoken.is_empty() {
            if let Ok((items, _)) = self.share_list(pwd_id, &parsed.stoken, "0", 1, 100).await {
                parsed.files = items;
            }
        }
        Ok(parsed)
    }

    /// 分享目录列表（`/share/sort`）。
    pub async fn share_list(
        &self,
        pwd_id: &str,
        stoken: &str,
        pdir_fid: &str,
        page: u32,
        size: u32,
    ) -> Result<(Vec<FileItem>, u64)> {
        let url = self.api_url(
            PATH_SHARE_SORT,
            &[
                ("pwd_id", pwd_id),
                ("stoken", stoken),
                ("pdir_fid", pdir_fid),
                ("_page", &page.to_string()),
                ("_size", &size.to_string()),
                ("_fetch_total", "1"),
                ("_sort", "file_type:asc,updated_at:desc"),
            ],
        )?;
        let rb = self.with_cookie(self.http().get(url));
        let env = self.send_envelope::<Value>(rb).await?;
        if env.status != 200 || env.code != 0 {
            return Err(ProtocolError::Api {
                status: env.status,
                code: env.code,
                message: env.message,
            });
        }
        let data = env.data.clone().unwrap_or(Value::Null);
        let mut items: Vec<FileItem> = data
            .get("list")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        normalize_items(&mut items);
        let total = env
            .metadata
            .as_ref()
            .and_then(|m| m.get("_total"))
            .and_then(Value::as_u64)
            .or_else(|| data.get("total").and_then(Value::as_u64))
            .unwrap_or(items.len() as u64);
        Ok((items, total))
    }

    /// 转存分享条目到自己的网盘目录。
    pub async fn share_save(
        &self,
        pwd_id: &str,
        stoken: &str,
        fids: &[String],
        to_pdir_fid: &str,
    ) -> Result<()> {
        let url = self.api_url(PATH_SHARE_SAVE, &[])?;
        let body = json!({
            "pwd_id": pwd_id,
            "stoken": stoken,
            "fid_list": fids,
            "to_pdir_fid": to_pdir_fid,
        });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        self.send_no_data(rb).await
    }

    /// 创建分享链接（有效期按天）。
    pub async fn share_create(
        &self,
        fids: &[String],
        title: &str,
        expire_days: i64,
        passcode: &str,
    ) -> Result<ShareCreated> {
        let url = self.api_url(PATH_SHARE_CREATE, &[])?;
        // 夸克网页端 expired_type：1=1天 2=7天 3=30天 4=永久
        let expired_type: i64 = match expire_days {
            d if d <= 1 => 1,
            d if d <= 7 => 2,
            d if d <= 30 => 3,
            _ => 4,
        };
        let body = json!({
            "fid_list": fids,
            "title": title,
            "url_type": 1,
            "expired_type": expired_type,
            "passcode": passcode,
            "support_error_code": ["41060"],
        });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        let env = self.send_envelope::<Value>(rb).await?;
        if env.status != 200 || env.code != 0 {
            return Err(ProtocolError::Api {
                status: env.status,
                code: env.code,
                message: env.message,
            });
        }
        let data = env.data.clone().unwrap_or(Value::Null);
        let share_id = data
            .get("share_id")
            .or_else(|| data.get("pwd_id"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let share_url = data
            .get("share_url")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("https://pan.quark.cn/s/{share_id}"));
        let code = data
            .get("passcode")
            .and_then(Value::as_str)
            .unwrap_or(passcode)
            .to_string();
        Ok(ShareCreated {
            share_id,
            share_url,
            passcode: code,
        })
    }

    /// 取消分享。
    pub async fn share_delete(&self, share_id: &str) -> Result<()> {
        let url = self.api_url(PATH_SHARE_DELETE, &[])?;
        let body = json!({ "share_ids": [share_id] });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        self.send_no_data(rb).await
    }

    // ---------- 上传（真实流程：pre → update/hash → upload/auth + OSS 分片 → CompleteMultipartUpload → finish） ----------

    /// 上传预检：确认父目录/文件名并分配 fid、task_id、OSS 上传会话。
    pub async fn upload_prepare(
        &self,
        pdir_fid: &str,
        file_name: &str,
        size: u64,
    ) -> Result<UploadPrepared> {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let url = self.api_url(PATH_UPLOAD_PRE, &[])?;
        let body = json!({
            "file_name": file_name,
            "size": size,
            "pdir_fid": pdir_fid,
            "format_type": guess_format_type(file_name),
            "ccp_hash_update": true,
            "l_created_at": now_ms,
            "l_updated_at": now_ms,
            "dir_name": "",
            "parallel_upload": false,
        });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        let env = self.send_envelope::<UploadPrepareData>(rb).await?;
        // 分片大小在顶层 metadata.part_size
        let part_size = env
            .metadata
            .as_ref()
            .and_then(|m| m.get("part_size"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let data = Self::unpack(env)?;
        if data.finish {
            return Ok(UploadPrepared::Rapid { fid: data.fid });
        }
        let upload_id = data
            .upload_id
            .ok_or_else(|| ProtocolError::MissingData("upload_id".to_string()))?;
        let part_size = if part_size > 0 { part_size } else { 8 * 1024 * 1024 };
        let mime_type = if data.format_type.is_empty() {
            guess_format_type(file_name).to_string()
        } else {
            data.format_type
        };
        Ok(UploadPrepared::NeedUpload(UploadSession {
            fid: data.fid,
            task_id: data.task_id,
            upload_id,
            auth_info: data.auth_info,
            upload_url: data.upload_url,
            bucket: data.bucket,
            obj_key: data.obj_key,
            mime_type,
            part_size,
            part_count: size.div_ceil(part_size) as u32,
            callback: data.callback.unwrap_or_default(),
        }))
    }

    /// 秒传哈希校验：返回 true 表示云端已有相同内容，可直接完成（无需分片）。
    pub async fn upload_hash(&self, md5: &str, sha1: &str, task_id: &str) -> Result<bool> {
        let url = self.api_url(PATH_UPLOAD_HASH, &[])?;
        let body = json!({ "md5": md5, "sha1": sha1, "task_id": task_id });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        let data: UploadHashData = self.send_json(rb).await?;
        Ok(data.finish)
    }

    /// 申请 OSS 临时授权（auth_key 作为 Authorization 头）。
    pub async fn upload_auth(
        &self,
        auth_info: &str,
        auth_meta: &str,
        task_id: &str,
    ) -> Result<String> {
        let url = self.api_url(PATH_UPLOAD_AUTH, &[])?;
        let body = json!({
            "auth_info": auth_info,
            "auth_meta": auth_meta,
            "task_id": task_id,
        });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        let data: UploadAuthData = self.send_json(rb).await?;
        Ok(data.auth_key)
    }

    /// 上传单个分片：先取 OSS 临时授权，再 PUT 分片，返回 ETag 响应头原值。
    pub async fn upload_part(
        &self,
        session: &UploadSession,
        part_number: u32,
        data: Bytes,
    ) -> Result<String> {
        let utc_time = httpdate::fmt_http_date(SystemTime::now());
        let auth_meta = format!(
            "PUT\n\n{}\n{}\nx-oss-date:{}\nx-oss-user-agent:{}\n/{}/{}?partNumber={}&uploadId={}",
            session.mime_type,
            utc_time,
            utc_time,
            OSS_USER_AGENT,
            session.bucket,
            session.obj_key,
            part_number,
            session.upload_id
        );
        let auth_key = self
            .upload_auth(&session.auth_info, &auth_meta, &session.task_id)
            .await?;
        let url = format!(
            "{}?partNumber={part_number}&uploadId={}",
            oss_object_url(session),
            session.upload_id
        );
        let rb = self.http().put(&url)
            .header("Authorization", auth_key)
            .header("Content-Type", &session.mime_type)
            .header("x-oss-date", &utc_time)
            .header("x-oss-user-agent", OSS_USER_AGENT)
            .body(data);
        let rb = self.attach_cookie(rb, &url);
        let resp = rb.send().await?;
        let status = resp.status();
        let etag = resp
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let bytes = resp.bytes().await?;
        if !status.is_success() {
            let text = String::from_utf8_lossy(&bytes);
            return Err(ProtocolError::Api {
                status: status.as_u16() as i64,
                code: -1,
                message: format!("分片上传返回 HTTP {status}: {}", truncate(&text, 200)),
            });
        }
        etag.ok_or_else(|| ProtocolError::MissingData("part etag".to_string()))
    }

    /// 合并分片（CompleteMultipartUpload），etags 为分片 1..N 的 ETag 原值。
    pub async fn upload_commit(&self, session: &UploadSession, etags: &[String]) -> Result<()> {
        let mut xml = String::from(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<CompleteMultipartUpload>\n",
        );
        for (idx, etag) in etags.iter().enumerate() {
            xml.push_str(&format!(
                "<Part>\n<PartNumber>{}</PartNumber>\n<ETag>{}</ETag>\n</Part>\n",
                idx + 1,
                etag
            ));
        }
        xml.push_str("</CompleteMultipartUpload>");

        let content_md5 =
            base64::engine::general_purpose::STANDARD.encode(Md5::digest(xml.as_bytes()));
        let callback_b64 = base64::engine::general_purpose::STANDARD
            .encode(serde_json::to_vec(&session.callback)?);
        let utc_time = httpdate::fmt_http_date(SystemTime::now());
        let auth_meta = format!(
            "POST\n{}\napplication/xml\n{}\nx-oss-callback:{}\nx-oss-date:{}\nx-oss-user-agent:{}\n/{}/{}?uploadId={}",
            content_md5,
            utc_time,
            callback_b64,
            utc_time,
            OSS_USER_AGENT,
            session.bucket,
            session.obj_key,
            session.upload_id
        );
        let auth_key = self
            .upload_auth(&session.auth_info, &auth_meta, &session.task_id)
            .await?;
        let url = format!("{}?uploadId={}", oss_object_url(session), session.upload_id);
        let rb = self.http().post(&url)
            .header("Authorization", auth_key)
            .header("Content-MD5", content_md5)
            .header("Content-Type", "application/xml")
            .header("x-oss-callback", callback_b64)
            .header("x-oss-date", utc_time)
            .header("x-oss-user-agent", OSS_USER_AGENT)
            .body(xml);
        let rb = self.attach_cookie(rb, &url);
        let resp = rb.send().await?;
        let status = resp.status();
        let bytes = resp.bytes().await?;
        if !status.is_success() {
            let text = String::from_utf8_lossy(&bytes);
            return Err(ProtocolError::Api {
                status: status.as_u16() as i64,
                code: -1,
                message: format!("合并分片返回 HTTP {status}: {}", truncate(&text, 200)),
            });
        }
        Ok(())
    }

    /// 通知夸克业务侧上传完成。
    pub async fn upload_finish(&self, obj_key: &str, task_id: &str) -> Result<()> {
        let url = self.api_url(PATH_UPLOAD_FINISH, &[])?;
        let body = json!({ "obj_key": obj_key, "task_id": task_id });
        let rb = self.with_cookie(self.http().post(url).json(&body));
        self.send_no_data(rb).await
    }
}

const OSS_USER_AGENT: &str = "aliyun-sdk-js/6.6.1 Chrome 98.0.4758.80 on Windows 10 64-bit";

/// 真实接口 `upload_url` 形如 `http://pds.quark.cn`（内网地址），需去掉协议后拼成
/// `https://{bucket}.{host}/{obj_key}`（例：`https://ul-sz.pds.quark.cn/...`）。
/// 本地 testkit 返回 `http://127.0.0.1:PORT/oss/{upload_id}`，按原样作为基址以便无账号测试。
fn oss_object_url(session: &UploadSession) -> String {
    let raw = session.upload_url.trim().trim_end_matches('/');
    let host = raw
        .strip_prefix("https://")
        .or_else(|| raw.strip_prefix("http://"))
        .unwrap_or(raw);
    let key = session.obj_key.trim_start_matches('/');
    if host.starts_with("127.0.0.1") || host.starts_with("localhost") {
        format!("{raw}/{key}")
    } else {
        format!("https://{}.{host}/{key}", session.bucket)
    }
}

fn guess_format_type(file_name: &str) -> &'static str {
    let ext = file_name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "txt" | "log" => "text/plain",
        "md" => "text/markdown",
        "json" => "application/json",
        "html" | "htm" => "text/html",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "gz" | "tar" | "tgz" => "application/gzip",
        _ => "application/octet-stream",
    }
}

/// 解析 `/account/info` 的响应（兼容 `{status, code, data}` 与 `{success, data}` 两种形态）。
fn parse_account_response(v: &Value) -> Result<AccountInfo> {
    if let Some(status) = v.get("status").and_then(Value::as_i64) {
        if status != 200 && status != 2_000_000 {
            return Err(ProtocolError::Api {
                status,
                code: v.get("code").and_then(Value::as_i64).unwrap_or(-1),
                message: v
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("账号接口返回失败")
                    .to_string(),
            });
        }
    }
    if v.get("success").and_then(Value::as_bool) == Some(false) {
        return Err(ProtocolError::NotAuthenticated);
    }
    let data = v
        .get("data")
        .ok_or_else(|| ProtocolError::MissingData("account info data".to_string()))?;
    Ok(serde_json::from_value(data.clone()).unwrap_or_default())
}

fn truncate(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

/// 夸克列表接口的时间戳为毫秒（13 位），统一归一化为秒（10 位）；
/// 假服务/旧数据若已是秒则原样保留。
fn normalize_ts(ts: u64) -> u64 {
    if ts > 100_000_000_000 {
        ts / 1000
    } else {
        ts
    }
}

fn normalize_items(items: &mut [FileItem]) {
    for item in items.iter_mut() {
        item.created_at = item.created_at.map(normalize_ts);
        item.updated_at = item.updated_at.map(normalize_ts);
        item.move_recycle_at = item.move_recycle_at.map(normalize_ts);
        // 夸克以 file_type == 0 表示目录；搜索接口个别条目可能省略 dir 字段
        if item.file_type == Some(0) {
            item.dir = true;
        }
    }
}

fn pseudo_uuid() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{nanos:032x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_config_points_every_base_to_same_origin() {
        let cfg = ClientConfig::local("http://127.0.0.1:18080/");
        assert_eq!(cfg.api_base, "http://127.0.0.1:18080/1/clouddrive");
        assert_eq!(cfg.cas_base, "http://127.0.0.1:18080");
        assert_eq!(cfg.biz_base, "http://127.0.0.1:18080");
    }

    #[test]
    fn cookie_only_sent_to_quark_or_localhost() {
        let client = QuarkClient::from_cookie(Some("__pus=abc")).unwrap();
        assert!(client.should_send_cookie("https://drive-pc.quark.cn/1/clouddrive/member"));
        assert!(client.should_send_cookie("https://dl-pc-1.pds.quark.cn/file?sig=1"));
        assert!(client.should_send_cookie("http://127.0.0.1:18080/cdn/f1"));
        assert!(!client.should_send_cookie("https://evil.example.com/steal"));
        assert!(!client.should_send_cookie("https://notquark.cn.example.com/x"));
    }

    #[test]
    fn parses_account_response_shapes() {
        let a = parse_account_response(&json!({
            "status": 200, "code": 0,
            "data": {"nickname": "测试用户", "avatar": "https://a/b.png", "uid": "u-1", "mobile": "138****0000"}
        }))
        .unwrap();
        assert_eq!(a.nickname, "测试用户");
        assert_eq!(a.uid, "u-1");

        let b = parse_account_response(&json!({
            "success": true,
            "data": {"nickname": "N"}
        }))
        .unwrap();
        assert_eq!(b.nickname, "N");

        assert!(matches!(
            parse_account_response(&json!({"success": false, "message": "not login"})),
            Err(ProtocolError::NotAuthenticated)
        ));
    }

    #[test]
    fn member_remaining_saturates() {
        let m = MemberInfo {
            member_type: "NORMAL".into(),
            capacity: 10,
            used_capacity: 20,
        };
        assert_eq!(m.remaining(), 0);
    }

    #[test]
    fn download_requests_use_desktop_ua() {
        let client = QuarkClient::from_cookie(None).unwrap();
        let rb = client.with_download_ua(
            client.http().get("https://drive-pc.quark.cn/1/clouddrive/file/download"),
        );
        let req = rb.build().unwrap();
        assert_eq!(
            req.headers()
                .get(reqwest::header::USER_AGENT)
                .and_then(|v| v.to_str().ok()),
            Some(DOWNLOAD_USER_AGENT)
        );
        assert!(DOWNLOAD_USER_AGENT.contains("quark-cloud-drive/2.5.40"));
        assert!(DOWNLOAD_USER_AGENT.contains("QuarkPC/7.7.0.839"));
        assert!(!DEFAULT_USER_AGENT.contains("quark-cloud-drive"));
    }
}

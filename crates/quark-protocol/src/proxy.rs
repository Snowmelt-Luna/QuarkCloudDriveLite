//! 网络代理配置与构建：跟随系统 / 直连 / 手动 HTTP(S) / 手动 SOCKS5。
//!
//! 代理配置在运行时可变：`QuarkClient::apply_proxy` 会按新配置重建内部
//! `reqwest::Client`，后续请求立即生效，进行中的请求自然结束。
//! 代理密码不落 SQLite，由桌面端从系统钥匙串取出后传入内存。

use std::fmt;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use url::Url;

use crate::error::{ProtocolError, Result};

/// 代理连通性探测目标（夸克网盘网页入口，不涉及登录态）。
const PROBE_URL: &str = "https://pan.quark.cn/";
/// 探测请求使用的浏览器 UA。
const PROBE_USER_AGENT: &str = concat!(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Quark-Clouddrive-Lite/",
    env!("CARGO_PKG_VERSION")
);

/// 代理模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ProxyMode {
    /// 跟随系统代理（Windows / macOS 系统代理设置与环境变量，由 reqwest `system-proxy` 特性提供）。
    #[default]
    System,
    /// 直连，忽略系统代理与环境变量。
    Direct,
    /// 手动 HTTP(S) 代理。
    Http,
    /// 手动 SOCKS5 代理（`socks5h`，域名交由代理端解析）。
    Socks5,
}

/// 代理设置（运行时结构）。`password` 仅存在于内存，不参与序列化。
#[derive(Clone, Serialize, Deserialize, Default)]
pub struct ProxySettings {
    pub mode: ProxyMode,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    /// 代理密码：不持久化、不序列化、不打印
    #[serde(skip)]
    pub password: String,
}

impl fmt::Debug for ProxySettings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProxySettings")
            .field("mode", &self.mode)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field(
                "password",
                &if self.password.is_empty() {
                    "<empty>"
                } else {
                    "<redacted>"
                },
            )
            .finish()
    }
}

impl ProxySettings {
    pub fn new(mode: ProxyMode) -> Self {
        Self {
            mode,
            ..Default::default()
        }
    }

    /// 校验手动代理配置；返回可直接展示给用户的中文错误。
    pub fn validate(&self) -> std::result::Result<(), String> {
        match self.mode {
            ProxyMode::System | ProxyMode::Direct => Ok(()),
            ProxyMode::Http | ProxyMode::Socks5 => {
                let host = self.host.trim();
                if host.is_empty() {
                    return Err("代理主机不能为空".to_string());
                }
                if host
                    .chars()
                    .any(|c| c.is_whitespace() || matches!(c, '/' | '\\' | '?' | '#' | '@' | ':'))
                {
                    return Err(
                        "代理主机格式无效：只填主机名或 IP，不要包含协议、端口或路径".to_string()
                    );
                }
                if self.port == 0 {
                    return Err("代理端口需在 1–65535 之间".to_string());
                }
                Ok(())
            }
        }
    }

    /// 构造 `reqwest::Proxy`；System / Direct 返回 `None`，由 [`build_http_client`] 决定系统代理或 no_proxy。
    fn build_proxy(&self) -> std::result::Result<Option<reqwest::Proxy>, String> {
        let scheme = match self.mode {
            ProxyMode::System | ProxyMode::Direct => return Ok(None),
            ProxyMode::Http => "http",
            ProxyMode::Socks5 => "socks5h",
        };
        let host = self.host.trim();
        let mut url = Url::parse(&format!("{scheme}://{host}:{}", self.port))
            .map_err(|e| format!("代理地址无效：{e}"))?;
        if !self.username.is_empty() {
            let _ = url.set_username(&self.username);
            if self.password.is_empty() {
                let _ = url.set_password(None);
            } else {
                let _ = url.set_password(Some(&self.password));
            }
        }
        let mut proxy = reqwest::Proxy::all(url).map_err(|e| format!("代理配置无效：{e}"))?;
        if self.mode == ProxyMode::Http && !self.username.is_empty() {
            proxy = proxy.basic_auth(&self.username, &self.password);
        }
        Ok(Some(proxy))
    }
}

/// 按代理配置构建 HTTP 客户端（统一 UA、Referer 与连接超时）。
pub fn build_http_client(proxy: &ProxySettings, user_agent: &str) -> Result<reqwest::Client> {
    proxy.validate().map_err(ProtocolError::Proxy)?;
    let mut builder = reqwest::Client::builder()
        .user_agent(user_agent)
        .default_headers({
            let mut h = reqwest::header::HeaderMap::new();
            // 真账号实测：带浏览器 UA + pan.quark.cn Referer 最贴近网页端请求
            h.insert(
                reqwest::header::REFERER,
                reqwest::header::HeaderValue::from_static("https://pan.quark.cn/"),
            );
            h
        })
        .connect_timeout(Duration::from_secs(15));
    builder = match proxy.mode {
        // reqwest 开启 system-proxy 特性后默认读取系统代理设置与环境变量
        ProxyMode::System => builder,
        ProxyMode::Direct => builder.no_proxy(),
        ProxyMode::Http | ProxyMode::Socks5 => {
            let configured = proxy
                .build_proxy()
                .map_err(ProtocolError::Proxy)?
                .ok_or_else(|| ProtocolError::Proxy("代理配置缺失".to_string()))?;
            builder.proxy(configured)
        }
    };
    builder.build().map_err(ProtocolError::Http)
}

/// 代理连通性测试结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyProbeResult {
    pub ok: bool,
    pub status: Option<u16>,
    pub elapsed_ms: u64,
    pub message: String,
}

/// 用候选代理配置访问夸克网页入口，验证代理链路是否可用（不涉及账号与文件）。
pub async fn probe_proxy(proxy: &ProxySettings) -> std::result::Result<ProxyProbeResult, String> {
    proxy.validate()?;
    let http = build_http_client(proxy, PROBE_USER_AGENT).map_err(|e| e.to_string())?;
    let started = Instant::now();
    match http
        .get(PROBE_URL)
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let elapsed = started.elapsed().as_millis() as u64;
            if status >= 500 {
                Ok(ProxyProbeResult {
                    ok: false,
                    status: Some(status),
                    elapsed_ms: elapsed,
                    message: format!("目标服务器暂时不可用（HTTP {status}）"),
                })
            } else {
                Ok(ProxyProbeResult {
                    ok: true,
                    status: Some(status),
                    elapsed_ms: elapsed,
                    message: format!("连接成功（HTTP {status}，{elapsed} ms）"),
                })
            }
        }
        Err(e) => {
            let reason = if e.is_timeout() {
                "请求超时，请检查代理地址、端口与网络".to_string()
            } else if e.is_connect() {
                "无法连接到代理或目标服务器，请检查代理是否运行".to_string()
            } else {
                e.to_string()
            };
            Err(format!("连接失败：{reason}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_manual_proxy_fields() {
        let mut s = ProxySettings::new(ProxyMode::Http);
        assert!(s.validate().is_err(), "空主机应校验失败");
        s.host = "127.0.0.1".into();
        s.port = 0;
        assert!(s.validate().is_err(), "端口 0 应校验失败");
        s.port = 7890;
        assert!(s.validate().is_ok());
        // 主机内含协议或路径应被拒绝
        s.host = "http://127.0.0.1".into();
        assert!(s.validate().is_err());
        // 系统 / 直连不要求 host/port
        assert!(ProxySettings::new(ProxyMode::System).validate().is_ok());
        assert!(ProxySettings::new(ProxyMode::Direct).validate().is_ok());
    }

    #[test]
    fn builds_clients_for_all_proxy_modes() {
        for mode in [
            ProxyMode::System,
            ProxyMode::Direct,
            ProxyMode::Http,
            ProxyMode::Socks5,
        ] {
            let mut s = ProxySettings::new(mode);
            s.host = "127.0.0.1".into();
            s.port = 7890;
            assert!(
                build_http_client(&s, "test-agent").is_ok(),
                "模式 {mode:?} 应能构建客户端"
            );
        }
        let mut with_auth = ProxySettings::new(ProxyMode::Http);
        with_auth.host = "127.0.0.1".into();
        with_auth.port = 7890;
        with_auth.username = "user name".into();
        with_auth.password = "p@ss:word".into();
        assert!(build_http_client(&with_auth, "test-agent").is_ok());
        let mut socks_auth = ProxySettings::new(ProxyMode::Socks5);
        socks_auth.host = "127.0.0.1".into();
        socks_auth.port = 7890;
        socks_auth.username = "user".into();
        socks_auth.password = "pass".into();
        assert!(build_http_client(&socks_auth, "test-agent").is_ok());
    }

    #[test]
    fn debug_output_redacts_password() {
        let mut s = ProxySettings::new(ProxyMode::Http);
        s.host = "127.0.0.1".into();
        s.port = 7890;
        s.username = "alice".into();
        s.password = "super-secret".into();
        let dbg = format!("{s:?}");
        assert!(dbg.contains("alice"));
        assert!(!dbg.contains("super-secret"));
        assert!(dbg.contains("redacted"));
    }
}

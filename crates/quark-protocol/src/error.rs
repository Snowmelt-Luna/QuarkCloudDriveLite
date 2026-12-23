use thiserror::Error;

/// 协议层统一错误。
#[derive(Debug, Error)]
pub enum ProtocolError {
    #[error("HTTP 请求失败: {0}")]
    Http(#[from] reqwest::Error),

    #[error("URL 解析失败: {0}")]
    Url(#[from] url::ParseError),

    #[error("响应 JSON 解析失败: {0}")]
    Json(#[from] serde_json::Error),

    /// 登录态失效（HTTP 401 或业务码 31001 / "require login"）。
    /// Display 以固定标记开头，便于 Tauri 命令层统一识别并推送 `auth-expired` 事件。
    #[error("AUTH_EXPIRED: 登录态已失效（{message}）")]
    Unauthorized { code: i64, message: String },

    /// 业务 API 返回非成功状态（status/code 非 0）
    #[error("夸克接口返回错误: status={status}, code={code}, message={message}")]
    Api {
        status: i64,
        code: i64,
        message: String,
    },

    /// 返回结构缺少 data 字段
    #[error("夸克接口返回结构缺少 data 字段: {0}")]
    MissingData(String),

    #[error("登录态缺失或已失效")]
    NotAuthenticated,

    #[error("二维码状态异常: {0}")]
    Qr(String),

    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),
}

impl ProtocolError {
    /// 是否为登录态失效错误。
    pub fn is_auth_expired(&self) -> bool {
        matches!(self, Self::Unauthorized { .. })
    }
}

/// 根据 HTTP 状态码 / 业务返回码区分登录态失效与普通接口错误。
pub fn classify_api(status: i64, code: i64, message: String) -> ProtocolError {
    let lower = message.to_ascii_lowercase();
    let expired = status == 401
        || code == 31001
        || lower.contains("require login")
        || lower.contains("not login")
        || lower.contains("login expired")
        || message.contains("登录已失效")
        || message.contains("未登录");
    if expired {
        ProtocolError::Unauthorized { code, message }
    } else {
        ProtocolError::Api {
            status,
            code,
            message,
        }
    }
}

pub type Result<T, E = ProtocolError> = std::result::Result<T, E>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_expired_session() {
        assert!(classify_api(401, -1, "unauthorized".into()).is_auth_expired());
        assert!(classify_api(200, 31001, "require login [guest]".into()).is_auth_expired());
        assert!(classify_api(200, 31001, "require login [guest]".into())
            .to_string()
            .starts_with("AUTH_EXPIRED:"));
        assert!(!classify_api(200, 31005, "file not found".into()).is_auth_expired());
    }
}

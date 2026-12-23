//! 版本更新检查：读取 GitHub Releases 最新正式版本（只做提示与跳转，不做自动下载安装）。

use std::time::Duration;

use serde::{Deserialize, Serialize};

/// GitHub 最新 Release 的摘要信息。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseInfo {
    pub tag_name: String,
    pub html_url: String,
    #[serde(default)]
    pub published_at: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub body: String,
}

const LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/Snowmelt-Luna/quark-clouddrive-lite/releases/latest";
/// 更新说明截断长度，避免把大段 Markdown 整体传给前端。
const MAX_NOTES_CHARS: usize = 1200;

/// 拉取最新 Release；`http` 来自已应用代理设置的客户端，因此检查更新同样遵循代理配置。
pub async fn fetch_latest_release(http: &reqwest::Client) -> std::result::Result<ReleaseInfo, String> {
    let resp = http
        .get(LATEST_RELEASE_URL)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "检查更新失败：请求超时，请检查网络或代理设置".to_string()
            } else {
                format!("检查更新失败：{e}")
            }
        })?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!(
            "检查更新失败：GitHub 返回 HTTP {}",
            status.as_u16()
        ));
    }
    let mut info: ReleaseInfo = resp
        .json()
        .await
        .map_err(|e| format!("解析版本信息失败：{e}"))?;
    if info.body.chars().count() > MAX_NOTES_CHARS {
        info.body = info.body.chars().take(MAX_NOTES_CHARS).collect::<String>() + "…";
    }
    Ok(info)
}

/// 将 `v1.2.0` / `1.2.0` 形式解析为数字三段（忽略预发布后缀）。
pub fn parse_version(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().unwrap_or("0").parse().ok()?;
    let patch = parts.next().unwrap_or("0").parse().ok()?;
    Some((major, minor, patch))
}

/// `latest` 是否比 `current` 更新。
pub fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions() {
        assert_eq!(parse_version("v1.2.0"), Some((1, 2, 0)));
        assert_eq!(parse_version("1.2.0-rc.1"), Some((1, 2, 0)));
        assert!(is_newer("v1.2.0", "1.1.3"));
        assert!(!is_newer("v1.1.3", "1.1.3"));
        assert!(!is_newer("v1.1.2", "1.1.3"));
        assert!(!is_newer("not-a-version", "1.1.3"));
    }
}

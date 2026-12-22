//! Cookie 字符串 / Set-Cookie 头的解析与合并。
//!
//! 夸克网页端使用 HttpOnly Cookie（`__pus`、`__kps`、`__uid`、`__puus` 等），
//! 其中 `__puus` 会在会话期间轮换，需要把 Set-Cookie 中的新值合并回本地会话。

use std::collections::BTreeMap;

/// 将 `a=1; b=2` 形式的 Cookie 头解析为有序 map。
pub fn parse_cookie_header(raw: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for part in raw.split(';') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        if let Some((k, v)) = part.split_once('=') {
            let k = k.trim();
            if !k.is_empty() {
                map.insert(k.to_string(), v.trim().to_string());
            }
        }
    }
    map
}

/// 将 Cookie map 序列化为 `a=1; b=2` 形式的请求头。
pub fn serialize_cookie_header(map: &BTreeMap<String, String>) -> String {
    map.iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ")
}

/// 从单个 Set-Cookie 头中取出 `name=value` 对。
pub fn parse_set_cookie(header_value: &str) -> Option<(String, String)> {
    let first = header_value.split(';').next()?.trim();
    let (k, v) = first.split_once('=')?;
    let k = k.trim();
    if k.is_empty() {
        return None;
    }
    Some((k.to_string(), v.trim().to_string()))
}

/// 将响应里的多个 Set-Cookie 合并进会话，返回发生变化的 Cookie 名。
pub fn merge_set_cookies(
    jar: &mut BTreeMap<String, String>,
    headers: &[String],
) -> Vec<String> {
    let mut changed = Vec::new();
    for h in headers {
        if let Some((k, v)) = parse_set_cookie(h) {
            if !v.is_empty() && jar.get(&k) != Some(&v) {
                jar.insert(k.clone(), v);
                changed.push(k);
            }
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_round_trips_cookie_header() {
        let jar = parse_cookie_header("__pus=abc; __uid=u1; __puus=x=y;");
        assert_eq!(jar.get("__pus").map(String::as_str), Some("abc"));
        assert_eq!(jar.get("__uid").map(String::as_str), Some("u1"));
        assert_eq!(jar.get("__puus").map(String::as_str), Some("x=y"));
        let s = serialize_cookie_header(&jar);
        assert_eq!(s, "__pus=abc; __puus=x=y; __uid=u1");
    }

    #[test]
    fn merges_rotated_puus_from_set_cookie() {
        let mut jar = parse_cookie_header("__pus=abc; __puus=old");
        let changed = merge_set_cookies(
            &mut jar,
            &[
                "__puus=new; Path=/; HttpOnly; Secure".to_string(),
                "__kps=k1; Path=/".to_string(),
            ],
        );
        assert_eq!(jar.get("__puus").map(String::as_str), Some("new"));
        assert_eq!(jar.get("__kps").map(String::as_str), Some("k1"));
        assert_eq!(changed.len(), 2);
        assert!(changed.contains(&"__puus".to_string()));
        assert!(changed.contains(&"__kps".to_string()));
        // 相同值不视为变化
        let changed = merge_set_cookies(&mut jar, &["__puus=new; Path=/".to_string()]);
        assert!(changed.is_empty());
    }
}

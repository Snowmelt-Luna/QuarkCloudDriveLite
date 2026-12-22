//! 双向同步规划（纯逻辑，可在无网络环境下单测）。
//!
//! M0 阶段先确定"给定本地/远端快照 → 产出同步动作"的冲突规则：
//! - 仅本地有 → 上传
//! - 仅远端有 → 下载
//! - 两边都有且指纹一致 → 跳过
//! - 两边都有但内容不同 → 冲突，保留两份（本地原件不动，远端版本另存一份副本名，
//!   再由上层把本地版本上传覆盖）
//!
//! 真正的目录扫描/传输编排在 M5 接入 `TransferEngine`。

use std::collections::BTreeMap;

/// 本地文件快照条目。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    /// 修改时间（Unix 毫秒）
    pub modified_ms: i64,
    pub md5: Option<String>,
}

/// 远端文件快照条目。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    /// 修改时间（Unix 毫秒）
    pub updated_ms: i64,
    pub md5: Option<String>,
}

/// 同步动作。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncAction {
    /// 上传本地文件到远端
    Upload { name: String },
    /// 从远端下载到本地
    Download { name: String },
    /// 冲突：保留两份。远端版本以 `remote_copy_name` 下载到本地，本地版本保持原名并按需上传覆盖远端原名
    ConflictKeepBoth {
        name: String,
        remote_copy_name: String,
    },
    /// 已一致，无需操作
    InSync { name: String },
}

/// 简单文件名清洗（同步条目名不允许包含路径分隔符）。
pub fn is_safe_entry_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
}

/// 生成冲突副本名：`报告.docx` → `报告.conflict-remote-20261222-201530.docx`
pub fn conflict_copy_name(original: &str, unix_ms: i64) -> String {
    let (stem, ext) = match original.rfind('.') {
        Some(idx) if idx > 0 => (&original[..idx], &original[idx..]),
        _ => (original, ""),
    };
    let secs = (unix_ms / 1000).max(0);
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (y, m, d) = civil_from_days(days);
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;
    format!("{stem}.conflict-remote-{y:04}{m:02}{d:02}-{hh:02}{mm:02}{ss:02}{ext}")
}

/// Howard Hinnant 的 days → civil date 算法。
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn same_content(local: &LocalEntry, remote: &RemoteEntry) -> bool {
    if local.is_dir || remote.is_dir {
        return local.is_dir && remote.is_dir;
    }
    if local.size != remote.size {
        return false;
    }
    match (&local.md5, &remote.md5) {
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
        // 无哈希可比较时，用大小 + 修改时间近似（2 秒容差）
        _ => (local.modified_ms - remote.updated_ms).abs() <= 2_000,
    }
}

/// 根据本地/远端目录快照生成同步计划（按名称字典序，保证确定性）。
pub fn plan_sync(
    local: &BTreeMap<String, LocalEntry>,
    remote: &BTreeMap<String, RemoteEntry>,
    now_unix_ms: i64,
) -> Vec<SyncAction> {
    let mut names: Vec<&String> = local.keys().chain(remote.keys()).collect();
    names.sort();
    names.dedup();
    let mut actions = Vec::new();
    for name in names {
        if !is_safe_entry_name(name) {
            continue;
        }
        match (local.get(name), remote.get(name)) {
            (Some(l), None) => {
                if !l.is_dir {
                    actions.push(SyncAction::Upload { name: name.clone() });
                }
            }
            (None, Some(r)) => {
                if !r.is_dir {
                    actions.push(SyncAction::Download { name: name.clone() });
                }
            }
            (Some(l), Some(r)) => {
                if same_content(l, r) {
                    actions.push(SyncAction::InSync { name: name.clone() });
                } else {
                    actions.push(SyncAction::ConflictKeepBoth {
                        name: name.clone(),
                        remote_copy_name: conflict_copy_name(name, now_unix_ms),
                    });
                }
            }
            (None, None) => {}
        }
    }
    actions
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local(name: &str, size: u64, md5: &str, mtime: i64) -> LocalEntry {
        LocalEntry {
            name: name.into(),
            is_dir: false,
            size,
            modified_ms: mtime,
            md5: Some(md5.into()),
        }
    }

    fn remote(name: &str, size: u64, md5: &str, mtime: i64) -> RemoteEntry {
        RemoteEntry {
            name: name.into(),
            is_dir: false,
            size,
            updated_ms: mtime,
            md5: Some(md5.into()),
        }
    }

    #[test]
    fn plans_upload_download_in_sync_and_conflict() {
        let mut l = BTreeMap::new();
        let mut r = BTreeMap::new();
        l.insert("only_local.txt".into(), local("only_local.txt", 10, "aa", 1_000));
        r.insert("only_remote.txt".into(), remote("only_remote.txt", 20, "bb", 1_000));
        l.insert("same.txt".into(), local("same.txt", 5, "cc", 1_000));
        r.insert("same.txt".into(), remote("same.txt", 5, "cc", 1_000));
        l.insert("conflict.txt".into(), local("conflict.txt", 7, "dd", 1_000));
        r.insert("conflict.txt".into(), remote("conflict.txt", 8, "ee", 1_000));

        let actions = plan_sync(&l, &r, 1_767_000_000_000);
        assert!(actions.contains(&SyncAction::Upload { name: "only_local.txt".into() }));
        assert!(actions.contains(&SyncAction::Download { name: "only_remote.txt".into() }));
        assert!(actions.contains(&SyncAction::InSync { name: "same.txt".into() }));
        let conflict = actions
            .iter()
            .find(|a| matches!(a, SyncAction::ConflictKeepBoth { .. }))
            .unwrap();
        match conflict {
            SyncAction::ConflictKeepBoth { name, remote_copy_name } => {
                assert_eq!(name, "conflict.txt");
                assert!(remote_copy_name.starts_with("conflict.conflict-remote-"));
                assert!(remote_copy_name.ends_with(".txt"));
            }
            _ => unreachable!(),
        }
    }

    #[test]
    fn conflict_name_keeps_extension_and_handles_no_extension() {
        let n = conflict_copy_name("a.txt", 0);
        assert!(n.starts_with("a.conflict-remote-") && n.ends_with(".txt"));
        let n2 = conflict_copy_name("README", 0);
        assert!(n2.starts_with("README.conflict-remote-"));
        assert!(!n2.ends_with('.'));
    }

    #[test]
    fn rejects_unsafe_names() {
        assert!(is_safe_entry_name("a.txt"));
        assert!(!is_safe_entry_name("../a.txt"));
        assert!(!is_safe_entry_name("a/b.txt"));
        assert!(!is_safe_entry_name(""));
    }
}

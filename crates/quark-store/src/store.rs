//! SQLite 持久化：传输任务、设置、同步对。
//!
//! 只保存"业务元数据"，不保存 Cookie 等敏感凭据（凭据见 `credentials` 模块）。

use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::error::Result;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS tasks (
    id           TEXT PRIMARY KEY,
    kind         TEXT NOT NULL CHECK (kind IN ('upload', 'download')),
    fid          TEXT,
    file_name    TEXT NOT NULL,
    local_path   TEXT NOT NULL,
    parent_fid   TEXT NOT NULL DEFAULT '0',
    total_size   INTEGER NOT NULL DEFAULT 0,
    transferred  INTEGER NOT NULL DEFAULT 0,
    state        TEXT NOT NULL CHECK (state IN ('queued','running','paused','done','failed','cancelled')),
    error        TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    extra        TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_state ON tasks(state);
CREATE INDEX IF NOT EXISTS idx_tasks_created ON tasks(created_at);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_pairs (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    local_dir     TEXT NOT NULL,
    remote_fid    TEXT NOT NULL,
    remote_path   TEXT NOT NULL DEFAULT '/',
    interval_secs INTEGER,
    created_at    INTEGER NOT NULL,
    last_sync_at  INTEGER
);

CREATE TABLE IF NOT EXISTS shares (
    id           TEXT PRIMARY KEY,
    title        TEXT NOT NULL,
    file_name    TEXT NOT NULL DEFAULT '',
    size         INTEGER NOT NULL DEFAULT 0,
    share_url    TEXT NOT NULL DEFAULT '',
    passcode     TEXT NOT NULL DEFAULT '',
    expire_days  INTEGER NOT NULL DEFAULT 7,
    created_at   INTEGER NOT NULL
);
"#;

/// 传输方向。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferKind {
    Upload,
    Download,
}

impl TransferKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Upload => "upload",
            Self::Download => "download",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "upload" => Some(Self::Upload),
            "download" => Some(Self::Download),
            _ => None,
        }
    }
}

/// 传输任务状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferState {
    Queued,
    Running,
    Paused,
    Done,
    Failed,
    Cancelled,
}

impl TransferState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Paused => "paused",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "queued" => Some(Self::Queued),
            "running" => Some(Self::Running),
            "paused" => Some(Self::Paused),
            "done" => Some(Self::Done),
            "failed" => Some(Self::Failed),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }

    /// 处于终态，不再自动恢复。
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Cancelled)
    }
}

/// 传输任务。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TransferTask {
    pub id: String,
    pub kind: TransferKind,
    /// 远端 fid：下载为源文件；上传完成后回填为云端新 fid。
    pub fid: Option<String>,
    pub file_name: String,
    /// 本地路径：下载为目标文件；上传为源文件。
    pub local_path: String,
    /// 远端父目录 fid：下载为来源目录；上传为目标目录。
    pub parent_fid: String,
    pub total_size: u64,
    pub transferred: u64,
    pub state: TransferState,
    pub error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    /// 上传会话等附加状态（JSON 字符串）。
    pub extra: Option<String>,
}

impl TransferTask {
    /// 创建一条新的排队任务（时间戳取当前）。
    pub fn new(
        kind: TransferKind,
        fid: Option<String>,
        file_name: impl Into<String>,
        local_path: impl Into<String>,
        parent_fid: impl Into<String>,
        total_size: u64,
    ) -> Self {
        let now = now_unix();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            kind,
            fid,
            file_name: file_name.into(),
            local_path: local_path.into(),
            parent_fid: parent_fid.into(),
            total_size,
            transferred: 0,
            state: TransferState::Queued,
            error: None,
            created_at: now,
            updated_at: now,
            extra: None,
        }
    }
}

/// 同步对：本地目录 ↔ 网盘目录。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncPair {
    pub id: String,
    pub name: String,
    pub local_dir: String,
    pub remote_fid: String,
    pub remote_path: String,
    /// 定时扫描间隔（秒）；None 表示仅手动触发。
    pub interval_secs: Option<i64>,
    pub created_at: i64,
    pub last_sync_at: Option<i64>,
}

/// 分享记录：本机保存"我创建的分享"用于列表展示与取消。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShareRecord {
    pub id: String,
    pub title: String,
    pub file_name: String,
    pub size: u64,
    pub share_url: String,
    pub passcode: String,
    pub expire_days: i64,
    pub created_at: i64,
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 全局存储句柄（内部用互斥锁串行化 SQLite 访问）。
pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    /// 打开磁盘数据库；父目录不存在时自动创建。
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        // WAL + NORMAL 足够安全，且避免每次进度 UPDATE 都 fsync，显著降低下载写库开销
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.execute_batch(SCHEMA)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// 打开内存数据库（测试用）。
    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(SCHEMA)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    // ---------- 任务 ----------

    pub fn insert_task(&self, task: &TransferTask) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "INSERT INTO tasks (id, kind, fid, file_name, local_path, parent_fid, total_size, transferred, state, error, created_at, updated_at, extra)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                task.id,
                task.kind.as_str(),
                task.fid,
                task.file_name,
                task.local_path,
                task.parent_fid,
                task.total_size as i64,
                task.transferred as i64,
                task.state.as_str(),
                task.error,
                task.created_at,
                task.updated_at,
                task.extra,
            ],
        )?;
        Ok(())
    }

    pub fn get_task(&self, id: &str) -> Result<Option<TransferTask>> {
        let task = self
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT id, kind, fid, file_name, local_path, parent_fid, total_size, transferred, state, error, created_at, updated_at, extra
                 FROM tasks WHERE id = ?1",
                params![id],
                map_task_row,
            )
            .optional()?;
        Ok(task.map(|r| r).transpose()?)
    }

    pub fn list_tasks(&self) -> Result<Vec<TransferTask>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, kind, fid, file_name, local_path, parent_fid, total_size, transferred, state, error, created_at, updated_at, extra
             FROM tasks ORDER BY created_at ASC, rowid ASC",
        )?;
        let rows = stmt.query_map([], map_task_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row??);
        }
        Ok(out)
    }

    pub fn tasks_in_states(&self, states: &[TransferState]) -> Result<Vec<TransferTask>> {
        Ok(self
            .list_tasks()?
            .into_iter()
            .filter(|t| states.contains(&t.state))
            .collect())
    }

    pub fn update_task_progress(&self, id: &str, transferred: u64, total_size: u64) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "UPDATE tasks SET transferred = ?2, total_size = ?3, updated_at = ?4 WHERE id = ?1",
            params![id, transferred as i64, total_size as i64, now_unix()],
        )?;
        Ok(())
    }

    pub fn update_task_state(
        &self,
        id: &str,
        state: TransferState,
        error: Option<&str>,
    ) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "UPDATE tasks SET state = ?2, error = ?3, updated_at = ?4 WHERE id = ?1",
            params![id, state.as_str(), error, now_unix()],
        )?;
        Ok(())
    }

    pub fn update_task_fid(&self, id: &str, fid: Option<&str>) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "UPDATE tasks SET fid = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, fid, now_unix()],
        )?;
        Ok(())
    }

    pub fn update_task_extra(&self, id: &str, extra: Option<&str>) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "UPDATE tasks SET extra = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, extra, now_unix()],
        )?;
        Ok(())
    }

    pub fn delete_task(&self, id: &str) -> Result<bool> {
        let n = self
            .conn
            .lock()
            .unwrap()
            .execute("DELETE FROM tasks WHERE id = ?1", params![id])?;
        Ok(n > 0)
    }

    /// 启动时调用：把上次进程异常退出时残留的 `running` 任务重置为 `paused`，
    /// 交由上层按断点信息恢复。
    pub fn reset_running_to_paused(&self) -> Result<usize> {
        let n = self.conn.lock().unwrap().execute(
            "UPDATE tasks SET state = 'paused', updated_at = ?1 WHERE state = 'running'",
            params![now_unix()],
        )?;
        Ok(n)
    }

    // ---------- 设置 ----------

    pub fn get_setting(&self, key: &str) -> Result<Option<String>> {
        let v = self
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Ok(v)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    // ---------- 同步对 ----------

    pub fn upsert_sync_pair(&self, pair: &SyncPair) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "INSERT INTO sync_pairs (id, name, local_dir, remote_fid, remote_path, interval_secs, created_at, last_sync_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                local_dir = excluded.local_dir,
                remote_fid = excluded.remote_fid,
                remote_path = excluded.remote_path,
                interval_secs = excluded.interval_secs,
                last_sync_at = excluded.last_sync_at",
            params![
                pair.id,
                pair.name,
                pair.local_dir,
                pair.remote_fid,
                pair.remote_path,
                pair.interval_secs,
                pair.created_at,
                pair.last_sync_at,
            ],
        )?;
        Ok(())
    }

    pub fn list_sync_pairs(&self) -> Result<Vec<SyncPair>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, local_dir, remote_fid, remote_path, interval_secs, created_at, last_sync_at
             FROM sync_pairs ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(SyncPair {
                id: r.get(0)?,
                name: r.get(1)?,
                local_dir: r.get(2)?,
                remote_fid: r.get(3)?,
                remote_path: r.get(4)?,
                interval_secs: r.get(5)?,
                created_at: r.get(6)?,
                last_sync_at: r.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn delete_sync_pair(&self, id: &str) -> Result<bool> {
        let n = self
            .conn
            .lock()
            .unwrap()
            .execute("DELETE FROM sync_pairs WHERE id = ?1", params![id])?;
        Ok(n > 0)
    }

    /// 更新同步对的最近同步时间。
    pub fn touch_sync_pair(&self, id: &str, last_sync_at: i64) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "UPDATE sync_pairs SET last_sync_at = ?2 WHERE id = ?1",
            params![id, last_sync_at],
        )?;
        Ok(())
    }

    // ---------- 分享记录 ----------

    pub fn upsert_share(&self, rec: &ShareRecord) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "INSERT INTO shares (id, title, file_name, size, share_url, passcode, expire_days, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                file_name = excluded.file_name,
                size = excluded.size,
                share_url = excluded.share_url,
                passcode = excluded.passcode,
                expire_days = excluded.expire_days",
            params![
                rec.id,
                rec.title,
                rec.file_name,
                rec.size as i64,
                rec.share_url,
                rec.passcode,
                rec.expire_days,
                rec.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn list_shares(&self) -> Result<Vec<ShareRecord>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, title, file_name, size, share_url, passcode, expire_days, created_at
             FROM shares ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ShareRecord {
                id: r.get(0)?,
                title: r.get(1)?,
                file_name: r.get(2)?,
                size: r.get::<_, i64>(3)?.max(0) as u64,
                share_url: r.get(4)?,
                passcode: r.get(5)?,
                expire_days: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn delete_share(&self, id: &str) -> Result<bool> {
        let n = self
            .conn
            .lock()
            .unwrap()
            .execute("DELETE FROM shares WHERE id = ?1", params![id])?;
        Ok(n > 0)
    }
}

fn map_task_row(row: &Row<'_>) -> rusqlite::Result<Result<TransferTask>> {
    let kind: String = row.get(1)?;
    let state: String = row.get(8)?;
    let id: String = row.get(0)?;
    let kind = match TransferKind::parse(&kind) {
        Some(k) => k,
        None => return Ok(Err(crate::error::StoreError::Credential(format!("非法任务类型 {kind} (task {id})")))),
    };
    let state = match TransferState::parse(&state) {
        Some(s) => s,
        None => {
            return Ok(Err(crate::error::StoreError::Credential(format!(
                "非法任务状态 {state} (task {id})"
            ))))
        }
    };
    let total: i64 = row.get(6)?;
    let transferred: i64 = row.get(7)?;
    Ok(Ok(TransferTask {
        id,
        kind,
        fid: row.get(2)?,
        file_name: row.get(3)?,
        local_path: row.get(4)?,
        parent_fid: row.get(5)?,
        total_size: total.max(0) as u64,
        transferred: transferred.max(0) as u64,
        state,
        error: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        extra: row.get(12)?,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_crud_and_progress_round_trip() {
        let store = Store::open_in_memory().unwrap();
        let mut t = TransferTask::new(
            TransferKind::Download,
            Some("fid-1".into()),
            "a.bin",
            "C:/tmp/a.bin",
            "0",
            1024,
        );
        store.insert_task(&t).unwrap();
        store.update_task_progress(&t.id, 512, 1024).unwrap();
        store.update_task_state(&t.id, TransferState::Running, None).unwrap();
        t.state = TransferState::Running;
        t.transferred = 512;
        let loaded = store.get_task(&t.id).unwrap().unwrap();
        assert_eq!(loaded, t);
    }

    #[test]
    fn reset_running_to_paused_on_startup() {
        let store = Store::open_in_memory().unwrap();
        let a = TransferTask::new(TransferKind::Upload, None, "a", "C:/a", "0", 1);
        let b = TransferTask::new(TransferKind::Download, Some("f".into()), "b", "C:/b", "0", 2);
        store.insert_task(&a).unwrap();
        store.insert_task(&b).unwrap();
        store.update_task_state(&a.id, TransferState::Running, None).unwrap();
        store.update_task_state(&b.id, TransferState::Done, None).unwrap();
        assert_eq!(store.reset_running_to_paused().unwrap(), 1);
        assert_eq!(store.get_task(&a.id).unwrap().unwrap().state, TransferState::Paused);
        assert_eq!(store.get_task(&b.id).unwrap().unwrap().state, TransferState::Done);
    }

    #[test]
    fn settings_and_sync_pairs_persist() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.get_setting("download_dir").unwrap(), None);
        store.set_setting("download_dir", "D:/Downloads").unwrap();
        store.set_setting("download_dir", "E:/Downloads").unwrap();
        assert_eq!(
            store.get_setting("download_dir").unwrap().as_deref(),
            Some("E:/Downloads")
        );

        let pair = SyncPair {
            id: "p1".into(),
            name: "文档".into(),
            local_dir: "D:/docs".into(),
            remote_fid: "dir-1".into(),
            remote_path: "/文档".into(),
            interval_secs: Some(300),
            created_at: 1,
            last_sync_at: None,
        };
        store.upsert_sync_pair(&pair).unwrap();
        let pairs = store.list_sync_pairs().unwrap();
        assert_eq!(pairs, vec![pair]);
        assert!(store.delete_sync_pair("p1").unwrap());
        assert!(store.list_sync_pairs().unwrap().is_empty());
    }

    #[test]
    fn delete_task_removes_row() {
        let store = Store::open_in_memory().unwrap();
        let t = TransferTask::new(TransferKind::Download, Some("f".into()), "x", "C:/x", "0", 3);
        store.insert_task(&t).unwrap();
        assert!(store.delete_task(&t.id).unwrap());
        assert!(store.get_task(&t.id).unwrap().is_none());
        assert!(!store.delete_task(&t.id).unwrap());
    }
}

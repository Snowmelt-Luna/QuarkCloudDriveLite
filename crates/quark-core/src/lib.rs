//! 业务核心层：文件哈希、传输引擎（上传/下载/断点/重试）、同步规划。

pub mod error;
pub mod hash;
pub mod sync;
pub mod transfer;

pub use error::{CoreError, Result};
pub use hash::{hash_file, hash_file_async, FileDigest};
pub use sync::{
    conflict_copy_name, is_safe_entry_name, plan_sync, LocalEntry, RemoteEntry, SyncAction,
};
pub use transfer::{sanitize_file_name, EngineSettings, TransferEngine, TransferEvent};

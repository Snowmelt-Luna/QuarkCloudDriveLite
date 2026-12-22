//! 存储层：SQLite 元数据持久化 + 系统钥匙串/加密文件凭据存储。

pub mod credentials;
pub mod error;
pub mod store;

pub use credentials::{CredentialBackend, CredentialStore, SERVICE_NAME, SESSION_COOKIE_KEY};
pub use error::{Result, StoreError};
pub use store::{ShareRecord, Store, SyncPair, TransferKind, TransferState, TransferTask};

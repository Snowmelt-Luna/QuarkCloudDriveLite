//! 夸克网盘协议层：端点、Cookie 会话、数据模型与异步客户端。
//!
//! 本 crate 只负责"把 HTTP 接口封装成类型安全的异步方法"，
//! 不关心任务持久化、并发调度与 UI。

pub mod client;
pub mod cookie;
pub mod endpoints;
pub mod error;
pub mod model;

pub use client::{ClientConfig, QuarkClient};
pub use error::{ProtocolError, Result};
pub use model::*;

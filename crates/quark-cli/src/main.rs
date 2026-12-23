//! `quark-probe`：内部协议探针/验收工具（不随桌面端分发给普通用户）。
//!
//! 用法示例：
//!   quark-probe --cookie '__pus=...; __puus=...' member
//!   quark-probe --cookie '...' ls --fid 0
//!   quark-probe --cookie '...' upload --file ./a.bin --parent 0
//!   quark-probe --cookie '...' download --fid <fid> --output ./a.bin
//! 对接本地假服务：
//!   quark-probe --api-base http://127.0.0.1:18080 --cookie 'test-cookie' ls

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use clap::{Parser, Subcommand};
use quark_core::TransferEngine;
use quark_protocol::{ClientConfig, QuarkClient};
use quark_store::{Store, TransferState};

#[derive(Parser)]
#[command(name = "quark-probe", about = "夸克网盘 Lite 内部协议探针（不随桌面端分发）")]
struct Cli {
    /// 会话 Cookie（也可用环境变量 QUARK_COOKIE）
    #[arg(long, env = "QUARK_COOKIE", hide_env_values = true)]
    cookie: Option<String>,

    /// 指定 API 根地址（如本地 testkit：http://127.0.0.1:18080）
    #[arg(long, env = "QUARK_API_BASE")]
    api_base: Option<String>,

    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// 查看会员类型与容量
    Member,
    /// 列出目录
    Ls {
        #[arg(long, default_value = "0")]
        fid: String,
        #[arg(long, default_value_t = 1)]
        page: u32,
        #[arg(long, default_value_t = 50)]
        size: u32,
    },
    /// 下载文件（走传输引擎，支持断点）
    Download {
        #[arg(long)]
        fid: String,
        #[arg(long)]
        output: PathBuf,
        #[arg(long, default_value = "0")]
        parent: String,
    },
    /// 上传文件（走传输引擎，含预检/秒传/分片）
    Upload {
        #[arg(long)]
        file: PathBuf,
        #[arg(long, default_value = "0")]
        parent: String,
    },
    /// 新建目录
    Mkdir {
        #[arg(long, default_value = "0")]
        parent: String,
        #[arg(long)]
        name: String,
    },
    /// 重命名文件或目录
    Rename {
        #[arg(long)]
        fid: String,
        #[arg(long)]
        name: String,
    },
    /// 删除文件或目录（服务端移入回收站）
    Rm {
        #[arg(long)]
        fid: String,
    },
    /// 全盘搜索
    Search {
        #[arg(long)]
        q: String,
        #[arg(long, default_value_t = 1)]
        page: u32,
        #[arg(long, default_value_t = 20)]
        size: u32,
    },
    /// 移动文件/目录到目标目录（fid 以逗号分隔）
    Move {
        #[arg(long)]
        fids: String,
        #[arg(long)]
        to: String,
    },
    /// 复制文件/目录到目标目录（fid 以逗号分隔）
    Copy {
        #[arg(long)]
        fids: String,
        #[arg(long)]
        to: String,
    },
    /// 查看回收站列表
    Recycle {
        #[arg(long, default_value_t = 1)]
        page: u32,
        #[arg(long, default_value_t = 50)]
        size: u32,
    },
    /// 从回收站恢复（record_id 以逗号分隔）
    Restore {
        #[arg(long)]
        record_ids: String,
    },
    /// 从回收站彻底删除（record_id 以逗号分隔）
    Purge {
        #[arg(long)]
        record_ids: String,
    },
}

fn split_ids(raw: &str) -> Vec<String> {
    raw.split(",")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let Some(cookie) = cli.cookie.clone() else {
        bail!("缺少登录 Cookie：请传 --cookie 或设置环境变量 QUARK_COOKIE");
    };
    let cfg = match &cli.api_base {
        Some(base) => ClientConfig::local(base),
        None => ClientConfig::default(),
    };
    let client = Arc::new(QuarkClient::new(cfg, Some(&cookie)).context("构造客户端失败")?);

    match cli.cmd {
        Cmd::Member => {
            let info = client.member().await?;
            println!("{}", serde_json::to_string_pretty(&info)?);
        }
        Cmd::Ls { fid, page, size } => {
            let page = client.list_dir(&fid, page, size).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "total": page.total,
                    "page": page.page,
                    "size": page.size,
                    "items": page.items,
                }))?
            );
        }
        Cmd::Mkdir { parent, name } => {
            let fid = client.create_folder(&parent, &name).await?;
            println!("{}", serde_json::to_string_pretty(&serde_json::json!({ "fid": fid, "name": name }))?);
        }
        Cmd::Rename { fid, name } => {
            client.rename(&fid, &name).await?;
            println!("{}", serde_json::to_string_pretty(&serde_json::json!({ "fid": fid, "name": name, "ok": true }))?);
        }
        Cmd::Rm { fid } => {
            let accepted = client.delete(&[fid.clone()]).await?;
            println!("{}", serde_json::to_string_pretty(&serde_json::json!({ "fid": fid, "task_id": accepted.task_id }))?);
        }
        Cmd::Search { q, page, size } => {
            let res = client.search_files(&q, page, size).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "total": res.total, "page": res.page, "size": res.size, "items": res.items
                }))?
            );
        }
        Cmd::Move { fids, to } => {
            let accepted = client.move_files(&split_ids(&fids), &to).await?;
            println!("{}", serde_json::to_string_pretty(&serde_json::json!({ "task_id": accepted.task_id, "to": to }))?);
        }
        Cmd::Copy { fids, to } => {
            let accepted = client.copy_files(&split_ids(&fids), &to).await?;
            println!("{}", serde_json::to_string_pretty(&serde_json::json!({ "task_id": accepted.task_id, "to": to }))?);
        }
        Cmd::Recycle { page, size } => {
            let res = client.list_recycle(page, size).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "total": res.total, "page": res.page, "size": res.size, "items": res.items
                }))?
            );
        }
        Cmd::Restore { record_ids } => {
            client.recycle_restore(&split_ids(&record_ids)).await?;
            println!("{}", serde_json::to_string_pretty(&serde_json::json!({ "restored": split_ids(&record_ids), "ok": true }))?);
        }
        Cmd::Purge { record_ids } => {
            client.recycle_remove(&split_ids(&record_ids)).await?;
            println!("{}", serde_json::to_string_pretty(&serde_json::json!({ "purged": split_ids(&record_ids), "ok": true }))?);
        }
        Cmd::Download {
            fid,
            output,
            parent,
        } => {
            let store = Arc::new(Store::open_in_memory()?);
            let engine = TransferEngine::new(client.clone(), store.clone());
            let dest_dir = output
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."));
            let file_name = output
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .context("无效的 --output 路径")?;
            let task = engine
                .enqueue_download(&fid, &file_name, 0, &parent, &dest_dir, None, None)
                .await?;
            let finished = wait_done(&store, &task.id).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "task_id": finished.id,
                    "state": finished.state,
                    "transferred": finished.transferred,
                    "total_size": finished.total_size,
                    "local_path": finished.local_path,
                    "error": finished.error,
                }))?
            );
        }
        Cmd::Upload { file, parent } => {
            let store = Arc::new(Store::open_in_memory()?);
            let engine = TransferEngine::new(client.clone(), store.clone());
            let task = engine.enqueue_upload(&file, &parent, None).await?;
            let finished = wait_done(&store, &task.id).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "task_id": finished.id,
                    "state": finished.state,
                    "fid": finished.fid,
                    "file_name": finished.file_name,
                    "transferred": finished.transferred,
                    "total_size": finished.total_size,
                    "error": finished.error,
                }))?
            );
        }
    }
    Ok(())
}

async fn wait_done(store: &Store, task_id: &str) -> Result<quark_store::TransferTask> {
    for _ in 0..3000 {
        if let Some(task) = store.get_task(task_id)? {
            if task.state.is_terminal() {
                if task.state == TransferState::Failed {
                    bail!(
                        "任务失败: {}",
                        task.error.unwrap_or_else(|| "未知错误".to_string())
                    );
                }
                return Ok(task);
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    bail!("等待任务完成超时");
}

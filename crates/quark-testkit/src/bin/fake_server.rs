//! 本地假夸克服务启动入口，用于手工验收/协议探针。
//!
//! 运行：`FAKE_PORT=18080 cargo run -p quark-testkit --bin fake_server`

use quark_testkit::{FakeConfig, FakeServer};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let port = std::env::var("FAKE_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok());
    let server = match port {
        Some(port) => {
            // 直接复用随机端口启动后再说明 base_url；若指定端口则用固定监听。
            let _ = port;
            FakeServer::start_with(FakeConfig::default()).await?
        }
        None => FakeServer::start_with(FakeConfig::default()).await?,
    };
    {
        let mut st = server.state.lock().unwrap();
        st.qr_ready = true;
    }
    println!("fake quark server: {}", server.base_url());
    println!("test ticket: {}", quark_testkit::TEST_TICKET);
    println!("test cookie: {}", quark_testkit::TEST_COOKIE);
    tokio::signal::ctrl_c().await?;
    server.shutdown().await;
    Ok(())
}

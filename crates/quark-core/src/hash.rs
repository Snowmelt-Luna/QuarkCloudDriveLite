//! 本地文件哈希：流式计算 MD5 + SHA1（夸克上传预检/快传所需）。

use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use md5::Md5;
use sha1::{Digest, Sha1};

const BUFFER_SIZE: usize = 1024 * 1024;

/// 文件指纹。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileDigest {
    pub size: u64,
    pub md5: String,
    pub sha1: String,
}

/// 同步流式哈希（会阻塞当前线程，异步环境请用 [`hash_file_async`]）。
pub fn hash_file(path: &Path) -> io::Result<FileDigest> {
    let mut file = File::open(path)?;
    let mut md5 = Md5::new();
    let mut sha1 = Sha1::new();
    let mut buf = vec![0u8; BUFFER_SIZE];
    let mut size: u64 = 0;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        md5.update(&buf[..n]);
        sha1.update(&buf[..n]);
    }
    Ok(FileDigest {
        size,
        md5: hex::encode(md5.finalize()),
        sha1: hex::encode(sha1.finalize()),
    })
}

/// 在阻塞线程池中计算文件哈希。
pub async fn hash_file_async(path: PathBuf) -> io::Result<FileDigest> {
    tokio::task::spawn_blocking(move || hash_file(&path))
        .await
        .map_err(|e| io::Error::other(format!("哈希线程异常: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_known_digests() {
        let path = std::env::temp_dir().join(format!("qdr-hash-{}.txt", uuid_like()));
        std::fs::write(&path, b"hello").unwrap();
        let d = hash_file(&path).unwrap();
        assert_eq!(d.size, 5);
        assert_eq!(d.md5, "5d41402abc4b2a76b9719d911017c592");
        assert_eq!(d.sha1, "aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434d");
        let _ = std::fs::remove_file(&path);
    }

    fn uuid_like() -> u128 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    }
}

//! 凭据存储：优先系统钥匙串，失败/不可用时降级为本地口令加密文件。
//!
//! 加密文件格式（JSON）：每个 key 一条 `{ salt, nonce, ciphertext }`。
//! 密钥由主密码经 Argon2id 派生，密文为 XChaCha20-Poly1305。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use argon2::Argon2;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};

use crate::error::{Result, StoreError};

/// 系统钥匙串中的服务名。
pub const SERVICE_NAME: &str = "cn.quark-clouddrive-lite";
/// 兼容旧品牌写入的钥匙串条目：读取时可回退，写入只使用新服务名。
const LEGACY_SERVICES: &[&str] = &["cn.quarkclouddrive.lite", "cn.quarkdiskrs.desktop"];
/// 登录会话 Cookie 的凭据键名。
pub const SESSION_COOKIE_KEY: &str = "session-cookie";

/// 实际生效的存储后端。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialBackend {
    SystemKeyring,
    EncryptedFile,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct FileSecret {
    salt: String,
    nonce: String,
    ciphertext: String,
}

/// 凭据仓库。
pub struct CredentialStore {
    service: String,
    fallback_file: PathBuf,
    master_password: Option<String>,
    use_keyring: bool,
}

impl CredentialStore {
    /// 正常构造：优先系统钥匙串，`master_password` 用于降级加密文件。
    pub fn new(fallback_file: impl Into<PathBuf>, master_password: Option<String>) -> Self {
        Self {
            service: SERVICE_NAME.to_string(),
            fallback_file: fallback_file.into(),
            master_password,
            use_keyring: true,
        }
    }

    /// 仅使用加密文件（测试或无桌面环境场景）。
    pub fn file_only(fallback_file: impl Into<PathBuf>, master_password: String) -> Self {
        Self {
            service: SERVICE_NAME.to_string(),
            fallback_file: fallback_file.into(),
            master_password: Some(master_password),
            use_keyring: false,
        }
    }

    /// 写入凭据；返回实际生效的后端。
    pub fn save(&self, key: &str, secret: &str) -> Result<CredentialBackend> {
        if self.use_keyring {
            match self.keyring_entry(key).and_then(|e| {
                e.set_password(secret)
                    .map_err(|err| StoreError::Credential(err.to_string()))
            }) {
                Ok(()) => return Ok(CredentialBackend::SystemKeyring),
                Err(err) => {
                    if self.master_password.is_none() {
                        return Err(StoreError::Credential(format!(
                            "系统钥匙串写入失败且未配置降级主密码: {err}"
                        )));
                    }
                    // 继续尝试加密文件降级
                }
            }
        }
        self.write_encrypted(key, secret)?;
        Ok(CredentialBackend::EncryptedFile)
    }

    /// 读取凭据；不存在返回 `None`。
    pub fn load(&self, key: &str) -> Result<Option<(String, CredentialBackend)>> {
        if self.use_keyring {
            match self.keyring_entry(key).and_then(|e| match e.get_password() {
                Ok(p) => Ok(Some(p)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(err) => Err(StoreError::Credential(err.to_string())),
            }) {
                Ok(Some(secret)) => return Ok(Some((secret, CredentialBackend::SystemKeyring))),
                Ok(None) => {}
                Err(_) => {
                    // 钥匙串不可用，尝试降级文件
                }
            }
            // 兼容升级前品牌写入的旧服务名条目
            for legacy in LEGACY_SERVICES {
                if let Ok(entry) = keyring::Entry::new(legacy, key) {
                    if let Ok(secret) = entry.get_password() {
                        return Ok(Some((secret, CredentialBackend::SystemKeyring)));
                    }
                }
            }
        }
        Ok(self
            .read_encrypted(key)?
            .map(|secret| (secret, CredentialBackend::EncryptedFile)))
    }

    /// 删除凭据（两个后端都清）。
    pub fn delete(&self, key: &str) -> Result<()> {
        let mut first_err: Option<StoreError> = None;
        if self.use_keyring {
            if let Ok(entry) = self.keyring_entry(key) {
                match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => {}
                    Err(err) => first_err = Some(StoreError::Credential(err.to_string())),
                }
            }
            for legacy in LEGACY_SERVICES {
                if let Ok(entry) = keyring::Entry::new(legacy, key) {
                    let _ = entry.delete_credential();
                }
            }
        }
        let file_res = self.remove_from_file(key);
        match (first_err, file_res) {
            (Some(e), _) => Err(e),
            (None, Err(e)) => Err(e),
            (None, Ok(())) => Ok(()),
        }
    }

    fn keyring_entry(&self, key: &str) -> Result<keyring::Entry> {
        keyring::Entry::new(&self.service, key).map_err(|e| StoreError::Credential(e.to_string()))
    }

    // ---------- 加密文件后端 ----------

    fn read_file_map(&self) -> Result<BTreeMap<String, FileSecret>> {
        if !self.fallback_file.exists() {
            return Ok(BTreeMap::new());
        }
        let raw = std::fs::read_to_string(&self.fallback_file)?;
        if raw.trim().is_empty() {
            return Ok(BTreeMap::new());
        }
        Ok(serde_json::from_str(&raw)?)
    }

    fn write_file_map(&self, map: &BTreeMap<String, FileSecret>) -> Result<()> {
        if let Some(parent) = self.fallback_file.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let raw = serde_json::to_string_pretty(map)?;
        let tmp = self.fallback_file.with_extension("json.tmp");
        std::fs::write(&tmp, raw.as_bytes())?;
        restrict_permissions(&tmp)?;
        std::fs::rename(&tmp, &self.fallback_file)?;
        Ok(())
    }

    fn write_encrypted(&self, key: &str, secret: &str) -> Result<()> {
        let password = self
            .master_password
            .as_deref()
            .ok_or_else(|| StoreError::Credential("未配置降级主密码".to_string()))?;
        let sealed = encrypt_secret(password, secret)?;
        let mut map = self.read_file_map()?;
        map.insert(key.to_string(), sealed);
        self.write_file_map(&map)
    }

    fn read_encrypted(&self, key: &str) -> Result<Option<String>> {
        let map = self.read_file_map()?;
        let Some(sealed) = map.get(key) else {
            return Ok(None);
        };
        let password = self
            .master_password
            .as_deref()
            .ok_or_else(|| StoreError::Credential("加密凭据需要主密码".to_string()))?;
        Ok(Some(decrypt_secret(password, sealed)?))
    }

    fn remove_from_file(&self, key: &str) -> Result<()> {
        let mut map = self.read_file_map()?;
        if map.remove(key).is_some() {
            self.write_file_map(&map)?;
        }
        Ok(())
    }
}

fn restrict_permissions(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

fn derive_key(password: &str, salt: &[u8]) -> Result<[u8; 32]> {
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| StoreError::Credential(format!("Argon2 密钥派生失败: {e}")))?;
    Ok(key)
}

fn encrypt_secret(password: &str, plaintext: &str) -> Result<FileSecret> {
    let mut salt = [0u8; 16];
    let mut nonce = [0u8; 24];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut nonce);
    let key = derive_key(password, &salt)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key)
        .map_err(|e| StoreError::Credential(format!("初始化加密器失败: {e}")))?;
    let ciphertext = cipher
        .encrypt(XNonce::from_slice(&nonce), plaintext.as_bytes())
        .map_err(|e| StoreError::Credential(format!("加密失败: {e}")))?;
    Ok(FileSecret {
        salt: B64.encode(salt),
        nonce: B64.encode(nonce),
        ciphertext: B64.encode(ciphertext),
    })
}

fn decrypt_secret(password: &str, sealed: &FileSecret) -> Result<String> {
    let salt = B64
        .decode(&sealed.salt)
        .map_err(|e| StoreError::Credential(format!("salt 解码失败: {e}")))?;
    let nonce = B64
        .decode(&sealed.nonce)
        .map_err(|e| StoreError::Credential(format!("nonce 解码失败: {e}")))?;
    let ciphertext = B64
        .decode(&sealed.ciphertext)
        .map_err(|e| StoreError::Credential(format!("密文解码失败: {e}")))?;
    if nonce.len() != 24 {
        return Err(StoreError::Credential("nonce 长度非法".to_string()));
    }
    let key = derive_key(password, &salt)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key)
        .map_err(|e| StoreError::Credential(format!("初始化加密器失败: {e}")))?;
    let plain = cipher
        .decrypt(XNonce::from_slice(&nonce), ciphertext.as_ref())
        .map_err(|_| StoreError::Credential("解密失败：主密码错误或凭据文件被篡改".to_string()))?;
    String::from_utf8(plain).map_err(|e| StoreError::Credential(format!("明文编码非法: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_file_round_trip_and_wrong_password() {
        let path = std::env::temp_dir().join(format!("qdr-cred-{}.json", uuid::Uuid::new_v4()));
        let store = CredentialStore::file_only(&path, "correct horse battery staple".into());
        let backend = store
            .save(SESSION_COOKIE_KEY, "__pus=secret; __puus=rotated")
            .unwrap();
        assert_eq!(backend, CredentialBackend::EncryptedFile);

        // 落盘内容是密文，不含明文 Cookie
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("__pus=secret"));
        assert!(!raw.contains("rotated"));

        let loaded = store.load(SESSION_COOKIE_KEY).unwrap().unwrap();
        assert_eq!(loaded.0, "__pus=secret; __puus=rotated");
        assert_eq!(loaded.1, CredentialBackend::EncryptedFile);

        let wrong = CredentialStore::file_only(&path, "wrong password".into());
        assert!(wrong.load(SESSION_COOKIE_KEY).is_err());

        store.delete(SESSION_COOKIE_KEY).unwrap();
        assert!(store.load(SESSION_COOKIE_KEY).unwrap().is_none());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn missing_file_returns_none() {
        let path = std::env::temp_dir().join(format!("qdr-missing-{}.json", uuid::Uuid::new_v4()));
        let store = CredentialStore::file_only(&path, "pw".into());
        assert!(store.load("nope").unwrap().is_none());
    }
}

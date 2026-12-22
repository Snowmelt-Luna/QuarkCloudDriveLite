import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  loginWithCookie,
  qrLoginExchange,
  qrLoginPoll,
  qrLoginStart,
} from "../../lib/backend";
import type { AccountInfo } from "../../lib/types";
import { IconCloud, IconRefresh, IconShield } from "../../ui/Icons";
import { Spinner } from "../../ui/misc";

interface Props {
  onLogin: (account: AccountInfo) => void;
  notify: (msg: string) => void;
}

type Method = "qr" | "cookie";
type QrState = "idle" | "loading" | "waiting" | "confirming" | "expired" | "error";

/** 登录页：扫码登录（真实接口）+ Cookie 导入备用入口；Fluent 居中卡片 */
export default function LoginView({ onLogin, notify }: Props) {
  const [method, setMethod] = useState<Method>("qr");
  const [qrImage, setQrImage] = useState("");
  const [qrState, setQrState] = useState<QrState>("idle");
  const [cookieText, setCookieText] = useState("");
  const [busy, setBusy] = useState(false);
  const pollTimer = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) {
      window.clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  const poll = useCallback(
    (token: string) => {
      stopPolling();
      pollTimer.current = window.setTimeout(async () => {
        try {
          const res = await qrLoginPoll(token);
          if (res.status === "confirmed" && res.ticket) {
            setQrState("confirming");
            try {
              const account = await qrLoginExchange(res.ticket);
              notify(`欢迎回来，${account.nickname}`);
              onLogin(account);
            } catch (e) {
              setQrState("expired");
              notify(`登录失败：${String(e)}`);
            }
            return;
          }
          if (res.status === "expired") {
            setQrState("expired");
            notify("二维码已过期，请点击刷新");
            return;
          }
          if (res.status === "cancelled") {
            setQrState("expired");
            notify("已在手机端取消登录");
            return;
          }
          poll(token);
        } catch (e) {
          setQrState("error");
          notify(`轮询登录状态失败：${String(e)}`);
        }
      }, 2000);
    },
    [notify, onLogin, stopPolling],
  );

  const startQr = useCallback(async () => {
    stopPolling();
    setQrState("loading");
    setQrImage("");
    try {
      const { token, url } = await qrLoginStart();
      const png = await QRCode.toDataURL(url, {
        width: 360,
        margin: 1,
        color: { dark: "#1b1b1b", light: "#ffffff" },
      });
      setQrImage(png);
      setQrState("waiting");
      poll(token);
    } catch (e) {
      setQrState("error");
      notify(`获取二维码失败：${String(e)}`);
    }
  }, [notify, poll, stopPolling]);

  useEffect(() => {
    if (method === "qr") void startQr();
    return () => stopPolling();
  }, [method, startQr, stopPolling]);

  const submitCookie = async () => {
    if (!cookieText.trim()) {
      notify("请先粘贴完整的 Cookie");
      return;
    }
    setBusy(true);
    try {
      const account = await loginWithCookie(cookieText);
      setCookieText("");
      notify(`欢迎回来，${account.nickname}`);
      onLogin(account);
    } catch (e) {
      notify(String(e));
    } finally {
      setBusy(false);
    }
  };

  const qrStatusText =
    qrState === "confirming"
      ? "已确认，正在登录…"
      : qrState === "expired"
        ? "二维码已过期"
        : qrState === "error"
          ? "二维码加载失败"
          : "打开夸克 App 扫一扫";

  return (
    <div className="login-view">
      <div className="login-card panel fade-in">
        <div className="login-brand">
          <span className="login-logo">
            <IconCloud size={22} />
          </span>
          <div className="min0">
            <div className="login-brand-name">
              夸克网盘 <span className="brand-pill">Lite</span>
            </div>
            <div className="login-brand-sub">Quark Cloud Drive Lite · 只保留核心的存储与传输</div>
          </div>
        </div>

        <h1 className="login-title">登录夸克账号</h1>
        <p className="login-desc">会话仅保存在本机系统钥匙串，不上传任何第三方</p>

        <div className="login-tabs" role="tablist" aria-label="登录方式">
          <button
            type="button"
            role="tab"
            aria-selected={method === "qr"}
            className="login-tab"
            data-active={method === "qr" || undefined}
            onClick={() => setMethod("qr")}
          >
            扫码登录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={method === "cookie"}
            className="login-tab"
            data-active={method === "cookie" || undefined}
            onClick={() => setMethod("cookie")}
          >
            Cookie 导入
            <span className="login-tab-tag">备用</span>
          </button>
        </div>

        {method === "qr" ? (
          <div className="login-qr-wrap">
            <div className="login-qr-box">
              {qrImage ? (
                <img src={qrImage} alt="夸克扫码登录二维码" />
              ) : (
                <div className="login-qr-placeholder">
                  {qrState === "loading" ? (
                    <>
                      <Spinner size={20} />
                      <span>正在获取二维码…</span>
                    </>
                  ) : (
                    <span>二维码加载失败，请点击刷新重试</span>
                  )}
                </div>
              )}
              {qrState === "expired" && qrImage ? (
                <button
                  type="button"
                  className="login-qr-expired"
                  onClick={() => void startQr()}
                >
                  <span>二维码已过期</span>
                  <b>点击刷新</b>
                </button>
              ) : null}
            </div>

            <div className="login-qr-status">
              <div className="login-qr-title">{qrStatusText}</div>
              <div className="login-qr-hint">二维码约 5 分钟有效，确认后自动登录 · 每 2 秒轮询状态</div>
            </div>

            <div className="login-actions">
              <button
                type="button"
                className="btn"
                disabled={qrState === "loading"}
                onClick={() => void startQr()}
              >
                <IconRefresh size={14} />
                刷新二维码
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={qrState === "loading"}
                onClick={() => void startQr()}
              >
                重新获取
              </button>
            </div>
          </div>
        ) : (
          <div className="login-cookie-wrap">
            <label className="field-col">
              <span className="field-label">浏览器 Cookie（必须包含 __pus= 与 __puus=）</span>
              <textarea
                className="input login-cookie-input mono"
                placeholder="F12 → 网络 → drive-pc.quark.cn 的 sort 请求 → 请求标头 → Cookie 值"
                value={cookieText}
                onChange={(e) => setCookieText(e.target.value)}
                spellCheck={false}
              />
            </label>
            <button type="button" className="btn primary login-cookie-submit" disabled={busy} onClick={() => void submitCookie()}>
              {busy ? "正在校验 Cookie…" : "校验并登录"}
            </button>
            <p className="login-cookie-note">
              Cookie 等同登录态，等同于账号密码；只保存在本机系统钥匙串，仅发往夸克自有域名，不会进入日志。
            </p>
          </div>
        )}

        <div className="login-foot">
          <IconShield size={13} />
          <span>会话仅保存在本机系统钥匙串；扫码登录优先，Cookie 导入作为备用方式。</span>
        </div>
      </div>

      <div className="login-legal">
        第三方个人账号文件管理客户端，非夸克官方产品 · 不绕过限速、会员、付费与人机校验
      </div>
    </div>
  );
}

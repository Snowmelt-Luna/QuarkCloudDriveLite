import { useEffect, useMemo, useRef, useState } from "react";
import type { AccountInfo } from "../../lib/types";
import type { TabState } from "../../lib/tabs";
import type { CommandSet, StatusPayload } from "../../shell/types";
import {
  appInfo,
  getDownloadDir,
  getEngineSettings,
  getSetting,
  openDownloadDir,
  openPath,
  pickDirectory,
  setEngineSettings,
  setSetting,
} from "../../lib/backend";
import { formatBytes } from "../../lib/format";
import {
  IconExternal,
  IconFolder,
  IconLogout,
  IconMonitor,
  IconMoon,
  IconRefresh,
  IconSun,
} from "../../ui/Icons";

interface Props {
  tab: TabState;
  active: boolean;
  account: AccountInfo;
  theme: "dark" | "light";
  themeMode: "system" | "dark" | "light";
  density: "compact" | "standard";
  onThemeModeChange: (mode: "system" | "dark" | "light") => void;
  onToggleDensity: () => void;
  onRefreshAccount: () => Promise<void>;
  onLogout: () => void;
  notify: (msg: string) => void;
  setCommands: (c: CommandSet | null) => void;
  setStatus: (s: StatusPayload | null) => void;
}

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: "Ctrl+T / Ctrl+W", label: "新建 / 关闭标签页" },
  { keys: "Ctrl+Tab", label: "切换标签页" },
  { keys: "Ctrl+L", label: "聚焦地址栏" },
  { keys: "Ctrl+F / Ctrl+E", label: "聚焦搜索框" },
  { keys: "Ctrl+Shift+N", label: "新建文件夹" },
  { keys: "F2", label: "重命名选中项" },
  { keys: "Delete", label: "移入回收站" },
  { keys: "Ctrl+C / X / V", label: "复制 / 剪切 / 粘贴" },
  { keys: "Alt+↑ / Backspace", label: "返回上一级" },
  { keys: "Alt+← / →", label: "后退 / 前进" },
  { keys: "Alt+P / Alt+Shift+P", label: "预览窗格 / 详细信息窗格" },
  { keys: "Alt+Enter", label: "查看属性" },
];

export default function SettingsView({
  active,
  account,
  theme,
  themeMode,
  density,
  onThemeModeChange,
  onToggleDensity,
  onRefreshAccount,
  onLogout,
  notify,
  setCommands,
  setStatus,
}: Props) {
  const [downloadDir, setDownloadDir] = useState("");
  const [resolvedDownloadDir, setResolvedDownloadDir] = useState("");
  const [maxTasks, setMaxTasks] = useState("2");
  const [maxConnections, setMaxConnections] = useState("8");
  const [speedLimit, setSpeedLimit] = useState("0");
  const [version, setVersion] = useState("1.0.0");
  const [stage, setStage] = useState("正式版");
  const [dataDir, setDataDir] = useState("");
  const [portable, setPortable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const info = await appInfo();
      if (!alive) return;
      setVersion(info.version);
      setStage(info.stage);
      setDataDir(info.data_dir ?? "");
      setPortable(Boolean(info.portable));
      const dir = await getSetting("download_dir");
      if (alive && dir) setDownloadDir(dir);
      const resolved = await getDownloadDir();
      if (alive) setResolvedDownloadDir(resolved);
      const eng = await getEngineSettings();
      if (alive) {
        setMaxConnections(String(eng.connections));
        setSpeedLimit(String(eng.rate_limit_kbps));
        setMaxTasks(String(eng.max_tasks));
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const chooseDir = async () => {
    const dir = await pickDirectory();
    if (dir) setDownloadDir(dir);
  };

  const openDownloadFolder = async () => {
    try {
      const dir = await openDownloadDir();
      setResolvedDownloadDir(dir);
    } catch (e) {
      notify("打开下载目录失败：" + String(e));
    }
  };

  const openDataFolder = async () => {
    if (!dataDir) return;
    try {
      await openPath(dataDir, false);
    } catch (e) {
      notify("打开数据目录失败：" + String(e));
    }
  };

  const refreshAccountInfo = async () => {
    setRefreshing(true);
    try {
      await onRefreshAccount();
    } finally {
      setRefreshing(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await setSetting("download_dir", downloadDir.trim());
      const tasks = Math.min(8, Math.max(1, Number(maxTasks) || 2));
      const conns = Math.min(16, Math.max(1, Number(maxConnections) || 8));
      const limit = Number(speedLimit) || 0;
      await setSetting("max_tasks", String(tasks));
      await setSetting("max_connections", String(conns));
      await setEngineSettings(conns, limit, tasks);
      const resolved = await getDownloadDir();
      if (resolved) setResolvedDownloadDir(resolved);
      notify("设置已保存并即时生效");
    } catch (e) {
      notify(`保存设置失败：${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const actionsRef = useRef({ save });
  actionsRef.current = { save };

  const cmdSet = useMemo<CommandSet>(
    () => ({
      main: [
        {
          id: "save",
          label: "保存设置",
          primary: true,
          onClick: () => void actionsRef.current.save(),
        },
      ],
    }),
    [],
  );

  useEffect(() => {
    if (!active) return;
    setCommands(cmdSet);
    return () => setCommands(null);
  }, [active, cmdSet, setCommands]);

  useEffect(() => {
    if (!active) return;
    setStatus({ kind: "text", text: "设置 · 传输、外观与账号安全" });
    return () => setStatus(null);
  }, [active, setStatus]);

  const usedPct =
    account.capacity > 0 ? Math.min(100, (account.used_capacity / account.capacity) * 100) : 0;
  const memberLabel = account.member_type === "NORMAL" ? "普通用户" : account.member_type;

  return (
    <div className="page-view">
      <div className="page-inner">
        <div className="settings-layout">
          <div className="settings-main">
            <section className="panel">
              <div className="panel-head">
                <div>
                  <div className="panel-title">传输设置</div>
                  <div className="panel-sub">
                    默认并发保守，避免触发风控；任务队列按同时任务数排队执行，保存后立即生效。
                  </div>
                </div>
              </div>
              <div className="settings-body">
                <div className="form-grid">
                  <label className="field-col form-span2">
                    <span className="field-label">默认下载目录</span>
                    <div className="input-with-btn">
                      <input
                        className="input"
                        placeholder={
                          resolvedDownloadDir
                            ? "留空则使用默认目录：" + resolvedDownloadDir
                            : "留空则使用应用数据目录下的 downloads"
                        }
                        value={downloadDir}
                        onChange={(e) => setDownloadDir(e.target.value)}
                      />
                      <button type="button" className="btn" onClick={() => void chooseDir()}>
                        选择目录
                      </button>
                      <button
                        type="button"
                        className="btn"
                        title="在文件管理器中打开当前生效的下载目录"
                        onClick={() => void openDownloadFolder()}
                      >
                        <IconFolder size={14} />
                        打开
                      </button>
                    </div>
                  </label>
                  <label className="field-col">
                    <span className="field-label">同时传输任务数（1–8）</span>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      max={8}
                      value={maxTasks}
                      onChange={(e) => setMaxTasks(e.target.value)}
                    />
                  </label>
                  <label className="field-col">
                    <span className="field-label">单文件下载连接数（1–16）</span>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      max={16}
                      value={maxConnections}
                      onChange={(e) => setMaxConnections(e.target.value)}
                    />
                  </label>
                  <label className="field-col">
                    <span className="field-label">全局限速</span>
                    <select
                      className="input"
                      value={speedLimit}
                      onChange={(e) => setSpeedLimit(e.target.value)}
                    >
                      <option value="0">不限速</option>
                      <option value="1024">1 MB/s</option>
                      <option value="5120">5 MB/s</option>
                      <option value="10240">10 MB/s</option>
                      <option value="20480">20 MB/s</option>
                    </select>
                  </label>
                </div>
                <div className="settings-actions">
                  <button type="button" className="btn primary" disabled={saving} onClick={() => void save()}>
                    {saving ? "保存中…" : "保存设置"}
                  </button>
                  <span className="faint settings-hint">仅影响本机客户端，不会改动账号本身的任何设置</span>
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <div className="panel-title">外观</div>
              </div>
              <div className="settings-body">
                <div className="setting-row">
                  <span className="setting-row-ico">
                    {theme === "dark" ? <IconMoon size={17} /> : <IconSun size={17} />}
                  </span>
                  <div className="setting-row-text">
                    <div className="setting-row-title">
                      主题 · {themeMode === "system" ? "跟随系统" : themeMode === "dark" ? "深色" : "浅色"}
                      {themeMode === "system" ? `（当前为${theme === "dark" ? "深色" : "浅色"}）` : ""}
                    </div>
                    <div className="setting-row-sub">
                      月光紫强调色 · Windows 11 Fluent 令牌，可跟随系统外观自动切换
                    </div>
                  </div>
                  <div className="seg-tabs" role="tablist" aria-label="主题模式">
                    {(
                      [
                        { id: "system", label: "跟随系统", icon: <IconMonitor size={13} /> },
                        { id: "light", label: "浅色", icon: <IconSun size={13} /> },
                        { id: "dark", label: "深色", icon: <IconMoon size={13} /> },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="tab"
                        aria-selected={themeMode === m.id}
                        className="seg-tab"
                        data-active={themeMode === m.id || undefined}
                        onClick={() => onThemeModeChange(m.id)}
                      >
                        {m.icon}
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="setting-row">
                  <span className="setting-row-ico">
                    <span className="density-ico" aria-hidden="true" />
                  </span>
                  <div className="setting-row-text">
                    <div className="setting-row-title">
                      列表密度 · {density === "compact" ? "紧凑" : "标准"}
                    </div>
                    <div className="setting-row-sub">
                      紧凑行高 30px、命令栏 38px；标准行高 38px、命令栏 44px
                    </div>
                  </div>
                  <button type="button" className="btn sm" onClick={onToggleDensity}>
                    切换密度
                  </button>
                </div>

                <div className="shortcuts-box">
                  <div className="shortcuts-title">快捷键</div>
                  <div className="shortcuts-grid">
                    {SHORTCUTS.map((s) => (
                      <div key={s.keys} className="shortcut-row">
                        <kbd>{s.keys}</kbd>
                        <span>{s.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <div className="panel-title">登录与安全</div>
              </div>
              <div className="settings-body">
                <div className="security-grid">
                  <div className="security-card">
                    <div className="security-card-title">扫码登录</div>
                    <div className="security-card-desc">
                      内置二维码，轮询确认后换取 HttpOnly Cookie；不打开外部浏览器。
                    </div>
                  </div>
                  <div className="security-card">
                    <div className="security-card-title">Cookie 导入（备用）</div>
                    <div className="security-card-desc">
                      从浏览器复制网页会话 Cookie 校验通过后登录，等同账号密码，请勿分享。
                    </div>
                  </div>
                  <div className="security-card">
                    <div className="security-card-title">凭据存储</div>
                    <div className="security-card-desc">
                      系统钥匙串（Credential Manager / Keychain / Secret Service），不可用时降级加密文件。
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <aside className="settings-aside">
            <section className="panel">
              <div className="panel-head">
                <div className="panel-title">账号</div>
                <button
                  type="button"
                  className="btn sm ghost"
                  title="重新获取容量与会员状态"
                  disabled={refreshing}
                  onClick={() => void refreshAccountInfo()}
                >
                  <IconRefresh size={13} className={refreshing ? "tree-spin" : undefined} />
                  {refreshing ? "刷新中…" : "刷新"}
                </button>
              </div>
              <div className="settings-body">
                <div className="account-card">
                  <div className="account-avatar">{account.nickname.slice(0, 1) || "Q"}</div>
                  <div className="min0">
                    <div className="account-name truncate">{account.nickname}</div>
                    <span className="chip" data-tone="accent" style={{ marginTop: 4 }}>
                      {memberLabel}
                    </span>
                  </div>
                </div>
                <div className="account-cap">
                  <div className="account-cap-row">
                    <span>存储容量</span>
                    <span className="tabular">{usedPct.toFixed(1)}%</span>
                  </div>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      data-tone={usedPct >= 90 ? "danger" : undefined}
                      style={{ width: `${usedPct}%` }}
                    />
                  </div>
                  <div className="account-cap-text tabular">
                    已用 {formatBytes(account.used_capacity)} / 共 {formatBytes(account.capacity)}
                  </div>
                </div>
                <button type="button" className="btn danger-ghost account-logout" onClick={onLogout}>
                  <IconLogout size={15} />
                  退出登录
                </button>
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <div>
                  <div className="panel-title">关于 夸克网盘 Lite</div>
                  <div className="panel-sub">Quark-Clouddrive-Lite</div>
                </div>
              </div>
              <div className="settings-body">
                <dl className="about-list">
                  <div>
                    <dt>版本</dt>
                    <dd className="mono">v{version}</dd>
                  </div>
                  <div>
                    <dt>构建</dt>
                    <dd>{stage}</dd>
                  </div>
                  <div>
                    <dt>模式</dt>
                    <dd>{portable ? "便携模式（数据在程序旁 data/）" : "安装模式（数据在系统应用目录）"}</dd>
                  </div>
                  {dataDir ? (
                    <div className="about-row-path">
                      <dt>数据目录</dt>
                      <dd className="about-path">
                        <span className="truncate" title={dataDir}>
                          {dataDir}
                        </span>
                        <button
                          type="button"
                          className="icon-btn sm"
                          title="在文件管理器中打开数据目录"
                          aria-label="打开数据目录"
                          onClick={() => void openDataFolder()}
                        >
                          <IconExternal size={13} />
                        </button>
                      </dd>
                    </div>
                  ) : null}
                </dl>
                <p className="about-note">
                  第三方个人账号文件管理客户端，非夸克官方产品；不绕过限速、会员、付费能力与人机校验。
                </p>
              </div>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}

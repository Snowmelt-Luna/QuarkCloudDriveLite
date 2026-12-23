import { useEffect, useMemo, useRef, useState } from "react";
import type { AccountInfo } from "../../lib/types";
import type { TabState } from "../../lib/tabs";
import type { CommandSet, StatusPayload } from "../../shell/types";
import {
  appInfo,
  checkUpdate,
  getDownloadDir,
  getEngineSettings,
  getProxySettings,
  getSetting,
  getSystemSettings,
  openDownloadDir,
  openPath,
  pickDirectory,
  resetHotkey,
  saveProxySettings,
  setAutostart,
  setCloseToTray,
  setEngineSettings,
  setHotkey,
  setNotifyEnabled,
  setSetting,
  setSilentStart,
  testProxySettings,
  type ProxyMode,
  type ProxySettingsInput,
  type SystemSettings,
  type UpdateInfo,
} from "../../lib/backend";
import HotkeyRecorder from "./HotkeyRecorder";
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

/** 扁平开关：role="switch"，支持键盘 Space/Enter，禁用态有明确视觉与语义。 */
function Switch({
  checked,
  disabled,
  onChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      disabled={disabled}
      data-on={checked || undefined}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-knob" aria-hidden="true" />
    </button>
  );
}

const PROXY_MODES: { id: ProxyMode; label: string }[] = [
  { id: "system", label: "跟随系统" },
  { id: "direct", label: "直连" },
  { id: "http", label: "HTTP" },
  { id: "socks5", label: "SOCKS5" },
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

  // 后台与系统（托盘 / 开机启动 / 通知 / 快捷键 / 代理）
  const [sys, setSys] = useState<SystemSettings | null>(null);
  const [sysBusy, setSysBusy] = useState<string | null>(null);
  const [proxyMode, setProxyMode] = useState<ProxyMode>("system");
  const [proxyHost, setProxyHost] = useState("");
  const [proxyPort, setProxyPort] = useState("7890");
  const [proxyUser, setProxyUser] = useState("");
  const [proxyPass, setProxyPass] = useState("");
  const [proxyHasSavedPass, setProxyHasSavedPass] = useState(false);
  const [proxyBusy, setProxyBusy] = useState<"test" | "save" | null>(null);
  const [proxyStatus, setProxyStatus] = useState<{ ok: boolean; message: string } | null>(null);
  // 检查更新
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);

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

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await getSystemSettings();
        if (alive) setSys(s);
      } catch {
        /* 读取失败时保留初始值，避免阻塞设置页其他内容 */
      }
      try {
        const p = await getProxySettings();
        if (!alive) return;
        setProxyMode(p.mode);
        setProxyHost(p.host);
        setProxyPort(p.port > 0 ? String(p.port) : "7890");
        setProxyUser(p.username);
        setProxyHasSavedPass(p.has_password);
      } catch {
        /* 忽略 */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const refreshSystem = async () => {
    try {
      setSys(await getSystemSettings());
    } catch (e) {
      notify("读取系统设置失败：" + String(e));
    }
  };

  const toggleSystem = async (
    key: "close_to_tray" | "autostart" | "silent_start" | "notify_enabled",
    value: boolean,
  ) => {
    if (sysBusy) return;
    setSysBusy(key);
    try {
      if (key === "close_to_tray") await setCloseToTray(value);
      else if (key === "autostart") await setAutostart(value);
      else if (key === "silent_start") await setSilentStart(value);
      else await setNotifyEnabled(value);
      await refreshSystem();
    } catch (e) {
      notify("设置失败：" + String(e));
      await refreshSystem();
    } finally {
      setSysBusy(null);
    }
  };

  const applyGlobalHotkey = async (accelerator: string) => {
    await setHotkey(accelerator);
    await refreshSystem();
    notify(`全局快捷键已更新：${accelerator}`);
  };

  const clearGlobalHotkey = async () => {
    await resetHotkey();
    await refreshSystem();
    notify("已停用全局快捷键");
  };

  const buildProxyInput = (extra?: Partial<ProxySettingsInput>): ProxySettingsInput => ({
    mode: proxyMode,
    host: proxyHost.trim(),
    port: Number(proxyPort) || 0,
    username: proxyUser.trim(),
    password: proxyPass,
    ...extra,
  });

  const testProxy = async () => {
    setProxyBusy("test");
    setProxyStatus(null);
    try {
      const r = await testProxySettings(buildProxyInput());
      setProxyStatus({ ok: r.ok, message: r.message });
    } catch (e) {
      setProxyStatus({ ok: false, message: String(e) });
    } finally {
      setProxyBusy(null);
    }
  };

  const saveProxy = async () => {
    setProxyBusy("save");
    setProxyStatus(null);
    try {
      const saved = await saveProxySettings(buildProxyInput());
      setProxyHasSavedPass(saved.has_password);
      setProxyPass("");
      notify("代理设置已保存并即时生效");
    } catch (e) {
      setProxyStatus({ ok: false, message: String(e) });
    } finally {
      setProxyBusy(null);
    }
  };

  const clearProxyPassword = async () => {
    setProxyBusy("save");
    setProxyStatus(null);
    try {
      const saved = await saveProxySettings(buildProxyInput({ password: "", clear_password: true }));
      setProxyHasSavedPass(saved.has_password);
      setProxyPass("");
      notify("已清除保存的代理密码");
    } catch (e) {
      setProxyStatus({ ok: false, message: String(e) });
    } finally {
      setProxyBusy(null);
    }
  };

  const runCheckUpdate = async () => {
    setUpdateBusy(true);
    setUpdateError(null);
    try {
      setUpdateInfo(await checkUpdate());
    } catch (e) {
      setUpdateInfo(null);
      setUpdateError(String(e));
    } finally {
      setUpdateBusy(false);
    }
  };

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
                            : "留空则使用默认下载目录"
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
                <div>
                  <div className="panel-title">后台与系统</div>
                  <div className="panel-sub">
                    开关即时生效，无需点击「保存设置」；以下配置均只保存在本机。
                  </div>
                </div>
              </div>
              <div className="settings-body">
                <div className="setting-group-label">窗口与后台</div>
                <div className="setting-row">
                  <div className="setting-row-text">
                    <div className="setting-row-title">关闭窗口时最小化到托盘</div>
                    <div className="setting-row-sub">
                      点右上角关闭或按 Alt+F4 时仅隐藏窗口，传输继续在后台运行；需从托盘菜单「退出」才真正结束程序
                    </div>
                  </div>
                  <Switch
                    checked={sys?.close_to_tray ?? true}
                    disabled={!sys || sysBusy === "close_to_tray"}
                    onChange={(v) => void toggleSystem("close_to_tray", v)}
                    label="关闭窗口时最小化到托盘"
                  />
                </div>
                <div className="setting-row">
                  <div className="setting-row-text">
                    <div className="setting-row-title">开机启动</div>
                    <div className="setting-row-sub">
                      {sys?.portable
                        ? "系统登录时自动启动本程序；便携版会记录当前程序路径，移动或拷贝目录后需要重新开启"
                        : "系统登录时自动启动本程序，写入当前用户启动项，无需管理员权限"}
                    </div>
                  </div>
                  <Switch
                    checked={Boolean(sys?.autostart)}
                    disabled={!sys || sysBusy === "autostart"}
                    onChange={(v) => void toggleSystem("autostart", v)}
                    label="开机启动"
                  />
                </div>
                <div className="setting-row">
                  <div className="setting-row-text">
                    <div className="setting-row-title">开机静默启动</div>
                    <div className="setting-row-sub">
                      开机自启时不显示主窗口，直接驻留托盘并继续未完成的任务
                      {sys && !sys.autostart ? "（需先开启开机启动）" : ""}
                    </div>
                  </div>
                  <Switch
                    checked={Boolean(sys?.silent_start)}
                    disabled={!sys || !sys.autostart || sysBusy === "silent_start"}
                    onChange={(v) => void toggleSystem("silent_start", v)}
                    label="开机静默启动"
                  />
                </div>
                <div className="setting-row">
                  <div className="setting-row-text">
                    <div className="setting-row-title">任务完成 / 失败通知</div>
                    <div className="setting-row-sub">
                      下载或上传完成、失败时发送系统通知；主窗口在前台且聚焦时不打扰
                    </div>
                  </div>
                  <Switch
                    checked={sys?.notify_enabled ?? true}
                    disabled={!sys || sysBusy === "notify_enabled"}
                    onChange={(v) => void toggleSystem("notify_enabled", v)}
                    label="任务完成或失败通知"
                  />
                </div>
                <p className="faint settings-hint">
                  退出程序前会自动暂停进行中的任务并保存断点进度，下次启动后继续；任务栏会同步显示总进度。
                </p>

                <div className="setting-group-label">全局快捷键</div>
                <div className="setting-row">
                  <div className="setting-row-text">
                    <div className="setting-row-title">显示 / 隐藏主窗口</div>
                    <div className="setting-row-sub">
                      系统级热键，窗口在后台或最小化时也能呼出。点击右侧录制新的组合键；默认{" "}
                      {sys?.default_hotkey ?? "Ctrl+Alt+Q"}，至少需要一个修饰键（Ctrl / Alt / Shift / Win），F1–F12 可单独使用
                    </div>
                  </div>
                  <HotkeyRecorder
                    value={sys?.hotkey ?? ""}
                    active={Boolean(sys?.hotkey_active)}
                    onApply={applyGlobalHotkey}
                    onClear={clearGlobalHotkey}
                  />
                </div>

                <div className="setting-group-label">网络代理</div>
                <div className="setting-row">
                  <div className="setting-row-text">
                    <div className="setting-row-title">代理模式</div>
                    <div className="setting-row-sub">
                      作用于接口请求、上传下载与同步；「跟随系统」读取系统代理与环境变量，SOCKS5 使用远端解析域名（socks5h）
                    </div>
                  </div>
                  <div className="seg-tabs proxy-seg" role="tablist" aria-label="代理模式">
                    {PROXY_MODES.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="tab"
                        aria-selected={proxyMode === m.id}
                        className="seg-tab"
                        data-active={proxyMode === m.id || undefined}
                        onClick={() => {
                          setProxyMode(m.id);
                          setProxyStatus(null);
                        }}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
                {proxyMode === "http" || proxyMode === "socks5" ? (
                  <>
                    <div className="form-grid">
                      <label className="field-col">
                        <span className="field-label">代理主机</span>
                        <input
                          className="input"
                          placeholder="127.0.0.1"
                          value={proxyHost}
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(e) => setProxyHost(e.target.value)}
                        />
                      </label>
                      <label className="field-col">
                        <span className="field-label">端口（1–65535）</span>
                        <input
                          className="input tabular"
                          type="number"
                          min={1}
                          max={65535}
                          placeholder="7890"
                          value={proxyPort}
                          onChange={(e) => setProxyPort(e.target.value)}
                        />
                      </label>
                      <label className="field-col">
                        <span className="field-label">用户名（可选）</span>
                        <input
                          className="input"
                          value={proxyUser}
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(e) => setProxyUser(e.target.value)}
                        />
                      </label>
                      <label className="field-col">
                        <span className="field-label">密码（可选）</span>
                        <input
                          className="input"
                          type="password"
                          placeholder={
                            proxyHasSavedPass
                              ? "已保存到系统钥匙串（留空不修改）"
                              : "无认证可留空"
                          }
                          value={proxyPass}
                          autoComplete="new-password"
                          onChange={(e) => setProxyPass(e.target.value)}
                        />
                      </label>
                    </div>
                    {proxyHasSavedPass ? (
                      <div className="proxy-pass-row">
                        <span className="faint settings-hint">
                          代理密码保存在系统钥匙串，不会写入数据库；钥匙串不可用时会直接报错，不回落明文。
                        </span>
                        <button
                          type="button"
                          className="btn sm ghost"
                          disabled={proxyBusy !== null}
                          onClick={() => void clearProxyPassword()}
                        >
                          清除已保存密码
                        </button>
                      </div>
                    ) : null}
                  </>
                ) : null}
                <div className="proxy-actions">
                  <button
                    type="button"
                    className="btn"
                    disabled={proxyBusy !== null}
                    onClick={() => void testProxy()}
                  >
                    {proxyBusy === "test" ? "测试中…" : "测试连接"}
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={proxyBusy !== null}
                    onClick={() => void saveProxy()}
                  >
                    {proxyBusy === "save" ? "保存中…" : "保存并应用"}
                  </button>
                  {proxyStatus ? (
                    <span className="proxy-status" data-ok={proxyStatus.ok || undefined} role="status">
                      {proxyStatus.message}
                    </span>
                  ) : (
                    <span className="faint settings-hint">
                      「测试连接」用当前填写的配置访问夸克网页入口验证连通性，不会改动已保存配置
                    </span>
                  )}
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
                <div className="update-box">
                  <div className="update-row">
                    <div className="setting-row-text">
                      <div className="setting-row-title">版本更新</div>
                      <div className="setting-row-sub">
                        从 GitHub Releases 检查最新正式版本，仅提示并打开下载页
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={updateBusy}
                      onClick={() => void runCheckUpdate()}
                    >
                      <IconRefresh size={13} className={updateBusy ? "tree-spin" : undefined} />
                      {updateBusy ? "检查中…" : "检查更新"}
                    </button>
                  </div>
                  {updateError ? (
                    <div className="hotkey-msg" data-tone="danger" role="alert">
                      {updateError}
                    </div>
                  ) : null}
                  {updateInfo ? (
                    <div className="update-result" data-has-update={updateInfo.has_update || undefined}>
                      {updateInfo.has_update ? (
                        <>
                          <div className="update-title">
                            发现新版本 v{updateInfo.latest}（当前 v{updateInfo.current}）
                          </div>
                          {updateInfo.published_at ? (
                            <div className="update-time">
                              发布时间：{new Date(updateInfo.published_at).toLocaleDateString("zh-CN")}
                            </div>
                          ) : null}
                          {updateInfo.notes ? <pre className="update-notes">{updateInfo.notes}</pre> : null}
                          <button
                            type="button"
                            className="btn sm primary"
                            onClick={() =>
                              void openPath(updateInfo.url).catch((e) =>
                                notify("打开下载页失败：" + String(e)),
                              )
                            }
                          >
                            <IconExternal size={13} />
                            打开发布页
                          </button>
                        </>
                      ) : (
                        <div className="update-title">当前已是最新版本 v{updateInfo.current}</div>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}

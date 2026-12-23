import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  kindOf,
  pickFiles,
  privacyDownload,
  privacyList,
  privacyLock,
  privacySetup,
  privacyStatus,
  privacyUnlock,
  privacyUpload,
} from "../../lib/backend";
import { formatBytes, formatDate } from "../../lib/format";
import type { TabState } from "../../lib/tabs";
import type { PrivacyStatus, QuarkFileItem } from "../../lib/types";
import type { CommandSet, StatusPayload } from "../../shell/types";
import {
  IconDownload,
  IconLock,
  IconRefresh,
  IconSearch,
  IconShield,
  IconUpload,
} from "../../ui/Icons";
import { EmptyState } from "../../ui/misc";
import FileGlyph from "../files/FileIcon";

interface Props {
  tab: TabState;
  active: boolean;
  notify: (msg: string) => void;
  setCommands: (c: CommandSet | null) => void;
  setStatus: (s: StatusPayload | null) => void;
}

/** 隐私空间：独立密码 + 内存解锁态 + 离开页面自动锁定 */
export default function PrivacyView({ tab, active, notify, setCommands, setStatus }: Props) {
  const [privacyInfo, setPrivacyInfo] = useState<PrivacyStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<QuarkFileItem[]>([]);

  const unlocked = !!privacyInfo?.unlocked;
  const configured = !!privacyInfo?.configured;

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      setPrivacyInfo(await privacyStatus());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const loadFiles = useCallback(async () => {
    try {
      const page = await privacyList(1, 100);
      setFiles(page.items);
    } catch (e) {
      notify(`读取隐私空间失败：${String(e)}`);
    }
  }, [notify]);

  useEffect(() => {
    if (unlocked) void loadFiles();
    else setFiles([]);
  }, [unlocked, loadFiles]);

  // 离开隐私页自动锁定并清理内存态
  useEffect(() => {
    return () => {
      void privacyLock().catch(() => undefined);
    };
  }, []);

  const submit = async () => {
    setError(null);
    if (!password) {
      notify("请输入隐私空间密码");
      return;
    }
    setBusy(true);
    try {
      if (!configured) {
        if (password.length < 4) {
          setError("隐私空间密码至少 4 位");
          return;
        }
        if (password !== confirm) {
          setError("两次输入的密码不一致");
          return;
        }
        const st = await privacySetup(password);
        setPrivacyInfo(st);
        notify("隐私空间已创建，目录为网盘根目录下的“隐私空间”");
      } else {
        const st = await privacyUnlock(password);
        setPrivacyInfo(st);
        notify("隐私空间已解锁");
      }
      setPassword("");
      setConfirm("");
    } catch (e) {
      setError(String(e).replace(/^.*?: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const lock = async () => {
    await privacyLock();
    setPrivacyInfo((s) => (s ? { ...s, unlocked: false } : s));
    setFiles([]);
    notify("已锁定隐私空间，内存会话与隐私传输任务已清除");
  };

  const upload = async () => {
    const paths = await pickFiles();
    if (paths.length === 0) return;
    for (const p of paths) await privacyUpload(p);
    notify(`已加入隐私上传：${paths.length} 个文件（锁定后自动取消并清理记录）`);
    await loadFiles();
  };

  const download = async (item: QuarkFileItem) => {
    try {
      await privacyDownload({ fid: item.fid, fileName: item.file_name, size: item.size, md5: item.md5, sha1: item.sha1 });
      notify(`已加入隐私下载：${item.file_name}`);
    } catch (e) {
      notify(`下载失败：${String(e)}`);
    }
  };

  const q = (tab.search ?? "").trim().toLowerCase();
  const visible = useMemo(
    () => (q ? files.filter((f) => f.file_name.toLowerCase().includes(q)) : files),
    [files, q],
  );

  const actionsRef = useRef({ lock, upload, loadFiles, loadStatus, download });
  actionsRef.current = { lock, upload, loadFiles, loadStatus, download };

  const cmdSet = useMemo<CommandSet>(() => {
    if (!unlocked) {
      return {
        main: [
          {
            id: "refresh",
            label: "刷新",
            icon: <IconRefresh size={15} />,
            onClick: () => void actionsRef.current.loadStatus(),
          },
        ],
      };
    }
    return {
      main: [
        {
          id: "upload",
          label: "上传",
          icon: <IconUpload size={15} />,
          primary: true,
          onClick: () => void actionsRef.current.upload(),
        },
        {
          id: "refresh",
          label: "刷新",
          icon: <IconRefresh size={15} />,
          onClick: () => void actionsRef.current.loadFiles(),
        },
        {
          id: "lock",
          label: "立即锁定",
          icon: <IconLock size={15} />,
          danger: true,
          dividerBefore: true,
          onClick: () => void actionsRef.current.lock(),
        },
      ],
    };
  }, [unlocked]);

  useEffect(() => {
    if (!active) return;
    setCommands(cmdSet);
    return () => setCommands(null);
  }, [active, cmdSet, setCommands]);

  useEffect(() => {
    if (!active) return;
    setStatus({ kind: "text", text: unlocked ? `隐私空间 · 已解锁 · ${files.length} 项` : "隐私空间 · 已锁定" });
    return () => setStatus(null);
  }, [active, unlocked, files.length, setStatus]);

  return (
    <div className="page-view">
      <div className="page-inner">
        <div className="split-layout privacy-layout">
          <section className="panel privacy-main">
            {loading ? (
              <div className="privacy-loading muted">正在检查隐私空间状态…</div>
            ) : !unlocked ? (
              <div className="privacy-locked">
                <div className="privacy-lock-badge">
                  <IconLock size={30} />
                </div>
                <h2>{configured ? "隐私空间已锁定" : "创建隐私空间"}</h2>
                <p className="privacy-locked-desc">
                  {configured
                    ? "输入独立密码解锁。解锁状态仅保存在内存中，锁定或离开本页后立即清除。"
                    : "首次使用需设置独立密码，系统会在网盘根目录创建“隐私空间”目录，密码只以 Argon2 哈希保存在本机。"}
                </p>
                <div className="privacy-form">
                  <div className="input-with-btn">
                    <input
                      className="input"
                      type="password"
                      autoFocus
                      placeholder={configured ? "输入隐私空间密码" : "设置隐私空间密码（至少 4 位）"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void submit();
                      }}
                    />
                    <button type="button" className="btn primary" disabled={busy} onClick={() => void submit()}>
                      {busy ? "处理中…" : configured ? "解锁" : "创建并解锁"}
                    </button>
                  </div>
                  {!configured ? (
                    <input
                      className="input"
                      type="password"
                      placeholder="再次输入密码确认"
                      value={confirm}
                      onChange={(e) => setConfirm(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void submit();
                      }}
                    />
                  ) : null}
                  {error ? <div className="field-error">{error}</div> : null}
                </div>
                <p className="privacy-foot-note">
                  密码哈希保存在本机数据库，不发送到任何第三方；请自行牢记，本客户端不提供找回
                </p>
              </div>
            ) : (
              <>
                <div className="privacy-head">
                  <div className="privacy-head-left">
                    <span className="privacy-head-ico">
                      <IconShield size={17} />
                    </span>
                    <div>
                      <div className="privacy-head-title">隐私空间</div>
                      <div className="privacy-head-sub">独立密码解锁 · 离开页面自动锁定</div>
                    </div>
                  </div>
                  <div className="row-actions">
                    <button type="button" className="icon-btn sm" title="刷新" onClick={() => void loadFiles()}>
                      <IconRefresh size={15} />
                    </button>
                    <button type="button" className="btn sm" onClick={() => void upload()}>
                      <IconUpload size={13} />
                      上传
                    </button>
                    <button type="button" className="btn sm danger-ghost" onClick={() => void lock()}>
                      <IconLock size={13} />
                      立即锁定
                    </button>
                  </div>
                </div>

                {visible.length > 0 ? (
                  <div className="table-wrap">
                    <table className="data-table privacy-table" style={{ minWidth: 520 }}>
                      <colgroup>
                        <col />
                        <col style={{ width: 96 }} />
                        <col style={{ width: 150 }} />
                        <col style={{ width: 90 }} />
                      </colgroup>
                      <thead>
                        <tr>
                          <th style={{ paddingLeft: 14 }}>名称</th>
                          <th className="align-right">大小</th>
                          <th>修改时间</th>
                          <th className="align-right">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visible.map((item) => (
                          <tr key={item.fid}>
                            <td style={{ paddingLeft: 14 }}>
                              <div className="name-cell">
                                <FileGlyph kind={kindOf(item)} dir={item.dir} size={20} />
                                <span className="name-text" title={item.file_name}>
                                  {item.file_name}
                                </span>
                              </div>
                            </td>
                            <td className="align-right muted tabular">{item.dir ? "—" : formatBytes(item.size)}</td>
                            <td className="muted tabular">{item.updated_at ? formatDate(item.updated_at) : "—"}</td>
                            <td>
                              <div className="row-actions">
                                {!item.dir ? (
                                  <button
                                    type="button"
                                    className="btn sm ghost"
                                    onClick={() => void download(item)}
                                  >
                                    <IconDownload size={13} />
                                    下载
                                  </button>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState
                    icon={q ? <IconSearch size={22} /> : <IconLock size={22} />}
                    title={q ? "隐私空间里没有匹配的文件" : "隐私空间里还没有文件"}
                    desc={
                      q
                        ? "试试其他关键词"
                        : "点击“上传”把文件放进网盘 /隐私空间 目录，不会出现在普通文件列表中"
                    }
                  />
                )}
                <div className="privacy-bottom-note">
                  下载位置：下载目录 / 隐私空间 ；锁定会取消进行中的隐私传输并清理任务记录
                </div>
              </>
            )}
          </section>

          <aside className="panel privacy-aside">
            <div className="panel-head">
              <div className="panel-title">安全边界</div>
            </div>
            <ol className="privacy-rules">
              <li>
                <span className="privacy-rule-no">01</span>
                <span>独立密码以 Argon2 哈希保存在本机数据库，明文密码不落盘、不进入日志。</span>
              </li>
              <li>
                <span className="privacy-rule-no">02</span>
                <span>解锁状态只保存在应用内存中；锁定、退出登录或离开本页都会立即清除。</span>
              </li>
              <li>
                <span className="privacy-rule-no">03</span>
                <span>
                  隐私文件存放在网盘根目录的独立“隐私空间”文件夹，普通文件页不会直接列出（进入根目录同名文件夹除外）。
                </span>
              </li>
              <li>
                <span className="privacy-rule-no">04</span>
                <span>锁定时会取消正在进行的隐私上传/下载并删除对应任务记录。</span>
              </li>
            </ol>
          </aside>
        </div>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createShare,
  deleteShare,
  listFiles,
  listShares,
  parseShare,
  saveShare,
} from "../../lib/backend";
import { kindOf } from "../../lib/backend";
import { formatBytes, formatDate } from "../../lib/format";
import type { TabState } from "../../lib/tabs";
import type { QuarkFileItem, ShareParsed, ShareRecord } from "../../lib/types";
import type { CommandSet, StatusPayload } from "../../shell/types";
import { Modal } from "../../ui/Dialog";
import {
  IconClose,
  IconCopy,
  IconFile,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconShare,
} from "../../ui/Icons";
import { EmptyState, ErrorBanner } from "../../ui/misc";
import FileGlyph from "../files/FileIcon";

interface Props {
  tab: TabState;
  active: boolean;
  notify: (msg: string) => void;
  setCommands: (c: CommandSet | null) => void;
  setStatus: (s: StatusPayload | null) => void;
}

const EXPIRE_OPTIONS = [
  { days: 1, label: "1 天" },
  { days: 7, label: "7 天" },
  { days: 30, label: "30 天" },
  { days: 3650, label: "永久" },
];

function isExpired(s: ShareRecord): boolean {
  if (s.expire_days >= 3650) return false;
  return s.created_at + s.expire_days * 86_400 < Math.floor(Date.now() / 1000);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

interface CreatorState {
  open: boolean;
  loading: boolean;
  items: QuarkFileItem[];
  selected: Set<string>;
  title: string;
  expireDays: number;
  passcode: string;
  busy: boolean;
}

const EMPTY_CREATOR: CreatorState = {
  open: false,
  loading: false,
  items: [],
  selected: new Set(),
  title: "",
  expireDays: 7,
  passcode: "",
  busy: false,
};

/** 分享：我的分享（列表/复制/取消）+ 转存他人分享 + 创建分享 */
export default function ShareView({ tab, active, notify, setCommands, setStatus }: Props) {
  const [shares, setShares] = useState<ShareRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [link, setLink] = useState("");
  const [code, setCode] = useState("");
  const [parsed, setParsed] = useState<ShareParsed | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [creator, setCreator] = useState<CreatorState>(EMPTY_CREATOR);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setShares(await listShares());
    } catch (e) {
      notify(`读取分享列表失败：${String(e)}`);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const openCreator = async () => {
    setCreator({ ...EMPTY_CREATOR, open: true, loading: true });
    try {
      const page = await listFiles("0", 1, 200);
      setCreator((c) => ({ ...c, loading: false, items: page.items }));
    } catch (e) {
      setCreator(EMPTY_CREATOR);
      notify(`读取目录失败：${String(e)}`);
    }
  };

  const submitCreate = async () => {
    const { selected, items, title, expireDays, passcode } = creator;
    if (selected.size === 0) {
      notify("请选择要分享的文件或文件夹");
      return;
    }
    const chosen = items.filter((i) => selected.has(i.fid));
    const first = chosen[0];
    setCreator((c) => ({ ...c, busy: true }));
    try {
      const rec = await createShare({
        title: title.trim() || first.file_name,
        fids: chosen.map((i) => i.fid),
        fileName: chosen.length === 1 ? first.file_name : `${first.file_name} 等 ${chosen.length} 项`,
        totalSize: chosen.reduce((sum, i) => sum + (i.size || 0), 0),
        expireDays,
        passcode: passcode.trim(),
      });
      notify(`分享已创建：${rec.share_url}`);
      setCreator(EMPTY_CREATOR);
      await refresh();
    } catch (e) {
      setCreator((c) => ({ ...c, busy: false }));
      notify(`创建分享失败：${String(e)}`);
    }
  };

  const removeShare = async (s: ShareRecord) => {
    try {
      await deleteShare(s.id);
      notify("已取消分享");
      await refresh();
    } catch (e) {
      notify(`${String(e)}`);
    }
  };

  const doParse = async () => {
    if (!link.trim()) {
      notify("请先粘贴分享链接");
      return;
    }
    setParsing(true);
    setParseError(null);
    setParsed(null);
    try {
      const res = await parseShare(link.trim(), code.trim() || undefined);
      setParsed(res);
      setPicked(new Set(res.files.map((f) => f.fid)));
      notify(`解析成功：${res.title || res.pwd_id}，共 ${res.files.length} 项`);
    } catch (e) {
      setParseError(String(e));
    } finally {
      setParsing(false);
    }
  };

  const doSave = async () => {
    if (!parsed) return;
    if (picked.size === 0) {
      notify("请至少选择一个要转存的条目");
      return;
    }
    setSaving(true);
    try {
      await saveShare({
        pwdId: parsed.pwd_id,
        stoken: parsed.stoken,
        fids: [...picked],
        toParentFid: "0",
      });
      notify(`已转存 ${picked.size} 项到“全部文件”`);
      setParsed(null);
      setLink("");
      setCode("");
    } catch (e) {
      notify(`转存失败：${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const q = (tab.search ?? "").trim().toLowerCase();
  const visibleShares = useMemo(
    () =>
      q
        ? shares.filter(
            (s) =>
              s.title.toLowerCase().includes(q) || s.file_name.toLowerCase().includes(q),
          )
        : shares,
    [shares, q],
  );

  const actionsRef = useRef({ refresh, openCreator });
  actionsRef.current = { refresh, openCreator };

  const cmdSet = useMemo<CommandSet>(
    () => ({
      main: [
        {
          id: "create",
          label: "创建分享",
          icon: <IconPlus size={15} />,
          primary: true,
          onClick: () => void actionsRef.current.openCreator(),
        },
        {
          id: "refresh",
          label: "刷新",
          icon: <IconRefresh size={15} />,
          dividerBefore: true,
          onClick: () => void actionsRef.current.refresh(),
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
    setStatus({ kind: "text", text: `我的分享 · 共 ${shares.length} 条记录` });
    return () => setStatus(null);
  }, [active, shares.length, setStatus]);

  return (
    <div className="page-view">
      <div className="page-inner">
        <div className="split-layout">
          <div className="split-main">
            <div className="section-head">
              <div className="section-label">
                <IconShare size={15} className="section-ico" />
                我的分享
                <span className="count">{visibleShares.length} 条</span>
              </div>
            </div>

            {visibleShares.length === 0 ? (
              loading ? (
                <section className="panel share-empty-pad">
                  <div className="muted">正在读取分享记录…</div>
                </section>
              ) : (
                <section className="panel">
                  <EmptyState
                    icon={q ? <IconSearch size={24} /> : <IconShare size={24} />}
                    title={q ? `没有与“${tab.search}”匹配的分享` : "还没有分享"}
                    desc={
                      q
                        ? "试试其他关键词"
                        : "点击“创建分享”，从根目录选择文件生成带提取码的分享链接"
                    }
                  >
                    {!q ? (
                      <button type="button" className="btn primary" onClick={() => void openCreator()}>
                        <IconPlus size={14} />
                        创建分享
                      </button>
                    ) : null}
                  </EmptyState>
                </section>
              )
            ) : (
              <div className="share-list">
                {visibleShares.map((s) => {
                  const expired = isExpired(s);
                  return (
                    <article key={s.id} className="panel share-card" data-expired={expired || undefined}>
                      <div className="share-card-top">
                        <span className="share-card-ico" data-expired={expired || undefined}>
                          <IconShare size={17} />
                        </span>
                        <div className="share-card-title-wrap">
                          <div className="share-card-title truncate" title={s.title}>
                            {s.title}
                          </div>
                          <div className="share-card-sub">
                            <IconFile size={12} />
                            <span className="truncate">{s.file_name}</span>
                            {s.size > 0 ? <span className="tabular"> · {formatBytes(s.size)}</span> : null}
                          </div>
                        </div>
                        <span className="chip" data-tone={expired ? "neutral" : "ok"}>
                          {expired ? "已过期" : "分享中"}
                        </span>
                      </div>

                      <div className="share-card-meta">
                        <div>
                          <span>提取码</span>
                          <b className="mono">{s.passcode || "无"}</b>
                        </div>
                        <div>
                          <span>有效期</span>
                          <b>{s.expire_days >= 3650 ? "永久" : `${s.expire_days} 天`}</b>
                        </div>
                        <div>
                          <span>创建时间</span>
                          <b className="tabular">{formatDate(s.created_at)}</b>
                        </div>
                      </div>

                      <div className="share-card-foot">
                        <span className="share-card-url mono truncate" title={s.share_url}>
                          {s.share_url}
                        </span>
                        <div className="share-card-actions">
                          <button
                            type="button"
                            className="btn sm ghost"
                            title="复制链接与提取码"
                            onClick={() =>
                              void copyText(
                                s.passcode ? `${s.share_url} 提取码：${s.passcode}` : s.share_url,
                              ).then((ok) => notify(ok ? "已复制分享链接" : "复制失败，请手动选择文本"))
                            }
                          >
                            <IconCopy size={13} />
                            复制
                          </button>
                          {!expired ? (
                            <button
                              type="button"
                              className="btn sm ghost danger-ghost"
                              onClick={() => void removeShare(s)}
                            >
                              取消分享
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          <aside className="panel save-panel">
            <div className="panel-head">
              <div>
                <div className="panel-title">转存分享</div>
                <div className="panel-sub">粘贴夸克分享链接与提取码，解析后选择性保存到“全部文件”。</div>
              </div>
            </div>
            <div className="save-form">
              <label className="field-col">
                <span className="field-label">分享链接</span>
                <input
                  className="input"
                  placeholder="https://pan.quark.cn/s/..."
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void doParse();
                  }}
                />
              </label>
              <label className="field-col">
                <span className="field-label">提取码</span>
                <input
                  className="input"
                  placeholder="如 8k2m（无密码留空）"
                  value={code}
                  maxLength={8}
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void doParse();
                  }}
                />
              </label>
              <button type="button" className="btn primary" disabled={parsing} onClick={() => void doParse()}>
                {parsing ? "解析中…" : "解析分享"}
              </button>

              {parseError ? (
                <ErrorBanner message={`解析失败：${parseError}`} />
              ) : null}

              {parsed ? (
                <div className="save-parsed">
                  <div className="save-parsed-head">
                    <div className="truncate save-parsed-title" title={parsed.title}>
                      {parsed.title || parsed.pwd_id}
                    </div>
                    <button
                      type="button"
                      className="icon-btn sm"
                      title="清除解析结果"
                      onClick={() => setParsed(null)}
                    >
                      <IconClose size={13} />
                    </button>
                  </div>
                  <div className="save-parsed-hint">勾选要转存的条目</div>
                  <div className="save-parsed-list">
                    {parsed.files.length === 0 ? (
                      <div className="save-parsed-empty">该分享没有可显示的条目</div>
                    ) : (
                      parsed.files.map((f) => {
                        const checked = picked.has(f.fid);
                        return (
                          <label key={f.fid} className="check-row" data-checked={checked || undefined}>
                            <input
                              type="checkbox"
                              className="row-check"
                              checked={checked}
                              onChange={() =>
                                setPicked((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(f.fid)) next.delete(f.fid);
                                  else next.add(f.fid);
                                  return next;
                                })
                              }
                            />
                            <FileGlyph kind={kindOf(f)} dir={f.dir} size={18} />
                            <span className="truncate check-row-name">{f.file_name}</span>
                            {!f.dir ? (
                              <span className="faint tabular check-row-meta">{formatBytes(f.size)}</span>
                            ) : null}
                          </label>
                        );
                      })
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={saving}
                    onClick={() => void doSave()}
                  >
                    {saving ? "转存中…" : `转存选中（${picked.size} 项）`}
                  </button>
                </div>
              ) : null}

              <p className="save-note">
                转存只保存到自己的网盘，不绕过提取码校验；解析失败会给出明确错误原因。
              </p>
            </div>
          </aside>
        </div>
      </div>

      <Modal
        open={creator.open}
        title="创建分享"
        width={540}
        dismissable={!creator.busy}
        onClose={() => !creator.busy && setCreator(EMPTY_CREATOR)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={creator.busy}
              onClick={() => setCreator(EMPTY_CREATOR)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={creator.busy || creator.selected.size === 0}
              onClick={() => void submitCreate()}
            >
              {creator.busy ? "创建中…" : "创建分享"}
            </button>
          </>
        }
      >
        <div className="creator">
          <div className="field-label">从根目录选择要分享的文件或文件夹</div>
          {creator.loading ? (
            <div className="creator-loading">正在读取根目录…</div>
          ) : creator.items.length === 0 ? (
            <div className="creator-loading">根目录为空，无法创建分享</div>
          ) : (
            <div className="save-parsed-list creator-list">
              {creator.items.map((f) => {
                const checked = creator.selected.has(f.fid);
                return (
                  <label key={f.fid} className="check-row" data-checked={checked || undefined}>
                    <input
                      type="checkbox"
                      className="row-check"
                      checked={checked}
                      onChange={() =>
                        setCreator((c) => {
                          const next = new Set(c.selected);
                          if (next.has(f.fid)) next.delete(f.fid);
                          else next.add(f.fid);
                          return { ...c, selected: next };
                        })
                      }
                    />
                    <FileGlyph kind={kindOf(f)} dir={f.dir} size={18} />
                    <span className="truncate check-row-name">{f.file_name}</span>
                    {!f.dir ? (
                      <span className="faint tabular check-row-meta">{formatBytes(f.size)}</span>
                    ) : null}
                  </label>
                );
              })}
            </div>
          )}
          <div className="creator-grid">
            <label className="field-col creator-span2">
              <span className="field-label">分享标题（留空用文件名）</span>
              <input
                className="input"
                value={creator.title}
                placeholder="例如：项目资料包"
                onChange={(e) => setCreator((c) => ({ ...c, title: e.target.value }))}
              />
            </label>
            <label className="field-col">
              <span className="field-label">有效期</span>
              <select
                className="input"
                value={creator.expireDays}
                onChange={(e) => setCreator((c) => ({ ...c, expireDays: Number(e.target.value) }))}
              >
                {EXPIRE_OPTIONS.map((o) => (
                  <option key={o.days} value={o.days}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-col">
              <span className="field-label">提取码（留空无密码）</span>
              <input
                className="input"
                maxLength={6}
                value={creator.passcode}
                placeholder="如 8k2m"
                onChange={(e) => setCreator((c) => ({ ...c, passcode: e.target.value }))}
              />
            </label>
          </div>
        </div>
      </Modal>
    </div>
  );
}

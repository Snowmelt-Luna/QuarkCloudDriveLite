import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createSyncPair,
  deleteSyncPair,
  listSyncPairs,
  pickDirectory,
  runSync,
} from "../../lib/backend";
import { formatDate } from "../../lib/format";
import type { TabState } from "../../lib/tabs";
import type { SyncPair, SyncReport } from "../../lib/types";
import type { CommandSet, StatusPayload } from "../../shell/types";
import { IconFolder, IconPlus, IconRefresh, IconSync, IconTrash } from "../../ui/Icons";
import { EmptyState } from "../../ui/misc";

interface Props {
  tab: TabState;
  active: boolean;
  notify: (msg: string) => void;
  setCommands: (c: CommandSet | null) => void;
  setStatus: (s: StatusPayload | null) => void;
}

type PairStatus = "idle" | "syncing" | "conflict" | "error";

const STATUS_META: Record<PairStatus, { label: string; tone: "ok" | "accent" | "warn" | "danger" }> = {
  idle: { label: "已同步", tone: "ok" },
  syncing: { label: "同步中", tone: "accent" },
  conflict: { label: "存在冲突", tone: "warn" },
  error: { label: "同步失败", tone: "danger" },
};

/** 同步空间：本地目录 ↔ 网盘目录，手动/定时 + 冲突保留两份 */
export default function SyncView({ tab, active, notify, setCommands, setStatus }: Props) {
  const [pairs, setPairs] = useState<SyncPair[]>([]);
  const [statuses, setStatuses] = useState<
    Record<string, { status: PairStatus; report?: SyncReport }>
  >({});
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [localDir, setLocalDir] = useState("");
  const [remotePath, setRemotePath] = useState("/");
  const [intervalMin, setIntervalMin] = useState("0");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setPairs(await listSyncPairs());
    } catch (e) {
      notify(`读取同步对失败：${String(e)}`);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const addPair = async () => {
    if (!name.trim() || !localDir.trim()) {
      notify("请填写同步对名称与本地目录");
      return;
    }
    setBusy(true);
    try {
      const min = Number(intervalMin);
      const created = await createSyncPair({
        name: name.trim(),
        localDir: localDir.trim(),
        remotePath: remotePath.trim() || "/",
        intervalSecs: Number.isFinite(min) && min > 0 ? Math.round(min * 60) : null,
      });
      setPairs((prev) => [...prev, created]);
      setName("");
      setLocalDir("");
      setRemotePath("/");
      setIntervalMin("0");
      setShowForm(false);
      notify(`已创建同步对“${created.name}”，远端目录已就绪`);
    } catch (e) {
      notify(`创建失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const startSync = async (pair: SyncPair) => {
    setStatuses((prev) => ({ ...prev, [pair.id]: { status: "syncing" } }));
    try {
      const report = await runSync(pair.id);
      const status: PairStatus =
        report.errors.length > 0 ? "error" : report.conflicts > 0 ? "conflict" : "idle";
      setStatuses((prev) => ({ ...prev, [pair.id]: { status, report } }));
      const parts = [
        `上传 ${report.uploaded}`,
        `下载 ${report.downloaded}`,
        `冲突 ${report.conflicts}`,
        `跳过 ${report.skipped}`,
      ];
      notify(
        report.errors.length > 0
          ? `同步完成但存在错误：${parts.join(" · ")}（${report.errors[0]}）`
          : `同步完成：${parts.join(" · ")}`,
      );
      await refresh();
    } catch (e) {
      setStatuses((prev) => ({ ...prev, [pair.id]: { status: "error" } }));
      notify(`同步失败：${String(e)}`);
    }
  };

  const removePair = async (pair: SyncPair) => {
    try {
      await deleteSyncPair(pair.id);
      setPairs((prev) => prev.filter((p) => p.id !== pair.id));
      notify(`已删除同步对“${pair.name}”`);
    } catch (e) {
      notify(`删除失败：${String(e)}`);
    }
  };

  const browseDir = async () => {
    const dir = await pickDirectory();
    if (dir) setLocalDir(dir);
  };

  const q = (tab.search ?? "").trim().toLowerCase();
  const visiblePairs = useMemo(
    () => (q ? pairs.filter((p) => p.name.toLowerCase().includes(q) || p.local_dir.toLowerCase().includes(q)) : pairs),
    [pairs, q],
  );

  const actionsRef = useRef({ refresh });
  actionsRef.current = { refresh };

  const cmdSet = useMemo<CommandSet>(
    () => ({
      main: [
        {
          id: "new-pair",
          label: "新建同步对",
          icon: <IconPlus size={15} />,
          primary: true,
          onClick: () => setShowForm((v) => !v),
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
    setStatus({ kind: "text", text: `同步空间 · 共 ${pairs.length} 个同步对` });
    return () => setStatus(null);
  }, [active, pairs.length, setStatus]);

  return (
    <div className="page-view">
      <div className="page-inner">
        <section className="panel strategy-banner">
          <span className="strategy-ico">
            <IconSync size={19} />
          </span>
          <div className="strategy-text">
            <div className="strategy-title">手动 / 定时同步 · 冲突保留两份</div>
            <div className="strategy-desc">
              默认仅手动触发，也可为同步对设置定时扫描。两侧名称相同但内容不同的文件，远端版本另存为
              <span className="mono strategy-code"> 名称.conflict-remote-时间 </span>
              副本，本地原件保持不动，不会静默覆盖任一版本。
            </div>
          </div>
        </section>

        {showForm ? (
          <section className="panel sync-form fade-in">
            <div className="sync-form-grid">
              <label className="field-col">
                <span className="field-label">同步对名称</span>
                <input className="input" placeholder="例如：工作文档" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="field-col">
                <span className="field-label">本地目录</span>
                <div className="input-with-btn">
                  <input
                    className="input"
                    placeholder="D:/Documents/Work"
                    value={localDir}
                    onChange={(e) => setLocalDir(e.target.value)}
                  />
                  <button type="button" className="btn" onClick={() => void browseDir()}>
                    浏览…
                  </button>
                </div>
              </label>
              <label className="field-col">
                <span className="field-label">网盘目录路径（不存在会逐级创建）</span>
                <input
                  className="input"
                  placeholder="/工作资料"
                  value={remotePath}
                  onChange={(e) => setRemotePath(e.target.value)}
                />
              </label>
              <label className="field-col">
                <span className="field-label">定时扫描间隔（分钟，0 = 仅手动）</span>
                <input
                  className="input"
                  type="number"
                  min={0}
                  value={intervalMin}
                  onChange={(e) => setIntervalMin(e.target.value)}
                />
              </label>
            </div>
            <div className="sync-form-foot">
              <button type="button" className="btn" onClick={() => setShowForm(false)}>
                取消
              </button>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void addPair()}>
                {busy ? "创建中…" : "创建同步对"}
              </button>
            </div>
          </section>
        ) : null}

        {visiblePairs.length === 0 ? (
          <section className="panel">
            {loading ? (
              <div className="sync-loading muted">正在读取同步对…</div>
            ) : (
              <EmptyState
                icon={<IconSync size={24} />}
                title={q ? `没有与“${tab.search}”匹配的同步对` : "还没有同步对"}
                desc="点击“新建同步对”，选择本地目录与网盘目录后即可手动或定时同步"
              >
                {!q ? (
                  <button type="button" className="btn primary" onClick={() => setShowForm(true)}>
                    <IconPlus size={14} />
                    新建同步对
                  </button>
                ) : null}
              </EmptyState>
            )}
          </section>
        ) : (
          <div className="sync-grid">
            {visiblePairs.map((pair) => {
              const st = statuses[pair.id];
              const status: PairStatus = st?.status ?? "idle";
              const meta = STATUS_META[status];
              const syncing = status === "syncing";
              const report = st?.report;
              return (
                <article key={pair.id} className="panel sync-card">
                  <div className="sync-card-head">
                    <div className="sync-card-id">
                      <span className="sync-card-ico">
                        <IconFolder size={17} />
                      </span>
                      <div className="min0">
                        <div className="sync-card-name truncate" title={pair.name}>
                          {pair.name}
                        </div>
                        <div className="sync-card-freq">
                          {pair.interval_secs
                            ? `每 ${Math.round(pair.interval_secs / 60)} 分钟扫描`
                            : "仅手动同步"}
                        </div>
                      </div>
                    </div>
                    <span className="chip" data-tone={meta.tone}>
                      {meta.label}
                    </span>
                  </div>

                  <div className="sync-paths">
                    <div className="sync-path-row">
                      <span className="sync-path-label">本地</span>
                      <span className="mono truncate" title={pair.local_dir}>
                        {pair.local_dir}
                      </span>
                    </div>
                    <div className="sync-path-row">
                      <span className="sync-path-label">网盘</span>
                      <span className="mono truncate" title={`${pair.remote_path}（fid ${pair.remote_fid}）`}>
                        {pair.remote_path}
                        <span className="faint">（fid {pair.remote_fid}）</span>
                      </span>
                    </div>
                  </div>

                  {report ? (
                    <div
                      className="sync-report"
                      data-tone={
                        report.errors.length > 0 ? "danger" : report.conflicts > 0 ? "warn" : "neutral"
                      }
                    >
                      <div>
                        上次结果：上传 {report.uploaded} · 下载 {report.downloaded} · 冲突 {report.conflicts} ·
                        跳过 {report.skipped}
                      </div>
                      {report.errors.length > 0 ? (
                        <div className="sync-report-extra" title={report.errors.join("\n")}>
                          {report.errors.length} 个错误：{report.errors[0]}
                        </div>
                      ) : null}
                      {report.conflicts > 0 && report.errors.length === 0 ? (
                        <div className="sync-report-extra">
                          冲突文件的远端版本已另存为 conflict 副本，请检查后合并
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="sync-card-foot">
                    <span className="faint">
                      上次同步：{pair.last_sync_at ? formatDate(pair.last_sync_at) : "从未"}
                    </span>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="icon-btn sm"
                        title="删除同步对"
                        onClick={() => void removePair(pair)}
                      >
                        <IconTrash size={14} />
                      </button>
                      <button type="button" className="btn sm" disabled={syncing} onClick={() => void startSync(pair)}>
                        <IconRefresh size={13} className={syncing ? "spin" : undefined} />
                        {syncing ? "同步中…" : "立即同步"}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

      </div>
    </div>
  );
}

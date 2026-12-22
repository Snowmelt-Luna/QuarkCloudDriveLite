import { useEffect, useMemo, useRef, useState } from "react";
import { openDownloadDir, openPath } from "../../lib/backend";
import { formatBytes, percent, stateLabel } from "../../lib/format";
import type { TabState } from "../../lib/tabs";
import type { TransferState, TransferTask } from "../../lib/types";
import type { CommandSet, StatusPayload } from "../../shell/types";
import {
  IconClose,
  IconDownload,
  IconFolder,
  IconOpen,
  IconPause,
  IconPlay,
  IconRefresh,
  IconTrash,
  IconUpload,
} from "../../ui/Icons";
import { EmptyState, Spinner } from "../../ui/misc";

interface Props {
  tab: TabState;
  active: boolean;
  tasks: TransferTask[];
  notify: (msg: string) => void;
  setCommands: (c: CommandSet | null) => void;
  setStatus: (s: StatusPayload | null) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onDelete: (id: string) => void;
  onNewUpload: () => void;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onRetryFailed: () => void;
  onClearFinished: () => void;
}

type Filter = "all" | "active" | "done" | "other";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "active", label: "传输中" },
  { id: "done", label: "已完成" },
  { id: "other", label: "失败 / 暂停" },
];

interface SpeedInfo {
  speed: number;
  eta: number | null;
}

function matches(t: TransferTask, filter: Filter): boolean {
  if (filter === "active") return t.state === "running" || t.state === "queued";
  if (filter === "done") return t.state === "done";
  if (filter === "other")
    return t.state === "failed" || t.state === "paused" || t.state === "cancelled";
  return true;
}

function formatEta(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0 秒";
  const s = Math.round(sec);
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  return `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`;
}

const STATE_TONE: Record<TransferState, "accent" | "neutral" | "warn" | "ok" | "danger"> = {
  running: "accent",
  queued: "neutral",
  paused: "warn",
  done: "ok",
  failed: "danger",
  cancelled: "neutral",
};

/** 传输中心：活动/已完成/失败筛选 + 实时速度与剩余时间 + 批量控制 */
export default function TransferView(props: Props) {
  const { tab, active, tasks, setCommands, setStatus } = props;
  const propsRef = useRef(props);
  propsRef.current = props;

  const [filter, setFilter] = useState<Filter>("all");
  const [speeds, setSpeeds] = useState<Record<string, SpeedInfo>>({});
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const prevRef = useRef<{ t: number; map: Record<string, { x: number; speed: number }> }>({
    t: Date.now(),
    map: {},
  });

  // 每秒采样一次进度差，平滑计算速度与剩余时间
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      const prev = prevRef.current;
      const dt = (now - prev.t) / 1000;
      const nextSpeeds: Record<string, SpeedInfo> = {};
      const nextMap: Record<string, { x: number; speed: number }> = {};
      for (const task of tasksRef.current) {
        const old = prev.map[task.id];
        if (task.state === "running" && dt > 0) {
          const instant = old ? Math.max(0, (task.transferred - old.x) / dt) : 0;
          const smoothed = old ? old.speed * 0.55 + instant * 0.45 : instant;
          const remain = Math.max(0, task.total_size - task.transferred);
          const eta =
            smoothed > 0 && remain > 0
              ? remain / smoothed
              : task.total_size > 0 && remain === 0
                ? 0
                : null;
          nextSpeeds[task.id] = { speed: smoothed, eta };
          nextMap[task.id] = { x: task.transferred, speed: smoothed };
        }
      }
      prevRef.current = { t: now, map: nextMap };
      setSpeeds(nextSpeeds);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const counts = useMemo(() => {
    const map: Record<Filter, number> = { all: tasks.length, active: 0, done: 0, other: 0 };
    let queued = 0;
    let paused = 0;
    let failed = 0;
    let done = 0;
    let cancelled = 0;
    for (const t of tasks) {
      if (matches(t, "active")) map.active += 1;
      if (matches(t, "done")) map.done += 1;
      if (matches(t, "other")) map.other += 1;
      if (t.state === "queued") queued += 1;
      if (t.state === "paused") paused += 1;
      if (t.state === "failed") failed += 1;
      if (t.state === "done") done += 1;
      if (t.state === "cancelled") cancelled += 1;
    }
    return { map, queued, paused, failed, done, cancelled };
  }, [tasks]);

  const totals = useMemo(() => {
    let up = 0;
    let down = 0;
    for (const t of tasks) {
      const sp = speeds[t.id]?.speed ?? 0;
      if (t.state !== "running" || sp <= 0) continue;
      if (t.kind === "upload") up += sp;
      else down += sp;
    }
    return { up, down };
  }, [tasks, speeds]);

  const q = (tab.search ?? "").trim().toLowerCase();
  const visible = useMemo(
    () =>
      tasks.filter(
        (t) => matches(t, filter) && (!q || t.file_name.toLowerCase().includes(q)),
      ),
    [tasks, filter, q],
  );

  const openTaskPath = async (path: string, reveal: boolean) => {
    try {
      await openPath(path, reveal);
    } catch (e) {
      propsRef.current.notify("打开失败：" + String(e));
    }
  };

  const hasResumable = counts.paused + counts.failed + counts.cancelled > 0;
  const clearable = counts.done + counts.cancelled;
  const running = counts.map.active - counts.queued;

  const cmdSet = useMemo<CommandSet>(
    () => ({
      main: [
        {
          id: "pause-all",
          label: "暂停全部",
          icon: <IconPause size={15} />,
          disabled: counts.map.active === 0,
          title: "暂停正在传输与排队中的任务",
          onClick: () => propsRef.current.onPauseAll(),
        },
        {
          id: "resume-all",
          label: "恢复全部",
          icon: <IconPlay size={15} />,
          disabled: !hasResumable,
          title: "继续暂停、失败或取消的任务",
          onClick: () => propsRef.current.onResumeAll(),
        },
        {
          id: "retry-failed",
          label: counts.failed > 0 ? `重试失败 (${counts.failed})` : "重试失败",
          icon: <IconRefresh size={15} />,
          disabled: counts.failed === 0,
          onClick: () => propsRef.current.onRetryFailed(),
        },
        {
          id: "clear-finished",
          label: "清除已完成",
          icon: <IconTrash size={15} />,
          disabled: clearable === 0,
          title: "清除已完成与已取消的任务记录",
          onClick: () => propsRef.current.onClearFinished(),
        },
        {
          id: "new-upload",
          label: "新建上传",
          icon: <IconUpload size={15} />,
          primary: true,
          dividerBefore: true,
          onClick: () => propsRef.current.onNewUpload(),
        },
      ],
      more: [
        {
          id: "open-download-dir",
          label: "打开下载目录",
          icon: <IconFolder size={15} />,
          onClick: () => {
            void openDownloadDir().catch((e) => propsRef.current.notify("打开下载目录失败：" + String(e)));
          },
        },
      ],
    }),
    [
      counts.map.active,
      counts.failed,
      counts.paused,
      counts.cancelled,
      counts.done,
      hasResumable,
      clearable,
    ],
  );

  useEffect(() => {
    if (!active) return;
    setCommands(cmdSet);
    return () => setCommands(null);
  }, [active, cmdSet, setCommands]);

  useEffect(() => {
    if (!active) return;
    setStatus({
      kind: "text",
      text: `共 ${tasks.length} 个任务 · 传输中 ${counts.map.active} · 已完成 ${counts.done}`,
    });
    return () => setStatus(null);
  }, [active, tasks.length, counts.map.active, counts.done, setStatus]);

  return (
    <div className="page-view">
      <div className="page-inner">
        <div className="transfer-summary panel">
          <span className="ts-item">
            <span className="ts-dot" data-tone="accent" />
            传输中 <b className="tabular">{running}</b>
          </span>
          {counts.queued > 0 ? (
            <span className="ts-item">
              <span className="ts-dot" data-tone="muted" />
              排队 <b className="tabular">{counts.queued}</b>
            </span>
          ) : null}
          <span className="ts-item">
            <span className="ts-dot" data-tone="ok" />
            下载 <b className="tabular">{formatBytes(totals.down)}/s</b>
          </span>
          <span className="ts-item">
            <span className="ts-dot" data-tone="accent" />
            上传 <b className="tabular">{formatBytes(totals.up)}/s</b>
          </span>
          {counts.failed > 0 ? (
            <span className="ts-item" data-danger="true">
              <span className="ts-dot" data-tone="danger" />
              失败 <b className="tabular">{counts.failed}</b>
            </span>
          ) : null}
        </div>

        <section className="panel transfer-panel">
          <div className="transfer-toolbar">
            <div className="seg-tabs" role="tablist" aria-label="传输状态筛选">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.id}
                  className="seg-tab"
                  data-active={filter === f.id || undefined}
                  onClick={() => setFilter(f.id)}
                >
                  {f.label}
                  <span className="seg-count">{counts.map[f.id]}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table transfer-table" style={{ minWidth: 760 }}>
              <colgroup>
                <col />
                <col style={{ width: 256 }} />
                <col style={{ width: 96 }} />
                <col style={{ width: 88 }} />
                <col style={{ width: 96 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>文件</th>
                  <th>进度</th>
                  <th>状态</th>
                  <th className="align-right">大小</th>
                  <th className="align-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((task) => {
                  const pct = percent(task.transferred, task.total_size);
                  const isRunning = task.state === "running";
                  const sp = speeds[task.id];
                  return (
                    <tr key={task.id}>
                      <td>
                        <div className="transfer-file">
                          <span className="transfer-badge" data-kind={task.kind} title={task.kind === "upload" ? "上传" : "下载"}>
                            {task.kind === "download" ? <IconDownload size={15} /> : <IconUpload size={15} />}
                          </span>
                          <div className="transfer-file-info">
                            <div className="truncate transfer-file-name" title={task.file_name}>
                              {task.file_name}
                            </div>
                            <div className="truncate transfer-file-path" title={task.local_path}>
                              {task.local_path}
                            </div>
                            {task.error ? (
                              <div className="truncate transfer-file-error" title={task.error}>
                                {task.error}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="transfer-progress-row">
                          <div className="progress-track transfer-progress-track">
                            <div
                              className="progress-fill"
                              data-tone={
                                task.state === "done"
                                  ? "done"
                                  : task.state === "failed"
                                    ? "danger"
                                    : task.state === "queued" || task.state === "paused"
                                      ? "muted"
                                      : undefined
                              }
                              style={{ width: task.state === "queued" ? "0%" : `${pct}%` }}
                            />
                          </div>
                          <span className="transfer-pct tabular">{pct}%</span>
                        </div>
                        <div className="transfer-meta tabular">
                          {task.state === "queued" ? (
                            <span className="transfer-queue-hint">
                              <Spinner size={10} /> 等待空闲传输槽位
                            </span>
                          ) : (
                            <>
                              {formatBytes(task.transferred)} / {formatBytes(task.total_size)}
                              {isRunning && sp && sp.speed > 0 ? (
                                <>
                                  {" · "}
                                  <span className="transfer-speed">{formatBytes(sp.speed)}/s</span>
                                  {sp.eta !== null && sp.eta > 0 ? ` · 剩余 ${formatEta(sp.eta)}` : ""}
                                </>
                              ) : null}
                            </>
                          )}
                        </div>
                      </td>
                      <td>
                        <span className="chip" data-tone={STATE_TONE[task.state]}>
                          {stateLabel(task.state)}
                        </span>
                      </td>
                      <td className="align-right muted tabular">{formatBytes(task.total_size)}</td>
                      <td>
                        <div className="row-actions">
                          {task.state === "done" && task.kind === "download" ? (
                            <>
                              <button
                                type="button"
                                className="icon-btn sm"
                                title="打开文件"
                                onClick={() => void openTaskPath(task.local_path, false)}
                              >
                                <IconOpen size={14} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn sm"
                                title="在文件夹中显示"
                                onClick={() => void openTaskPath(task.local_path, true)}
                              >
                                <IconFolder size={14} />
                              </button>
                            </>
                          ) : null}
                          {isRunning || task.state === "queued" ? (
                            <button
                              type="button"
                              className="icon-btn sm"
                              title="暂停"
                              onClick={() => propsRef.current.onPause(task.id)}
                            >
                              <IconPause size={14} />
                            </button>
                          ) : null}
                          {task.state === "paused" || task.state === "failed" || task.state === "cancelled" ? (
                            <button
                              type="button"
                              className="icon-btn sm"
                              title={task.state === "failed" ? "重试" : "继续"}
                              onClick={() => propsRef.current.onResume(task.id)}
                            >
                              <IconPlay size={14} />
                            </button>
                          ) : null}
                          {isRunning || task.state === "queued" ? (
                            <button
                              type="button"
                              className="icon-btn sm"
                              title="取消"
                              onClick={() => propsRef.current.onCancel(task.id)}
                            >
                              <IconClose size={14} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="icon-btn sm"
                              title="删除记录"
                              onClick={() => propsRef.current.onDelete(task.id)}
                            >
                              <IconTrash size={14} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {visible.length === 0 ? (
              <EmptyState
                icon={<IconUpload size={24} />}
                title={
                  q
                    ? `没有与“${tab.search}”匹配的任务`
                    : filter === "all"
                      ? "还没有传输任务"
                      : "当前筛选下没有任务"
                }
                desc="在文件中下载，或点击“新建上传”添加文件，任务会出现在这里"
              >
                {filter === "all" && !q ? (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => propsRef.current.onNewUpload()}
                  >
                    <IconUpload size={14} />
                    新建上传
                  </button>
                ) : null}
              </EmptyState>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}

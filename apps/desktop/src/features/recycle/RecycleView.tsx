import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  deleteRecycle,
  emptyRecycle,
  kindOf,
  listRecycle,
  restoreRecycle,
} from "../../lib/backend";
import { formatBytes, formatDate } from "../../lib/format";
import type { TabState } from "../../lib/tabs";
import type { QuarkFileItem } from "../../lib/types";
import type { CommandSet, StatusPayload } from "../../shell/types";
import { ConfirmDialog } from "../../ui/Dialog";
import { IconRefresh, IconRestore, IconSearch, IconTrash } from "../../ui/Icons";
import { EmptyState, ErrorBanner, SkeletonRows } from "../../ui/misc";
import FileGlyph from "../files/FileIcon";

interface Props {
  tab: TabState;
  active: boolean;
  notify: (msg: string) => void;
  setCommands: (c: CommandSet | null) => void;
  setStatus: (s: StatusPayload | null) => void;
}

interface ConfirmState {
  kind: "delete" | "empty";
  recordIds: string[];
}

/** 回收站：列表 / 恢复 / 彻底删除 / 清空 */
export default function RecycleView({ tab, active, notify, setCommands, setStatus }: Props) {
  const [items, setItems] = useState<QuarkFileItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await listRecycle(1, 200);
      setItems(page.items);
      setTotal(page.total);
      setSelected((prev) => {
        const next = new Set<string>();
        for (const it of page.items) {
          if (it.record_id && prev.has(it.record_id)) next.add(it.record_id);
        }
        return next;
      });
    } catch (e) {
      setItems([]);
      setTotal(0);
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const q = (tab.search ?? "").trim().toLowerCase();
  const visible = useMemo(
    () => (q ? items.filter((it) => it.file_name.toLowerCase().includes(q)) : items),
    [items, q],
  );

  const recordIdOf = (it: QuarkFileItem) => it.record_id ?? `fid:${it.fid}`;
  const allChecked = visible.length > 0 && visible.every((it) => selected.has(recordIdOf(it)));
  const someChecked = selected.size > 0 && !allChecked;

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (allChecked) setSelected(new Set());
    else setSelected(new Set(visible.map(recordIdOf)));
  };

  const doRestore = async (ids: string[]) => {
    if (ids.length === 0) return;
    setBusy(true);
    try {
      await restoreRecycle(ids);
      notify(`已恢复 ${ids.length} 项到原位置`);
      setSelected(new Set());
      await load();
    } catch (e) {
      notify(`恢复失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async (ids: string[]) => {
    if (ids.length === 0) return;
    setBusy(true);
    try {
      await deleteRecycle(ids);
      notify(`已彻底删除 ${ids.length} 项`);
      setSelected(new Set());
      setConfirm(null);
      await load();
    } catch (e) {
      notify(`删除失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const doEmpty = async () => {
    setBusy(true);
    try {
      const n = await emptyRecycle();
      notify(n > 0 ? `已清空回收站：${n} 项` : "回收站已经是空的");
      setSelected(new Set());
      setConfirm(null);
      await load();
    } catch (e) {
      notify(`清空失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const actionsRef = useRef({ load, doRestore, doDelete, doEmpty });
  actionsRef.current = { load, doRestore, doDelete, doEmpty };

  const selectedIds = useMemo(() => {
    const ids: string[] = [];
    for (const it of items) {
      const id = recordIdOf(it);
      if (selected.has(id)) ids.push(id);
    }
    return ids;
  }, [items, selected]);

  const cmdSet = useMemo<CommandSet>(
    () => ({
      main: [
        {
          id: "restore",
          label: "恢复",
          icon: <IconRestore size={15} />,
          disabled: selectedIds.length === 0 || busy,
          onClick: () => void actionsRef.current.doRestore(selectedIds),
        },
        {
          id: "purge",
          label: "彻底删除",
          icon: <IconTrash size={15} />,
          danger: true,
          disabled: selectedIds.length === 0 || busy,
          onClick: () => setConfirm({ kind: "delete", recordIds: selectedIds }),
        },
        {
          id: "empty",
          label: "清空回收站",
          icon: <IconTrash size={15} />,
          danger: true,
          dividerBefore: true,
          disabled: items.length === 0 || busy,
          onClick: () => setConfirm({ kind: "empty", recordIds: [] }),
        },
        {
          id: "refresh",
          label: "刷新",
          icon: <IconRefresh size={15} />,
          dividerBefore: true,
          onClick: () => void actionsRef.current.load(),
        },
      ],
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedIds, busy, items.length],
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
      text: `回收站 · 共 ${total} 项${selected.size > 0 ? ` · 已选 ${selected.size} 项` : ""}`,
    });
    return () => setStatus(null);
  }, [active, total, selected.size, setStatus]);

  const confirmTitle =
    confirm?.kind === "empty" ? "清空回收站" : `彻底删除 ${confirm?.recordIds.length ?? 0} 项`;
  const confirmMessage =
    confirm?.kind === "empty"
      ? "回收站内所有条目将被永久删除，无法恢复。确定继续吗？"
      : "彻底删除后文件无法恢复，也不会占用回收站空间。确定继续吗？";

  return (
    <div className="page-view">
      <div className="page-inner">
        <section className="panel recycle-panel">
          <div className="panel-head">
            <div>
              <div className="panel-title">回收站</div>
              <div className="panel-sub">
                共 {total} 项{loading ? " · 正在加载…" : ""}；删除的文件会先进入这里，可随时恢复到原位置
              </div>
            </div>
          </div>

          {error ? <ErrorBanner message={`读取回收站失败：${error}`} onRetry={() => void load()} /> : null}

          {loading && items.length === 0 ? (
            <SkeletonRows count={5} />
          ) : visible.length > 0 ? (
            <div className="table-wrap">
              <table className="data-table recycle-table" style={{ minWidth: 620 }}>
                <colgroup>
                  <col style={{ width: 36 }} />
                  <col />
                  <col style={{ width: 96 }} />
                  <col style={{ width: 156 }} />
                  <col style={{ width: 104 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th style={{ paddingLeft: 12 }}>
                      <input
                        type="checkbox"
                        className="row-check"
                        aria-label="全选回收站条目"
                        checked={allChecked}
                        ref={(el) => {
                          if (el) el.indeterminate = someChecked;
                        }}
                        onChange={toggleAll}
                      />
                    </th>
                    <th>名称</th>
                    <th className="align-right">大小</th>
                    <th>删除时间</th>
                    <th className="align-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((it) => {
                    const id = recordIdOf(it);
                    const isSel = selected.has(id);
                    return (
                      <tr
                        key={id}
                        data-selected={isSel || undefined}
                        className={isSel ? "row-selected" : undefined}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest("button, input")) return;
                          toggle(id);
                        }}
                      >
                        <td style={{ paddingLeft: 12 }}>
                          <input
                            type="checkbox"
                            className="row-check"
                            aria-label={`选择 ${it.file_name}`}
                            checked={isSel}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => toggle(id)}
                          />
                        </td>
                        <td>
                          <div className="name-cell">
                            <FileGlyph kind={kindOf(it)} dir={it.dir} size={20} />
                            <div className="recycle-name">
                              <span className="name-text" title={it.file_name}>
                                {it.file_name}
                              </span>
                              {it.dir ? (
                                <span className="recycle-sub muted">
                                  文件夹{it.include_items ? ` · 含 ${it.include_items} 项` : ""}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </td>
                        <td className="align-right muted tabular">{it.dir ? "—" : formatBytes(it.size)}</td>
                        <td className="muted tabular">
                          {it.move_recycle_at ? formatDate(it.move_recycle_at) : "—"}
                        </td>
                        <td>
                          <div className="row-actions">
                            <button
                              type="button"
                              className="btn sm ghost"
                              disabled={busy}
                              title="恢复到原位置"
                              onClick={() => void doRestore([id])}
                            >
                              <IconRestore size={13} />
                              恢复
                            </button>
                            <button
                              type="button"
                              className="icon-btn sm"
                              disabled={busy}
                              title="彻底删除"
                              onClick={() => setConfirm({ kind: "delete", recordIds: [id] })}
                            >
                              <IconTrash size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : !loading && !error ? (
            <EmptyState
              icon={q ? <IconSearch size={22} /> : <IconTrash size={22} />}
              title={q ? `回收站里没有与“${tab.search}”匹配的条目` : "回收站是空的"}
              desc="在“全部文件”里删除的文件会先进入这里，可随时恢复"
            />
          ) : null}
        </section>
      </div>

      <ConfirmDialog
        open={confirm !== null}
        title={confirmTitle}
        message={confirmMessage}
        confirmLabel={confirm?.kind === "empty" ? "清空回收站" : "彻底删除"}
        danger
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (!confirm) return;
          if (confirm.kind === "empty") void doEmpty();
          else void doDelete(confirm.recordIds);
        }}
      />
    </div>
  );
}

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { listFiles } from "../lib/backend";
import { hasDragFids, readDragFids } from "../lib/dnd";
import { formatBytes } from "../lib/format";
import { loadPinned, togglePinned, type PinnedFolder } from "../lib/recents";
import { ROOT_CRUMB, type Crumb, type TabKind } from "../lib/tabs";
import type { AccountInfo, QuarkFileItem } from "../lib/types";
import {
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconFolder,
  IconHome,
  IconLock,
  IconOpen,
  IconPin,
  IconRefresh,
  IconSettings,
  IconShare,
  IconSync,
  IconTransfer,
  IconTrash,
} from "../ui/Icons";
import { Menu } from "../ui/Menu";
import { Spinner } from "../ui/misc";
import type { MenuEntry } from "./types";

/** 由目录列表生成树节点：过滤自身、根与重复项，防止异常数据造成递归环 */
function childFolders(parentFid: string, items: QuarkFileItem[]): Crumb[] {
  const seen = new Set<string>([parentFid, "0"]);
  const out: Crumb[] = [];
  for (const item of items) {
    if (!item.dir || seen.has(item.fid)) continue;
    seen.add(item.fid);
    out.push({ fid: item.fid, name: item.file_name });
  }
  return out;
}

interface TreeCtx {
  childrenMap: Record<string, Crumb[]>;
  expanded: Set<string>;
  loading: Set<string>;
  activeFid: string | null;
  dropFid: string | null;
  onToggle: (fid: string) => void;
  onSelect: (path: Crumb[]) => void;
  onContext: (e: MouseEvent, path: Crumb[]) => void;
  onDropFiles: (e: DragEvent, fid: string) => void;
  onDragOverFid: (fid: string | null) => void;
}

function TreeNodes({ fid, depth, path, ctx }: { fid: string; depth: number; path: Crumb[]; ctx: TreeCtx }) {
  if (!ctx.expanded.has(fid)) return null;
  const kids = ctx.childrenMap[fid] ?? [];
  if (kids.length === 0) return null;
  const lineage = new Set(path.map((p) => p.fid));
  const visibleKids = kids.filter(
    (k) => !lineage.has(k.fid) && k.fid !== fid && k.fid !== "0",
  );

  return (
    <>
      {visibleKids.map((node) => {
        const nodePath = [...path, node];
        const open = ctx.expanded.has(node.fid);
        const loaded = Object.prototype.hasOwnProperty.call(ctx.childrenMap, node.fid);
        const hasKids = !loaded || (ctx.childrenMap[node.fid]?.length ?? 0) > 0;
        return (
          <div key={node.fid}>
            <div
              className="nav-row"
              data-active={ctx.activeFid === node.fid || undefined}
              data-drop={ctx.dropFid === node.fid || undefined}
              style={{ paddingLeft: 2 + depth * 12 }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                ctx.onContext(e, nodePath);
              }}
              onDragOver={(e) => {
                if (!hasDragFids(e)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (ctx.dropFid !== node.fid) ctx.onDragOverFid(node.fid);
              }}
              onDragLeave={() => {
                if (ctx.dropFid === node.fid) ctx.onDragOverFid(null);
              }}
              onDrop={(e) => {
                const fids = readDragFids(e);
                if (!fids) return;
                e.preventDefault();
                e.stopPropagation();
                ctx.onDragOverFid(null);
                if (fids.includes(node.fid)) return;
                ctx.onDropFiles(e, node.fid);
              }}
            >
              {hasKids ? (
                <button
                  type="button"
                  className="nav-arrow"
                  title={open ? "收起" : "展开"}
                  aria-label={open ? "收起子目录" : "展开子目录"}
                  onClick={(e) => {
                    e.stopPropagation();
                    ctx.onToggle(node.fid);
                  }}
                >
                  {ctx.loading.has(node.fid) ? (
                    <Spinner size={11} />
                  ) : open ? (
                    <IconChevronDown size={11} />
                  ) : (
                    <IconChevronRight size={11} />
                  )}
                </button>
              ) : (
                <span className="nav-arrow-spacer" aria-hidden="true" />
              )}
              <button
                type="button"
                className="nav-row-btn"
                title={node.name}
                onClick={() => ctx.onSelect(nodePath)}
              >
                <IconFolder size={15} className="nav-folder" />
                <span className="nav-label truncate">{node.name}</span>
              </button>
            </div>
            <TreeNodes fid={node.fid} depth={depth + 1} path={nodePath} ctx={ctx} />
          </div>
        );
      })}
    </>
  );
}

const TOOL_ENTRIES: { kind: TabKind; label: string; icon: ReactNode }[] = [
  { kind: "transfer", label: "传输", icon: <IconTransfer size={15} /> },
  { kind: "share", label: "分享", icon: <IconShare size={15} /> },
  { kind: "sync", label: "同步空间", icon: <IconSync size={15} /> },
  { kind: "privacy", label: "隐私空间", icon: <IconLock size={15} /> },
  { kind: "recycle", label: "回收站", icon: <IconTrash size={15} /> },
];

interface Props {
  activeKind: TabKind;
  filesPath: Crumb[] | null;
  account: AccountInfo;
  activeTransfers: number;
  notify: (msg: string) => void;
  onHome: () => void;
  onOpenKind: (kind: TabKind) => void;
  onNavigate: (path: Crumb[]) => void;
  onDropToFolder: (fids: string[], targetFid: string, copy: boolean) => void;
  onOpenSettings: () => void;
}

/** 左侧导航窗格：主页、快速访问（固定目录）、我的网盘目录树、云盘工具、容量与账号 */
export default function NavigationPane({
  activeKind,
  filesPath,
  account,
  activeTransfers,
  notify,
  onHome,
  onOpenKind,
  onNavigate,
  onDropToFolder,
  onOpenSettings,
}: Props) {
  const treeRef = useRef<HTMLDivElement>(null);
  const [children, setChildren] = useState<Record<string, Crumb[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set(["0"]));
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [dropFid, setDropFid] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; path: Crumb[] } | null>(null);
  const [pinned, setPinned] = useState<PinnedFolder[]>(() => loadPinned());

  const inflight = useRef<Set<string>>(new Set());
  const aliveRef = useRef(true);
  const childrenRef = useRef(children);
  childrenRef.current = children;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const loadChildren = useCallback(async (fid: string) => {
    if (inflight.current.has(fid)) return;
    inflight.current.add(fid);
    setLoading((prev) => new Set(prev).add(fid));
    try {
      const page = await listFiles(fid, 1, 200);
      if (!aliveRef.current) return;
      setChildren((prev) => ({ ...prev, [fid]: childFolders(fid, page.items) }));
    } catch {
      // 失败也写入空结果，避免节点停在“展开但空”的死状态或反复重试
      if (aliveRef.current) {
        setChildren((prev) => ({ ...prev, [fid]: [] }));
      }
    } finally {
      inflight.current.delete(fid);
      if (aliveRef.current) {
        setLoading((prev) => {
          const next = new Set(prev);
          next.delete(fid);
          return next;
        });
      }
    }
  }, []);

  // 根目录首屏加载
  useEffect(() => {
    void loadChildren("0");
  }, [loadChildren]);

  // 导航到任意目录时：自动展开并加载祖先链（资源管理器逻辑）
  useEffect(() => {
    if (!filesPath || filesPath.length <= 1) return;
    const ancestors = filesPath.slice(0, -1);
    setExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const a of ancestors) {
        if (!next.has(a.fid)) {
          next.add(a.fid);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    for (const a of ancestors) {
      if (childrenRef.current[a.fid] === undefined) void loadChildren(a.fid);
    }
  }, [filesPath, loadChildren]);

  // 当前目录变化或树展开后，把选中行滚入可视区
  const currentFid = activeKind === "files" && filesPath ? filesPath[filesPath.length - 1]?.fid : null;
  useEffect(() => {
    if (!currentFid) return;
    const el = treeRef.current?.querySelector('.nav-row[data-active="true"]');
    el?.scrollIntoView({ block: "nearest" });
  }, [currentFid, expanded, children]);

  const toggleExpand = (fid: string) => {
    const wasOpen = expandedRef.current.has(fid);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(fid)) next.delete(fid);
      else next.add(fid);
      return next;
    });
    if (!wasOpen && childrenRef.current[fid] === undefined) {
      void loadChildren(fid);
    }
  };

  const refreshTree = () => {
    inflight.current.clear();
    setChildren({});
    setExpanded(new Set(["0"]));
    void loadChildren("0");
  };

  const refreshFolder = (fid: string) => {
    setChildren((prev) => {
      const next = { ...prev };
      delete next[fid];
      return next;
    });
    inflight.current.delete(fid);
    void loadChildren(fid);
  };

  const pinFolder = (folder: Crumb) => {
    const exists = pinned.some((p) => p.fid === folder.fid);
    const next = togglePinned({ fid: folder.fid, name: folder.name }, pinned);
    setPinned(next);
    notify(exists ? `已取消固定“${folder.name}”` : `已固定“${folder.name}”到快速访问`);
  };

  const treeCtx = useMemo<TreeCtx>(
    () => ({
      childrenMap: children,
      expanded,
      loading,
      activeFid: currentFid,
      dropFid,
      onToggle: toggleExpand,
      onSelect: (path) => onNavigate([ROOT_CRUMB, ...path.slice(1)]),
      onContext: (e, path) => setCtxMenu({ x: e.clientX, y: e.clientY, path }),
      onDropFiles: (e, fid) => {
        const fids = readDragFids(e);
        if (fids && fids.length > 0) onDropToFolder(fids, fid, e.ctrlKey);
      },
      onDragOverFid: setDropFid,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [children, expanded, loading, currentFid, dropFid, pinned, onNavigate, onDropToFolder],
  );

  const usedPct =
    account.capacity > 0 ? Math.min(100, (account.used_capacity / account.capacity) * 100) : 0;
  const memberLabel = account.member_type === "NORMAL" ? "普通用户" : account.member_type;

  const buildCtxItems = (path: Crumb[]): MenuEntry[] => {
    const folder = path[path.length - 1];
    if (!folder || path.length <= 1) {
      return [
        {
          id: "refresh",
          label: "刷新",
          icon: <IconRefresh size={15} />,
          onClick: refreshTree,
        },
      ];
    }
    const isPinned = pinned.some((p) => p.fid === folder.fid);
    return [
      {
        id: "open",
        label: "打开",
        icon: <IconOpen size={15} />,
        onClick: () => onNavigate([ROOT_CRUMB, ...path.slice(1)]),
      },
      {
        id: "pin",
        label: isPinned ? "从快速访问取消固定" : "固定到快速访问",
        icon: <IconPin size={15} />,
        onClick: () => pinFolder(folder),
      },
      { separator: true },
      {
        id: "refresh",
        label: "刷新此文件夹",
        icon: <IconRefresh size={15} />,
        onClick: () => refreshFolder(folder.fid),
      },
    ];
  };

  const rootOpen = expanded.has("0");
  const rootHasKids = !children["0"] || children["0"].length > 0;

  return (
    <nav className="navpane" aria-label="导航窗格">
      <div className="nav-scroll" ref={treeRef}>
        <div className="nav-row" data-active={activeKind === "home" || undefined}>
          <span className="nav-arrow-spacer" />
          <button type="button" className="nav-row-btn" title="主页" onClick={onHome}>
            <IconHome size={15} className="nav-icon" />
            <span className="nav-label">主页</span>
          </button>
        </div>

        <div className="nav-group-title">快速访问</div>
        {pinned.length === 0 ? (
          <div className="nav-hint">右键目录树中的文件夹可固定到此</div>
        ) : (
          pinned.map((p) => (
            <div
              key={p.fid}
              className="nav-row"
              data-active={
                (activeKind === "files" && currentFid === p.fid) || undefined
              }
            >
              <span className="nav-arrow-spacer" />
              <button
                type="button"
                className="nav-row-btn"
                title={p.name}
                onClick={() =>
                  onNavigate(p.fid === "0" ? [ROOT_CRUMB] : [ROOT_CRUMB, { fid: p.fid, name: p.name }])
                }
              >
                <IconFolder size={15} className="nav-folder" />
                <span className="nav-label truncate">{p.name}</span>
              </button>
              <button
                type="button"
                className="nav-row-action"
                title="取消固定"
                aria-label={`取消固定 ${p.name}`}
                onClick={() => pinFolder({ fid: p.fid, name: p.name })}
              >
                <IconClose size={11} />
              </button>
            </div>
          ))
        )}

        <div className="nav-group-title">我的网盘</div>
        <div
          className="nav-row"
          data-active={activeKind === "files" && currentFid === "0" ? true : undefined}
          data-drop={dropFid === "0" || undefined}
          onContextMenu={(e) => {
            e.preventDefault();
            setCtxMenu({ x: e.clientX, y: e.clientY, path: [ROOT_CRUMB] });
          }}
          onDragOver={(e) => {
            if (!hasDragFids(e)) return;
            e.preventDefault();
            if (dropFid !== "0") setDropFid("0");
          }}
          onDragLeave={() => {
            if (dropFid === "0") setDropFid(null);
          }}
          onDrop={(e) => {
            const fids = readDragFids(e);
            if (!fids) return;
            e.preventDefault();
            setDropFid(null);
            onDropToFolder(fids, "0", e.ctrlKey);
          }}
        >
          {rootHasKids ? (
            <button
              type="button"
              className="nav-arrow"
              title={rootOpen ? "收起" : "展开"}
              aria-label={rootOpen ? "收起目录树" : "展开目录树"}
              onClick={(e) => {
                e.stopPropagation();
                toggleExpand("0");
              }}
            >
              {loading.has("0") ? (
                <Spinner size={11} />
              ) : rootOpen ? (
                <IconChevronDown size={11} />
              ) : (
                <IconChevronRight size={11} />
              )}
            </button>
          ) : (
            <span className="nav-arrow-spacer" aria-hidden="true" />
          )}
          <button
            type="button"
            className="nav-row-btn"
            title="全部文件"
            onClick={() => onNavigate([ROOT_CRUMB])}
          >
            <IconFolder size={15} className="nav-folder" />
            <span className="nav-label">全部文件</span>
          </button>
        </div>
        <TreeNodes fid="0" depth={0} path={[ROOT_CRUMB]} ctx={treeCtx} />
      </div>

      <div className="nav-bottom">
        <div className="nav-tools">
          <div className="nav-group-title">云盘工具</div>
          {TOOL_ENTRIES.map((entry) => (
            <div
              key={entry.kind}
              className="nav-row"
              data-active={activeKind === entry.kind || undefined}
            >
              <span className="nav-arrow-spacer" />
              <button
                type="button"
                className="nav-row-btn"
                title={entry.label}
                onClick={() => onOpenKind(entry.kind)}
              >
                <span className="nav-icon">{entry.icon}</span>
                <span className="nav-label">{entry.label}</span>
                {entry.kind === "transfer" && activeTransfers > 0 ? (
                  <span className="nav-badge tabular">{activeTransfers}</span>
                ) : null}
              </button>
            </div>
          ))}
        </div>

        <div className="nav-cap" title={`已用 ${formatBytes(account.used_capacity)} / 共 ${formatBytes(account.capacity)}`}>
          <div className="nav-cap-top">
            <span>存储空间</span>
            <span className="tabular">{usedPct.toFixed(1)}%</span>
          </div>
          <div className="progress-track">
            <div
              className="progress-fill"
              data-tone={usedPct >= 90 ? "danger" : undefined}
              style={{ width: `${usedPct}%` }}
            />
          </div>
          <div className="nav-cap-text tabular">
            {formatBytes(account.used_capacity)} / {formatBytes(account.capacity)}
          </div>
        </div>
        <div className="nav-account">
          <div className="nav-avatar">{account.nickname.slice(0, 1) || "Q"}</div>
          <div className="nav-account-info">
            <div className="nav-account-name truncate" title={account.nickname}>
              {account.nickname}
            </div>
            <div className="nav-account-tag">{memberLabel}</div>
          </div>
          <button
            type="button"
            className="icon-btn sm"
            title="设置"
            aria-label="打开设置"
            onClick={onOpenSettings}
          >
            <IconSettings size={15} />
          </button>
        </div>
      </div>

      {ctxMenu ? (
        <Menu
          open
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildCtxItems(ctxMenu.path)}
          minWidth={196}
          onClose={() => setCtxMenu(null)}
        />
      ) : null}
    </nav>
  );
}

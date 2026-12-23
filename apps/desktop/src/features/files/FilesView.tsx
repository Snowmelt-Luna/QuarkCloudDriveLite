import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  copyFiles,
  createFolder,
  deleteFiles,
  enqueueDownload,
  enqueueDownloadFolder,
  kindOf,
  listFiles,
  moveFiles,
  renameFile,
  searchFiles,
} from "../../lib/backend";
import { hasDragFids, readDragFids, setDragFids } from "../../lib/dnd";
import { PREVIEWABLE_KINDS, fileTypeLabel } from "../../lib/fileType";
import { formatBytes, formatDate } from "../../lib/format";
import { addRecent } from "../../lib/recents";
import { ROOT_CRUMB, type Crumb, type SearchScope, type SortDir, type SortKey, type TabState } from "../../lib/tabs";
import type { FileClipboard, QuarkFileItem } from "../../lib/types";
import type { CmdItem, CommandSet, MenuEntry, StatusPayload } from "../../shell/types";
import { ConfirmDialog, PromptDialog } from "../../ui/Dialog";
import {
  IconChevronDown,
  IconChevronUp,
  IconCopy,
  IconCut,
  IconDetails,
  IconDownload,
  IconFolder,
  IconFolderUp,
  IconGrid,
  IconInfo,
  IconList,
  IconMove,
  IconOpen,
  IconPanels,
  IconPaste,
  IconPencil,
  IconPlus,
  IconPreview,
  IconRefresh,
  IconSearch,
  IconSort,
  IconTrash,
  IconUpload,
  IconView,
} from "../../ui/Icons";
import { Menu } from "../../ui/Menu";
import { EmptyState, ErrorBanner, SkeletonRows } from "../../ui/misc";
import DetailsPane from "./DetailsPane";
import FileGlyph from "./FileIcon";
import FolderPicker from "./FolderPicker";
import PreviewPane from "./PreviewPane";

interface GlobalState {
  query: string;
  items: QuarkFileItem[];
  total: number;
  page: number;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
}

interface Props {
  tab: TabState;
  active: boolean;
  notify: (msg: string) => void;
  onPatch: (patch: Partial<TabState>) => void;
  setCommands: (c: CommandSet | null) => void;
  setStatus: (s: StatusPayload | null) => void;
  clipboard: FileClipboard | null;
  setClipboard: (c: FileClipboard | null) => void;
  refreshKey: number;
  navigate: (path: Crumb[]) => void;
  dropToFolder: (fids: string[], targetFid: string, copy: boolean) => Promise<void>;
  uploadFiles: (parentFid: string) => void;
  uploadFolder: (parentFid: string) => void;
  focusSearch: (scope?: SearchScope) => void;
  density: "compact" | "standard";
  onToggleDensity: () => void;
  /** 文件发生增删/复制后回调（用于刷新容量等账号信息） */
  onMutated: () => void;
}

const SELECTABLE_KINDS = PREVIEWABLE_KINDS;

/** Windows 11 资源管理器式文件视图：详情/列表/平铺 + 详情/预览侧栏 + 完整选中与快捷键 */
export default function FilesView({
  tab,
  active,
  notify,
  onPatch,
  setCommands,
  setStatus,
  clipboard,
  setClipboard,
  refreshKey,
  navigate,
  dropToFolder,
  uploadFiles,
  uploadFolder,
  focusSearch,
  density,
  onToggleDensity,
  onMutated,
}: Props) {
  const path: Crumb[] = tab.path && tab.path.length > 0 ? tab.path : [ROOT_CRUMB];
  const fid = path[path.length - 1]?.fid ?? "0";
  const view = tab.view ?? "details";
  const sortKey: SortKey = tab.sortKey ?? "name";
  const sortDir: SortDir = tab.sortDir ?? "asc";
  const search = tab.search ?? "";
  const q = search.trim();
  const scope = tab.scope ?? "local";
  const isGlobalScope = scope === "global";
  const pane = tab.pane;

  // ---------- 基础状态 ----------
  const [items, setItems] = useState<QuarkFileItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<{ fid: string; value: string } | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; target: QuarkFileItem | null } | null>(null);
  const [dragOverFid, setDragOverFid] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirBusy, setMkdirBusy] = useState(false);
  const [mkdirError, setMkdirError] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ mode: "move" | "copy"; fids: string[] } | null>(null);
  const [global, setGlobal] = useState<GlobalState | null>(null);
  const [searchRetry, setSearchRetry] = useState(0);

  const renamingRef = useRef<{ fid: string; value: string } | null>(null);
  const anchorRef = useRef<number | null>(null);
  const reqRef = useRef(0);
  const globalSeqRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const lastRefreshRef = useRef(refreshKey);
  const visibleIndexRef = useRef<(fid: string) => number>(() => -1);
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});

  // ---------- 目录加载 ----------
  const reload = useCallback(
    async (quiet = false) => {
      const seq = ++reqRef.current;
      if (!quiet) setLoading(true);
      setError(null);
      try {
        const page = await listFiles(fid, 1, 500);
        if (seq !== reqRef.current) return;
        setItems(page.items);
        setTotal(page.total);
      } catch (e) {
        if (seq === reqRef.current) {
          setItems([]);
          setTotal(0);
          setError(String(e));
        }
      } finally {
        if (seq === reqRef.current) setLoading(false);
      }
    },
    [fid],
  );

  // 切换目录：清空选择/右键/重命名，重置锚点后加载
  useEffect(() => {
    renamingRef.current = null;
    setRenaming(null);
    setSelected(new Set());
    anchorRef.current = null;
    setCtx(null);
    setDragOverFid(null);
    setError(null);
    void reload();
  }, [fid, reload]);

  // 外部刷新（拖拽上传完成 / 移动复制完成 / 传输完成）
  useEffect(() => {
    if (lastRefreshRef.current !== refreshKey) {
      lastRefreshRef.current = refreshKey;
      void reload(true);
    }
  }, [refreshKey, reload]);

  // 无刷新恢复时首屏读取（确保 refreshKey 初始值与 lastRefreshRef 同步）
  useEffect(() => {
    lastRefreshRef.current = refreshKey;
  }, [refreshKey]);

  // 切换视图时取消重命名与右键菜单
  useEffect(() => {
    renamingRef.current = null;
    setRenaming(null);
    setCtx(null);
  }, [view]);

  // ---------- 全盘搜索 ----------
  useEffect(() => {
    if (!isGlobalScope || !q) {
      globalSeqRef.current += 1;
      setGlobal(null);
      return;
    }
    const seq = ++globalSeqRef.current;
    setGlobal({ query: q, items: [], total: 0, page: 1, loading: true, loadingMore: false, error: null });
    const timer = window.setTimeout(async () => {
      try {
        const page = await searchFiles(q, 1, 50);
        if (seq !== globalSeqRef.current) return;
        setGlobal({
          query: q,
          items: page.items,
          total: page.total,
          page: page.page || 1,
          loading: false,
          loadingMore: false,
          error: null,
        });
      } catch (e) {
        if (seq === globalSeqRef.current) {
          setGlobal({
            query: q,
            items: [],
            total: 0,
            page: 1,
            loading: false,
            loadingMore: false,
            error: String(e),
          });
        }
      }
    }, 320);
    return () => window.clearTimeout(timer);
  }, [isGlobalScope, q, searchRetry]);

  // 搜索条件变化时清空选择
  useEffect(() => {
    setSelected(new Set());
    anchorRef.current = null;
  }, [isGlobalScope, q]);

  const loadMoreGlobal = async () => {
    const g = global;
    if (!g || g.loading || g.loadingMore || g.items.length >= g.total) return;
    const seq = globalSeqRef.current;
    setGlobal({ ...g, loadingMore: true });
    try {
      const page = await searchFiles(g.query, g.page + 1, 50);
      if (seq !== globalSeqRef.current) return;
      setGlobal((prev) =>
        prev
          ? {
              ...prev,
              items: [...prev.items, ...page.items],
              page: page.page || prev.page + 1,
              total: page.total,
              loadingMore: false,
            }
          : prev,
      );
    } catch (e) {
      if (seq === globalSeqRef.current) {
        setGlobal((prev) => (prev ? { ...prev, loadingMore: false } : prev));
        notify(`加载更多失败：${String(e)}`);
      }
    }
  };

  // 从主页最近文件跳转时，自动选中目标文件
  useEffect(() => {
    if (!tab.selectFid || loading || items.length === 0) return;
    const target = items.find((i) => i.fid === tab.selectFid);
    if (target) {
      setSelected(new Set([target.fid]));
      anchorRef.current = visibleIndexRef.current(target.fid);
    }
    onPatch({ selectFid: undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.selectFid, loading, items]);

  // ---------- 列表派生 ----------
  const collator = useMemo(
    () => new Intl.Collator("zh-Hans-CN", { numeric: true, sensitivity: "base" }),
    [],
  );

  const visible = useMemo(() => {
    const base = isGlobalScope && q
      ? (global?.items ?? [])
      : items.filter((i) => !q || i.file_name.toLowerCase().includes(q.toLowerCase()));
    const dir = sortDir === "asc" ? 1 : -1;
    const compare = (a: QuarkFileItem, b: QuarkFileItem): number => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      let r = 0;
      switch (sortKey) {
        case "size":
          r = (a.size || 0) - (b.size || 0);
          break;
        case "updated_at":
          r = (a.updated_at || 0) - (b.updated_at || 0);
          break;
        case "kind":
          r = collator.compare(fileTypeLabel(a), fileTypeLabel(b)) || collator.compare(a.file_name, b.file_name);
          break;
        default:
          r = collator.compare(a.file_name, b.file_name);
      }
      return r * dir;
    };
    return [...base].sort(compare);
  }, [isGlobalScope, q, global?.items, items, sortKey, sortDir, collator]);

  visibleIndexRef.current = (targetFid: string) => visible.findIndex((i) => i.fid === targetFid);

  const selectedItems = useMemo(
    () => visible.filter((i) => selected.has(i.fid)),
    [visible, selected],
  );
  const hasSel = selectedItems.length > 0;
  const single = selectedItems.length === 1 ? selectedItems[0] : null;
  const allChecked = visible.length > 0 && selectedItems.length === visible.length;
  const someChecked = selectedItems.length > 0 && !allChecked;
  const inGlobal = isGlobalScope && !!q;

  // ---------- 选择 ----------
  const clearSelection = () => {
    setSelected(new Set());
    anchorRef.current = null;
  };

  const selectRange = (from: number, to: number) => {
    const [a, b] = from < to ? [from, to] : [to, from];
    setSelected(new Set(visible.slice(a, b + 1).map((i) => i.fid)));
  };

  const onCheck = (item: QuarkFileItem, index: number, shift: boolean) => {
    if (shift && anchorRef.current !== null) {
      selectRange(anchorRef.current, index);
      return;
    }
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(item.fid)) next.delete(item.fid);
      else next.add(item.fid);
      return next;
    });
    anchorRef.current = index;
  };

  const onRowClick = (e: ReactMouseEvent, item: QuarkFileItem, index: number) => {
    if (e.shiftKey && anchorRef.current !== null) {
      selectRange(anchorRef.current, index);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      onCheck(item, index, false);
      return;
    }
    setSelected(new Set([item.fid]));
    anchorRef.current = index;
  };

  const toggleAll = () => {
    if (allChecked) {
      clearSelection();
      return;
    }
    setSelected(new Set(visible.map((i) => i.fid)));
    anchorRef.current = 0;
  };

  const moveSelection = (dir: number, shift: boolean) => {
    if (visible.length === 0) return;
    let cur = -1;
    if (anchorRef.current !== null) {
      const at = visible[anchorRef.current];
      if (at && selected.has(at.fid)) cur = anchorRef.current;
    }
    if (cur < 0) cur = visible.findIndex((i) => selected.has(i.fid));
    const next =
      cur < 0
        ? dir > 0
          ? 0
          : visible.length - 1
        : Math.min(visible.length - 1, Math.max(0, cur + dir));
    const target = visible[next];
    if (shift && anchorRef.current !== null) {
      selectRange(anchorRef.current, next);
    } else {
      setSelected(new Set([target.fid]));
      anchorRef.current = next;
    }
    const el = listRef.current?.querySelector(`[data-fid="${target.fid}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: "nearest" });
  };

  // ---------- 最近文件 ----------
  const recordRecent = (item: QuarkFileItem) => {
    try {
      addRecent({
        fid: item.fid,
        file_name: item.file_name,
        dir: item.dir,
        size: item.size,
        updated_at: item.updated_at ?? 0,
        kind: kindOf(item),
        at: Date.now(),
        parentFid: fid,
        parentName: path[path.length - 1]?.name ?? ROOT_CRUMB.name,
      });
    } catch {
      /* 忽略存储不可用 */
    }
  };

  // ---------- 打开 / 下载 / 粘贴 / 删除 / 重命名 ----------
  const downloadItems = async (list: QuarkFileItem[]) => {
    if (list.length === 0) return;
    try {
      let ok = 0;
      for (const item of list) {
        if (item.dir) {
          await enqueueDownloadFolder(item.fid, item.file_name, fid);
        } else {
          await enqueueDownload({ fid: item.fid, fileName: item.file_name, size: item.size, parentFid: fid, md5: item.md5, sha1: item.sha1 });
        }
        ok += 1;
      }
      notify(`已加入下载队列：${ok} 项`);
    } catch (e) {
      notify(`下载失败：${String(e)}`);
    }
  };

  const openItem = (item: QuarkFileItem) => {
    if (item.dir) {
      if (inGlobal) navigate([ROOT_CRUMB, { fid: item.fid, name: item.file_name }]);
      else navigate([...path, { fid: item.fid, name: item.file_name }]);
      return;
    }
    recordRecent(item);
    if (SELECTABLE_KINDS.has(kindOf(item))) {
      if (pane !== "preview") onPatch({ pane: "preview" });
      setSelected(new Set([item.fid]));
      anchorRef.current = visible.findIndex((i) => i.fid === item.fid);
    } else {
      void downloadItems([item]);
    }
  };

  const pasteClipboard = async () => {
    if (!clipboard || clipboard.fids.length === 0) return;
    const clip = clipboard;
    setBusy(true);
    try {
      if (clip.mode === "cut") await moveFiles(clip.fids, fid);
      else await copyFiles(clip.fids, fid);
      if (clip.mode === "cut") setClipboard(null);
      onMutated();
      notify(
        clip.mode === "cut"
          ? `已移动 ${clip.fids.length} 项到此文件夹`
          : `已复制 ${clip.fids.length} 项到此文件夹`,
      );
      await reload(true);
    } catch (e) {
      notify(`${clip.mode === "cut" ? "移动" : "复制"}失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async (fids: string[]) => {
    setBusy(true);
    try {
      await deleteFiles(fids);
      notify(`已移入回收站：${fids.length} 项`);
      onMutated();
      setConfirmDelete(null);
      clearSelection();
      await reload(true);
    } catch (e) {
      notify(`删除失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const beginRename = (item: QuarkFileItem) => {
    const value = { fid: item.fid, value: item.file_name };
    renamingRef.current = value;
    setRenaming(value);
  };

  const cancelRename = () => {
    renamingRef.current = null;
    setRenaming(null);
  };

  const updateRename = (value: string) => {
    if (!renamingRef.current) return;
    const next = { ...renamingRef.current, value };
    renamingRef.current = next;
    setRenaming(next);
  };

  const commitRename = async (item: QuarkFileItem) => {
    const cur = renamingRef.current;
    if (!cur || cur.fid !== item.fid) return;
    renamingRef.current = null;
    setRenaming(null);
    const name = cur.value.trim();
    if (!name || name === item.file_name) return;
    try {
      await renameFile(item.fid, name);
      notify(`已重命名为“${name}”`);
      setItems((prev) => prev.map((i) => (i.fid === item.fid ? { ...i, file_name: name } : i)));
      setGlobal((g) =>
        g ? { ...g, items: g.items.map((i) => (i.fid === item.fid ? { ...i, file_name: name } : i)) } : g,
      );
    } catch (e) {
      notify(`重命名失败：${String(e)}`);
    }
  };

  const submitMkdir = async (name: string) => {
    setMkdirBusy(true);
    setMkdirError(null);
    try {
      await createFolder(fid, name);
      setMkdirOpen(false);
      notify(`已新建文件夹“${name}”`);
      onMutated();
      await reload(true);
    } catch (e) {
      setMkdirError(String(e));
    } finally {
      setMkdirBusy(false);
    }
  };

  const doPick = async (toFid: string) => {
    if (!picker) return;
    setBusy(true);
    try {
      const { mode, fids } = picker;
      if (mode === "move") await moveFiles(fids, toFid);
      else await copyFiles(fids, toFid);
      notify(mode === "move" ? `已移动 ${fids.length} 项` : `已复制 ${fids.length} 项`);
      if (mode === "copy") onMutated();
      setPicker(null);
      await reload(true);
    } catch (e) {
      notify(`${picker.mode === "move" ? "移动" : "复制"}失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const clipboardWrite = (mode: "cut" | "copy", targets: QuarkFileItem[]) => {
    if (targets.length === 0) return;
    setClipboard({ mode, fids: targets.map((i) => i.fid), names: targets.map((i) => i.file_name) });
    notify(`已${mode === "cut" ? "剪切" : "复制"} ${targets.length} 项`);
  };

  // ---------- 拖拽 ----------
  const onRowDragStart = (e: ReactDragEvent, item: QuarkFileItem) => {
    const fids = selected.has(item.fid) && selectedItems.length > 0 ? selectedItems.map((i) => i.fid) : [item.fid];
    setDragFids(e, fids);
    if (!selected.has(item.fid)) {
      setSelected(new Set([item.fid]));
    }
  };

  const onFolderDragOver = (e: ReactDragEvent, item: QuarkFileItem) => {
    if (!item.dir || !hasDragFids(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverFid !== item.fid) setDragOverFid(item.fid);
  };

  const onFolderDrop = (e: ReactDragEvent, item: QuarkFileItem) => {
    if (!item.dir) return;
    const fids = readDragFids(e);
    if (!fids) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverFid(null);
    if (fids.includes(item.fid)) return;
    void dropToFolder(fids, item.fid, e.ctrlKey);
  };

  // ---------- 右键菜单 ----------
  const ctxTargets = (): QuarkFileItem[] => {
    const target = ctx?.target;
    if (!target) return [];
    return selected.has(target.fid) && selectedItems.length > 0 ? selectedItems : [target];
  };

  const ctxAction = (fn: () => void) => {
    setCtx(null);
    fn();
  };

  const openCtx = (e: ReactMouseEvent, item: QuarkFileItem, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selected.has(item.fid)) {
      setSelected(new Set([item.fid]));
      anchorRef.current = index;
    }
    setCtx({ x: e.clientX, y: e.clientY, target: item });
  };

  const buildFileCtxItems = (target: QuarkFileItem): MenuEntry[] => {
    const targets = ctxTargets();
    const previewable = SELECTABLE_KINDS.has(kindOf(target));
    // 不可预览的文件（压缩包等）主操作就是下载：只保留一个「下载」项，并与多选联动；
    // 可预览文件保留「预览」+「下载」两项，目录保留「打开」。
    const primaryAction: MenuEntry = target.dir
      ? {
          id: "open",
          label: "打开",
          shortcut: "Enter",
          icon: <IconOpen size={15} />,
          onClick: () => openItem(target),
        }
      : previewable
        ? {
            id: "open",
            label: "预览",
            shortcut: "Enter",
            icon: <IconPreview size={15} />,
            onClick: () => openItem(target),
          }
        : {
            id: "download",
            label: "下载",
            shortcut: "Enter",
            icon: <IconDownload size={15} />,
            onClick: () => void downloadItems(targets),
          };
    return [
      primaryAction,
      ...(!target.dir && previewable
        ? [
            {
              id: "download",
              label: "下载",
              icon: <IconDownload size={15} />,
              onClick: () => void downloadItems(targets),
            } as MenuEntry,
          ]
        : []),
      { separator: true },
      {
        id: "rename",
        label: "重命名",
        shortcut: "F2",
        icon: <IconPencil size={15} />,
        disabled: targets.length !== 1,
        onClick: () => {
          if (targets.length === 1) beginRename(targets[0]);
        },
      },
      {
        id: "cut",
        label: "剪切",
        icon: <IconCut size={15} />,
        onClick: () => clipboardWrite("cut", targets),
      },
      {
        id: "copy",
        label: "复制",
        icon: <IconCopy size={15} />,
        onClick: () => clipboardWrite("copy", targets),
      },
      ...(clipboard
        ? [
            {
              id: "paste",
              label: "粘贴到此文件夹",
              icon: <IconPaste size={15} />,
              disabled: !target.dir || inGlobal,
              onClick: () => void pasteClipboard(),
            } as MenuEntry,
          ]
        : []),
      { separator: true },
      {
        id: "move",
        label: "移动到…",
        icon: <IconMove size={15} />,
        onClick: () => setPicker({ mode: "move", fids: targets.map((i) => i.fid) }),
      },
      {
        id: "copyto",
        label: "复制到…",
        icon: <IconCopy size={15} />,
        onClick: () => setPicker({ mode: "copy", fids: targets.map((i) => i.fid) }),
      },
      { separator: true },
      {
        id: "props",
        label: "属性",
        shortcut: "Alt+Enter",
        icon: <IconInfo size={15} />,
        disabled: targets.length !== 1,
        onClick: () => {
          setSelected(new Set([target.fid]));
          onPatch({ pane: "details" });
        },
      },
      {
        id: "delete",
        label: "移入回收站",
        shortcut: "Delete",
        danger: true,
        icon: <IconTrash size={15} />,
        onClick: () => setConfirmDelete(targets.map((i) => i.fid)),
      },
    ];
  };

  const buildBgCtxItems = (): MenuEntry[] => [
    {
      id: "new-folder",
      label: "新建文件夹",
      shortcut: "Ctrl+Shift+N",
      icon: <IconFolder size={15} />,
      disabled: inGlobal,
      onClick: () => {
        setMkdirError(null);
        setMkdirOpen(true);
      },
    },
    {
      id: "upload-files",
      label: "上传文件",
      icon: <IconUpload size={15} />,
      disabled: inGlobal,
      onClick: () => uploadFiles(fid),
    },
    {
      id: "upload-folder",
      label: "上传文件夹",
      icon: <IconFolderUp size={15} />,
      disabled: inGlobal,
      onClick: () => uploadFolder(fid),
    },
    {
      id: "paste",
      label: "粘贴",
      shortcut: "Ctrl+V",
      icon: <IconPaste size={15} />,
      disabled: !clipboard || clipboard.fids.length === 0 || inGlobal,
      onClick: () => void pasteClipboard(),
    },
    { separator: true },
    {
      id: "scope",
      label: isGlobalScope ? "切换为仅搜索当前目录" : "在全部文件中搜索",
      icon: <IconSearch size={15} />,
      onClick: () => focusSearch(isGlobalScope ? "local" : "global"),
    },
    {
      id: "refresh",
      label: "刷新",
      shortcut: "F5",
      icon: <IconRefresh size={15} />,
      onClick: () => void reload(),
    },
    { separator: true },
    {
      id: "show-details",
      label: "详细信息窗格",
      shortcut: "Alt+Shift+P",
      checked: pane === "details",
      icon: <IconPanels size={15} />,
      onClick: () => onPatch({ pane: pane === "details" ? undefined : "details" }),
    },
    {
      id: "show-preview",
      label: "预览窗格",
      shortcut: "Alt+P",
      checked: pane === "preview",
      icon: <IconPreview size={15} />,
      onClick: () => onPatch({ pane: pane === "preview" ? undefined : "preview" }),
    },
  ];

  // ---------- 排序 / 状态派生 ----------
  const cycleSort = (key: SortKey) => {
    if (sortKey === key) onPatch({ sortDir: sortDir === "asc" ? "desc" : "asc" });
    else onPatch({ sortKey: key, sortDir: key === "name" || key === "kind" ? "asc" : "desc" });
  };

  // ---------- 键盘快捷键（最新闭包保存在 ref 中，监听只挂一次） ----------
  const keyHandler = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    const inField = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
    if (inField) {
      if (e.key === "Escape") t?.blur();
      return;
    }
    if (confirmDelete || mkdirOpen || picker) return;
    if (ctx) {
      if (e.key === "Escape") {
        e.preventDefault();
        setCtx(null);
      }
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (e.altKey && e.key === "Enter") {
      if (single) {
        e.preventDefault();
        onPatch({ pane: pane === "details" ? undefined : "details" });
      }
      return;
    }
    if (e.altKey && e.shiftKey && (e.key === "P" || e.key === "p")) {
      e.preventDefault();
      onPatch({ pane: pane === "details" ? undefined : "details" });
      return;
    }
    if (e.altKey && (e.key === "P" || e.key === "p")) {
      e.preventDefault();
      onPatch({ pane: pane === "preview" ? undefined : "preview" });
      return;
    }
    if (mod && e.shiftKey && (e.key === "N" || e.key === "n")) {
      e.preventDefault();
      if (!inGlobal) {
        setMkdirError(null);
        setMkdirOpen(true);
      }
      return;
    }
    if (mod && !e.shiftKey && (e.key === "a" || e.key === "A")) {
      e.preventDefault();
      toggleAll();
      return;
    }
    if (mod && (e.key === "c" || e.key === "C")) {
      if (hasSel) clipboardWrite("copy", selectedItems);
      return;
    }
    if (mod && (e.key === "x" || e.key === "X")) {
      if (hasSel) clipboardWrite("cut", selectedItems);
      return;
    }
    if (mod && (e.key === "v" || e.key === "V")) {
      if (clipboard && !inGlobal) void pasteClipboard();
      return;
    }
    switch (e.key) {
      case "F2":
        if (single) {
          e.preventDefault();
          beginRename(single);
        }
        break;
      case "Delete":
        if (hasSel) {
          e.preventDefault();
          setConfirmDelete(selectedItems.map((i) => i.fid));
        }
        break;
      case "F5":
        e.preventDefault();
        void reload();
        break;
      case "Enter":
        if (single && !renaming) {
          e.preventDefault();
          openItem(single);
        }
        break;
      case "Escape":
        if (hasSel) {
          e.preventDefault();
          clearSelection();
        }
        break;
      case "ArrowDown":
        e.preventDefault();
        moveSelection(1, e.shiftKey);
        break;
      case "ArrowUp":
        e.preventDefault();
        moveSelection(-1, e.shiftKey);
        break;
      case "Backspace":
        if (path.length > 1) {
          e.preventDefault();
          navigate(path.slice(0, -1));
        }
        break;
      default:
        break;
    }
  };
  keyHandlerRef.current = keyHandler;

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);

  // ---------- 命令栏注册 ----------
  const actionsRef = useRef({
    beginRename,
    cancelRename,
    commitRename,
    downloadItems,
    openItem,
    pasteClipboard,
    cycleSort,
    reload,
    toggleAll,
    focusSearch,
    submitMkdir,
  });
  actionsRef.current = {
    beginRename,
    cancelRename,
    commitRename,
    downloadItems,
    openItem,
    pasteClipboard,
    cycleSort,
    reload,
    toggleAll,
    focusSearch,
    submitMkdir,
  };

  const commandsSet = useMemo<CommandSet>(() => {
    const sortItems: MenuEntry[] = [
      { id: "name", label: "名称", checked: sortKey === "name", onClick: () => actionsRef.current.cycleSort("name") },
      {
        id: "updated_at",
        label: "修改日期",
        checked: sortKey === "updated_at",
        onClick: () => actionsRef.current.cycleSort("updated_at"),
      },
      { id: "kind", label: "类型", checked: sortKey === "kind", onClick: () => actionsRef.current.cycleSort("kind") },
      { id: "size", label: "大小", checked: sortKey === "size", onClick: () => actionsRef.current.cycleSort("size") },
      { separator: true },
      {
        id: "asc",
        label: "升序",
        icon: <IconChevronUp size={14} />,
        checked: sortDir === "asc",
        onClick: () => onPatch({ sortDir: "asc" }),
      },
      {
        id: "desc",
        label: "降序",
        icon: <IconChevronDown size={14} />,
        checked: sortDir === "desc",
        onClick: () => onPatch({ sortDir: "desc" }),
      },
    ];
    const viewItems: MenuEntry[] = [
      {
        id: "details",
        label: "详细信息",
        icon: <IconDetails size={15} />,
        checked: view === "details",
        onClick: () => onPatch({ view: "details" }),
      },
      {
        id: "list",
        label: "列表",
        icon: <IconList size={15} />,
        checked: view === "list",
        onClick: () => onPatch({ view: "list" }),
      },
      {
        id: "tiles",
        label: "平铺",
        icon: <IconGrid size={15} />,
        checked: view === "tiles",
        onClick: () => onPatch({ view: "tiles" }),
      },
      { separator: true },
      {
        id: "compact",
        label: "紧凑视图",
        checked: density === "compact",
        onClick: () => onToggleDensity(),
      },
    ];
    const showItems: MenuEntry[] = [
      {
        id: "details-pane",
        label: "详细信息窗格",
        shortcut: "Alt+Shift+P",
        checked: pane === "details",
        icon: <IconPanels size={15} />,
        onClick: () => onPatch({ pane: pane === "details" ? undefined : "details" }),
      },
      {
        id: "preview-pane",
        label: "预览窗格",
        shortcut: "Alt+P",
        checked: pane === "preview",
        icon: <IconPreview size={15} />,
        onClick: () => onPatch({ pane: pane === "preview" ? undefined : "preview" }),
      },
      { separator: true },
      {
        id: "refresh",
        label: "刷新",
        shortcut: "F5",
        icon: <IconRefresh size={15} />,
        onClick: () => void actionsRef.current.reload(),
      },
    ];
    const main: CmdItem[] = [
      {
        id: "new",
        label: "新建",
        icon: <IconPlus size={15} />,
        primary: true,
        disabled: inGlobal,
        children: [
          {
            id: "new-folder",
            label: "新建文件夹",
            shortcut: "Ctrl+Shift+N",
            icon: <IconFolder size={15} />,
            onClick: () => {
              setMkdirError(null);
              setMkdirOpen(true);
            },
          },
          {
            id: "upload-files",
            label: "上传文件",
            icon: <IconUpload size={15} />,
            onClick: () => uploadFiles(fid),
          },
          {
            id: "upload-folder",
            label: "上传文件夹",
            icon: <IconFolderUp size={15} />,
            onClick: () => uploadFolder(fid),
          },
        ],
      },
      {
        id: "cut",
        label: "剪切",
        icon: <IconCut size={15} />,
        disabled: !hasSel,
        dividerBefore: true,
        onClick: () => clipboardWrite("cut", selectedItems),
      },
      {
        id: "copy",
        label: "复制",
        icon: <IconCopy size={15} />,
        disabled: !hasSel,
        onClick: () => clipboardWrite("copy", selectedItems),
      },
      {
        id: "paste",
        label: "粘贴",
        icon: <IconPaste size={15} />,
        disabled: !clipboard || clipboard.fids.length === 0 || inGlobal,
        title: clipboard ? `粘贴 ${clipboard.fids.length} 项` : "粘贴",
        onClick: () => void actionsRef.current.pasteClipboard(),
      },
      {
        id: "rename",
        label: "重命名",
        icon: <IconPencil size={15} />,
        disabled: !single,
        onClick: () => {
          if (single) actionsRef.current.beginRename(single);
        },
      },
      {
        id: "download",
        label: "下载",
        icon: <IconDownload size={15} />,
        disabled: !hasSel,
        onClick: () => void actionsRef.current.downloadItems(selectedItems),
      },
      {
        id: "delete",
        label: "删除",
        icon: <IconTrash size={15} />,
        danger: true,
        disabled: !hasSel,
        onClick: () => setConfirmDelete(selectedItems.map((i) => i.fid)),
      },
      { id: "sort", label: "排序", icon: <IconSort size={15} />, dividerBefore: true, children: sortItems },
      { id: "view", label: "视图", icon: <IconView size={15} />, children: viewItems },
      { id: "show", label: "显示", icon: <IconPanels size={15} />, children: showItems },
    ];
    const more: CmdItem[] = [
      {
        id: "move",
        label: "移动到…",
        icon: <IconMove size={15} />,
        disabled: !hasSel,
        onClick: () => setPicker({ mode: "move", fids: selectedItems.map((i) => i.fid) }),
      },
      {
        id: "copyto",
        label: "复制到…",
        icon: <IconCopy size={15} />,
        disabled: !hasSel,
        onClick: () => setPicker({ mode: "copy", fids: selectedItems.map((i) => i.fid) }),
      },
      {
        id: "props",
        label: "属性",
        shortcut: "Alt+Enter",
        icon: <IconInfo size={15} />,
        disabled: !single,
        onClick: () => onPatch({ pane: "details" }),
      },
      {
        id: "refresh",
        label: "刷新",
        shortcut: "F5",
        icon: <IconRefresh size={15} />,
        dividerBefore: true,
        onClick: () => void actionsRef.current.reload(),
      },
      {
        id: "search",
        label: isGlobalScope && q ? "仅搜索当前目录" : "在全部文件中搜索",
        icon: <IconSearch size={15} />,
        onClick: () => actionsRef.current.focusSearch(isGlobalScope && q ? "local" : "global"),
      },
      {
        id: "clear-search",
        label: "清除搜索",
        icon: <IconTrash size={15} />,
        disabled: !q,
        onClick: () => onPatch({ search: "" }),
      },
    ];
    return { main, more };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    hasSel,
    single,
    inGlobal,
    isGlobalScope,
    q,
    clipboard,
    fid,
    selectedItems,
    view,
    pane,
    sortKey,
    sortDir,
    density,
    selected.size,
    visible.length,
    items.length,
  ]);

  useEffect(() => {
    if (!active) return;
    setCommands(commandsSet);
    return () => setCommands(null);
  }, [active, commandsSet, setCommands]);

  // ---------- 状态栏注册 ----------
  const globalLoading = isGlobalScope && !!q && (global?.loading ?? true);
  const shownTotal = isGlobalScope && q ? (global?.total ?? 0) : total;
  const shownLoading = loading || globalLoading;
  useEffect(() => {
    if (!active) return;
    setStatus({
      kind: "files",
      total: shownTotal,
      selected: selected.size,
      loading: shownLoading,
      view,
      searching: isGlobalScope && !!q,
    });
    return () => setStatus(null);
  }, [active, shownTotal, selected.size, shownLoading, view, isGlobalScope, q, setStatus]);

  // ---------- 渲染辅助 ----------
  const sortHeader = (key: SortKey, label: string, alignRight?: boolean) => (
    <button
      type="button"
      className="th-sort"
      data-align={alignRight ? "right" : undefined}
      title={`按${label}排序`}
      onClick={() => cycleSort(key)}
    >
      <span>{label}</span>
      {sortKey === key ? (
        sortDir === "asc" ? (
          <IconChevronUp size={11} />
        ) : (
          <IconChevronDown size={11} />
        )
      ) : null}
    </button>
  );

  const renameInput = (item: QuarkFileItem) => (
    <input
      className="inline-rename"
      value={renaming?.fid === item.fid ? renaming.value : ""}
      autoFocus
      spellCheck={false}
      title="Enter 确认，Esc 取消"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.target.select()}
      onChange={(e) => updateRename(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          void commitRename(item);
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancelRename();
        }
      }}
      onBlur={() => void commitRename(item)}
    />
  );

  const rowAttrs = (item: QuarkFileItem, index: number) => {
    const isSel = selected.has(item.fid);
    return {
      "data-fid": item.fid,
      "data-selected": isSel || undefined,
      "data-cut": (clipboard?.mode === "cut" && clipboard.fids.includes(item.fid)) || undefined,
      "data-drop": dragOverFid === item.fid || undefined,
      draggable: renaming?.fid !== item.fid,
      onDragStart: (e: ReactDragEvent) => onRowDragStart(e, item),
      onDragOver: (e: ReactDragEvent) => onFolderDragOver(e, item),
      onDragLeave: () => {
        if (dragOverFid === item.fid) setDragOverFid(null);
      },
      onDrop: (e: ReactDragEvent) => onFolderDrop(e, item),
      onClick: (e: ReactMouseEvent) => onRowClick(e, item, index),
      onDoubleClick: (e: ReactMouseEvent) => {
        if ((e.target as HTMLElement).closest("input")) return;
        openItem(item);
      },
      onContextMenu: (e: ReactMouseEvent) => openCtx(e, item, index),
    };
  };

  const checkBox = (item: QuarkFileItem, index: number, className = "row-check") => (
    <input
      type="checkbox"
      className={className}
      aria-label={`选择 ${item.file_name}`}
      checked={selected.has(item.fid)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onChange={(e) => onCheck(item, index, (e.nativeEvent as MouseEvent).shiftKey)}
    />
  );

  const renderTable = () => (
    <table className="file-table">
      <colgroup>
        <col style={{ width: 34 }} />
        <col />
        <col className="col-date" style={{ width: 148 }} />
        <col className="col-kind" style={{ width: 92 }} />
        <col className="col-size" style={{ width: 92 }} />
      </colgroup>
      <thead>
        <tr>
          <th className="col-check">
            <input
              type="checkbox"
              className="row-check"
              aria-label="全选"
              checked={allChecked}
              ref={(el) => {
                if (el) el.indeterminate = someChecked;
              }}
              onClick={(e) => e.stopPropagation()}
              onChange={toggleAll}
            />
          </th>
          <th>{sortHeader("name", "名称")}</th>
          <th className="col-date">{sortHeader("updated_at", "修改日期")}</th>
          <th className="col-kind">{sortHeader("kind", "类型")}</th>
          <th className="col-size align-right">{sortHeader("size", "大小", true)}</th>
        </tr>
      </thead>
      <tbody>
        {visible.map((item, index) => {
          return (
            <tr key={item.fid} className="file-row" {...rowAttrs(item, index)}>
              <td className="col-check">{checkBox(item, index)}</td>
              <td className="col-name">
                <div className="name-cell">
                  <FileGlyph kind={kindOf(item)} dir={item.dir} size={20} />
                  {renaming?.fid === item.fid ? (
                    renameInput(item)
                  ) : (
                    <span className="name-text" title={item.file_name}>
                      {item.file_name}
                    </span>
                  )}
                </div>
              </td>
              <td className="col-date muted tabular">{item.updated_at ? formatDate(item.updated_at) : "—"}</td>
              <td className="col-kind muted">{fileTypeLabel(item)}</td>
              <td className="col-size muted align-right tabular">{item.dir ? "—" : formatBytes(item.size)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  const renderList = () => (
    <div className="file-list">
      {visible.map((item, index) => (
        <div key={item.fid} className="file-item" {...rowAttrs(item, index)}>
          {checkBox(item, index, "row-check file-item-check")}
          <FileGlyph kind={kindOf(item)} dir={item.dir} size={18} />
          <span className="file-item-name truncate" title={item.file_name}>
            {renaming?.fid === item.fid ? renameInput(item) : item.file_name}
          </span>
          <span className="file-item-meta muted tabular">{item.dir ? "" : formatBytes(item.size)}</span>
        </div>
      ))}
    </div>
  );

  const renderTiles = () => (
    <div className="tile-grid">
      {visible.map((item, index) => {
        return (
          <div
            key={item.fid}
            className="file-tile"
            {...rowAttrs(item, index)}
            style={{ position: "relative" }}
          >
            <div className="tile-check">{checkBox(item, index)}</div>
            <div className="tile-glyph">
              <FileGlyph kind={kindOf(item)} dir={item.dir} size={46} />
            </div>
            <div className="tile-name" title={item.file_name}>
              {renaming?.fid === item.fid ? renameInput(item) : item.file_name}
            </div>
            <div className="tile-meta muted">{item.dir ? "文件夹" : formatBytes(item.size)}</div>
          </div>
        );
      })}
    </div>
  );

  // 图标行 + 右键菜单
  const ctxHeader: ReactNode = ctx?.target ? (
    <div className="menu-iconrow">
      <button type="button" title="打开" onClick={() => ctxAction(() => openItem(ctx.target as QuarkFileItem))}>
        <IconOpen size={16} />
      </button>
      {!ctx.target.dir ? (
        <button
          type="button"
          title="下载"
          onClick={() => ctxAction(() => void downloadItems(ctxTargets()))}
        >
          <IconDownload size={16} />
        </button>
      ) : null}
      <button
        type="button"
        title="重命名 (F2)"
        disabled={ctxTargets().length !== 1}
        onClick={() => {
          const t = ctx.target;
          if (t && ctxTargets().length === 1) ctxAction(() => beginRename(t));
        }}
      >
        <IconPencil size={16} />
      </button>
      <button
        type="button"
        title="剪切"
        onClick={() => ctxAction(() => clipboardWrite("cut", ctxTargets()))}
      >
        <IconCut size={16} />
      </button>
      <button
        type="button"
        title="复制"
        onClick={() => ctxAction(() => clipboardWrite("copy", ctxTargets()))}
      >
        <IconCopy size={16} />
      </button>
      <button
        type="button"
        title="删除 (Delete)"
        onClick={() => ctxAction(() => setConfirmDelete(ctxTargets().map((i) => i.fid)))}
      >
        <IconTrash size={16} />
      </button>
    </div>
  ) : undefined;

  const paneNode =
    pane === "details" ? (
      <DetailsPane
        item={single}
        selectedCount={selectedItems.length}
        selectedSize={selectedItems.reduce((sum, i) => sum + (i.dir ? 0 : i.size || 0), 0)}
        location={path.map((c) => c.name).join(" / ")}
        onClose={() => onPatch({ pane: undefined })}
        onDownload={(item) => void downloadItems([item])}
        onRename={(item) => beginRename(item)}
      />
    ) : pane === "preview" ? (
      <PreviewPane
        file={single && !single.dir ? single : null}
        multiple={selectedItems.length > 1}
        onClose={() => onPatch({ pane: undefined })}
        onDownload={(item) => void downloadItems([item])}
      />
    ) : null;

  const isEmpty = visible.length === 0;

  return (
    <div className="files-view">
      <div className="files-layout">
        <div className="files-main">
          {inGlobal ? (
            <div className="search-banner">
              <span className="search-banner-info">
                <IconSearch size={14} />
                <span className="truncate">
                  全盘搜索 “<b>{q}</b>”
                  {globalLoading
                    ? " · 正在搜索…"
                    : global?.error
                      ? " · 搜索失败"
                      : ` · ${global?.total ?? 0} 项结果`}
                </span>
              </span>
              <div className="search-banner-actions">
                <button type="button" className="btn sm" onClick={() => focusSearch("local")}>
                  仅搜索当前目录
                </button>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => onPatch({ scope: "local", search: "" })}
                >
                  退出全盘搜索
                </button>
              </div>
            </div>
          ) : null}

          {error ? <ErrorBanner message={`读取目录失败：${error}`} onRetry={() => void reload()} /> : null}
          {global?.error ? (
            <ErrorBanner message={`搜索失败：${global.error}`} onRetry={() => setSearchRetry((v) => v + 1)} />
          ) : null}

          <div
            className="files-body"
            ref={listRef}
            onClick={(e) => {
              if (e.target === e.currentTarget) clearSelection();
            }}
            onContextMenu={(e) => {
              if (e.target !== e.currentTarget) return;
              e.preventDefault();
              clearSelection();
              setCtx({ x: e.clientX, y: e.clientY, target: null });
            }}
            onDragOver={(e) => {
              if (Array.from(e.dataTransfer.types ?? []).includes("Files")) e.preventDefault();
            }}
            onDrop={(e) => {
              // 系统文件拖入由 Tauri 窗口级拖放事件处理（见 App.tsx），此处只阻止 WebView 默认打开行为
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) e.preventDefault();
            }}
          >
            {loading && items.length === 0 && !(isGlobalScope && q) ? (
              <SkeletonRows count={8} />
            ) : globalLoading ? (
              <SkeletonRows count={8} />
            ) : isEmpty ? (
              inGlobal ? (
                <EmptyState
                  icon={<IconSearch size={24} />}
                  title={`未找到与“${q}”匹配的文件`}
                  desc="试试其他关键词，或切换为仅搜索当前目录后筛选"
                >
                  <button type="button" className="btn" onClick={() => focusSearch("local")}>
                    仅搜索当前目录
                  </button>
                </EmptyState>
              ) : q ? (
                <EmptyState
                  icon={<IconSearch size={24} />}
                  title="当前文件夹中没有匹配项"
                  desc={`没有名称包含 “${q}” 的文件或文件夹`}
                >
                  <button type="button" className="btn" onClick={() => focusSearch("global")}>
                    在全部文件中搜索
                  </button>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => {
                      onPatch({ search: "" });
                      clearSelection();
                    }}
                  >
                    清除搜索
                  </button>
                </EmptyState>
              ) : (
                <EmptyState
                  icon={<IconFolder size={24} />}
                  title="此文件夹为空"
                  desc="上传文件，或把本地文件拖进窗口上传到当前文件夹"
                >
                  <button type="button" className="btn primary" onClick={() => uploadFiles(fid)}>
                    <IconUpload size={14} />
                    上传文件
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setMkdirError(null);
                      setMkdirOpen(true);
                    }}
                  >
                    <IconFolder size={14} />
                    新建文件夹
                  </button>
                </EmptyState>
              )
            ) : view === "details" ? (
              renderTable()
            ) : view === "list" ? (
              renderList()
            ) : (
              renderTiles()
            )}

            {inGlobal && global && !global.loading && global.items.length < global.total ? (
              <div className="load-more">
                <button
                  type="button"
                  className="btn sm"
                  disabled={global.loadingMore}
                  onClick={() => void loadMoreGlobal()}
                >
                  {global.loadingMore
                    ? "正在加载…"
                    : `加载更多（还有 ${global.total - global.items.length} 项）`}
                </button>
              </div>
            ) : null}
          </div>
        </div>

        {paneNode}
      </div>

      <ConfirmDialog
        open={confirmDelete !== null}
        title={`移入回收站（${confirmDelete?.length ?? 0} 项）`}
        message="这些项目将被移入回收站，可在“回收站”中恢复。确定继续吗？"
        confirmLabel="移入回收站"
        danger
        busy={busy}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) void doDelete(confirmDelete);
        }}
      />

      <PromptDialog
        open={mkdirOpen}
        title="新建文件夹"
        label="文件夹名称"
        placeholder="例如：学习资料"
        confirmLabel="创建"
        busy={mkdirBusy}
        error={mkdirError}
        onSubmit={(value) => {
          if (!value) {
            setMkdirError("请输入文件夹名称");
            return;
          }
          void submitMkdir(value);
        }}
        onCancel={() => {
          setMkdirOpen(false);
          setMkdirError(null);
        }}
      />

      {picker ? (
        <FolderPicker
          open
          mode={picker.mode}
          count={picker.fids.length}
          excludeFids={picker.fids}
          busy={busy}
          onPick={(toFid) => void doPick(toFid)}
          onClose={() => setPicker(null)}
        />
      ) : null}

      {ctx ? (
        <Menu
          open
          x={ctx.x}
          y={ctx.y}
          items={ctx.target ? buildFileCtxItems(ctx.target) : buildBgCtxItems()}
          header={ctxHeader}
          minWidth={224}
          onClose={() => setCtx(null)}
        />
      ) : null}
    </div>
  );
}

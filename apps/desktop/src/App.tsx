import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import FilesView from "./features/files/FilesView";
import HomeView from "./features/home/HomeView";
import LoginView from "./features/login/LoginView";
import PrivacyView from "./features/privacy/PrivacyView";
import RecycleView from "./features/recycle/RecycleView";
import SettingsView from "./features/settings/SettingsView";
import ShareView from "./features/share/ShareView";
import SyncView from "./features/sync/SyncView";
import TransferView from "./features/transfer/TransferView";
import {
  authStatus,
  cancelTask,
  clearFinishedTasks,
  copyFiles,
  deleteTask,
  enqueueUploadFolder,
  enqueueUploadPaths,
  isTauri,
  listTasks,
  logout,
  moveFiles,
  pauseAllTasks,
  pauseTask,
  pickDirectory,
  pickFiles,
  refreshAccount,
  resumeAllTasks,
  resumeTask,
  retryFailedTasks,
} from "./lib/backend";
import type { RecentEntry } from "./lib/recents";
import {
  loadTabs,
  makeFilesTab,
  makeHomeTab,
  makeKindTab,
  normalizeTab,
  ROOT_CRUMB,
  saveTabs,
  titleOfCrumbPath,
  type Crumb,
  type SearchScope,
  type TabKind,
  type TabState,
} from "./lib/tabs";
import type {
  AccountInfo,
  FileClipboard,
  TransferEventPayload,
  TransferState,
  TransferTask,
} from "./lib/types";
import AddressBar from "./shell/AddressBar";
import CommandBar from "./shell/CommandBar";
import NavigationPane from "./shell/NavigationPane";
import StatusBar from "./shell/StatusBar";
import TitleBar from "./shell/TitleBar";
import type { CommandSet, StatusPayload } from "./shell/types";
import { IconCloud, IconUpload } from "./ui/Icons";
import { Modal } from "./ui/Dialog";

const THEME_KEY = "qcl-theme-mode";
const LEGACY_THEME_KEY = "qcl-theme";
const DENSITY_KEY = "qcl-density";
type ThemeMode = "system" | "dark" | "light";
const SEARCHABLE_KINDS = new Set(["files", "transfer", "recycle", "share", "sync", "privacy"]);

interface TabStore {
  tabs: TabState[];
  activeId: string;
}

export default function App() {
  // ---------- 认证 ----------
  const [authed, setAuthed] = useState(false);
  const [checking, setChecking] = useState(true);
  const [account, setAccount] = useState<AccountInfo>({
    nickname: "夸克用户",
    member_type: "",
    capacity: 0,
    used_capacity: 0,
  });

  // ---------- 外观 ----------
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    try {
      const stored = localStorage.getItem(THEME_KEY);
      if (stored === "light" || stored === "dark" || stored === "system") return stored;
      const legacy = localStorage.getItem(LEGACY_THEME_KEY);
      if (legacy === "light" || legacy === "dark") return legacy;
    } catch {
      /* 忽略 */
    }
    return "system";
  });
  const [systemDark, setSystemDark] = useState(() => {
    try {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {
      return true;
    }
  });
  const theme: "dark" | "light" = themeMode === "system" ? (systemDark ? "dark" : "light") : themeMode;
  const [density, setDensity] = useState<"compact" | "standard">(() => {
    try {
      return localStorage.getItem(DENSITY_KEY) === "standard" ? "standard" : "compact";
    } catch {
      return "compact";
    }
  });

  useEffect(() => {
    let mq: MediaQueryList | null = null;
    try {
      mq = window.matchMedia("(prefers-color-scheme: dark)");
    } catch {
      return;
    }
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq?.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, themeMode);
    } catch {
      /* 忽略 */
    }
  }, [theme, themeMode]);

  useEffect(() => {
    document.documentElement.dataset.density = density;
    try {
      localStorage.setItem(DENSITY_KEY, density);
    } catch {
      /* 忽略 */
    }
  }, [density]);

  const toggleTheme = useCallback(
    () => setThemeMode(theme === "dark" ? "light" : "dark"),
    [theme],
  );
  const toggleDensity = useCallback(
    () => setDensity((d) => (d === "compact" ? "standard" : "compact")),
    [],
  );

  // ---------- 标签页 ----------
  const [tabState, setTabState] = useState<TabStore>(() => loadTabs());
  const tabStateRef = useRef(tabState);
  tabStateRef.current = tabState;

  useEffect(() => {
    saveTabs(tabState.tabs, tabState.activeId);
  }, [tabState]);

  const tabs = tabState.tabs;
  const activeTab = tabs.find((t) => t.id === tabState.activeId) ?? tabs[0];
  const activePath: Crumb[] | null =
    activeTab && activeTab.kind === "files" ? (activeTab.path ?? [ROOT_CRUMB]) : null;

  const currentFidRef = useRef("0");
  currentFidRef.current = activePath ? (activePath[activePath.length - 1]?.fid ?? "0") : "0";

  const patchTab = useCallback((id: string, patch: Partial<TabState>) => {
    setTabState((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) => {
        if (t.id !== id) return t;
        const merged = { ...t, ...patch };
        if (merged.kind === "files" && patch.path) {
          merged.title = titleOfCrumbPath(patch.path);
        }
        return normalizeTab(merged);
      }),
    }));
  }, []);

  const activateTab = useCallback((id: string) => {
    setTabState((prev) => (prev.tabs.some((t) => t.id === id) ? { ...prev, activeId: id } : prev));
  }, []);

  const newHomeTab = useCallback(() => {
    setTabState((prev) => {
      const tab = makeHomeTab();
      return { tabs: [...prev.tabs, tab], activeId: tab.id };
    });
  }, []);

  /** 左侧导航「主页」：复用已有主页标签，与其余功能页的导航语义一致 */
  const activateHomeTab = useCallback(() => {
    setTabState((prev) => {
      const existing = prev.tabs.find((t) => t.kind === "home");
      if (existing) return { ...prev, activeId: existing.id };
      const tab = makeHomeTab();
      return { tabs: [...prev.tabs, tab], activeId: tab.id };
    });
  }, []);

  const closeTab = useCallback((id: string) => {
    setTabState((prev) => {
      const idx = prev.tabs.findIndex((t) => t.id === id);
      if (idx < 0) return prev;
      let next = prev.tabs.filter((t) => t.id !== id);
      if (next.length === 0) next = [makeHomeTab()];
      const activeId =
        prev.activeId === id ? next[Math.min(idx, next.length - 1)].id : prev.activeId;
      return { tabs: next, activeId };
    });
  }, []);

  const closeMany = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    const set = new Set(ids);
    setTabState((prev) => {
      let next = prev.tabs.filter((t) => !set.has(t.id));
      if (next.length === 0) next = [makeHomeTab()];
      const activeId = next.some((t) => t.id === prev.activeId) ? prev.activeId : next[0].id;
      return { tabs: next, activeId };
    });
  }, []);

  const duplicateTab = useCallback((id: string) => {
    setTabState((prev) => {
      const idx = prev.tabs.findIndex((t) => t.id === id);
      if (idx < 0) return prev;
      const src = prev.tabs[idx];
      const copyId = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const copy: TabState = normalizeTab({ ...src, id: copyId, selectFid: undefined });
      if (copy.kind === "files") {
        copy.path = [...(src.path ?? [ROOT_CRUMB])];
        copy.history = [...(src.history ?? [copy.path])];
        copy.histIdx = copy.history.length - 1;
      }
      const next = [...prev.tabs.slice(0, idx + 1), copy, ...prev.tabs.slice(idx + 1)];
      return { tabs: next, activeId: copyId };
    });
  }, []);

  const cycleTab = useCallback((delta: number) => {
    setTabState((prev) => {
      if (prev.tabs.length === 0) return prev;
      const idx = Math.max(0, prev.tabs.findIndex((t) => t.id === prev.activeId));
      const nextIdx = (idx + delta + prev.tabs.length) % prev.tabs.length;
      return { ...prev, activeId: prev.tabs[nextIdx].id };
    });
  }, []);

  const navigateFolder = useCallback((path: Crumb[]) => {
    const crumbs = path.length > 0 ? path : [ROOT_CRUMB];
    setTabState((prev) => {
      const cur = prev.tabs.find((t) => t.id === prev.activeId);
      if (cur && cur.kind === "files") {
        const hist = cur.history && cur.history.length > 0 ? cur.history : [cur.path ?? [ROOT_CRUMB]];
        const hIdx = Math.min(Math.max(0, cur.histIdx ?? hist.length - 1), hist.length - 1);
        const nextHist = [...hist.slice(0, hIdx + 1), crumbs].slice(-60);
        const updated = normalizeTab({
          ...cur,
          path: crumbs,
          history: nextHist,
          histIdx: nextHist.length - 1,
          title: titleOfCrumbPath(crumbs),
          search: "",
          scope: "local",
          selectFid: undefined,
        });
        return { ...prev, tabs: prev.tabs.map((t) => (t.id === cur.id ? updated : t)) };
      }
      const tab = makeFilesTab(crumbs);
      return { tabs: [...prev.tabs, tab], activeId: tab.id };
    });
  }, []);

  const goHistory = useCallback((delta: -1 | 1) => {
    setTabState((prev) => {
      const cur = prev.tabs.find((t) => t.id === prev.activeId);
      if (!cur || cur.kind !== "files") return prev;
      const hist = cur.history && cur.history.length > 0 ? cur.history : [cur.path ?? [ROOT_CRUMB]];
      const hIdx = Math.min(Math.max(0, cur.histIdx ?? hist.length - 1), hist.length - 1);
      const ni = hIdx + delta;
      if (ni < 0 || ni >= hist.length) return prev;
      const path = hist[ni];
      const updated = normalizeTab({
        ...cur,
        path,
        histIdx: ni,
        title: titleOfCrumbPath(path),
        search: "",
        scope: "local",
      });
      return { ...prev, tabs: prev.tabs.map((t) => (t.id === cur.id ? updated : t)) };
    });
  }, []);

  const upFolder = useCallback(() => {
    const cur = tabStateRef.current.tabs.find((t) => t.id === tabStateRef.current.activeId);
    if (!cur || cur.kind !== "files") return;
    const path = cur.path ?? [ROOT_CRUMB];
    if (path.length > 1) navigateFolder(path.slice(0, -1));
  }, [navigateFolder]);

  const openFeature = useCallback(
    (kind: TabKind) => {
      if (kind === "home") {
        activateHomeTab();
        return;
      }
      if (kind === "files") {
        setTabState((prev) => {
          const cur = prev.tabs.find((t) => t.id === prev.activeId);
          if (cur && cur.kind === "files") {
            const root = [ROOT_CRUMB];
            const hist = cur.history ?? [cur.path ?? root];
            const hIdx = cur.histIdx ?? hist.length - 1;
            const nextHist = [...hist.slice(0, hIdx + 1), root].slice(-60);
            const updated = normalizeTab({
              ...cur,
              path: root,
              history: nextHist,
              histIdx: nextHist.length - 1,
              search: "",
              scope: "local",
            });
            return { ...prev, tabs: prev.tabs.map((t) => (t.id === cur.id ? updated : t)) };
          }
          const tab = makeFilesTab([ROOT_CRUMB]);
          return { tabs: [...prev.tabs, tab], activeId: tab.id };
        });
        return;
      }
      setTabState((prev) => {
        const existing = prev.tabs.find((t) => t.kind === kind);
        if (existing) return { ...prev, activeId: existing.id };
        const tab = makeKindTab(kind);
        return { tabs: [...prev.tabs, tab], activeId: tab.id };
      });
    },
    [activateHomeTab],
  );

  const openSettings = useCallback(() => openFeature("settings"), [openFeature]);

  const focusGlobalSearch = useCallback(() => {
    setTabState((prev) => {
      const cur = prev.tabs.find((t) => t.id === prev.activeId);
      if (cur && cur.kind === "files") {
        return {
          ...prev,
          tabs: prev.tabs.map((t) =>
            t.id === cur.id ? normalizeTab({ ...t, scope: "global" as SearchScope }) : t,
          ),
        };
      }
      const tab = normalizeTab({ ...makeFilesTab([ROOT_CRUMB]), scope: "global" as SearchScope });
      return { tabs: [...prev.tabs, tab], activeId: tab.id };
    });
    window.setTimeout(() => {
      searchRef.current?.focus();
      searchRef.current?.select();
    }, 60);
  }, []);

  const openRecent = useCallback((entry: RecentEntry) => {
    const parentPath: Crumb[] =
      entry.parentFid && entry.parentFid !== "0"
        ? [ROOT_CRUMB, { fid: entry.parentFid, name: entry.parentName || "文件夹" }]
        : [ROOT_CRUMB];
    const tab = entry.dir
      ? makeFilesTab([...parentPath, { fid: entry.fid, name: entry.file_name }])
      : makeFilesTab(parentPath, entry.fid);
    setTabState((prev) => ({ tabs: [...prev.tabs, tab], activeId: tab.id }));
  }, []);

  // ---------- 通知 ----------
  const [notice, setNotice] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const noticeTimer = useRef<number | null>(null);
  const notify = useCallback((msg: string) => {
    if (msg.includes("AUTH_EXPIRED") || msg.includes("登录态已失效")) {
      setSessionExpired(true);
    }
    setNotice(msg);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 3600);
  }, []);

  // ---------- 传输任务与事件 ----------
  const [tasks, setTasks] = useState<TransferTask[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);

  // ---------- 账号信息（容量）刷新 ----------
  const accountTimer = useRef<number | null>(null);
  const refreshAccountNow = useCallback(async () => {
    try {
      const acc = await refreshAccount();
      setAccount(acc);
    } catch {
      /* 容量刷新失败不打断当前操作 */
    }
  }, []);
  const scheduleAccountRefresh = useCallback(() => {
    if (accountTimer.current) window.clearTimeout(accountTimer.current);
    accountTimer.current = window.setTimeout(() => {
      accountTimer.current = null;
      void refreshAccountNow();
    }, 800);
  }, [refreshAccountNow]);

  useEffect(
    () => () => {
      if (accountTimer.current) window.clearTimeout(accountTimer.current);
    },
    [],
  );

  const reloadTasks = useCallback(async () => {
    if (!authed) return;
    const list = await listTasks();
    setTasks(list);
  }, [authed]);

  useEffect(() => {
    if (!authed) return;
    void reloadTasks();
  }, [authed, reloadTasks, scheduleAccountRefresh]);

  useEffect(() => {
    if (!authed || !isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const ul = await listen<TransferEventPayload>("transfer-event", (event) => {
          const p = event.payload;
          if (p.type === "progress") {
            setTasks((prev) =>
              prev.map((t) =>
                t.id === p.task_id
                  ? {
                      ...t,
                      transferred: p.transferred,
                      total_size: p.total_size || t.total_size,
                      state: t.state === "queued" ? "running" : t.state,
                    }
                  : t,
              ),
            );
          } else if (p.type === "state_changed") {
            setTasks((prev) =>
              prev.map((t) => (t.id === p.task_id ? { ...t, state: p.state, error: p.error } : t)),
            );
            void reloadTasks();
            if (p.state === "done") {
              setRefreshKey((k) => k + 1);
              scheduleAccountRefresh();
            }
          }
        });
        if (disposed) ul();
        else unlisten = ul;
      } catch {
        /* 事件监听失败时退回手动刷新 */
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [authed, reloadTasks]);

  // 后端识别到 401 / 31001 时主动推送，统一引导重新登录而不是逐条报错
  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const ul = await listen<void>("auth-expired", () => {
          if (!disposed) setSessionExpired(true);
        });
        if (disposed) ul();
        else unlisten = ul;
      } catch {
        /* 事件监听失败时仍可通过 notify 兜底 */
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // 托盘菜单「设置」：显示主窗口后打开设置页
  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const ul = await listen<void>("navigate-settings", () => {
          if (!disposed) openFeature("settings");
        });
        if (disposed) ul();
        else unlisten = ul;
      } catch {
        /* 事件监听失败时忽略 */
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openFeature]);

  const patchTask = (id: string, state: TransferState) => {
    setTasks((prev) =>
      prev.map((t) =>
        t.id === id
          ? { ...t, state, error: state === "running" || state === "done" ? null : t.error }
          : t,
      ),
    );
  };

  const handlePause = async (id: string) => {
    patchTask(id, "paused");
    try {
      await pauseTask(id);
    } catch (e) {
      notify(`暂停失败：${String(e)}`);
    }
  };
  const handleResume = async (id: string) => {
    patchTask(id, "running");
    try {
      await resumeTask(id);
    } catch (e) {
      notify(`继续失败：${String(e)}`);
    }
  };
  const handleCancel = async (id: string) => {
    patchTask(id, "cancelled");
    try {
      await cancelTask(id);
    } catch (e) {
      notify(`取消失败：${String(e)}`);
    }
  };
  const handleDelete = async (id: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
    try {
      await deleteTask(id);
    } catch (e) {
      notify(`删除失败：${String(e)}`);
    }
  };
  const handlePauseAll = async () => {
    try {
      const n = await pauseAllTasks();
      notify(n > 0 ? `已暂停 ${n} 个任务` : "当前没有进行中的任务");
      await reloadTasks();
    } catch (e) {
      notify(`暂停全部失败：${String(e)}`);
    }
  };
  const handleResumeAll = async () => {
    try {
      const n = await resumeAllTasks();
      notify(n > 0 ? `已恢复 ${n} 个任务` : "没有可恢复的任务");
      await reloadTasks();
    } catch (e) {
      notify(`恢复全部失败：${String(e)}`);
    }
  };
  const handleRetryFailed = async () => {
    try {
      const n = await retryFailedTasks();
      notify(n > 0 ? `已重试 ${n} 个失败任务` : "没有失败的任务");
      await reloadTasks();
    } catch (e) {
      notify(`重试失败任务出错：${String(e)}`);
    }
  };
  const handleClearFinished = async () => {
    try {
      const n = await clearFinishedTasks();
      notify(n > 0 ? `已清除 ${n} 条已完成记录` : "没有可清除的记录");
      await reloadTasks();
    } catch (e) {
      notify(`清除记录失败：${String(e)}`);
    }
  };
  const handleNewUpload = async () => {
    try {
      const paths = await pickFiles();
      if (paths.length === 0) return;
      const n = await enqueueUploadPaths(paths, "0");
      notify(`已加入上传队列：${n} 项`);
      void reloadTasks();
    } catch (e) {
      notify(`上传失败：${String(e)}`);
    }
  };

  // ---------- 上传 / 移动复制 ----------
  const uploadFromParent = useCallback(
    async (mode: "files" | "folder", parentFid: string) => {
      try {
        if (mode === "files") {
          const paths = await pickFiles();
          if (paths.length === 0) return;
          const n = await enqueueUploadPaths(paths, parentFid);
          notify(`已加入上传队列：${n} 项`);
        } else {
          const dir = await pickDirectory();
          if (!dir) return;
          const n = await enqueueUploadFolder(dir, parentFid);
          notify(`已加入上传队列：${n} 项（文件夹）`);
        }
        setRefreshKey((k) => k + 1);
        void reloadTasks();
      } catch (e) {
        notify(`上传失败：${String(e)}`);
      }
    },
    [notify, reloadTasks],
  );

  const uploadFilesTo = useCallback(
    (parentFid: string) => {
      void uploadFromParent("files", parentFid);
    },
    [uploadFromParent],
  );
  const uploadFolderTo = useCallback(
    (parentFid: string) => {
      void uploadFromParent("folder", parentFid);
    },
    [uploadFromParent],
  );
  const uploadFilesRoot = useCallback(() => {
    void uploadFromParent("files", "0");
  }, [uploadFromParent]);
  const uploadFolderRoot = useCallback(() => {
    void uploadFromParent("folder", "0");
  }, [uploadFromParent]);

  const dropToFolder = useCallback(
    async (fids: string[], targetFid: string, copy: boolean) => {
      try {
        if (copy) await copyFiles(fids, targetFid);
        else await moveFiles(fids, targetFid);
        notify(copy ? `已复制 ${fids.length} 项到目标文件夹` : `已移动 ${fids.length} 项到目标文件夹`);
        setRefreshKey((k) => k + 1);
      } catch (e) {
        notify(`${copy ? "复制" : "移动"}失败：${String(e)}`);
      }
    },
    [notify],
  );

  const openFolderPath = useCallback((path: Crumb[]) => navigateFolder(path), [navigateFolder]);

  // ---------- 剪贴板 ----------
  const [clipboard, setClipboard] = useState<FileClipboard | null>(null);

  // ---------- 命令栏 / 状态栏 / 搜索框引用 ----------
  const [commands, setCommands] = useState<CommandSet | null>(null);
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const addressRef = useRef<HTMLDivElement | null>(null);

  const focusSearch = useCallback(
    (scope?: SearchScope) => {
      const cur = tabStateRef.current.tabs.find((t) => t.id === tabStateRef.current.activeId);
      if (scope && cur) patchTab(cur.id, { scope });
      window.setTimeout(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
      }, 30);
    },
    [patchTab],
  );

  // ---------- 全局快捷键 ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const inField = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && (e.key === "t" || e.key === "T")) {
        e.preventDefault();
        newHomeTab();
        return;
      }
      if (mod && !e.shiftKey && (e.key === "w" || e.key === "W")) {
        e.preventDefault();
        closeTab(tabStateRef.current.activeId);
        return;
      }
      if (mod && e.key === "Tab") {
        e.preventDefault();
        cycleTab(e.shiftKey ? -1 : 1);
        return;
      }
      if (mod && !e.shiftKey && /^[1-9]$/.test(e.key)) {
        const i = Number(e.key) - 1;
        const list = tabStateRef.current.tabs;
        if (i < list.length) {
          e.preventDefault();
          activateTab(list[i].id);
        }
        return;
      }
      if (mod && !e.shiftKey && ["f", "F", "e", "E"].includes(e.key)) {
        const cur = tabStateRef.current.tabs.find((x) => x.id === tabStateRef.current.activeId);
        if (cur && SEARCHABLE_KINDS.has(cur.kind)) {
          e.preventDefault();
          searchRef.current?.focus();
          searchRef.current?.select();
        }
        return;
      }
      if (mod && !e.shiftKey && (e.key === "l" || e.key === "L")) {
        e.preventDefault();
        addressRef.current?.focus();
        return;
      }
      if (e.altKey && !mod && e.key === "ArrowLeft") {
        e.preventDefault();
        goHistory(-1);
        return;
      }
      if (e.altKey && !mod && e.key === "ArrowRight") {
        e.preventDefault();
        goHistory(1);
        return;
      }
      if (e.altKey && !mod && e.key === "ArrowUp") {
        e.preventDefault();
        upFolder();
        return;
      }
      void inField;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newHomeTab, closeTab, cycleTab, activateTab, goHistory, upFolder]);

  // ---------- 拖拽上传（Tauri 窗口级文件拖放） ----------
  const [dragOver, setDragOver] = useState(false);
  useEffect(() => {
    if (!authed || !isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    (async () => {
      try {
        const { getCurrentWebview } = await import("@tauri-apps/api/webview");
        const ul = await getCurrentWebview().onDragDropEvent((event) => {
          const p = event.payload;
          if (p.type === "enter" || p.type === "over") setDragOver(true);
          else if (p.type === "leave") setDragOver(false);
          else if (p.type === "drop") {
            setDragOver(false);
            const paths = p.paths?.filter(Boolean) ?? [];
            if (paths.length === 0) return;
            const fid = currentFidRef.current;
            void (async () => {
              try {
                const n = await enqueueUploadPaths(paths, fid);
                notify(`已加入上传队列：${n} 项`);
                setRefreshKey((k) => k + 1);
                void reloadTasks();
              } catch (e) {
                notify(`上传失败：${String(e)}`);
              }
            })();
          }
        });
        if (disposed) ul();
        else unlisten = ul;
      } catch {
        /* 拖拽事件不可用时忽略 */
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [authed, notify, reloadTasks]);

  // ---------- 登录态 ----------
  useEffect(() => {
    if (!isTauri) return;
    let alive = true;
    (async () => {
      try {
        const acc = await authStatus();
        if (!alive) return;
        if (acc) {
          setAccount(acc);
          setAuthed(true);
        } else {
          setAuthed(false);
        }
      } finally {
        if (alive) setChecking(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const handleLogin = useCallback((acc: AccountInfo) => {
    setAccount(acc);
    setAuthed(true);
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await logout();
    } catch (e) {
      notify(`退出登录失败：${String(e)}`);
    }
    setSessionExpired(false);
    setTasks([]);
    setAuthed(false);
  }, [notify]);

  const handleRelogin = useCallback(async () => {
    try {
      await logout();
    } catch {
      /* 凭据可能已不可读，忽略清理错误 */
    }
    setSessionExpired(false);
    setTasks([]);
    setAuthed(false);
  }, []);

  // ---------- 渲染分支 ----------
  if (!isTauri) {
    return (
      <div className="app">
        <TitleBar
          loginMode
          tabs={[]}
          activeId=""
          onSelect={() => undefined}
          onClose={() => undefined}
          onCloseMany={() => undefined}
          onDuplicate={() => undefined}
          onNew={() => undefined}
          theme={theme}
          onToggleTheme={toggleTheme}
        />
        <div className="boot-screen">
          <div className="boot-logo">
            <IconCloud size={24} />
          </div>
          <div className="boot-title">
            夸克网盘 <span className="brand-pill">Lite</span>
          </div>
          <div className="boot-sub">本应用需要在桌面客户端中运行</div>
          <div className="boot-hint">
            浏览器页面无法访问本地文件、系统钥匙串与传输引擎，请使用安装包或便携版启动。
          </div>
        </div>
      </div>
    );
  }

  if (checking) {
    return (
      <div className="app">
        <TitleBar
          loginMode
          tabs={[]}
          activeId=""
          onSelect={() => undefined}
          onClose={() => undefined}
          onCloseMany={() => undefined}
          onDuplicate={() => undefined}
          onNew={() => undefined}
          theme={theme}
          onToggleTheme={toggleTheme}
        />
        <div className="boot-screen">
          <div className="boot-logo">
            <IconCloud size={24} />
          </div>
          <div className="boot-title">
            夸克网盘 <span className="brand-pill">Lite</span>
          </div>
          <div className="boot-sub">正在校验登录状态…</div>
        </div>
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="app">
        <TitleBar
          loginMode
          tabs={[]}
          activeId=""
          onSelect={() => undefined}
          onClose={() => undefined}
          onCloseMany={() => undefined}
          onDuplicate={() => undefined}
          onNew={() => undefined}
          theme={theme}
          onToggleTheme={toggleTheme}
        />
        <LoginView onLogin={handleLogin} notify={notify} />
        {notice ? <Toast message={notice} /> : null}
      </div>
    );
  }

  const activeTransfers = tasks.filter(
    (t) => t.state === "running" || t.state === "queued",
  ).length;
  const hist = activeTab.kind === "files" ? activeTab.history ?? [activePath ?? [ROOT_CRUMB]] : [];
  const histIdx = activeTab.histIdx ?? hist.length - 1;
  const canBack = activeTab.kind === "files" && histIdx > 0;
  const canFwd = activeTab.kind === "files" && histIdx < hist.length - 1;
  const canUp = activeTab.kind === "files" && (activePath?.length ?? 0) > 1;

  const renderTab = (tab: TabState, active: boolean): ReactNode => {
    switch (tab.kind) {
      case "home":
        return (
          <HomeView
            tab={tab}
            active={active}
            nickname={account.nickname}
            refreshKey={refreshKey}
            setCommands={setCommands}
            setStatus={setStatus}
            uploadFiles={uploadFilesRoot}
            uploadFolder={uploadFolderRoot}
            openFolder={openFolderPath}
            openRecent={openRecent}
            focusGlobalSearch={focusGlobalSearch}
          />
        );
      case "files":
        return (
          <FilesView
            tab={tab}
            active={active}
            notify={notify}
            onPatch={(p) => patchTab(tab.id, p)}
            setCommands={setCommands}
            setStatus={setStatus}
            clipboard={clipboard}
            setClipboard={setClipboard}
            refreshKey={refreshKey}
            navigate={navigateFolder}
            dropToFolder={dropToFolder}
            uploadFiles={uploadFilesTo}
            uploadFolder={uploadFolderTo}
            focusSearch={focusSearch}
            density={density}
            onToggleDensity={toggleDensity}
            onMutated={scheduleAccountRefresh}
          />
        );
      case "transfer":
        return (
          <TransferView
            tab={tab}
            active={active}
            tasks={tasks}
            notify={notify}
            setCommands={setCommands}
            setStatus={setStatus}
            onPause={(id) => void handlePause(id)}
            onResume={(id) => void handleResume(id)}
            onCancel={(id) => void handleCancel(id)}
            onDelete={(id) => void handleDelete(id)}
            onNewUpload={() => void handleNewUpload()}
            onPauseAll={() => void handlePauseAll()}
            onResumeAll={() => void handleResumeAll()}
            onRetryFailed={() => void handleRetryFailed()}
            onClearFinished={() => void handleClearFinished()}
          />
        );
      case "recycle":
        return (
          <RecycleView
            tab={tab}
            active={active}
            notify={notify}
            setCommands={setCommands}
            setStatus={setStatus}
          />
        );
      case "share":
        return (
          <ShareView
            tab={tab}
            active={active}
            notify={notify}
            setCommands={setCommands}
            setStatus={setStatus}
          />
        );
      case "sync":
        return (
          <SyncView
            tab={tab}
            active={active}
            notify={notify}
            setCommands={setCommands}
            setStatus={setStatus}
          />
        );
      case "privacy":
        return (
          <PrivacyView
            tab={tab}
            active={active}
            notify={notify}
            setCommands={setCommands}
            setStatus={setStatus}
          />
        );
      case "settings":
        return (
          <SettingsView
            tab={tab}
            active={active}
            account={account}
            theme={theme}
            themeMode={themeMode}
            density={density}
            onThemeModeChange={setThemeMode}
            onToggleDensity={toggleDensity}
            onRefreshAccount={async () => {
              try {
                const acc = await refreshAccount();
                setAccount(acc);
                notify("账号信息已刷新");
              } catch (e) {
                notify("刷新账号信息失败：" + String(e));
              }
            }}
            onLogout={() => void handleLogout()}
            notify={notify}
            setCommands={setCommands}
            setStatus={setStatus}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div className="app">
      <TitleBar
        tabs={tabs}
        activeId={tabState.activeId}
        onSelect={activateTab}
        onClose={closeTab}
        onCloseMany={closeMany}
        onDuplicate={duplicateTab}
        onNew={newHomeTab}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      <CommandBar commands={commands} />

      <AddressBar
        tab={activeTab}
        canBack={canBack}
        canFwd={canFwd}
        canUp={canUp}
        onBack={() => goHistory(-1)}
        onForward={() => goHistory(1)}
        onUp={upFolder}
        onCrumb={(index) => {
          const p = activePath ? activePath.slice(0, index + 1) : [ROOT_CRUMB];
          navigateFolder(p);
        }}
        onCrumbDrop={(index, fids, copy) => {
          const target = activePath?.[index];
          if (target) void dropToFolder(fids, target.fid, copy);
        }}
        onPatch={(p) => patchTab(activeTab.id, p)}
        onChangeScope={(scope) => {
          patchTab(activeTab.id, { scope });
          window.setTimeout(() => {
            searchRef.current?.focus();
          }, 30);
        }}
        searchRef={searchRef}
        addressRef={addressRef}
      />

      <div className="workspace">
        <NavigationPane
          activeKind={activeTab.kind}
          filesPath={activePath}
          account={account}
          activeTransfers={activeTransfers}
          notify={notify}
          onHome={activateHomeTab}
          onOpenKind={openFeature}
          onNavigate={navigateFolder}
          onDropToFolder={(fids, targetFid, copy) => {
            void dropToFolder(fids, targetFid, copy);
          }}
          onOpenSettings={openSettings}
        />
        <main className="content">
          {tabs.map((tab) => {
            const active = tab.id === tabState.activeId;
            return (
              <div key={tab.id} className="tab-panel" hidden={!active}>
                {renderTab(tab, active)}
              </div>
            );
          })}
        </main>
      </div>

      <StatusBar
        tab={activeTab}
        status={status}
        tasks={tasks}
        onPatch={(p) => patchTab(activeTab.id, p)}
        onOpenTransfer={() => openFeature("transfer")}
      />

      {dragOver ? (
        <div className="drop-overlay">
          <div className="drop-card">
            <IconUpload size={26} />
            松开以上传到当前文件夹
            <small>
              支持文件与文件夹 · 上传到 “
              {activeTab.kind === "files"
                ? titleOfCrumbPath(activePath ?? [ROOT_CRUMB])
                : "全部文件"}
              ”
            </small>
          </div>
        </div>
      ) : null}

      {notice ? <Toast message={notice} /> : null}

      <Modal
        open={sessionExpired}
        title="登录已过期"
        onClose={() => setSessionExpired(false)}
        width={400}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setSessionExpired(false)}>
              稍后处理
            </button>
            <button type="button" className="btn primary" onClick={() => void handleRelogin()}>
              重新登录
            </button>
          </>
        }
      >
        <div className="confirm-text">
          夸克账号的登录态已失效，请重新扫码或导入 Cookie。本地传输任务、设置与同步对会完整保留。
        </div>
      </Modal>
    </div>
  );
}

function Toast({ message }: { message: string }) {
  return <div className="toast fade-in">{message}</div>;
}

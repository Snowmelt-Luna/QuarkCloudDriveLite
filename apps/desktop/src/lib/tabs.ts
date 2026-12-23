export type TabKind =
  | "home"
  | "files"
  | "transfer"
  | "recycle"
  | "share"
  | "sync"
  | "privacy"
  | "settings";

export interface Crumb {
  fid: string;
  name: string;
}

export type FileViewMode = "details" | "list" | "tiles";
export type SortKey = "name" | "updated_at" | "kind" | "size";
export type SortDir = "asc" | "desc";
export type SearchScope = "local" | "global";
export type PaneMode = "details" | "preview";

export interface TabState {
  id: string;
  kind: TabKind;
  title: string;
  /** 仅 files 标签：从根到当前目录的面包屑 */
  path?: Crumb[];
  /** 仅 files 标签：导航历史与当前位置 */
  history?: Crumb[][];
  histIdx?: number;
  /** 仅 files 标签：视图 / 排序 / 搜索 / 面板 */
  view?: FileViewMode;
  sortKey?: SortKey;
  sortDir?: SortDir;
  search?: string;
  scope?: SearchScope;
  pane?: PaneMode;
  /** 打开文件标签时自动选中某个条目（主页最近文件跳转使用） */
  selectFid?: string;
}

export const ROOT_CRUMB: Crumb = { fid: "0", name: "全部文件" };

const TABS_KEY = "qcl-tabs-v2";

const FEATURE_TITLES: Record<Exclude<TabKind, "files" | "home">, string> = {
  transfer: "传输",
  recycle: "回收站",
  share: "分享",
  sync: "同步空间",
  privacy: "隐私空间",
  settings: "设置",
};

export function newTabId(): string {
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function titleOfPath(path: Crumb[]): string {
  const last = path[path.length - 1];
  return last ? last.name : ROOT_CRUMB.name;
}

export function makeHomeTab(): TabState {
  return { id: newTabId(), kind: "home", title: "主页" };
}

export function makeFilesTab(path?: Crumb[], selectFid?: string): TabState {
  const crumbs = path && path.length > 0 ? path : [ROOT_CRUMB];
  return {
    id: newTabId(),
    kind: "files",
    title: titleOfPath(crumbs),
    path: crumbs,
    history: [crumbs],
    histIdx: 0,
    view: "details",
    sortKey: "name",
    sortDir: "asc",
    search: "",
    scope: "local",
    selectFid,
  };
}

export function makeKindTab(kind: TabKind): TabState {
  if (kind === "home") return makeHomeTab();
  if (kind === "files") return makeFilesTab();
  return { id: newTabId(), kind, title: FEATURE_TITLES[kind], search: "" };
}

/** 对标签补全默认字段并保证标题与路径一致 */
export function normalizeTab(tab: TabState): TabState {
  if (tab.kind === "files") {
    const path = tab.path && tab.path.length > 0 ? tab.path : [ROOT_CRUMB];
    const history = tab.history && tab.history.length > 0 ? tab.history : [path];
    const histIdx = Math.min(Math.max(0, tab.histIdx ?? history.length - 1), history.length - 1);
    return {
      ...tab,
      path,
      history,
      histIdx,
      view: tab.view ?? "details",
      sortKey: tab.sortKey ?? "name",
      sortDir: tab.sortDir ?? "asc",
      search: tab.search ?? "",
      scope: tab.scope ?? "local",
      title: titleOfPath(path),
    };
  }
  const fallback =
    tab.kind === "home" ? "主页" : FEATURE_TITLES[tab.kind as Exclude<TabKind, "files" | "home">];
  return { ...tab, title: tab.title || fallback };
}

export function titleOfCrumbPath(path: Crumb[]): string {
  return titleOfPath(path);
}

const VALID_KINDS: TabKind[] = [
  "home",
  "files",
  "transfer",
  "recycle",
  "share",
  "sync",
  "privacy",
  "settings",
];

function isValidTab(value: unknown): value is TabState {
  if (!value || typeof value !== "object") return false;
  const t = value as Partial<TabState>;
  return typeof t.id === "string" && typeof t.kind === "string" && VALID_KINDS.includes(t.kind as TabKind);
}

/** 去重并补全默认字段；同 id 与重复的 home 标签只保留首个，并返回被移除 id 的映射 */
function dedupeTabs(values: unknown[]): { tabs: TabState[]; remap: Map<string, string> } {
  const seenIds = new Set<string>();
  const result: TabState[] = [];
  const remap = new Map<string, string>();
  let homeId: string | null = null;
  for (const raw of values) {
    if (!isValidTab(raw)) continue;
    const tab = normalizeTab(raw);
    if (seenIds.has(tab.id)) {
      const existing = result.find((t) => t.id === tab.id);
      if (existing) remap.set(tab.id, existing.id);
      continue;
    }
    // home 为导航单例：历史持久化产生的重复主页只保留第一个
    if (tab.kind === "home") {
      if (homeId) {
        remap.set(tab.id, homeId);
        continue;
      }
      homeId = tab.id;
    }
    seenIds.add(tab.id);
    result.push(tab);
  }
  return { tabs: result, remap };
}

export function loadTabs(): { tabs: TabState[]; activeId: string } {
  try {
    const raw = localStorage.getItem(TABS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { tabs?: unknown; activeId?: string };
      if (Array.isArray(parsed.tabs)) {
        const { tabs, remap } = dedupeTabs(parsed.tabs);
        if (tabs.length > 0) {
          let activeId = parsed.activeId;
          if (activeId && remap.has(activeId)) activeId = remap.get(activeId)!;
          if (!activeId || !tabs.some((t) => t.id === activeId)) activeId = tabs[0].id;
          return { tabs, activeId };
        }
      }
    }
  } catch {
    /* 存储损坏时回退到默认主页 */
  }
  const home = makeHomeTab();
  return { tabs: [home], activeId: home.id };
}

export function saveTabs(tabs: TabState[], activeId: string): void {
  try {
    // 只持久化必要字段，避免把运行时瞬时状态写进存储
    const slim = tabs.map((t) => normalizeTab(t));
    localStorage.setItem(TABS_KEY, JSON.stringify({ tabs: slim, activeId }));
  } catch {
    /* 忽略存储不可用 */
  }
}

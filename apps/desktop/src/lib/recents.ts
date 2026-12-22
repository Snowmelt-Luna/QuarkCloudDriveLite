import type { FileKind } from "./types";

const RECENTS_KEY = "qcl-recents";
const PINNED_KEY = "qcl-pinned";
const MAX_RECENTS = 12;

export interface RecentEntry {
  fid: string;
  file_name: string;
  dir: boolean;
  size: number;
  updated_at: number;
  kind: FileKind;
  at: number;
  /** 所在目录，用于“打开所在文件夹” */
  parentFid: string;
  parentName: string;
}

export function loadRecents(): RecentEntry[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter(
      (e): e is RecentEntry =>
        !!e && typeof e === "object" && typeof (e as RecentEntry).fid === "string",
    );
  } catch {
    return [];
  }
}

export function saveRecents(list: RecentEntry[]): void {
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(list.slice(0, MAX_RECENTS)));
  } catch {
    /* 忽略存储不可用 */
  }
}

export function addRecent(entry: RecentEntry): RecentEntry[] {
  const next = [entry, ...loadRecents().filter((e) => e.fid !== entry.fid)].slice(0, MAX_RECENTS);
  saveRecents(next);
  return next;
}

export function clearRecents(): void {
  try {
    localStorage.removeItem(RECENTS_KEY);
  } catch {
    /* 忽略存储不可用 */
  }
}

export interface PinnedFolder {
  fid: string;
  name: string;
}

export function loadPinned(): PinnedFolder[] {
  try {
    const raw = localStorage.getItem(PINNED_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter(
      (e): e is PinnedFolder =>
        !!e && typeof e === "object" && typeof (e as PinnedFolder).fid === "string",
    );
  } catch {
    return [];
  }
}

export function savePinned(list: PinnedFolder[]): void {
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify(list));
  } catch {
    /* 忽略存储不可用 */
  }
}

export function togglePinned(folder: PinnedFolder, list: PinnedFolder[]): PinnedFolder[] {
  const exists = list.some((p) => p.fid === folder.fid);
  const next = exists ? list.filter((p) => p.fid !== folder.fid) : [...list, folder];
  savePinned(next);
  return next;
}

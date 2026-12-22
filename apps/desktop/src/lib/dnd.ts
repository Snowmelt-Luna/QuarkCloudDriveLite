import type { DragEvent } from "react";

/** 内部拖拽（文件行 → 目录树 / 面包屑 / 文件夹行）使用的 MIME 类型 */
export const FIDS_MIME = "application/x-qcl-fids";

export function setDragFids(e: DragEvent, fids: string[]): void {
  e.dataTransfer.setData(FIDS_MIME, JSON.stringify(fids));
  e.dataTransfer.effectAllowed = "move";
}

export function readDragFids(e: DragEvent): string[] | null {
  try {
    const raw = e.dataTransfer.getData(FIDS_MIME);
    if (!raw) return null;
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr) || !arr.every((x) => typeof x === "string")) return null;
    return arr as string[];
  } catch {
    return null;
  }
}

export function hasDragFids(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === FIDS_MIME) return true;
  }
  return false;
}

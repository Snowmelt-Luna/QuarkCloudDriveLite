import { kindOf } from "./backend";
import type { FileKind, QuarkFileItem } from "./types";

export const PREVIEWABLE_KINDS = new Set<FileKind>(["image", "video", "audio", "pdf", "text"]);

export function isPreviewable(item: QuarkFileItem): boolean {
  return !item.dir && PREVIEWABLE_KINDS.has(kindOf(item));
}

/** “类型”列与详细信息里使用的中文类型名 */
export function fileTypeLabel(item: QuarkFileItem): string {
  if (item.dir) return "文件夹";
  switch (kindOf(item)) {
    case "image":
      return "图像";
    case "video":
      return "视频";
    case "audio":
      return "音频";
    case "pdf":
      return "PDF 文档";
    case "doc":
      return "文档";
    case "text":
      return "文本";
    case "archive":
      return "压缩包";
    default:
      return "文件";
  }
}

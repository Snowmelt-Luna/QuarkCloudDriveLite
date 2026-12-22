import type { ReactNode } from "react";
import type { FileKind } from "../../lib/types";

const PAGE_PATH =
  "M6.2 2.8h7.9l4.7 4.6V20a1.4 1.4 0 0 1-1.4 1.4H6.2A1.4 1.4 0 0 1 4.8 20V4.2a1.4 1.4 0 0 1 1.4-1.4z";

const FILE_STYLE: Record<
  Exclude<FileKind, "folder">,
  { bg: string; glyph: ReactNode }
> = {
  image: {
    bg: "#7c5ce6",
    glyph: (
      <>
        <circle cx="10" cy="12" r="1.4" fill="#fff" />
        <path d="m7.4 18 4.6-4.6 3.6 3.6 1.3-1.3 2 2" stroke="#fff" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </>
    ),
  },
  video: {
    bg: "#3b82f6",
    glyph: <path d="M9.3 10.6v6.4l5.6-3.2z" fill="#fff" />,
  },
  audio: {
    bg: "#1fa37a",
    glyph: (
      <>
        <path d="M9.5 17.6v-6l5-1.1v6" stroke="#fff" strokeWidth="1.5" fill="none" strokeLinecap="round" />
        <circle cx="8.3" cy="17.7" r="1.4" fill="#fff" />
        <circle cx="13.3" cy="16.6" r="1.4" fill="#fff" />
      </>
    ),
  },
  pdf: {
    bg: "#d94a3d",
    glyph: (
      <path d="M7.8 12.6h8.4M7.8 15.4h8.4M7.8 18.2h5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" fill="none" />
    ),
  },
  doc: {
    bg: "#2563eb",
    glyph: (
      <path d="M7.8 12.6h8.4M7.8 15.4h8.4M7.8 18.2h5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" fill="none" />
    ),
  },
  text: {
    bg: "#64748b",
    glyph: (
      <path d="M7.8 12.6h8.4M7.8 15.4h8.4M7.8 18.2h5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" fill="none" />
    ),
  },
  archive: {
    bg: "#d08a2e",
    glyph: (
      <path d="M10.6 8.6v2.1M10.6 12.5v2.1M10.6 16.4v1.9" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" fill="none" />
    ),
  },
  other: {
    bg: "#8a8f98",
    glyph: <circle cx="12" cy="15.4" r="2.1" stroke="#fff" strokeWidth="1.6" fill="none" />,
  },
};

interface Props {
  kind: FileKind;
  dir: boolean;
  size?: number;
  className?: string;
}

/** Windows 11 风格的文件/文件夹图形：黄色文件夹 + 彩色文件页 */
export default function FileGlyph({ kind, dir, size = 20, className }: Props) {
  if (dir) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        className={className}
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M3 7.1A2.1 2.1 0 0 1 5.1 5h3.5a2 2 0 0 1 1.5.7L11.4 7h7.5A2.1 2.1 0 0 1 21 9.1v8.7a2.1 2.1 0 0 1-2.1 2.1H5.1A2.1 2.1 0 0 1 3 17.8z"
          fill="#d9982f"
        />
        <path
          d="M3 9.4h18v8.4a2.1 2.1 0 0 1-2.1 2.1H5.1A2.1 2.1 0 0 1 3 17.8z"
          fill="#f7c65a"
        />
        <path d="M3 9.4h18" stroke="#ffe2a0" strokeWidth="0.8" opacity="0.7" />
      </svg>
    );
  }
  const style = FILE_STYLE[kind as Exclude<FileKind, "folder">] ?? FILE_STYLE.other;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={className}
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <path d={PAGE_PATH} fill={style.bg} />
      <path d="M14 2.8v4.6h4.8" fill="rgba(255,255,255,0.38)" />
      {style.glyph}
    </svg>
  );
}

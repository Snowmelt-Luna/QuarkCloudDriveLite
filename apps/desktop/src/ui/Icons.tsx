import type { SVGProps } from "react";

export type IconProps = SVGProps<SVGSVGElement> & { size?: number };

/** Fluent 风格线性图标：24 栅格、1.6 描边、圆端点 */
function base({ size = 16, ...props }: IconProps): SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    ...props,
  };
}

export const IconCloud = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M7.2 18.5h9.6a4.2 4.2 0 0 0 .9-8.3A6.3 6.3 0 0 0 5.6 11a3.8 3.8 0 0 0 1.6 7.5z" />
  </svg>
);
export const IconFolder = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.4a2 2 0 0 1 1.5.7l1.1 1.3h7.6A2.2 2.2 0 0 1 21 9.2v7.6a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 16.8z" />
  </svg>
);
export const IconFolderUp = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.4a2 2 0 0 1 1.5.7l1.1 1.3h7.6A2.2 2.2 0 0 1 21 9.2V12" />
    <path d="M3 7.2v9.6A2.2 2.2 0 0 0 5.2 19h8.3" />
    <path d="M17.5 21v-7" />
    <path d="m14.5 17 3-3 3 3" />
  </svg>
);
export const IconFile = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M6.5 3.5h7.2L19 8.8v10.4a1.3 1.3 0 0 1-1.3 1.3H6.5A1.3 1.3 0 0 1 5.2 19.2V4.8a1.3 1.3 0 0 1 1.3-1.3z" />
    <path d="M13.5 3.5v5.3H19" />
  </svg>
);
export const IconHome = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M3.5 10.6 12 3.8l8.5 6.8" />
    <path d="M5.5 9.5V19a1.2 1.2 0 0 0 1.2 1.2h10.6a1.2 1.2 0 0 0 1.2-1.2V9.5" />
    <path d="M9.8 20.2v-5.4h4.4v5.4" />
  </svg>
);
export const IconTransfer = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M7 4.5v14" />
    <path d="m3.6 8 3.4-3.5L10.4 8" />
    <path d="M17 19.5v-14" />
    <path d="m13.6 16 3.4 3.5 3.4-3.5" />
  </svg>
);
export const IconShare = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="6" cy="12" r="2.5" />
    <circle cx="17.5" cy="5.5" r="2.5" />
    <circle cx="17.5" cy="18.5" r="2.5" />
    <path d="m8.3 10.9 6.9-4.1" />
    <path d="m8.3 13.1 6.9 4.1" />
  </svg>
);
export const IconSync = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M19.5 12a7.5 7.5 0 0 0-13-5.1L4.5 9" />
    <path d="M4.5 4.5V9h4.5" />
    <path d="M4.5 12a7.5 7.5 0 0 0 13 5.1l2-2.1" />
    <path d="M19.5 19.5V15H15" />
  </svg>
);
export const IconLock = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="4.8" y="10.5" width="14.4" height="9.7" rx="2" />
    <path d="M8.2 10.5V7.8a3.8 3.8 0 0 1 7.6 0v2.7" />
    <path d="M12 14.2v2.3" />
  </svg>
);
export const IconShield = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 3.2 19 6v5.4c0 4.4-2.9 7.6-7 9.4-4.1-1.8-7-5-7-9.4V6z" />
    <path d="m9.2 11.8 2 2 3.6-3.8" />
  </svg>
);
export const IconSettings = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="3.1" />
    <path d="M19.2 13.6a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5v.2a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .4-1.8 1.6 1.6 0 0 0-1.5-1h-.2a2 2 0 1 1 0-4h.2a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.4-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.4h.1a1.6 1.6 0 0 0 1-1.5v-.2a2 2 0 1 1 4 0v.2a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.4l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.4 1.8v.1a1.6 1.6 0 0 0 1.5 1h.2a2 2 0 1 1 0 4h-.2a1.6 1.6 0 0 0-1.5 1z" />
  </svg>
);
export const IconSearch = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="10.8" cy="10.8" r="6.3" />
    <path d="m15.5 15.5 4.3 4.3" />
  </svg>
);
export const IconPlus = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </svg>
);
export const IconClose = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="m6.5 6.5 11 11" />
    <path d="m17.5 6.5-11 11" />
  </svg>
);
export const IconChevronLeft = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="m14.5 5.5-6.5 6.5 6.5 6.5" />
  </svg>
);
export const IconChevronRight = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />
  </svg>
);
export const IconChevronDown = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="m5.5 9.5 6.5 6.5 6.5-6.5" />
  </svg>
);
export const IconChevronUp = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="m5.5 14.5 6.5-6.5 6.5 6.5" />
  </svg>
);
export const IconArrowUp = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 19.5V5" />
    <path d="m5.8 10.8 6.2-6.3 6.2 6.3" />
  </svg>
);
export const IconArrowLeft = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M19.5 12H5" />
    <path d="m10.8 6.2-6.3 5.8 6.3 5.8" />
  </svg>
);
export const IconArrowRight = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M4.5 12H19" />
    <path d="m13.2 6.2 6.3 5.8-6.3 5.8" />
  </svg>
);
export const IconWinMinimize = (p: IconProps) => (
  <svg {...base({ strokeWidth: 1.3, ...p })}>
    <path d="M5 12h14" />
  </svg>
);
export const IconWinMaximize = (p: IconProps) => (
  <svg {...base({ strokeWidth: 1.3, ...p })}>
    <rect x="6" y="6" width="12" height="12" rx="1" />
  </svg>
);
export const IconWinRestore = (p: IconProps) => (
  <svg {...base({ strokeWidth: 1.3, ...p })}>
    <rect x="5" y="8" width="11" height="11" rx="1" />
    <path d="M8.5 8V6.2A1.2 1.2 0 0 1 9.7 5h8.1A1.2 1.2 0 0 1 19 6.2v8.1a1.2 1.2 0 0 1-1.2 1.2H16" />
  </svg>
);
export const IconMore = (p: IconProps) => (
  <svg {...base({ strokeWidth: 0, fill: "currentColor", ...p })}>
    <circle cx="5.5" cy="12" r="1.4" />
    <circle cx="12" cy="12" r="1.4" />
    <circle cx="18.5" cy="12" r="1.4" />
  </svg>
);
export const IconRefresh = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M20 11.5a8 8 0 0 0-14.4-4L4 9" />
    <path d="M4 4.5V9h4.5" />
    <path d="M4 12.5a8 8 0 0 0 14.4 4L20 15" />
    <path d="M20 19.5V15h-4.5" />
  </svg>
);
export const IconSun = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2.8v2.2M12 19v2.2M4.5 4.5l1.6 1.6M17.9 17.9l1.6 1.6M2.8 12H5M19 12h2.2M4.5 19.5l1.6-1.6M17.9 6.1l1.6-1.6" />
  </svg>
);
export const IconMoon = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M20.2 14.2A8.2 8.2 0 0 1 9.8 3.8a8.2 8.2 0 1 0 10.4 10.4z" />
  </svg>
);
export const IconLogout = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M9.5 4.5H6.2A1.7 1.7 0 0 0 4.5 6.2v11.6a1.7 1.7 0 0 0 1.7 1.7h3.3" />
    <path d="M15.5 16.5 20 12l-4.5-4.5" />
    <path d="M20 12H9.5" />
  </svg>
);
export const IconUpload = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 16V4.5" />
    <path d="m7 9.5 5-5 5 5" />
    <path d="M4.5 16.5v1.8A1.7 1.7 0 0 0 6.2 20h11.6a1.7 1.7 0 0 0 1.7-1.7v-1.8" />
  </svg>
);
export const IconDownload = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 4.5V16" />
    <path d="m7 11 5 5 5-5" />
    <path d="M4.5 16.5v1.8A1.7 1.7 0 0 0 6.2 20h11.6a1.7 1.7 0 0 0 1.7-1.7v-1.8" />
  </svg>
);
export const IconTrash = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M4.5 7h15" />
    <path d="M9.5 7V5.4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7" />
    <path d="M6.2 7l.8 11.4a1.7 1.7 0 0 0 1.7 1.6h6.6a1.7 1.7 0 0 0 1.7-1.6L17.8 7" />
    <path d="M10 11v5.2M14 11v5.2" />
  </svg>
);
export const IconRestore = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M4 9v5h5" />
    <path d="M4.7 13.5A8 8 0 1 0 7 18.3" />
    <path d="M12 8.5v4l2.8 1.6" />
  </svg>
);
export const IconPencil = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M4.5 19.5h4l10-10a2.1 2.1 0 0 0-3-3l-10 10z" />
    <path d="m13.8 8.2 3 3" />
  </svg>
);
export const IconCut = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="6.5" cy="17" r="2.7" />
    <circle cx="17.5" cy="17" r="2.7" />
    <path d="M8.3 15.2 17.5 5" />
    <path d="M15.7 15.2 6.5 5" />
  </svg>
);
export const IconCopy = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="8.5" y="8.5" width="11" height="11" rx="1.8" />
    <path d="M5.5 15.5A1.8 1.8 0 0 1 4 13.8V6a1.8 1.8 0 0 1 1.8-1.8h7.7A1.8 1.8 0 0 1 15.2 6" />
  </svg>
);
export const IconPaste = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M9 5.5H6.8A1.8 1.8 0 0 0 5 7.3v11.4a1.8 1.8 0 0 0 1.8 1.8h10.4a1.8 1.8 0 0 0 1.8-1.8V7.3a1.8 1.8 0 0 0-1.8-1.8H15" />
    <rect x="9" y="3.5" width="6" height="3.2" rx="1" />
    <path d="M9 11h6M9 14.5h4.2" />
  </svg>
);
export const IconSort = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M4 7h10M4 12h7M4 17h4" />
    <path d="M17 5.5v13" />
    <path d="m14.2 15.8 2.8 2.8 2.8-2.8" />
  </svg>
);
export const IconView = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="4" y="4.5" width="6.5" height="6.5" rx="1.3" />
    <rect x="13.5" y="4.5" width="6.5" height="6.5" rx="1.3" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.3" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.3" />
  </svg>
);
export const IconPanels = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <path d="M15 4.5v15" />
  </svg>
);
export const IconPreview = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M2.8 12S6.2 5.8 12 5.8 21.2 12 21.2 12 17.8 18.2 12 18.2 2.8 12 2.8 12z" />
    <circle cx="12" cy="12" r="2.8" />
  </svg>
);
export const IconDetails = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <path d="M3.5 9.5h17M9.5 9.5v10" />
  </svg>
);
export const IconList = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M8 6.5h11.5M8 12h11.5M8 17.5h11.5" />
    <path d="M4.6 6.5h.01M4.6 12h.01M4.6 17.5h.01" strokeWidth={2.2} />
  </svg>
);
export const IconGrid = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="4" y="4.5" width="7" height="7" rx="1.3" />
    <rect x="13" y="4.5" width="7" height="7" rx="1.3" />
    <rect x="4" y="13" width="7" height="7" rx="1.3" />
    <rect x="13" y="13" width="7" height="7" rx="1.3" />
  </svg>
);
export const IconInfo = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="8.6" />
    <path d="M12 11v5.2" />
    <path d="M12 7.8h.01" strokeWidth={2.2} />
  </svg>
);
export const IconAlert = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M10.6 4.4a1.6 1.6 0 0 1 2.8 0l7.3 13a1.6 1.6 0 0 1-1.4 2.4H4.7a1.6 1.6 0 0 1-1.4-2.4z" />
    <path d="M12 9.4v4.4" />
    <path d="M12 16.8h.01" strokeWidth={2.2} />
  </svg>
);
export const IconCheck = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="m5 12.8 4.4 4.4L19 6.8" />
  </svg>
);
export const IconMove = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.4a2 2 0 0 1 1.5.7l1.1 1.3h7.6A2.2 2.2 0 0 1 21 9.2v7.6a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 16.8z" />
    <path d="M8.8 13.2h6" />
    <path d="m12.4 10.8 2.4 2.4-2.4 2.4" />
  </svg>
);
export const IconPin = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M9 4.5h6l-.7 5 3 3.2v1.8H6.7v-1.8l3-3.2z" />
    <path d="M12 14.5v5.2" />
  </svg>
);
export const IconExternal = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M13.5 5H19v5.5" />
    <path d="M19 5 11 13" />
    <path d="M10 5.5H6.3A1.8 1.8 0 0 0 4.5 7.3v10.4a1.8 1.8 0 0 0 1.8 1.8h10.4a1.8 1.8 0 0 0 1.8-1.8V14" />
  </svg>
);
export const IconOpen = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M3.5 7.2A2.2 2.2 0 0 1 5.7 5h3.4a2 2 0 0 1 1.5.7l1.1 1.3h7.6A2.2 2.2 0 0 1 21.5 9.2l-1.4 7.5a2.2 2.2 0 0 1-2.2 1.8H5.4a2 2 0 0 1-2.2-2.7L4.5 9" />
  </svg>
);
export const IconPanelLeft = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <path d="M9 4.5v15" />
  </svg>
);
export const IconClock = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.2V12l3.2 1.9" />
  </svg>
);
export const IconStar = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="m12 3.8 2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 17.1 6.8 19.8l1-5.8-4.2-4.1 5.8-.8z" />
  </svg>
);
export const IconEye = IconPreview;

export const IconPause = (p: IconProps) => (
  <svg {...base({ strokeWidth: 0, fill: "currentColor", ...p })}>
    <rect x="7" y="5.6" width="3.4" height="12.8" rx="1.1" />
    <rect x="13.6" y="5.6" width="3.4" height="12.8" rx="1.1" />
  </svg>
);
export const IconPlay = (p: IconProps) => (
  <svg {...base({ strokeWidth: 0, fill: "currentColor", ...p })}>
    <path d="M8.2 5.4v13.2a.9.9 0 0 0 1.4.7l9.6-6.6a.9.9 0 0 0 0-1.5L9.6 4.7a.9.9 0 0 0-1.4.7z" />
  </svg>
);

export const IconMonitor = (p: IconProps) => (
  <svg {...base(p)}>
    <rect x="3.2" y="4.4" width="17.6" height="12" rx="1.8" />
    <path d="M8.5 20h7" />
    <path d="M12 16.4V20" />
  </svg>
);

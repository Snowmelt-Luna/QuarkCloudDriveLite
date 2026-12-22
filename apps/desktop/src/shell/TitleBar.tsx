import { useEffect, useState } from "react";
import type { TabState, TabKind } from "../lib/tabs";
import {
  closeWindow,
  isWindowMaximized,
  minimizeWindow,
  toggleMaximizeWindow,
  watchMaximized,
} from "../lib/window";
import {
  IconCloud,
  IconFolder,
  IconHome,
  IconLock,
  IconMoon,
  IconPlus,
  IconSettings,
  IconShare,
  IconSun,
  IconSync,
  IconTransfer,
  IconTrash,
  IconWinMaximize,
  IconWinMinimize,
  IconWinRestore,
  IconClose,
} from "../ui/Icons";
import { Menu } from "../ui/Menu";
import type { MenuEntry } from "./types";

export function tabIcon(kind: TabKind, size = 14) {
  switch (kind) {
    case "home":
      return <IconHome size={size} />;
    case "files":
      return <IconFolder size={size} />;
    case "transfer":
      return <IconTransfer size={size} />;
    case "recycle":
      return <IconTrash size={size} />;
    case "share":
      return <IconShare size={size} />;
    case "sync":
      return <IconSync size={size} />;
    case "privacy":
      return <IconLock size={size} />;
    case "settings":
      return <IconSettings size={size} />;
    default:
      return <IconFolder size={size} />;
  }
}

interface Props {
  loginMode?: boolean;
  tabs: TabState[];
  activeId: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onCloseMany: (ids: string[]) => void;
  onDuplicate: (id: string) => void;
  onNew: () => void;
  theme: "dark" | "light";
  onToggleTheme: () => void;
}

/** 自绘标题栏 + 浏览器式标签栏（Windows 11 资源管理器顶部结构） */
export default function TitleBar({
  loginMode,
  tabs,
  activeId,
  onSelect,
  onClose,
  onCloseMany,
  onDuplicate,
  onNew,
  theme,
  onToggleTheme,
}: Props) {
  const [maximized, setMaximized] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; tab: TabState } | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    (async () => {
      const ul = await watchMaximized((v) => {
        if (!disposed) setMaximized(v);
      });
      if (disposed) ul();
      else unlisten = ul;
      const v = await isWindowMaximized();
      if (!disposed) setMaximized(v);
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const onDoubleClickDrag = () => {
    void toggleMaximizeWindow();
  };

  const tabMenuItems = (tab: TabState): MenuEntry[] => {
    const idx = tabs.findIndex((t) => t.id === tab.id);
    const others = tabs.filter((t) => t.id !== tab.id).map((t) => t.id);
    const right = tabs.slice(idx + 1).map((t) => t.id);
    return [
      {
        id: "close",
        label: "关闭标签页",
        shortcut: "Ctrl+W",
        icon: <IconClose size={14} />,
        onClick: () => onClose(tab.id),
      },
      {
        id: "close-others",
        label: "关闭其他标签页",
        disabled: others.length === 0,
        onClick: () => onCloseMany(others),
      },
      {
        id: "close-right",
        label: "关闭右侧标签页",
        disabled: right.length === 0,
        onClick: () => onCloseMany(right),
      },
      { separator: true },
      {
        id: "duplicate",
        label: "复制标签页",
        onClick: () => onDuplicate(tab.id),
      },
    ];
  };

  return (
    <header
      className="titlebar"
      data-max={maximized || undefined}
      data-tauri-drag-region
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest("button, .tab")) return;
        onDoubleClickDrag();
      }}
    >
      <div className="tb-brand" data-tauri-drag-region>
        <span className="tb-logo">
          <IconCloud size={15} />
        </span>
        {loginMode ? (
          <>
            <span className="tb-brand-name">夸克网盘</span>
            <span className="brand-pill">Lite</span>
          </>
        ) : null}
      </div>

      {!loginMode ? (
        <div className="tb-tabs" role="tablist" aria-label="标签页">
          {tabs.map((tab) => {
            const active = tab.id === activeId;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                className="tb-tab"
                data-active={active || undefined}
                title={tab.title}
                onClick={() => onSelect(tab.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    onClose(tab.id);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, tab });
                }}
              >
                <span className="tb-tab-ico">{tabIcon(tab.kind, 14)}</span>
                <span className="tb-tab-title truncate">{tab.title}</span>
                <button
                  type="button"
                  className="tb-tab-close"
                  title="关闭标签页 (Ctrl+W)"
                  aria-label={`关闭 ${tab.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose(tab.id);
                  }}
                >
                  <IconClose size={10} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="tb-tab-new"
            title="新建标签页 (Ctrl+T)"
            aria-label="新建标签页"
            onClick={onNew}
          >
            <IconPlus size={14} />
          </button>
        </div>
      ) : null}

      <div className="tb-drag-fill" data-tauri-drag-region />

      <div className="tb-actions">
        <button
          type="button"
          className="win-btn theme-btn"
          title={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
          aria-label="切换主题"
          onClick={onToggleTheme}
        >
          {theme === "dark" ? <IconSun size={15} /> : <IconMoon size={15} />}
        </button>
      </div>

      <div className="tb-controls">
        <button
          type="button"
          className="win-btn"
          title="最小化"
          aria-label="最小化"
          onClick={() => void minimizeWindow()}
        >
          <IconWinMinimize size={14} />
        </button>
        <button
          type="button"
          className="win-btn"
          title={maximized ? "还原" : "最大化"}
          aria-label={maximized ? "还原窗口" : "最大化窗口"}
          onClick={() => void toggleMaximizeWindow()}
        >
          {maximized ? <IconWinRestore size={14} /> : <IconWinMaximize size={14} />}
        </button>
        <button
          type="button"
          className="win-btn close"
          title="关闭"
          aria-label="关闭窗口"
          onClick={() => void closeWindow()}
        >
          <IconClose size={13} />
        </button>
      </div>

      {menu ? (
        <Menu
          open
          x={menu.x}
          y={menu.y}
          items={tabMenuItems(menu.tab)}
          minWidth={190}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </header>
  );
}

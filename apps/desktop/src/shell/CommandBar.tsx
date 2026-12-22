import { useRef, useState } from "react";
import { IconMore } from "../ui/Icons";
import { Dropdown, Menu } from "../ui/Menu";
import type { CmdItem, CommandSet, MenuEntry } from "./types";

function toMenuEntries(items: CmdItem[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const c of items) {
    if (c.children && c.children.length > 0 && !c.onClick) {
      if (c.dividerBefore && out.length > 0) out.push({ separator: true });
      out.push(...c.children);
      continue;
    }
    if (c.dividerBefore && out.length > 0) out.push({ separator: true });
    out.push({
      id: c.id,
      label: c.label,
      icon: c.icon,
      shortcut: c.shortcut,
      disabled: c.disabled,
      danger: c.danger,
      onClick: c.onClick,
    });
  }
  return out;
}

/** 单层上下文敏感命令栏：放不下的命令进入右侧「…」更多菜单 */
export default function CommandBar({ commands }: { commands: CommandSet | null }) {
  const [morePos, setMorePos] = useState<{ x: number; y: number } | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const main = commands?.main ?? [];
  const more = commands?.more ?? [];

  const openMore = () => {
    if (morePos) {
      setMorePos(null);
      return;
    }
    const r = moreRef.current?.getBoundingClientRect();
    if (!r) return;
    setMorePos({ x: Math.max(8, r.right - 224), y: r.bottom + 4 });
  };

  return (
    <div className="commandbar" role="toolbar" aria-label="命令栏">
      <div className="cmd-main">
        {main.map((item) => {
          const cls = `cmd-btn${item.primary ? " primary" : ""}${item.danger ? " danger" : ""}`;
          return (
            <span className="cmd-wrap" key={item.id}>
              {item.dividerBefore ? <span className="cmd-sep" aria-hidden="true" /> : null}
              {item.children ? (
                <Dropdown
                  variant="cmd"
                  className={cls}
                  label={item.label}
                  icon={item.icon}
                  items={item.children}
                  title={item.title ?? item.label}
                  minWidth={200}
                  disabled={item.disabled}
                />
              ) : (
                <button
                  type="button"
                  className={cls}
                  title={item.title ?? item.label}
                  disabled={item.disabled}
                  onClick={item.onClick}
                >
                  {item.icon ? <span className="cmd-ico">{item.icon}</span> : null}
                  <span className="cmd-label">{item.label}</span>
                </button>
              )}
            </span>
          );
        })}
      </div>
      <div className="cmd-spacer" />
      {more.length > 0 ? (
        <button
          ref={moreRef}
          type="button"
          className="cmd-btn cmd-more"
          title="更多命令"
          aria-label="更多命令"
          aria-haspopup="menu"
          data-open={morePos ? true : undefined}
          onClick={openMore}
        >
          <IconMore size={16} />
        </button>
      ) : null}
      {morePos ? (
        <Menu
          open
          x={morePos.x}
          y={morePos.y}
          items={toMenuEntries(more)}
          minWidth={224}
          onClose={() => setMorePos(null)}
        />
      ) : null}
    </div>
  );
}

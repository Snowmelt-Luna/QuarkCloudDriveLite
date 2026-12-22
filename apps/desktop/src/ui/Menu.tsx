import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { MenuEntry } from "../shell/types";
import { IconCheck, IconChevronDown } from "./Icons";

interface MenuProps {
  open: boolean;
  x: number;
  y: number;
  items: MenuEntry[];
  header?: ReactNode;
  minWidth?: number;
  onClose: () => void;
}

/** 浮层菜单：自动避开视口边缘；点击外部 / Esc / 另一处右键关闭 */
export function Menu({ open, x, y, items, header, minWidth = 200, onClose }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  useLayoutEffect(() => {
    if (!open) return;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let nx = x;
    let ny = y;
    if (nx + rect.width > vw - 8) nx = Math.max(8, vw - rect.width - 8);
    if (ny + rect.height > vh - 8) ny = Math.max(8, vh - rect.height - 8);
    setPos((prev) => (prev.x === nx && prev.y === ny ? prev : { x: nx, y: ny }));
  }, [open, x, y, items, header]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onCtx = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("contextmenu", onCtx, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("contextmenu", onCtx, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={ref}
      className="menu fade-in"
      role="menu"
      style={{ left: pos.x, top: pos.y, minWidth }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {header ? <div className="menu-header">{header}</div> : null}
      {items.map((it, index) =>
        it.separator ? (
          <div key={`sep-${index}`} className="menu-sep" role="separator" />
        ) : (
          <button
            key={it.id ?? `${index}-${it.label ?? ""}`}
            type="button"
            role="menuitem"
            className="menu-item"
            data-danger={it.danger || undefined}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onClick?.();
            }}
          >
            <span className="menu-icon">{it.checked ? <IconCheck size={14} /> : (it.icon ?? null)}</span>
            <span className="menu-label">{it.label}</span>
            {it.checked ? <span className="menu-check-dot" /> : null}
            {it.shortcut ? <span className="menu-shortcut">{it.shortcut}</span> : null}
          </button>
        ),
      )}
    </div>
  );
}

interface DropdownProps {
  label?: string;
  icon?: ReactNode;
  items: MenuEntry[];
  header?: ReactNode;
  /** 按钮样式：命令栏按钮 / 普通按钮 / 立即执行 */
  variant?: "cmd" | "btn" | "btn-primary" | "btn-sm" | "scope" | "icon";
  className?: string;
  title?: string;
  minWidth?: number;
  align?: "start" | "end";
  chevron?: boolean;
  disabled?: boolean;
}

/** 按钮 + 下拉菜单组合 */
export function Dropdown({
  label,
  icon,
  items,
  header,
  variant = "cmd",
  className,
  title,
  minWidth = 208,
  align = "start",
  chevron = true,
  disabled,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);

  const toggle = () => {
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      const x = align === "end" ? Math.max(8, r.right - minWidth) : r.left;
      setPos({ x, y: r.bottom + 4 });
    }
    setOpen((v) => !v);
  };

  const cls =
    className ??
    (variant === "scope"
      ? "scope-btn"
      : variant === "icon"
        ? "icon-btn"
        : variant === "btn" || variant === "btn-primary" || variant === "btn-sm"
          ? `btn ${variant === "btn-primary" ? "primary" : variant === "btn-sm" ? "sm" : ""}`.trim()
          : "cmd-btn");

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={cls}
        title={title}
        disabled={disabled}
        data-open={open || undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
      >
        {variant === "cmd" && icon ? <span className="cmd-ico">{icon}</span> : null}
        {variant !== "cmd" && variant !== "scope" && icon ? icon : null}
        {variant === "scope" ? (icon ?? null) : null}
        {label ? <span className={variant === "cmd" ? "cmd-label" : undefined}>{label}</span> : null}
        {chevron ? <IconChevronDown size={12} className="dropdown-chevron" /> : null}
      </button>
      <Menu
        open={open}
        x={pos.x}
        y={pos.y}
        items={items}
        header={header}
        minWidth={minWidth}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

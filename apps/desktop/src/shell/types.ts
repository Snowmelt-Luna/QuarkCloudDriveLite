import type { ReactNode } from "react";
import type { FileViewMode } from "../lib/tabs";

/** 菜单项（下拉菜单与右键菜单共用） */
export interface MenuEntry {
  id?: string;
  label?: string;
  icon?: ReactNode;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
  separator?: boolean;
  onClick?: () => void;
}

/** 命令栏按钮定义 */
export interface CmdItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
  dividerBefore?: boolean;
  /** 有 children 时渲染为下拉按钮 */
  children?: MenuEntry[];
  /** 主操作按钮（强调色） */
  primary?: boolean;
  title?: string;
  shortcut?: string;
}

export interface CommandSet {
  main: CmdItem[];
  /** 收起进「…」更多菜单的命令 */
  more?: CmdItem[];
}

export type StatusPayload =
  | {
      kind: "files";
      total: number;
      selected: number;
      loading: boolean;
      view: FileViewMode;
      searching: boolean;
    }
  | { kind: "text"; text: string };

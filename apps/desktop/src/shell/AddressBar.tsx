import { Fragment, type DragEvent, type RefObject } from "react";
import type { SearchScope, TabState } from "../lib/tabs";
import { hasDragFids, readDragFids } from "../lib/dnd";
import {
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconClose,
  IconSearch,
} from "../ui/Icons";
import { Dropdown } from "../ui/Menu";
import { tabIcon } from "./TitleBar";

const SEARCHABLE = new Set(["files", "transfer", "recycle", "share", "sync", "privacy"]);

const PLACEHOLDER: Record<string, string> = {
  transfer: "搜索任务文件名",
  recycle: "搜索回收站条目",
  share: "搜索我的分享",
  sync: "搜索同步对",
  privacy: "搜索隐私文件",
};

interface Props {
  tab: TabState;
  canBack: boolean;
  canFwd: boolean;
  canUp: boolean;
  onBack: () => void;
  onForward: () => void;
  onUp: () => void;
  onCrumb: (index: number) => void;
  onCrumbDrop: (index: number, fids: string[], copy: boolean) => void;
  onPatch: (patch: Partial<TabState>) => void;
  onChangeScope: (scope: SearchScope) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  addressRef?: RefObject<HTMLDivElement | null>;
}

/** 地址栏：导航按钮 + 面包屑（或页面标题）+ 搜索框（带范围切换） */
export default function AddressBar({
  tab,
  canBack,
  canFwd,
  canUp,
  onBack,
  onForward,
  onUp,
  onCrumb,
  onCrumbDrop,
  onPatch,
  onChangeScope,
  searchRef,
  addressRef,
}: Props) {
  const isFiles = tab.kind === "files";
  const path = tab.path ?? [];
  const scope: SearchScope = tab.scope ?? "local";
  const showSearch = SEARCHABLE.has(tab.kind);
  const currentName = path[path.length - 1]?.name ?? "全部文件";
  const placeholder = isFiles
    ? scope === "global"
      ? "搜索全部文件"
      : `搜索 ${currentName}`
    : (PLACEHOLDER[tab.kind] ?? "搜索");
  const query = tab.search ?? "";

  const crumbDragOver = (e: DragEvent<HTMLButtonElement>) => {
    if (hasDragFids(e)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    }
  };

  const crumbDrop = (e: DragEvent<HTMLButtonElement>, index: number) => {
    if (index >= path.length - 1) return;
    const fids = readDragFids(e);
    if (!fids || fids.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    onCrumbDrop(index, fids, e.ctrlKey);
  };

  return (
    <div className="addressbar">
      <div className="addr-nav">
        <button
          type="button"
          className="icon-btn sm"
          title="后退 (Alt+←)"
          aria-label="后退"
          disabled={!canBack}
          onClick={onBack}
        >
          <IconArrowLeft size={15} />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          title="前进 (Alt+→)"
          aria-label="前进"
          disabled={!canFwd}
          onClick={onForward}
        >
          <IconArrowRight size={15} />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          title="上移到上一级 (Alt+↑)"
          aria-label="上一级"
          disabled={!canUp}
          onClick={onUp}
        >
          <IconArrowUp size={15} />
        </button>
      </div>

      <div className="addr-box" data-files={isFiles || undefined} tabIndex={-1} ref={addressRef}>
        {isFiles ? (
          <nav className="crumbs" aria-label="当前位置">
            {path.map((c, i) => {
              const current = i === path.length - 1;
              return (
                <Fragment key={`${c.fid}-${i}`}>
                  {i > 0 ? (
                    <span className="crumb-sep" aria-hidden="true">
                      <span className="crumb-sep-glyph">›</span>
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="crumb"
                    data-current={current || undefined}
                    title={current ? c.name : `转到 ${c.name}`}
                    draggable={false}
                    onClick={() => onCrumb(i)}
                    onDragOver={crumbDragOver}
                    onDrop={(e) => crumbDrop(e, i)}
                  >
                    {c.name}
                  </button>
                </Fragment>
              );
            })}
          </nav>
        ) : (
          <div className="addr-title">
            <span className="addr-title-ico">{tabIcon(tab.kind, 14)}</span>
            <span className="truncate">{tab.title}</span>
          </div>
        )}
      </div>

      {showSearch ? (
        <div className="addr-search" data-global={isFiles && scope === "global" ? true : undefined}>
          {isFiles ? (
            <Dropdown
              variant="scope"
              label={scope === "global" ? "全盘" : "当前目录"}
              title="搜索范围"
              minWidth={172}
              align="start"
              items={[
                {
                  id: "local",
                  label: "搜索当前目录",
                  checked: scope === "local",
                  onClick: () => onChangeScope("local"),
                },
                {
                  id: "global",
                  label: "搜索全部文件",
                  checked: scope === "global",
                  onClick: () => onChangeScope("global"),
                },
              ]}
            />
          ) : null}
          <IconSearch size={14} className="addr-search-ico" />
          <input
            ref={searchRef}
            className="addr-search-input"
            type="text"
            spellCheck={false}
            placeholder={placeholder}
            value={query}
            onChange={(e) => onPatch({ search: e.target.value })}
          />
          {query ? (
            <button
              type="button"
              className="addr-search-clear"
              title="清除搜索"
              aria-label="清除搜索"
              onClick={() => onPatch({ search: "" })}
            >
              <IconClose size={10} />
            </button>
          ) : null}
        </div>
      ) : (
        <div className="addr-spacer" />
      )}
    </div>
  );
}

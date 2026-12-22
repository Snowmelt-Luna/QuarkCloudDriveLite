import type { TabState } from "../lib/tabs";
import type { TransferTask } from "../lib/types";
import { IconDetails, IconGrid, IconList, IconTransfer } from "../ui/Icons";
import type { StatusPayload } from "./types";

interface Props {
  tab: TabState;
  status: StatusPayload | null;
  tasks: TransferTask[];
  onPatch: (patch: Partial<TabState>) => void;
  onOpenTransfer: () => void;
}

/** 底部状态栏：项数与选中数（左侧）+ 视图切换 + 传输指示（右侧） */
export default function StatusBar({ tab, status, tasks, onPatch, onOpenTransfer }: Props) {
  const activeUp = tasks.filter(
    (t) => t.kind === "upload" && (t.state === "running" || t.state === "queued"),
  ).length;
  const activeDown = tasks.filter(
    (t) => t.kind === "download" && (t.state === "running" || t.state === "queued"),
  ).length;

  let left = "";
  if (tab.kind === "files" && status?.kind === "files") {
    const parts: string[] = [];
    parts.push(status.searching ? `${status.total} 个结果` : `${status.total} 项`);
    if (status.selected > 0) parts.push(`已选 ${status.selected} 项`);
    if (status.loading) parts.push("正在加载…");
    left = parts.join(" · ");
  } else if (status?.kind === "text") {
    left = status.text;
  }

  const view = tab.view ?? "details";
  const viewButtons = [
    { id: "details" as const, icon: <IconDetails size={15} />, title: "详细信息" },
    { id: "list" as const, icon: <IconList size={15} />, title: "列表" },
    { id: "tiles" as const, icon: <IconGrid size={15} />, title: "平铺" },
  ];

  return (
    <footer className="statusbar">
      <div className="sb-left truncate">{left}</div>
      <div className="sb-right">
        {tab.kind === "files" ? (
          <div className="sb-views" role="group" aria-label="视图">
            {viewButtons.map((b) => (
              <button
                key={b.id}
                type="button"
                className="icon-btn sm"
                title={b.title}
                aria-label={b.title}
                data-active={view === b.id || undefined}
                onClick={() => onPatch({ view: b.id })}
              >
                {b.icon}
              </button>
            ))}
          </div>
        ) : null}
        {activeUp + activeDown > 0 ? (
          <button
            type="button"
            className="sb-transfer"
            title="打开传输中心"
            onClick={onOpenTransfer}
          >
            <IconTransfer size={13} />
            <span className="tabular">
              {activeDown > 0 ? `↓ ${activeDown}` : ""}
              {activeDown > 0 && activeUp > 0 ? "  " : ""}
              {activeUp > 0 ? `↑ ${activeUp}` : ""}
            </span>
          </button>
        ) : null}
      </div>
    </footer>
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { fileTypeLabel } from "../../lib/fileType";
import { formatBytes, formatDate } from "../../lib/format";
import { clearRecents, loadPinned, loadRecents, type PinnedFolder, type RecentEntry } from "../../lib/recents";
import { ROOT_CRUMB, type Crumb, type TabState } from "../../lib/tabs";
import type { CommandSet, StatusPayload } from "../../shell/types";
import {
  IconClock,
  IconFolder,
  IconFolderUp,
  IconHome,
  IconRefresh,
  IconSearch,
  IconUpload,
  IconClose,
} from "../../ui/Icons";
import { EmptyState } from "../../ui/misc";
import FileGlyph from "../files/FileIcon";

interface Props {
  tab: TabState;
  active: boolean;
  nickname: string;
  refreshKey: number;
  setCommands: (c: CommandSet | null) => void;
  setStatus: (s: StatusPayload | null) => void;
  uploadFiles: () => void;
  uploadFolder: () => void;
  openFolder: (path: Crumb[]) => void;
  openRecent: (entry: RecentEntry) => void;
  focusGlobalSearch: () => void;
}

/** 主页：快速访问 + 最近文件 + 快捷操作（Explorer Home 的云盘化） */
export default function HomeView({
  active,
  nickname,
  refreshKey,
  setCommands,
  setStatus,
  uploadFiles,
  uploadFolder,
  openFolder,
  openRecent,
  focusGlobalSearch,
}: Props) {
  const [recents, setRecents] = useState<RecentEntry[]>([]);
  const [pinned, setPinned] = useState<PinnedFolder[]>([]);
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => {
    setRecents(loadRecents());
    setPinned(loadPinned());
  }, []);

  useEffect(() => {
    if (active) reload();
  }, [active, refreshKey, tick, reload]);

  const clearAll = () => {
    clearRecents();
    setRecents([]);
  };

  const cmdSet = useMemo<CommandSet>(
    () => ({
      main: [
        {
          id: "upload-files",
          label: "上传文件",
          icon: <IconUpload size={15} />,
          primary: true,
          onClick: uploadFiles,
        },
        {
          id: "upload-folder",
          label: "上传文件夹",
          icon: <IconFolderUp size={15} />,
          onClick: uploadFolder,
        },
        {
          id: "search",
          label: "全盘搜索",
          icon: <IconSearch size={15} />,
          dividerBefore: true,
          onClick: focusGlobalSearch,
        },
      ],
      more: [
        {
          id: "refresh",
          label: "刷新",
          icon: <IconRefresh size={15} />,
          onClick: () => setTick((v) => v + 1),
        },
      ],
    }),
    [uploadFiles, uploadFolder, focusGlobalSearch],
  );

  useEffect(() => {
    if (!active) return;
    setCommands(cmdSet);
    return () => setCommands(null);
  }, [active, cmdSet, setCommands]);

  useEffect(() => {
    if (!active) return;
    setStatus({ kind: "text", text: "主页 · 快速访问与最近文件" });
    return () => setStatus(null);
  }, [active, setStatus]);

  const openPinned = (folder: PinnedFolder) => {
    openFolder(folder.fid === "0" ? [ROOT_CRUMB] : [ROOT_CRUMB, { fid: folder.fid, name: folder.name }]);
  };

  return (
    <div className="home-view">
      <div className="home-inner">
        <section className="home-hero">
          <div className="home-hero-text">
            <h1>
              <IconHome size={18} />
              <span>欢迎回来，{nickname}</span>
            </h1>
            <p>只保留核心的存储与传输：文件、上传下载、回收站、分享、同步与隐私空间。</p>
          </div>
          <div className="home-hero-actions">
            <button type="button" className="btn primary" onClick={uploadFiles}>
              <IconUpload size={14} />
              上传文件
            </button>
            <button type="button" className="btn" onClick={uploadFolder}>
              <IconFolderUp size={14} />
              上传文件夹
            </button>
            <button type="button" className="btn" onClick={focusGlobalSearch}>
              <IconSearch size={14} />
              全盘搜索
            </button>
          </div>
        </section>

        <section className="home-section">
          <div className="home-section-head">
            <h2>
              <IconFolder size={15} className="home-section-ico" />
              快速访问
            </h2>
            <span className="home-section-hint">在左侧目录树右键文件夹可固定到这里</span>
          </div>
          {pinned.length === 0 ? (
            <div className="home-pin-empty">还没有固定的文件夹</div>
          ) : (
            <div className="home-quick-grid">
              {pinned.map((p) => (
                <button
                  key={p.fid}
                  type="button"
                  className="home-quick-card"
                  title={p.name}
                  onClick={() => openPinned(p)}
                >
                  <FileGlyph kind="folder" dir size={32} />
                  <span className="home-quick-name truncate">{p.name}</span>
                  <span className="home-quick-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="home-section">
          <div className="home-section-head">
            <h2>
              <IconClock size={15} className="home-section-ico" />
              最近文件
              {recents.length > 0 ? <span className="home-section-count">{recents.length}</span> : null}
            </h2>
            {recents.length > 0 ? (
              <button type="button" className="btn sm ghost home-clear" onClick={clearAll}>
                <IconClose size={12} />
                清除记录
              </button>
            ) : null}
          </div>
          {recents.length === 0 ? (
            <EmptyState
              icon={<IconClock size={22} />}
              title="还没有最近文件"
              desc="在文件中预览或下载过的文件会记录在这里，方便快速回到所在位置"
            />
          ) : (
            <div className="home-recent-grid">
              {recents.map((r) => (
                <button
                  key={r.fid}
                  type="button"
                  className="home-recent-card"
                  title={`${r.file_name}\n${fileTypeLabel({
                    fid: r.fid,
                    file_name: r.file_name,
                    dir: r.dir,
                    size: r.size,
                    updated_at: r.updated_at,
                  })}\n所在位置：${r.parentName}`}
                  onClick={() => openRecent(r)}
                >
                  <FileGlyph kind={r.kind} dir={r.dir} size={34} />
                  <span className="home-recent-info">
                    <span className="home-recent-name truncate">{r.file_name}</span>
                    <span className="home-recent-meta truncate">
                      {r.dir ? "文件夹" : formatBytes(r.size)} · {r.parentName} · {formatDate(Math.floor(r.at / 1000))}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <footer className="home-tips">
          <span><kbd>Ctrl</kbd>+<kbd>T</kbd> 新建标签</span>
          <span><kbd>Ctrl</kbd>+<kbd>L</kbd> 地址栏</span>
          <span><kbd>Ctrl</kbd>+<kbd>F</kbd> 搜索</span>
          <span><kbd>F2</kbd> 重命名</span>
          <span><kbd>Delete</kbd> 移入回收站</span>
          <span><kbd>Alt</kbd>+<kbd>↑</kbd> 上一级</span>
          <span><kbd>Alt</kbd>+<kbd>P</kbd> 预览</span>
        </footer>
      </div>
    </div>
  );
}

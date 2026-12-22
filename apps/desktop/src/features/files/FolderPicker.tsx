import { Fragment, useEffect, useRef, useState } from "react";
import { listFiles } from "../../lib/backend";
import { ROOT_CRUMB, type Crumb } from "../../lib/tabs";
import { IconChevronRight, IconFolder } from "../../ui/Icons";
import { Modal } from "../../ui/Dialog";
import { EmptyState, ErrorBanner, Spinner } from "../../ui/misc";

interface Props {
  open: boolean;
  mode: "move" | "copy";
  count: number;
  excludeFids: string[];
  busy?: boolean;
  onPick: (toFid: string) => void;
  onClose: () => void;
}

/** 选择目标文件夹（移动到 / 复制到）：只列出文件夹，禁止选自身 */
export default function FolderPicker({
  open,
  mode,
  count,
  excludeFids,
  busy,
  onPick,
  onClose,
}: Props) {
  const [path, setPath] = useState<Crumb[]>([ROOT_CRUMB]);
  const [folders, setFolders] = useState<Crumb[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const fid = path[path.length - 1]?.fid ?? "0";
  const excluded = excludeFids.includes(fid);

  useEffect(() => {
    if (open) {
      setPath([ROOT_CRUMB]);
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const page = await listFiles(fid, 1, 200);
        if (seq !== seqRef.current) return;
        const dirs = page.items
          .filter((i) => i.dir && !excludeFids.includes(i.fid))
          .map((i) => ({ fid: i.fid, name: i.file_name }));
        setFolders(dirs);
      } catch (e) {
        if (seq === seqRef.current) {
          setFolders([]);
          setError(String(e));
        }
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fid]);

  const enter = (folder: Crumb) => {
    if (excludeFids.includes(folder.fid)) return;
    setPath((prev) => [...prev, folder]);
  };

  const title = mode === "move" ? `移动 ${count} 项到` : `复制 ${count} 项到`;

  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      dismissable={!busy}
      width={480}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy || excluded || loading}
            title={excluded ? "不能选择正在操作的项目自身" : undefined}
            onClick={() => onPick(fid)}
          >
            {busy ? "处理中…" : mode === "move" ? "移动到此处" : "复制到此处"}
          </button>
        </>
      }
    >
      <div className="picker">
        <div className="picker-path">
          {path.map((c, i) => (
            <Fragment key={`${c.fid}-${i}`}>
              {i > 0 ? (
                <span className="picker-sep">
                  <IconChevronRight size={11} />
                </span>
              ) : null}
              <button
                type="button"
                className="picker-crumb"
                data-current={i === path.length - 1 || undefined}
                onClick={() => setPath(path.slice(0, i + 1))}
              >
                {c.name}
              </button>
            </Fragment>
          ))}
        </div>
        <div className="picker-list">
          {error ? <ErrorBanner message={`读取目录失败：${error}`} /> : null}
          {loading ? (
            <div className="picker-loading">
              <Spinner size={16} />
              <span>正在读取文件夹…</span>
            </div>
          ) : folders.length === 0 ? (
            <EmptyState icon={<IconFolder size={22} />} title="没有子文件夹" desc="可以直接选择当前文件夹" />
          ) : (
            folders.map((folder) => (
              <button
                key={folder.fid}
                type="button"
                className="picker-row"
                title={`进入 ${folder.name}`}
                onClick={() => enter(folder)}
                onDoubleClick={() => enter(folder)}
              >
                <IconFolder size={16} className="nav-folder" />
                <span className="truncate">{folder.name}</span>
                <IconChevronRight size={12} className="picker-row-arrow" />
              </button>
            ))
          )}
        </div>
        {excluded ? (
          <div className="picker-warn">当前位置包含正在操作的项目，请进入其他文件夹后再选择。</div>
        ) : null}
      </div>
    </Modal>
  );
}

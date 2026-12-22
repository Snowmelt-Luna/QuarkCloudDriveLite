import { useEffect, useState } from "react";
import { kindOf, previewBlob } from "../../lib/backend";
import { isPreviewable } from "../../lib/fileType";
import { formatBytes } from "../../lib/format";
import type { QuarkFileItem } from "../../lib/types";
import { IconClose, IconDownload, IconFile } from "../../ui/Icons";
import { Spinner } from "../../ui/misc";

interface Props {
  file: QuarkFileItem | null;
  multiple: boolean;
  onClose: () => void;
  onDownload: (item: QuarkFileItem) => void;
}

function decodeBase64Text(b64: string): string {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return "";
  }
}

/** 右侧预览窗格：读取云端内容（≤12MB）在前端渲染 图片/视频/音频/PDF/文本 */
export default function PreviewPane({ file, multiple, onClose, onDownload }: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    setDataUrl(null);
    setText(null);
    setTruncated(false);
    setError(null);
    if (!file || !isPreviewable(file)) return;
    let alive = true;
    setLoading(true);
    (async () => {
      try {
        const blob = await previewBlob(file.fid);
        if (!alive) return;
        const raw = `data:${blob.mime || "application/octet-stream"};base64,${blob.base64}`;
        if (kindOf(file) === "text") {
          setText(decodeBase64Text(blob.base64));
        } else {
          setDataUrl(raw);
        }
        setTruncated(blob.truncated);
      } catch (e) {
        if (alive) setError(String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [file]);

  const kind = file && !file.dir ? kindOf(file) : null;

  return (
    <aside className="side-pane preview-pane" aria-label="预览">
      <div className="side-pane-head">
        <span className="truncate" title={file?.file_name}>
          {file ? file.file_name : "预览"}
        </span>
        <div className="side-pane-head-actions">
          {file && !file.dir ? (
            <button
              type="button"
              className="icon-btn sm"
              title="下载到本地"
              onClick={() => onDownload(file)}
            >
              <IconDownload size={14} />
            </button>
          ) : null}
          <button type="button" className="icon-btn sm" title="关闭 (Alt+P)" onClick={onClose}>
            <IconClose size={13} />
          </button>
        </div>
      </div>
      <div className="preview-body">
        {multiple ? (
          <PaneHint title="已选择多个项目" desc="选择单个文件以预览内容" icon={<IconFile size={26} />} />
        ) : !file ? (
          <PaneHint title="未选择文件" desc="在文件区双击或将文件选中后在此预览" icon={<IconFile size={26} />} />
        ) : file.dir ? (
          <PaneHint title="文件夹无法预览" desc="双击打开文件夹查看其中的内容" icon={<IconFile size={26} />} />
        ) : !isPreviewable(file) ? (
          <PaneHint
            title="该类型暂不支持在线预览"
            desc="支持图片、音视频、PDF 与文本 / 代码文件；Office 文档与压缩包请下载到本地后打开。"
            icon={<IconFile size={26} />}
            action={
              <button type="button" className="btn sm primary" onClick={() => onDownload(file)}>
                <IconDownload size={13} />
                下载文件
              </button>
            }
          />
        ) : loading ? (
          <div className="preview-loading">
            <Spinner size={18} />
            <span>正在加载预览内容…</span>
          </div>
        ) : error ? (
          <PaneHint
            title="无法预览"
            desc={error}
            icon={<IconFile size={26} />}
            action={
              <button type="button" className="btn sm" onClick={() => onDownload(file)}>
                <IconDownload size={13} />
                下载后本地打开
              </button>
            }
          />
        ) : kind === "image" && dataUrl ? (
          <div className="preview-media">
            <img src={dataUrl} alt={file.file_name} />
            <div className="preview-caption">{formatBytes(file.size)}</div>
          </div>
        ) : kind === "video" && dataUrl ? (
          <div className="preview-media">
            <video controls autoPlay src={dataUrl} />
            {truncated ? <TruncatedHint /> : null}
          </div>
        ) : kind === "audio" && dataUrl ? (
          <div className="preview-audio">
            <div className="preview-audio-name">{file.file_name}</div>
            <audio controls src={dataUrl} />
            {truncated ? <TruncatedHint /> : null}
          </div>
        ) : kind === "pdf" && dataUrl ? (
          <iframe className="preview-pdf" title={file.file_name} src={dataUrl} />
        ) : kind === "text" && text !== null ? (
          <>
            <pre className="preview-text">{text}</pre>
            {truncated ? <TruncatedHint /> : null}
          </>
        ) : (
          <PaneHint title="暂无可显示的内容" icon={<IconFile size={26} />} />
        )}
      </div>
    </aside>
  );
}

function PaneHint({
  icon,
  title,
  desc,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  desc?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="preview-hint">
      <div className="preview-hint-icon">{icon}</div>
      <div className="preview-hint-title">{title}</div>
      {desc ? <div className="preview-hint-desc">{desc}</div> : null}
      {action ? <div className="preview-hint-action">{action}</div> : null}
    </div>
  );
}

function TruncatedHint() {
  return (
    <div className="preview-truncated">
      文件超出在线预览上限（12 MB），仅加载了前一部分内容，完整内容请下载到本地打开。
    </div>
  );
}

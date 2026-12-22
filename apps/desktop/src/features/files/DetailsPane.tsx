import { kindOf } from "../../lib/backend";
import { isPreviewable, fileTypeLabel } from "../../lib/fileType";
import { formatBytes, formatDate } from "../../lib/format";
import type { QuarkFileItem } from "../../lib/types";
import { IconClose, IconDownload, IconPencil } from "../../ui/Icons";
import FileGlyph from "./FileIcon";

interface Props {
  item: QuarkFileItem | null;
  selectedCount: number;
  selectedSize: number;
  location: string;
  onClose: () => void;
  onDownload: (item: QuarkFileItem) => void;
  onRename: (item: QuarkFileItem) => void;
}

/** 右侧详细信息窗格：单选展示属性与操作，多选展示汇总 */
export default function DetailsPane({
  item,
  selectedCount,
  selectedSize,
  location,
  onClose,
  onDownload,
  onRename,
}: Props) {
  return (
    <aside className="side-pane details-pane" aria-label="详细信息">
      <div className="side-pane-head">
        <span>详细信息</span>
        <button type="button" className="icon-btn sm" title="关闭 (Alt+Shift+P)" onClick={onClose}>
          <IconClose size={13} />
        </button>
      </div>
      <div className="side-pane-body">
        {selectedCount === 0 || !item ? (
          <div className="side-pane-empty">
            {selectedCount > 1
              ? `已选择 ${selectedCount} 项，共 ${formatBytes(selectedSize)}`
              : "选择一个项目以查看详细信息"}
          </div>
        ) : (
          <>
            <div className="details-hero">
              <FileGlyph
                kind={kindOf(item)}
                dir={item.dir}
                size={52}
                className="details-hero-glyph"
              />
              <div className="details-hero-name" title={item.file_name}>
                {item.file_name}
              </div>
              <div className="details-hero-actions">
                {!item.dir ? (
                  <button type="button" className="btn sm" onClick={() => onDownload(item)}>
                    <IconDownload size={13} />
                    下载
                  </button>
                ) : null}
                <button type="button" className="btn sm" onClick={() => onRename(item)}>
                  <IconPencil size={13} />
                  重命名
                </button>
              </div>
            </div>
            <dl className="details-list">
              <InfoRow label="类型" value={fileTypeLabel(item)} />
              {!item.dir ? <InfoRow label="大小" value={formatBytes(item.size)} /> : null}
              <InfoRow label="位置" value={location} />
              {item.updated_at ? <InfoRow label="修改时间" value={formatDate(item.updated_at)} /> : null}
              {item.created_at ? <InfoRow label="创建时间" value={formatDate(item.created_at)} /> : null}
              {!item.dir && isPreviewable(item) ? <InfoRow label="在线预览" value="支持" /> : null}
              <InfoRow label="文件 ID" value={item.fid} mono copyable />
              {item.md5 ? <InfoRow label="MD5" value={item.md5} mono copyable /> : null}
              {item.sha1 ? <InfoRow label="SHA1" value={item.sha1} mono copyable /> : null}
              {item.dir && item.include_items ? (
                <InfoRow label="包含项目" value={`${item.include_items} 项`} />
              ) : null}
            </dl>
          </>
        )}
      </div>
    </aside>
  );
}

function InfoRow({
  label,
  value,
  mono,
  copyable,
}: {
  label: string;
  value: string;
  mono?: boolean;
  copyable?: boolean;
}) {
  return (
    <div className="details-row">
      <dt>{label}</dt>
      <dd className={mono ? "mono" : undefined} title={value}>
        <span className="details-row-value">{value}</span>
        {copyable ? (
          <button
            type="button"
            className="details-copy"
            title="复制"
            onClick={() => {
              void navigator.clipboard?.writeText(value).catch(() => undefined);
            }}
          >
            复制
          </button>
        ) : null}
      </dd>
    </div>
  );
}

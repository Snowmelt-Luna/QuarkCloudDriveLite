import { useEffect, useRef, type ReactNode } from "react";
import { IconClose } from "./Icons";

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  /** 点击遮罩是否可关闭（busy 时通常禁掉） */
  dismissable?: boolean;
}

/** 通用模态卡片（Fluent 对话框：smoke 遮罩 + 圆角 8 + elevation 28） */
export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  width = 440,
  dismissable = true,
}: ModalProps) {
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (dismissable) onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, dismissable, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop fade-in"
      onMouseDown={(e) => {
        if (dismissable && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={cardRef}
        className="modal-card pop-in"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{ width: Math.min(width, window.innerWidth - 40) }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          <button
            type="button"
            className="icon-btn sm"
            title="关闭"
            onClick={() => dismissable && onClose()}
          >
            <IconClose size={14} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

interface ConfirmProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "确定",
  cancelLabel = "取消",
  danger,
  busy,
  onConfirm,
  onCancel,
}: ConfirmProps) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      dismissable={!busy}
      width={400}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? "danger" : "primary"}`}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </>
      }
    >
      <div className="confirm-text">{message}</div>
    </Modal>
  );
}

interface PromptProps {
  open: boolean;
  title: string;
  label?: string;
  placeholder?: string;
  initialValue?: string;
  confirmLabel?: string;
  busy?: boolean;
  error?: string | null;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

/** 单行输入对话框（新建文件夹 / 创建分享同款风格） */
export function PromptDialog({
  open,
  title,
  label,
  placeholder,
  initialValue = "",
  confirmLabel = "确定",
  busy,
  error,
  onSubmit,
  onCancel,
}: PromptProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef(initialValue);

  useEffect(() => {
    if (!open) return;
    valueRef.current = initialValue;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open, initialValue]);

  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      dismissable={!busy}
      width={400}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => onSubmit(valueRef.current.trim())}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </>
      }
    >
      <div className="field-col">
        {label ? <label className="field-label">{label}</label> : null}
        <input
          ref={inputRef}
          className="input"
          defaultValue={initialValue}
          placeholder={placeholder}
          onChange={(e) => {
            valueRef.current = e.target.value;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onSubmit(valueRef.current.trim());
            }
          }}
        />
        {error ? <div className="field-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

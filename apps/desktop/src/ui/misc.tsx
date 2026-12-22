import type { ReactNode } from "react";
import { IconRefresh } from "./Icons";

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return <IconRefresh size={size} className={`spin ${className ?? ""}`.trim()} />;
}

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  desc?: string;
  children?: ReactNode;
}

export function EmptyState({ icon, title, desc, children }: EmptyStateProps) {
  return (
    <div className="empty-state fade-in">
      {icon ? <div className="empty-icon">{icon}</div> : null}
      <div className="empty-title">{title}</div>
      {desc ? <div className="empty-desc">{desc}</div> : null}
      {children ? <div className="empty-actions">{children}</div> : null}
    </div>
  );
}

export function SkeletonRows({ count = 6 }: { count?: number }) {
  return (
    <div className="skeleton-rows">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="skeleton-row">
          <span className="skeleton skeleton-glyph" />
          <span className="skeleton skeleton-line" style={{ width: `${36 + ((i * 17) % 34)}%` }} />
          <span className="skeleton skeleton-line short" />
        </div>
      ))}
    </div>
  );
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-banner" role="alert">
      <span className="truncate" title={message}>
        {message}
      </span>
      {onRetry ? (
        <button type="button" className="btn sm" onClick={onRetry}>
          重试
        </button>
      ) : null}
    </div>
  );
}

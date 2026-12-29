import React from 'react';
import { UiIcon, UiIconName } from './Icons';

export type NoticeKind =
  | 'info'
  | 'friend'
  | 'alliance'
  | 'war'
  | 'peace'
  | 'capture'
  | 'combat'
  | 'error';

export interface GameNotice {
  id: number;
  kind: NoticeKind;
  title: string;
  detail?: string;
}

const NOTICE_ICON: Record<NoticeKind, UiIconName> = {
  info: 'bell',
  friend: 'friends',
  alliance: 'alliance',
  war: 'war',
  peace: 'peace',
  capture: 'flag',
  combat: 'shield',
  error: 'info',
};

export const NotificationStack: React.FC<{
  notices: GameNotice[];
  onDismiss: (id: number) => void;
}> = ({ notices, onDismiss }) => {
  if (notices.length === 0) return null;

  return (
    <div className="notice-stack" aria-live="polite">
      {notices.map((n) => (
        <div key={n.id} className={`notice-item notice-${n.kind}`} role="status">
          <span className="notice-icon">
            <UiIcon name={NOTICE_ICON[n.kind]} size={14} />
          </span>
          <div className="notice-body">
            <div className="notice-title">{n.title}</div>
            {n.detail && <div className="notice-detail">{n.detail}</div>}
          </div>
          <button
            type="button"
            className="notice-close"
            onClick={() => onDismiss(n.id)}
            aria-label="알림 닫기"
          >
            <UiIcon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
};

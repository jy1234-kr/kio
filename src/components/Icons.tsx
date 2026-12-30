import React from 'react';
import { EXTRA_SVG_PATHS, TOWER_SVG_PATHS, UNIT_SVG_PATHS } from '../game/paths';
import { TEAM_HEX, TeamColor, TowerType, UnitType } from '../game/types';

export const TowerIcon: React.FC<{
  type: TowerType;
  size?: number;
  color?: TeamColor;
  className?: string;
}> = ({ type, size = 24, color = 'Blue', className }) => {
  const fill = color === 'Gray' ? 'none' : TEAM_HEX[color];
  return (
    <svg
      width={size}
      height={size}
      viewBox="-0.62 -0.62 1.24 1.24"
      className={className}
      aria-label={type}
    >
      <path
        d={TOWER_SVG_PATHS[type]}
        fill={fill}
        stroke={color === 'Gray' ? '#96a5b4' : '#d6ebff'}
        strokeWidth="0.06"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
};

export const UnitIcon: React.FC<{
  unit: UnitType;
  size?: number;
  color?: TeamColor;
  className?: string;
}> = ({ unit, size = 20, color = 'Blue', className }) => {
  const fill = unit === 'Ruler' ? '#d8b566' : TEAM_HEX[color];
  return (
    <svg
      width={size}
      height={size}
      viewBox="-0.62 -0.62 1.24 1.24"
      className={className}
      aria-label={unit}
    >
      <path
        d={UNIT_SVG_PATHS[unit]}
        fill={fill}
        stroke="#edf4fb"
        strokeWidth="0.06"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
};

export const ExtraIcon: React.FC<{
  kind: keyof typeof EXTRA_SVG_PATHS;
  size?: number;
  color?: string;
}> = ({ kind, size = 20, color = '#ffffff' }) => (
  <svg width={size} height={size} viewBox="-0.62 -0.62 1.24 1.24">
    <path
      d={EXTRA_SVG_PATHS[kind]}
      fill={color}
      stroke={color}
      strokeWidth="0.04"
      strokeLinejoin="round"
    />
  </svg>
);

export type UiIconName =
  | 'volume'
  | 'mute'
  | 'music'
  | 'musicOff'
  | 'crown'
  | 'friends'
  | 'alliance'
  | 'war'
  | 'peace'
  | 'shield'
  | 'admin'
  | 'logout'
  | 'chat'
  | 'plus'
  | 'minus'
  | 'close'
  | 'copy'
  | 'book'
  | 'help'
  | 'chevronDown'
  | 'chevronUp'
  | 'bell'
  | 'flag'
  | 'lock'
  | 'unlock'
  | 'supply'
  | 'info'
  | 'globe'
  | 'scale'
  | 'merge'
  | 'history'
  | 'exile'
  | 'map'
  | 'menu';

export const UiIcon: React.FC<{
  name: UiIconName;
  size?: number;
  className?: string;
}> = ({ name, size = 15, className }) => {
  const props = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.85,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className: className ? `ui-icon ${className}` : 'ui-icon',
    'aria-hidden': true,
  };

  switch (name) {
    case 'volume':
      return (
        <svg {...props}>
          <path d="M11 5L6 9H3v6h3l5 4V5z" />
          <path d="M15.5 8.5a5 5 0 0 1 0 7" />
          <path d="M18.8 5.5a9.5 9.5 0 0 1 0 13" />
        </svg>
      );
    case 'mute':
      return (
        <svg {...props}>
          <path d="M11 5L6 9H3v6h3l5 4V5z" />
          <path d="M16 9l5 6" />
          <path d="M21 9l-5 6" />
        </svg>
      );
    case 'music':
      return (
        <svg {...props}>
          <path d="M9 18V6l11-2v12" />
          <circle cx="6.5" cy="18" r="2.5" />
          <circle cx="17.5" cy="16" r="2.5" />
        </svg>
      );
    case 'musicOff':
      return (
        <svg {...props}>
          <path d="M9 18V6l11-2v12" />
          <circle cx="6.5" cy="18" r="2.5" />
          <circle cx="17.5" cy="16" r="2.5" />
          <path d="M3 3l18 18" />
        </svg>
      );
    case 'crown':
      return (
        <svg {...props}>
          <path d="M3 18h18l-1.5-10-4.5 4-3-6-3 6-4.5-4L3 18z" />
        </svg>
      );
    case 'friends':
      return (
        <svg {...props}>
          <circle cx="9" cy="8" r="3.5" />
          <path d="M2.5 19c0-3.2 2.9-5.5 6.5-5.5s6.5 2.3 6.5 5.5" />
          <circle cx="17" cy="9" r="2.5" />
          <path d="M16.5 14c2.4.3 4.5 2 4.5 5" />
        </svg>
      );
    case 'alliance':
      return (
        <svg {...props}>
          <path d="M12 3l8 3.5V12c0 5-3.4 8.2-8 9.5C7.4 20.2 4 17 4 12V6.5L12 3z" />
          <path d="M9 12l2 2 4-4" />
        </svg>
      );
    case 'war':
      return (
        <svg {...props}>
          <path d="M5 19L19 5" />
          <path d="M14 5h5v5" />
          <path d="M5 5l6 6" />
          <path d="M13 13l6 6" />
          <path d="M4 15l5 5" />
          <path d="M15 4l5 5" />
        </svg>
      );
    case 'peace':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 3v18" />
          <path d="M12 12l-6.4 6.4" />
          <path d="M12 12l6.4 6.4" />
        </svg>
      );
    case 'shield':
      return (
        <svg {...props}>
          <path d="M12 3l8 3.5V12c0 5-3.4 8.2-8 9.5C7.4 20.2 4 17 4 12V6.5L12 3z" />
        </svg>
      );
    case 'admin':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1-1.9 1.9-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21h-3v-.2a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1-1.9-1.9.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3v-3h.2a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1 1.9-1.9.1.1a1.6 1.6 0 0 0 1.8.3 1.6 1.6 0 0 0 1-1.5V3h3v.2a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1 1.9 1.9-.1.1a1.6 1.6 0 0 0-.3 1.8 1.6 1.6 0 0 0 1.5 1H21v3h-.2a1.6 1.6 0 0 0-1.4 1z" />
        </svg>
      );
    case 'logout':
      return (
        <svg {...props}>
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <path d="M16 17l5-5-5-5" />
          <path d="M21 12H9" />
        </svg>
      );
    case 'chat':
      return (
        <svg {...props}>
          <path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4V6a1 1 0 0 1 1-1z" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...props}>
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </svg>
      );
    case 'minus':
      return (
        <svg {...props}>
          <path d="M5 12h14" />
        </svg>
      );
    case 'close':
      return (
        <svg {...props}>
          <path d="M6 6l12 12" />
          <path d="M18 6L6 18" />
        </svg>
      );
    case 'copy':
      return (
        <svg {...props}>
          <rect x="9" y="9" width="11" height="11" rx="1" />
          <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
        </svg>
      );
    case 'book':
      return (
        <svg {...props}>
          <path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5z" />
          <path d="M6 17h13" />
        </svg>
      );
    case 'help':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M9.5 9.3a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2 1-1.2 1.8V14" />
          <path d="M12 17h.01" />
        </svg>
      );
    case 'chevronDown':
      return (
        <svg {...props}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      );
    case 'chevronUp':
      return (
        <svg {...props}>
          <path d="M18 15l-6-6-6 6" />
        </svg>
      );
    case 'bell':
      return (
        <svg {...props}>
          <path d="M18 9a6 6 0 1 0-12 0c0 6-3 7.5-3 7.5h18s-3-1.5-3-7.5" />
          <path d="M10 20a2 2 0 0 0 4 0" />
        </svg>
      );
    case 'flag':
      return (
        <svg {...props}>
          <path d="M5 3v18" />
          <path d="M5 4h11l-2 4 2 4H5" />
        </svg>
      );
    case 'lock':
      return (
        <svg {...props}>
          <rect x="5" y="11" width="14" height="9" rx="1" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
        </svg>
      );
    case 'unlock':
      return (
        <svg {...props}>
          <rect x="5" y="11" width="14" height="9" rx="1" />
          <path d="M8 11V8a4 4 0 0 1 7.6-1.6" />
        </svg>
      );
    case 'supply':
      return (
        <svg {...props}>
          <path d="M4 12h12" />
          <path d="M12 7l5 5-5 5" />
          <circle cx="4" cy="12" r="1.5" />
        </svg>
      );
    case 'info':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5" />
          <path d="M12 8h.01" />
        </svg>
      );
    case 'globe':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18" />
          <path d="M12 3a14 14 0 0 1 0 18" />
          <path d="M12 3a14 14 0 0 0 0 18" />
        </svg>
      );
    case 'scale':
      return (
        <svg {...props}>
          <path d="M12 3v18" />
          <path d="M5 7h14" />
          <path d="M5 7l-2.5 6a3 3 0 0 0 5 0L5 7z" />
          <path d="M19 7l-2.5 6a3 3 0 0 0 5 0L19 7z" />
          <path d="M8 21h8" />
        </svg>
      );
    case 'merge':
      return (
        <svg {...props}>
          <circle cx="6" cy="6" r="2.5" />
          <circle cx="18" cy="6" r="2.5" />
          <circle cx="12" cy="18" r="2.5" />
          <path d="M7.5 8l4.5 7.5" />
          <path d="M16.5 8L12 15.5" />
        </svg>
      );
    case 'history':
      return (
        <svg {...props}>
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case 'exile':
      return (
        <svg {...props}>
          <path d="M4 20V5" />
          <path d="M4 5l11 2-2 4 2 4-11-2" />
          <path d="M17 17l4 4" />
          <path d="M21 17l-4 4" />
        </svg>
      );
    case 'map':
      return (
        <svg {...props}>
          <path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3V6z" />
          <path d="M9 3v15" />
          <path d="M15 6v15" />
        </svg>
      );
    case 'menu':
      return (
        <svg {...props}>
          <line x1="3" y1="6" x2="21" y2="6" />
          <line x1="3" y1="12" x2="21" y2="12" />
          <line x1="3" y1="18" x2="21" y2="18" />
        </svg>
      );
  }
};

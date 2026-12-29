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
        stroke={color === 'Gray' ? '#a0a0a0' : '#d6ebff'}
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
  const fill = unit === 'Ruler' ? '#ffd166' : TEAM_HEX[color];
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
        stroke="#ffffff"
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

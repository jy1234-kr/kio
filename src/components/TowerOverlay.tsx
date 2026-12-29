import React from 'react';
import {
  ALL_UNITS,
  GameSnapshot,
  TOWER_LABELS,
  TOWER_SPECS,
  TowerSnapshot,
  TowerType,
  UNIT_LABELS,
  hasPrerequisites,
  towerUpgrades,
} from '../game/types';
import { getTeamColor } from '../game/renderer';
import { ExtraIcon, TowerIcon, UnitIcon } from './Icons';

export const TowerOverlay: React.FC<{
  snapshot: GameSnapshot;
  tower: TowerSnapshot;
  screenX: number;
  screenY: number;
  moveKingMode: boolean;
  onToggleMoveKing: () => void;
  onUpgrade: (towerId: number, targetType: TowerType) => void;
  onAlliance: (targetId: number, breakAlliance: boolean) => void;
  onClearSupply: (towerId: number) => void;
  onInspectTower: (type: TowerType) => void;
}> = ({
  snapshot,
  tower,
  screenX,
  screenY,
  moveKingMode,
  onToggleMoveKing,
  onUpgrade,
  onAlliance,
  onClearSupply,
  onInspectTower,
}) => {
  const team = getTeamColor(snapshot, tower.ownerId);
  const isMine = tower.ownerId === snapshot.meId;
  const me = snapshot.players.find((p) => p.id === snapshot.meId);
  const owner = tower.ownerId !== null ? snapshot.players.find((p) => p.id === tower.ownerId) : null;
  const isAllied = owner ? me?.allies.includes(owner.id) ?? false : false;
  const isOutgoing = owner ? me?.outgoingAllies.includes(owner.id) ?? false : false;
  const upgrades = isMine ? towerUpgrades(tower.type) : [];
  const shields = tower.units.Shield ?? 0;
  const hasKing = (tower.units.Ruler ?? 0) > 0;

  // Keep popup clamped inside viewport
  const left = Math.max(12, Math.min(window.innerWidth - 260, screenX + 28));
  const top = Math.max(12, Math.min(window.innerHeight - 280, screenY - 24));

  return (
    <div
      className="panel tower-overlay"
      style={{ left, top }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="tower-overlay-header">
        <button
          className="link-btn"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, textDecoration: 'none', color: '#fff', padding: 0 }}
          onClick={() => onInspectTower(tower.type)}
          title="건물 정보 보기"
        >
          <TowerIcon type={tower.type} size={22} color={team} />
          <span>{TOWER_LABELS[tower.type]}</span>
        </button>
        {owner && (
          <span style={{ fontSize: '0.76rem', color: 'rgba(255,255,255,0.65)', marginLeft: 'auto' }}>
            {owner.alias}
          </span>
        )}
      </div>

      {tower.empTicks > 0 && (
        <div style={{ fontSize: '0.76rem', color: '#74e4ff' }}>
          EMP 마비 중 ({Math.ceil(tower.empTicks / 4)}초)
        </div>
      )}

      <div className="tower-stats-row">
        {ALL_UNITS.map((u) => {
          const count = tower.units[u] ?? 0;
          if (count <= 0) return null;
          const cap = TOWER_SPECS[tower.type].capacity[u] ?? 0;
          return (
            <span key={u} className="stat-chip" title={UNIT_LABELS[u]}>
              <UnitIcon unit={u} size={13} color={team} />
              <span>
                {count}
                {cap > 0 && u !== 'Ruler' ? `/${cap}` : ''}
              </span>
            </span>
          );
        })}
      </div>

      {isMine && hasKing && (
        <button
          className={`btn ${moveKingMode ? 'btn-danger' : ''}`}
          style={{ fontSize: '0.78rem', padding: '4px 8px', justifyContent: 'center' }}
          onClick={onToggleMoveKing}
        >
          {moveKingMode ? '👑 수도 이동 중 (드래그하세요)' : '👑 수도 고정됨 (눌러서 이동)'}
        </button>
      )}

      {isMine && upgrades.length > 0 && (
        <div className="upgrade-list">
          {upgrades.map((u) => {
            const spec = TOWER_SPECS[u];
            const prereqOk = hasPrerequisites(u, snapshot.towerCounts);
            const shieldOk = shields >= spec.upgradeCostShield;
            const canUpgrade = prereqOk && shieldOk && tower.empTicks === 0;
            const missingPrereqs = (Object.entries(spec.prerequisites) as [TowerType, number][])
              .filter(([pt, req]) => (snapshot.towerCounts[pt] ?? 0) < req);

            return (
              <div key={u}>
                <button
                  className="btn upgrade-btn"
                  disabled={!canUpgrade}
                  onClick={() => onUpgrade(tower.id, u)}
                >
                  <span className="upgrade-btn-left">
                    <TowerIcon type={u} size={18} color="Blue" />
                    <span>{TOWER_LABELS[u]}</span>
                  </span>
                  <span className="upgrade-cost" style={{ color: shieldOk ? '#9cd3ff' : '#ff9f8e' }}>
                    <UnitIcon unit="Shield" size={12} color="Blue" />
                    {spec.upgradeCostShield}
                  </span>
                </button>
                {missingPrereqs.length > 0 && (
                  <div style={{ fontSize: '0.68rem', color: '#ffbd8a', paddingLeft: 6, marginTop: 1 }}>
                    필요: {missingPrereqs.map(([pt, req]) => `${TOWER_LABELS[pt]} ${req}개`).join(', ')}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {isMine && tower.supply && (
        <button className="btn" style={{ fontSize: '0.76rem', padding: '3px 6px', justifyContent: 'center' }} onClick={() => onClearSupply(tower.id)}>
          보급선 해제
        </button>
      )}

      {isMine && (
        <div style={{ fontSize: '0.69rem', color: 'rgba(255,255,255,0.58)' }}>
          {moveKingMode
            ? '원하는 인접 거점으로 드래그하면 수도가 이동합니다.'
            : '이 거점에서 드래그하면 자동 보급선이 설정됩니다.'}
        </div>
      )}

      {!isMine && owner && snapshot.alive && (
        <button
          className="btn"
          style={{ fontSize: '0.8rem', justifyContent: 'center' }}
          onClick={() => onAlliance(owner.id, isAllied || isOutgoing)}
        >
          <ExtraIcon
            kind={isAllied || isOutgoing ? 'breakAlliance' : 'requestAlliance'}
            size={15}
            color={isAllied ? '#ff9f8e' : '#c59eff'}
          />
          {isAllied ? '동맹 파기' : isOutgoing ? '요청 취소' : '동맹 요청'}
        </button>
      )}
    </div>
  );
};

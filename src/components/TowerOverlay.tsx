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
  upgradeShieldUnitsRequired,
  towerUpgrades,
} from '../game/types';
import { getTeamColor } from '../game/renderer';
import { ExtraIcon, TowerIcon, UiIcon, UnitIcon } from './Icons';

export const TowerOverlay: React.FC<{
  snapshot: GameSnapshot;
  tower: TowerSnapshot;
  screenX: number;
  screenY: number;
  moveKingMode: boolean;
  supplyMode: boolean;
  onToggleMoveKing: () => void;
  onToggleSupplyMode: () => void;
  onUpgrade: (towerId: number, targetType: TowerType) => void;
  onAlliance: (targetId: number, breakAlliance: boolean) => void;
  onClearSupply: (towerId: number) => void;
  onInspectTower: (type: TowerType) => void;
  onClose: () => void;
}> = ({
  snapshot,
  tower,
  screenX,
  screenY,
  moveKingMode,
  supplyMode,
  onToggleMoveKing,
  onToggleSupplyMode,
  onUpgrade,
  onAlliance,
  onClearSupply,
  onInspectTower,
  onClose,
}) => {
  const team = getTeamColor(snapshot, tower.ownerId);
  const specCurrent = TOWER_SPECS[tower.type];
  const isMine = tower.ownerId === snapshot.meId;
  const me = snapshot.players.find((p) => p.id === snapshot.meId);
  const owner = tower.ownerId !== null ? snapshot.players.find((p) => p.id === tower.ownerId) : null;
  const isAllied = owner ? me?.allies.includes(owner.id) ?? false : false;
  const isOutgoing = owner ? me?.outgoingAllies.includes(owner.id) ?? false : false;
  const upgrades = isMine ? towerUpgrades(tower.type) : [];
  const shields = tower.units.Shield ?? 0;
  const hasKing = (tower.units.Ruler ?? 0) > 0;

  // Show Shield and primary units cleanly like Kiomet's compact Barracks tooltip
  const unitRows = ALL_UNITS.filter((u) => {
    const count = tower.units[u] ?? 0;
    const cap = specCurrent.capacity[u] ?? 0;
    if (u === 'Ruler') return count > 0;
    if (u === 'Shield') return count > 0 || cap > 0;
    if (u === 'Soldier' && (specCurrent.generateSecs.Soldier || count > 0)) return true;
    return count > 0;
  });

  // Position cleanly near the tower without leaving the viewport
  const cardW = 216;
  const left = Math.max(10, Math.min(window.innerWidth - cardW - 10, screenX + 20));
  const top = Math.max(10, Math.min(window.innerHeight - 300, screenY - 34));

  return (
    <div
      className="panel tower-overlay kiomet-tooltip"
      style={{ left, top, width: cardW }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="tower-overlay-head">
        <button
          type="button"
          className="tower-title-btn"
          onClick={() => onInspectTower(tower.type)}
          title="건물 상세 정보"
        >
          <TowerIcon type={tower.type} size={18} color={team} />
          <span>{TOWER_LABELS[tower.type]}</span>
        </button>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {owner && <span className="tower-owner-label">{owner.alias}</span>}
          <button
            type="button"
            className="btn btn-ghost btn-icon-only"
            style={{ minWidth: 20, height: 20, padding: 2 }}
            onClick={onClose}
            aria-label="거점 창 닫기"
          >
            <UiIcon name="close" size={12} />
          </button>
        </div>
      </div>

      <div className="tower-overlay-body">
        {tower.empTicks > 0 && (
          <div className="tower-emp-alert">
            EMP 마비 ({Math.ceil(tower.empTicks / 4)}초)
          </div>
        )}

        {unitRows.length > 0 && (
          <div className="kt-unit-list">
            {unitRows.map((u) => {
              const count = tower.units[u] ?? 0;
              const cap = specCurrent.capacity[u] ?? 0;
              return (
                <div key={u} className="kt-unit-row" title={UNIT_LABELS[u]}>
                  <UnitIcon unit={u} size={13} color={team} />
                  <span className="kt-unit-count">
                    {count}
                    {cap > 0 && u !== 'Ruler' ? `/${cap}` : ''}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {isMine && upgrades.length > 0 && (
          <div className="kt-upgrade-grid">
            {upgrades.map((u) => {
              const spec = TOWER_SPECS[u];
              const shieldUnitsRequired = upgradeShieldUnitsRequired(spec.upgradeCostShield);
              const prereqOk = hasPrerequisites(u, snapshot.towerCounts);
              const shieldOk = shields >= shieldUnitsRequired;
              const canUpgrade = prereqOk && shieldOk && tower.empTicks === 0;
              const missingPrereqs = (Object.entries(spec.prerequisites) as [TowerType, number][])
                .filter(([pt, req]) => (snapshot.towerCounts[pt] ?? 0) < req);

              return (
                <div key={u} className="kt-upgrade-item">
                  <button
                    type="button"
                    className={`btn upgrade-btn kt-upgrade-btn ${canUpgrade ? 'ready' : ''}`}
                    disabled={!canUpgrade}
                    onClick={() => onUpgrade(tower.id, u)}
                    title={
                      missingPrereqs.length > 0
                        ? `선행 건물 필요: ${missingPrereqs.map(([pt, req]) => `${TOWER_LABELS[pt]} ${req}`).join(', ')}`
                        : `필요 방패 ${shieldUnitsRequired}개 (${spec.upgradeCostShield}점)`
                    }
                  >
                    <span className="upgrade-btn-left">
                      <TowerIcon type={u} size={15} color={canUpgrade ? 'Blue' : 'Gray'} />
                      <span>{TOWER_LABELS[u]}</span>
                    </span>
                    <span className={`upgrade-cost ${shieldOk ? 'ok' : 'short'}`}>
                      {!prereqOk && (
                        <UiIcon name="lock" size={11} className="text-gold" />
                      )}
                      {shieldUnitsRequired}
                    </span>
                  </button>
                  {missingPrereqs.length > 0 && (
                    <div className="prereq-note">
                      {missingPrereqs.map(([pt, req]) => `${TOWER_LABELS[pt]} ${req}`).join(' · ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {isMine && (
          <div className="kt-actions">
            <button
              type="button"
              className={`btn btn-sm ${supplyMode ? 'btn-active' : ''}`}
              onClick={onToggleSupplyMode}
              title="활성화 후 인접 거점으로 드래그하면 자동 보급선을 설정합니다"
            >
              <UiIcon name="supply" size={12} />
              {supplyMode ? '보급 드래그 대기' : '보급선'}
            </button>
            {tower.supply && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onClearSupply(tower.id)}
              >
                해제
              </button>
            )}
            {hasKing && (
              <button
                type="button"
                className={`btn btn-sm ${moveKingMode ? 'btn-danger' : ''}`}
                onClick={onToggleMoveKing}
                title="수도(왕)를 이동하려면 누른 뒤 드래그하세요"
              >
                <UiIcon name={moveKingMode ? 'unlock' : 'lock'} size={12} />
                {moveKingMode ? '취소' : '수도'}
              </button>
            )}
          </div>
        )}

        {!isMine && owner && snapshot.alive && (
          <button
            type="button"
            className={`btn btn-sm ${isAllied || isOutgoing ? 'btn-danger' : 'btn-primary'}`}
            onClick={() => onAlliance(owner.id, isAllied || isOutgoing)}
          >
            <ExtraIcon
              kind={isAllied || isOutgoing ? 'breakAlliance' : 'requestAlliance'}
              size={14}
              color={isAllied || isOutgoing ? '#ffc5bd' : '#f4f9ff'}
            />
            {isAllied ? '동맹 파기' : isOutgoing ? '요청 취소' : '동맹 요청'}
          </button>
        )}
      </div>
    </div>
  );
};

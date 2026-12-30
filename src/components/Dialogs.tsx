import React, { useState } from 'react';
import {
  ALL_TOWER_TYPES,
  ALL_UNITS,
  TOWER_DESCRIPTIONS,
  TOWER_LABELS,
  TOWER_SPECS,
  TowerType,
  UNIT_DESCRIPTIONS,
  UNIT_LABELS,
  UNIT_STATS,
  UnitType,
  towerUpgrades,
  unitDamage,
} from '../game/types';
import { TowerIcon, UiIcon, UnitIcon } from './Icons';

const PAINTINGS = new Set([
  'Airfield', 'Armory', 'Artillery', 'Bunker', 'Centrifuge', 'City',
  'Ews', 'Headquarters', 'Helipad', 'Launcher', 'Projector', 'Quarry',
  'Rampart', 'Reactor', 'Refinery', 'Rocket', 'Satellite', 'Silo', 'Town',
]);

const SPEED_LABELS: Record<string, string> = {
  Immobile: '고정',
  Slow: '느림',
  Normal: '보통',
  Fast: '빠름',
};

const RANGE_LABELS: Record<string, string> = {
  Short: '단거리',
  Medium: '중거리',
  Long: '장거리',
};

export type DialogKind = 'towers' | 'units' | 'help' | 'about' | null;

export const Dialogs: React.FC<{
  open: DialogKind;
  initialTower?: TowerType | null;
  onClose: () => void;
}> = ({ open, initialTower, onClose }) => {
  const [selectedTower, setSelectedTower] = useState<TowerType>(initialTower ?? 'Barracks');
  const [selectedUnit, setSelectedUnit] = useState<UnitType>('Soldier');

  React.useEffect(() => {
    if (initialTower) setSelectedTower(initialTower);
  }, [initialTower]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-shell" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            <UiIcon name={open === 'help' ? 'help' : open === 'about' ? 'info' : 'book'} size={16} />
            {open === 'towers'
              ? '건물 도감'
              : open === 'units'
              ? '병력 도감'
              : open === 'help'
              ? '도움말'
              : '게임 정보'}
          </h2>
          <button
            type="button"
            className="btn btn-ghost btn-icon-only"
            onClick={onClose}
            aria-label="닫기"
          >
            <UiIcon name="close" size={16} />
          </button>
        </div>

        <div className="modal-body">
          {open === 'towers' && (() => {
            const spec = TOWER_SPECS[selectedTower];
            const ups = towerUpgrades(selectedTower);
            return (
              <>
                <div className="detail-pane">
                  {PAINTINGS.has(selectedTower) && (
                    <img
                      className="detail-painting"
                      src={`/data/paintings/${selectedTower}.webp`}
                      alt={TOWER_LABELS[selectedTower]}
                    />
                  )}
                  <div className="detail-info">
                    <h3>
                      <TowerIcon type={selectedTower} size={24} />
                      {TOWER_LABELS[selectedTower]}
                    </h3>
                    <p>{TOWER_DESCRIPTIONS[selectedTower]}</p>
                    <p className="tabular">
                      <strong>점수:</strong> 초당 +{spec.scoreWeight} &nbsp;|&nbsp;{' '}
                      <strong>시야 반경:</strong> {spec.sensorRadius}
                    </p>
                    {spec.downgrade && (
                      <p>
                        <strong>이전 단계:</strong>{' '}
                        <button type="button" className="link-btn" onClick={() => setSelectedTower(spec.downgrade!)}>
                          {TOWER_LABELS[spec.downgrade]}
                        </button>{' '}
                        (방패 {spec.upgradeCostShield}개 필요)
                      </p>
                    )}
                    {Object.keys(spec.prerequisites).length > 0 && (
                      <p>
                        <strong>선행 건물:</strong>{' '}
                        {(Object.entries(spec.prerequisites) as [TowerType, number][])
                          .map(([t, n]) => `${TOWER_LABELS[t]} ${n}개`)
                          .join(', ')}
                      </p>
                    )}
                    {ups.length > 0 && (
                      <p>
                        <strong>업그레이드:</strong>{' '}
                        {ups.map((u, i) => (
                          <React.Fragment key={u}>
                            {i > 0 && ', '}
                            <button type="button" className="link-btn" onClick={() => setSelectedTower(u)}>
                              {TOWER_LABELS[u]}
                            </button>
                          </React.Fragment>
                        ))}
                      </p>
                    )}
                    <p className="tabular">
                      <strong>수용량:</strong>{' '}
                      {(Object.entries(spec.capacity) as [UnitType, number][])
                        .filter(([u]) => u !== 'Ruler')
                        .map(([u, n]) => `${UNIT_LABELS[u]} ${n}`)
                        .join(', ')}
                    </p>
                  </div>
                </div>
                <div className="grid-cards">
                  {ALL_TOWER_TYPES.map((t) => (
                    <button
                      type="button"
                      key={t}
                      className={`entity-card ${selectedTower === t ? 'selected' : ''}`}
                      onClick={() => setSelectedTower(t)}
                    >
                      <TowerIcon type={t} size={26} />
                      <span>{TOWER_LABELS[t]}</span>
                    </button>
                  ))}
                </div>
              </>
            );
          })()}

          {open === 'units' && (() => {
            const stats = UNIT_STATS[selectedUnit];
            const field = selectedUnit === 'Bomber' || selectedUnit === 'Fighter' || selectedUnit === 'Chopper' ? 'Air' : 'Surface';
            const surfaceDmg = unitDamage(selectedUnit, field, 'Surface');
            const airDmg = unitDamage(selectedUnit, field, 'Air');
            return (
              <>
                <div className="detail-pane">
                  <div style={{ padding: 10 }}>
                    <UnitIcon unit={selectedUnit} size={48} />
                  </div>
                  <div className="detail-info">
                    <h3>{UNIT_LABELS[selectedUnit]}</h3>
                    <p>{UNIT_DESCRIPTIONS[selectedUnit]}</p>
                    <p className="tabular">
                      <strong>속도:</strong> {SPEED_LABELS[stats.speed] ?? stats.speed} &nbsp;|&nbsp;{' '}
                      <strong>지상 피해:</strong> {surfaceDmg >= 31 ? '즉사' : surfaceDmg} &nbsp;|&nbsp;{' '}
                      <strong>공중 피해:</strong> {airDmg >= 31 ? '즉사' : airDmg}
                    </p>
                    {stats.range && (
                      <p>
                        <strong>사거리:</strong> {RANGE_LABELS[stats.range] ?? stats.range} (도로 무시)
                      </p>
                    )}
                  </div>
                </div>
                <div className="grid-cards">
                  {ALL_UNITS.map((u) => (
                    <button
                      type="button"
                      key={u}
                      className={`entity-card ${selectedUnit === u ? 'selected' : ''}`}
                      onClick={() => setSelectedUnit(u)}
                    >
                      <UnitIcon unit={u} size={26} />
                      <span>{UNIT_LABELS[u]}</span>
                    </button>
                  ))}
                </div>
              </>
            );
          })()}

          {open === 'help' && (
            <div className="detail-info" style={{ gap: 10 }}>
              <div className="help-section">
                <h3>기본 조작</h3>
                <p>내 거점에서 인접 거점으로 드래그하면 병력이 이동·점령합니다. 여러 거점을 연속 드래그해 이동 경로를 지정할 수 있습니다.</p>
              </div>
              <div className="help-section">
                <h3>수도(왕) 보호</h3>
                <p>일반 드래그 시 왕(수도)은 안전하게 거점에 남습니다. 수도를 옮길 때만 수도 거점을 클릭해 &quot;수도 고정됨 · 이동하기&quot;를 누른 뒤 드래그하세요.</p>
              </div>
              <div className="help-section">
                <h3>자동 보급선</h3>
                <p>거점을 한 번 클릭해 선택한 상태에서 다시 드래그하면 자동 보급선이 설정됩니다. R 키를 누르면 모든 보급선을 보고, Shift + R로 모두 해제합니다.</p>
              </div>
              <div className="help-section">
                <h3>친구 · 동맹 · 외교</h3>
                <p>우측 상단 순위에서 플레이어 이름이나 [동맹 태그]를 클릭하면 친구 요청, 동맹 초대·가입, 평화·휴전·불가침 협정, 전쟁 선포를 수행할 수 있습니다.</p>
              </div>
              <div className="help-section">
                <h3>단축키</h3>
                <p>WASD / 방향키 · 빈 화면 드래그: 시점 이동 | 휠 / Q, E / +, -: 축소·확대 | K / H: 수도로 이동 | R: 보급선 표시 | ESC: 창 닫기</p>
              </div>
            </div>
          )}

          {open === 'about' && (
            <div className="detail-info">
              <p><strong>Kiomet 비공개 공동 서버</strong>는 단일 공동 월드에서 실시간 영토 확장, 동맹, 외교, 전쟁을 수행하는 전략 게임입니다.</p>
              <p>원작 그래픽과 게임성(Softbear, Inc. / AGPL-3.0-or-later)을 유지하며 WebRTC P2P 기반으로 경량 운영됩니다.</p>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
};

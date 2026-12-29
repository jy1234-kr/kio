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
import { TowerIcon, UnitIcon } from './Icons';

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
      <div className="modal-content" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            {open === 'towers'
              ? '건물 도감'
              : open === 'units'
              ? '병력 도감'
              : open === 'help'
              ? '게임 도움말'
              : 'Kiomet 소개'}
          </h2>
          <button className="btn btn-icon" onClick={onClose}>
            ✕
          </button>
        </div>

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
                    <TowerIcon type={selectedTower} size={28} />
                    {TOWER_LABELS[selectedTower]}
                  </h3>
                  <p>{TOWER_DESCRIPTIONS[selectedTower]}</p>
                  <p>
                    <strong>점수:</strong> 초당 +{spec.scoreWeight} &nbsp;|&nbsp;{' '}
                    <strong>시야 반경:</strong> {spec.sensorRadius}
                  </p>
                  {spec.downgrade && (
                    <p>
                      <strong>이전 단계:</strong>{' '}
                      <button className="link-btn" onClick={() => setSelectedTower(spec.downgrade!)}>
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
                          <button className="link-btn" onClick={() => setSelectedTower(u)}>
                            {TOWER_LABELS[u]}
                          </button>
                        </React.Fragment>
                      ))}
                    </p>
                  )}
                  <p>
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
                    key={t}
                    className={`entity-card ${selectedTower === t ? 'selected' : ''}`}
                    onClick={() => setSelectedTower(t)}
                  >
                    <TowerIcon type={t} size={28} />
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
                <div style={{ padding: 12 }}>
                  <UnitIcon unit={selectedUnit} size={52} />
                </div>
                <div className="detail-info">
                  <h3>{UNIT_LABELS[selectedUnit]}</h3>
                  <p>{UNIT_DESCRIPTIONS[selectedUnit]}</p>
                  <p>
                    <strong>속도:</strong> {SPEED_LABELS[stats.speed] ?? stats.speed} &nbsp;|&nbsp;{' '}
                    <strong>지상 피해:</strong> {surfaceDmg >= 31 ? '즉사' : surfaceDmg} &nbsp;|&nbsp;{' '}
                    <strong>공중 피해:</strong> {airDmg >= 31 ? '즉사' : airDmg}
                  </p>
                  {stats.range && (
                    <p>
                      <strong>사거리:</strong> {RANGE_LABELS[stats.range] ?? stats.range} (도로 무시 발사)
                    </p>
                  )}
                </div>
              </div>
              <div className="grid-cards">
                {ALL_UNITS.map((u) => (
                  <button
                    key={u}
                    className={`entity-card ${selectedUnit === u ? 'selected' : ''}`}
                    onClick={() => setSelectedUnit(u)}
                  >
                    <UnitIcon unit={u} size={28} />
                    <span>{UNIT_LABELS[u]}</span>
                  </button>
                ))}
              </div>
            </>
          );
        })()}

        {open === 'help' && (
          <div className="detail-info" style={{ fontSize: '0.92rem' }}>
            <h3>기본 조작</h3>
            <p>
              내 거점에서 주변 거점으로 드래그하면 병력이 이동·점령합니다. 여러 거점을 연속으로
              드래그해 이동 경로를 지정할 수 있습니다.
            </p>
            <h3>수도(왕) 보호</h3>
            <p>
              일반 드래그 시에는 <strong>왕(수도)이 이동하지 않고 안전하게 거점에 남습니다.</strong>
              수도를 옮기고 싶을 때는 수도 거점을 클릭해 <strong>&quot;수도 고정됨&quot;</strong> 버튼을
              누른 뒤 원하는 거점으로 드래그하세요.
            </p>
            <h3>자동 보급선</h3>
            <p>
              거점을 한 번 클릭해 선택한 상태에서 다시 드래그하면 자동 보급선이 설정됩니다.
              <strong>R</strong> 키를 누르고 있으면 모든 보급선을 보고, <strong>Shift + R</strong>로 모두 해제합니다.
            </p>
            <h3>친구 · 동맹 · 전쟁</h3>
            <p>
              오른쪽 위 <strong>순위</strong>에서 플레이어 이름이나 <strong>[동맹 태그]</strong>를 클릭하면
              친구 요청, 동맹 초대/가입, 평화·휴전·불가침 협정, 전쟁 선포를 할 수 있습니다.
            </p>
            <h3>단축키</h3>
            <p>
              <strong>빈 화면 드래그</strong>: 지도 이동 &nbsp;|&nbsp;{' '}
              <strong>휠 / +,-</strong>: 확대·축소 &nbsp;|&nbsp;{' '}
              <strong>K</strong>: 수도로 이동 &nbsp;|&nbsp;{' '}
              <strong>R</strong>: 보급선 보기
            </p>
          </div>
        )}

        {open === 'about' && (
          <div className="detail-info">
            <p>
              <strong>Kiomet 비공개 공동 서버</strong>는 친구들끼리 하나의 공동 월드에서 실시간으로
              경쟁·동맹·외교를 즐길 수 있도록 구성된 전략 게임입니다.
            </p>
            <p>
              원작 그래픽과 게임성(Softbear, Inc. / AGPL-3.0-or-later)을 유지하며 WebRTC P2P
              기반으로 가볍게 동작합니다.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

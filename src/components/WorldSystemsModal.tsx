import React, { useMemo, useState } from 'react';
import {
  HistoryEventType,
  LawType,
  SocialAction,
  SocialStatePayload,
  VoteChoice,
} from '../game/socialTypes';
import {
  GameSnapshot,
  MAP_REGION_LABELS,
  MapRegion,
  formatTowerCoord,
} from '../game/types';
import { UiIcon } from './Icons';

export type WorldTab = 'congress' | 'merger' | 'history' | 'exile';

const LAW_LABELS: Record<LawType, string> = {
  war_ban: '전쟁 금지령',
  production_rate: '생산량 조정',
  region_protection: '지역 보호령',
  passage_rule: '국경 통행 규칙',
  world_goal: '공동 세계 목표',
  diplomatic_sanction: '외교 제재',
};

const HISTORY_LABELS: Record<HistoryEventType, string> = {
  nation_created: '건국',
  first_territory: '첫 영토',
  capital_captured: '수도 함락',
  merger: '국가 합병',
  independence: '독립 선포',
  alliance_formed: '동맹 창설',
  alliance_disbanded: '동맹 해체',
  war_declared: '전쟁 선포',
  war_ended: '전쟁 종료',
  congress_opened: '의회 개회',
  law_passed: '법안 가결',
  law_rejected: '법안 부결',
  exile_started: '망명 전환',
  exile_restored: '망명 복귀',
  nation_fallen: '국가 멸망',
};

const FLAG_SWATCHES = [
  '#4a89dc',
  '#3b9b7e',
  '#d9822b',
  '#c0392b',
  '#7e5bef',
  '#2f9eb3',
  '#d4a843',
  '#5d6d7e',
];

function formatRemaining(targetMs: number | null | undefined): string {
  if (!targetMs) return '-';
  const diff = Math.max(0, targetMs - Date.now());
  const totalSec = Math.floor(diff / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}시간 ${m}분`;
  if (m > 0) return `${m}분 ${s}초`;
  return `${s}초`;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(
    d.getHours()
  ).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const WorldSystemsModal: React.FC<{
  openTab: WorldTab | null;
  social: SocialStatePayload;
  snapshot: GameSnapshot | null;
  onChangeTab: (tab: WorldTab) => void;
  onClose: () => void;
  onAction: (action: SocialAction) => void;
  onPanToTower: (towerId: number) => void;
}> = ({ openTab, social, snapshot, onChangeTab, onClose, onAction, onPanToTower }) => {
  // Congress proposal form
  const [lawType, setLawType] = useState<LawType>('war_ban');
  const [billTitle, setBillTitle] = useState('');
  const [billDesc, setBillDesc] = useState('');
  const [durationMin, setDurationMin] = useState(20);
  const [multiplier, setMultiplier] = useState(1.25);
  const [region, setRegion] = useState<MapRegion>('CENTER');
  const [passageRule, setPassageRule] = useState<'open' | 'closed' | 'normal'>('closed');
  const [sanctionTargetId, setSanctionTargetId] = useState<number>(0);
  const [goalScore, setGoalScore] = useState(5000);

  // Merger form
  const [mergerTargetId, setMergerTargetId] = useState<number>(0);
  const [mergerName, setMergerName] = useState('');
  const [mergerColor, setMergerColor] = useState(FLAG_SWATCHES[0]);
  const [mergerLeaderMode, setMergerLeaderMode] = useState<'me' | 'target'>('me');
  const [indepName, setIndepName] = useState('');

  // History filters
  const [histTypeFilter, setHistTypeFilter] = useState<string>('all');
  const [histNationFilter, setHistNationFilter] = useState<string>('all');

  const me = useMemo(() => social.accounts.find((a) => a.id === social.meId), [social]);
  const otherActiveAccounts = useMemo(
    () => social.accounts.filter((a) => a.id !== social.meId && a.status === 'approved' && a.nationStatus !== 'merged'),
    [social]
  );

  const myOwnedTowers = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.towers
      .filter((t) => t.ownerId === snapshot.meId)
      .slice(0, 40);
  }, [snapshot]);

  const filteredHistory = useMemo(() => {
    return (social.history ?? []).filter((entry) => {
      if (histTypeFilter !== 'all' && entry.type !== histTypeFilter) return false;
      if (histNationFilter !== 'all') {
        const nid = Number(histNationFilter);
        if (!entry.actorAccountIds.includes(nid)) return false;
      }
      return true;
    });
  }, [social.history, histTypeFilter, histNationFilter]);

  if (!openTab) return null;

  const session = social.congressSession;
  const rules = social.worldRules;
  const myStatus = me?.nationStatus ?? 'active';
  const activeProposals = (social.proposals ?? []).filter((p) => p.status === 'voting');
  const pastProposals = (social.proposals ?? []).filter((p) => p.status !== 'voting').slice(0, 12);

  const myMergers = (social.mergers ?? []).filter(
    (m) => m.proposerId === social.meId || m.targetId === social.meId
  );

  const submitBill = (e: React.FormEvent) => {
    e.preventDefault();
    const title = billTitle.trim() || `${LAW_LABELS[lawType]} 결의안`;
    onAction({
      type: 'congress_propose',
      lawType,
      title,
      description: billDesc.trim(),
      params: {
        durationMinutes: durationMin,
        multiplier: lawType === 'production_rate' ? multiplier : undefined,
        region: lawType === 'region_protection' ? region : undefined,
        passageRule: lawType === 'passage_rule' ? passageRule : undefined,
        targetAccountId: lawType === 'diplomatic_sanction' ? sanctionTargetId || undefined : undefined,
        targetScore: lawType === 'world_goal' ? goalScore : undefined,
      },
    });
    setBillTitle('');
    setBillDesc('');
  };

  const submitMerger = (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = mergerTargetId || otherActiveAccounts[0]?.id;
    if (!targetId) return;
    const target = social.accounts.find((a) => a.id === targetId);
    const name = mergerName.trim() || `${me?.alias ?? ''}·${target?.alias ?? ''} 연합국`;
    onAction({
      type: 'merger_propose',
      targetId,
      proposedName: name,
      proposedFlagColor: mergerColor,
      leaderId: mergerLeaderMode === 'target' ? targetId : social.meId,
    });
    setMergerName('');
  };

  const castVote = (proposalId: number, choice: VoteChoice) => {
    onAction({ type: 'congress_vote', proposalId, choice });
  };

  const myFortifiedCount = myOwnedTowers.filter(
    (t) => t.type === 'Bunker' || t.type === 'Headquarters' || t.type === 'Rampart' || t.type === 'City'
  ).length;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-shell wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            <UiIcon
              name={
                openTab === 'congress'
                  ? 'scale'
                  : openTab === 'merger'
                  ? 'merge'
                  : openTab === 'history'
                  ? 'history'
                  : 'exile'
              }
              size={16}
            />
            세계 질서 · 외교 시스템
          </h2>
          <button type="button" className="btn btn-ghost btn-icon-only" onClick={onClose} aria-label="닫기">
            <UiIcon name="close" size={16} />
          </button>
        </div>

        <div className="modal-tabs">
          <button
            type="button"
            className={`modal-tab ${openTab === 'congress' ? 'active' : ''}`}
            onClick={() => onChangeTab('congress')}
          >
            <UiIcon name="scale" size={13} />
            세계 의회
            {activeProposals.length > 0 && <span className="badge badge-count">{activeProposals.length}</span>}
          </button>
          <button
            type="button"
            className={`modal-tab ${openTab === 'merger' ? 'active' : ''}`}
            onClick={() => onChangeTab('merger')}
          >
            <UiIcon name="merge" size={13} />
            국가 합병
          </button>
          <button
            type="button"
            className={`modal-tab ${openTab === 'history' ? 'active' : ''}`}
            onClick={() => onChangeTab('history')}
          >
            <UiIcon name="history" size={13} />
            세계 역사
          </button>
          <button
            type="button"
            className={`modal-tab ${openTab === 'exile' ? 'active' : ''}`}
            onClick={() => onChangeTab('exile')}
          >
            <UiIcon name="exile" size={13} />
            망명 정부
            {myStatus === 'exiled' && <span className="badge badge-war">활성</span>}
          </button>
        </div>

        <div className="modal-body world-modal-body">
          {/* ==================== 1. WORLD CONGRESS ==================== */}
          {openTab === 'congress' && (
            <div className="ws-stack">
              {/* Active Laws Strip */}
              <div className="ws-section">
                <div className="ws-section-head">
                  <span>발효 중인 세계 법안</span>
                  {session?.active ? (
                    <span className="badge badge-ally">
                      제{session.number}차 의회 진행 중 ({formatRemaining(session.closesAt)} 남음)
                    </span>
                  ) : (
                    <span className="muted-sm">
                      다음 정기 의회: {formatRemaining(social.nextCongressAt)}
                    </span>
                  )}
                </div>
                <div className="ws-rules-grid">
                  <div className="ws-rule-item">
                    <span className="ws-rule-label">전쟁 금지령</span>
                    <strong>{rules.warBannedUntil ? `발효 (${formatRemaining(rules.warBannedUntil)})` : '비활성'}</strong>
                  </div>
                  <div className="ws-rule-item">
                    <span className="ws-rule-label">생산량 배율</span>
                    <strong>
                      {rules.productionEndsAt
                        ? `×${rules.productionMultiplier.toFixed(2)} (${formatRemaining(rules.productionEndsAt)})`
                        : '×1.00 (기본)'}
                    </strong>
                  </div>
                  <div className="ws-rule-item">
                    <span className="ws-rule-label">국경 통행</span>
                    <strong>
                      {rules.passageRule === 'closed'
                        ? `봉쇄 (${formatRemaining(rules.passageEndsAt)})`
                        : rules.passageRule === 'open'
                        ? `개방 (${formatRemaining(rules.passageEndsAt)})`
                        : '일반'}
                    </strong>
                  </div>
                  <div className="ws-rule-item">
                    <span className="ws-rule-label">보호 구역</span>
                    <strong>
                      {rules.protectedRegions.length > 0
                        ? rules.protectedRegions.map((r) => MAP_REGION_LABELS[r.region]).join(', ')
                        : '없음'}
                    </strong>
                  </div>
                </div>
                {rules.worldGoal && (
                  <div className="ws-goal-box">
                    <div className="ws-goal-head">
                      <span>공동 목표: {rules.worldGoal.title}</span>
                      <span>
                        {rules.worldGoal.currentScore ?? 0} / {rules.worldGoal.targetScore}
                      </span>
                    </div>
                    <div className="vote-bar">
                      <div
                        className="vote-bar-yes"
                        style={{
                          width: `${Math.min(100, ((rules.worldGoal.currentScore ?? 0) / rules.worldGoal.targetScore) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                )}
                {!session?.active && (
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => onAction({ type: 'congress_convene' })}
                      disabled={myStatus === 'merged' || myStatus === 'fallen'}
                    >
                      임시 세계 의회 소집
                    </button>
                  </div>
                )}
              </div>

              {/* Active Voting Proposals */}
              {activeProposals.length > 0 && (
                <div className="ws-section">
                  <div className="ws-section-head">진행 중인 법안 투표 (1국가 1표)</div>
                  <div className="ws-list">
                    {activeProposals.map((p) => {
                      const vals = Object.values(p.votes);
                      const yes = vals.filter((v) => v === 'yes').length;
                      const no = vals.filter((v) => v === 'no').length;
                      const abs = vals.filter((v) => v === 'abstain').length;
                      const total = Math.max(1, yes + no);
                      const myVote = p.votes[social.meId];
                      return (
                        <div key={p.id} className="ws-card">
                          <div className="ws-card-head">
                            <div>
                              <span className="badge">{LAW_LABELS[p.lawType]}</span>{' '}
                              <strong>{p.title}</strong>
                            </div>
                            <span className="muted-sm">
                              발의: {p.proposerName} · 기준 {p.threshold > 0.5 ? '60%' : '과반'}
                            </span>
                          </div>
                          {p.description && <div className="muted-sm">{p.description}</div>}
                          <div className="vote-bar" style={{ marginTop: 6 }}>
                            <div className="vote-bar-yes" style={{ width: `${(yes / total) * 100}%` }} />
                            <div className="vote-bar-no" style={{ width: `${(no / total) * 100}%` }} />
                          </div>
                          <div className="ws-card-foot">
                            <span className="muted-sm">
                              찬성 {yes} · 반대 {no} · 기권 {abs}
                            </span>
                            <div className="btn-row">
                              <button
                                type="button"
                                className={`btn btn-sm ${myVote === 'yes' ? 'btn-primary' : ''}`}
                                onClick={() => castVote(p.id, 'yes')}
                              >
                                찬성
                              </button>
                              <button
                                type="button"
                                className={`btn btn-sm ${myVote === 'no' ? 'btn-danger' : ''}`}
                                onClick={() => castVote(p.id, 'no')}
                              >
                                반대
                              </button>
                              <button
                                type="button"
                                className={`btn btn-sm ${myVote === 'abstain' ? 'btn-primary' : ''}`}
                                onClick={() => castVote(p.id, 'abstain')}
                              >
                                기권
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Submit Bill Form */}
              {session?.active && myStatus !== 'merged' && myStatus !== 'fallen' && (
                <form className="ws-section" onSubmit={submitBill}>
                  <div className="ws-section-head">새 법안 상정</div>
                  <div className="ws-form-grid">
                    <label className="field-group">
                      <span className="field-label">법안 유형</span>
                      <select
                        className="field-input"
                        value={lawType}
                        onChange={(e) => setLawType(e.target.value as LawType)}
                      >
                        {(Object.keys(LAW_LABELS) as LawType[]).map((lt) => (
                          <option key={lt} value={lt}>
                            {LAW_LABELS[lt]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field-group">
                      <span className="field-label">법안 제목</span>
                      <input
                        className="field-input"
                        placeholder={`${LAW_LABELS[lawType]} 결의안`}
                        maxLength={48}
                        value={billTitle}
                        onChange={(e) => setBillTitle(e.target.value)}
                      />
                    </label>
                    <label className="field-group">
                      <span className="field-label">지속 시간(분)</span>
                      <input
                        type="number"
                        className="field-input"
                        min={5}
                        max={240}
                        value={durationMin}
                        onChange={(e) => setDurationMin(Number(e.target.value) || 20)}
                      />
                    </label>
                    {lawType === 'production_rate' && (
                      <label className="field-group">
                        <span className="field-label">생산량 배율 (0.5~2.0)</span>
                        <input
                          type="number"
                          step="0.05"
                          className="field-input"
                          min={0.5}
                          max={2.0}
                          value={multiplier}
                          onChange={(e) => setMultiplier(Number(e.target.value) || 1.25)}
                        />
                      </label>
                    )}
                    {lawType === 'region_protection' && (
                      <label className="field-group">
                        <span className="field-label">보호 지역</span>
                        <select
                          className="field-input"
                          value={region}
                          onChange={(e) => setRegion(e.target.value as MapRegion)}
                        >
                          {(Object.keys(MAP_REGION_LABELS) as MapRegion[]).map((r) => (
                            <option key={r} value={r}>
                              {MAP_REGION_LABELS[r]}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {lawType === 'passage_rule' && (
                      <label className="field-group">
                        <span className="field-label">통행 규칙</span>
                        <select
                          className="field-input"
                          value={passageRule}
                          onChange={(e) => setPassageRule(e.target.value as 'open' | 'closed' | 'normal')}
                        >
                          <option value="closed">봉쇄 (비동맹 공격 금지)</option>
                          <option value="open">개방</option>
                          <option value="normal">일반 복귀</option>
                        </select>
                      </label>
                    )}
                    {lawType === 'diplomatic_sanction' && (
                      <label className="field-group">
                        <span className="field-label">제재 대상 국가</span>
                        <select
                          className="field-input"
                          value={sanctionTargetId}
                          onChange={(e) => setSanctionTargetId(Number(e.target.value))}
                        >
                          <option value={0}>선택하세요</option>
                          {otherActiveAccounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.nationName} ({a.alias})
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {lawType === 'world_goal' && (
                      <label className="field-group">
                        <span className="field-label">목표 총점</span>
                        <input
                          type="number"
                          className="field-input"
                          min={500}
                          value={goalScore}
                          onChange={(e) => setGoalScore(Number(e.target.value) || 5000)}
                        />
                      </label>
                    )}
                  </div>
                  <input
                    className="field-input"
                    style={{ marginTop: 6 }}
                    placeholder="제안 사유 및 설명 (선택)"
                    maxLength={140}
                    value={billDesc}
                    onChange={(e) => setBillDesc(e.target.value)}
                  />
                  <div style={{ marginTop: 8 }}>
                    <button type="submit" className="btn btn-primary btn-sm">
                      안건 상정 및 투표 개시
                    </button>
                  </div>
                </form>
              )}

              {/* Past Proposals */}
              {pastProposals.length > 0 && (
                <div className="ws-section">
                  <div className="ws-section-head">최근 의결 기록</div>
                  <div className="ws-list">
                    {pastProposals.map((p) => (
                      <div key={p.id} className="ws-row">
                        <div>
                          <span className={`badge ${p.status === 'passed' ? 'badge-ally' : 'badge-war'}`}>
                            {p.status === 'passed' ? '가결' : '부결'}
                          </span>{' '}
                          <strong>{p.title}</strong>
                        </div>
                        <span className="muted-sm">{p.resultSummary}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ==================== 2. COUNTRY MERGER ==================== */}
          {openTab === 'merger' && (
            <div className="ws-stack">
              {myStatus === 'merged' ? (
                <div className="ws-section">
                  <div className="ws-section-head">합병된 국가 상태</div>
                  <p className="muted-sm">
                    현재 다른 통합 국가로 편입된 상태입니다. 원할 경우 아래에서 독립 국가로 재출범할 수 있습니다.
                  </p>
                  <div className="btn-row" style={{ marginTop: 8 }}>
                    <input
                      className="field-input"
                      placeholder="독립 국가 이름"
                      maxLength={24}
                      value={indepName}
                      onChange={(e) => setIndepName(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => onAction({ type: 'nation_independence', newNationName: indepName })}
                    >
                      독립 선포
                    </button>
                  </div>
                </div>
              ) : (
                <form className="ws-section" onSubmit={submitMerger}>
                  <div className="ws-section-head">국가 합병 제안 (상호 합의 → 양국 최종 확인)</div>
                  <div className="ws-form-grid">
                    <label className="field-group">
                      <span className="field-label">대상 국가</span>
                      <select
                        className="field-input"
                        value={mergerTargetId || otherActiveAccounts[0]?.id || 0}
                        onChange={(e) => setMergerTargetId(Number(e.target.value))}
                      >
                        {otherActiveAccounts.length === 0 && <option value={0}>대상 국가 없음</option>}
                        {otherActiveAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.nationName} ({a.alias})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field-group">
                      <span className="field-label">통합 국가 이름</span>
                      <input
                        className="field-input"
                        placeholder="새 통합 국가명"
                        maxLength={24}
                        value={mergerName}
                        onChange={(e) => setMergerName(e.target.value)}
                      />
                    </label>
                    <label className="field-group">
                      <span className="field-label">통합 대표 국가</span>
                      <select
                        className="field-input"
                        value={mergerLeaderMode}
                        onChange={(e) => setMergerLeaderMode(e.target.value as 'me' | 'target')}
                      >
                        <option value="me">자국 ({me?.alias})</option>
                        <option value="target">상대국</option>
                      </select>
                    </label>
                  </div>
                  <div className="swatch-row">
                    <span className="field-label">국가 색상</span>
                    {FLAG_SWATCHES.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        className={`flag-swatch ${mergerColor === hex ? 'selected' : ''}`}
                        style={{ backgroundColor: hex }}
                        onClick={() => setMergerColor(hex)}
                        aria-label={hex}
                      />
                    ))}
                  </div>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={otherActiveAccounts.length === 0}
                    style={{ marginTop: 8 }}
                  >
                    합병 제안 보내기
                  </button>
                </form>
              )}

              {/* Pending / Recent Merger Proposals */}
              <div className="ws-section">
                <div className="ws-section-head">진행 중 · 내 합병 절차</div>
                {myMergers.length === 0 ? (
                  <div className="muted-sm">진행 중인 합병 제안이 없습니다.</div>
                ) : (
                  <div className="ws-list">
                    {myMergers.map((m) => {
                      const proposer = social.accounts.find((a) => a.id === m.proposerId);
                      const target = social.accounts.find((a) => a.id === m.targetId);
                      const isTarget = m.targetId === social.meId;
                      const myConfirmed =
                        (m.proposerId === social.meId && m.proposerConfirmed) ||
                        (m.targetId === social.meId && m.targetConfirmed);
                      return (
                        <div key={m.id} className="ws-card">
                          <div className="ws-card-head">
                            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span className="flag-dot" style={{ backgroundColor: m.proposedFlagColor }} />
                              <strong>{m.proposedName}</strong>
                            </span>
                            <span className="badge">{m.status}</span>
                          </div>
                          <div className="muted-sm">
                            {proposer?.nationName} ↔ {target?.nationName} · 대표:{' '}
                            {social.accounts.find((a) => a.id === m.leaderId)?.alias ?? '-'}
                          </div>
                          <div className="btn-row" style={{ marginTop: 6 }}>
                            {m.status === 'proposed' && isTarget && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  onClick={() => onAction({ type: 'merger_respond', mergerId: m.id, accept: true })}
                                >
                                  제안 수락
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-danger btn-sm"
                                  onClick={() => onAction({ type: 'merger_respond', mergerId: m.id, accept: false })}
                                >
                                  거절
                                </button>
                              </>
                            )}
                            {m.status === 'confirming' && (
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={myConfirmed}
                                onClick={() => onAction({ type: 'merger_confirm', mergerId: m.id })}
                              >
                                {myConfirmed ? '상대 확인 대기 중' : '최종 합병 확정'}
                              </button>
                            )}
                            {(m.status === 'proposed' || m.status === 'confirming') && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => onAction({ type: 'merger_cancel', mergerId: m.id })}
                              >
                                취소
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Completed Merged Records */}
              {(social.mergedRecords ?? []).length > 0 && (
                <div className="ws-section">
                  <div className="ws-section-head">완료된 국가 합병 기록</div>
                  <div className="ws-list">
                    {social.mergedRecords.map((r) => (
                      <div key={r.id} className="ws-row">
                        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span className="flag-dot" style={{ backgroundColor: r.newFlagColor }} />
                          <strong>{r.newNationName}</strong>
                          <span className="muted-sm">
                            ({r.survivorPrevName} + {r.absorbedPrevName})
                          </span>
                        </span>
                        <span className="muted-sm">
                          거점 {r.transferredTowers}개 이관 · {formatTime(r.mergedAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ==================== 3. WORLD HISTORY ==================== */}
          {openTab === 'history' && (
            <div className="ws-stack">
              <div className="filter-row">
                <select
                  className="field-input"
                  value={histTypeFilter}
                  onChange={(e) => setHistTypeFilter(e.target.value)}
                >
                  <option value="all">모든 사건</option>
                  {(Object.keys(HISTORY_LABELS) as HistoryEventType[]).map((t) => (
                    <option key={t} value={t}>
                      {HISTORY_LABELS[t]}
                    </option>
                  ))}
                </select>
                <select
                  className="field-input"
                  value={histNationFilter}
                  onChange={(e) => setHistNationFilter(e.target.value)}
                >
                  <option value="all">모든 국가</option>
                  {social.accounts.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.nationName} ({a.alias})
                    </option>
                  ))}
                </select>
              </div>
              <div className="ws-list history-list">
                {filteredHistory.length === 0 ? (
                  <div className="muted-sm" style={{ padding: 12 }}>
                    조건에 해당하는 역사 기록이 없습니다.
                  </div>
                ) : (
                  filteredHistory.map((h) => (
                    <div key={h.id} className="history-item">
                      <div className="history-meta">
                        <span className="badge">{HISTORY_LABELS[h.type]}</span>
                        <span className="muted-sm">{formatTime(h.timestamp)}</span>
                        {h.territoryLabel && (
                          <span className="muted-sm">[{h.territoryLabel}]</span>
                        )}
                      </div>
                      <div className="history-summary">{h.summary}</div>
                      <div className="history-result">
                        <span>{h.result}</span>
                        {h.actorNames.length > 0 && (
                          <span className="muted-sm">{h.actorNames.join(' · ')}</span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* ==================== 4. GOVERNMENT IN EXILE ==================== */}
          {openTab === 'exile' && (
            <div className="ws-stack">
              <div className="ws-section">
                <div className="ws-section-head">
                  <span>현재 국가 체제</span>
                  <span
                    className={`badge ${
                      myStatus === 'exiled'
                        ? 'badge-war'
                        : myStatus === 'active'
                        ? 'badge-ally'
                        : ''
                    }`}
                  >
                    {myStatus === 'exiled'
                      ? '망명 정부'
                      : myStatus === 'merged'
                      ? '합병 편입'
                      : myStatus === 'fallen'
                      ? '멸망'
                      : '정상 주권국'}
                  </span>
                </div>

                {myStatus !== 'exiled' ? (
                  <p className="muted-sm">
                    수도가 함락되면 국가가 즉시 삭제되지 않고 망명 정부로 전환됩니다. 잔존 영토와 동맹, 외교 관계는 유지되며 기존 수도 탈환 또는 임시 수도 재건으로 복귀할 수 있습니다.
                  </p>
                ) : (
                  <>
                    <div className="error-banner" style={{ marginBottom: 8 }}>
                      망명 정부 페널티 적용 중: 병력 생산 및 점수 획득률 50%
                      {snapshot?.exileGraceEndsAt && (
                        <span> · 무영토 유예 남은 시간: {formatRemaining(snapshot.exileGraceEndsAt)}</span>
                      )}
                    </div>
                    <div className="ws-rules-grid">
                      <div className="ws-rule-item">
                        <span className="ws-rule-label">잔존 거점</span>
                        <strong>{myOwnedTowers.length}개 (복귀 조건: 5개 이상)</strong>
                      </div>
                      <div className="ws-rule-item">
                        <span className="ws-rule-label">요새화 거점</span>
                        <strong>{myFortifiedCount}개 (3거점 + 요새 1개 시 복귀)</strong>
                      </div>
                      <div className="ws-rule-item">
                        <span className="ws-rule-label">원래 수도 위치</span>
                        <strong>
                          {snapshot?.exileOriginTowerId != null
                            ? formatTowerCoord(snapshot.exileOriginTowerId)
                            : '기록 없음'}
                        </strong>
                      </div>
                      <div className="ws-rule-item">
                        <span className="ws-rule-label">임시 수도</span>
                        <strong>
                          {snapshot?.tempCapitalTowerId != null
                            ? formatTowerCoord(snapshot.tempCapitalTowerId)
                            : '미지정'}
                        </strong>
                      </div>
                    </div>
                    <div className="btn-row" style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => onAction({ type: 'exile_request_support' })}
                      >
                        동맹 · 국제사회 지원 요청
                      </button>
                      {snapshot?.exileOriginTowerId != null && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            onPanToTower(snapshot.exileOriginTowerId!);
                            onClose();
                          }}
                        >
                          구 수도 위치 이동
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>

              {myStatus === 'exiled' && (
                <div className="ws-section">
                  <div className="ws-section-head">잔존 거점 — 임시 수도 지정</div>
                  {myOwnedTowers.length === 0 ? (
                    <div className="muted-sm">보유 중인 잔존 거점이 없습니다. 동맹의 지원으로 영토를 수복하세요.</div>
                  ) : (
                    <div className="ws-list">
                      {myOwnedTowers.map((t) => {
                        const isTemp = snapshot?.tempCapitalTowerId === t.id;
                        return (
                          <div key={t.id} className="ws-row">
                            <span>
                              <strong>{t.type}</strong> · {formatTowerCoord(t.id)}
                              {isTemp && <span className="badge badge-ally" style={{ marginLeft: 6 }}>임시 수도</span>}
                            </span>
                            <div className="btn-row">
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => {
                                  onPanToTower(t.id);
                                  onClose();
                                }}
                              >
                                이동
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={isTemp}
                                onClick={() => onAction({ type: 'exile_set_temp_capital', towerId: t.id })}
                              >
                                임시 수도 지정
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

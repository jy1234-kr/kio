import React, { useEffect, useState } from 'react';
import { diplomacyLabel } from '../game/socialStore';
import {
  AccountStatus,
  AllianceSummary,
  DiplomacyStatus,
  SocialAction,
  SocialStatePayload,
} from '../game/socialTypes';
import { GameSnapshot } from '../game/types';
import { UiIcon } from './Icons';

export type SocialModalState =
  | { kind: 'player'; accountId: number }
  | { kind: 'alliance'; allianceId?: number }
  | { kind: 'friends' }
  | { kind: 'admin' }
  | null;

type AllianceTab = 'info' | 'rank' | 'diplomacy' | 'wars';

function relationBadgeClass(status: DiplomacyStatus | 'ally' | 'self'): string {
  if (status === 'war') return 'badge badge-war';
  if (status === 'ally' || status === 'self') return 'badge badge-ally';
  if (status === 'peace' || status === 'truce' || status === 'nap') return 'badge badge-peace';
  return 'badge';
}

export const SocialModals: React.FC<{
  modal: SocialModalState;
  social: SocialStatePayload;
  snapshot: GameSnapshot | null;
  onClose: () => void;
  onAction: (action: SocialAction) => void;
  onOpenModal: (next: SocialModalState) => void;
  onNotify?: (kind: 'info' | 'error', title: string, detail?: string) => void;
}> = ({ modal, social, snapshot, onClose, onAction, onOpenModal, onNotify }) => {
  const [alTab, setAlTab] = useState<AllianceTab>('info');
  const [alName, setAlName] = useState('');
  const [alTag, setAlTag] = useState('');
  const [alDesc, setAlDesc] = useState('');
  const [alMsg, setAlMsg] = useState('');
  const [alAnn, setAlAnn] = useState(false);
  const [warReason, setWarReason] = useState('');
  const [inviteLabel, setInviteLabel] = useState('친구 초대');
  const [inviteMaxUses, setInviteMaxUses] = useState(30);
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);
  const [createdInviteCode, setCreatedInviteCode] = useState<string | null>(null);
  const [issuedTempPin, setIssuedTempPin] = useState<{ alias: string; pin: string } | null>(null);
  const [adminMsg, setAdminMsg] = useState('');

  useEffect(() => {
    if (modal?.kind === 'alliance') {
      setAlTab('info');
    }
  }, [modal?.kind, modal && modal.kind === 'alliance' ? modal.allianceId : undefined]);

  if (!modal) return null;

  const me = social.accounts.find((a) => a.id === social.meId);
  const myAlliance = social.alliances.find((al) => al.members.some((m) => m.accountId === social.meId)) ?? null;
  const myRole = myAlliance?.members.find((m) => m.accountId === social.meId)?.role ?? null;
  const isOfficer = myRole === 'leader' || myRole === 'officer';
  const isLeader = myRole === 'leader';

  const getPlayerStats = (accountId: number) => {
    const idx = snapshot?.players.findIndex((p) => p.id === accountId) ?? -1;
    const p = idx >= 0 ? snapshot!.players[idx] : null;
    return { rank: idx >= 0 ? idx + 1 : '-', score: p?.score ?? 0, towers: p?.towerCount ?? 0 };
  };

  const getDiplomacy = (alA: number, alB: number) => {
    const x = Math.min(alA, alB);
    const y = Math.max(alA, alB);
    return social.diplomacy.find((d) => d.allianceA === x && d.allianceB === y) ?? null;
  };

  const createInvite = async () => {
    setAdminMsg('');
    const res = await fetch('/api/admin/invites', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: inviteLabel, maxUses: inviteMaxUses, expiresInHours: 168 }),
    });
    const data = (await res.json()) as { rawToken?: string; error?: string };
    if (!res.ok || !data.rawToken) {
      setAdminMsg(data.error || '초대 코드 생성 실패');
      return;
    }
    setCreatedInviteCode(data.rawToken);
    setCreatedInviteUrl(`${window.location.origin}/?invite=${data.rawToken}`);
    onNotify?.('info', '초대 코드 발급 완료', `코드: ${data.rawToken}`);
  };

  const revokeInvite = async (id: number) => {
    await fetch(`/api/admin/invites/${id}`, { method: 'DELETE' });
    onNotify?.('info', '초대 코드가 폐기되었습니다.');
  };

  const setAccountStatus = async (accountId: number, status: AccountStatus) => {
    await fetch(`/api/admin/accounts/${accountId}/status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  };

  const toggleRequireApproval = async (next: boolean) => {
    await fetch('/api/admin/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requireApproval: next }),
    });
  };

  const resetUserPin = async (accountId: number) => {
    setAdminMsg('');
    const res = await fetch(`/api/admin/accounts/${accountId}/reset-pin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = (await res.json()) as { ok?: boolean; alias?: string; tempPin?: string; error?: string };
    if (!res.ok || !data.tempPin) {
      setAdminMsg(data.error || '임시 비밀번호 발급 실패');
      return;
    }
    setIssuedTempPin({ alias: data.alias ?? `#${accountId}`, pin: data.tempPin });
    onNotify?.('info', '임시 비밀번호 발급 완료', `${data.alias}: ${data.tempPin}`);
  };

  const headerIcon =
    modal.kind === 'player'
      ? 'friends'
      : modal.kind === 'alliance'
      ? 'alliance'
      : modal.kind === 'friends'
      ? 'friends'
      : 'admin';

  const headerTitle =
    modal.kind === 'player'
      ? '플레이어 프로필'
      : modal.kind === 'alliance'
      ? '동맹 · 외교'
      : modal.kind === 'friends'
      ? '친구 및 차단'
      : '서버 관리';

  const activeWars = social.wars.filter((w) => w.active);
  const warHistory = social.wars.filter((w) => !w.active);
  const viewedAlliance: AllianceSummary | null =
    modal.kind === 'alliance'
      ? modal.allianceId
        ? social.alliances.find((a) => a.id === modal.allianceId) ?? null
        : myAlliance
      : null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className={`modal-shell ${modal.kind === 'player' || modal.kind === 'friends' ? 'narrow' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2>
            <UiIcon name={headerIcon} size={16} />
            {headerTitle}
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

        {/* Alliance Tab Bar */}
        {modal.kind === 'alliance' && (
          <div className="tab-bar">
            <button
              type="button"
              className={`tab-btn ${alTab === 'info' ? 'active' : ''}`}
              onClick={() => setAlTab('info')}
            >
              <UiIcon name="alliance" size={13} />
              동맹 정보
            </button>
            <button
              type="button"
              className={`tab-btn ${alTab === 'rank' ? 'active' : ''}`}
              onClick={() => setAlTab('rank')}
            >
              <UiIcon name="flag" size={13} />
              동맹 순위
              <span className="badge tabular">{social.alliances.length}</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${alTab === 'diplomacy' ? 'active' : ''}`}
              onClick={() => setAlTab('diplomacy')}
            >
              <UiIcon name="peace" size={13} />
              외교 현황
            </button>
            <button
              type="button"
              className={`tab-btn ${alTab === 'wars' ? 'active' : ''}`}
              onClick={() => setAlTab('wars')}
            >
              <UiIcon name="war" size={13} />
              전쟁 기록
              {activeWars.length > 0 && <span className="badge badge-war tabular">{activeWars.length}</span>}
            </button>
          </div>
        )}

        <div className="modal-body">
          {/* 1. Player Profile */}
          {modal.kind === 'player' && (() => {
            const target = social.accounts.find((a) => a.id === modal.accountId);
            if (!target) return <div className="muted-sm">플레이어를 찾을 수 없습니다.</div>;
            const stats = getPlayerStats(target.id);
            const targetAlliance = social.alliances.find((al) => al.id === target.allianceId) ?? null;
            const isMe = target.id === social.meId;
            const isFriend = social.friends.includes(target.id);
            const isBlocked = social.blocked.includes(target.id);
            const incomingReq = social.incomingFriendRequests.find((r) => r.fromId === target.id);
            const outgoingReq = social.outgoingFriendRequests.find((r) => r.toId === target.id);
            const dip =
              myAlliance && targetAlliance && myAlliance.id !== targetAlliance.id
                ? getDiplomacy(myAlliance.id, targetAlliance.id)
                : null;
            const relStatus: DiplomacyStatus | 'ally' | 'self' = isMe
              ? 'self'
              : myAlliance && targetAlliance && myAlliance.id === targetAlliance.id
              ? 'ally'
              : dip
              ? dip.status
              : 'neutral';
            const relLabel = isMe
              ? '본인'
              : relStatus === 'ally'
              ? '같은 동맹'
              : diplomacyLabel(relStatus as DiplomacyStatus);

            return (
              <>
                <div className="profile-banner">
                  <div>
                    <div className="profile-name-row">
                      <span className={`online-dot ${target.online ? 'on' : ''}`} />
                      <span>{target.alias}</span>
                      {targetAlliance && (
                        <button
                          type="button"
                          className="tag-btn"
                          onClick={() => onOpenModal({ kind: 'alliance', allianceId: targetAlliance.id })}
                        >
                          [{targetAlliance.tag}]
                        </button>
                      )}
                    </div>
                    <div className="muted-sm" style={{ marginTop: 2 }}>{target.nationName}</div>
                  </div>
                  <div className="action-row">
                    <span className={relationBadgeClass(relStatus)}>{relLabel}</span>
                    <span className={`badge ${target.online ? 'badge-peace' : ''}`}>
                      {target.online ? '온라인' : '오프라인'}
                    </span>
                  </div>
                </div>

                <div className="profile-stats-grid">
                  <div className="stat-box"><span>순위</span><strong>#{stats.rank}</strong></div>
                  <div className="stat-box"><span>점수</span><strong>{stats.score}</strong></div>
                  <div className="stat-box"><span>보유 거점</span><strong>{stats.towers}</strong></div>
                  <div className="stat-box"><span>외교 관계</span><strong>{relLabel}</strong></div>
                </div>

                {targetAlliance && (
                  <div className="sub-card">
                    <div className="section-head">
                      <span>소속 동맹</span>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => onOpenModal({ kind: 'alliance', allianceId: targetAlliance.id })}
                      >
                        동맹 상세 보기
                      </button>
                    </div>
                    <div className="list-row" style={{ borderBottom: 'none', padding: 0 }}>
                      <span>
                        <strong className="text-gold">[{targetAlliance.tag}]</strong> {targetAlliance.name}
                      </span>
                      <span className="muted-sm tabular">
                        {targetAlliance.memberCount}명 · {targetAlliance.wins}승 {targetAlliance.losses}패
                      </span>
                    </div>
                  </div>
                )}

                {!isMe && (
                  <div className="sub-card">
                    <div className="section-head"><span>상호작용</span></div>
                    <div className="action-row">
                      {isFriend ? (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => onAction({ type: 'friend_remove', targetId: target.id })}
                        >
                          친구 삭제
                        </button>
                      ) : incomingReq ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => onAction({ type: 'friend_accept', requestId: incomingReq.id })}
                          >
                            친구 요청 수락
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => onAction({ type: 'friend_reject', requestId: incomingReq.id })}
                          >
                            거절
                          </button>
                        </>
                      ) : outgoingReq ? (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => onAction({ type: 'friend_reject', requestId: outgoingReq.id })}
                        >
                          친구 요청 취소
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => onAction({ type: 'friend_request', targetId: target.id })}
                        >
                          <UiIcon name="friends" size={13} />
                          친구 추가
                        </button>
                      )}

                      {myAlliance && isOfficer && !targetAlliance && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => onAction({ type: 'alliance_invite', allianceId: myAlliance.id, targetId: target.id })}
                        >
                          <UiIcon name="alliance" size={13} />
                          동맹 초대
                        </button>
                      )}

                      {!myAlliance && targetAlliance && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => onAction({ type: 'alliance_join_request', allianceId: targetAlliance.id })}
                        >
                          동맹 가입 요청
                        </button>
                      )}

                      {myAlliance && isOfficer && targetAlliance && targetAlliance.id !== myAlliance.id && dip?.status !== 'war' && (
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={() => onAction({ type: 'war_declare', targetAllianceId: targetAlliance.id, reason: warReason || '영토 분쟁' })}
                        >
                          <UiIcon name="war" size={13} />
                          전쟁 선포
                        </button>
                      )}

                      <button
                        type="button"
                        className="btn"
                        onClick={() => onAction({ type: 'block_toggle', targetId: target.id, block: !isBlocked })}
                      >
                        {isBlocked ? '차단 해제' : '차단'}
                      </button>
                    </div>
                  </div>
                )}
              </>
            );
          })()}

          {/* 2. Friends & Blocks */}
          {modal.kind === 'friends' && (
            <>
              <div className="sub-card">
                <div className="section-head">
                  <span>받은 친구 요청</span>
                  <span className="badge tabular">{social.incomingFriendRequests.length}</span>
                </div>
                {social.incomingFriendRequests.length === 0 ? (
                  <div className="muted-sm">받은 친구 요청이 없습니다.</div>
                ) : (
                  <div className="list-table">
                    {social.incomingFriendRequests.map((r) => {
                      const from = social.accounts.find((a) => a.id === r.fromId);
                      return (
                        <div key={r.id} className="list-row">
                          <span>
                            <strong>{from?.alias ?? `#${r.fromId}`}</strong>{' '}
                            <span className="muted-sm">{from?.nationName}</span>
                          </span>
                          <div className="action-row">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => onAction({ type: 'friend_accept', requestId: r.id })}
                            >
                              수락
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => onAction({ type: 'friend_reject', requestId: r.id })}
                            >
                              거절
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="sub-card">
                <div className="section-head">
                  <span>친구 목록</span>
                  <span className="badge tabular">{social.friends.length}</span>
                </div>
                {social.friends.length === 0 ? (
                  <div className="muted-sm">우측 상단 순위에서 플레이어 이름을 클릭해 친구를 추가하세요.</div>
                ) : (
                  <div className="list-table">
                    {social.friends.map((fid) => {
                      const acc = social.accounts.find((a) => a.id === fid);
                      if (!acc) return null;
                      return (
                        <div key={fid} className="list-row">
                          <button
                            type="button"
                            className="list-row-btn"
                            onClick={() => onOpenModal({ kind: 'player', accountId: acc.id })}
                          >
                            <span className={`online-dot ${acc.online ? 'on' : ''}`} />
                            <strong>{acc.alias}</strong>
                            <span className="muted-sm">{acc.nationName}</span>
                          </button>
                          <div className="action-row">
                            <span className={`badge ${acc.online ? 'badge-peace' : ''}`}>
                              {acc.online ? '온라인' : '오프라인'}
                            </span>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => onAction({ type: 'friend_remove', targetId: fid })}
                            >
                              삭제
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {social.outgoingFriendRequests.length > 0 && (
                <div className="sub-card">
                  <div className="section-head">
                    <span>보낸 요청</span>
                    <span className="badge tabular">{social.outgoingFriendRequests.length}</span>
                  </div>
                  <div className="list-table">
                    {social.outgoingFriendRequests.map((r) => {
                      const to = social.accounts.find((a) => a.id === r.toId);
                      return (
                        <div key={r.id} className="list-row">
                          <span>{to?.alias ?? `#${r.toId}`}</span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onAction({ type: 'friend_reject', requestId: r.id })}
                          >
                            취소
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {social.blocked.length > 0 && (
                <div className="sub-card">
                  <div className="section-head">
                    <span>차단 목록</span>
                    <span className="badge tabular">{social.blocked.length}</span>
                  </div>
                  <div className="list-table">
                    {social.blocked.map((bid) => {
                      const acc = social.accounts.find((a) => a.id === bid);
                      return (
                        <div key={bid} className="list-row">
                          <span>{acc?.alias ?? `#${bid}`}</span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onAction({ type: 'block_toggle', targetId: bid, block: false })}
                          >
                            차단 해제
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}

          {/* 3. Alliance & Diplomacy Tabs */}
          {modal.kind === 'alliance' && alTab === 'info' && (() => {
            const myInvites = social.allianceRequests.filter((r) => r.kind === 'invite' && r.accountId === social.meId);
            const joinReqs =
              viewedAlliance && viewedAlliance.id === myAlliance?.id
                ? social.allianceRequests.filter((r) => r.kind === 'join' && r.allianceId === viewedAlliance.id)
                : [];
            const viewedRank = viewedAlliance
              ? social.alliances.findIndex((a) => a.id === viewedAlliance.id) + 1
              : 0;

            return (
              <>
                {!myAlliance && myInvites.length > 0 && (
                  <div className="sub-card">
                    <div className="section-head">
                      <span>받은 동맹 초대</span>
                      <span className="badge badge-blue tabular">{myInvites.length}</span>
                    </div>
                    <div className="list-table">
                      {myInvites.map((r) => {
                        const al = social.alliances.find((a) => a.id === r.allianceId);
                        return (
                          <div key={r.id} className="list-row">
                            <span>
                              <strong className="text-gold">[{al?.tag}]</strong> {al?.name}
                            </span>
                            <div className="action-row">
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => onAction({ type: 'alliance_respond_request', requestId: r.id, accept: true })}
                              >
                                수락
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => onAction({ type: 'alliance_respond_request', requestId: r.id, accept: false })}
                              >
                                거절
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {!myAlliance && !viewedAlliance && (
                  <div className="sub-card">
                    <div className="section-head"><span>새 동맹 창설</span></div>
                    <div className="form-grid-inline">
                      <input
                        className="field-input"
                        placeholder="동맹 이름 (예: 북부 연방)"
                        maxLength={24}
                        value={alName}
                        onChange={(e) => setAlName(e.target.value)}
                      />
                      <input
                        className="field-input"
                        style={{ maxWidth: 110 }}
                        placeholder="태그 (2~4자)"
                        maxLength={4}
                        value={alTag}
                        onChange={(e) => setAlTag(e.target.value.toUpperCase())}
                      />
                    </div>
                    <div className="form-grid-inline">
                      <input
                        className="field-input"
                        placeholder="동맹 설명 (선택)"
                        maxLength={120}
                        value={alDesc}
                        onChange={(e) => setAlDesc(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => {
                          onAction({ type: 'alliance_create', name: alName, tag: alTag, description: alDesc });
                          setAlName('');
                          setAlTag('');
                          setAlDesc('');
                        }}
                      >
                        창설
                      </button>
                    </div>
                  </div>
                )}

                {viewedAlliance && (() => {
                  const isMine = myAlliance?.id === viewedAlliance.id;
                  const dip = myAlliance && !isMine ? getDiplomacy(myAlliance.id, viewedAlliance.id) : null;
                  const leaderAcc = social.accounts.find((a) => a.id === viewedAlliance.leaderId);

                  return (
                    <>
                      <div className="profile-banner">
                        <div>
                          <div className="profile-name-row">
                            <span className="text-gold">[{viewedAlliance.tag}]</span>
                            <span>{viewedAlliance.name}</span>
                          </div>
                          <div className="muted-sm" style={{ marginTop: 2 }}>
                            {viewedAlliance.description || '등록된 설명이 없습니다.'}
                          </div>
                        </div>
                        <div className="action-row">
                          <span className="badge badge-blue tabular">순위 #{viewedRank || '-'}</span>
                          {!isMine && myAlliance && (
                            <span className={relationBadgeClass(dip?.status ?? 'neutral')}>
                              {diplomacyLabel(dip?.status ?? 'neutral')}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="profile-stats-grid">
                        <div className="stat-box"><span>동맹장</span><strong style={{ fontSize: 12.5 }}>{leaderAcc?.alias ?? '-'}</strong></div>
                        <div className="stat-box"><span>총 점수</span><strong>{viewedAlliance.score}</strong></div>
                        <div className="stat-box"><span>보유 거점</span><strong>{viewedAlliance.towerCount}</strong></div>
                        <div className="stat-box"><span>전쟁 전적</span><strong>{viewedAlliance.wins}승 {viewedAlliance.losses}패</strong></div>
                      </div>

                      {viewedAlliance.announcement && (
                        <div className="announcement-box">
                          <strong>공지:</strong> {viewedAlliance.announcement}
                        </div>
                      )}

                      {!isMine && myAlliance && isOfficer && (
                        <div className="sub-card">
                          <div className="section-head"><span>외교 조치</span></div>
                          <div className="action-row">
                            <button type="button" className="btn btn-sm" onClick={() => onAction({ type: 'diplomacy_propose', targetAllianceId: viewedAlliance.id, status: 'peace' })}>
                              평화 협정 제안
                            </button>
                            <button type="button" className="btn btn-sm" onClick={() => onAction({ type: 'diplomacy_propose', targetAllianceId: viewedAlliance.id, status: 'truce', durationHours: 24 })}>
                              휴전 제안 (24시간)
                            </button>
                            <button type="button" className="btn btn-sm" onClick={() => onAction({ type: 'diplomacy_propose', targetAllianceId: viewedAlliance.id, status: 'nap', durationHours: 72 })}>
                              불가침 제안 (72시간)
                            </button>
                          </div>
                          <div className="form-grid-inline">
                            <input
                              className="field-input"
                              placeholder="전쟁 선포 사유"
                              value={warReason}
                              onChange={(e) => setWarReason(e.target.value)}
                            />
                            <button
                              type="button"
                              className="btn btn-danger"
                              onClick={() => onAction({ type: 'war_declare', targetAllianceId: viewedAlliance.id, reason: warReason || '영토 분쟁' })}
                            >
                              <UiIcon name="war" size={13} />
                              전쟁 선포
                            </button>
                          </div>
                        </div>
                      )}

                      {!isMine && myAlliance && isOfficer && dip?.proposedStatus && dip.proposedBy !== myAlliance.id && (
                        <div className="proposal-box">
                          <span>상대 동맹 외교 제안: <strong>{diplomacyLabel(dip.proposedStatus)}</strong></span>
                          <div className="action-row">
                            <button type="button" className="btn btn-primary btn-sm" onClick={() => onAction({ type: 'diplomacy_respond', targetAllianceId: viewedAlliance.id, accept: true })}>수락</button>
                            <button type="button" className="btn btn-sm" onClick={() => onAction({ type: 'diplomacy_respond', targetAllianceId: viewedAlliance.id, accept: false })}>거절</button>
                          </div>
                        </div>
                      )}

                      {!isMine && !myAlliance && (
                        <div className="action-row">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => onAction({ type: 'alliance_join_request', allianceId: viewedAlliance.id })}
                          >
                            동맹 가입 신청
                          </button>
                        </div>
                      )}

                      <div className="sub-card">
                        <div className="section-head">
                          <span>동맹원 목록</span>
                          <span className="badge tabular">{viewedAlliance.memberCount}명</span>
                        </div>
                        <div className="list-table">
                          {viewedAlliance.members.map((m) => {
                            const acc = social.accounts.find((a) => a.id === m.accountId);
                            const roleText = m.role === 'leader' ? '동맹장' : m.role === 'officer' ? '관리자' : '동맹원';
                            return (
                              <div key={m.accountId} className="list-row">
                                <button
                                  type="button"
                                  className="list-row-btn"
                                  onClick={() => onOpenModal({ kind: 'player', accountId: m.accountId })}
                                >
                                  <span className={`online-dot ${acc?.online ? 'on' : ''}`} />
                                  <strong>{acc?.alias ?? `#${m.accountId}`}</strong>
                                  <span className="muted-sm">{acc?.nationName}</span>
                                  <span className={`badge ${m.role === 'leader' ? 'badge-gold' : m.role === 'officer' ? 'badge-blue' : ''}`}>
                                    {roleText}
                                  </span>
                                </button>
                                {isMine && m.accountId !== social.meId && (
                                  <div className="action-row">
                                    {isLeader && m.role === 'member' && (
                                      <button type="button" className="btn btn-sm" onClick={() => onAction({ type: 'alliance_set_role', targetId: m.accountId, role: 'officer' })}>관리자 지정</button>
                                    )}
                                    {isLeader && m.role === 'officer' && (
                                      <button type="button" className="btn btn-sm" onClick={() => onAction({ type: 'alliance_set_role', targetId: m.accountId, role: 'member' })}>권한 해제</button>
                                    )}
                                    {isOfficer && m.role !== 'leader' && (
                                      <button type="button" className="btn btn-danger btn-sm" onClick={() => onAction({ type: 'alliance_kick', targetId: m.accountId })}>추방</button>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {isMine && isOfficer && joinReqs.length > 0 && (
                        <div className="sub-card">
                          <div className="section-head">
                            <span>가입 신청</span>
                            <span className="badge badge-blue tabular">{joinReqs.length}</span>
                          </div>
                          <div className="list-table">
                            {joinReqs.map((r) => {
                              const acc = social.accounts.find((a) => a.id === r.accountId);
                              return (
                                <div key={r.id} className="list-row">
                                  <span>{acc?.alias ?? `#${r.accountId}`}</span>
                                  <div className="action-row">
                                    <button type="button" className="btn btn-primary btn-sm" onClick={() => onAction({ type: 'alliance_respond_request', requestId: r.id, accept: true })}>승인</button>
                                    <button type="button" className="btn btn-sm" onClick={() => onAction({ type: 'alliance_respond_request', requestId: r.id, accept: false })}>거절</button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {isMine && (
                        <div className="sub-card">
                          <div className="section-head"><span>동맹 채팅 · 공지</span></div>
                          <div className="chat-log boxed">
                            {social.allianceMessages.length === 0 ? (
                              <div className="muted-sm">아직 동맹 메시지가 없습니다.</div>
                            ) : (
                              social.allianceMessages.slice(-20).map((msg) => (
                                <div key={msg.id} className={`chat-msg ${msg.isAnnouncement ? 'system' : ''}`}>
                                  <strong>{msg.isAnnouncement ? '[공지] ' : ''}{msg.authorAlias}:</strong> {msg.text}
                                </div>
                              ))
                            )}
                          </div>
                          <div className="form-grid-inline">
                            <input
                              className="field-input"
                              placeholder="동맹 메시지 입력..."
                              value={alMsg}
                              onChange={(e) => setAlMsg(e.target.value)}
                            />
                            {isOfficer && (
                              <label className="check-label">
                                <input type="checkbox" checked={alAnn} onChange={(e) => setAlAnn(e.target.checked)} />
                                공지
                              </label>
                            )}
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => {
                                if (!alMsg.trim()) return;
                                onAction({ type: 'alliance_message', text: alMsg, isAnnouncement: alAnn });
                                setAlMsg('');
                              }}
                            >
                              전송
                            </button>
                          </div>
                          <div className="action-row" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
                            <button type="button" className="btn btn-sm" onClick={() => onAction({ type: 'alliance_leave' })}>동맹 탈퇴</button>
                            {isLeader && (
                              <button type="button" className="btn btn-danger btn-sm" onClick={() => onAction({ type: 'alliance_disband' })}>동맹 해체</button>
                            )}
                          </div>
                        </div>
                      )}
                    </>
                  );
                })()}
              </>
            );
          })()}

          {modal.kind === 'alliance' && alTab === 'rank' && (
            <div className="sub-card">
              <div className="section-head">
                <span>전체 동맹 순위</span>
                <span className="badge tabular">{social.alliances.length}개</span>
              </div>
              {social.alliances.length === 0 ? (
                <div className="muted-sm">창설된 동맹이 없습니다.</div>
              ) : (
                <div className="list-table">
                  {social.alliances.map((al, i) => {
                    const isMine = myAlliance?.id === al.id;
                    const dip = myAlliance && !isMine ? getDiplomacy(myAlliance.id, al.id) : null;
                    return (
                      <div key={al.id} className={`list-row ${dip?.status === 'war' ? 'war-row' : ''}`}>
                        <button
                          type="button"
                          className="list-row-btn"
                          onClick={() => {
                            onOpenModal({ kind: 'alliance', allianceId: al.id });
                            setAlTab('info');
                          }}
                        >
                          <span className="muted-sm tabular" style={{ minWidth: 20 }}>#{i + 1}</span>
                          <strong className="text-gold">[{al.tag}]</strong>
                          <span>{al.name}</span>
                          <span className="muted-sm tabular">{al.memberCount}명</span>
                          {!isMine && dip && (
                            <span className={relationBadgeClass(dip.status)}>{diplomacyLabel(dip.status)}</span>
                          )}
                        </button>
                        <span className="muted-sm tabular">
                          {al.score}점 · 거점 {al.towerCount} · {al.wins}승 {al.losses}패
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {modal.kind === 'alliance' && alTab === 'diplomacy' && (
            <div className="sub-card">
              <div className="section-head">
                <span>외교 관계 현황</span>
                <span className="badge tabular">{social.diplomacy.length}건</span>
              </div>
              {social.diplomacy.length === 0 ? (
                <div className="muted-sm">체결된 외교 협정이나 전쟁 상태가 없습니다.</div>
              ) : (
                <div className="list-table">
                  {social.diplomacy.map((d) => {
                    const alA = social.alliances.find((a) => a.id === d.allianceA);
                    const alB = social.alliances.find((a) => a.id === d.allianceB);
                    if (!alA || !alB) return null;
                    return (
                      <div key={`${d.allianceA}:${d.allianceB}`} className={`list-row ${d.status === 'war' ? 'war-row' : ''}`}>
                        <span>
                          <strong className="text-gold">[{alA.tag}]</strong> {alA.name}
                          <span className="muted-sm"> — </span>
                          <strong className="text-gold">[{alB.tag}]</strong> {alB.name}
                        </span>
                        <div className="action-row">
                          <span className={relationBadgeClass(d.status)}>{diplomacyLabel(d.status)}</span>
                          {d.proposedStatus && (
                            <span className="badge badge-blue">제안: {diplomacyLabel(d.proposedStatus)}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {modal.kind === 'alliance' && alTab === 'wars' && (
            <>
              <div className="sub-card">
                <div className="section-head">
                  <span>진행 중인 전쟁</span>
                  <span className="badge badge-war tabular">{activeWars.length}</span>
                </div>
                {activeWars.length === 0 ? (
                  <div className="muted-sm">진행 중인 전쟁이 없습니다.</div>
                ) : (
                  <div className="list-table">
                    {activeWars.map((w) => {
                      const canApprove = !w.approved && myAlliance?.id === w.attackerAllianceId && isLeader;
                      const canEnd =
                        isOfficer &&
                        (myAlliance?.id === w.attackerAllianceId || myAlliance?.id === w.defenderAllianceId);
                      return (
                        <div key={w.id} className="list-row war-row">
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span className="badge badge-war">전쟁</span>
                              <strong>{w.attackerName}</strong>
                              <span className="tabular text-war">{w.attackerScore}</span>
                              <span className="muted-sm">대</span>
                              <strong>{w.defenderName}</strong>
                              <span className="tabular text-war">{w.defenderScore}</span>
                              {!w.approved && <span className="badge badge-gold">승인 대기</span>}
                            </div>
                            <div className="muted-sm" style={{ marginTop: 2 }}>사유: {w.reason}</div>
                          </div>
                          <div className="action-row">
                            {canApprove && (
                              <button type="button" className="btn btn-danger btn-sm" onClick={() => onAction({ type: 'war_approve', warId: w.id })}>
                                개시 승인
                              </button>
                            )}
                            {canEnd && (
                              <button type="button" className="btn btn-sm" onClick={() => onAction({ type: 'war_end', warId: w.id })}>
                                전쟁 종료
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="sub-card">
                <div className="section-head">
                  <span>종료된 전쟁 기록</span>
                  <span className="badge tabular">{warHistory.length}</span>
                </div>
                {warHistory.length === 0 ? (
                  <div className="muted-sm">종료된 전쟁 기록이 없습니다.</div>
                ) : (
                  <div className="list-table">
                    {warHistory.slice(0, 12).map((w) => {
                      const result =
                        w.winnerAllianceId === w.attackerAllianceId
                          ? `${w.attackerName} 승`
                          : w.winnerAllianceId === w.defenderAllianceId
                          ? `${w.defenderName} 승`
                          : '무승부';
                      return (
                        <div key={w.id} className="list-row">
                          <span className="tabular">
                            {w.attackerName} ({w.attackerScore}) 대 {w.defenderName} ({w.defenderScore})
                          </span>
                          <span className="badge">{result}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {/* 4. Admin Panel */}
          {modal.kind === 'admin' && me?.role === 'admin' && (
            <>
              <div className="sub-card">
                <div className="section-head"><span>접속 정책 및 운영 한도</span></div>
                <div className="list-row" style={{ borderBottom: 'none', padding: 0 }}>
                  <label className="check-label">
                    <input
                      type="checkbox"
                      checked={Boolean(social.requireApproval)}
                      onChange={(e) => void toggleRequireApproval(e.target.checked)}
                    />
                    신규 초대 가입 시 관리자 승인 필수
                  </label>
                  {social.quota && (
                    <span className="badge tabular">
                      요청 {social.quota.requests}/{social.quota.maxRequests} · 저장 {social.quota.writes}/{social.quota.maxWrites}
                    </span>
                  )}
                </div>
              </div>

              <div className="sub-card">
                <div className="section-head"><span>초대 코드 발급</span></div>
                <div className="form-grid-inline">
                  <input
                    className="field-input"
                    value={inviteLabel}
                    onChange={(e) => setInviteLabel(e.target.value)}
                    placeholder="메모 (예: 친구용)"
                  />
                  <input
                    className="field-input field-input-num"
                    type="number"
                    min={1}
                    max={200}
                    value={inviteMaxUses}
                    onChange={(e) => setInviteMaxUses(Number(e.target.value))}
                  />
                  <button type="button" className="btn btn-primary" onClick={() => void createInvite()}>
                    코드 생성
                  </button>
                </div>

                {createdInviteCode && (
                  <div className="invite-code-box">
                    <div className="invite-code-row">
                      <span className="invite-code-value">{createdInviteCode}</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          void navigator.clipboard?.writeText(createdInviteCode);
                          onNotify?.('info', '초대 코드를 복사했습니다.', createdInviteCode);
                        }}
                      >
                        <UiIcon name="copy" size={12} />
                        코드 복사
                      </button>
                    </div>
                    {createdInviteUrl && (
                      <div className="muted-sm selectable">링크: {createdInviteUrl}</div>
                    )}
                  </div>
                )}

                {adminMsg && <div className="error-banner">{adminMsg}</div>}

                {(social.invites ?? []).length > 0 && (
                  <div className="list-table">
                    {(social.invites ?? []).map((inv) => (
                      <div key={inv.id} className="list-row">
                        <span>
                          {inv.label} · <strong className="text-gold selectable">{inv.tokenPreview}</strong>{' '}
                          <span className="muted-sm tabular">({inv.uses}/{inv.maxUses})</span>
                          {inv.revoked && <span className="badge badge-war" style={{ marginLeft: 6 }}>폐기됨</span>}
                        </span>
                        {!inv.revoked && (
                          <button type="button" className="btn btn-sm" onClick={() => void revokeInvite(inv.id)}>
                            폐기
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="sub-card">
                <div className="section-head">
                  <span>계정 승인 및 관리</span>
                  <span className="badge tabular">{social.accounts.length}명</span>
                </div>
                <div className="muted-sm" style={{ marginBottom: 8 }}>
                  사용자 비밀번호는 단방향 암호화 저장되어 원문을 볼 수 없습니다. 분실한 사용자에게는 임시 비밀번호를 발급해 재설정해 주세요.
                </div>

                {issuedTempPin && (
                  <div className="invite-code-box" style={{ marginBottom: 10 }}>
                    <div className="invite-code-row">
                      <span>
                        <strong>{issuedTempPin.alias}</strong> 임시 비밀번호:{' '}
                        <span className="invite-code-value">{issuedTempPin.pin}</span>
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          void navigator.clipboard?.writeText(issuedTempPin.pin);
                          onNotify?.('info', '임시 비밀번호를 복사했습니다.', issuedTempPin.pin);
                        }}
                      >
                        <UiIcon name="copy" size={12} />
                        복사
                      </button>
                    </div>
                    <div className="muted-sm">창을 닫으면 다시 조회할 수 없으니 사용자에게 바로 전달해 주세요.</div>
                  </div>
                )}

                <div className="list-table">
                  {social.accounts.map((acc) => {
                    const statusKr =
                      acc.status === 'approved'
                        ? '승인됨'
                        : acc.status === 'pending'
                        ? '대기'
                        : acc.status === 'rejected'
                        ? '거절'
                        : '차단';
                    const statusClass =
                      acc.status === 'approved'
                        ? 'badge badge-peace'
                        : acc.status === 'pending'
                        ? 'badge badge-gold'
                        : 'badge badge-war';
                    return (
                      <div key={acc.id} className="list-row">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className={`online-dot ${acc.online ? 'on' : ''}`} />
                          <strong>{acc.alias}</strong>
                          <span className="muted-sm">{acc.nationName}</span>
                          <span className={statusClass}>{statusKr}</span>
                          <span className="badge">{acc.hasPin ? '비번 설정됨' : '비번 없음'}</span>
                          {acc.role === 'admin' && <span className="badge badge-blue">관리자</span>}
                        </span>
                        {acc.role !== 'admin' && (
                          <div className="action-row">
                            <button type="button" className="btn btn-sm" onClick={() => void resetUserPin(acc.id)}>
                              임시 비번 발급
                            </button>
                            {acc.status !== 'approved' && (
                              <button type="button" className="btn btn-primary btn-sm" onClick={() => void setAccountStatus(acc.id, 'approved')}>
                                승인
                              </button>
                            )}
                            {acc.status === 'pending' && (
                              <button type="button" className="btn btn-sm" onClick={() => void setAccountStatus(acc.id, 'rejected')}>
                                거절
                              </button>
                            )}
                            {acc.status !== 'banned' ? (
                              <button type="button" className="btn btn-danger btn-sm" onClick={() => void setAccountStatus(acc.id, 'banned')}>
                                차단
                              </button>
                            ) : (
                              <button type="button" className="btn btn-sm" onClick={() => void setAccountStatus(acc.id, 'approved')}>
                                해제
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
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

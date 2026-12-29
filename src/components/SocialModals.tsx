import React, { useState } from 'react';
import { diplomacyLabel } from '../game/socialStore';
import {
  AccountStatus,
  AllianceSummary,
  SocialAction,
  SocialStatePayload,
} from '../game/socialTypes';
import { GameSnapshot } from '../game/types';

export type SocialModalState =
  | { kind: 'player'; accountId: number }
  | { kind: 'alliance'; allianceId?: number }
  | { kind: 'friends' }
  | { kind: 'admin' }
  | null;

export const SocialModals: React.FC<{
  modal: SocialModalState;
  social: SocialStatePayload;
  snapshot: GameSnapshot | null;
  onClose: () => void;
  onAction: (action: SocialAction) => void;
  onOpenModal: (next: SocialModalState) => void;
}> = ({ modal, social, snapshot, onClose, onAction, onOpenModal }) => {
  const [alName, setAlName] = useState('');
  const [alTag, setAlTag] = useState('');
  const [alDesc, setAlDesc] = useState('');
  const [alMsg, setAlMsg] = useState('');
  const [alAnn, setAlAnn] = useState(false);
  const [warReason, setWarReason] = useState('');
  const [inviteLabel, setInviteLabel] = useState('반 친구 초대');
  const [inviteMaxUses, setInviteMaxUses] = useState(30);
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);
  const [createdInviteCode, setCreatedInviteCode] = useState<string | null>(null);
  const [adminMsg, setAdminMsg] = useState('');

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
      setAdminMsg(data.error || '초대 링크 생성 실패');
      return;
    }
    setCreatedInviteCode(data.rawToken);
    setCreatedInviteUrl(`${window.location.origin}/?invite=${data.rawToken}`);
  };

  const revokeInvite = async (id: number) => {
    await fetch(`/api/admin/invites/${id}`, { method: 'DELETE' });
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

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-content social-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            {modal.kind === 'player'
              ? '플레이어 프로필'
              : modal.kind === 'alliance'
              ? '동맹 및 외교'
              : modal.kind === 'friends'
              ? '친구 및 차단 관리'
              : '관리자 패널 (초대·승인·한도)'}
          </h2>
          <button className="btn btn-icon" onClick={onClose}>
            ✕
          </button>
        </div>

        {/* 1. Player Profile Popup */}
        {modal.kind === 'player' && (() => {
          const target = social.accounts.find((a) => a.id === modal.accountId);
          if (!target) return <p>플레이어를 찾을 수 없습니다.</p>;
          const stats = getPlayerStats(target.id);
          const targetAlliance = social.alliances.find((al) => al.id === target.allianceId) ?? null;
          const isMe = target.id === social.meId;
          const isFriend = social.friends.includes(target.id);
          const isBlocked = social.blocked.includes(target.id);
          const incomingReq = social.incomingFriendRequests.find((r) => r.fromId === target.id);
          const outgoingReq = social.outgoingFriendRequests.find((r) => r.toId === target.id);
          const dip = myAlliance && targetAlliance && myAlliance.id !== targetAlliance.id
            ? getDiplomacy(myAlliance.id, targetAlliance.id)
            : null;
          const relLabel =
            isMe ? '본인'
            : myAlliance && targetAlliance && myAlliance.id === targetAlliance.id ? '같은 동맹'
            : dip ? diplomacyLabel(dip.status)
            : '중립';

          return (
            <div className="social-section">
              <div className="profile-header-box">
                <div>
                  <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className={`online-dot ${target.online ? 'on' : ''}`} />
                    {target.alias}
                    {targetAlliance && (
                      <button
                        className="tag-btn"
                        onClick={() => onOpenModal({ kind: 'alliance', allianceId: targetAlliance.id })}
                      >
                        [{targetAlliance.tag}]
                      </button>
                    )}
                  </h3>
                  <div className="muted-sm">{target.nationName}</div>
                </div>
                <span className="status-pill">{target.online ? '온라인' : '오프라인'}</span>
              </div>

              <div className="profile-stats-grid">
                <div className="stat-box"><span>순위</span><strong>#{stats.rank}</strong></div>
                <div className="stat-box"><span>점수</span><strong>{stats.score}</strong></div>
                <div className="stat-box"><span>거점</span><strong>{stats.towers}</strong></div>
                <div className="stat-box"><span>관계</span><strong>{relLabel}</strong></div>
              </div>

              {targetAlliance && (
                <div className="info-line">
                  동맹:{' '}
                  <button
                    className="link-btn"
                    onClick={() => onOpenModal({ kind: 'alliance', allianceId: targetAlliance.id })}
                  >
                    [{targetAlliance.tag}] {targetAlliance.name}
                  </button>
                  {' '}({targetAlliance.memberCount}명 · 전적 {targetAlliance.wins}승 {targetAlliance.losses}패)
                </div>
              )}

              {!isMe && (
                <div className="action-grid">
                  {isFriend ? (
                    <button className="btn" onClick={() => onAction({ type: 'friend_remove', targetId: target.id })}>
                      친구 삭제
                    </button>
                  ) : incomingReq ? (
                    <>
                      <button className="btn btn-primary" style={{ padding: '0.4rem 0.7rem', fontSize: '0.85rem' }} onClick={() => onAction({ type: 'friend_accept', requestId: incomingReq.id })}>
                        친구 요청 수락
                      </button>
                      <button className="btn" onClick={() => onAction({ type: 'friend_reject', requestId: incomingReq.id })}>
                        거절
                      </button>
                    </>
                  ) : outgoingReq ? (
                    <button className="btn" onClick={() => onAction({ type: 'friend_reject', requestId: outgoingReq.id })}>
                      친구 요청 취소
                    </button>
                  ) : (
                    <button className="btn" onClick={() => onAction({ type: 'friend_request', targetId: target.id })}>
                      친구 추가 요청
                    </button>
                  )}

                  {myAlliance && isOfficer && !targetAlliance && (
                    <button className="btn" onClick={() => onAction({ type: 'alliance_invite', allianceId: myAlliance.id, targetId: target.id })}>
                      동맹 초대
                    </button>
                  )}

                  {!myAlliance && targetAlliance && (
                    <button className="btn" onClick={() => onAction({ type: 'alliance_join_request', allianceId: targetAlliance.id })}>
                      동맹 가입 요청
                    </button>
                  )}

                  {targetAlliance && (
                    <button className="btn" onClick={() => onOpenModal({ kind: 'alliance', allianceId: targetAlliance.id })}>
                      동맹 정보 확인
                    </button>
                  )}

                  {myAlliance && isOfficer && targetAlliance && targetAlliance.id !== myAlliance.id && dip?.status !== 'war' && (
                    <button
                      className="btn btn-danger"
                      onClick={() => onAction({ type: 'war_declare', targetAllianceId: targetAlliance.id, reason: warReason || '영토 분쟁' })}
                    >
                      상대 동맹 전쟁 선포
                    </button>
                  )}

                  <button
                    className="btn"
                    onClick={() => onAction({ type: 'block_toggle', targetId: target.id, block: !isBlocked })}
                  >
                    {isBlocked ? '차단 해제' : '차단'}
                  </button>
                </div>
              )}
            </div>
          );
        })()}

        {/* 2. Friends Modal */}
        {modal.kind === 'friends' && (
          <div className="social-section">
            <h4>받은 친구 요청 ({social.incomingFriendRequests.length})</h4>
            {social.incomingFriendRequests.length === 0 ? (
              <div className="muted-sm">받은 요청이 없습니다.</div>
            ) : (
              social.incomingFriendRequests.map((r) => {
                const from = social.accounts.find((a) => a.id === r.fromId);
                return (
                  <div key={r.id} className="list-row">
                    <span>{from?.alias ?? `#${r.fromId}`} ({from?.nationName})</span>
                    <div className="hud-row">
                      <button className="btn btn-icon" onClick={() => onAction({ type: 'friend_accept', requestId: r.id })}>수락</button>
                      <button className="btn btn-icon" onClick={() => onAction({ type: 'friend_reject', requestId: r.id })}>거절</button>
                    </div>
                  </div>
                );
              })
            )}

            <h4>친구 목록 ({social.friends.length})</h4>
            {social.friends.length === 0 ? (
              <div className="muted-sm">리더보드에서 플레이어 이름을 눌러 친구를 추가하세요.</div>
            ) : (
              social.friends.map((fid) => {
                const acc = social.accounts.find((a) => a.id === fid);
                if (!acc) return null;
                return (
                  <div key={fid} className="list-row">
                    <button
                      className="link-btn"
                      style={{ textDecoration: 'none', color: '#fff', display: 'flex', alignItems: 'center', gap: 6 }}
                      onClick={() => onOpenModal({ kind: 'player', accountId: acc.id })}
                    >
                      <span className={`online-dot ${acc.online ? 'on' : ''}`} />
                      <strong>{acc.alias}</strong>
                      <span className="muted-sm">{acc.online ? '온라인' : '오프라인'}</span>
                    </button>
                    <button className="btn btn-icon" onClick={() => onAction({ type: 'friend_remove', targetId: fid })}>삭제</button>
                  </div>
                );
              })
            )}

            <h4>보낸 요청 ({social.outgoingFriendRequests.length})</h4>
            {social.outgoingFriendRequests.map((r) => {
              const to = social.accounts.find((a) => a.id === r.toId);
              return (
                <div key={r.id} className="list-row">
                  <span>{to?.alias ?? `#${r.toId}`}</span>
                  <button className="btn btn-icon" onClick={() => onAction({ type: 'friend_reject', requestId: r.id })}>취소</button>
                </div>
              );
            })}

            {social.blocked.length > 0 && (
              <>
                <h4>차단 목록 ({social.blocked.length})</h4>
                {social.blocked.map((bid) => {
                  const acc = social.accounts.find((a) => a.id === bid);
                  return (
                    <div key={bid} className="list-row">
                      <span>{acc?.alias ?? `#${bid}`}</span>
                      <button className="btn btn-icon" onClick={() => onAction({ type: 'block_toggle', targetId: bid, block: false })}>해제</button>
                    </div>
                  );
                })}
              </>
            )}
          </div>
        )}

        {/* 3. Alliance & Diplomacy & War Modal */}
        {modal.kind === 'alliance' && (() => {
          const viewedAlliance: AllianceSummary | null = modal.allianceId
            ? social.alliances.find((a) => a.id === modal.allianceId) ?? null
            : myAlliance;
          const myInvites = social.allianceRequests.filter((r) => r.kind === 'invite' && r.accountId === social.meId);
          const joinReqs = viewedAlliance && viewedAlliance.id === myAlliance?.id
            ? social.allianceRequests.filter((r) => r.kind === 'join' && r.allianceId === viewedAlliance.id)
            : [];
          const activeWars = social.wars.filter((w) => w.active);
          const warHistory = social.wars.filter((w) => !w.active);

          return (
            <div className="social-section">
              {/* Incoming alliance invites */}
              {!myAlliance && myInvites.length > 0 && (
                <div className="sub-card">
                  <h4>받은 동맹 초대</h4>
                  {myInvites.map((r) => {
                    const al = social.alliances.find((a) => a.id === r.allianceId);
                    return (
                      <div key={r.id} className="list-row">
                        <span>[{al?.tag}] {al?.name}</span>
                        <div className="hud-row">
                          <button className="btn btn-icon" onClick={() => onAction({ type: 'alliance_respond_request', requestId: r.id, accept: true })}>수락</button>
                          <button className="btn btn-icon" onClick={() => onAction({ type: 'alliance_respond_request', requestId: r.id, accept: false })}>거절</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Create alliance form if player has no alliance and isn't viewing another */}
              {!myAlliance && !viewedAlliance && (
                <div className="sub-card">
                  <h4>동맹 창설</h4>
                  <div className="hud-row" style={{ flexWrap: 'wrap' }}>
                    <input className="chat-input" placeholder="동맹 이름" maxLength={24} value={alName} onChange={(e) => setAlName(e.target.value)} />
                    <input className="chat-input" style={{ maxWidth: 90 }} placeholder="태그(2~4자)" maxLength={4} value={alTag} onChange={(e) => setAlTag(e.target.value)} />
                    <input className="chat-input" placeholder="설명 (선택)" maxLength={120} value={alDesc} onChange={(e) => setAlDesc(e.target.value)} />
                    <button
                      className="btn"
                      onClick={() => {
                        onAction({ type: 'alliance_create', name: alName, tag: alTag, description: alDesc });
                        setAlName(''); setAlTag(''); setAlDesc('');
                      }}
                    >
                      생성
                    </button>
                  </div>
                </div>
              )}

              {/* Selected Alliance Detail */}
              {viewedAlliance && (() => {
                const isMine = myAlliance?.id === viewedAlliance.id;
                const dip = myAlliance && !isMine ? getDiplomacy(myAlliance.id, viewedAlliance.id) : null;
                return (
                  <div className="sub-card">
                    <div className="profile-header-box">
                      <div>
                        <h3 style={{ margin: 0 }}>[{viewedAlliance.tag}] {viewedAlliance.name}</h3>
                        <div className="muted-sm">{viewedAlliance.description || '동맹 설명 없음'}</div>
                      </div>
                      <span className="status-pill">
                        점수 {viewedAlliance.score} · 거점 {viewedAlliance.towerCount} · {viewedAlliance.wins}승 {viewedAlliance.losses}패
                      </span>
                    </div>

                    {viewedAlliance.announcement && (
                      <div className="announcement-box">공지: {viewedAlliance.announcement}</div>
                    )}

                    {/* Diplomacy actions for opposing alliance */}
                    {!isMine && myAlliance && isOfficer && (
                      <div className="hud-row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
                        <span className="muted-sm">현재 관계: <strong>{dip ? diplomacyLabel(dip.status) : '중립'}</strong></span>
                        <button className="btn btn-icon" onClick={() => onAction({ type: 'diplomacy_propose', targetAllianceId: viewedAlliance.id, status: 'peace' })}>평화 제안</button>
                        <button className="btn btn-icon" onClick={() => onAction({ type: 'diplomacy_propose', targetAllianceId: viewedAlliance.id, status: 'truce', durationHours: 24 })}>휴전(24h)</button>
                        <button className="btn btn-icon" onClick={() => onAction({ type: 'diplomacy_propose', targetAllianceId: viewedAlliance.id, status: 'nap', durationHours: 72 })}>불가침(72h)</button>
                        <input className="chat-input" style={{ maxWidth: 140 }} placeholder="전쟁 사유" value={warReason} onChange={(e) => setWarReason(e.target.value)} />
                        <button className="btn btn-danger btn-icon" onClick={() => onAction({ type: 'war_declare', targetAllianceId: viewedAlliance.id, reason: warReason || '영토 분쟁' })}>전쟁 선포</button>
                      </div>
                    )}

                    {!isMine && myAlliance && isOfficer && dip?.proposedStatus && dip.proposedBy !== myAlliance.id && (
                      <div className="list-row" style={{ marginTop: 6, background: 'rgba(116,185,255,0.12)', padding: 6, borderRadius: 4 }}>
                        <span>상대 제안: <strong>{diplomacyLabel(dip.proposedStatus)}</strong></span>
                        <div className="hud-row">
                          <button className="btn btn-icon" onClick={() => onAction({ type: 'diplomacy_respond', targetAllianceId: viewedAlliance.id, accept: true })}>수락</button>
                          <button className="btn btn-icon" onClick={() => onAction({ type: 'diplomacy_respond', targetAllianceId: viewedAlliance.id, accept: false })}>거절</button>
                        </div>
                      </div>
                    )}

                    {!isMine && !myAlliance && (
                      <button className="btn" style={{ marginTop: 8 }} onClick={() => onAction({ type: 'alliance_join_request', allianceId: viewedAlliance.id })}>
                        가입 신청
                      </button>
                    )}

                    <h4>동맹원 ({viewedAlliance.memberCount})</h4>
                    {viewedAlliance.members.map((m) => {
                      const acc = social.accounts.find((a) => a.id === m.accountId);
                      const roleText = m.role === 'leader' ? '동맹장' : m.role === 'officer' ? '관리자' : '동맹원';
                      return (
                        <div key={m.accountId} className="list-row">
                          <button className="link-btn" style={{ textDecoration: 'none', color: '#fff', display: 'flex', alignItems: 'center', gap: 6 }} onClick={() => onOpenModal({ kind: 'player', accountId: m.accountId })}>
                            <span className={`online-dot ${acc?.online ? 'on' : ''}`} />
                            <strong>{acc?.alias ?? `#${m.accountId}`}</strong>
                            <span className="status-pill">{roleText}</span>
                          </button>
                          {isMine && m.accountId !== social.meId && (
                            <div className="hud-row">
                              {isLeader && m.role === 'member' && (
                                <button className="btn btn-icon" onClick={() => onAction({ type: 'alliance_set_role', targetId: m.accountId, role: 'officer' })}>관리자 지정</button>
                              )}
                              {isLeader && m.role === 'officer' && (
                                <button className="btn btn-icon" onClick={() => onAction({ type: 'alliance_set_role', targetId: m.accountId, role: 'member' })}>해제</button>
                              )}
                              {isOfficer && m.role !== 'leader' && (
                                <button className="btn btn-icon" onClick={() => onAction({ type: 'alliance_kick', targetId: m.accountId })}>추방</button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {/* Join Requests */}
                    {isMine && isOfficer && joinReqs.length > 0 && (
                      <>
                        <h4>가입 신청 ({joinReqs.length})</h4>
                        {joinReqs.map((r) => {
                          const acc = social.accounts.find((a) => a.id === r.accountId);
                          return (
                            <div key={r.id} className="list-row">
                              <span>{acc?.alias ?? `#${r.accountId}`}</span>
                              <div className="hud-row">
                                <button className="btn btn-icon" onClick={() => onAction({ type: 'alliance_respond_request', requestId: r.id, accept: true })}>승인</button>
                                <button className="btn btn-icon" onClick={() => onAction({ type: 'alliance_respond_request', requestId: r.id, accept: false })}>거절</button>
                              </div>
                            </div>
                          );
                        })}
                      </>
                    )}

                    {/* Alliance Chat & Announcement */}
                    {isMine && (
                      <>
                        <h4>동맹 채팅</h4>
                        <div className="chat-log panel" style={{ maxHeight: 110 }}>
                          {social.allianceMessages.slice(-15).map((msg) => (
                            <div key={msg.id} className={`chat-msg ${msg.isAnnouncement ? 'system' : ''}`}>
                              <strong>{msg.isAnnouncement ? '[공지] ' : ''}{msg.authorAlias}:</strong> {msg.text}
                            </div>
                          ))}
                        </div>
                        <div className="hud-row" style={{ marginTop: 6 }}>
                          <input className="chat-input" placeholder="동맹 메시지..." value={alMsg} onChange={(e) => setAlMsg(e.target.value)} />
                          {isOfficer && (
                            <label style={{ fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: 3 }}>
                              <input type="checkbox" checked={alAnn} onChange={(e) => setAlAnn(e.target.checked)} />
                              공지
                            </label>
                          )}
                          <button className="btn btn-icon" onClick={() => { onAction({ type: 'alliance_message', text: alMsg, isAnnouncement: alAnn }); setAlMsg(''); }}>전송</button>
                        </div>
                        <div className="hud-row" style={{ marginTop: 10 }}>
                          <button className="btn btn-icon" onClick={() => onAction({ type: 'alliance_leave' })}>동맹 탈퇴</button>
                          {isLeader && (
                            <button className="btn btn-danger btn-icon" onClick={() => onAction({ type: 'alliance_disband' })}>동맹 해체</button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })()}

              {/* Alliance Rankings */}
              <div className="sub-card">
                <h4>동맹 순위 ({social.alliances.length})</h4>
                {social.alliances.map((al, i) => (
                  <div key={al.id} className="list-row">
                    <button className="link-btn" style={{ textDecoration: 'none', color: '#fff' }} onClick={() => onOpenModal({ kind: 'alliance', allianceId: al.id })}>
                      {i + 1}. <strong>[{al.tag}] {al.name}</strong> ({al.memberCount}명)
                    </button>
                    <span className="muted-sm">{al.score} pts · {al.wins}W {al.losses}L</span>
                  </div>
                ))}
              </div>

              {/* Active Wars & History */}
              <div className="sub-card">
                <h4>진행 중인 전쟁 ({activeWars.length})</h4>
                {activeWars.length === 0 ? <div className="muted-sm">진행 중인 전쟁이 없습니다.</div> : activeWars.map((w) => {
                  const canApprove = !w.approved && myAlliance?.id === w.attackerAllianceId && isLeader;
                  const canEnd = isOfficer && (myAlliance?.id === w.attackerAllianceId || myAlliance?.id === w.defenderAllianceId);
                  return (
                    <div key={w.id} className="list-row">
                      <span>
                        ⚔️ <strong>{w.attackerName}</strong> ({w.attackerScore}) vs <strong>{w.defenderName}</strong> ({w.defenderScore})
                        {!w.approved && <span className="status-pill" style={{ marginLeft: 6 }}>승인 대기</span>}
                      </span>
                      <div className="hud-row">
                        {canApprove && <button className="btn btn-danger btn-icon" onClick={() => onAction({ type: 'war_approve', warId: w.id })}>개시 승인</button>}
                        {canEnd && <button className="btn btn-icon" onClick={() => onAction({ type: 'war_end', warId: w.id })}>전쟁 종료</button>}
                      </div>
                    </div>
                  );
                })}
                {warHistory.length > 0 && (
                  <>
                    <h4>전쟁 기록</h4>
                    {warHistory.slice(0, 8).map((w) => (
                      <div key={w.id} className="list-row muted-sm">
                        <span>{w.attackerName} ({w.attackerScore}) vs {w.defenderName} ({w.defenderScore})</span>
                        <span>{w.winnerAllianceId === w.attackerAllianceId ? `${w.attackerName} 승` : w.winnerAllianceId === w.defenderAllianceId ? `${w.defenderName} 승` : '무승부'}</span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          );
        })()}

        {/* 4. Admin Panel */}
        {modal.kind === 'admin' && me?.role === 'admin' && (
          <div className="social-section">
            <div className="sub-card">
              <h4>접속 정책 & 일일 무료 한도</h4>
              <div className="hud-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <label style={{ fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={Boolean(social.requireApproval)}
                    onChange={(e) => void toggleRequireApproval(e.target.checked)}
                  />
                  새 초대 가입 시 관리자 승인 필수
                </label>
                {social.quota && (
                  <span className="status-pill">
                    요청 {social.quota.requests}/{social.quota.maxRequests} · 저장 {social.quota.writes}/{social.quota.maxWrites}
                  </span>
                )}
              </div>
            </div>

            <div className="sub-card">
              <h4>초대 코드 발급 / 재발급</h4>
              <div className="hud-row" style={{ flexWrap: 'wrap' }}>
                <input className="chat-input" value={inviteLabel} onChange={(e) => setInviteLabel(e.target.value)} placeholder="코드 메모" />
                <input className="chat-input" type="number" style={{ maxWidth: 80 }} value={inviteMaxUses} onChange={(e) => setInviteMaxUses(Number(e.target.value))} />
                <button className="btn" onClick={() => void createInvite()}>새 초대 코드 생성</button>
              </div>
              {createdInviteCode && (
                <div className="announcement-box" style={{ userSelect: 'text', wordBreak: 'break-all', marginTop: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <span>
                      초대 코드: <strong style={{ fontSize: '1.15rem', letterSpacing: '0.14em', color: '#fff' }}>{createdInviteCode}</strong>
                    </span>
                    <button
                      className="btn btn-icon"
                      onClick={() => void navigator.clipboard?.writeText(createdInviteCode)}
                    >
                      코드 복사
                    </button>
                  </div>
                  {createdInviteUrl && (
                    <div className="muted-sm" style={{ marginTop: 4, userSelect: 'text' }}>
                      링크: {createdInviteUrl}
                    </div>
                  )}
                </div>
              )}
              {adminMsg && <div className="death-banner">{adminMsg}</div>}
              {(social.invites ?? []).map((inv) => (
                <div key={inv.id} className="list-row">
                  <span>{inv.label} (코드: <strong>{inv.tokenPreview}</strong>, 사용 {inv.uses}/{inv.maxUses}) {inv.revoked ? '[폐기됨]' : ''}</span>
                  {!inv.revoked && (
                    <button className="btn btn-icon" onClick={() => void revokeInvite(inv.id)}>폐기</button>
                  )}
                </div>
              ))}
            </div>

            <div className="sub-card">
              <h4>계정 승인 / 관리 ({social.accounts.length})</h4>
              {social.accounts.map((acc) => {
                const statusKr =
                  acc.status === 'approved' ? '승인됨' : acc.status === 'pending' ? '대기' : acc.status === 'rejected' ? '거절' : '차단';
                return (
                  <div key={acc.id} className="list-row">
                    <span>
                      <span className={`online-dot ${acc.online ? 'on' : ''}`} /> {acc.alias} ({acc.nationName}) · <strong>{statusKr}</strong> {acc.role === 'admin' ? '[관리자]' : ''}
                    </span>
                  {acc.role !== 'admin' && (
                    <div className="hud-row">
                      {acc.status !== 'approved' && (
                        <button className="btn btn-icon" onClick={() => void setAccountStatus(acc.id, 'approved')}>승인</button>
                      )}
                      {acc.status === 'pending' && (
                        <button className="btn btn-icon" onClick={() => void setAccountStatus(acc.id, 'rejected')}>거절</button>
                      )}
                      {acc.status !== 'banned' ? (
                        <button className="btn btn-danger btn-icon" onClick={() => void setAccountStatus(acc.id, 'banned')}>차단</button>
                      ) : (
                        <button className="btn btn-icon" onClick={() => void setAccountStatus(acc.id, 'approved')}>차단 해제</button>
                      )}
                    </div>
                  )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

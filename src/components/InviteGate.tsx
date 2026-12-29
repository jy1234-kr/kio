import React, { useEffect, useState } from 'react';
import { PublicAccount } from '../game/socialTypes';
import { TowerIcon, UiIcon } from './Icons';

export const InviteGate: React.FC<{
  account: PublicAccount | null;
  hasAnyAdmin: boolean;
  onAuthenticated: (account: PublicAccount) => void;
  onRefreshMe: () => Promise<void>;
  onLogout: () => Promise<void>;
}> = ({ account, hasAnyAdmin, onAuthenticated, onRefreshMe, onLogout }) => {
  const [tab, setTab] = useState<'invite' | 'login'>('invite');
  const [inviteToken, setInviteToken] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('invite') || '').toUpperCase();
  });
  const [alias, setAlias] = useState('');
  const [nationName, setNationName] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!account || account.status !== 'pending') return;
    const t = window.setInterval(() => {
      void onRefreshMe();
    }, 4000);
    return () => clearInterval(t);
  }, [account, onRefreshMe]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const url = tab === 'invite' ? '/api/auth/register' : '/api/auth/login';
      const body =
        tab === 'invite'
          ? { inviteToken: inviteToken.trim(), alias: alias.trim(), nationName: nationName.trim(), pin: pin.trim() }
          : { alias: alias.trim(), pin: pin.trim() };
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { account?: PublicAccount; error?: string };
      if (!res.ok || !data.account) {
        setError(data.error || '접속에 실패했습니다.');
        return;
      }
      if (window.location.search.includes('invite=')) {
        window.history.replaceState({}, '', window.location.pathname);
      }
      onAuthenticated(data.account);
    } catch {
      setError('서버와 통신할 수 없습니다.');
    } finally {
      setBusy(false);
    }
  };

  if (account && account.status === 'pending') {
    return (
      <div className="spawn-backdrop">
        <div className="spawn-card">
          <div className="spawn-header">
            <h1 className="kiomet-title">
              <TowerIcon type="Rampart" size={32} color="Blue" />
              Kiomet
              <span className="dot-com">PRIVATE</span>
            </h1>
            <span className="badge badge-gold">승인 대기</span>
          </div>
          <div className="spawn-body">
            <div className="spawn-subtitle">
              <strong>{account.alias}</strong> ({account.nationName}) 계정이 등록되었습니다.
              <br />
              관리자가 승인하면 자동으로 공동 월드에 입장합니다.
            </div>
            <div className="action-row" style={{ justifyContent: 'center' }}>
              <button type="button" className="btn btn-primary" onClick={() => void onRefreshMe()}>
                상태 새로고침
              </button>
              <button type="button" className="btn" onClick={() => void onLogout()}>
                <UiIcon name="logout" size={14} />
                로그아웃
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (account && (account.status === 'rejected' || account.status === 'banned')) {
    return (
      <div className="spawn-backdrop">
        <div className="spawn-card">
          <div className="spawn-header">
            <h1 className="kiomet-title">
              <TowerIcon type="Rampart" size={32} color="Red" />
              Kiomet
              <span className="dot-com">PRIVATE</span>
            </h1>
          </div>
          <div className="spawn-body">
            <div className="error-banner">
              {account.status === 'banned' ? '차단된 계정입니다.' : '가입 신청이 거절되었습니다.'}
            </div>
            <button type="button" className="btn btn-lg" onClick={() => void onLogout()}>
              다른 계정으로 시도
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="spawn-backdrop">
      <form className="spawn-card" onSubmit={handleSubmit}>
        <div className="spawn-header">
          <h1 className="kiomet-title">
            <TowerIcon type="Rampart" size={32} color="Blue" />
            Kiomet
            <span className="dot-com">PRIVATE</span>
          </h1>
          <div className="spawn-subtitle">
            {!hasAnyAdmin
              ? '첫 번째 가입자는 초대 코드 없이 관리자로 시작합니다.'
              : '초대 코드가 있는 멤버 전용 비공개 공동 월드입니다.'}
          </div>
        </div>

        <div className="spawn-body">
          <div className="tab-row-segmented">
            <button
              type="button"
              className={tab === 'invite' ? 'active' : ''}
              onClick={() => {
                setTab('invite');
                setError('');
              }}
            >
              {!hasAnyAdmin ? '관리자 시작' : '신규 가입'}
            </button>
            <button
              type="button"
              className={tab === 'login' ? 'active' : ''}
              onClick={() => {
                setTab('login');
                setError('');
              }}
            >
              기존 계정 로그인
            </button>
          </div>

          {tab === 'invite' && hasAnyAdmin && (
            <div className="field-group">
              <label className="field-label" htmlFor="invite-code">초대 코드</label>
              <input
                id="invite-code"
                className="field-input"
                placeholder="6자리 코드 입력 (예: K7M9P2)"
                value={inviteToken}
                onChange={(e) => setInviteToken(e.target.value.toUpperCase())}
                maxLength={40}
                required
              />
            </div>
          )}

          <div className="field-group">
            <label className="field-label" htmlFor="user-alias">닉네임</label>
            <input
              id="user-alias"
              className="field-input"
              placeholder="2~18자"
              maxLength={18}
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              required
            />
          </div>

          {tab === 'invite' && (
            <div className="field-group">
              <label className="field-label" htmlFor="nation-name">국가 이름 (선택)</label>
              <input
                id="nation-name"
                className="field-input"
                placeholder="예: 한반도 연방"
                maxLength={24}
                value={nationName}
                onChange={(e) => setNationName(e.target.value)}
              />
            </div>
          )}

          <div className="field-group">
            <label className="field-label" htmlFor="user-pin">
              {tab === 'invite' ? 'PIN (선택, 재접속용 4자 이상)' : 'PIN'}
            </label>
            <input
              id="user-pin"
              className="field-input"
              type="password"
              placeholder="4자리 이상 입력"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              required={tab === 'login'}
            />
          </div>

          {error && <div className="error-banner">{error}</div>}

          <button className="btn btn-primary btn-lg" type="submit" disabled={busy}>
            {busy
              ? '확인 중...'
              : tab === 'invite'
              ? !hasAnyAdmin
                ? '관리자로 시작하기'
                : '계정 등록'
              : '로그인'}
          </button>
        </div>
      </form>
    </div>
  );
};

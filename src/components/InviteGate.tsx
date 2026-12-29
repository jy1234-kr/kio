import React, { useEffect, useState } from 'react';
import { PublicAccount } from '../game/socialTypes';
import { TowerIcon } from './Icons';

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
    return params.get('invite') || '';
  });
  const [alias, setAlias] = useState('');
  const [nationName, setNationName] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Poll approval status while waiting in pending queue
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
      // Clean invite query param from address bar after registering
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
        <div className="panel spawn-card">
          <h1 className="kiomet-title">
            <TowerIcon type="Rampart" size={44} color="Blue" />
            Kiomet
            <span className="dot-com">.private</span>
          </h1>
          <div style={{ textAlign: 'center', fontSize: '0.95rem', lineHeight: 1.5 }}>
            <strong style={{ color: '#ffd166' }}>가입 승인 대기 중</strong>
            <p style={{ color: 'rgba(255,255,255,0.78)', margin: '8px 0' }}>
              <strong>{account.alias}</strong> ({account.nationName}) 계정이 등록되었습니다.
              <br />
              관리자가 승인하면 자동으로 공동 월드에 입장합니다.
            </p>
          </div>
          <div className="hud-row">
            <button className="btn" onClick={() => void onRefreshMe()}>
              상태 확인
            </button>
            <button className="btn" onClick={() => void onLogout()}>
              로그아웃
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (account && (account.status === 'rejected' || account.status === 'banned')) {
    return (
      <div className="spawn-backdrop">
        <div className="panel spawn-card">
          <h1 className="kiomet-title">
            <TowerIcon type="Rampart" size={44} color="Red" />
            Kiomet
          </h1>
          <p className="death-banner">
            {account.status === 'banned' ? '차단된 계정입니다.' : '가입 신청이 거절되었습니다.'}
          </p>
          <button className="btn" onClick={() => void onLogout()}>
            다른 계정으로 시도
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="spawn-backdrop">
      <form className="panel spawn-card" onSubmit={handleSubmit}>
        <h1 className="kiomet-title">
          <TowerIcon type="Rampart" size={46} color="Blue" />
          Kiomet
          <span className="dot-com">.private</span>
        </h1>

        <div className="hint-text">
          {!hasAnyAdmin ? (
            <div style={{ color: '#9cd3ff' }}>
              첫 번째 가입자입니다. 초대 코드 없이 바로 서버 관리자로 시작합니다.
            </div>
          ) : (
            '초대 코드가 있는 반 친구들만 접속할 수 있는 비공개 공동 월드입니다.'
          )}
        </div>

        <div className="tab-row">
          <button
            type="button"
            className={`btn btn-icon ${tab === 'invite' ? 'btn-active' : ''}`}
            onClick={() => {
              setTab('invite');
              setError('');
            }}
          >
            {!hasAnyAdmin ? '관리자 시작' : '초대 코드 가입'}
          </button>
          <button
            type="button"
            className={`btn btn-icon ${tab === 'login' ? 'btn-active' : ''}`}
            onClick={() => {
              setTab('login');
              setError('');
            }}
          >
            기존 계정 로그인
          </button>
        </div>

        {tab === 'invite' && hasAnyAdmin && (
          <input
            className="alias-input"
            placeholder="초대 코드 (6자리, 예: K7M9P2)"
            value={inviteToken}
            onChange={(e) => setInviteToken(e.target.value.toUpperCase())}
            maxLength={40}
            required
          />
        )}

        <input
          className="alias-input"
          placeholder="닉네임 (2~18자)"
          maxLength={18}
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
          required
        />

        {tab === 'invite' && (
          <input
            className="alias-input"
            placeholder="국가 이름 (선택, 예: 한반도 연방)"
            maxLength={24}
            value={nationName}
            onChange={(e) => setNationName(e.target.value)}
          />
        )}

        <input
          className="alias-input"
          type="password"
          placeholder={tab === 'invite' ? 'PIN 4자리 이상 (선택, 재접속용)' : 'PIN 입력'}
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          required={tab === 'login'}
        />

        {error && <p className="death-banner">{error}</p>}

        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy
            ? '확인 중...'
            : tab === 'invite'
            ? !hasAnyAdmin
              ? '관리자로 시작하기'
              : '가입하기'
            : '로그인'}
        </button>
      </form>
    </div>
  );
};

// Pure-TypeScript social, auth, invite, friend, alliance, diplomacy, and war store.
// Zero Node.js imports so it runs identically inside server.ts AND Cloudflare Durable Objects (SQLite).

import {
  AccountRole,
  AccountStatus,
  AllianceMember,
  AllianceMessage,
  AllianceRequest,
  AllianceRole,
  AllianceSummary,
  DiplomacyRelation,
  DiplomacyStatus,
  FriendRequest,
  InviteRecord,
  PublicAccount,
  SocialAction,
  SocialStatePayload,
  WarRecord,
} from './socialTypes';

interface InternalAccount {
  id: number;
  alias: string;
  nationName: string;
  pinHash: string | null; // optional hashed PIN for cross-device re-login
  role: AccountRole;
  status: AccountStatus;
  createdAt: number;
  lastSeenAt: number;
  online: boolean;
  sessionHashes: string[]; // hashed opaque session tokens
  invitedByInviteId: number | null;
}

interface InternalAlliance {
  id: number;
  name: string;
  tag: string;
  description: string;
  announcement: string;
  leaderId: number;
  wins: number;
  losses: number;
  draws: number;
  createdAt: number;
  members: AllianceMember[];
}

export interface SerializedSocialStore {
  nextId: number;
  requireApproval: boolean;
  accounts: InternalAccount[];
  invites: InviteRecord[];
  friendships: [number, number][];
  friendRequests: FriendRequest[];
  blocks: [number, number][]; // [blocker, blocked]
  alliances: InternalAlliance[];
  allianceRequests: AllianceRequest[];
  allianceMessages: AllianceMessage[];
  diplomacy: DiplomacyRelation[];
  wars: WarRecord[];
}

export interface QuotaTracker {
  day: string;
  requests: number;
  maxRequests: number;
  writes: number;
  maxWrites: number;
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

// Web-Crypto SHA-256 hex (works in Node 22+, Browsers, and Cloudflare Workers)
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateRandomToken(byteLength = 24): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// Short human-friendly invite code (6 uppercase alphanumeric chars, no 0/O/1/I ambiguity)
const SHORT_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function generateShortInviteCode(length = 6): string {
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += SHORT_CODE_CHARS[buf[i] % SHORT_CODE_CHARS.length];
  }
  return out;
}

function normalizeInviteCode(raw: string): string {
  return raw.trim().replace(/[\s-]+/g, '').toUpperCase();
}

function pairKey(a: number, b: number): [number, number] {
  return a < b ? [a, b] : [b, a];
}

export class SocialStore {
  private nextId = 1;
  public requireApproval = true;
  public accounts: Map<number, InternalAccount> = new Map();
  public invites: Map<number, InviteRecord> = new Map();
  public friendships: Set<string> = new Set(); // "min:max"
  public friendRequests: Map<number, FriendRequest> = new Map();
  public blocks: Set<string> = new Set(); // "blocker:blocked"
  public alliances: Map<number, InternalAlliance> = new Map();
  public allianceRequests: Map<number, AllianceRequest> = new Map();
  public allianceMessages: AllianceMessage[] = [];
  public diplomacy: Map<string, DiplomacyRelation> = new Map(); // "min:max"
  public wars: Map<number, WarRecord> = new Map();

  public quota: QuotaTracker = {
    day: todayKey(),
    requests: 0,
    maxRequests: 90_000, // safe margin under Cloudflare 100k/day free limit
    writes: 0,
    maxWrites: 90_000,
  };

  public checkQuota(kind: 'request' | 'write'): boolean {
    const today = todayKey();
    if (this.quota.day !== today) {
      this.quota.day = today;
      this.quota.requests = 0;
      this.quota.writes = 0;
    }
    if (kind === 'request') {
      if (this.quota.requests >= this.quota.maxRequests) return false;
      this.quota.requests++;
      return true;
    }
    if (this.quota.writes >= this.quota.maxWrites) return false;
    this.quota.writes++;
    return true;
  }

  public serialize(): SerializedSocialStore {
    return {
      nextId: this.nextId,
      requireApproval: this.requireApproval,
      accounts: [...this.accounts.values()].map((a) => ({ ...a, online: false })),
      invites: [...this.invites.values()],
      friendships: [...this.friendships].map((k) => {
        const [a, b] = k.split(':').map(Number);
        return [a, b];
      }),
      friendRequests: [...this.friendRequests.values()],
      blocks: [...this.blocks].map((k) => {
        const [a, b] = k.split(':').map(Number);
        return [a, b];
      }),
      alliances: [...this.alliances.values()],
      allianceRequests: [...this.allianceRequests.values()],
      allianceMessages: this.allianceMessages.slice(-200),
      diplomacy: [...this.diplomacy.values()],
      wars: [...this.wars.values()],
    };
  }

  public hydrate(data: SerializedSocialStore): void {
    this.nextId = data.nextId ?? 1;
    this.requireApproval = data.requireApproval ?? true;
    this.accounts = new Map((data.accounts ?? []).map((a) => [a.id, { ...a, online: false }]));
    this.invites = new Map((data.invites ?? []).map((i) => [i.id, i]));
    this.friendships = new Set((data.friendships ?? []).map(([a, b]) => `${Math.min(a, b)}:${Math.max(a, b)}`));
    this.friendRequests = new Map((data.friendRequests ?? []).map((r) => [r.id, r]));
    this.blocks = new Set((data.blocks ?? []).map(([a, b]) => `${a}:${b}`));
    this.alliances = new Map((data.alliances ?? []).map((al) => [al.id, al]));
    this.allianceRequests = new Map((data.allianceRequests ?? []).map((r) => [r.id, r]));
    this.allianceMessages = data.allianceMessages ?? [];
    this.diplomacy = new Map(
      (data.diplomacy ?? []).map((d) => [`${Math.min(d.allianceA, d.allianceB)}:${Math.max(d.allianceA, d.allianceB)}`, d])
    );
    this.wars = new Map((data.wars ?? []).map((w) => [w.id, w]));
  }

  public hasAnyAdmin(): boolean {
    for (const a of this.accounts.values()) {
      if (a.role === 'admin') return true;
    }
    return false;
  }

  public async createInvite(
    createdBy: number,
    label: string,
    maxUses = 30,
    expiresInHours: number | null = 168
  ): Promise<{ rawToken: string; record: InviteRecord }> {
    const rawToken = generateShortInviteCode(6);
    const tokenHash = await sha256Hex(normalizeInviteCode(rawToken));
    const id = this.nextId++;
    const record: InviteRecord = {
      id,
      label: (label.trim() || '반 친구 초대').slice(0, 40),
      tokenHash,
      tokenPreview: rawToken,
      createdBy,
      createdAt: Date.now(),
      expiresAt: expiresInHours ? Date.now() + expiresInHours * 3600_000 : null,
      maxUses: Math.max(1, Math.min(200, maxUses)),
      uses: 0,
      revoked: false,
    };
    this.invites.set(id, record);
    return { rawToken, record };
  }

  public revokeInvite(inviteId: number): boolean {
    const inv = this.invites.get(inviteId);
    if (!inv) return false;
    inv.revoked = true;
    return true;
  }

  public async verifyInviteToken(rawToken: string): Promise<InviteRecord | null> {
    const normalized = normalizeInviteCode(rawToken);
    if (normalized.length < 4) return null;
    const hash = await sha256Hex(normalized);
    const rawHash = await sha256Hex(rawToken.trim());
    const now = Date.now();
    for (const inv of this.invites.values()) {
      if (inv.tokenHash !== hash && inv.tokenHash !== rawHash) continue;
      if (inv.revoked) return null;
      if (inv.expiresAt !== null && now > inv.expiresAt) return null;
      if (inv.uses >= inv.maxUses) return null;
      return inv;
    }
    return null;
  }

  public async registerWithInvite(
    rawToken: string,
    alias: string,
    nationName: string,
    pin?: string
  ): Promise<{ account: InternalAccount; sessionToken: string } | { error: string }> {
    const cleanAlias = alias.trim().slice(0, 18);
    if (cleanAlias.length < 2) {
      return { error: '닉네임은 2자 이상이어야 합니다.' };
    }
    const cleanNation = (nationName.trim() || `${cleanAlias} 공화국`).slice(0, 24);

    // Check duplicate alias (case-insensitive)
    for (const acc of this.accounts.values()) {
      if (acc.alias.toLowerCase() === cleanAlias.toLowerCase()) {
        return { error: '이미 사용 중인 닉네임입니다. 기존 계정 로그인을 이용하세요.' };
      }
    }

    const isFirstAccount = this.accounts.size === 0;
    let invite: InviteRecord | null = null;
    // First registrant (server admin) can sign up without an invite code!
    if (!isFirstAccount) {
      invite = await this.verifyInviteToken(rawToken);
      if (!invite) {
        return { error: '유효하지 않거나 만료/폐기된 초대 코드입니다.' };
      }
    }

    const sessionToken = generateRandomToken(24);
    const sessionHash = await sha256Hex(sessionToken);
    const pinHash = pin && pin.trim().length >= 4 ? await sha256Hex(pin.trim()) : null;

    const id = this.nextId++;
    const account: InternalAccount = {
      id,
      alias: cleanAlias,
      nationName: cleanNation,
      pinHash,
      role: isFirstAccount ? 'admin' : 'player',
      status: isFirstAccount || !this.requireApproval ? 'approved' : 'pending',
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
      online: true,
      sessionHashes: [sessionHash],
      invitedByInviteId: invite ? invite.id : null,
    };

    if (invite) invite.uses++;
    this.accounts.set(id, account);
    return { account, sessionToken };
  }

  public async loginWithPin(
    alias: string,
    pin: string
  ): Promise<{ account: InternalAccount; sessionToken: string } | { error: string }> {
    const cleanAlias = alias.trim().toLowerCase();
    const target = [...this.accounts.values()].find((a) => a.alias.toLowerCase() === cleanAlias);
    if (!target) return { error: '해당 닉네임의 계정을 찾을 수 없습니다.' };
    if (target.status === 'banned') return { error: '접속이 차단된 계정입니다.' };
    if (!target.pinHash) return { error: '비밀번호(PIN)가 설정되지 않은 계정입니다. 관리자에게 문의하세요.' };

    const hash = await sha256Hex(pin.trim());
    if (hash !== target.pinHash) return { error: '비밀번호(PIN)가 일치하지 않습니다.' };

    const sessionToken = generateRandomToken(24);
    const sessionHash = await sha256Hex(sessionToken);
    target.sessionHashes = [...target.sessionHashes.slice(-4), sessionHash];
    target.lastSeenAt = Date.now();
    return { account: target, sessionToken };
  }

  public async getAccountBySession(rawSession: string | null | undefined): Promise<InternalAccount | null> {
    if (!rawSession) return null;
    const hash = await sha256Hex(rawSession);
    for (const acc of this.accounts.values()) {
      if (acc.sessionHashes.includes(hash)) return acc;
    }
    return null;
  }

  public setOnline(accountId: number, online: boolean): void {
    const acc = this.accounts.get(accountId);
    if (!acc) return;
    acc.online = online;
    acc.lastSeenAt = Date.now();
  }

  public getAllianceOf(accountId: number): InternalAlliance | null {
    for (const al of this.alliances.values()) {
      if (al.members.some((m) => m.accountId === accountId)) return al;
    }
    return null;
  }

  public getMemberRole(alliance: InternalAlliance, accountId: number): AllianceRole | null {
    return alliance.members.find((m) => m.accountId === accountId)?.role ?? null;
  }

  public getRelationBetweenAccounts(aId: number, bId: number): 'self' | 'ally' | DiplomacyStatus {
    if (aId === bId) return 'self';
    const alA = this.getAllianceOf(aId);
    const alB = this.getAllianceOf(bId);
    if (!alA || !alB) return 'neutral';
    if (alA.id === alB.id) return 'ally';
    return this.getDiplomacyStatus(alA.id, alB.id);
  }

  public getDiplomacyStatus(alA: number, alB: number): DiplomacyStatus {
    if (alA === alB) return 'peace';
    const [x, y] = pairKey(alA, alB);
    const rel = this.diplomacy.get(`${x}:${y}`);
    if (!rel) return 'neutral';
    if (rel.expiresAt !== null && Date.now() > rel.expiresAt) {
      rel.status = 'neutral';
      rel.expiresAt = null;
    }
    return rel.status;
  }

  public isBlocked(a: number, b: number): boolean {
    return this.blocks.has(`${a}:${b}`) || this.blocks.has(`${b}:${a}`);
  }

  public recordWarCaptureScore(attackerAccId: number, defenderAccId: number | null, points: number): void {
    if (defenderAccId === null) return;
    const alA = this.getAllianceOf(attackerAccId);
    const alB = this.getAllianceOf(defenderAccId);
    if (!alA || !alB || alA.id === alB.id) return;
    for (const war of this.wars.values()) {
      if (!war.active || !war.approved) continue;
      if (war.attackerAllianceId === alA.id && war.defenderAllianceId === alB.id) {
        war.attackerScore += points;
      } else if (war.defenderAllianceId === alA.id && war.attackerAllianceId === alB.id) {
        war.defenderScore += points;
      }
    }
  }

  public toPublicAccount(acc: InternalAccount): PublicAccount {
    return {
      id: acc.id,
      alias: acc.alias,
      nationName: acc.nationName,
      role: acc.role,
      status: acc.status,
      online: acc.online,
      lastSeenAt: acc.lastSeenAt,
      createdAt: acc.createdAt,
      allianceId: this.getAllianceOf(acc.id)?.id ?? null,
    };
  }

  public setApprovalStatus(accountId: number, status: AccountStatus): boolean {
    const acc = this.accounts.get(accountId);
    if (!acc || acc.role === 'admin') return false;
    acc.status = status;
    return true;
  }

  public handleSocialAction(
    actorId: number,
    action: SocialAction
  ): { ok: boolean; error?: string; systemMessage?: string } {
    const actor = this.accounts.get(actorId);
    if (!actor || actor.status !== 'approved') return { ok: false, error: '승인된 계정이 아닙니다.' };

    switch (action.type) {
      case 'update_profile': {
        if (action.alias) {
          const clean = action.alias.trim().slice(0, 18);
          if (clean.length < 2) return { ok: false, error: '닉네임은 2자 이상이어야 합니다.' };
          const dup = [...this.accounts.values()].some(
            (a) => a.id !== actorId && a.alias.toLowerCase() === clean.toLowerCase()
          );
          if (dup) return { ok: false, error: '이미 사용 중인 닉네임입니다.' };
          actor.alias = clean;
        }
        if (action.nationName !== undefined) {
          actor.nationName = (action.nationName.trim() || `${actor.alias} 공화국`).slice(0, 24);
        }
        return { ok: true };
      }

      case 'friend_request': {
        const target = this.accounts.get(action.targetId);
        if (!target || target.id === actorId) return { ok: false, error: '대상 플레이어를 찾을 수 없습니다.' };
        if (this.isBlocked(actorId, target.id)) return { ok: false, error: '차단된 관계입니다.' };
        const [a, b] = pairKey(actorId, target.id);
        if (this.friendships.has(`${a}:${b}`)) return { ok: false, error: '이미 친구입니다.' };
        // Prevent duplicate requests
        for (const r of this.friendRequests.values()) {
          if (r.fromId === actorId && r.toId === target.id) {
            return { ok: false, error: '이미 친구 요청을 보냈습니다.' };
          }
          if (r.fromId === target.id && r.toId === actorId) {
            // Auto-accept mutual request
            this.friendRequests.delete(r.id);
            this.friendships.add(`${a}:${b}`);
            return { ok: true, systemMessage: `${actor.alias}님과 ${target.alias}님이 친구가 되었습니다.` };
          }
        }
        const id = this.nextId++;
        this.friendRequests.set(id, { id, fromId: actorId, toId: target.id, createdAt: Date.now() });
        return { ok: true };
      }

      case 'friend_accept': {
        const req = this.friendRequests.get(action.requestId);
        if (!req || req.toId !== actorId) return { ok: false, error: '요청을 찾을 수 없습니다.' };
        this.friendRequests.delete(req.id);
        const [a, b] = pairKey(req.fromId, req.toId);
        this.friendships.add(`${a}:${b}`);
        return { ok: true };
      }

      case 'friend_reject': {
        const req = this.friendRequests.get(action.requestId);
        if (!req || (req.toId !== actorId && req.fromId !== actorId)) {
          return { ok: false, error: '요청을 찾을 수 없습니다.' };
        }
        this.friendRequests.delete(req.id);
        return { ok: true };
      }

      case 'friend_remove': {
        const [a, b] = pairKey(actorId, action.targetId);
        this.friendships.delete(`${a}:${b}`);
        return { ok: true };
      }

      case 'block_toggle': {
        if (action.targetId === actorId) return { ok: false, error: '자기 자신은 차단할 수 없습니다.' };
        if (action.block) {
          this.blocks.add(`${actorId}:${action.targetId}`);
          const [a, b] = pairKey(actorId, action.targetId);
          this.friendships.delete(`${a}:${b}`);
          for (const [rid, r] of this.friendRequests) {
            if (
              (r.fromId === actorId && r.toId === action.targetId) ||
              (r.fromId === action.targetId && r.toId === actorId)
            ) {
              this.friendRequests.delete(rid);
            }
          }
        } else {
          this.blocks.delete(`${actorId}:${action.targetId}`);
        }
        return { ok: true };
      }

      case 'alliance_create': {
        if (this.getAllianceOf(actorId)) return { ok: false, error: '이미 동맹에 소속되어 있습니다.' };
        const name = action.name.trim().slice(0, 24);
        const tag = action.tag.trim().toUpperCase().replace(/[^A-Z0-9가-힣]/g, '').slice(0, 4);
        if (name.length < 2 || tag.length < 2) {
          return { ok: false, error: '동맹 이름과 태그(2~4자)를 입력하세요.' };
        }
        for (const al of this.alliances.values()) {
          if (al.name.toLowerCase() === name.toLowerCase() || al.tag.toLowerCase() === tag.toLowerCase()) {
            return { ok: false, error: '이미 존재하는 동맹 이름 또는 태그입니다.' };
          }
        }
        const id = this.nextId++;
        this.alliances.set(id, {
          id,
          name,
          tag,
          description: (action.description ?? '').trim().slice(0, 140),
          announcement: '',
          leaderId: actorId,
          wins: 0,
          losses: 0,
          draws: 0,
          createdAt: Date.now(),
          members: [{ accountId: actorId, role: 'leader', joinedAt: Date.now() }],
        });
        return { ok: true, systemMessage: `[${tag}] ${name} 동맹이 창설되었습니다.` };
      }

      case 'alliance_join_request': {
        if (this.getAllianceOf(actorId)) return { ok: false, error: '이미 동맹에 소속되어 있습니다.' };
        const al = this.alliances.get(action.allianceId);
        if (!al) return { ok: false, error: '동맹을 찾을 수 없습니다.' };
        for (const r of this.allianceRequests.values()) {
          if (r.allianceId === al.id && r.accountId === actorId && r.kind === 'join') {
            return { ok: false, error: '이미 가입 신청을 보냈습니다.' };
          }
        }
        const id = this.nextId++;
        this.allianceRequests.set(id, {
          id,
          allianceId: al.id,
          accountId: actorId,
          kind: 'join',
          createdBy: actorId,
          createdAt: Date.now(),
        });
        return { ok: true };
      }

      case 'alliance_invite': {
        const al = this.getAllianceOf(actorId);
        if (!al || al.id !== action.allianceId) return { ok: false, error: '권한이 없습니다.' };
        const role = this.getMemberRole(al, actorId);
        if (role !== 'leader' && role !== 'officer') return { ok: false, error: '동맹장 또는 관리자만 초대할 수 있습니다.' };
        if (this.getAllianceOf(action.targetId)) return { ok: false, error: '상대가 이미 다른 동맹에 소속되어 있습니다.' };
        for (const r of this.allianceRequests.values()) {
          if (r.allianceId === al.id && r.accountId === action.targetId && r.kind === 'invite') {
            return { ok: false, error: '이미 초대장을 보냈습니다.' };
          }
        }
        const id = this.nextId++;
        this.allianceRequests.set(id, {
          id,
          allianceId: al.id,
          accountId: action.targetId,
          kind: 'invite',
          createdBy: actorId,
          createdAt: Date.now(),
        });
        return { ok: true };
      }

      case 'alliance_respond_request': {
        const req = this.allianceRequests.get(action.requestId);
        if (!req) return { ok: false, error: '요청을 찾을 수 없습니다.' };
        const al = this.alliances.get(req.allianceId);
        if (!al) {
          this.allianceRequests.delete(req.id);
          return { ok: false, error: '동맹이 해체되었습니다.' };
        }
        if (req.kind === 'invite') {
          if (req.accountId !== actorId) return { ok: false, error: '권한이 없습니다.' };
        } else {
          const role = this.getMemberRole(al, actorId);
          if (role !== 'leader' && role !== 'officer') return { ok: false, error: '승인 권한이 없습니다.' };
        }
        this.allianceRequests.delete(req.id);
        if (action.accept) {
          if (this.getAllianceOf(req.accountId)) return { ok: false, error: '이미 다른 동맹에 가입했습니다.' };
          al.members.push({ accountId: req.accountId, role: 'member', joinedAt: Date.now() });
          // Remove remaining requests for this account
          for (const [rid, other] of this.allianceRequests) {
            if (other.accountId === req.accountId) this.allianceRequests.delete(rid);
          }
        }
        return { ok: true };
      }

      case 'alliance_leave': {
        const al = this.getAllianceOf(actorId);
        if (!al) return { ok: false, error: '소속 동맹이 없습니다.' };
        al.members = al.members.filter((m) => m.accountId !== actorId);
        if (al.members.length === 0) {
          this.disbandAllianceInternal(al.id);
          return { ok: true, systemMessage: `[${al.tag}] ${al.name} 동맹이 해체되었습니다.` };
        }
        if (al.leaderId === actorId) {
          const next = al.members.find((m) => m.role === 'officer') ?? al.members[0];
          next.role = 'leader';
          al.leaderId = next.accountId;
        }
        return { ok: true };
      }

      case 'alliance_kick': {
        const al = this.getAllianceOf(actorId);
        if (!al) return { ok: false, error: '소속 동맹이 없습니다.' };
        const role = this.getMemberRole(al, actorId);
        if (role !== 'leader' && role !== 'officer') return { ok: false, error: '추방 권한이 없습니다.' };
        if (action.targetId === al.leaderId) return { ok: false, error: '동맹장은 추방할 수 없습니다.' };
        const targetRole = this.getMemberRole(al, action.targetId);
        if (!targetRole) return { ok: false, error: '동맹원이 아닙니다.' };
        if (role === 'officer' && targetRole !== 'member') return { ok: false, error: '동맹장만 관리자를 추방할 수 있습니다.' };
        al.members = al.members.filter((m) => m.accountId !== action.targetId);
        return { ok: true };
      }

      case 'alliance_set_role': {
        const al = this.getAllianceOf(actorId);
        if (!al || al.leaderId !== actorId) return { ok: false, error: '동맹장만 직급을 변경할 수 있습니다.' };
        const target = al.members.find((m) => m.accountId === action.targetId);
        if (!target) return { ok: false, error: '동맹원이 아닙니다.' };
        if (action.role === 'leader') {
          const prev = al.members.find((m) => m.accountId === actorId);
          if (prev) prev.role = 'officer';
          target.role = 'leader';
          al.leaderId = target.accountId;
        } else if (action.targetId !== actorId) {
          target.role = action.role;
        }
        return { ok: true };
      }

      case 'alliance_disband': {
        const al = this.getAllianceOf(actorId);
        if (!al || al.leaderId !== actorId) return { ok: false, error: '동맹장만 동맹을 해체할 수 있습니다.' };
        const label = `[${al.tag}] ${al.name}`;
        this.disbandAllianceInternal(al.id);
        return { ok: true, systemMessage: `${label} 동맹이 해체되었습니다.` };
      }

      case 'alliance_message': {
        const al = this.getAllianceOf(actorId);
        if (!al) return { ok: false, error: '소속 동맹이 없습니다.' };
        const clean = action.text.trim().slice(0, 180);
        if (!clean) return { ok: false, error: '메시지를 입력하세요.' };
        const role = this.getMemberRole(al, actorId);
        const isAnn = Boolean(action.isAnnouncement && (role === 'leader' || role === 'officer'));
        if (isAnn) al.announcement = clean;
        this.allianceMessages.push({
          id: this.nextId++,
          allianceId: al.id,
          authorId: actorId,
          authorAlias: actor.alias,
          text: clean,
          isAnnouncement: isAnn,
          createdAt: Date.now(),
        });
        if (this.allianceMessages.length > 250) {
          this.allianceMessages.splice(0, this.allianceMessages.length - 250);
        }
        return { ok: true };
      }

      case 'diplomacy_propose': {
        const al = this.getAllianceOf(actorId);
        if (!al) return { ok: false, error: '동맹 소속이어야 외교를 진행할 수 있습니다.' };
        const role = this.getMemberRole(al, actorId);
        if (role !== 'leader' && role !== 'officer') return { ok: false, error: '외교 권한이 없습니다.' };
        const target = this.alliances.get(action.targetAllianceId);
        if (!target || target.id === al.id) return { ok: false, error: '대상 동맹이 올바르지 않습니다.' };
        if (action.status === 'war') {
          return this.handleSocialAction(actorId, { type: 'war_declare', targetAllianceId: target.id });
        }
        const [x, y] = pairKey(al.id, target.id);
        const key = `${x}:${y}`;
        const existing = this.diplomacy.get(key) ?? {
          id: this.nextId++,
          allianceA: x,
          allianceB: y,
          status: 'neutral' as DiplomacyStatus,
          proposedBy: null,
          proposedStatus: null,
          updatedAt: Date.now(),
          expiresAt: null,
        };
        existing.proposedBy = al.id;
        existing.proposedStatus = action.status;
        existing.updatedAt = Date.now();
        if (action.durationHours && action.durationHours > 0) {
          existing.expiresAt = Date.now() + action.durationHours * 3600_000;
        }
        this.diplomacy.set(key, existing);
        return { ok: true, systemMessage: `[${al.tag}] 동맹이 [${target.tag}] 동맹에 ${diplomacyLabel(action.status)}을(를) 제안했습니다.` };
      }

      case 'diplomacy_respond': {
        const al = this.getAllianceOf(actorId);
        if (!al) return { ok: false, error: '소속 동맹이 없습니다.' };
        const role = this.getMemberRole(al, actorId);
        if (role !== 'leader' && role !== 'officer') return { ok: false, error: '응답 권한이 없습니다.' };
        const [x, y] = pairKey(al.id, action.targetAllianceId);
        const rel = this.diplomacy.get(`${x}:${y}`);
        if (!rel || !rel.proposedStatus || rel.proposedBy === al.id) {
          return { ok: false, error: '응답할 외교 제안이 없습니다.' };
        }
        const target = this.alliances.get(action.targetAllianceId);
        if (action.accept) {
          rel.status = rel.proposedStatus;
          if (rel.status === 'peace' || rel.status === 'truce') {
            this.endWarsBetween(x, y, 'treaty');
          }
          rel.proposedBy = null;
          rel.proposedStatus = null;
          rel.updatedAt = Date.now();
          return {
            ok: true,
            systemMessage: `[${al.tag}]와 [${target?.tag ?? '?'}] 사이에 ${diplomacyLabel(rel.status)}이(가) 체결되었습니다!`,
          };
        }
        rel.proposedBy = null;
        rel.proposedStatus = null;
        rel.updatedAt = Date.now();
        return { ok: true };
      }

      case 'war_declare': {
        const al = this.getAllianceOf(actorId);
        if (!al) return { ok: false, error: '동맹에 소속되어야 전쟁을 선포할 수 있습니다.' };
        const role = this.getMemberRole(al, actorId);
        if (role !== 'leader' && role !== 'officer') {
          return { ok: false, error: '동맹장 또는 관리자만 전쟁을 선포할 수 있습니다.' };
        }
        const target = this.alliances.get(action.targetAllianceId);
        if (!target || target.id === al.id) return { ok: false, error: '대상 동맹을 찾을 수 없습니다.' };
        for (const w of this.wars.values()) {
          if (
            w.active &&
            ((w.attackerAllianceId === al.id && w.defenderAllianceId === target.id) ||
              (w.attackerAllianceId === target.id && w.defenderAllianceId === al.id))
          ) {
            return { ok: false, error: '이미 전쟁 진행 중이거나 승인 대기 중인 동맹입니다.' };
          }
        }
        const id = this.nextId++;
        const autoApprove = role === 'leader';
        this.wars.set(id, {
          id,
          attackerAllianceId: al.id,
          defenderAllianceId: target.id,
          attackerName: `[${al.tag}] ${al.name}`,
          defenderName: `[${target.tag}] ${target.name}`,
          declaredBy: actorId,
          startedAt: Date.now(),
          endedAt: null,
          active: true,
          approved: autoApprove,
          attackerScore: 0,
          defenderScore: 0,
          winnerAllianceId: null,
          reason: (action.reason ?? '영토 분쟁').trim().slice(0, 60),
        });
        if (autoApprove) {
          this.setDiplomacyWar(al.id, target.id);
          return { ok: true, systemMessage: `⚔️ [${al.tag}] ${al.name} 동맹이 [${target.tag}] ${target.name} 동맹에 전쟁을 선포했습니다!` };
        }
        return { ok: true, systemMessage: `[${al.tag}] 관리자가 전쟁 선포를 요청했습니다 (동맹장 승인 대기).` };
      }

      case 'war_approve': {
        const war = this.wars.get(action.warId);
        if (!war || !war.active || war.approved) return { ok: false, error: '승인할 전쟁이 없습니다.' };
        const al = this.alliances.get(war.attackerAllianceId);
        if (!al || al.leaderId !== actorId) return { ok: false, error: '동맹장만 전쟁을 승인할 수 있습니다.' };
        war.approved = true;
        war.startedAt = Date.now();
        this.setDiplomacyWar(war.attackerAllianceId, war.defenderAllianceId);
        return { ok: true, systemMessage: `⚔️ ${war.attackerName} vs ${war.defenderName} 전쟁이 개시되었습니다!` };
      }

      case 'war_end': {
        const war = this.wars.get(action.warId);
        if (!war || !war.active) return { ok: false, error: '진행 중인 전쟁이 없습니다.' };
        const al = this.getAllianceOf(actorId);
        if (!al || (al.id !== war.attackerAllianceId && al.id !== war.defenderAllianceId)) {
          return { ok: false, error: '권한이 없습니다.' };
        }
        const role = this.getMemberRole(al, actorId);
        if (role !== 'leader' && role !== 'officer') return { ok: false, error: '권한이 없습니다.' };
        this.concludeWar(war, 'ended');
        return { ok: true, systemMessage: `${war.attackerName} vs ${war.defenderName} 전쟁이 종료되었습니다.` };
      }
    }
  }

  private setDiplomacyWar(a: number, b: number): void {
    const [x, y] = pairKey(a, b);
    this.diplomacy.set(`${x}:${y}`, {
      id: this.nextId++,
      allianceA: x,
      allianceB: y,
      status: 'war',
      proposedBy: null,
      proposedStatus: null,
      updatedAt: Date.now(),
      expiresAt: null,
    });
  }

  private endWarsBetween(a: number, b: number, reason: string): void {
    for (const w of this.wars.values()) {
      if (!w.active) continue;
      if (
        (w.attackerAllianceId === a && w.defenderAllianceId === b) ||
        (w.attackerAllianceId === b && w.defenderAllianceId === a)
      ) {
        this.concludeWar(w, reason);
      }
    }
  }

  private concludeWar(war: WarRecord, reason: string): void {
    war.active = false;
    war.endedAt = Date.now();
    war.reason = reason;
    const alA = this.alliances.get(war.attackerAllianceId);
    const alB = this.alliances.get(war.defenderAllianceId);
    if (war.attackerScore > war.defenderScore) {
      war.winnerAllianceId = war.attackerAllianceId;
      if (alA) alA.wins++;
      if (alB) alB.losses++;
    } else if (war.defenderScore > war.attackerScore) {
      war.winnerAllianceId = war.defenderAllianceId;
      if (alB) alB.wins++;
      if (alA) alA.losses++;
    } else {
      if (alA) alA.draws++;
      if (alB) alB.draws++;
    }
    const [x, y] = pairKey(war.attackerAllianceId, war.defenderAllianceId);
    const rel = this.diplomacy.get(`${x}:${y}`);
    if (rel && rel.status === 'war') {
      rel.status = 'peace';
      rel.updatedAt = Date.now();
    }
  }

  private disbandAllianceInternal(allianceId: number): void {
    this.alliances.delete(allianceId);
    for (const [rid, req] of this.allianceRequests) {
      if (req.allianceId === allianceId) this.allianceRequests.delete(rid);
    }
    for (const [key, rel] of this.diplomacy) {
      if (rel.allianceA === allianceId || rel.allianceB === allianceId) {
        this.diplomacy.delete(key);
      }
    }
    for (const war of this.wars.values()) {
      if (war.active && (war.attackerAllianceId === allianceId || war.defenderAllianceId === allianceId)) {
        this.concludeWar(war, 'disbanded');
      }
    }
  }

  public getStateFor(
    accountId: number,
    playerScores: Map<number, { score: number; towerCount: number }>
  ): SocialStatePayload {
    const me = this.accounts.get(accountId);
    const isAdmin = me?.role === 'admin';
    const myAlliance = this.getAllianceOf(accountId);

    const friends: number[] = [];
    for (const key of this.friendships) {
      const [a, b] = key.split(':').map(Number);
      if (a === accountId) friends.push(b);
      else if (b === accountId) friends.push(a);
    }

    const blocked: number[] = [];
    for (const key of this.blocks) {
      const [blocker, target] = key.split(':').map(Number);
      if (blocker === accountId) blocked.push(target);
    }

    const alliances: AllianceSummary[] = [...this.alliances.values()].map((al) => {
      let score = 0;
      let towerCount = 0;
      for (const m of al.members) {
        const st = playerScores.get(m.accountId);
        if (st) {
          score += st.score;
          towerCount += st.towerCount;
        }
      }
      return {
        id: al.id,
        name: al.name,
        tag: al.tag,
        description: al.description,
        leaderId: al.leaderId,
        memberCount: al.members.length,
        score,
        towerCount,
        wins: al.wins,
        losses: al.losses,
        draws: al.draws,
        createdAt: al.createdAt,
        members: al.members,
        announcement: al.announcement,
      };
    });
    alliances.sort((a, b) => b.score - a.score);

    const incomingFriendRequests = [...this.friendRequests.values()].filter((r) => r.toId === accountId);
    const outgoingFriendRequests = [...this.friendRequests.values()].filter((r) => r.fromId === accountId);

    const allianceRequests = [...this.allianceRequests.values()].filter(
      (r) =>
        r.accountId === accountId ||
        (myAlliance && r.allianceId === myAlliance.id)
    );

    const allianceMessages = myAlliance
      ? this.allianceMessages.filter((m) => m.allianceId === myAlliance.id).slice(-50)
      : [];

    const payload: SocialStatePayload = {
      meId: accountId,
      accounts: [...this.accounts.values()].map((a) => this.toPublicAccount(a)),
      friends,
      incomingFriendRequests,
      outgoingFriendRequests,
      blocked,
      alliances,
      allianceRequests,
      allianceMessages,
      diplomacy: [...this.diplomacy.values()],
      wars: [...this.wars.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, 40),
    };

    if (isAdmin) {
      payload.invites = [...this.invites.values()].map(({ tokenHash: _, ...rest }) => rest);
      payload.requireApproval = this.requireApproval;
      payload.quota = { ...this.quota };
    }

    return payload;
  }
}

export function diplomacyLabel(status: DiplomacyStatus): string {
  switch (status) {
    case 'peace': return '평화 협정';
    case 'truce': return '휴전';
    case 'nap': return '불가침 협정';
    case 'war': return '전쟁';
    default: return '중립';
  }
}

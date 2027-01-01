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
  CongressProposal,
  CongressSession,
  DiplomacyRelation,
  DiplomacyStatus,
  FriendRequest,
  HistoryEventType,
  InviteRecord,
  LawType,
  MergedNationRecord,
  MergerProposal,
  PublicAccount,
  SocialAction,
  SocialStatePayload,
  WarRecord,
  WorldHistoryEntry,
} from './socialTypes';
import { ActiveWorldRules, MAP_REGION_LABELS, MapRegion, NationStatus } from './types';

export const CONGRESS_INTERVAL_MS = 10 * 60_000;
export const CONGRESS_DURATION_MS = 5 * 60_000;
export const LAW_COOLDOWN_MS = 10 * 60_000;
export const EXILE_SUPPORT_COOLDOWN_MS = 2 * 60_000;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function defaultWorldRules(): ActiveWorldRules {
  return {
    warBannedUntil: null,
    productionMultiplier: 1.0,
    productionEndsAt: null,
    protectedRegions: [],
    passageRule: 'normal',
    passageEndsAt: null,
    sanctionedAccountIds: [],
    worldGoal: null,
  };
}

export interface SocialActionResult {
  ok: boolean;
  error?: string;
  systemMessage?: string;
  forceWorldBroadcast?: boolean;
  executeMerger?: MergerProposal;
  executeIndependence?: { accountId: number; newNationName: string };
  executeTempCapital?: { accountId: number; towerId: number };
}

interface InternalAccount {
  id: number;
  alias: string;
  nationName: string;
  flagColor?: string;
  nationStatus?: NationStatus;
  mergedIntoId?: number | null;
  pastNames?: string[];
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
  // Extended world systems (optional for seamless legacy migration)
  history?: WorldHistoryEntry[];
  mergers?: MergerProposal[];
  mergedRecords?: MergedNationRecord[];
  congressSession?: CongressSession | null;
  congressHistory?: CongressSession[];
  proposals?: CongressProposal[];
  worldRules?: ActiveWorldRules;
  nextCongressAt?: number;
  lawCooldowns?: Record<string, number>;
  congressCounter?: number;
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

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function hashPin(rawPin: string): Promise<string> {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(rawPin.trim()),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: 100_000, hash: 'SHA-256' },
    key,
    256
  );
  return `pbkdf2:${bytesToHex(saltBytes)}:${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyPin(rawPin: string, storedHash: string): Promise<{ ok: boolean; needsUpgrade: boolean }> {
  const clean = rawPin.trim();
  if (storedHash.startsWith('pbkdf2:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 3) return { ok: false, needsUpgrade: false };
    const saltBytes = hexToBytes(parts[1]);
    const expectedHex = parts[2];
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(clean),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const derived = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: saltBytes.buffer as ArrayBuffer, iterations: 100_000, hash: 'SHA-256' },
      key,
      256
    );
    return { ok: timingSafeEqualHex(bytesToHex(new Uint8Array(derived)), expectedHex), needsUpgrade: false };
  }
  // Legacy unsalted SHA-256 compatibility (auto-upgraded on next successful login)
  const legacyHash = await sha256Hex(clean);
  return { ok: timingSafeEqualHex(legacyHash, storedHash), needsUpgrade: true };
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

  // Extended world systems
  public history: WorldHistoryEntry[] = [];
  private recentHistoryKeys: Map<string, number> = new Map();
  public mergers: Map<number, MergerProposal> = new Map();
  public mergedRecords: MergedNationRecord[] = [];
  public congressSession: CongressSession | null = null;
  public congressHistory: CongressSession[] = [];
  public proposals: Map<number, CongressProposal> = new Map();
  public worldRules: ActiveWorldRules = defaultWorldRules();
  public nextCongressAt = Date.now() + CONGRESS_INTERVAL_MS;
  public lawCooldowns: Record<string, number> = {};
  private exileSupportCooldowns: Map<number, number> = new Map();
  private congressCounter = 0;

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

  public recordHistory(
    entry: {
      type: HistoryEventType;
      actorAccountIds: number[];
      actorNames: string[];
      territoryId?: number | null;
      territoryLabel?: string;
      summary: string;
      result: string;
    },
    dedupeKey?: string
  ): WorldHistoryEntry | null {
    const now = Date.now();
    if (dedupeKey) {
      const prev = this.recentHistoryKeys.get(dedupeKey);
      if (prev && now - prev < 30_000) return null;
      this.recentHistoryKeys.set(dedupeKey, now);
      if (this.recentHistoryKeys.size > 200) {
        for (const [k, ts] of this.recentHistoryKeys) {
          if (now - ts > 60_000) this.recentHistoryKeys.delete(k);
        }
      }
    }
    const record: WorldHistoryEntry = {
      id: this.nextId++,
      timestamp: now,
      type: entry.type,
      actorAccountIds: [...entry.actorAccountIds],
      actorNames: [...entry.actorNames],
      territoryId: entry.territoryId ?? null,
      territoryLabel: entry.territoryLabel,
      summary: entry.summary.slice(0, 180),
      result: entry.result.slice(0, 120),
    };
    this.history.push(record);
    if (this.history.length > 1000) {
      this.history.splice(0, this.history.length - 1000);
    }
    return record;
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
      history: this.history.slice(-1000),
      mergers: [...this.mergers.values()],
      mergedRecords: this.mergedRecords.slice(-200),
      congressSession: this.congressSession,
      congressHistory: this.congressHistory.slice(-100),
      proposals: [...this.proposals.values()].slice(-200),
      worldRules: this.worldRules,
      nextCongressAt: this.nextCongressAt,
      lawCooldowns: { ...this.lawCooldowns },
      congressCounter: this.congressCounter,
    };
  }

  public hydrate(data: SerializedSocialStore): void {
    this.nextId = data.nextId ?? 1;
    this.requireApproval = data.requireApproval ?? true;
    this.accounts = new Map(
      (data.accounts ?? []).map((a) => [
        a.id,
        {
          ...a,
          online: false,
          flagColor: a.flagColor || '#74b9ff',
          nationStatus: a.nationStatus || 'active',
          mergedIntoId: a.mergedIntoId ?? null,
          pastNames: a.pastNames ?? [],
        },
      ])
    );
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
    this.history = data.history ?? [];
    this.mergers = new Map((data.mergers ?? []).map((m) => [m.id, m]));
    this.mergedRecords = data.mergedRecords ?? [];
    this.congressSession = data.congressSession ?? null;
    this.congressHistory = data.congressHistory ?? [];
    this.proposals = new Map((data.proposals ?? []).map((p) => [p.id, p]));
    this.worldRules = data.worldRules
      ? {
          ...defaultWorldRules(),
          ...data.worldRules,
          protectedRegions: data.worldRules.protectedRegions ?? [],
          sanctionedAccountIds: data.worldRules.sanctionedAccountIds ?? [],
        }
      : defaultWorldRules();
    this.nextCongressAt = data.nextCongressAt ?? Date.now() + CONGRESS_INTERVAL_MS;
    this.lawCooldowns = data.lawCooldowns ?? {};
    this.congressCounter = data.congressCounter ?? this.congressHistory.length;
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
      label: (label.trim() || '친구 초대').slice(0, 40),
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
        return { error: '유효하지 않거나 만료·폐기된 초대 코드입니다.' };
      }
    }

    const sessionToken = generateRandomToken(24);
    const sessionHash = await sha256Hex(sessionToken);
    const pinHash = pin && pin.trim().length >= 4 ? await hashPin(pin.trim()) : null;

    const id = this.nextId++;
    const account: InternalAccount = {
      id,
      alias: cleanAlias,
      nationName: cleanNation,
      flagColor: '#74b9ff',
      nationStatus: 'active',
      mergedIntoId: null,
      pastNames: [],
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
    this.recordHistory(
      {
        type: 'nation_created',
        actorAccountIds: [id],
        actorNames: [cleanNation],
        summary: `${cleanNation}(${cleanAlias})이(가) 세계에 출범했습니다.`,
        result: isFirstAccount ? '초기 서버 관리자 국가' : '신규 국가 건국',
      },
      `nation_created:${id}`
    );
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
    if (!target.pinHash) return { error: '비밀번호(PIN)가 설정되지 않은 계정입니다. 관리자에게 임시 비밀번호 발급을 요청하세요.' };

    const check = await verifyPin(pin, target.pinHash);
    if (!check.ok) return { error: '비밀번호(PIN)가 일치하지 않습니다.' };
    if (check.needsUpgrade) {
      target.pinHash = await hashPin(pin);
    }

    const sessionToken = generateRandomToken(24);
    const sessionHash = await sha256Hex(sessionToken);
    target.sessionHashes = [...target.sessionHashes.slice(-4), sessionHash];
    target.lastSeenAt = Date.now();
    return { account: target, sessionToken };
  }

  public async resetAccountPin(
    accountId: number,
    customPin?: string
  ): Promise<{ tempPin: string; alias: string } | { error: string }> {
    const target = this.accounts.get(accountId);
    if (!target) return { error: '대상을 찾을 수 없습니다.' };
    if (target.role === 'admin') return { error: '관리자 계정의 비밀번호는 여기서 재설정할 수 없습니다.' };
    const nextPin = customPin && customPin.trim().length > 0 ? customPin.trim() : generateShortInviteCode(6);
    if (nextPin.length < 4 || nextPin.length > 32) {
      return { error: '임시 비밀번호는 4자 이상 32자 이하이어야 합니다.' };
    }
    target.pinHash = await hashPin(nextPin);
    target.sessionHashes = [];
    return { tempPin: nextPin, alias: target.alias };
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

  public syncNationStatus(accountId: number, status: NationStatus): void {
    const acc = this.accounts.get(accountId);
    if (!acc) return;
    if (acc.nationStatus === status) return;
    acc.nationStatus = status;
  }

  public finalizeMerger(
    proposal: MergerProposal,
    transferredTowers: number,
    transferredScore: number
  ): MergedNationRecord | null {
    const survivor = this.accounts.get(proposal.leaderId);
    const absorbedId = proposal.proposerId === proposal.leaderId ? proposal.targetId : proposal.proposerId;
    const absorbed = this.accounts.get(absorbedId);
    if (!survivor || !absorbed) return null;

    const survivorPrevName = survivor.nationName;
    const absorbedPrevName = absorbed.nationName;

    survivor.pastNames = [...(survivor.pastNames ?? []), survivorPrevName].slice(-12);
    absorbed.pastNames = [...(absorbed.pastNames ?? []), absorbedPrevName].slice(-12);
    survivor.nationName = proposal.proposedName;
    survivor.flagColor = proposal.proposedFlagColor;
    if (survivor.nationStatus === 'exiled') survivor.nationStatus = 'active';
    absorbed.nationStatus = 'merged';
    absorbed.mergedIntoId = survivor.id;

    // Transfer alliance membership if survivor has none and absorbed does
    const survivorAl = this.getAllianceOf(survivor.id);
    const absorbedAl = this.getAllianceOf(absorbed.id);
    if (absorbedAl) {
      if (!survivorAl) {
        const mem = absorbedAl.members.find((m) => m.accountId === absorbed.id);
        if (mem) {
          mem.accountId = survivor.id;
          if (absorbedAl.leaderId === absorbed.id) absorbedAl.leaderId = survivor.id;
        }
      } else {
        absorbedAl.members = absorbedAl.members.filter((m) => m.accountId !== absorbed.id);
        if (absorbedAl.members.length === 0) {
          this.disbandAllianceInternal(absorbedAl.id);
        } else if (absorbedAl.leaderId === absorbed.id) {
          const next = absorbedAl.members.find((m) => m.role === 'officer') ?? absorbedAl.members[0];
          next.role = 'leader';
          absorbedAl.leaderId = next.accountId;
        }
      }
    }

    proposal.status = 'completed';
    proposal.completedAt = Date.now();

    const rec: MergedNationRecord = {
      id: this.nextId++,
      survivorId: survivor.id,
      absorbedId: absorbed.id,
      survivorPrevName,
      absorbedPrevName,
      newNationName: proposal.proposedName,
      newFlagColor: proposal.proposedFlagColor,
      transferredTowers,
      transferredScore,
      mergedAt: Date.now(),
    };
    this.mergedRecords.push(rec);

    this.recordHistory({
      type: 'merger',
      actorAccountIds: [survivor.id, absorbed.id],
      actorNames: [survivorPrevName, absorbedPrevName],
      summary: `${survivorPrevName}와(과) ${absorbedPrevName}이(가) '${proposal.proposedName}'(으)로 합병되었습니다.`,
      result: `거점 ${transferredTowers}개 · 점수 ${transferredScore} 통합`,
    });
    return rec;
  }

  public conveneCongress(force = false, initiatorName?: string): CongressSession | null {
    const now = Date.now();
    if (this.congressSession && this.congressSession.active) return this.congressSession;
    if (!force && now < this.nextCongressAt) return null;

    this.congressCounter++;
    const session: CongressSession = {
      id: this.nextId++,
      number: this.congressCounter,
      openedAt: now,
      closesAt: now + CONGRESS_DURATION_MS,
      active: true,
      summary: initiatorName ? `${initiatorName} 발의로 임시 총회 개회` : '정기 세계 의회 개회',
    };
    this.congressSession = session;
    this.nextCongressAt = now + CONGRESS_INTERVAL_MS;
    this.recordHistory(
      {
        type: 'congress_opened',
        actorAccountIds: [],
        actorNames: [initiatorName ?? '세계 의회'],
        summary: `제${session.number}차 세계 의회가 개회되었습니다.`,
        result: `투표 마감 ${Math.round(CONGRESS_DURATION_MS / 60_000)}분 후`,
      },
      `congress_opened:${session.id}`
    );
    return session;
  }

  public tickCongress(now = Date.now(), totalWorldScore = 0): { changed: boolean; systemMessages: string[] } {
    let changed = false;
    const systemMessages: string[] = [];

    // 1. Auto-expire finished laws
    if (this.worldRules.warBannedUntil && this.worldRules.warBannedUntil <= now) {
      this.worldRules.warBannedUntil = null;
      systemMessages.push('세계 의회 전쟁 금지령이 종료되었습니다.');
      changed = true;
    }
    if (this.worldRules.productionEndsAt && this.worldRules.productionEndsAt <= now) {
      this.worldRules.productionEndsAt = null;
      this.worldRules.productionMultiplier = 1.0;
      systemMessages.push('세계 의회 생산량 조정 법안이 종료되었습니다.');
      changed = true;
    }
    if (this.worldRules.passageEndsAt && this.worldRules.passageEndsAt <= now) {
      this.worldRules.passageEndsAt = null;
      this.worldRules.passageRule = 'normal';
      systemMessages.push('세계 의회 통행 규칙 법안이 종료되었습니다.');
      changed = true;
    }
    const prevProtectedLen = this.worldRules.protectedRegions.length;
    this.worldRules.protectedRegions = this.worldRules.protectedRegions.filter((r) => r.endsAt > now);
    if (this.worldRules.protectedRegions.length !== prevProtectedLen) changed = true;

    const prevSanctionLen = this.worldRules.sanctionedAccountIds.length;
    this.worldRules.sanctionedAccountIds = this.worldRules.sanctionedAccountIds.filter((s) => s.endsAt > now);
    if (this.worldRules.sanctionedAccountIds.length !== prevSanctionLen) changed = true;

    // 2. Check world goal progress
    if (this.worldRules.worldGoal) {
      this.worldRules.worldGoal.currentScore = totalWorldScore;
      if (totalWorldScore >= this.worldRules.worldGoal.targetScore) {
        systemMessages.push(`공동 목표 '${this.worldRules.worldGoal.title}' 달성! (총점 ${totalWorldScore})`);
        this.worldRules.worldGoal = null;
        changed = true;
      } else if (now >= this.worldRules.worldGoal.endsAt) {
        systemMessages.push(`공동 목표 '${this.worldRules.worldGoal.title}' 기간이 만료되었습니다.`);
        this.worldRules.worldGoal = null;
        changed = true;
      }
    }

    // 3. Auto-open periodic Congress
    if (!this.congressSession && now >= this.nextCongressAt && this.accounts.size >= 1) {
      const s = this.conveneCongress(false);
      if (s) {
        systemMessages.push(`제${s.number}차 세계 의회가 개회되었습니다. 법안을 상정하고 투표하세요.`);
        changed = true;
      }
    }

    // 4. Tally proposals & close expired session
    for (const p of this.proposals.values()) {
      if (p.status !== 'voting' || now < p.closesAt) continue;
      let yes = 0;
      let no = 0;
      let abstain = 0;
      for (const choice of Object.values(p.votes)) {
        if (choice === 'yes') yes++;
        else if (choice === 'no') no++;
        else abstain++;
      }
      const decisive = yes + no;
      const ratio = decisive > 0 ? yes / decisive : 0;
      const passed = decisive > 0 && (p.threshold > 0.5 ? ratio >= p.threshold : ratio > 0.5);
      p.status = passed ? 'passed' : 'rejected';
      p.resolvedAt = now;
      p.resultSummary = `찬성 ${yes} · 반대 ${no} · 기권 ${abstain} (${passed ? '가결' : '부결'})`;

      if (passed) {
        this.applyPassedLaw(p, now, totalWorldScore);
        systemMessages.push(`[의회 가결] ${p.title} — ${p.resultSummary}`);
      } else {
        systemMessages.push(`[의회 부결] ${p.title} — ${p.resultSummary}`);
      }
      this.recordHistory({
        type: passed ? 'law_passed' : 'law_rejected',
        actorAccountIds: [p.proposerId],
        actorNames: [p.proposerName],
        summary: `법안 '${p.title}'이(가) ${passed ? '가결' : '부결'}되었습니다.`,
        result: p.resultSummary,
      });
      changed = true;
    }

    if (this.congressSession && this.congressSession.active && now >= this.congressSession.closesAt) {
      const closed = this.congressSession;
      closed.active = false;
      const sessionProps = [...this.proposals.values()].filter((pr) => pr.sessionId === closed.id);
      const passedCnt = sessionProps.filter((pr) => pr.status === 'passed').length;
      closed.summary = `안건 ${sessionProps.length}건 · 가결 ${passedCnt}건`;
      this.congressHistory.push(closed);
      if (this.congressHistory.length > 100) this.congressHistory.shift();
      this.congressSession = null;
      this.nextCongressAt = now + CONGRESS_INTERVAL_MS;
      changed = true;
    }

    return { changed, systemMessages };
  }

  private applyPassedLaw(p: CongressProposal, now: number, totalWorldScore: number): void {
    const durationMin = Math.max(5, Math.min(240, p.params.durationMinutes ?? 20));
    const endsAt = now + durationMin * 60_000;
    this.lawCooldowns[p.lawType] = now + LAW_COOLDOWN_MS;

    switch (p.lawType) {
      case 'war_ban':
        this.worldRules.warBannedUntil = endsAt;
        break;
      case 'production_rate': {
        const mult = Math.max(0.5, Math.min(2.0, p.params.multiplier ?? 1.25));
        this.worldRules.productionMultiplier = mult;
        this.worldRules.productionEndsAt = endsAt;
        break;
      }
      case 'region_protection': {
        const region: MapRegion = p.params.region ?? 'CENTER';
        this.worldRules.protectedRegions = this.worldRules.protectedRegions.filter((r) => r.region !== region);
        this.worldRules.protectedRegions.push({ region, endsAt });
        break;
      }
      case 'passage_rule': {
        const rule = p.params.passageRule ?? 'normal';
        this.worldRules.passageRule = rule;
        this.worldRules.passageEndsAt = rule === 'normal' ? null : endsAt;
        break;
      }
      case 'diplomatic_sanction': {
        const targetId = p.params.targetAccountId;
        if (targetId && this.accounts.has(targetId)) {
          this.worldRules.sanctionedAccountIds = this.worldRules.sanctionedAccountIds.filter(
            (s) => s.accountId !== targetId
          );
          this.worldRules.sanctionedAccountIds.push({ accountId: targetId, endsAt });
        }
        break;
      }
      case 'world_goal': {
        const targetScore = Math.max(totalWorldScore + 500, p.params.targetScore ?? totalWorldScore + 2000);
        this.worldRules.worldGoal = {
          title: p.title,
          targetScore,
          currentScore: totalWorldScore,
          startedAt: now,
          endsAt,
        };
        break;
      }
    }
  }

  public toPublicAccount(acc: InternalAccount): PublicAccount {
    return {
      id: acc.id,
      alias: acc.alias,
      nationName: acc.nationName,
      flagColor: acc.flagColor || '#74b9ff',
      nationStatus: acc.nationStatus || 'active',
      mergedIntoId: acc.mergedIntoId ?? null,
      pastNames: acc.pastNames ?? [],
      role: acc.role,
      status: acc.status,
      online: acc.online,
      lastSeenAt: acc.lastSeenAt,
      createdAt: acc.createdAt,
      allianceId: this.getAllianceOf(acc.id)?.id ?? null,
      hasPin: Boolean(acc.pinHash),
    };
  }

  public setApprovalStatus(accountId: number, status: AccountStatus): boolean {
    const acc = this.accounts.get(accountId);
    if (!acc || acc.role === 'admin') return false;
    acc.status = status;
    return true;
  }

  public handleSocialAction(actorId: number, action: SocialAction): SocialActionResult {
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
          const prevName = actor.nationName;
          const nextName = (action.nationName.trim() || `${actor.alias} 공화국`).slice(0, 24);
          if (prevName && prevName !== nextName) {
            actor.pastNames = [...(actor.pastNames ?? []), prevName].slice(-12);
          }
          actor.nationName = nextName;
        }
        if (action.flagColor && HEX_COLOR_RE.test(action.flagColor)) {
          actor.flagColor = action.flagColor;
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
        this.recordHistory({
          type: 'alliance_formed',
          actorAccountIds: [actorId],
          actorNames: [`[${tag}] ${name}`],
          summary: `${actor.nationName}(${actor.alias})이(가) [${tag}] ${name} 동맹을 창설했습니다.`,
          result: '동맹 창설',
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
            return { ok: false, error: '이미 초대를 보냈습니다.' };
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
        return { ok: true, systemMessage: `[${al.tag}] 동맹이 [${target.tag}] 동맹에 '${diplomacyLabel(action.status)}' 제안을 보냈습니다.` };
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
            systemMessage: `[${al.tag}] · [${target?.tag ?? '?'}] 동맹 간 '${diplomacyLabel(rel.status)}' 체결이 완료되었습니다.`,
          };
        }
        rel.proposedBy = null;
        rel.proposedStatus = null;
        rel.updatedAt = Date.now();
        return { ok: true };
      }

      case 'war_declare': {
        if (this.worldRules.warBannedUntil && this.worldRules.warBannedUntil > Date.now()) {
          return { ok: false, error: '세계 의회 전쟁 금지령이 발효 중입니다.' };
        }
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
          this.recordHistory({
            type: 'war_declared',
            actorAccountIds: [actorId, target.leaderId],
            actorNames: [`[${al.tag}] ${al.name}`, `[${target.tag}] ${target.name}`],
            summary: `[${al.tag}] ${al.name} 동맹이 [${target.tag}] ${target.name}에 전쟁을 선포했습니다.`,
            result: (action.reason ?? '영토 분쟁').trim().slice(0, 60),
          });
          return { ok: true, systemMessage: `[${al.tag}] ${al.name} 동맹이 [${target.tag}] ${target.name} 동맹에 전쟁을 선포했습니다.` };
        }
        return { ok: true, systemMessage: `[${al.tag}] 관리자가 전쟁 선포를 요청했습니다 (동맹장 승인 대기).` };
      }

      case 'war_approve': {
        if (this.worldRules.warBannedUntil && this.worldRules.warBannedUntil > Date.now()) {
          return { ok: false, error: '세계 의회 전쟁 금지령이 발효 중입니다.' };
        }
        const war = this.wars.get(action.warId);
        if (!war || !war.active || war.approved) return { ok: false, error: '승인할 전쟁이 없습니다.' };
        const al = this.alliances.get(war.attackerAllianceId);
        if (!al || al.leaderId !== actorId) return { ok: false, error: '동맹장만 전쟁을 승인할 수 있습니다.' };
        war.approved = true;
        war.startedAt = Date.now();
        this.setDiplomacyWar(war.attackerAllianceId, war.defenderAllianceId);
        this.recordHistory({
          type: 'war_declared',
          actorAccountIds: [actorId],
          actorNames: [war.attackerName, war.defenderName],
          summary: `${war.attackerName} · ${war.defenderName} 전쟁이 개시되었습니다.`,
          result: war.reason,
        });
        return { ok: true, systemMessage: `${war.attackerName} · ${war.defenderName} 전쟁이 개시되었습니다.` };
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
        return { ok: true, systemMessage: `${war.attackerName} · ${war.defenderName} 전쟁이 종료되었습니다.` };
      }

      // ===== Country Merger =====
      case 'merger_propose': {
        if (actor.nationStatus === 'merged') return { ok: false, error: '이미 합병된 국가입니다.' };
        const target = this.accounts.get(action.targetId);
        if (!target || target.id === actorId || target.status !== 'approved') {
          return { ok: false, error: '합병 대상 국가를 찾을 수 없습니다.' };
        }
        if (target.nationStatus === 'merged') return { ok: false, error: '이미 합병된 국가입니다.' };
        const proposedName = action.proposedName.trim().slice(0, 24);
        if (proposedName.length < 2) return { ok: false, error: '통합 국가 이름을 2자 이상 입력하세요.' };
        const flagColor = HEX_COLOR_RE.test(action.proposedFlagColor) ? action.proposedFlagColor : '#74b9ff';
        const leaderId = action.leaderId === target.id ? target.id : actorId;
        for (const m of this.mergers.values()) {
          if (
            (m.status === 'proposed' || m.status === 'confirming') &&
            ((m.proposerId === actorId && m.targetId === target.id) ||
              (m.proposerId === target.id && m.targetId === actorId))
          ) {
            return { ok: false, error: '이미 진행 중인 합병 제안이 있습니다.' };
          }
        }
        const id = this.nextId++;
        this.mergers.set(id, {
          id,
          proposerId: actorId,
          targetId: target.id,
          proposedName,
          proposedFlagColor: flagColor,
          leaderId,
          status: 'proposed',
          proposerConfirmed: false,
          targetConfirmed: false,
          createdAt: Date.now(),
          completedAt: null,
        });
        return {
          ok: true,
          systemMessage: `${actor.nationName}이(가) ${target.nationName}에 '${proposedName}' 합병을 제안했습니다.`,
        };
      }

      case 'merger_respond': {
        const m = this.mergers.get(action.mergerId);
        if (!m || m.status !== 'proposed') return { ok: false, error: '응답할 합병 제안이 없습니다.' };
        if (m.targetId !== actorId) return { ok: false, error: '상대 국가만 응답할 수 있습니다.' };
        if (action.accept) {
          m.status = 'confirming';
          return { ok: true, systemMessage: `합병 제안('${m.proposedName}')이 수락되었습니다. 양국 최종 확인이 필요합니다.` };
        }
        m.status = 'rejected';
        return { ok: true };
      }

      case 'merger_confirm': {
        const m = this.mergers.get(action.mergerId);
        if (!m || m.status !== 'confirming') return { ok: false, error: '최종 확인 단계가 아닙니다.' };
        if (actorId === m.proposerId) m.proposerConfirmed = true;
        else if (actorId === m.targetId) m.targetConfirmed = true;
        else return { ok: false, error: '권한이 없습니다.' };

        if (m.proposerConfirmed && m.targetConfirmed) {
          return {
            ok: true,
            executeMerger: m,
            forceWorldBroadcast: true,
            systemMessage: `양국 최종 합의로 '${m.proposedName}' 통합 국가 합병 절차가 실행됩니다.`,
          };
        }
        return { ok: true };
      }

      case 'merger_cancel': {
        const m = this.mergers.get(action.mergerId);
        if (!m || (m.status !== 'proposed' && m.status !== 'confirming')) {
          return { ok: false, error: '취소할 합병 제안이 없습니다.' };
        }
        if (m.proposerId !== actorId && m.targetId !== actorId) return { ok: false, error: '권한이 없습니다.' };
        m.status = 'cancelled';
        return { ok: true };
      }

      case 'nation_independence': {
        if (actor.nationStatus !== 'merged') return { ok: false, error: '합병 상태인 국가만 독립할 수 있습니다.' };
        const newName = (action.newNationName?.trim() || `${actor.alias} 공화국`).slice(0, 24);
        const prevMergedInto = actor.mergedIntoId;
        actor.nationStatus = 'active';
        actor.mergedIntoId = null;
        actor.nationName = newName;
        const parentName = prevMergedInto ? this.accounts.get(prevMergedInto)?.nationName ?? '통합 국가' : '통합 국가';
        this.recordHistory({
          type: 'independence',
          actorAccountIds: [actorId],
          actorNames: [newName, parentName],
          summary: `${actor.alias} 세력이 ${parentName}에서 독립하여 '${newName}'을(를) 선포했습니다.`,
          result: '독립 국가 재출범',
        });
        return {
          ok: true,
          forceWorldBroadcast: true,
          executeIndependence: { accountId: actorId, newNationName: newName },
          systemMessage: `${newName}(${actor.alias})이(가) ${parentName}에서 독립을 선포했습니다.`,
        };
      }

      // ===== Government in Exile =====
      case 'exile_request_support': {
        if (actor.nationStatus !== 'exiled') return { ok: false, error: '망명 정부 상태에서만 지원 요청이 가능합니다.' };
        const last = this.exileSupportCooldowns.get(actorId) ?? 0;
        if (Date.now() - last < EXILE_SUPPORT_COOLDOWN_MS) {
          const sec = Math.ceil((EXILE_SUPPORT_COOLDOWN_MS - (Date.now() - last)) / 1000);
          return { ok: false, error: `지원 요청 대기 중입니다 (${sec}초 후 재시도).` };
        }
        this.exileSupportCooldowns.set(actorId, Date.now());
        const al = this.getAllianceOf(actorId);
        const msg = `${actor.nationName}(${actor.alias}) 망명 정부가 ${al ? `[${al.tag}] 동맹 및 ` : ''}국제사회에 수도 탈환 지원을 요청했습니다.`;
        if (al) {
          this.allianceMessages.push({
            id: this.nextId++,
            allianceId: al.id,
            authorId: actorId,
            authorAlias: actor.alias,
            text: `[망명 지원 요청] ${actor.nationName} 수도 회복 지원을 요청합니다.`,
            isAnnouncement: true,
            createdAt: Date.now(),
          });
        }
        return { ok: true, systemMessage: msg };
      }

      case 'exile_set_temp_capital': {
        if (actor.nationStatus !== 'exiled') return { ok: false, error: '망명 정부 상태가 아닙니다.' };
        return {
          ok: true,
          forceWorldBroadcast: true,
          executeTempCapital: { accountId: actorId, towerId: action.towerId },
        };
      }

      // ===== World Congress =====
      case 'congress_convene': {
        if (actor.nationStatus === 'merged' || actor.nationStatus === 'fallen') {
          return { ok: false, error: '독립된 활동 국가만 의회를 소집할 수 있습니다.' };
        }
        if (this.congressSession && this.congressSession.active) {
          return { ok: false, error: '이미 세계 의회가 개회 중입니다.' };
        }
        const s = this.conveneCongress(true, actor.nationName);
        if (!s) return { ok: false, error: '의회를 소집할 수 없습니다.' };
        return { ok: true, systemMessage: `${actor.nationName} 발의로 제${s.number}차 세계 의회가 개회되었습니다.` };
      }

      case 'congress_propose': {
        if (actor.nationStatus === 'merged' || actor.nationStatus === 'fallen') {
          return { ok: false, error: '독립된 활동 국가만 법안을 상정할 수 있습니다.' };
        }
        if (!this.congressSession || !this.congressSession.active) {
          return { ok: false, error: '현재 개회 중인 세계 의회가 없습니다. 먼저 소집하세요.' };
        }
        const validTypes: LawType[] = [
          'war_ban',
          'production_rate',
          'region_protection',
          'passage_rule',
          'world_goal',
          'diplomatic_sanction',
        ];
        if (!validTypes.includes(action.lawType)) return { ok: false, error: '올바르지 않은 법안 종류입니다.' };
        const cd = this.lawCooldowns[action.lawType] ?? 0;
        if (Date.now() < cd) {
          const min = Math.ceil((cd - Date.now()) / 60_000);
          return { ok: false, error: `동일 유형 법안 재상정 대기 중입니다 (${min}분 후 가능).` };
        }
        const title = action.title.trim().slice(0, 48);
        if (title.length < 2) return { ok: false, error: '법안 제목을 2자 이상 입력하세요.' };

        const safeParams: CongressProposal['params'] = {
          durationMinutes: Math.max(5, Math.min(240, Number(action.params.durationMinutes) || 20)),
        };
        if (action.lawType === 'production_rate') {
          safeParams.multiplier = Math.max(0.5, Math.min(2.0, Number(action.params.multiplier) || 1.25));
        } else if (action.lawType === 'region_protection') {
          const reg = action.params.region;
          safeParams.region = reg && reg in MAP_REGION_LABELS ? reg : 'CENTER';
        } else if (action.lawType === 'passage_rule') {
          const pr = action.params.passageRule;
          safeParams.passageRule = pr === 'open' || pr === 'closed' || pr === 'normal' ? pr : 'normal';
        } else if (action.lawType === 'diplomatic_sanction') {
          if (!action.params.targetAccountId || !this.accounts.has(action.params.targetAccountId)) {
            return { ok: false, error: '제재 대상 국가를 선택하세요.' };
          }
          safeParams.targetAccountId = action.params.targetAccountId;
        } else if (action.lawType === 'world_goal') {
          safeParams.targetScore = Math.max(500, Math.min(10_000_000, Number(action.params.targetScore) || 3000));
        }

        const threshold = action.lawType === 'war_ban' || action.lawType === 'diplomatic_sanction' ? 0.6 : 0.5;
        const propId = this.nextId++;
        const proposal: CongressProposal = {
          id: propId,
          sessionId: this.congressSession.id,
          proposerId: actorId,
          proposerName: actor.nationName,
          lawType: action.lawType,
          title,
          description: (action.description ?? '').trim().slice(0, 140),
          params: safeParams,
          threshold,
          votes: { [actorId]: 'yes' }, // proposer automatically votes yes (1 nation = 1 vote)
          status: 'voting',
          createdAt: Date.now(),
          closesAt: this.congressSession.closesAt,
          resolvedAt: null,
        };
        this.proposals.set(propId, proposal);
        return { ok: true, systemMessage: `[의회 상정] ${actor.nationName}: '${title}' (찬성 투표 시작)` };
      }

      case 'congress_vote': {
        if (actor.nationStatus === 'merged' || actor.nationStatus === 'fallen') {
          return { ok: false, error: '활동 중인 국가만 투표할 수 있습니다.' };
        }
        const prop = this.proposals.get(action.proposalId);
        if (!prop || prop.status !== 'voting' || Date.now() >= prop.closesAt) {
          return { ok: false, error: '투표 가능한 안건이 아닙니다.' };
        }
        if (action.choice !== 'yes' && action.choice !== 'no' && action.choice !== 'abstain') {
          return { ok: false, error: '잘못된 투표 선택입니다.' };
        }
        // Strictly 1 nation = 1 vote (overwrite previous choice by same accountId)
        prop.votes[actorId] = action.choice;
        return { ok: true };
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
    const winnerName =
      war.winnerAllianceId === war.attackerAllianceId
        ? war.attackerName
        : war.winnerAllianceId === war.defenderAllianceId
          ? war.defenderName
          : '무승부';
    this.recordHistory({
      type: 'war_ended',
      actorAccountIds: [],
      actorNames: [war.attackerName, war.defenderName],
      summary: `${war.attackerName} · ${war.defenderName} 전쟁이 종료되었습니다.`,
      result: `${winnerName} (${war.attackerScore}:${war.defenderScore})`,
    });
  }

  private disbandAllianceInternal(allianceId: number): void {
    const existing = this.alliances.get(allianceId);
    if (existing) {
      this.recordHistory({
        type: 'alliance_disbanded',
        actorAccountIds: [existing.leaderId],
        actorNames: [`[${existing.tag}] ${existing.name}`],
        summary: `[${existing.tag}] ${existing.name} 동맹이 해체되었습니다.`,
        result: '동맹 해체',
      });
    }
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
      history: [...this.history].reverse().slice(0, 200),
      mergers: [...this.mergers.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50),
      mergedRecords: [...this.mergedRecords].reverse().slice(0, 50),
      congressSession: this.congressSession,
      congressHistory: [...this.congressHistory].reverse().slice(0, 30),
      proposals: [...this.proposals.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 80),
      worldRules: this.worldRules,
      nextCongressAt: this.nextCongressAt,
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

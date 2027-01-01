// Cloudflare Workers + Single SQLite-backed Durable Object adapter (0 KRW Free Plan compatible!)
// Server-authoritative simulation driven by client tick heartbeats + Durable Object SQLite persistence.

import { KiometWorld, SerializedWorld } from './src/game/simulation';
import { SerializedSocialStore, SocialStore } from './src/game/socialStore';
import { AccountStatus, RtcSignalPayload, SocialAction } from './src/game/socialTypes';
import { ClientCommand, TICK_MS } from './src/game/types';

export interface Env {
  KIOMET_DO: DurableObjectNamespace;
  ASSETS: Fetcher;
}

const SESSION_COOKIE = 'kiomet_session';

function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function json(data: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...(headers ?? {}) },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') || url.pathname === '/ws') {
      // Single global shared world Durable Object
      const id = env.KIOMET_DO.idFromName('kiomet-global');
      const stub = env.KIOMET_DO.get(id);
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

export class KiometDurableObject {
  private readonly ctx: DurableObjectState;
  private readonly social = new SocialStore();
  private readonly world = new KiometWorld();
  private loaded = false;
  private lastSaveAt = 0;
  private lastTickAt = 0;
  private lastCongressAt = 0;

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
    this.world.getRelation = (a, b) => this.social.getRelationBetweenAccounts(a, b);
    this.world.onWarScore = (a, d, pts) => this.social.recordWarCaptureScore(a, d, pts);
    this.world.onHistoryEvent = (ev) => {
      const key =
        ev.type === 'first_territory' || ev.type === 'exile_started' || ev.type === 'exile_restored'
          ? `${ev.type}:${ev.actorAccountIds.join(',')}`
          : undefined;
      this.social.recordHistory(ev, key);
      if (ev.type === 'exile_started' && ev.actorAccountIds[0]) {
        this.social.syncNationStatus(ev.actorAccountIds[0], 'exiled');
        this.broadcastSocial();
      } else if (ev.type === 'exile_restored' && ev.actorAccountIds[0]) {
        this.social.syncNationStatus(ev.actorAccountIds[0], 'active');
        this.broadcastSocial();
      } else if (ev.type === 'nation_fallen' && ev.actorAccountIds[0]) {
        this.social.syncNationStatus(ev.actorAccountIds[0], 'fallen');
        this.broadcastSocial();
      }
      this.persist(true);
    };
  }

  private syncWorldMeta(): void {
    this.world.worldRules = this.social.worldRules;
    const onlineSet = new Set(this.getOnlinePeerIds());
    for (const a of this.social.accounts.values()) {
      this.world.ensureAccountPlayer(a.id, a.alias, a.nationName, a.flagColor);
      this.world.setPlayerOnline(a.id, onlineSet.has(a.id));
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const rows = [...sql.exec<{ key: string; value: string }>('SELECT key, value FROM kv')];
    for (const r of rows) {
      if (r.key === 'social') this.social.hydrate(JSON.parse(r.value) as SerializedSocialStore);
      if (r.key === 'world') this.world.hydrate(JSON.parse(r.value) as SerializedWorld);
    }
    this.syncWorldMeta();
    if (this.social.invites.size === 0) {
      await this.social.createInvite(0, '초기 친구 초대 코드', 50, null);
      this.persist(true);
    }
  }

  private persist(force = false): void {
    if (!force && Date.now() - this.lastSaveAt < 30_000) return;
    if (!this.social.checkQuota('write')) return;
    this.lastSaveAt = Date.now();
    const sql = this.ctx.storage.sql;
    sql.exec(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      'social',
      JSON.stringify(this.social.serialize())
    );
    sql.exec(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      'world',
      JSON.stringify(this.world.serialize())
    );
  }

  private getOnlinePeerIds(): number[] {
    const ids = new Set<number>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as { accountId?: number } | null;
      if (att?.accountId) ids.add(att.accountId);
    }
    return [...ids].sort((a, b) => a - b);
  }

  private broadcastSocial(): void {
    const scores = this.world.getPlayerScores();
    const onlinePeers = this.getOnlinePeerIds();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as { accountId?: number } | null;
      if (!att?.accountId) continue;
      ws.send(JSON.stringify({ type: 'social', social: this.social.getStateFor(att.accountId, scores), onlinePeers }));
    }
  }

  private broadcastWorld(): void {
    for (const peer of this.ctx.getWebSockets()) {
      const patt = peer.deserializeAttachment() as { accountId?: number } | null;
      if (patt?.accountId) {
        peer.send(JSON.stringify({ type: 'world', snapshot: this.world.getSnapshot(patt.accountId) }));
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    await this.ensureLoaded();
    const url = new URL(request.url);
    const cookies = parseCookies(request.headers.get('cookie'));
    const currentAcc = await this.social.getAccountBySession(cookies[SESSION_COOKIE]);

    if (url.pathname === '/api/health') {
      return json({
        ok: true,
        runtime: 'cloudflare-durable-object-sqlite',
        tick: this.world.tick,
        accounts: this.social.accounts.size,
        online: this.getOnlinePeerIds().length,
        quota: this.social.quota,
      });
    }

    if (!this.social.checkQuota('request')) {
      return json({ error: '일일 무료 운영 한도에 도달했습니다. UTC 00:00에 자동 초기화됩니다.' }, 429);
    }

    if (url.pathname.startsWith('/api/') && request.method !== 'GET' && request.method !== 'HEAD') {
      const origin = request.headers.get('origin');
      const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
      if (origin && host) {
        try {
          if (new URL(origin).host !== host) {
            return json({ error: '잘못된 요청 출처입니다.' }, 403);
          }
        } catch {
          return json({ error: '잘못된 요청 출처입니다.' }, 403);
        }
      }
    }

    if (url.pathname === '/api/auth/me') {
      return json({
        authenticated: Boolean(currentAcc),
        account: currentAcc ? this.social.toPublicAccount(currentAcc) : null,
        requireApproval: this.social.requireApproval,
        hasAnyAdmin: this.social.hasAnyAdmin(),
      });
    }

    if (url.pathname === '/api/auth/register' && request.method === 'POST') {
      const body = (await request.json()) as { inviteToken?: string; alias?: string; nationName?: string; pin?: string };
      const res = await this.social.registerWithInvite(
        String(body.inviteToken ?? ''),
        String(body.alias ?? ''),
        String(body.nationName ?? ''),
        body.pin ? String(body.pin) : undefined
      );
      if ('error' in res) return json({ error: res.error }, 403);
      this.world.ensureAccountPlayer(res.account.id, res.account.alias, res.account.nationName, res.account.flagColor);
      this.persist(true);
      this.broadcastSocial();
      return json(
        { authenticated: true, account: this.social.toPublicAccount(res.account) },
        200,
        { 'set-cookie': `${SESSION_COOKIE}=${encodeURIComponent(res.sessionToken)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000` }
      );
    }

    if (url.pathname === '/api/auth/login' && request.method === 'POST') {
      const body = (await request.json()) as { alias?: string; pin?: string };
      const res = await this.social.loginWithPin(String(body.alias ?? ''), String(body.pin ?? ''));
      if ('error' in res) return json({ error: res.error }, 401);
      this.persist(true);
      return json(
        { authenticated: true, account: this.social.toPublicAccount(res.account) },
        200,
        { 'set-cookie': `${SESSION_COOKIE}=${encodeURIComponent(res.sessionToken)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000` }
      );
    }

    if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
      if (currentAcc) {
        this.social.setOnline(currentAcc.id, false);
        this.world.setPlayerOnline(currentAcc.id, false);
        this.persist(true);
      }
      return json(
        { ok: true },
        200,
        { 'set-cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` }
      );
    }

    if (url.pathname === '/api/admin/invites' && request.method === 'POST') {
      if (!currentAcc || currentAcc.role !== 'admin') return json({ error: '관리자 권한이 필요합니다.' }, 403);
      const body = (await request.json()) as { label?: string; maxUses?: number; expiresInHours?: number | null };
      const { rawToken, record } = await this.social.createInvite(
        currentAcc.id,
        String(body.label ?? '친구 초대'),
        Number(body.maxUses) || 30,
        body.expiresInHours === null ? null : Number(body.expiresInHours) || 168
      );
      this.persist(true);
      this.broadcastSocial();
      return json({ rawToken, invite: { id: record.id, label: record.label, tokenPreview: record.tokenPreview, expiresAt: record.expiresAt, maxUses: record.maxUses, uses: record.uses, revoked: record.revoked } });
    }

    if (url.pathname.startsWith('/api/admin/invites/') && request.method === 'DELETE') {
      if (!currentAcc || currentAcc.role !== 'admin') return json({ error: '관리자 권한이 필요합니다.' }, 403);
      const inviteId = Number(url.pathname.split('/')[4]);
      const ok = this.social.revokeInvite(inviteId);
      if (ok) {
        this.persist(true);
        this.broadcastSocial();
      }
      return json({ ok });
    }

    if (url.pathname === '/api/admin/settings' && request.method === 'POST') {
      if (!currentAcc || currentAcc.role !== 'admin') return json({ error: '관리자 권한이 필요합니다.' }, 403);
      const body = (await request.json()) as { requireApproval?: boolean };
      if (typeof body.requireApproval === 'boolean') {
        this.social.requireApproval = body.requireApproval;
      }
      this.persist(true);
      this.broadcastSocial();
      return json({ ok: true, requireApproval: this.social.requireApproval });
    }

    if (url.pathname.startsWith('/api/admin/accounts/') && url.pathname.endsWith('/reset-pin') && request.method === 'POST') {
      if (!currentAcc || currentAcc.role !== 'admin') return json({ error: '관리자 권한이 필요합니다.' }, 403);
      const targetId = Number(url.pathname.split('/')[4]);
      const body = (await request.json().catch(() => ({}))) as { customPin?: string };
      const res = await this.social.resetAccountPin(
        targetId,
        typeof body.customPin === 'string' ? body.customPin : undefined
      );
      if ('error' in res) return json({ error: res.error }, 400);
      this.persist(true);
      this.broadcastSocial();
      return json({ ok: true, alias: res.alias, tempPin: res.tempPin });
    }

    if (url.pathname.startsWith('/api/admin/accounts/') && request.method === 'POST') {
      if (!currentAcc || currentAcc.role !== 'admin') return json({ error: '관리자 권한이 필요합니다.' }, 403);
      const targetId = Number(url.pathname.split('/')[4]);
      const body = (await request.json()) as { status?: AccountStatus };
      if (!body.status || !['approved', 'pending', 'rejected', 'banned'].includes(body.status)) {
        return json({ error: '잘못된 계정 상태입니다.' }, 400);
      }
      const ok = this.social.setApprovalStatus(targetId, body.status);
      this.persist(true);
      this.broadcastSocial();
      return json({ ok });
    }

    if (url.pathname === '/ws') {
      if (!currentAcc || currentAcc.status !== 'approved') {
        return new Response('Forbidden', { status: 403 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      // Use WebSocket Hibernation API so idle sockets cost 0 GB-s!
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ accountId: currentAcc.id });
      this.social.setOnline(currentAcc.id, true);
      this.world.ensureAccountPlayer(currentAcc.id, currentAcc.alias, currentAcc.nationName, currentAcc.flagColor);
      this.world.setPlayerOnline(currentAcc.id, true);

      server.send(
        JSON.stringify({
          type: 'init',
          accountId: currentAcc.id,
          snapshot: this.world.getSnapshot(currentAcc.id),
          social: this.social.getStateFor(currentAcc.id, this.world.getPlayerScores()),
          onlinePeers: this.getOnlinePeerIds(),
          serializedWorld: this.world.serialize(),
        })
      );
      this.broadcastSocial();
      return new Response(null, { status: 101, webSocket: client });
    }

    return json({ error: 'Not found' }, 404);
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    await this.ensureLoaded();
    const att = ws.deserializeAttachment() as { accountId?: number } | null;
    const accountId = att?.accountId;
    if (!accountId) return;

    const msg = JSON.parse(String(raw)) as {
      type: string;
      signal?: Omit<RtcSignalPayload, 'from'>;
      action?: SocialAction;
      world?: SerializedWorld;
      cmd?: ClientCommand;
    };

    if (msg.type === 'tick') {
      const now = Date.now();
      if (now - this.lastTickAt >= TICK_MS * 0.75) {
        this.lastTickAt = now;
        this.world.step();
        if (now - this.lastCongressAt >= 10_000) {
          this.lastCongressAt = now;
          let totalScore = 0;
          for (const p of this.world.players.values()) totalScore += p.score;
          const { changed, systemMessages } = this.social.tickCongress(now, totalScore);
          if (changed) {
            this.world.worldRules = this.social.worldRules;
            for (const m of systemMessages) this.world.pushChat('의회', m, 0, true);
            this.persist(true);
            this.broadcastSocial();
          }
        }
        this.persist(false);
        this.broadcastWorld();
      }
      return;
    }

    if (msg.type === 'rtc_signal' && msg.signal) {
      for (const peer of this.ctx.getWebSockets()) {
        const patt = peer.deserializeAttachment() as { accountId?: number } | null;
        if (patt?.accountId === msg.signal.to) {
          peer.send(JSON.stringify({ type: 'rtc_signal', signal: { ...msg.signal, from: accountId } }));
        }
      }
      return;
    }

    if (msg.type === 'social_action' && msg.action) {
      const res = this.social.handleSocialAction(accountId, msg.action);
      if (!res.ok) {
        ws.send(JSON.stringify({ type: 'error', error: res.error }));
        return;
      }
      if (res.executeMerger) {
        const m = res.executeMerger;
        const absorbedId = m.proposerId === m.leaderId ? m.targetId : m.proposerId;
        const { transferredTowers, transferredScore } = this.world.mergePlayers(
          m.leaderId,
          absorbedId,
          m.proposedName,
          m.proposedFlagColor
        );
        this.social.finalizeMerger(m, transferredTowers, transferredScore);
      }
      if (res.executeIndependence) {
        this.world.grantIndependence(res.executeIndependence.accountId, res.executeIndependence.newNationName);
      }
      if (res.executeTempCapital) {
        const capRes = this.world.setTempCapital(
          res.executeTempCapital.accountId,
          res.executeTempCapital.towerId
        );
        if (!capRes.ok) {
          ws.send(JSON.stringify({ type: 'error', error: capRes.error }));
          return;
        }
      }
      this.syncWorldMeta();
      if (res.systemMessage) this.world.pushChat('외교', res.systemMessage, 0, true);
      this.persist(true);
      this.broadcastSocial();
      if (res.forceWorldBroadcast || res.systemMessage) {
        this.broadcastWorld();
      }
      return;
    }

    if (msg.type === 'checkpoint' && msg.world) {
      const hostId = this.getOnlinePeerIds()[0];
      if (accountId === hostId) {
        this.world.hydrate(msg.world);
        this.syncWorldMeta();
        this.persist(false);
      }
      return;
    }

    if (msg.type === 'cmd' && msg.cmd) {
      this.world.handleCommand(accountId, msg.cmd);
      this.persist(false);
      this.broadcastWorld();
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.ensureLoaded();
    const att = ws.deserializeAttachment() as { accountId?: number } | null;
    if (att?.accountId) {
      const stillConnected = this.getOnlinePeerIds().includes(att.accountId);
      if (!stillConnected) {
        this.social.setOnline(att.accountId, false);
        this.world.setPlayerOnline(att.accountId, false);
        this.persist(true);
        this.broadcastSocial();
      }
    }
  }
}

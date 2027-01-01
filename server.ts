import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express, { Request, Response, NextFunction } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { KiometWorld, SerializedWorld } from './src/game/simulation';
import { SerializedSocialStore, SocialStore } from './src/game/socialStore';
import { AccountStatus, RtcSignalPayload, SocialAction } from './src/game/socialTypes';
import { LocalFileStorage } from './src/game/storage';
import { ClientCommand, GRID_SIZE, TICK_MS } from './src/game/types';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_COOKIE = 'kiomet_session';

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function setSessionCookie(res: Response, token: string): void {
  const isProd = process.env.NODE_ENV === 'production';
  const attrs = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${60 * 60 * 24 * 30}`,
  ];
  if (isProd) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(res: Response): void {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

async function start() {
  const app = express();
  app.use(express.json({ limit: '512kb' }));

  const storage = new LocalFileStorage();
  const social = new SocialStore();
  const world = new KiometWorld();

  // Wire diplomacy & war hooks between KiometWorld and SocialStore
  world.getRelation = (a, b) => social.getRelationBetweenAccounts(a, b);
  world.onWarScore = (attackerId, defenderId, points) => {
    social.recordWarCaptureScore(attackerId, defenderId, points);
  };

  // Load persisted state on startup (full recovery!)
  const persisted = await storage.load();
  if (persisted?.social) {
    social.hydrate(persisted.social as SerializedSocialStore);
  }
  if (persisted?.world) {
    world.hydrate(persisted.world as SerializedWorld);
  }

  const syncWorldMeta = () => {
    world.worldRules = social.worldRules;
    for (const a of social.accounts.values()) {
      world.ensureAccountPlayer(a.id, a.alias, a.nationName, a.flagColor);
      world.setPlayerOnline(a.id, clientsByAccount.has(a.id));
    }
  };

  // Wire permanent World History & Exile status hooks from KiometWorld -> SocialStore
  world.onHistoryEvent = (ev) => {
    const key =
      ev.type === 'first_territory' || ev.type === 'exile_started' || ev.type === 'exile_restored'
        ? `${ev.type}:${ev.actorAccountIds.join(',')}`
        : undefined;
    social.recordHistory(ev, key);
    if (ev.type === 'exile_started' && ev.actorAccountIds[0]) {
      social.syncNationStatus(ev.actorAccountIds[0], 'exiled');
      broadcastSocial();
    } else if (ev.type === 'exile_restored' && ev.actorAccountIds[0]) {
      social.syncNationStatus(ev.actorAccountIds[0], 'active');
      broadcastSocial();
    } else if (ev.type === 'nation_fallen' && ev.actorAccountIds[0]) {
      social.syncNationStatus(ev.actorAccountIds[0], 'fallen');
      broadcastSocial();
    }
    markDirty(true);
  };

  let dirty = false;
  let lastSaveAt = Date.now();
  const saveNow = async (force = false) => {
    if (!force && !dirty) return;
    if (!social.checkQuota('write')) return;
    dirty = false;
    lastSaveAt = Date.now();
    try {
      await storage.save({
        social: social.serialize(),
        world: world.serialize(),
        savedAt: Date.now(),
      });
    } catch (err) {
      console.error('Failed to persist state:', err);
      dirty = true;
    }
  };
  const markDirty = (immediate = false) => {
    dirty = true;
    if (immediate) void saveNow(true);
  };
  world.onImportantChange = () => markDirty(false);

  // Create initial bootstrap invite if no invites exist yet
  let bootstrapRawToken: string | null = null;
  if (social.invites.size === 0) {
    const { rawToken } = await social.createInvite(0, '초기 친구 초대 코드', 50, null);
    bootstrapRawToken = rawToken;
    markDirty(true);
    console.log('====================================================');
    console.log('[Kiomet Private] 첫 가입자는 초대 코드 없이 관리자로 가입됩니다.');
    console.log(`[Kiomet Private] 친구용 초기 초대 코드: ${rawToken}`);
    console.log(`[Kiomet Private] 초대 링크: http://localhost:${PORT}/?invite=${rawToken}`);
    console.log('====================================================');
  }

  // Quota & same-origin verification middleware
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health') return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.get('origin');
      const host = req.get('x-forwarded-host') || req.get('host');
      if (origin && host) {
        try {
          if (new URL(origin).host !== host) {
            res.status(403).json({ error: '잘못된 요청 출처입니다.' });
            return;
          }
        } catch {
          res.status(403).json({ error: '잘못된 요청 출처입니다.' });
          return;
        }
      }
    }
    if (!social.checkQuota('request')) {
      res.status(429).json({ error: '일일 무료 운영 한도에 도달했습니다. UTC 00:00에 자동 초기화됩니다.' });
      return;
    }
    next();
  });

  // Helper to resolve current session account
  const getSessionAccount = async (req: Request) => {
    const cookies = parseCookies(req.headers.cookie);
    return social.getAccountBySession(cookies[SESSION_COOKIE]);
  };

  // --- Auth & Invite APIs ---
  app.get('/api/auth/me', async (req: Request, res: Response) => {
    const acc = await getSessionAccount(req);
    res.json({
      authenticated: Boolean(acc),
      account: acc ? social.toPublicAccount(acc) : null,
      requireApproval: social.requireApproval,
      hasAnyAdmin: social.hasAnyAdmin(),
    });
  });

  app.post('/api/auth/register', async (req: Request, res: Response) => {
    const { inviteToken, alias, nationName, pin } = req.body ?? {};
    const result = await social.registerWithInvite(
      String(inviteToken ?? ''),
      String(alias ?? ''),
      String(nationName ?? ''),
      pin ? String(pin) : undefined
    );
    if ('error' in result) {
      res.status(403).json({ error: result.error });
      return;
    }
    world.ensureAccountPlayer(
      result.account.id,
      result.account.alias,
      result.account.nationName,
      result.account.flagColor
    );
    setSessionCookie(res, result.sessionToken);
    markDirty(true);
    broadcastSocial();
    res.json({
      authenticated: true,
      account: social.toPublicAccount(result.account),
    });
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const { alias, pin } = req.body ?? {};
    const result = await social.loginWithPin(String(alias ?? ''), String(pin ?? ''));
    if ('error' in result) {
      res.status(401).json({ error: result.error });
      return;
    }
    setSessionCookie(res, result.sessionToken);
    markDirty(true);
    res.json({
      authenticated: true,
      account: social.toPublicAccount(result.account),
    });
  });

  app.post('/api/auth/logout', async (req: Request, res: Response) => {
    const acc = await getSessionAccount(req);
    if (acc) {
      social.setOnline(acc.id, false);
      world.setPlayerOnline(acc.id, false);
      markDirty(true);
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // --- Admin APIs (strictly role === 'admin') ---
  const requireAdmin = async (req: Request, res: Response): Promise<number | null> => {
    const acc = await getSessionAccount(req);
    if (!acc || acc.role !== 'admin') {
      res.status(403).json({ error: '관리자 권한이 필요합니다.' });
      return null;
    }
    return acc.id;
  };

  app.post('/api/admin/invites', async (req: Request, res: Response) => {
    const adminId = await requireAdmin(req, res);
    if (adminId === null) return;
    const { label, maxUses, expiresInHours } = req.body ?? {};
    const { rawToken, record } = await social.createInvite(
      adminId,
      String(label ?? '친구 초대'),
      Number(maxUses) || 30,
      expiresInHours === null ? null : Number(expiresInHours) || 168
    );
    markDirty(true);
    broadcastSocial();
    res.json({
      rawToken,
      invite: {
        id: record.id,
        label: record.label,
        tokenPreview: record.tokenPreview,
        expiresAt: record.expiresAt,
        maxUses: record.maxUses,
        uses: record.uses,
        revoked: record.revoked,
      },
    });
  });

  app.delete('/api/admin/invites/:id', async (req: Request, res: Response) => {
    const adminId = await requireAdmin(req, res);
    if (adminId === null) return;
    const ok = social.revokeInvite(Number(req.params.id));
    if (ok) {
      markDirty(true);
      broadcastSocial();
    }
    res.json({ ok });
  });

  app.post('/api/admin/accounts/:id/status', async (req: Request, res: Response) => {
    const adminId = await requireAdmin(req, res);
    if (adminId === null) return;
    const targetId = Number(req.params.id);
    const status = String(req.body?.status ?? '') as AccountStatus;
    if (!['approved', 'pending', 'rejected', 'banned'].includes(status)) {
      res.status(400).json({ error: '잘못된 계정 상태입니다.' });
      return;
    }
    const ok = social.setApprovalStatus(targetId, status);
    if (ok) {
      if (status === 'banned' || status === 'rejected') {
        const ws = clientsByAccount.get(targetId);
        if (ws) ws.close(4003, '접근 권한이 회수되었습니다.');
      }
      markDirty(true);
      broadcastSocial();
    }
    res.json({ ok });
  });

  app.post('/api/admin/accounts/:id/reset-pin', async (req: Request, res: Response) => {
    const adminId = await requireAdmin(req, res);
    if (adminId === null) return;
    const targetId = Number(req.params.id);
    const customPin = typeof req.body?.customPin === 'string' ? req.body.customPin : undefined;
    const result = await social.resetAccountPin(targetId, customPin);
    if ('error' in result) {
      res.status(400).json({ error: result.error });
      return;
    }
    markDirty(true);
    broadcastSocial();
    res.json({ ok: true, alias: result.alias, tempPin: result.tempPin });
  });

  app.post('/api/admin/settings', async (req: Request, res: Response) => {
    const adminId = await requireAdmin(req, res);
    if (adminId === null) return;
    if (typeof req.body?.requireApproval === 'boolean') {
      social.requireApproval = req.body.requireApproval;
    }
    markDirty(true);
    broadcastSocial();
    res.json({ ok: true, requireApproval: social.requireApproval });
  });

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      mode: 'human-only-p2p-minimal-server',
      gridSize: GRID_SIZE,
      tick: world.tick,
      accounts: social.accounts.size,
      online: clientsByAccount.size,
      historyCount: social.history.length,
      congressActive: Boolean(social.congressSession?.active),
      quota: social.quota,
      bootstrapInviteAvailable: Boolean(bootstrapRawToken && social.accounts.size === 0),
    });
  });

  // --- Unified HTTP + WebSocket Server with Strict Invite/Approval Upgrade Gate ---
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Map<WebSocket, number>(); // ws -> accountId
  const clientsByAccount = new Map<number, WebSocket>(); // accountId -> ws

  const getOnlinePeerIds = () => [...clientsByAccount.keys()].sort((a, b) => a - b);

  const sendJson = (ws: WebSocket, payload: unknown) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  const broadcastSocial = () => {
    const scores = world.getPlayerScores();
    const onlinePeers = getOnlinePeerIds();
    for (const [ws, accId] of clients) {
      sendJson(ws, {
        type: 'social',
        social: social.getStateFor(accId, scores),
        onlinePeers,
      });
    }
  };

  const p2pClients = new Set<number>(); // accounts currently using direct WebRTC P2P
  let lastHostCheckpointAt = 0;

  const broadcastWorld = (onlyFallback = false) => {
    for (const [ws, accId] of clients) {
      if (onlyFallback && p2pClients.has(accId)) continue;
      sendJson(ws, {
        type: 'world',
        snapshot: world.getSnapshot(accId),
      });
    }
  };

  const broadcastForceSync = () => {
    const serialized = world.serialize();
    for (const [ws] of clients) {
      sendJson(ws, {
        type: 'force_sync',
        serializedWorld: serialized,
        worldRules: social.worldRules,
      });
    }
  };

  // Initial authoritative sync after hydrating
  syncWorldMeta();

  // Strict server-side WebSocket upgrade verification (unapproved users get HTTP 403!)
  server.on('upgrade', async (req, socket, head) => {
    if (req.url !== '/ws') {
      socket.destroy();
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const acc = await social.getAccountBySession(cookies[SESSION_COOKIE]);
    if (!acc || acc.status !== 'approved') {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, acc.id);
    });
  });

  wss.on('connection', (ws: WebSocket, _req: http.IncomingMessage, accountId: number) => {
    const acc = social.accounts.get(accountId);
    if (!acc) {
      ws.close(4001, '알 수 없는 계정입니다.');
      return;
    }

    // Replace previous tab for same account cleanly
    const prevWs = clientsByAccount.get(accountId);
    if (prevWs && prevWs !== ws) {
      prevWs.close(4000, '다른 위치에서 로그인되었습니다.');
    }

    clients.set(ws, accountId);
    clientsByAccount.set(accountId, ws);
    social.setOnline(accountId, true);
    world.ensureAccountPlayer(accountId, acc.alias, acc.nationName, acc.flagColor);
    world.setPlayerOnline(accountId, true);

    const onlinePeers = getOnlinePeerIds();
    sendJson(ws, {
      type: 'init',
      accountId,
      snapshot: world.getSnapshot(accountId),
      social: social.getStateFor(accountId, world.getPlayerScores()),
      onlinePeers,
      serializedWorld: world.serialize(),
    });
    broadcastSocial();

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          cmd?: ClientCommand;
          action?: SocialAction;
          signal?: Omit<RtcSignalPayload, 'from'>;
          world?: SerializedWorld;
          p2pActive?: boolean;
        };
        if (!msg || typeof msg.type !== 'string') return;

        // 0. Peer notifies server whether it is connected directly via WebRTC P2P
        if (msg.type === 'p2p_status' && typeof msg.p2pActive === 'boolean') {
          if (msg.p2pActive) p2pClients.add(accountId);
          else p2pClients.delete(accountId);
          return;
        }

        // 1. Minimal WebRTC Signaling Relay (0 game tick load!)
        if (msg.type === 'rtc_signal' && msg.signal) {
          const targetWs = clientsByAccount.get(msg.signal.to);
          if (targetWs) {
            sendJson(targetWs, {
              type: 'rtc_signal',
              signal: { ...msg.signal, from: accountId },
            });
          }
          return;
        }

        // 2. Authoritative Social / Diplomacy / War / Merger / Exile / Congress actions
        if (msg.type === 'social_action' && msg.action) {
          const res = social.handleSocialAction(accountId, msg.action);
          if (!res.ok) {
            sendJson(ws, { type: 'error', error: res.error });
            return;
          }
          // Execute atomic server-side world mutations if required
          if (res.executeMerger) {
            const m = res.executeMerger;
            const absorbedId = m.proposerId === m.leaderId ? m.targetId : m.proposerId;
            const { transferredTowers, transferredScore } = world.mergePlayers(
              m.leaderId,
              absorbedId,
              m.proposedName,
              m.proposedFlagColor
            );
            social.finalizeMerger(m, transferredTowers, transferredScore);
          }
          if (res.executeIndependence) {
            world.grantIndependence(res.executeIndependence.accountId, res.executeIndependence.newNationName);
          }
          if (res.executeTempCapital) {
            const capRes = world.setTempCapital(
              res.executeTempCapital.accountId,
              res.executeTempCapital.towerId
            );
            if (!capRes.ok) {
              sendJson(ws, { type: 'error', error: capRes.error });
              return;
            }
          }
          // Sync authoritative profile/flag/worldRules into world immediately
          syncWorldMeta();
          if (res.systemMessage) {
            world.pushChat('외교', res.systemMessage, 0, true);
          }
          markDirty(true);
          broadcastSocial();
          if (res.forceWorldBroadcast) {
            broadcastForceSync();
            broadcastWorld(false);
          } else if (res.systemMessage) {
            broadcastWorld(false);
          }
          return;
        }

        // 3. P2P Host Checkpoint persistence (rare, low-write!)
        if (msg.type === 'checkpoint' && msg.world) {
          const hostId = getOnlinePeerIds()[0];
          if (accountId === hostId) {
            world.hydrate(msg.world);
            // Re-apply authoritative social metadata, Congress rules & live presence after hydrate
            syncWorldMeta();
            lastHostCheckpointAt = Date.now();
            markDirty(false);
            if (Date.now() - lastSaveAt > 25_000) {
              void saveNow(false);
            }
          }
          return;
        }

        // 4. Authoritative game command (and client tick heartbeat compat)
        if (msg.type === 'tick') {
          return;
        }
        if (msg.type === 'cmd' && msg.cmd) {
          world.handleCommand(accountId, msg.cmd);
          markDirty(false);
          broadcastWorld(false);
          return;
        }
      } catch {
        // Ignore malformed packets
      }
    });

    ws.on('close', () => {
      const isActiveSocket = clientsByAccount.get(accountId) === ws;
      if (isActiveSocket) {
        clientsByAccount.delete(accountId);
      }
      clients.delete(ws);
      p2pClients.delete(accountId);
      // IMPORTANT: Do NOT delete player nation or towers! Only mark offline if no newer socket replaced it.
      if (!clientsByAccount.has(accountId)) {
        social.setOnline(accountId, false);
        world.setPlayerOnline(accountId, false);
      }
      markDirty(true);
      broadcastSocial();
    });
  });

  // Always run authoritative world ticks when ≥1 player is connected
  setInterval(() => {
    if (clientsByAccount.size === 0) return;
    world.step();
    broadcastWorld(false);
    if (dirty && Date.now() - lastSaveAt > 30_000) {
      void saveNow(false);
    }
  }, TICK_MS);

  // Authoritative World Congress timer (ticks every 10s, even if 0 players are online)
  setInterval(() => {
    let totalScore = 0;
    for (const p of world.players.values()) {
      totalScore += p.score;
    }
    const { changed, systemMessages } = social.tickCongress(Date.now(), totalScore);
    if (changed) {
      world.worldRules = social.worldRules;
      for (const m of systemMessages) {
        world.pushChat('의회', m, 0, true);
      }
      markDirty(true);
      broadcastSocial();
      broadcastForceSync();
      broadcastWorld(false);
    }
  }, 10_000);

  // Graceful shutdown saves state cleanly
  const shutdown = async () => {
    await saveNow(true);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  // Serve Vite middleware in dev or static dist/ in production
  const distPath = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distPath);
  if (isProd) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, HOST, () => {
    console.log(`Kiomet Private Unified Server running on http://${HOST}:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start Kiomet server:', err);
  process.exit(1);
});

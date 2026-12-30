import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DialogKind, Dialogs } from './components/Dialogs';
import { TowerIcon, UiIcon } from './components/Icons';
import { InviteGate } from './components/InviteGate';
import { Minimap } from './components/Minimap';
import { GameNotice, NoticeKind, NotificationStack } from './components/Notifications';
import { SocialModalState, SocialModals } from './components/SocialModals';
import { TowerOverlay } from './components/TowerOverlay';
import { WorldSystemsModal, WorldTab } from './components/WorldSystemsModal';
import { audio } from './game/audio';
import { Camera, ExplosionEffect, KiometRenderer } from './game/renderer';
import {
  AuthMeResponse,
  DiplomacyStatus,
  PublicAccount,
  SocialAction,
  SocialStatePayload,
} from './game/socialTypes';
import {
  ALL_UNITS,
  ActiveWorldRules,
  ClientCommand,
  GRID_SIZE,
  GameSnapshot,
  TICK_MS,
  TOWER_CONVERSION,
  TOWER_SPECS,
  TowerType,
  UNIT_LABELS,
  getTowerRangedDistance,
  towerDistance,
  towerWorldPos,
} from './game/types';

const WORLD_CENTER = (GRID_SIZE * TOWER_CONVERSION) / 2;

// Shortest connected road path helper so fast drags & multi-hop moves snap reliably
function findRoadPath(
  renderer: KiometRenderer,
  fromId: number,
  toId: number,
  maxHops = 6
): number[] | null {
  if (fromId === toId) return [fromId];
  const queue: number[][] = [[fromId]];
  const visited = new Set<number>([fromId]);
  while (queue.length > 0) {
    const path = queue.shift()!;
    if (path.length > maxHops) continue;
    const last = path[path.length - 1];
    for (const nbr of renderer.getNeighbors(last)) {
      if (nbr === toId) return [...path, nbr];
      if (!visited.has(nbr)) {
        visited.add(nbr);
        queue.push([...path, nbr]);
      }
    }
  }
  return null;
}

const HINTS = [
  '거점에서 병력을 드래그해 영토를 확장하세요. 거점을 클릭하면 상세 정보와 업그레이드가 열립니다.',
  '일반 드래그 시 수도(왕)는 이동하지 않고 안전하게 거점에 고정됩니다.',
  '순위표에서 플레이어 이름이나 [동맹 태그]를 클릭하면 외교·친구·전쟁 메뉴가 열립니다.',
  '거점을 선택한 상태에서 드래그하면 자동 보급선이 설정됩니다.',
  'R 키로 보급선을 확인하고, K 키로 수도 위치로 빠르게 이동할 수 있습니다.',
];

function computeRelationBetween(
  social: SocialStatePayload | null,
  aId: number,
  bId: number
): 'self' | 'ally' | DiplomacyStatus {
  if (aId === bId) return 'self';
  if (!social) return 'neutral';
  const accA = social.accounts.find((x) => x.id === aId);
  const accB = social.accounts.find((x) => x.id === bId);
  if (!accA || !accB || !accA.allianceId || !accB.allianceId) return 'neutral';
  if (accA.allianceId === accB.allianceId) return 'ally';
  const x = Math.min(accA.allianceId, accB.allianceId);
  const y = Math.max(accA.allianceId, accB.allianceId);
  const dip = social.diplomacy.find((d) => d.allianceA === x && d.allianceB === y);
  return dip?.status ?? 'neutral';
}

function enrichSnapshot(raw: GameSnapshot, social: SocialStatePayload | null): GameSnapshot {
  if (!social) return raw;
  const alMap = new Map(social.alliances.map((a) => [a.id, a]));
  const accMap = new Map(social.accounts.map((a) => [a.id, a]));

  const players = raw.players.map((p) => {
    const acc = accMap.get(p.id);
    const al = acc?.allianceId ? alMap.get(acc.allianceId) : undefined;
    const mergedAllies = new Set<number>(p.allies);
    for (const other of raw.players) {
      if (other.id === p.id) continue;
      const rel = computeRelationBetween(social, p.id, other.id);
      if (rel === 'ally' || rel === 'nap' || rel === 'truce') {
        mergedAllies.add(other.id);
      } else if (rel === 'war') {
        mergedAllies.delete(other.id);
      }
    }
    return {
      ...p,
      alias: acc?.alias ?? p.alias,
      nationName: acc?.nationName ?? p.nationName,
      flagColor: acc?.flagColor ?? p.flagColor,
      nationStatus: acc?.nationStatus ?? p.nationStatus,
      online: acc?.online ?? p.online,
      allianceId: acc?.allianceId ?? null,
      allianceTag: al?.tag ?? null,
      allianceName: al?.name ?? null,
      allies: [...mergedAllies],
    };
  });

  const now = Date.now();
  const rules = social.worldRules;
  return {
    ...raw,
    players,
    protectedRegions: rules
      ? rules.protectedRegions.filter((r) => r.endsAt > now).map((r) => r.region)
      : raw.protectedRegions,
    warBanned: rules ? Boolean(rules.warBannedUntil && rules.warBannedUntil > now) : raw.warBanned,
    productionMultiplier:
      rules && rules.productionEndsAt && rules.productionEndsAt > now
        ? rules.productionMultiplier
        : raw.productionMultiplier,
  };
}

export const App: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const socialRef = useRef<SocialStatePayload | null>(null);
  const prevSocialRef = useRef<SocialStatePayload | null>(null);
  const prevMyTowerCountRef = useRef<number | null>(null);
  const lastCombatNoticeAtRef = useRef<number>(0);
  const noticeIdRef = useRef<number>(1);

  const rendererRef = useRef<KiometRenderer | null>(null);
  const snapshotRef = useRef<GameSnapshot | null>(null);
  const lastSnapTimeRef = useRef<number>(performance.now());
  const camRef = useRef<Camera>({ x: WORLD_CENTER, y: WORLD_CENTER, zoom: 18 });
  const explosionsRef = useRef<ExplosionEffect[]>([]);
  const seenEventsRef = useRef<Set<number>>(new Set());

  const dragStateRef = useRef<{
    active: boolean;
    mode: 'pan' | 'unit';
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
    path: number[];
    isSupply: boolean;
  }>({
    active: false,
    mode: 'pan',
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    moved: false,
    path: [],
    isSupply: false,
  });

  const hoveredTowerRef = useRef<number | null>(null);
  const showAllSuppliesRef = useRef(false);
  const dragCursorWorldRef = useRef<[number, number] | null>(null);
  const centeredOnSpawnRef = useRef(false);
  const keysDownRef = useRef<Set<string>>(new Set());
  const [, setCamOverlayTick] = useState(0);

  const [authLoaded, setAuthLoaded] = useState(false);
  const [account, setAccount] = useState<PublicAccount | null>(null);
  const [hasAnyAdmin, setHasAnyAdmin] = useState(true);

  const [social, setSocial] = useState<SocialStatePayload | null>(null);
  const [snapshot, setSnapshot] = useState<GameSnapshot | null>(null);
  const [selectedTowerId, setSelectedTowerId] = useState<number | null>(null);
  const [alias, setAlias] = useState(() => localStorage.getItem('kiomet_alias') || '');
  const [chatText, setChatText] = useState('');
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [socialModal, setSocialModal] = useState<SocialModalState>(null);
  const [worldTab, setWorldTab] = useState<WorldTab | null>(null);
  const [inspectTowerType, setInspectTowerType] = useState<TowerType | null>(null);
  const [sfxOn, setSfxOn] = useState(true);
  const [musicOn, setMusicOn] = useState(false);
  const [hintIdx] = useState(() => Math.floor(Math.random() * HINTS.length));
  const [connected, setConnected] = useState(false);
  const [notices, setNotices] = useState<GameNotice[]>([]);
  const [moveKingMode, setMoveKingMode] = useState(false);
  const [supplyMode, setSupplyMode] = useState(false);
  const [tipDismissed, setTipDismissed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showMinimap, setShowMinimap] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1100 : true));
  const [chatOpen, setChatOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1100 : true));
  const [lbOpen, setLbOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1100 : true));

  const selectedTowerIdRef = useRef<number | null>(null);
  selectedTowerIdRef.current = selectedTowerId;
  const moveKingModeRef = useRef(false);
  moveKingModeRef.current = moveKingMode;
  const supplyModeRef = useRef(false);
  supplyModeRef.current = supplyMode;
  socialRef.current = social;

  const dismissNotice = useCallback((id: number) => {
    setNotices((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const pushNotice = useCallback((kind: NoticeKind, title: string, detail?: string) => {
    const id = noticeIdRef.current++;
    setNotices((prev) => [...prev.slice(-3), { id, kind, title, detail }]);
    window.setTimeout(() => {
      setNotices((prev) => prev.filter((n) => n.id !== id));
    }, 5200);
  }, []);

  // Diff incoming social updates to emit meaningful non-intrusive notifications
  const handleSocialDiff = useCallback(
    (next: SocialStatePayload) => {
      const prev = prevSocialRef.current;
      prevSocialRef.current = next;
      if (!prev) return;

      const prevIncoming = new Set(prev.incomingFriendRequests.map((r) => r.id));
      for (const req of next.incomingFriendRequests) {
        if (!prevIncoming.has(req.id)) {
          const from = next.accounts.find((a) => a.id === req.fromId);
          pushNotice('friend', '친구 요청 수신', from ? `${from.alias}님이 친구 요청을 보냈습니다.` : undefined);
        }
      }

      const prevFriends = new Set(prev.friends);
      for (const fid of next.friends) {
        if (!prevFriends.has(fid)) {
          const acc = next.accounts.find((a) => a.id === fid);
          pushNotice('friend', '친구 수락', acc ? `${acc.alias}님과 친구가 되었습니다.` : undefined);
        }
      }

      const prevInvites = new Set(
        prev.allianceRequests.filter((r) => r.kind === 'invite' && r.accountId === next.meId).map((r) => r.id)
      );
      for (const req of next.allianceRequests) {
        if (req.kind === 'invite' && req.accountId === next.meId && !prevInvites.has(req.id)) {
          const al = next.alliances.find((a) => a.id === req.allianceId);
          pushNotice('alliance', '동맹 초대 수신', al ? `[${al.tag}] ${al.name}` : undefined);
        }
      }

      const prevMyAl = prev.accounts.find((a) => a.id === next.meId)?.allianceId ?? null;
      const nextMyAl = next.accounts.find((a) => a.id === next.meId)?.allianceId ?? null;
      if (!prevMyAl && nextMyAl) {
        const al = next.alliances.find((a) => a.id === nextMyAl);
        pushNotice('alliance', '동맹 가입 완료', al ? `[${al.tag}] ${al.name}` : undefined);
      }

      const prevWars = new Map(prev.wars.map((w) => [w.id, w]));
      for (const w of next.wars) {
        const old = prevWars.get(w.id);
        if (!old && w.active) {
          pushNotice('war', '전쟁 선포', `${w.attackerName} · ${w.defenderName}`);
        } else if (old?.active && !w.active) {
          pushNotice('peace', '전쟁 종료', `${w.attackerName} · ${w.defenderName}`);
        }
      }
    },
    [pushNotice]
  );

  const refreshMe = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me');
      const data = (await res.json()) as AuthMeResponse;
      setHasAnyAdmin(Boolean(data.hasAnyAdmin));
      setAccount(data.account ?? null);
      if (data.account?.alias) {
        setAlias((prev) => prev || data.account!.alias);
      }
    } catch {
      // Keep current state
    } finally {
      setAuthLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  const handleLogout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    wsRef.current?.close();
    wsRef.current = null;
    prevSocialRef.current = null;
    prevMyTowerCountRef.current = null;
    setAccount(null);
    setSocial(null);
    setSnapshot(null);
    setSocialModal(null);
    setNotices([]);
    setMenuOpen(false);
    setConnected(false);
    centeredOnSpawnRef.current = false;
  }, []);

  const panToTower = useCallback((towerId: number | null, targetZoom?: number) => {
    if (towerId === null) return;
    const [wx, wy] = towerWorldPos(towerId);
    camRef.current.x = wx;
    camRef.current.y = wy;
    if (targetZoom) camRef.current.zoom = targetZoom;
  }, []);

  const applySnapshot = useCallback(
    (raw: GameSnapshot) => {
      const enriched = enrichSnapshot(raw, socialRef.current);
      const prev = snapshotRef.current;
      snapshotRef.current = enriched;
      lastSnapTimeRef.current = performance.now();

      for (const e of enriched.events) {
        if (seenEventsRef.current.has(e.id)) continue;
        seenEventsRef.current.add(e.id);
        if (e.kind === 'nuke') {
          explosionsRef.current.push({
            x: e.x, y: e.y, kind: 'nuke', startTime: performance.now(), duration: 1400, maxRadius: 7,
          });
          audio.play('pain');
          pushNotice('combat', '핵미사일 타격 발생');
        } else if (e.kind === 'shell') {
          explosionsRef.current.push({
            x: e.x, y: e.y, kind: 'shell', startTime: performance.now(), duration: 600, maxRadius: 2.5,
          });
          audio.play('event');
        } else if (e.kind === 'emp') {
          explosionsRef.current.push({
            x: e.x, y: e.y, kind: 'emp', startTime: performance.now(), duration: 1100, maxRadius: 6,
          });
          audio.play('ping');
          pushNotice('combat', 'EMP 공격 발생');
        } else if (e.kind === 'capture') {
          explosionsRef.current.push({
            x: e.x, y: e.y, kind: 'capture', startTime: performance.now(), duration: 550, maxRadius: 2.2,
          });
          if (e.playerId === enriched.meId) {
            audio.play('event');
            pushNotice('capture', '거점 점령 완료');
          }
        } else if (e.kind === 'upgrade' && e.playerId === enriched.meId) {
          audio.play('success');
        }
      }

      // Detect tower loss (defense alert) throttled so rapid fights don't spam
      if (enriched.alive) {
        const myP = enriched.players.find((p) => p.id === enriched.meId);
        const curCount = myP?.towerCount ?? 0;
        const prevCount = prevMyTowerCountRef.current;
        if (prevCount !== null && curCount < prevCount && Date.now() - lastCombatNoticeAtRef.current > 4500) {
          lastCombatNoticeAtRef.current = Date.now();
          pushNotice('combat', '거점 피격 · 함락', `보유 거점 ${prevCount} → ${curCount}`);
        }
        prevMyTowerCountRef.current = curCount;
      } else {
        prevMyTowerCountRef.current = null;
      }

      if (enriched.alive && !centeredOnSpawnRef.current && enriched.kingTowerId !== null) {
        centeredOnSpawnRef.current = true;
        panToTower(enriched.kingTowerId, 24);
      }
      if (!enriched.alive) {
        if (prev?.alive) audio.play('loss');
        centeredOnSpawnRef.current = false;
      }

      if (seenEventsRef.current.size > 300) {
        seenEventsRef.current = new Set(enriched.events.map((e) => e.id));
      }

      setSnapshot(enriched);
    },
    [panToTower, pushNotice]
  );

  const send = useCallback(
    (cmd: ClientCommand) => {
      // Use the server as the single authoritative simulation host.
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'cmd', cmd }));
      }
    },
    []
  );

  const sendSocialAction = useCallback((action: SocialAction) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'social_action', action }));
    }
  }, []);

  useEffect(() => {
    if (!account || account.status !== 'approved') return;

    let alive = true;
    let reconnectTimer: number | null = null;
    let tickTimer: number | null = null;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (alive) setConnected(true);
        if (tickTimer !== null) window.clearInterval(tickTimer);
        tickTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'tick' }));
          }
        }, TICK_MS);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as {
            type: string;
            snapshot?: GameSnapshot;
            social?: SocialStatePayload;
            error?: string;
          };

          if (msg.type === 'init') {
            if (msg.social) {
              prevSocialRef.current = msg.social;
              setSocial(msg.social);
              socialRef.current = msg.social;
            }
            if (msg.snapshot) applySnapshot(msg.snapshot);
          } else if (msg.type === 'social') {
            if (msg.social) {
              handleSocialDiff(msg.social);
              setSocial(msg.social);
              socialRef.current = msg.social;
              if (snapshotRef.current) {
                const reEnriched = enrichSnapshot(snapshotRef.current, msg.social);
                snapshotRef.current = reEnriched;
                setSnapshot(reEnriched);
              }
            }
          } else if (msg.type === 'world' && msg.snapshot) {
            applySnapshot(msg.snapshot);
          } else if (msg.type === 'error' && msg.error) {
            pushNotice('error', '요청 실패', msg.error);
          }
        } catch {
          // Ignore malformed WS frames
        }
      };

      ws.onclose = (ev) => {
        if (tickTimer !== null) {
          window.clearInterval(tickTimer);
          tickTimer = null;
        }
        if (!alive) return;
        setConnected(false);
        if (ev.code === 4003) {
          void refreshMe();
          return;
        }
        reconnectTimer = window.setTimeout(connect, 2000);
      };
    };

    connect();
    return () => {
      alive = false;
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      if (tickTimer !== null) window.clearInterval(tickTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [account, applySnapshot, handleSocialDiff, pushNotice, refreshMe]);

  // Keyboard shortcuts & WASD / Arrow camera panning (uses e.code so Korean IME works seamlessly)
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) =>
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      (target instanceof HTMLElement && target.isContentEditable);

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;

      if (e.key === 'Escape') {
        keysDownRef.current.clear();
        setMoveKingMode(false);
        setSupplyMode(false);
        setSelectedTowerId(null);
        setMenuOpen(false);
        setDialog(null);
        setSocialModal(null);
        setWorldTab(null);
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const code = e.code;
      const key = e.key.toLowerCase();

      if (
        code === 'KeyW' ||
        code === 'KeyA' ||
        code === 'KeyS' ||
        code === 'KeyD' ||
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight' ||
        code === 'KeyQ' ||
        code === 'KeyE' ||
        code === 'Equal' ||
        code === 'Minus' ||
        code === 'NumpadAdd' ||
        code === 'NumpadSubtract'
      ) {
        if (code.startsWith('Arrow')) e.preventDefault();
        keysDownRef.current.add(code);
        return;
      }

      if (code === 'KeyR' || key === 'r') {
        if (e.shiftKey) {
          send({ type: 'clear_all_supplies' });
        } else {
          showAllSuppliesRef.current = true;
        }
      } else if (code === 'KeyK' || code === 'KeyH' || key === 'k' || key === 'h') {
        if (snapshotRef.current?.kingTowerId !== null && snapshotRef.current?.kingTowerId !== undefined) {
          panToTower(snapshotRef.current.kingTowerId);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keysDownRef.current.delete(e.code);
      if (e.code === 'KeyR' || e.key.toLowerCase() === 'r') {
        showAllSuppliesRef.current = false;
      }
    };

    const onBlur = () => {
      keysDownRef.current.clear();
      showAllSuppliesRef.current = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [panToTower, send]);

  // Animation loop — must re-run when canvas mounts after auth/approval completes!
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (!rendererRef.current) {
      rendererRef.current = new KiometRenderer();
    }
    const renderer = rendererRef.current;
    let rafId = 0;
    let lastFrameTime = 0;

    const frame = (now: number) => {
      const dt = lastFrameTime > 0 ? Math.min(0.05, Math.max(0, (now - lastFrameTime) * 0.001)) : 0;
      lastFrameTime = now;

      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w <= 0 || h <= 0) {
        rafId = requestAnimationFrame(frame);
        return;
      }
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const snap = snapshotRef.current;
      if (snap) {
        if (snap.alive && dt > 0 && keysDownRef.current.size > 0) {
          const keys = keysDownRef.current;
          let panX = 0;
          let panY = 0;
          if (keys.has('KeyA') || keys.has('ArrowLeft')) panX -= 1;
          if (keys.has('KeyD') || keys.has('ArrowRight')) panX += 1;
          if (keys.has('KeyW') || keys.has('ArrowUp')) panY -= 1;
          if (keys.has('KeyS') || keys.has('ArrowDown')) panY += 1;

          let movedCam = false;
          if (panX !== 0 || panY !== 0) {
            const len = Math.hypot(panX, panY);
            const nx = panX / len;
            const ny = panY / len;
            const maxWorld = GRID_SIZE * TOWER_CONVERSION;
            const worldSpan = Math.max(w, h) / Math.max(camRef.current.zoom, 1);
            const step = worldSpan * 0.85 * dt;
            camRef.current.x = Math.max(0, Math.min(maxWorld, camRef.current.x + nx * step));
            camRef.current.y = Math.max(0, Math.min(maxWorld, camRef.current.y + ny * step));
            movedCam = true;
          }

          let zoomDir = 0;
          if (keys.has('KeyQ') || keys.has('Minus') || keys.has('NumpadSubtract')) zoomDir -= 1;
          if (keys.has('KeyE') || keys.has('Equal') || keys.has('NumpadAdd')) zoomDir += 1;
          if (zoomDir !== 0) {
            camRef.current.zoom = Math.max(2.6, Math.min(52, camRef.current.zoom * Math.exp(zoomDir * 1.8 * dt)));
            movedCam = true;
          }

          if (movedCam && selectedTowerIdRef.current !== null) {
            setCamOverlayTick((v) => (v + 1) & 0xffff);
          }
        }

        if (!snap.alive && !dragStateRef.current.active) {
          const t = now * 0.00008;
          camRef.current.x = WORLD_CENTER + Math.cos(t) * 28;
          camRef.current.y = WORLD_CENTER + Math.sin(t * 0.7) * 18;
          camRef.current.zoom = 13;
        }

        explosionsRef.current = explosionsRef.current.filter((ex) => now - ex.startTime < ex.duration);

        renderer.render(ctx, w, h, snap, camRef.current, {
          showAllSupplies: showAllSuppliesRef.current,
          selectedTowerId: selectedTowerIdRef.current,
          hoveredTowerId: hoveredTowerRef.current,
          dragPath: dragStateRef.current.mode === 'unit' ? dragStateRef.current.path : [],
          dragCursorWorld: dragStateRef.current.mode === 'unit' ? dragCursorWorldRef.current : null,
          dragIsSupply: dragStateRef.current.isSupply,
          timeSinceTick: Math.max(0, Math.min(0.35, (performance.now() - lastSnapTimeRef.current) * 0.001)),
          now,
          explosions: explosionsRef.current,
        });
      } else {
        ctx.fillStyle = '#1d2934';
        ctx.fillRect(0, 0, w, h);
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [authLoaded, account?.id, account?.status]);

  const extendDragPath = (
    renderer: KiometRenderer,
    snap: GameSnapshot,
    ds: { path: number[] },
    targetId: number
  ) => {
    if (ds.path.length === 0) return;
    const firstId = ds.path[0];
    const lastId = ds.path[ds.path.length - 1];
    if (targetId === lastId) return;
    if (ds.path.length >= 2 && targetId === ds.path[ds.path.length - 2]) {
      ds.path.pop();
      return;
    }
    const firstTower = renderer.getTowerFromSnapshot(snap, firstId);
    const rangedDist = firstTower ? getTowerRangedDistance(firstTower.type) : null;
    if (rangedDist !== null) {
      if (towerDistance(firstId, targetId) <= rangedDist + 0.5) {
        ds.path = [firstId, targetId];
      }
      return;
    }
    const nbrs = renderer.getNeighbors(lastId);
    if (nbrs.includes(targetId)) {
      if (ds.path.length <= 16 && !ds.path.includes(targetId)) {
        ds.path.push(targetId);
      }
      return;
    }
    // Auto-snap along shortest connected road path for fast drags & multi-hop orders
    const autoPath = findRoadPath(renderer, lastId, targetId, 6);
    if (autoPath && autoPath.length >= 2) {
      for (let i = 1; i < autoPath.length; i++) {
        const hop = autoPath[i];
        if (!ds.path.includes(hop) && ds.path.length <= 16) {
          ds.path.push(hop);
        }
      }
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    audio.unlock();
    if (menuOpen) setMenuOpen(false);
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    const snap = snapshotRef.current;
    if (!canvas || !renderer || !snap) return;

    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [wx, wy] = renderer.screenToWorld(sx, sy, camRef.current, rect.width, rect.height);
    const towerId = renderer.findTowerAtWorld(wx, wy, 2.45);

    const ds = dragStateRef.current;
    ds.active = true;
    ds.startX = e.clientX;
    ds.startY = e.clientY;
    ds.lastX = e.clientX;
    ds.lastY = e.clientY;
    ds.moved = false;

    if (snap.alive && towerId !== null && (e.button === 0 || e.button === 2)) {
      const tower = renderer.getTowerFromSnapshot(snap, towerId);
      if (tower && tower.ownerId === snap.meId) {
        ds.mode = 'unit';
        ds.path = [towerId];
        // Normal left-drag ALWAYS dispatches troops immediately!
        // Supply line: right-drag, Shift+drag, or explicit supply mode toggle inside TowerOverlay.
        ds.isSupply =
          e.button === 2 ||
          e.shiftKey ||
          (supplyModeRef.current && selectedTowerIdRef.current === towerId && !moveKingModeRef.current);
        dragCursorWorldRef.current = [wx, wy];
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }

    ds.mode = 'pan';
    ds.path = [];
    ds.isSupply = false;
    canvas.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    const snap = snapshotRef.current;
    if (!canvas || !renderer || !snap) return;

    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [wx, wy] = renderer.screenToWorld(sx, sy, camRef.current, rect.width, rect.height);
    hoveredTowerRef.current = renderer.findTowerAtWorld(wx, wy, 2.45);

    const ds = dragStateRef.current;
    if (!ds.active) return;

    const dx = e.clientX - ds.lastX;
    const dy = e.clientY - ds.lastY;
    ds.lastX = e.clientX;
    ds.lastY = e.clientY;
    if (Math.hypot(e.clientX - ds.startX, e.clientY - ds.startY) > 6) {
      ds.moved = true;
    }

    if (ds.mode === 'pan') {
      const maxWorld = GRID_SIZE * TOWER_CONVERSION;
      camRef.current.x = Math.max(0, Math.min(maxWorld, camRef.current.x - dx / camRef.current.zoom));
      camRef.current.y = Math.max(0, Math.min(maxWorld, camRef.current.y - dy / camRef.current.zoom));
      if (selectedTowerIdRef.current !== null) {
        setCamOverlayTick((v) => (v + 1) & 0xffff);
      }
    } else if (ds.mode === 'unit') {
      dragCursorWorldRef.current = [wx, wy];
      const hoverId = hoveredTowerRef.current;
      if (hoverId !== null) {
        extendDragPath(renderer, snap, ds, hoverId);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    const snap = snapshotRef.current;
    const ds = dragStateRef.current;
    if (!ds.active) return;

    if (canvas?.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }

    let releaseTowerId: number | null = null;
    if (renderer && canvas) {
      const rect = canvas.getBoundingClientRect();
      const [wx, wy] = renderer.screenToWorld(
        e.clientX - rect.left,
        e.clientY - rect.top,
        camRef.current,
        rect.width,
        rect.height
      );
      releaseTowerId = renderer.findTowerAtWorld(wx, wy, 2.45);
      // Re-sample destination at release point so fast flicks & touch drags never drop moves
      if (ds.mode === 'unit' && snap && releaseTowerId !== null) {
        extendDragPath(renderer, snap, ds, releaseTowerId);
      }
    }

    if (ds.mode === 'unit' && ds.path.length >= 2) {
      if (ds.isSupply) {
        send({ type: 'supply', from: ds.path[0], path: ds.path });
        setSupplyMode(false);
        audio.play('ping');
      } else {
        const moveKing = moveKingModeRef.current && selectedTowerIdRef.current === ds.path[0];
        send({ type: 'move', path: ds.path, moveKing });
        audio.play('ping');
        if (moveKing) setMoveKingMode(false);
      }
    } else if (!ds.moved && e.button === 0) {
      setMoveKingMode(false);
      setSupplyMode(false);
      setSelectedTowerId((prev) => (prev === releaseTowerId ? null : releaseTowerId));
    }

    ds.active = false;
    ds.path = [];
    dragCursorWorldRef.current = null;
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (canvas?.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
    dragStateRef.current.active = false;
    dragStateRef.current.path = [];
    dragCursorWorldRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    camRef.current.zoom = Math.max(2.6, Math.min(52, camRef.current.zoom * factor));
    if (selectedTowerIdRef.current !== null) {
      setCamOverlayTick((v) => (v + 1) & 0xffff);
    }
  };

  const handlePlay = (e: React.FormEvent) => {
    e.preventDefault();
    audio.unlock();
    const name = alias.trim() || account?.alias || '사령관';
    localStorage.setItem('kiomet_alias', name);
    centeredOnSpawnRef.current = false;
    setSelectedTowerId(null);
    send({ type: 'spawn', alias: name });
  };

  const handleChatSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatText.trim()) return;
    send({ type: 'chat', text: chatText });
    setChatText('');
  };

  const selectedTower =
    snapshot && selectedTowerId !== null
      ? rendererRef.current?.getTowerFromSnapshot(snapshot, selectedTowerId) ??
        snapshot.towers.find((t) => t.id === selectedTowerId) ??
        null
      : null;

  let overlayX = 0;
  let overlayY = 0;
  if (selectedTower && canvasRef.current && rendererRef.current) {
    const [wx, wy] = rendererRef.current.getWorldPos(selectedTower.id);
    [overlayX, overlayY] = rendererRef.current.worldToScreen(
      wx,
      wy,
      camRef.current,
      canvasRef.current.clientWidth,
      canvasRef.current.clientHeight
    );
  }

  const me = snapshot?.players.find((p) => p.id === snapshot.meId);

  // Compute live income rate & total units for clean strategic HUD summary
  const myMetrics = useMemo(() => {
    if (!snapshot || !snapshot.alive) return { income: 0, totalUnits: 0, shields: 0 };
    let income = 0;
    let totalUnits = 0;
    let shields = 0;
    for (const t of snapshot.towers) {
      if (t.ownerId !== snapshot.meId) continue;
      if (t.empTicks === 0) income += TOWER_SPECS[t.type].scoreWeight;
      shields += t.units.Shield ?? 0;
      for (const u of ALL_UNITS) {
        if (u === 'Shield' || u === 'Ruler') continue;
        totalUnits += t.units[u] ?? 0;
      }
    }
    return { income, totalUnits, shields };
  }, [snapshot]);

  const pendingFriendCount = social?.incomingFriendRequests.length ?? 0;
  const myAlliance = useMemo(
    () => social?.alliances.find((al) => al.members.some((m) => m.accountId === social.meId)) ?? null,
    [social]
  );
  const pendingAllianceCount = useMemo(() => {
    if (!social) return 0;
    const invites = social.allianceRequests.filter((r) => r.kind === 'invite' && r.accountId === social.meId).length;
    const joins = myAlliance
      ? social.allianceRequests.filter((r) => r.kind === 'join' && r.allianceId === myAlliance.id).length
      : 0;
    return invites + joins;
  }, [social, myAlliance]);

  const pendingAdminCount = useMemo(() => {
    if (!social || account?.role !== 'admin') return 0;
    return social.accounts.filter((a) => a.status === 'pending').length;
  }, [social, account]);

  const activeProposalCount = useMemo(
    () => (social?.proposals ?? []).filter((p) => p.status === 'voting').length,
    [social]
  );

  const pendingMergerCount = useMemo(
    () =>
      (social?.mergers ?? []).filter(
        (m) =>
          (m.status === 'proposed' && m.targetId === social?.meId) ||
          (m.status === 'confirming' &&
            ((m.proposerId === social?.meId && !m.proposerConfirmed) ||
              (m.targetId === social?.meId && !m.targetConfirmed)))
      ).length,
    [social]
  );

  const myNationStatus = social?.accounts.find((a) => a.id === social.meId)?.nationStatus ?? 'active';

  if (!authLoaded) {
    return (
      <div className="spawn-backdrop">
        <div className="spawn-card">
          <div className="spawn-header">
            <h1 className="kiomet-title">
              <TowerIcon type="Rampart" size={32} color="Blue" />
              Kiomet
              <span className="dot-com">비공개</span>
            </h1>
            <div className="spawn-subtitle">서버 상태를 확인하는 중...</div>
          </div>
        </div>
      </div>
    );
  }

  if (!account || account.status !== 'approved') {
    return (
      <InviteGate
        account={account}
        hasAnyAdmin={hasAnyAdmin}
        onAuthenticated={(acc) => {
          setAccount(acc);
          setAlias(acc.alias);
        }}
        onRefreshMe={refreshMe}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="app-root">
      <canvas
        ref={canvasRef}
        className={`kiomet-canvas ${dragStateRef.current.active && dragStateRef.current.mode === 'pan' ? 'dragging' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      />

      {/* Top-Left Minimal Contextual Tip + Compact Status Pill (matches Kiomet screenshots) */}
      <div className="hud-top-left">
        {snapshot?.alive && !tipDismissed && (
          <div className="kt-context-tip">
            <UiIcon
              name={myMetrics.shields >= 2 ? 'chevronUp' : 'shield'}
              size={14}
              className="kt-tip-icon"
            />
            <span>
              {me && me.towerCount < 5
                ? '거점을 더 점령하세요 (거점을 드래그해 이동)'
                : myMetrics.shields >= 2
                ? '거점을 클릭해 업그레이드하세요'
                : '거점에서 드래그해 병력을 이동하세요'}
            </span>
            <button
              type="button"
              className="kt-tip-close"
              onClick={() => setTipDismissed(true)}
              aria-label="안내 닫기"
            >
              ×
            </button>
          </div>
        )}

        <div className="panel hud-metrics-strip compact">
          {snapshot?.alive && me ? (
            <>
              <span className="hud-metric">
                <strong>{me.score}</strong>
                <span className="hud-metric-rate">+{myMetrics.income}/초</span>
              </span>
              <span className="hud-metric-sep" />
              <span className="hud-metric">
                <span>거점</span>
                <strong>{me.towerCount}</strong>
              </span>
              <span className="hud-metric-sep" />
              <span className="hud-metric">
                <span>방패</span>
                <strong>{myMetrics.shields}</strong>
              </span>
              <span className="hud-metric-sep" />
              <span className="hud-metric">
                <span>병력</span>
                <strong>{myMetrics.totalUnits}</strong>
              </span>
              <span className="hud-metric-sep" />
            </>
          ) : (
            <>
              <span className="hud-metric">
                <strong>{account.alias}</strong>
                <span className="muted-sm">{account.nationName}</span>
              </span>
              <span className="hud-metric-sep" />
            </>
          )}
          <span className={`hud-net-status ${connected ? 'direct' : ''}`}>
            <span className={`online-dot ${connected ? 'on' : ''}`} />
            {connected ? '실시간' : '연결 중'}
          </span>
        </div>

        {moveKingMode && (
          <div className="hud-king-banner">
            <UiIcon name="unlock" size={13} />
            수도 이동 모드 활성 — 인접 거점으로 드래그하세요
          </div>
        )}
        {supplyMode && (
          <div className="hud-law-banner">
            <UiIcon name="supply" size={13} />
            보급선 설정 모드 — 선택한 거점에서 인접 거점으로 드래그하세요
          </div>
        )}
        {myNationStatus === 'exiled' && (
          <div className="hud-exile-banner" onClick={() => setWorldTab('exile')} role="button" tabIndex={0}>
            <UiIcon name="exile" size={13} />
            망명 정부 체제 (생산·점수 50%) — 클릭하여 임시 수도 지정
          </div>
        )}
        {snapshot?.warBanned && (
          <div className="hud-law-banner">
            <UiIcon name="scale" size={13} />
            세계 의회 전쟁 금지령 발효 중
          </div>
        )}
        {snapshot?.productionMultiplier !== undefined && snapshot.productionMultiplier !== 1 && (
          <div className="hud-law-banner">
            <UiIcon name="scale" size={13} />
            세계 의회 생산량 배율 ×{snapshot.productionMultiplier.toFixed(2)} 적용 중
          </div>
        )}
      </div>

      {/* Top-Right Expanded Interactive Leaderboard */}
      {snapshot && (
        <div className="panel hud-top-right">
          <div className="lb-header">
            <span className="lb-header-title">
              <UiIcon name="flag" size={13} className="text-gold" />
              순위
            </span>
            <span className="lb-header-meta">
              <span>{snapshot.playerCount}명 생존</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon-only"
                style={{ minWidth: 20, height: 20, padding: 2 }}
                onClick={() => setLbOpen((v) => !v)}
                aria-label={lbOpen ? '순위표 접기' : '순위표 펼치기'}
              >
                <UiIcon name={lbOpen ? 'chevronUp' : 'chevronDown'} size={13} />
              </button>
            </span>
          </div>

          {lbOpen && (
            <>
              <div className="lb-col-head">
                <span>#</span>
                <span>플레이어 · 국가</span>
                <span className="num">거점</span>
                <span className="num">점수</span>
              </div>
              <div className="lb-list">
                {snapshot.players.length === 0 ? (
                  <div className="lb-empty">접속 중인 플레이어가 없습니다.</div>
                ) : (
                  snapshot.players.slice(0, 15).map((p, idx) => {
                    const isMe = p.id === snapshot.meId;
                    const rel = computeRelationBetween(social, snapshot.meId, p.id);
                    const isWar = rel === 'war';
                    const isAlly = rel === 'ally' || rel === 'nap' || rel === 'truce';
                    const relTagText =
                      rel === 'war'
                        ? '전쟁'
                        : rel === 'ally'
                        ? '동맹'
                        : rel === 'nap'
                        ? '불가침'
                        : rel === 'truce'
                        ? '휴전'
                        : null;
                    return (
                      <div
                        key={p.id}
                        className={`lb-row ${isMe ? 'me' : isWar ? 'war' : isAlly ? 'ally' : ''}`}
                      >
                        <span className="lb-rank">{idx + 1}</span>
                        <div className="lb-identity">
                          <div className="lb-name-line">
                            <span className={`online-dot ${p.online ? 'on' : ''}`} />
                            {p.allianceId && p.allianceTag && (
                              <button
                                type="button"
                                className="lb-tag"
                                onClick={() => setSocialModal({ kind: 'alliance', allianceId: p.allianceId! })}
                                title="동맹 정보 보기"
                              >
                                [{p.allianceTag}]
                              </button>
                            )}
                            <button
                              type="button"
                              className="lb-player-btn"
                              onClick={() => setSocialModal({ kind: 'player', accountId: p.id })}
                              title="프로필 · 친구 · 외교"
                            >
                              {p.alias}
                            </button>
                          </div>
                          <div className="lb-nation-line">
                            {p.flagColor && (
                              <span className="flag-dot" style={{ backgroundColor: p.flagColor }} />
                            )}
                            <span>{p.nationName || `${p.alias} 공화국`}</span>
                            {p.nationStatus === 'exiled' && (
                              <span className="lb-rel-tag war">망명</span>
                            )}
                            {p.nationStatus === 'merged' && (
                              <span className="lb-rel-tag">합병</span>
                            )}
                            {relTagText && !isMe && (
                              <span className={`lb-rel-tag ${isWar ? 'war' : 'ally'}`}>{relTagText}</span>
                            )}
                          </div>
                        </div>
                        <span className="lb-num">{p.towerCount}</span>
                        <span className="lb-num lb-score">{p.score}</span>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Non-intrusive Real-Time Event Notification Feed */}
      <NotificationStack notices={notices} onDismiss={dismissNotice} />

      {/* Bottom-Left Collapsible Chat */}
      {snapshot && snapshot.alive && (
        <div className={`hud-bottom-left ${chatOpen ? 'panel' : ''}`}>
          {chatOpen ? (
            <>
              <div className="chat-header-bar">
                <span className="chat-header-left">
                  <UiIcon name="chat" size={12} />
                  채팅
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ padding: '1px 5px', fontSize: 10.5 }}
                  onClick={() => setChatOpen(false)}
                >
                  접기
                </button>
              </div>
              <div className="chat-log">
                {snapshot.chat.slice(-10).map((m) => (
                  <div key={m.id} className={`chat-msg ${m.system ? 'system' : ''}`}>
                    {m.system ? (
                      m.text
                    ) : (
                      <>
                        <strong>{m.alias}:</strong> {m.text}
                      </>
                    )}
                  </div>
                ))}
              </div>
              <form className="chat-input-row" onSubmit={handleChatSend}>
                <input
                  className="chat-input"
                  placeholder="메시지 입력..."
                  maxLength={120}
                  value={chatText}
                  onChange={(e) => setChatText(e.target.value)}
                />
                <button className="btn btn-sm" type="submit">
                  전송
                </button>
              </form>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => setChatOpen(true)}
            >
              <UiIcon name="chat" size={13} />
              채팅
            </button>
          )}
        </div>
      )}

      {/* Bottom-Right Minimap & Minimal Hamburger Menu Drawer (matches Kiomet screenshots) */}
      <div className="hud-bottom-right-stack">
        {snapshot && snapshot.alive && showMinimap && (
          <Minimap
            snapshot={snapshot}
            camRef={camRef}
            canvasRef={canvasRef}
            onJump={(wx, wy) => {
              camRef.current.x = wx;
              camRef.current.y = wy;
            }}
          />
        )}

        {menuOpen && (
          <div className="panel kt-menu-drawer" onPointerDown={(e) => e.stopPropagation()}>
            <div className="kt-menu-section">
              {snapshot?.alive && snapshot.kingTowerId !== null && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm kt-menu-item"
                  onClick={() => {
                    panToTower(snapshot.kingTowerId, 24);
                    setMenuOpen(false);
                  }}
                >
                  <UiIcon name="crown" size={14} className="text-gold" />
                  <span>수도 위치 (K)</span>
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost btn-sm kt-menu-item"
                onClick={() => {
                  setSocialModal({ kind: 'friends' });
                  setMenuOpen(false);
                }}
              >
                <UiIcon name="friends" size={14} />
                <span>친구</span>
                {pendingFriendCount > 0 && <span className="badge badge-count">{pendingFriendCount}</span>}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm kt-menu-item"
                onClick={() => {
                  setSocialModal({ kind: 'alliance' });
                  setMenuOpen(false);
                }}
              >
                <UiIcon name="alliance" size={14} />
                <span>동맹 · 외교</span>
                {pendingAllianceCount > 0 && <span className="badge badge-count">{pendingAllianceCount}</span>}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm kt-menu-item"
                onClick={() => {
                  setWorldTab('congress');
                  setMenuOpen(false);
                }}
              >
                <UiIcon name="scale" size={14} />
                <span>세계 의회</span>
                {activeProposalCount > 0 && <span className="badge badge-count">{activeProposalCount}</span>}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm kt-menu-item"
                onClick={() => {
                  setWorldTab('merger');
                  setMenuOpen(false);
                }}
              >
                <UiIcon name="merge" size={14} />
                <span>국가 합병</span>
                {pendingMergerCount > 0 && <span className="badge badge-count">{pendingMergerCount}</span>}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm kt-menu-item"
                onClick={() => {
                  setWorldTab('history');
                  setMenuOpen(false);
                }}
              >
                <UiIcon name="history" size={14} />
                <span>세계 역사</span>
              </button>
              {myNationStatus === 'exiled' && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm kt-menu-item"
                  onClick={() => {
                    setWorldTab('exile');
                    setMenuOpen(false);
                  }}
                >
                  <UiIcon name="exile" size={14} />
                  <span>망명 정부</span>
                </button>
              )}
              {account.role === 'admin' && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm kt-menu-item"
                  onClick={() => {
                    setSocialModal({ kind: 'admin' });
                    setMenuOpen(false);
                  }}
                >
                  <UiIcon name="admin" size={14} />
                  <span>관리자</span>
                  {pendingAdminCount > 0 && <span className="badge badge-count">{pendingAdminCount}</span>}
                </button>
              )}
            </div>

            <div className="kt-menu-divider" />

            <div className="kt-menu-section">
              <button
                type="button"
                className="btn btn-ghost btn-sm kt-menu-item"
                onClick={() => setShowMinimap((v) => !v)}
              >
                <UiIcon name="map" size={14} />
                <span>{showMinimap ? '미니맵 숨기기' : '미니맵 표시'}</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm kt-menu-item"
                onClick={() => {
                  setDialog('towers');
                  setMenuOpen(false);
                }}
              >
                <UiIcon name="book" size={14} />
                <span>건물 도감</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm kt-menu-item"
                onClick={() => {
                  setDialog('units');
                  setMenuOpen(false);
                }}
              >
                <UiIcon name="shield" size={14} />
                <span>병력 도감</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm kt-menu-item"
                onClick={() => {
                  setDialog('help');
                  setMenuOpen(false);
                }}
              >
                <UiIcon name="help" size={14} />
                <span>도움말</span>
              </button>
            </div>

            <div className="kt-menu-divider" />

            <div className="kt-menu-row">
              <button
                type="button"
                className="btn btn-ghost btn-icon-only"
                onClick={() => {
                  const next = !sfxOn;
                  setSfxOn(next);
                  audio.setSfxEnabled(next);
                }}
                title={sfxOn ? '효과음 끄기' : '효과음 켜기'}
              >
                <UiIcon name={sfxOn ? 'volume' : 'mute'} size={15} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon-only"
                onClick={() => {
                  const next = !musicOn;
                  setMusicOn(next);
                  audio.setMusicEnabled(next);
                }}
                title={musicOn ? '배경음악 끄기' : '배경음악 켜기'}
              >
                <UiIcon name={musicOn ? 'music' : 'musicOff'} size={15} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon-only"
                onClick={() => {
                  camRef.current.zoom = Math.min(52, camRef.current.zoom * 1.2);
                }}
                title="확대"
              >
                <UiIcon name="plus" size={14} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon-only"
                onClick={() => {
                  camRef.current.zoom = Math.max(2.6, camRef.current.zoom * 0.83);
                }}
                title="축소"
              >
                <UiIcon name="minus" size={14} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon-only"
                onClick={() => void handleLogout()}
                title="로그아웃"
              >
                <UiIcon name="logout" size={14} />
              </button>
            </div>
          </div>
        )}

        <div className="kt-corner-controls">
          <button
            type="button"
            className="kt-hamburger-btn"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="메뉴 열기"
            title="메뉴"
          >
            <UiIcon name={menuOpen ? 'close' : 'menu'} size={22} />
            {pendingFriendCount + pendingAllianceCount + activeProposalCount + pendingMergerCount + pendingAdminCount > 0 && (
              <span className="kt-menu-dot" />
            )}
          </button>
        </div>
      </div>

      {/* Anchored Tower Inspector Overlay */}
      {snapshot && selectedTower && snapshot.alive && (
        <TowerOverlay
          snapshot={snapshot}
          tower={selectedTower}
          screenX={overlayX}
          screenY={overlayY}
          moveKingMode={moveKingMode}
          supplyMode={supplyMode}
          onToggleMoveKing={() => {
            setSupplyMode(false);
            setMoveKingMode((v) => !v);
          }}
          onToggleSupplyMode={() => {
            setMoveKingMode(false);
            setSupplyMode((v) => !v);
          }}
          onUpgrade={(towerId, towerType) => send({ type: 'upgrade', towerId, towerType })}
          onAlliance={(targetId, breakAlliance) => send({ type: 'alliance', targetId, breakAlliance })}
          onClearSupply={(towerId) => send({ type: 'supply', from: towerId, path: null })}
          onInspectTower={(type) => {
            setInspectTowerType(type);
            setDialog('towers');
          }}
          onClose={() => {
            setMoveKingMode(false);
            setSupplyMode(false);
            setSelectedTowerId(null);
          }}
        />
      )}

      {/* Spawn / Match Entry Overlay */}
      {(!snapshot || !snapshot.alive) && (
        <div className="spawn-backdrop">
          <form className="spawn-card" onSubmit={handlePlay}>
            <div className="spawn-header">
              <h1 className="kiomet-title">
                <TowerIcon type="Rampart" size={34} color="Blue" />
                Kiomet
                <span className="dot-com">비공개</span>
              </h1>
              <div className="spawn-subtitle">
                {account.alias} · {account.nationName}
              </div>
            </div>

            <div className="spawn-body">
              {snapshot?.deathReason && (
                <div className="error-banner">
                  {snapshot.deathReason.killerAlias ?? '중립'}의{' '}
                  {UNIT_LABELS[snapshot.deathReason.unit]} 공격으로 수도가 함락되었습니다.
                </div>
              )}

              <div className="field-group">
                <label className="field-label" htmlFor="spawn-alias">표시 닉네임</label>
                <input
                  id="spawn-alias"
                  className="field-input"
                  placeholder="게임에 표시될 닉네임"
                  maxLength={18}
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  autoFocus
                />
              </div>

              <button className="btn btn-primary btn-lg" type="submit" disabled={!connected}>
                {connected ? (snapshot?.deathReason ? '다시 시작' : '공동 월드 입장') : '서버 연결 중...'}
              </button>

              <div className="hint-text">{HINTS[hintIdx]}</div>

              <div className="links-row">
                <button type="button" className="link-btn" onClick={() => setSocialModal({ kind: 'alliance' })}>
                  동맹 · 외교
                </button>
                <button type="button" className="link-btn" onClick={() => setSocialModal({ kind: 'friends' })}>
                  친구
                </button>
                <button type="button" className="link-btn" onClick={() => setDialog('towers')}>
                  건물 도감
                </button>
                <button type="button" className="link-btn" onClick={() => setDialog('units')}>
                  병력 도감
                </button>
                <button type="button" className="link-btn" onClick={() => setDialog('help')}>
                  도움말
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {social && (
        <SocialModals
          modal={socialModal}
          social={social}
          snapshot={snapshot}
          onClose={() => setSocialModal(null)}
          onAction={sendSocialAction}
          onOpenModal={setSocialModal}
          onNotify={(kind, title, detail) => pushNotice(kind, title, detail)}
        />
      )}

      {social && (
        <WorldSystemsModal
          openTab={worldTab}
          social={social}
          snapshot={snapshot}
          onChangeTab={setWorldTab}
          onClose={() => setWorldTab(null)}
          onAction={sendSocialAction}
          onPanToTower={(tid) => panToTower(tid, 22)}
        />
      )}

      <Dialogs
        open={dialog}
        initialTower={inspectTowerType}
        onClose={() => setDialog(null)}
      />
    </div>
  );
};

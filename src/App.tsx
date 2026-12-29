import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DialogKind, Dialogs } from './components/Dialogs';
import { TowerIcon } from './components/Icons';
import { InviteGate } from './components/InviteGate';
import { SocialModalState, SocialModals } from './components/SocialModals';
import { TowerOverlay } from './components/TowerOverlay';
import { audio } from './game/audio';
import { P2PMesh, P2PMode } from './game/p2p';
import { Camera, ExplosionEffect, KiometRenderer } from './game/renderer';
import { KiometWorld, SerializedWorld } from './game/simulation';
import {
  AuthMeResponse,
  DiplomacyStatus,
  PublicAccount,
  RtcSignalPayload,
  SocialAction,
  SocialStatePayload,
} from './game/socialTypes';
import {
  ClientCommand,
  GRID_SIZE,
  GameSnapshot,
  TICK_MS,
  TOWER_CONVERSION,
  TowerType,
  UNIT_LABELS,
  getTowerRangedDistance,
  towerDistance,
  towerWorldPos,
} from './game/types';

const WORLD_CENTER = (GRID_SIZE * TOWER_CONVERSION) / 2;

const HINTS = [
  '거점에서 병력을 드래그해 영토를 확장하세요. 클릭하면 업그레이드 메뉴가 열립니다.',
  '일반 드래그 시 수도(왕)는 이동하지 않고 안전하게 보호됩니다.',
  '순위표에서 친구 이름이나 [동맹 태그]를 클릭하면 외교·동맹·전쟁 메뉴가 열립니다.',
  '절벽을 채석장으로, 다시 핵 사일로로 업그레이드할 수 있습니다.',
  '왕을 항상 벙커나 사령부 안에 보호하세요.',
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
      online: acc?.online ?? p.online,
      allianceId: acc?.allianceId ?? null,
      allianceTag: al?.tag ?? null,
      allianceName: al?.name ?? null,
      allies: [...mergedAllies],
    };
  });

  return { ...raw, players };
}

export const App: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const meshRef = useRef<P2PMesh | null>(null);
  const hostWorldRef = useRef<KiometWorld | null>(null);
  const hostTickTimerRef = useRef<number | null>(null);
  const lastCheckpointRef = useRef<number>(0);
  const p2pModeRef = useRef<P2PMode>('relay');
  const socialRef = useRef<SocialStatePayload | null>(null);
  const onlinePeersRef = useRef<number[]>([]);
  const accountIdRef = useRef<number | null>(null);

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
  const [inspectTowerType, setInspectTowerType] = useState<TowerType | null>(null);
  const [sfxOn, setSfxOn] = useState(true);
  const [musicOn, setMusicOn] = useState(false);
  const [hintIdx] = useState(() => Math.floor(Math.random() * HINTS.length));
  const [connected, setConnected] = useState(false);
  const [p2pMode, setP2pMode] = useState<P2PMode>('relay');
  const [peerCount, setPeerCount] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [moveKingMode, setMoveKingMode] = useState(false);
  const [chatOpen, setChatOpen] = useState(true);

  const selectedTowerIdRef = useRef<number | null>(null);
  selectedTowerIdRef.current = selectedTowerId;
  const moveKingModeRef = useRef(false);
  moveKingModeRef.current = moveKingMode;
  socialRef.current = social;
  p2pModeRef.current = p2pMode;

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3200);
  }, []);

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
    meshRef.current?.destroy();
    meshRef.current = null;
    wsRef.current?.close();
    wsRef.current = null;
    hostWorldRef.current = null;
    if (hostTickTimerRef.current !== null) {
      clearInterval(hostTickTimerRef.current);
      hostTickTimerRef.current = null;
    }
    setAccount(null);
    setSocial(null);
    setSnapshot(null);
    setSocialModal(null);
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
        } else if (e.kind === 'capture') {
          explosionsRef.current.push({
            x: e.x, y: e.y, kind: 'capture', startTime: performance.now(), duration: 550, maxRadius: 2.2,
          });
          if (e.playerId === enriched.meId) audio.play('event');
        } else if (e.kind === 'upgrade' && e.playerId === enriched.meId) {
          audio.play('success');
        }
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
    [panToTower]
  );

  const sendCheckpoint = useCallback((force = false) => {
    const ws = wsRef.current;
    const hw = hostWorldRef.current;
    const mesh = meshRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !hw || !mesh?.isHost()) return;
    const now = Date.now();
    if (!force && now - lastCheckpointRef.current < 28_000) return;
    lastCheckpointRef.current = now;
    ws.send(JSON.stringify({ type: 'checkpoint', world: hw.serialize() }));
  }, []);

  const send = useCallback(
    (cmd: ClientCommand) => {
      const mesh = meshRef.current;
      const hw = hostWorldRef.current;
      const myId = accountIdRef.current;

      // 1. If we are the P2P host, execute locally and broadcast P2P
      if (mesh?.isHost() && hw && myId !== null) {
        hw.handleCommand(myId, cmd);
        applySnapshot(hw.getSnapshot(myId));
        mesh.broadcastSnapshot((peerId) => hw.getSnapshot(peerId));
        if (cmd.type === 'spawn' || cmd.type === 'upgrade' || cmd.type === 'chat') {
          sendCheckpoint(true);
        }
        return;
      }

      // 2. If connected directly to host via WebRTC DataChannel, bypass /ws completely
      if (mesh?.sendCommandToHost(cmd)) {
        return;
      }

      // 3. Seamless fallback via /ws relay when NAT blocks WebRTC
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'cmd', cmd }));
      }
    },
    [applySnapshot, sendCheckpoint]
  );

  const sendSocialAction = useCallback((action: SocialAction) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'social_action', action }));
    }
  }, []);

  // Connect authenticated /ws + WebRTC P2P Mesh + host simulation loop
  useEffect(() => {
    if (!account || account.status !== 'approved') return;

    let alive = true;
    let reconnectTimer: number | null = null;
    accountIdRef.current = account.id;

    const stopHostLoop = () => {
      if (hostTickTimerRef.current !== null) {
        clearInterval(hostTickTimerRef.current);
        hostTickTimerRef.current = null;
      }
    };

    const startHostLoop = () => {
      stopHostLoop();
      hostTickTimerRef.current = window.setInterval(() => {
        const hw = hostWorldRef.current;
        const mesh = meshRef.current;
        const myId = accountIdRef.current;
        if (!hw || !mesh || !mesh.isHost() || myId === null) return;
        hw.step();
        applySnapshot(hw.getSnapshot(myId));
        mesh.broadcastSnapshot((peerId) => hw.getSnapshot(peerId));
        sendCheckpoint(false);
      }, TICK_MS);
    };

    const syncHostAccounts = (s: SocialStatePayload, peers: number[]) => {
      const hw = hostWorldRef.current;
      if (!hw) return;
      const onlineSet = new Set(peers);
      for (const a of s.accounts) {
        hw.ensureAccountPlayer(a.id, a.alias, a.nationName);
        hw.setPlayerOnline(a.id, onlineSet.has(a.id));
      }
    };

    const notifyP2PStatus = (ws: WebSocket, mode: P2PMode) => {
      if (ws.readyState === WebSocket.OPEN) {
        const active = mode === 'p2p-host' || mode === 'p2p-peer';
        ws.send(JSON.stringify({ type: 'p2p_status', p2pActive: active }));
      }
    };

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${window.location.host}/ws`);
      wsRef.current = ws;

      const mesh = new P2PMesh(account.id, {
        onSignalOut: (signal) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'rtc_signal', signal }));
          }
        },
        onPeerCommand: (fromId, cmd) => {
          const hw = hostWorldRef.current;
          if (!hw || !mesh.isHost()) return;
          hw.handleCommand(fromId, cmd);
          applySnapshot(hw.getSnapshot(account.id));
          mesh.broadcastSnapshot((peerId) => hw.getSnapshot(peerId));
          if (cmd.type === 'spawn' || cmd.type === 'upgrade' || cmd.type === 'chat') {
            sendCheckpoint(true);
          }
        },
        onPeerSnapshot: (snap) => {
          applySnapshot(snap);
        },
        onModeChange: (mode, count) => {
          if (!alive) return;
          setP2pMode(mode);
          setPeerCount(count);
          notifyP2PStatus(ws, mode);
        },
      });
      meshRef.current = mesh;

      ws.onopen = () => {
        if (alive) setConnected(true);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as {
            type: string;
            accountId?: number;
            snapshot?: GameSnapshot;
            social?: SocialStatePayload;
            onlinePeers?: number[];
            serializedWorld?: SerializedWorld;
            signal?: RtcSignalPayload;
            fromId?: number;
            cmd?: ClientCommand;
            error?: string;
          };

          if (msg.type === 'init') {
            const peers = msg.onlinePeers ?? [account.id];
            onlinePeersRef.current = peers;
            if (msg.social) {
              setSocial(msg.social);
              socialRef.current = msg.social;
            }

            // Elect deterministic P2P host (lowest online accountId)
            const isHost = peers[0] === account.id;
            if (isHost && msg.serializedWorld) {
              const hw = new KiometWorld();
              hw.getRelation = (a, b) => computeRelationBetween(socialRef.current, a, b);
              hw.onImportantChange = () => sendCheckpoint(false);
              hw.hydrate(msg.serializedWorld);
              hostWorldRef.current = hw;
              if (msg.social) syncHostAccounts(msg.social, peers);
              mesh.syncOnlinePeers(peers);
              startHostLoop();
              applySnapshot(hw.getSnapshot(account.id));
              sendCheckpoint(true);
              notifyP2PStatus(ws, 'p2p-host');
            } else {
              hostWorldRef.current = null;
              stopHostLoop();
              mesh.syncOnlinePeers(peers);
              if (msg.snapshot) applySnapshot(msg.snapshot);
            }
          } else if (msg.type === 'social') {
            if (msg.social) {
              setSocial(msg.social);
              socialRef.current = msg.social;
              // Re-enrich current snapshot immediately so leaderboard/colors update instantaneously
              if (snapshotRef.current) {
                const reEnriched = enrichSnapshot(snapshotRef.current, msg.social);
                snapshotRef.current = reEnriched;
                setSnapshot(reEnriched);
              }
            }
            if (msg.onlinePeers) {
              onlinePeersRef.current = msg.onlinePeers;
              if (msg.social) syncHostAccounts(msg.social, msg.onlinePeers);
              mesh.syncOnlinePeers(msg.onlinePeers);
              if (!mesh.isHost()) {
                hostWorldRef.current = null;
                stopHostLoop();
              }
            }
          } else if (msg.type === 'world' && msg.snapshot) {
            // Only apply server-relayed world snapshots when NOT actively running P2P
            if (p2pModeRef.current === 'relay' || !mesh.isHost() && !mesh.hasDirectToHost()) {
              applySnapshot(msg.snapshot);
            }
          } else if (msg.type === 'rtc_signal' && msg.signal) {
            void mesh.handleSignal(msg.signal);
          } else if (msg.type === 'relay_cmd' && msg.fromId !== undefined && msg.cmd) {
            // NAT-blocked peer command relayed by server to P2P host
            const hw = hostWorldRef.current;
            if (hw && mesh.isHost()) {
              hw.handleCommand(msg.fromId, msg.cmd);
              applySnapshot(hw.getSnapshot(account.id));
              mesh.broadcastSnapshot((peerId) => hw.getSnapshot(peerId));
              sendCheckpoint(false);
            }
          } else if (msg.type === 'error' && msg.error) {
            showToast(msg.error);
          }
        } catch {
          // Ignore malformed WS frames
        }
      };

      ws.onclose = (ev) => {
        stopHostLoop();
        mesh.destroy();
        if (!alive) return;
        setConnected(false);
        setP2pMode('relay');
        setPeerCount(0);
        if (ev.code === 4003) {
          void refreshMe();
          return;
        }
        reconnectTimer = window.setTimeout(connect, 2000);
      };
    };

    const onBeforeUnload = () => {
      sendCheckpoint(true);
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    connect();
    return () => {
      alive = false;
      window.removeEventListener('beforeunload', onBeforeUnload);
      sendCheckpoint(true);
      stopHostLoop();
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      meshRef.current?.destroy();
      meshRef.current = null;
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [account, applySnapshot, refreshMe, sendCheckpoint, showToast]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'r' || e.key === 'R') {
        if (e.shiftKey) {
          send({ type: 'clear_all_supplies' });
        } else {
          showAllSuppliesRef.current = true;
        }
      } else if (e.key === 'k' || e.key === 'K') {
        if (snapshotRef.current?.kingTowerId !== null && snapshotRef.current?.kingTowerId !== undefined) {
          panToTower(snapshotRef.current.kingTowerId);
        }
      } else if (e.key === 'Escape') {
        setSelectedTowerId(null);
        setDialog(null);
        setSocialModal(null);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'r' || e.key === 'R') {
        showAllSuppliesRef.current = false;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [panToTower, send]);

  // Animation loop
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

    const frame = (now: number) => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const snap = snapshotRef.current;
      if (snap) {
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
          timeSinceTick: Math.min(0.35, (now - lastSnapTimeRef.current) * 0.001),
          now,
          explosions: explosionsRef.current,
        });
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    audio.unlock();
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    const snap = snapshotRef.current;
    if (!canvas || !renderer || !snap) return;

    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [wx, wy] = renderer.screenToWorld(sx, sy, camRef.current, rect.width, rect.height);
    const towerId = renderer.findTowerAtWorld(wx, wy, 2.2);

    const ds = dragStateRef.current;
    ds.active = true;
    ds.startX = e.clientX;
    ds.startY = e.clientY;
    ds.lastX = e.clientX;
    ds.lastY = e.clientY;
    ds.moved = false;

    if (snap.alive && towerId !== null && e.button === 0) {
      const tower = snap.towers.find((t) => t.id === towerId);
      if (tower && tower.ownerId === snap.meId) {
        ds.mode = 'unit';
        ds.path = [towerId];
        // If explicitly moving the King, treat drag as a one-shot move rather than supply line
        ds.isSupply = selectedTowerIdRef.current === towerId && !moveKingModeRef.current;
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
    hoveredTowerRef.current = renderer.findTowerAtWorld(wx, wy, 2.2);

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
    } else if (ds.mode === 'unit') {
      dragCursorWorldRef.current = [wx, wy];
      const hoverId = hoveredTowerRef.current;
      if (hoverId !== null && ds.path.length > 0) {
        const lastId = ds.path[ds.path.length - 1];
        const firstId = ds.path[0];
        if (hoverId === lastId) return;
        if (ds.path.length >= 2 && hoverId === ds.path[ds.path.length - 2]) {
          ds.path.pop();
          return;
        }
        const firstTower = snap.towers.find((t) => t.id === firstId);
        const rangedDist = firstTower ? getTowerRangedDistance(firstTower.type) : null;
        if (rangedDist !== null) {
          if (towerDistance(firstId, hoverId) <= rangedDist + 0.5) {
            ds.path = [firstId, hoverId];
          }
          return;
        }
        const nbrs = renderer.getNeighbors(lastId);
        if (nbrs.includes(hoverId) && ds.path.length <= 16) {
          ds.path.push(hoverId);
        }
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    const ds = dragStateRef.current;
    if (!ds.active) return;

    if (canvas?.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }

    if (ds.mode === 'unit' && ds.path.length >= 2) {
      if (ds.isSupply) {
        send({ type: 'supply', from: ds.path[0], path: ds.path });
        audio.play('ping');
      } else {
        const moveKing = moveKingModeRef.current && selectedTowerIdRef.current === ds.path[0];
        send({ type: 'move', path: ds.path, moveKing });
        if (moveKing) setMoveKingMode(false);
      }
    } else if (!ds.moved && renderer && canvas) {
      const rect = canvas.getBoundingClientRect();
      const [wx, wy] = renderer.screenToWorld(
        e.clientX - rect.left,
        e.clientY - rect.top,
        camRef.current,
        rect.width,
        rect.height
      );
      const clicked = renderer.findTowerAtWorld(wx, wy, 2.2);
      setMoveKingMode(false);
      setSelectedTowerId((prev) => (prev === clicked ? null : clicked));
    }

    ds.active = false;
    ds.path = [];
    dragCursorWorldRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    camRef.current.zoom = Math.max(8, Math.min(52, camRef.current.zoom * factor));
  };

  const handlePlay = (e: React.FormEvent) => {
    e.preventDefault();
    audio.unlock();
    const name = alias.trim() || account?.alias || 'Commander';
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
      ? snapshot.towers.find((t) => t.id === selectedTowerId) ?? null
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

  if (!authLoaded) {
    return (
      <div className="spawn-backdrop">
        <div className="panel spawn-card">
          <h1 className="kiomet-title">
            <TowerIcon type="Rampart" size={44} color="Blue" />
            Kiomet
            <span className="dot-com">.private</span>
          </h1>
          <div className="hint-text">서버 접속 상태를 확인하는 중...</div>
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
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <canvas
        ref={canvasRef}
        className={`kiomet-canvas ${dragStateRef.current.active && dragStateRef.current.mode === 'pan' ? 'dragging' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      />

      {toast && <div className="toast-banner">{toast}</div>}

      {/* Top-Left Utility & Social Buttons */}
      <div className="hud-top-left">
        <div className="hud-row hud-toolbar">
          <button
            className="btn btn-icon"
            onClick={() => {
              const next = !sfxOn;
              setSfxOn(next);
              audio.setSfxEnabled(next);
            }}
            title="효과음 켜기/끄기"
          >
            {sfxOn ? '🔊 효과음' : '🔇 음소거'}
          </button>
          <button
            className="btn btn-icon"
            onClick={() => {
              const next = !musicOn;
              setMusicOn(next);
              audio.setMusicEnabled(next);
            }}
            title="배경음악 켜기/끄기"
          >
            {musicOn ? '🎵 배경음' : '🎵 꺼짐'}
          </button>
          {snapshot?.alive && snapshot.kingTowerId !== null && (
            <button
              className="btn btn-icon"
              onClick={() => panToTower(snapshot.kingTowerId, 24)}
              title="수도 위치로 이동 (K)"
            >
              👑 수도
            </button>
          )}
          <button
            className="btn btn-icon"
            onClick={() => setSocialModal({ kind: 'friends' })}
          >
            친구
            {pendingFriendCount > 0 && <span className="hud-badge">{pendingFriendCount}</span>}
          </button>
          <button
            className="btn btn-icon"
            onClick={() => setSocialModal({ kind: 'alliance' })}
          >
            동맹
            {pendingAllianceCount > 0 && <span className="hud-badge">{pendingAllianceCount}</span>}
          </button>
          {account.role === 'admin' && (
            <button
              className="btn btn-icon"
              onClick={() => setSocialModal({ kind: 'admin' })}
            >
              관리
              {pendingAdminCount > 0 && <span className="hud-badge">{pendingAdminCount}</span>}
            </button>
          )}
          <button className="btn btn-icon" onClick={() => void handleLogout()}>
            로그아웃
          </button>
        </div>

        <div className="hud-row">
          {snapshot?.alive && me && (
            <div className="panel hud-stat-bar">
              <span><strong>{me.score}</strong> 점</span>
              <span className="muted-sm">|</span>
              <span><strong>{me.towerCount}</strong> 거점</span>
            </div>
          )}
          <span className={`net-pill ${p2pMode !== 'relay' ? 'p2p' : ''}`}>
            {p2pMode === 'p2p-host'
              ? `P2P 호스트${peerCount > 0 ? ` (${peerCount})` : ''}`
              : p2pMode === 'p2p-peer'
              ? 'P2P 직결'
              : '릴레이'}
          </span>
          {moveKingMode && (
            <span className="net-pill" style={{ borderColor: '#ff8c7a', color: '#ffb0a3' }}>
              👑 수도 이동 대기 중
            </span>
          )}
        </div>
      </div>

      {/* Top-Right Interactive Leaderboard */}
      {snapshot && (
        <div className="panel hud-top-right">
          <div className="lb-title">
            <span>순위</span>
            <span>{snapshot.playerCount}명 생존</span>
          </div>
          {snapshot.players.slice(0, 12).map((p, idx) => {
            const isMe = p.id === snapshot.meId;
            const rel = computeRelationBetween(social, snapshot.meId, p.id);
            const isWar = rel === 'war';
            const isAlly = rel === 'ally' || rel === 'nap' || rel === 'truce';
            return (
              <div
                key={p.id}
                className={`lb-row ${isMe ? 'me' : isWar ? 'war' : isAlly ? 'ally' : ''}`}
              >
                <span className="lb-name" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <span className={`online-dot ${p.online ? 'on' : ''}`} />
                  <span>{idx + 1}.</span>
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
                    title="플레이어 프로필 · 외교"
                  >
                    {p.alias}
                  </button>
                  {isWar && <span title="전쟁 중">⚔️</span>}
                </span>
                <span>{p.score}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Bottom-Left Collapsible Chat */}
      {snapshot && snapshot.alive && (
        <div className={`hud-bottom-left ${chatOpen ? 'panel' : ''}`}>
          {chatOpen ? (
            <>
              <div className="chat-header-bar">
                <span>채팅</span>
                <button className="chat-toggle-btn" onClick={() => setChatOpen(false)}>
                  접기
                </button>
              </div>
              <div className="chat-log">
                {snapshot.chat.slice(-8).map((m) => (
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
              <form className="chat-input-row" onSubmit={handleChatSend} style={{ padding: '0 6px 6px' }}>
                <input
                  className="chat-input"
                  placeholder="메시지 입력..."
                  maxLength={120}
                  value={chatText}
                  onChange={(e) => setChatText(e.target.value)}
                />
                <button className="btn btn-icon" type="submit">
                  전송
                </button>
              </form>
            </>
          ) : (
            <button className="btn btn-icon" style={{ alignSelf: 'flex-start' }} onClick={() => setChatOpen(true)}>
              💬 채팅
            </button>
          )}
        </div>
      )}

      {/* Bottom-Right Zoom & Reference Links */}
      <div className="hud-bottom-right">
        <button
          className="btn btn-icon"
          onClick={() => {
            camRef.current.zoom = Math.min(52, camRef.current.zoom * 1.2);
          }}
          title="확대"
        >
          ＋
        </button>
        <button
          className="btn btn-icon"
          onClick={() => {
            camRef.current.zoom = Math.max(8, camRef.current.zoom * 0.83);
          }}
          title="축소"
        >
          －
        </button>
        <button className="btn btn-icon" onClick={() => setDialog('towers')}>
          건물
        </button>
        <button className="btn btn-icon" onClick={() => setDialog('units')}>
          병력
        </button>
        <button className="btn btn-icon" onClick={() => setDialog('help')}>
          도움말
        </button>
      </div>

      {/* Anchored Tower Upgrade / Alliance Overlay */}
      {snapshot && selectedTower && snapshot.alive && (
        <TowerOverlay
          snapshot={snapshot}
          tower={selectedTower}
          screenX={overlayX}
          screenY={overlayY}
          moveKingMode={moveKingMode}
          onToggleMoveKing={() => setMoveKingMode((v) => !v)}
          onUpgrade={(towerId, towerType) => send({ type: 'upgrade', towerId, towerType })}
          onAlliance={(targetId, breakAlliance) => send({ type: 'alliance', targetId, breakAlliance })}
          onClearSupply={(towerId) => send({ type: 'supply', from: towerId, path: null })}
          onInspectTower={(type) => {
            setInspectTowerType(type);
            setDialog('towers');
          }}
        />
      )}

      {/* Title / Spawn Overlay */}
      {(!snapshot || !snapshot.alive) && (
        <div className="spawn-backdrop">
          <form className="panel spawn-card" onSubmit={handlePlay}>
            <h1 className="kiomet-title">
              <TowerIcon type="Rampart" size={50} color="Blue" />
              Kiomet
              <span className="dot-com">.private</span>
            </h1>

            {snapshot?.deathReason && (
              <p className="death-banner">
                {snapshot.deathReason.killerAlias ?? '중립'}의{' '}
                {UNIT_LABELS[snapshot.deathReason.unit]}에 의해 수도가 함락되었습니다!
              </p>
            )}

            <div className="muted-sm" style={{ textAlign: 'center' }}>
              {account.alias} · {account.nationName}
            </div>

            <input
              className="alias-input"
              placeholder="표시 닉네임"
              maxLength={18}
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              autoFocus
            />

            <button className="btn btn-primary" type="submit" disabled={!connected}>
              {connected ? (snapshot?.deathReason ? '다시 시작' : '공동 월드 입장') : '연결 중...'}
            </button>

            <div className="hint-text">{HINTS[hintIdx]}</div>

            <div className="links-row">
              <button type="button" className="link-btn" onClick={() => setSocialModal({ kind: 'alliance' })}>
                동맹·외교
              </button>
              <button type="button" className="link-btn" onClick={() => setSocialModal({ kind: 'friends' })}>
                친구
              </button>
              <button type="button" className="link-btn" onClick={() => setDialog('towers')}>
                건물
              </button>
              <button type="button" className="link-btn" onClick={() => setDialog('units')}>
                병력
              </button>
              <button type="button" className="link-btn" onClick={() => setDialog('help')}>
                도움말
              </button>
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

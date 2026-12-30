// Faithful Kiomet renderer combining the original GLSL Voronoi background shader
// (SoftbearStudios/kiomet client/src/shaders/background.frag) with crisp vector roads, towers, and units.

import { KiometBackgroundShader } from './backgroundShader';
import { getExtraPath2D, getTowerPath2D, getUnitPath2D } from './paths';
import {
  ALL_UNITS,
  ForceSnapshot,
  GRID_SIZE,
  GameSnapshot,
  MAP_REGION_LABELS,
  MapRegion,
  TEAM_HEX,
  TEAM_RGB,
  TICKS_PER_SECOND,
  TOWER_CONVERSION,
  TOWER_SPECS,
  TeamColor,
  TowerSnapshot,
  UnitType,
  adjustColor,
  getRegionBounds,
  getTowerNeighbors,
  getTowerRangedDistance,
  towerBaseType,
  towerDefaultUnits,
  towerWorldPos,
  towerXYFromId,
} from './types';

export interface Camera {
  x: number;
  y: number;
  zoom: number; // pixels per world unit
}

export interface ExplosionEffect {
  x: number;
  y: number;
  kind: 'nuke' | 'shell' | 'emp' | 'capture';
  startTime: number;
  duration: number;
  maxRadius: number;
}

export interface RenderOptions {
  showAllSupplies: boolean;
  selectedTowerId: number | null;
  hoveredTowerId: number | null;
  dragPath: number[];
  dragCursorWorld: [number, number] | null;
  dragIsSupply: boolean;
  timeSinceTick: number;
  now: number;
  explosions: ExplosionEffect[];
}

// Original shield ring palette from client/src/color.rs
const SHIELD_HEX: Record<TeamColor, string> = {
  Blue: '#667fcc',
  Gray: '#666666',
  Purple: '#794d99',
  Red: '#6e4c3a',
};

export function getTeamColor(
  snapshot: GameSnapshot,
  ownerId: number | null
): TeamColor {
  if (ownerId === null) return 'Gray';
  if (ownerId === snapshot.meId) return 'Blue';
  const me = snapshot.players.find((p) => p.id === snapshot.meId);
  if (me && me.allies.includes(ownerId)) return 'Purple';
  return 'Red';
}

// Encodes BOTH relation team AND distinct nation ownerId into the single B channel:
// 0 = neutral, 1 = self (Blue), 2..125 = distinct allies (Purple), 128..254 = distinct enemies (Red)
// Preserves original shader checks (id < 1.5/255 = self, id < 127.5/255 = ally, else enemy)
// while drawing crisp polygon borders BETWEEN two adjacent enemy or allied nations (as in kiomet.com).
function nationBorderCode(team: TeamColor, ownerId: number | null): number {
  if (team === 'Gray' || ownerId === null) return 0;
  if (team === 'Blue') return 1;
  const h = Math.abs(ownerId * 2654435761) >>> 0;
  if (team === 'Purple') return 2 + (h % 124);
  return 128 + (h % 127);
}

export class KiometRenderer {
  private neighborCache: number[][] = [];
  private worldPosCache: [number, number][] = [];
  private baseTowerCache: TowerSnapshot[] = [];
  private expandedTowers: TowerSnapshot[] = [];
  private bgShader: KiometBackgroundShader;
  private teamCodes: Uint8Array;
  private visibilityBuf: Float32Array;
  // Canvas 2D fallback buffer if WebGL context is unavailable
  private bgCanvas: HTMLCanvasElement;
  private bgCtx: CanvasRenderingContext2D;
  private lastBgSnapshot: GameSnapshot | null = null;
  private lastBgMeId = -1;
  private lastBgRelationKey = '';
  private lastExpandedSnapshot: GameSnapshot | null = null;

  constructor() {
    const total = GRID_SIZE * GRID_SIZE;
    for (let id = 0; id < total; id++) {
      this.neighborCache.push(getTowerNeighbors(id));
      this.worldPosCache.push(towerWorldPos(id));
      const base: TowerSnapshot = {
        id,
        type: towerBaseType(id),
        ownerId: null,
        units: towerDefaultUnits(id),
        supply: null,
        empTicks: 0,
        genProgress: 0,
      };
      this.baseTowerCache.push(base);
      this.expandedTowers.push(base);
    }
    this.teamCodes = new Uint8Array(total);
    this.visibilityBuf = new Float32Array(total);
    this.bgShader = new KiometBackgroundShader();

    this.bgCanvas = document.createElement('canvas');
    // Cap fallback 2D canvas size for fast software rendering on 108x108 maps
    const fbSize = Math.min(256, GRID_SIZE * 3);
    this.bgCanvas.width = fbSize;
    this.bgCanvas.height = fbSize;
    this.bgCtx = this.bgCanvas.getContext('2d')!;
  }

  public expandTowers(snapshot: GameSnapshot): TowerSnapshot[] {
    if (!snapshot.sparseTowers) {
      return snapshot.towers;
    }
    if (this.lastExpandedSnapshot !== snapshot) {
      const total = GRID_SIZE * GRID_SIZE;
      for (let id = 0; id < total; id++) {
        this.expandedTowers[id] = this.baseTowerCache[id];
      }
      for (let i = 0; i < snapshot.towers.length; i++) {
        const t = snapshot.towers[i];
        if (t.id >= 0 && t.id < total) {
          this.expandedTowers[t.id] = t;
        }
      }
      this.lastExpandedSnapshot = snapshot;
    }
    return this.expandedTowers;
  }

  public getTowerFromSnapshot(snapshot: GameSnapshot, id: number): TowerSnapshot | null {
    if (id < 0 || id >= GRID_SIZE * GRID_SIZE) return null;
    if (snapshot.sparseTowers) {
      return this.expandTowers(snapshot)[id] ?? this.baseTowerCache[id];
    }
    return snapshot.towers.find((t) => t.id === id) ?? null;
  }

  public getWorldPos(id: number): [number, number] {
    return this.worldPosCache[id] ?? towerWorldPos(id);
  }

  public getNeighbors(id: number): number[] {
    return this.neighborCache[id] ?? [];
  }

  public worldToScreen(
    wx: number,
    wy: number,
    cam: Camera,
    width: number,
    height: number
  ): [number, number] {
    return [
      (wx - cam.x) * cam.zoom + width / 2,
      (wy - cam.y) * cam.zoom + height / 2,
    ];
  }

  public screenToWorld(
    sx: number,
    sy: number,
    cam: Camera,
    width: number,
    height: number
  ): [number, number] {
    return [
      (sx - width / 2) / cam.zoom + cam.x,
      (sy - height / 2) / cam.zoom + cam.y,
    ];
  }

  public findTowerAtWorld(wx: number, wy: number, maxDist = 2.0): number | null {
    const gx = Math.floor(wx / TOWER_CONVERSION);
    const gy = Math.floor(wy / TOWER_CONVERSION);
    let bestId: number | null = null;
    let bestDist = maxDist;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = gx + dx;
        const ny = gy + dy;
        if (nx < 0 || ny < 0 || nx >= GRID_SIZE || ny >= GRID_SIZE) continue;
        const id = ny * GRID_SIZE + nx;
        const [tx, ty] = this.worldPosCache[id];
        const d = Math.hypot(wx - tx, wy - ty);
        if (d < bestDist) {
          bestDist = d;
          bestId = id;
        }
      }
    }
    return bestId;
  }

  private computeVisibility(snapshot: GameSnapshot, allTowers: TowerSnapshot[]): Float32Array {
    const vis = this.visibilityBuf;
    if (!snapshot.alive) {
      // Spectating mode reveals the live world for the title screen background
      vis.fill(0.9);
      return vis;
    }

    vis.fill(0);
    const me = snapshot.players.find((p) => p.id === snapshot.meId);
    const alliedSet = new Set<number>([snapshot.meId, ...(me?.allies ?? [])]);

    // Iterate only sparse/owned list when available (huge speedup on 108x108 maps!)
    const scanList = snapshot.sparseTowers ? snapshot.towers : allTowers;
    for (const t of scanList) {
      if (t.ownerId !== null && alliedSet.has(t.ownerId)) {
        const [tx, ty] = this.worldPosCache[t.id];
        const radius = TOWER_SPECS[t.type].sensorRadius;
        const rCells = Math.ceil(radius / TOWER_CONVERSION) + 1;
        const [gx, gy] = towerXYFromId(t.id);
        for (let dy = -rCells; dy <= rCells; dy++) {
          for (let dx = -rCells; dx <= rCells; dx++) {
            const nx = gx + dx;
            const ny = gy + dy;
            if (nx < 0 || ny < 0 || nx >= GRID_SIZE || ny >= GRID_SIZE) continue;
            const nid = ny * GRID_SIZE + nx;
            const [ntx, nty] = this.worldPosCache[nid];
            const d = Math.hypot(ntx - tx, nty - ty);
            if (d <= radius) {
              vis[nid] = 1.0;
            } else if (d <= radius + 5.5) {
              const fade = 1.0 - (d - radius) / 5.5;
              vis[nid] = Math.max(vis[nid], fade * 0.75);
            }
          }
        }
      }
    }
    return vis;
  }

  private updateFallbackBg(snapshot: GameSnapshot, allTowers: TowerSnapshot[], visibility: Float32Array): void {
    const w = this.bgCanvas.width;
    const h = this.bgCanvas.height;
    const img = this.bgCtx.createImageData(w, h);
    const data = img.data;

    const towerOwnerId = new Array<number | null>(GRID_SIZE * GRID_SIZE).fill(null);
    const towerTeam = new Array<TeamColor>(GRID_SIZE * GRID_SIZE).fill('Gray');
    for (let i = 0; i < allTowers.length; i++) {
      const t = allTowers[i];
      towerOwnerId[t.id] = t.ownerId;
      towerTeam[t.id] = getTeamColor(snapshot, t.ownerId);
    }

    const scale = (GRID_SIZE * TOWER_CONVERSION) / w;
    for (let py = 0; py < h; py++) {
      const wy = (py + 0.5) * scale;
      const gy = Math.floor(wy / TOWER_CONVERSION);
      for (let px = 0; px < w; px++) {
        const wx = (px + 0.5) * scale;
        const gx = Math.floor(wx / TOWER_CONVERSION);

        let best1D = 1e9;
        let best1Id = 0;
        let best1Owner: number | null = null;
        let best1Team: TeamColor = 'Gray';
        let best1X = wx;
        let best1Y = wy;

        const nbrIds: number[] = [];
        for (let dy = -1; dy <= 1; dy++) {
          const ny = gy + dy;
          if (ny < 0 || ny >= GRID_SIZE) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx;
            if (nx < 0 || nx >= GRID_SIZE) continue;
            const id = ny * GRID_SIZE + nx;
            nbrIds.push(id);
            const [tx, ty] = this.worldPosCache[id];
            const d = (tx - wx) ** 2 + (ty - wy) ** 2;
            if (d < best1D) {
              best1D = d;
              best1Id = id;
              best1Owner = towerOwnerId[id];
              best1Team = towerTeam[id];
              best1X = tx;
              best1Y = ty;
            }
          }
        }

        let minBorderDist = 999;
        if (best1Team !== 'Gray') {
          for (let i = 0; i < nbrIds.length; i++) {
            const nid = nbrIds[i];
            if (nid === best1Id || towerOwnerId[nid] === best1Owner) continue;
            const [nx, ny] = this.worldPosCache[nid];
            const vx = nx - best1X;
            const vy = ny - best1Y;
            const len = Math.hypot(vx, vy);
            if (len < 0.001) continue;
            const mx = (best1X + nx) * 0.5;
            const my = (best1Y + ny) * 0.5;
            const ed = ((mx - wx) * vx + (my - wy) * vy) / len;
            if (ed >= 0 && ed < minBorderDist) minBorderDist = ed;
          }
        }

        const idx = (py * w + px) * 4;
        const vis = visibility[best1Id];
        const noise = (((px * 13 + py * 29) ^ (px * py)) & 3) * 1.1;
        // Darker midnight fog vs lighter slate explored region
        let r = (29 + (45 - 29) * vis) + noise;
        let g = (38 + (56 - 38) * vis) + noise;
        let b = (48 + (68 - 48) * vis) + noise;

        if (best1Team !== 'Gray') {
          const rgb = TEAM_RGB[best1Team];
          const visBlend = 0.25 + 0.75 * vis;
          const fillAmt = (best1Team === 'Blue' ? 0.28 : 0.22) * visBlend;
          r = r * (1 - fillAmt) + rgb[0] * fillAmt;
          g = g * (1 - fillAmt) + rgb[1] * fillAmt;
          b = b * (1 - fillAmt) + rgb[2] * fillAmt;
          const glow = minBorderDist < 2.8 ? (1 - minBorderDist / 2.8) ** 1.85 : 0;
          const rim = minBorderDist < 0.65 ? 1 - minBorderDist / 0.65 : 0;
          const bf = Math.min(1, (glow * 0.42 + rim * 0.94) * visBlend);
          r = r * (1 - bf) + Math.min(255, rgb[0] * 0.8 + 52) * bf;
          g = g * (1 - bf) + Math.min(255, rgb[1] * 0.8 + 52) * bf;
          b = b * (1 - bf) + Math.min(255, rgb[2] * 0.8 + 52) * bf;
        }

        data[idx] = Math.min(255, Math.max(0, Math.round(r)));
        data[idx + 1] = Math.min(255, Math.max(0, Math.round(g)));
        data[idx + 2] = Math.min(255, Math.max(0, Math.round(b)));
        data[idx + 3] = 255;
      }
    }
    this.bgCtx.putImageData(img, 0, 0);
  }

  public render(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    snapshot: GameSnapshot,
    cam: Camera,
    opts: RenderOptions
  ): void {
    const worldSize = GRID_SIZE * TOWER_CONVERSION;
    const allTowers = this.expandTowers(snapshot);
    const visibility = this.computeVisibility(snapshot, allTowers);

    const mePlayer = snapshot.players.find((p) => p.id === snapshot.meId);
    const relationKey = `${snapshot.alive ? 1 : 0}:${(mePlayer?.allies ?? []).join(',')}`;
    if (this.lastBgSnapshot !== snapshot || this.lastBgMeId !== snapshot.meId || this.lastBgRelationKey !== relationKey) {
      if (snapshot.sparseTowers) {
        this.teamCodes.fill(0);
        for (let i = 0; i < snapshot.towers.length; i++) {
          const t = snapshot.towers[i];
          if (t.ownerId !== null) {
            this.teamCodes[t.id] = nationBorderCode(getTeamColor(snapshot, t.ownerId), t.ownerId);
          }
        }
      } else {
        for (let i = 0; i < allTowers.length; i++) {
          const t = allTowers[i];
          this.teamCodes[t.id] = nationBorderCode(getTeamColor(snapshot, t.ownerId), t.ownerId);
        }
      }
      if (this.bgShader.supported) {
        this.bgShader.updateTexture(this.teamCodes, visibility);
      } else {
        this.updateFallbackBg(snapshot, allTowers, visibility);
      }
      this.lastBgSnapshot = snapshot;
      this.lastBgMeId = snapshot.meId;
      this.lastBgRelationKey = relationKey;
    }

    // 1. Original GLSL Voronoi territory background (GPU shader at native DPR)
    const dpr = Math.min(2, Math.max(1, ctx.getTransform().a || 1));
    const renderedWebGL = this.bgShader.render(
      Math.round(width * dpr),
      Math.round(height * dpr),
      cam.x,
      cam.y,
      cam.zoom * dpr
    );
    if (renderedWebGL) {
      ctx.drawImage(this.bgShader.canvas, 0, 0, width, height);
    } else {
      ctx.fillStyle = '#1d2934';
      ctx.fillRect(0, 0, width, height);
    }

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    if (!renderedWebGL) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.bgCanvas, 0, 0, worldSize, worldSize);
    }

    const pad = 8;
    const minX = cam.x - width / 2 / cam.zoom - pad;
    const maxX = cam.x + width / 2 / cam.zoom + pad;
    const minY = cam.y - height / 2 / cam.zoom - pad;
    const maxY = cam.y + height / 2 / cam.zoom + pad;

    const minGx = Math.max(0, Math.floor(minX / TOWER_CONVERSION) - 1);
    const maxGx = Math.min(GRID_SIZE - 1, Math.ceil(maxX / TOWER_CONVERSION) + 1);
    const minGy = Math.max(0, Math.floor(minY / TOWER_CONVERSION) - 1);
    const maxGy = Math.min(GRID_SIZE - 1, Math.ceil(maxY / TOWER_CONVERSION) + 1);

    // 1b. Congress protected region subtle overlays
    if (snapshot.protectedRegions && snapshot.protectedRegions.length > 0) {
      ctx.save();
      for (const region of snapshot.protectedRegions as MapRegion[]) {
        const b = getRegionBounds(region);
        ctx.fillStyle = 'rgba(116, 185, 255, 0.04)';
        ctx.fillRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1);
        ctx.strokeStyle = 'rgba(116, 185, 255, 0.42)';
        ctx.lineWidth = Math.max(0.28, 1.4 / cam.zoom);
        ctx.setLineDash([1.6, 1.1]);
        ctx.strokeRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1);
        ctx.setLineDash([]);
        if (cam.zoom < 18) {
          ctx.fillStyle = 'rgba(170, 214, 255, 0.65)';
          ctx.font = `bold ${Math.max(2.2, 11 / cam.zoom)}px system-ui, sans-serif`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(`보호: ${MAP_REGION_LABELS[region]}`, b.x1 + 2.5, b.y1 + 2.5);
        }
      }
      ctx.restore();
    }

    // 2. Original subtle hairline road network (grid-culled O(visible))
    if (cam.zoom >= 5.2) {
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.11, Math.min(0.22, 1.35 / cam.zoom));
      ctx.beginPath();
      for (let gy = minGy; gy <= maxGy; gy++) {
        for (let gx = minGx; gx <= maxGx; gx++) {
          const id = gy * GRID_SIZE + gx;
          if (visibility[id] <= 0.1) continue;
          const [x1, y1] = this.worldPosCache[id];
          for (const nid of this.neighborCache[id]) {
            if (nid <= id) continue;
            if (visibility[nid] <= 0.08) continue;
            const [x2, y2] = this.worldPosCache[nid];
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
          }
        }
      }
      ctx.strokeStyle = 'rgba(205, 220, 236, 0.12)';
      ctx.stroke();
    }

    // 2b. Highlight reachable connected roads from active drag tail (or hovered owned tower)
    const activeRoadSource =
      opts.dragPath.length > 0
        ? opts.dragPath[opts.dragPath.length - 1]
        : opts.hoveredTowerId !== null && allTowers[opts.hoveredTowerId]?.ownerId === snapshot.meId
        ? opts.hoveredTowerId
        : null;
    if (activeRoadSource !== null && cam.zoom >= 5.2) {
      const [sx, sy] = this.worldPosCache[activeRoadSource];
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineWidth = 0.22;
      ctx.strokeStyle = opts.dragPath.length > 0 ? 'rgba(182, 224, 255, 0.42)' : 'rgba(162, 210, 255, 0.22)';
      ctx.beginPath();
      for (const nid of this.neighborCache[activeRoadSource]) {
        const [nx, ny] = this.worldPosCache[nid];
        ctx.moveTo(sx, sy);
        ctx.lineTo(nx, ny);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 3. Supply lines (authentic Kiomet crisp white-blue line with scrolling white chevrons)
    const timeSec = opts.now * 0.001;
    const supplyScan = snapshot.sparseTowers ? snapshot.towers : allTowers;
    for (const t of supplyScan) {
      if (!t.supply || t.supply.length < 2) continue;
      if (t.ownerId !== snapshot.meId) continue;
      const alwaysShow = t.supply.length >= 2;
      const alpha = opts.showAllSupplies || opts.selectedTowerId === t.id || opts.hoveredTowerId === t.id ? 0.92 : alwaysShow ? 0.56 : 0;
      if (alpha <= 0) continue;
      this.drawRoadShaderPath(ctx, t.supply, '#8fd0ff', timeSec, alpha, 0.30);
    }

    // 4. Ranged weapon range ring (Artillery, Silo, Launcher)
    if (opts.selectedTowerId !== null) {
      const sel = allTowers[opts.selectedTowerId];
      if (sel) {
        const range = getTowerRangedDistance(sel.type);
        if (range !== null) {
          const [sx, sy] = this.worldPosCache[sel.id];
          ctx.save();
          ctx.beginPath();
          ctx.arc(sx, sy, range, 0, Math.PI * 2);
          ctx.strokeStyle = sel.ownerId === snapshot.meId ? 'rgba(116,185,255,0.52)' : 'rgba(192,57,43,0.48)';
          ctx.lineWidth = 0.16;
          ctx.setLineDash([0.75, 0.55]);
          ctx.stroke();
          ctx.fillStyle = sel.ownerId === snapshot.meId ? 'rgba(116,185,255,0.06)' : 'rgba(192,57,43,0.05)';
          ctx.fill();
          ctx.restore();
        }
      }
    }

    // 5. Active drag path preview (shows crisp chevron path + destination target ring)
    if (opts.dragPath.length >= 1) {
      const color = opts.dragIsSupply ? '#b9a3ff' : '#8ed1ff';
      if (opts.dragPath.length >= 2) {
        this.drawRoadShaderPath(ctx, opts.dragPath, color, timeSec * 1.5, 0.96, 0.36);
        const destId = opts.dragPath[opts.dragPath.length - 1];
        const [dx, dy] = this.worldPosCache[destId];
        ctx.save();
        ctx.beginPath();
        ctx.arc(dx, dy, 1.46 + Math.sin(timeSec * 8) * 0.12, 0, Math.PI * 2);
        ctx.strokeStyle = opts.dragIsSupply ? 'rgba(196, 174, 255, 0.85)' : 'rgba(218, 240, 255, 0.88)';
        ctx.lineWidth = 0.11;
        ctx.stroke();
        ctx.restore();
      }
      if (opts.dragCursorWorld) {
        const lastId = opts.dragPath[opts.dragPath.length - 1];
        const [lx, ly] = this.worldPosCache[lastId];
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.lineTo(opts.dragCursorWorld[0], opts.dragCursorWorld[1]);
        ctx.strokeStyle = opts.dragIsSupply ? 'rgba(196, 174, 255, 0.65)' : 'rgba(200, 232, 255, 0.62)';
        ctx.lineWidth = 0.18;
        ctx.lineCap = 'round';
        ctx.setLineDash([0.38, 0.42]);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 6. Towers (grid-culled O(visible) — crisp original Kiomet hollow neutral & filled owned styling)
    const zoomedWayOut = cam.zoom < 5.5;
    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        const id = gy * GRID_SIZE + gx;
        const t = allTowers[id];
        if (!t) continue;
        if (zoomedWayOut && t.ownerId === null && (t.units.Ruler ?? 0) === 0) continue;
        const vis = visibility[id];
        if (vis <= 0.05) continue;
        const [tx, ty] = this.worldPosCache[id];

        const isSelected = opts.selectedTowerId === t.id;
        const isHovered = opts.hoveredTowerId === t.id;
        const team = getTeamColor(snapshot, t.ownerId);
        const baseHex = TEAM_HEX[team];
        const active = t.empTicks === 0;
        const boost = 0.12 + (isSelected ? 0.1 : 0) + (isHovered ? 0.06 : 0) - (active ? 0 : 0.15);
      const stroke =
        t.empTicks > 0
          ? '#74e4ff'
          : team === 'Gray'
          ? isHovered || isSelected
            ? 'rgba(232, 240, 248, 0.88)'
            : 'rgba(198, 212, 226, 0.54)'
          : adjustColor(baseHex, boost);
      const fill = team === 'Gray' ? null : adjustColor(baseHex, active ? 0.04 : -0.15);

      ctx.save();
      ctx.globalAlpha = vis < 0.7 ? 0.45 + vis * 0.5 : 1.0;
      ctx.translate(tx, ty);

      // Shield ring using exact original shield palette (#667fcc / #794d99 / #6e4c3a)
      const shields = t.units.Shield ?? 0;
      if (shields > 0 && team !== 'Gray') {
        const maxShield = TOWER_SPECS[t.type].capacity.Shield ?? 10;
        const frac = Math.min(1, shields / maxShield);
        ctx.beginPath();
        ctx.arc(0, 0, 1.08, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0,0,0,0.28)';
        ctx.lineWidth = 0.13;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(0, 0, 1.08, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
        ctx.strokeStyle = SHIELD_HEX[team];
        ctx.lineWidth = 0.13;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      // Subtle selection/hover ring
      if (isSelected || isHovered) {
        ctx.beginPath();
        ctx.arc(0, 0, 1.32, 0, Math.PI * 2);
        ctx.strokeStyle = isSelected ? 'rgba(255,255,255,0.88)' : 'rgba(255,255,255,0.38)';
        ctx.lineWidth = isSelected ? 0.11 : 0.07;
        ctx.stroke();
      }

      // Generation progress arc (owned towers)
      if (t.ownerId === snapshot.meId && t.genProgress > 0 && active) {
        ctx.beginPath();
        ctx.arc(0, 0, 0.92, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * t.genProgress);
        ctx.strokeStyle = 'rgba(255,255,255,0.38)';
        ctx.lineWidth = 0.06;
        ctx.stroke();
      }

      // Tower vector silhouette (hollow outline for neutral Gray, filled+outlined for owned)
      const path = getTowerPath2D(t.type);
      ctx.save();
      ctx.scale(1.5, 1.5);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill(path);
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = team === 'Gray' ? 0.058 : 0.055;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke(path);
      ctx.restore();

      // EMP animated ring
      if (t.empTicks > 0) {
        ctx.beginPath();
        ctx.arc(0, 0, 1.24, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(116, 228, 255, ${0.45 + 0.4 * Math.sin(timeSec * 8)})`;
        ctx.lineWidth = 0.09;
        ctx.setLineDash([0.28, 0.2]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Crisp King (Ruler) crown directly beneath capital tower matching real Kiomet screenshot
      if ((t.units.Ruler ?? 0) > 0) {
        ctx.save();
        ctx.translate(0, 1.05);
        ctx.scale(0.86, 0.86);
        const crown = getUnitPath2D('Ruler');
        ctx.fillStyle = team === 'Blue' ? '#d8eeff' : team === 'Red' ? '#ffd0c6' : '#f0e2b2';
        ctx.fill(crown);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 0.07;
        ctx.stroke(crown);
        ctx.restore();
      }

        // Temporary capital marker for exiled governments
        if (snapshot.tempCapitalTowerId === t.id && (t.units.Ruler ?? 0) === 0 && t.ownerId === snapshot.meId) {
          ctx.beginPath();
          ctx.arc(0, 0, 1.48, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(216, 181, 102, ${0.55 + 0.35 * Math.sin(timeSec * 4)})`;
          ctx.lineWidth = 0.1;
          ctx.setLineDash([0.32, 0.22]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Original Kiomet mini vector unit pips beneath/around tower (no bulky pill boxes)
        if (cam.zoom >= 10) {
          this.drawTowerUnitPips(ctx, t, team, stroke, fill);
        }

        ctx.restore();
      }
    }

    // 7. Moving Forces (smoothly interpolated between server ticks)
    for (const f of snapshot.forces) {
      this.drawForce(ctx, snapshot, f, visibility, opts.timeSinceTick, timeSec);
    }

    // 8. Explosions & capture ripples
    for (const ex of opts.explosions) {
      const elapsed = opts.now - ex.startTime;
      if (elapsed > ex.duration) continue;
      const p = elapsed / ex.duration;
      const r = ex.maxRadius * (0.18 + 0.82 * Math.pow(p, 0.58));
      const alpha = (1 - p) * 0.92;
      ctx.save();
      ctx.beginPath();
      ctx.arc(ex.x, ex.y, r, 0, Math.PI * 2);
      if (ex.kind === 'nuke') {
        ctx.fillStyle = `rgba(255, 190, 90, ${alpha * 0.55})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 95, 55, ${alpha})`;
        ctx.lineWidth = 0.36;
        ctx.stroke();
      } else if (ex.kind === 'emp') {
        ctx.strokeStyle = `rgba(116, 224, 255, ${alpha})`;
        ctx.lineWidth = 0.26;
        ctx.stroke();
      } else if (ex.kind === 'shell') {
        ctx.fillStyle = `rgba(255, 210, 110, ${alpha * 0.48})`;
        ctx.fill();
      } else {
        ctx.strokeStyle = `rgba(255, 255, 255, ${alpha * 0.52})`;
        ctx.lineWidth = 0.14;
        ctx.stroke();
      }
      ctx.restore();
    }

    // 8b. Territory owner name labels (original Kiomet centered translucent labels like guru / STOP / Dope)
    this.drawTerritoryLabels(ctx, snapshot, visibility, minX, maxX, minY, maxY, cam.zoom);

    // 9. World border
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 0.3;
    ctx.strokeRect(0, 0, worldSize, worldSize);

    ctx.restore();
  }

  private drawTerritoryLabels(
    ctx: CanvasRenderingContext2D,
    snapshot: GameSnapshot,
    visibility: Float32Array,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    zoom: number
  ): void {
    const acc = new Map<number, { sx: number; sy: number; count: number; minX: number; maxX: number; minY: number; maxY: number }>();
    const scanList = snapshot.sparseTowers ? snapshot.towers : this.expandedTowers;
    for (let i = 0; i < scanList.length; i++) {
      const t = scanList[i];
      if (t.ownerId === null || visibility[t.id] <= 0.25) continue;
      const [wx, wy] = this.worldPosCache[t.id];
      if (wx < minX - 15 || wx > maxX + 15 || wy < minY - 15 || wy > maxY + 15) continue;
      let entry = acc.get(t.ownerId);
      if (!entry) {
        entry = { sx: 0, sy: 0, count: 0, minX: wx, maxX: wx, minY: wy, maxY: wy };
        acc.set(t.ownerId, entry);
      }
      entry.sx += wx;
      entry.sy += wy;
      entry.count++;
      if (wx < entry.minX) entry.minX = wx;
      if (wx > entry.maxX) entry.maxX = wx;
      if (wy < entry.minY) entry.minY = wy;
      if (wy > entry.maxY) entry.maxY = wy;
    }

    if (acc.size === 0) return;

    const playerById = new Map(snapshot.players.map((p) => [p.id, p]));
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const [ownerId, info] of acc) {
      if (info.count < 1) continue;
      const p = playerById.get(ownerId);
      if (!p) continue;
      const label = p.alias || p.nationName;
      if (!label) continue;
      const cx = info.sx / info.count;
      const cy = info.sy / info.count;
      const span = Math.max(info.maxX - info.minX, info.maxY - info.minY, 8);
      const fontWorld = Math.max(1.7, Math.min(7.8, Math.max(span * 0.135, 22 / Math.max(zoom, 2))));
      ctx.font = `500 ${fontWorld}px system-ui, -apple-system, sans-serif`;
      ctx.fillStyle = ownerId === snapshot.meId ? 'rgba(232, 244, 255, 0.58)' : 'rgba(255, 255, 255, 0.52)';
      ctx.fillText(label, cx, cy);
    }
    ctx.restore();
  }

  private drawTowerUnitPips(
    ctx: CanvasRenderingContext2D,
    t: TowerSnapshot,
    team: TeamColor,
    stroke: string,
    fill: string | null
  ): void {
    const unitOrder: UnitType[] = ['Nuke', 'Emp', 'Shell', 'Chopper', 'Bomber', 'Fighter', 'Tank', 'Soldier'];
    const entries: { unit: UnitType; count: number }[] = [];
    for (const u of unitOrder) {
      const c = t.units[u] ?? 0;
      if (c > 0) entries.push({ unit: u, count: c });
    }

    // Subtle crisp tiny shield dots hugging the base (authentic Kiomet dot-cluster look)
    const shields = t.units.Shield ?? 0;
    if (shields > 0 && team !== 'Gray') {
      const dots = Math.min(5, Math.ceil(shields / 3));
      const spacing = 0.34;
      const startX = -((dots - 1) * spacing) / 2;
      ctx.fillStyle = team === 'Blue' ? 'rgba(164, 212, 255, 0.85)' : team === 'Purple' ? 'rgba(202, 168, 255, 0.85)' : 'rgba(255, 160, 146, 0.85)';
      for (let i = 0; i < dots; i++) {
        ctx.beginPath();
        ctx.arc(startX + i * spacing, 1.06 + (t.units.Ruler ? 0.52 : 0), 0.11, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (entries.length === 0) return;

    const baseOffsetY = (t.units.Ruler ? 0.5 : 0) + (shields > 0 && team !== 'Gray' ? 0.25 : 0);
    const visible = entries.slice(0, 3);
    const spacing = 0.92;
    const startX = -((visible.length - 1) * spacing) / 2;
    ctx.font = '600 0.42px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    visible.forEach(({ unit, count }, idx) => {
      const bx = startX + idx * spacing;
      const by = 1.24 + baseOffsetY;

      // Render mini dot cluster for Soldiers matching Kiomet screenshots when count is small
      if (unit === 'Soldier' && visible.length === 1 && count <= 8) {
        const cols = Math.min(4, count);
        for (let i = 0; i < count; i++) {
          const col = i % 4;
          const row = Math.floor(i / 4);
          const dx = (col - (cols - 1) / 2) * 0.34;
          const dy = by - 0.08 + row * 0.32;
          ctx.beginPath();
          ctx.arc(dx, dy, 0.125, 0, Math.PI * 2);
          ctx.fillStyle = team === 'Gray' ? 'rgba(210, 222, 232, 0.65)' : fill ?? '#74b9ff';
          ctx.fill();
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 0.04;
          ctx.stroke();
        }
        return;
      }

      ctx.save();
      ctx.translate(bx - 0.16, by);
      ctx.scale(0.54, 0.54);
      const uPath = getUnitPath2D(unit);
      if (unit === 'Nuke') {
        ctx.fillStyle = '#ff6b6b';
      } else if (unit === 'Emp') {
        ctx.fillStyle = '#74e4ff';
      } else if (unit === 'Shell') {
        ctx.fillStyle = '#ffd166';
      } else {
        ctx.fillStyle = fill ?? 'rgba(130,145,160,0.6)';
      }
      ctx.fill(uPath);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 0.08;
      ctx.stroke(uPath);
      ctx.restore();

      ctx.fillStyle = '#0e161f';
      ctx.fillText(String(count), bx + 0.06, by + 0.04);
      ctx.fillStyle = 'rgba(244, 249, 255, 0.94)';
      ctx.fillText(String(count), bx + 0.03, by + 0.01);
    });
  }

  // Visual port of client/src/shaders/road.frag — crisp thin line with evenly spaced white chevrons (matching screenshot)
  private drawRoadShaderPath(
    ctx: CanvasRenderingContext2D,
    path: number[],
    color: string,
    timeSec: number,
    alpha: number,
    lineWidth: number
  ): void {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Subtle soft glow underneath
    ctx.globalAlpha = alpha * 0.22;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth * 1.9;
    ctx.beginPath();
    path.forEach((id, i) => {
      const [x, y] = this.worldPosCache[id];
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Crisp hairline core path
    ctx.globalAlpha = alpha * 0.68;
    ctx.strokeStyle = '#e6f3ff';
    ctx.lineWidth = Math.max(0.11, lineWidth * 0.34);
    ctx.stroke();

    // Multiple evenly spaced scrolling white chevrons matching landgrab screenshot
    for (let i = 0; i < path.length - 1; i++) {
      const [x1, y1] = this.worldPosCache[path[i]];
      const [x2, y2] = this.worldPosCache[path[i + 1]];
      const segLen = Math.hypot(x2 - x1, y2 - y1);
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const chevronCount = Math.max(2, Math.floor(segLen / 1.9));
      for (let k = 0; k < chevronCount; k++) {
        const t = ((timeSec * 0.55 + k / chevronCount) % 1);
        const mx = x1 + (x2 - x1) * t;
        const my = y1 + (y2 - y1) * t;
        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(angle);
        ctx.fillStyle = '#f2f8ff';
        ctx.globalAlpha = alpha * 0.92;
        ctx.beginPath();
        ctx.moveTo(0.28, 0);
        ctx.lineTo(-0.20, 0.21);
        ctx.lineTo(-0.08, 0);
        ctx.lineTo(-0.20, -0.21);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.restore();
  }

  private drawForce(
    ctx: CanvasRenderingContext2D,
    snapshot: GameSnapshot,
    f: ForceSnapshot,
    visibility: Float32Array,
    timeSinceTick: number,
    timeSec: number
  ): void {
    if (visibility[f.from] <= 0.08 && visibility[f.to] <= 0.08) return;
    const [ax, ay] = this.worldPosCache[f.from];
    const [bx, by] = this.worldPosCache[f.to];
    const speedPerTick = f.speed === 'Fast' ? 3 : f.speed === 'Normal' ? 2 : 1;
    const frac = Math.min(
      1,
      (f.progress + timeSinceTick * TICKS_PER_SECOND * speedPerTick) / f.required
    );
    const fx = ax + (bx - ax) * frac;
    const fy = ay + (by - ay) * frac;
    const angle = Math.atan2(by - ay, bx - ax);

    const team = getTeamColor(snapshot, f.ownerId);
    const baseHex = TEAM_HEX[team];
    const stroke = adjustColor(baseHex, 0.16);

    const priority: UnitType[] = ['Nuke', 'Emp', 'Shell', 'Ruler', 'Chopper', 'Bomber', 'Fighter', 'Tank', 'Soldier', 'Shield'];
    let lead: UnitType = 'Soldier';
    let count = 0;
    for (const u of priority) {
      if ((f.units[u] ?? 0) > 0) {
        lead = u;
        break;
      }
    }
    for (const u of ALL_UNITS) count += f.units[u] ?? 0;

    // Subtle marching path line from origin to destination for active player forces
    if (f.ownerId === snapshot.meId && f.path.length >= 2) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.strokeStyle = 'rgba(200, 232, 255, 0.24)';
      ctx.lineWidth = 0.09;
      ctx.setLineDash([0.3, 0.35]);
      ctx.stroke();
      ctx.restore();
    }

    // Nuke ground-zero target reticle
    if (lead === 'Nuke') {
      ctx.save();
      ctx.translate(bx, by);
      ctx.scale(2.8, 2.8);
      ctx.strokeStyle = `rgba(255, 90, 70, ${0.45 + 0.4 * Math.sin(timeSec * 10)})`;
      ctx.lineWidth = 0.075;
      ctx.stroke(getExtraPath2D('target'));
      ctx.restore();
    }

    // Trailing crisp unit dot cluster behind moving armies (matches real Kiomet screenshots!)
    if (count > 1 && lead === 'Soldier') {
      const trailDots = Math.min(6, count - 1);
      ctx.save();
      for (let i = 1; i <= trailDots; i++) {
        const back = i * 0.26;
        const spread = ((i % 2 === 0 ? 1 : -1) * ((i * 7) % 5) * 0.045);
        const tx = fx - Math.cos(angle) * back - Math.sin(angle) * spread;
        const ty = fy - Math.sin(angle) * back + Math.cos(angle) * spread;
        ctx.beginPath();
        ctx.arc(tx, ty, 0.12, 0, Math.PI * 2);
        ctx.fillStyle = baseHex;
        ctx.globalAlpha = Math.max(0.42, 0.9 - i * 0.08);
        ctx.fill();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.translate(fx, fy);

    ctx.save();
    ctx.rotate(angle);
    ctx.fillStyle = lead === 'Ruler' ? '#ffd166' : baseHex;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 0.06;
    const unitScale = lead === 'Nuke' ? 1.3 : lead === 'Chopper' || lead === 'Bomber' ? 1.18 : 0.98;
    ctx.scale(unitScale, unitScale);
    ctx.rotate(Math.PI / 2);

    const uPath = getUnitPath2D(lead);
    ctx.fill(uPath);
    ctx.stroke(uPath);

    if (lead === 'Chopper') {
      ctx.save();
      ctx.rotate(timeSec * 18);
      ctx.fillStyle = 'rgba(255,255,255,0.68)';
      ctx.fill(getExtraPath2D('blades'));
      ctx.restore();
    }
    ctx.restore();

    if (count > 1) {
      ctx.font = 'bold 0.48px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#0e161f';
      ctx.fillText(String(count), 0.48, -0.44);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(count), 0.45, -0.47);
    }

    ctx.restore();
  }
}

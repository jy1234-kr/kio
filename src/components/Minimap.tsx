import React, { useEffect, useRef } from 'react';
import { Camera } from '../game/renderer';
import { GRID_SIZE, GameSnapshot, TOWER_CONVERSION, getRegionBounds, towerXYFromId } from '../game/types';

const WORLD_SIZE = GRID_SIZE * TOWER_CONVERSION;

export const Minimap: React.FC<{
  snapshot: GameSnapshot | null;
  camRef: React.MutableRefObject<Camera>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  onJump: (wx: number, wy: number) => void;
}> = ({ snapshot, camRef, canvasRef, onJump }) => {
  const miniRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    const mini = miniRef.current;
    if (!mini) return;
    const ctx = mini.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const draw = () => {
      const size = mini.width;
      ctx.fillStyle = '#18222c';
      ctx.fillRect(0, 0, size, size);

      // Subtle quadrant grid lines
      ctx.strokeStyle = 'rgba(190, 210, 230, 0.09)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(size / 2, 0);
      ctx.lineTo(size / 2, size);
      ctx.moveTo(0, size / 2);
      ctx.lineTo(size, size / 2);
      ctx.stroke();

      const snap = snapshot;
      if (snap) {
        const scale = size / GRID_SIZE;

        // Protected Congress regions
        if (snap.protectedRegions && snap.protectedRegions.length > 0) {
          ctx.fillStyle = 'rgba(116, 185, 255, 0.12)';
          ctx.strokeStyle = 'rgba(116, 185, 255, 0.42)';
          ctx.lineWidth = 1;
          for (const reg of snap.protectedRegions) {
            const b = getRegionBounds(reg);
            ctx.fillRect(b.x1 * scale, b.y1 * scale, (b.x2 - b.x1) * scale, (b.y2 - b.y1) * scale);
            ctx.strokeRect(b.x1 * scale, b.y1 * scale, (b.x2 - b.x1) * scale, (b.y2 - b.y1) * scale);
          }
        }

        const myP = snap.players.find((p) => p.id === snap.meId);
        const allies = new Set(myP?.allies ?? []);

        // Render occupied towers (sparse array makes this instant!)
        for (const t of snap.towers) {
          if (t.ownerId === null) continue;
          const [gx, gy] = towerXYFromId(t.id);
          if (t.ownerId === snap.meId) ctx.fillStyle = '#5da8ff';
          else if (allies.has(t.ownerId)) ctx.fillStyle = '#a29bfe';
          else ctx.fillStyle = '#e05f54';
          const dot = Math.max(2.2, scale * 1.45);
          ctx.fillRect(gx * scale - dot / 2, gy * scale - dot / 2, dot, dot);
        }

        // Capital marker
        if (snap.kingTowerId !== null) {
          const [gx, gy] = towerXYFromId(snap.kingTowerId);
          ctx.fillStyle = '#ffd166';
          ctx.beginPath();
          ctx.arc(gx * scale, gy * scale, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
        // Temporary capital marker (Exile)
        if (snap.tempCapitalTowerId != null && snap.tempCapitalTowerId !== snap.kingTowerId) {
          const [gx, gy] = towerXYFromId(snap.tempCapitalTowerId);
          ctx.strokeStyle = '#d8b566';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(gx * scale, gy * scale, 3.4, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // Camera viewport rectangle
      const mainCanvas = canvasRef.current;
      const cam = camRef.current;
      if (mainCanvas && cam.zoom > 0) {
        const vw = mainCanvas.clientWidth / cam.zoom;
        const vh = mainCanvas.clientHeight / cam.zoom;
        const x0 = ((cam.x - vw / 2) / WORLD_SIZE) * size;
        const y0 = ((cam.y - vh / 2) / WORLD_SIZE) * size;
        const rw = (vw / WORLD_SIZE) * size;
        const rh = (vh / WORLD_SIZE) * size;
        ctx.strokeStyle = 'rgba(235, 243, 252, 0.85)';
        ctx.lineWidth = 1.25;
        ctx.strokeRect(
          Math.max(0, x0),
          Math.max(0, y0),
          Math.min(size, rw),
          Math.min(size, rh)
        );
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [snapshot, camRef, canvasRef]);

  const jumpFromEvent = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const mini = miniRef.current;
    if (!mini) return;
    const rect = mini.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    onJump(nx * WORLD_SIZE, ny * WORLD_SIZE);
  };

  return (
    <div className="panel minimap-panel" title="클릭 또는 드래그하여 월드 이동">
      <div className="minimap-head">
        <span>월드맵</span>
        <span className="muted-sm">{GRID_SIZE}×{GRID_SIZE}</span>
      </div>
      <canvas
        ref={miniRef}
        width={160}
        height={160}
        className="minimap-canvas"
        onPointerDown={(e) => {
          draggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          jumpFromEvent(e);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          jumpFromEvent(e);
        }}
        onPointerUp={(e) => {
          draggingRef.current = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
      />
    </div>
  );
};

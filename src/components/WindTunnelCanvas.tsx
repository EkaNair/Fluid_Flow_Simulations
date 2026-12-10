import { useEffect, useRef, useState } from 'react';
import { ObstacleMaskManager } from '../geometry/obstaclePipeline';
import { clamp } from '../physics/constants';
import { LbmSolver, computeLbmOperatingPoint } from '../physics/lbmSolver';
import { SupersonicSolver, machAngleRad } from '../physics/supersonicSolver';
import { WindTunnelRenderer, type ViewportRect } from '../rendering/windTunnelRenderer';
import type {
  ActiveRegime,
  InteractionTool,
  ObstacleTransform,
  ProbeReading,
  SimulationParams,
  TelemetryData,
  UploadedImageAsset,
} from '../types/simulation';

interface WindTunnelCanvasProps {
  isPlaying: boolean;
  params: SimulationParams;
  transform: ObstacleTransform;
  tool: InteractionTool;
  activeRegime: ActiveRegime;
  machScaleMax: number;
  uploadedAsset: UploadedImageAsset | null;
  maskManager: ObstacleMaskManager;
  lbmSolver: LbmSolver;
  supersonicSolver: SupersonicSolver;
  renderer: WindTunnelRenderer;
  resetSignal: number;
  maskSyncSignal: number;
  onMoveObstacle: (cxNorm: number, cyNorm: number) => void;
  onObstacleMaskMutated: () => void;
  onTelemetryUpdate: (telemetry: TelemetryData) => void;
  onProbeUpdate: (probe: ProbeReading | null) => void;
}

export function WindTunnelCanvas({
  isPlaying,
  params,
  transform,
  tool,
  activeRegime,
  machScaleMax,
  uploadedAsset,
  maskManager,
  lbmSolver,
  supersonicSolver,
  renderer,
  resetSignal,
  maskSyncSignal,
  onMoveObstacle,
  onObstacleMaskMutated,
  onTelemetryUpdate,
  onProbeUpdate,
}: WindTunnelCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<ViewportRect>({ x: 0, y: 0, w: 960, h: 400 });

  // Latest props mirrored in refs for zero-stale-closure 60fps animation loop
  const stateRef = useRef({
    isPlaying,
    params,
    transform,
    tool,
    activeRegime,
    machScaleMax,
    uploadedAsset,
  });
  stateRef.current = {
    isPlaying,
    params,
    transform,
    tool,
    activeRegime,
    machScaleMax,
    uploadedAsset,
  };

  const hoverRef = useRef<{ normX: number; normY: number; clientX: number; clientY: number; inside: boolean }>({
    normX: 0.5,
    normY: 0.5,
    clientX: 0,
    clientY: 0,
    inside: false,
  });

  const dragRef = useRef<{
    mode: 'none' | 'obstacle' | 'draw' | 'erase';
    offsetX: number;
    offsetY: number;
    lastNormX: number;
    lastNormY: number;
  }>({
    mode: 'none',
    offsetX: 0,
    offsetY: 0,
    lastNormX: 0,
    lastNormY: 0,
  });

  const solidCellsRef = useRef(0);
  const [floatingProbe, setFloatingProbe] = useState<ProbeReading | null>(null);
  const [cursorStyle, setCursorStyle] = useState<'crosshair' | 'grab' | 'grabbing'>('crosshair');

  // Rebuild obstacle masks whenever transform, uploadedAsset, or clear/paint signal changes
  useEffect(() => {
    const { solidCells } = maskManager.rebuildMasks(transform, uploadedAsset);
    solidCellsRef.current = solidCells;
    lbmSolver.setSolidMask(maskManager.lbmMask, stateRef.current.params);
    supersonicSolver.invalidate();
  }, [transform, uploadedAsset, maskSyncSignal, maskManager, lbmSolver, supersonicSolver]);

  // Reset LBM flow when requested
  useEffect(() => {
    if (resetSignal > 0) {
      lbmSolver.resetFlow(stateRef.current.params);
      supersonicSolver.invalidate();
    }
  }, [resetSignal, lbmSolver, supersonicSolver]);

  // Main HiDPI Resize + requestAnimationFrame Simulation & Render Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let cssW = container.clientWidth;
    let cssH = container.clientHeight;
    let dpr = window.devicePixelRatio || 1;

    const resizeCanvas = () => {
      if (!container || !canvas) return;
      cssW = Math.max(100, container.clientWidth);
      cssH = Math.max(80, container.clientHeight);
      dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      viewportRef.current = renderer.computeViewportRect(cssW, cssH);
    };

    resizeCanvas();
    const ro = new ResizeObserver(resizeCanvas);
    ro.observe(container);

    let rafId = 0;
    let lastTime = performance.now();
    let fpsAccumulator = 0;
    let frameCounter = 0;
    let currentFps = 60;
    let lastTelemetryEmit = 0;

    const tick = (now: number) => {
      const dtMs = Math.min(50, Math.max(1, now - lastTime));
      lastTime = now;
      fpsAccumulator += dtMs;
      frameCounter++;
      if (fpsAccumulator >= 450) {
        currentFps = Math.round((frameCounter * 1000) / fpsAccumulator);
        fpsAccumulator = 0;
        frameCounter = 0;
      }

      const st = stateRef.current;
      const op = computeLbmOperatingPoint(st.params);

      // Step active physics engine
      if (st.activeRegime === 'subsonic') {
        if (st.isPlaying) {
          lbmSolver.step(st.params, 7);
        }
      } else {
        supersonicSolver.solve(
          maskManager.supersonicMask,
          st.params,
          st.transform,
          maskManager.version
        );
      }

      // Compute hover probe sample
      let currentProbe: ProbeReading | null = null;
      if (hoverRef.current.inside && st.tool === 'move') {
        const { normX, normY, clientX, clientY } = hoverRef.current;
        const s =
          st.activeRegime === 'supersonic'
            ? supersonicSolver.sampleAtNorm(normX, normY, st.params)
            : lbmSolver.sampleAtNorm(normX, normY, st.params, op);
        currentProbe = {
          active: true,
          normX,
          normY,
          clientX,
          clientY,
          ...s,
        };
      }

      // Update particles (when playing & particles enabled)
      if (st.isPlaying && st.params.showParticles) {
        renderer.updateParticles(
          {
            activeRegime: st.activeRegime,
            params: st.params,
            transform: st.transform,
            lbmSolver,
            lbmOp: op,
            supersonicSolver,
            maskManager,
            uploadedAsset: st.uploadedAsset,
            tool: st.tool,
            hoverPos: hoverRef.current,
            isDraggingObstacle: dragRef.current.mode === 'obstacle',
            probe: currentProbe,
            machScaleMax: st.machScaleMax,
          },
          dtMs / 1000
        );
      }

      // Render HiDPI Dual-Layer Pipeline
      const ctx = canvas.getContext('2d');
      if (ctx) {
        viewportRef.current = renderer.render(ctx, cssW, cssH, dpr, {
          activeRegime: st.activeRegime,
          params: st.params,
          transform: st.transform,
          lbmSolver,
          lbmOp: op,
          supersonicSolver,
          maskManager,
          uploadedAsset: st.uploadedAsset,
          tool: st.tool,
          hoverPos: hoverRef.current,
          isDraggingObstacle: dragRef.current.mode === 'obstacle',
          probe: currentProbe,
          machScaleMax: st.machScaleMax,
        });
      }

      // Throttle React state telemetry + floating probe updates (~15 Hz)
      if (now - lastTelemetryEmit >= 65) {
        lastTelemetryEmit = now;
        setFloatingProbe(currentProbe);
        onProbeUpdate(currentProbe);

        const mConeDeg =
          st.activeRegime === 'supersonic'
            ? (machAngleRad(Math.max(1.01, op.freestreamMach)) * 180) / Math.PI
            : null;

        onTelemetryUpdate({
          reynolds: op.reynolds,
          freestreamMach: op.freestreamMach,
          activeRegime: st.activeRegime,
          flowState: st.activeRegime === 'supersonic' ? 'Supersonic' : op.flowState,
          fps: currentFps,
          lbmTau: op.tau,
          lbmU0: op.u0,
          watchdogResets: lbmSolver.watchdogResets,
          stepCount: lbmSolver.stepCount,
          solidCells: solidCellsRef.current,
          totalCells: lbmSolver.size,
          machConeAngleDeg: mConeDeg,
        });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [lbmSolver, supersonicSolver, maskManager, renderer, onTelemetryUpdate, onProbeUpdate]);

  const clientToNorm = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { normX: 0.5, normY: 0.5, inside: false };
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const vp = viewportRef.current;
    const inside = x >= vp.x && x <= vp.x + vp.w && y >= vp.y && y <= vp.y + vp.h;
    return {
      normX: clamp((x - vp.x) / Math.max(1, vp.w), 0, 1),
      normY: clamp((y - vp.y) / Math.max(1, vp.h), 0, 1),
      inside,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { normX, normY, inside } = clientToNorm(e.clientX, e.clientY);
    hoverRef.current = { normX, normY, clientX: e.clientX, clientY: e.clientY, inside };
    if (!inside) return;

    e.currentTarget.setPointerCapture(e.pointerId);

    if (tool === 'draw' || tool === 'erase') {
      dragRef.current = {
        mode: tool,
        offsetX: 0,
        offsetY: 0,
        lastNormX: normX,
        lastNormY: normY,
      };
      maskManager.paintStroke(
        normX,
        normY,
        normX,
        normY,
        transform.brushRadiusPx,
        tool
      );
      onObstacleMaskMutated();
      return;
    }

    if (tool === 'move' && maskManager.hitTestObstacle(normX, normY, transform)) {
      dragRef.current = {
        mode: 'obstacle',
        offsetX: transform.cxNorm - normX,
        offsetY: transform.cyNorm - normY,
        lastNormX: normX,
        lastNormY: normY,
      };
      setCursorStyle('grabbing');
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { normX, normY, inside } = clientToNorm(e.clientX, e.clientY);
    hoverRef.current = { normX, normY, clientX: e.clientX, clientY: e.clientY, inside };

    const drag = dragRef.current;
    if (drag.mode === 'obstacle') {
      const nextCx = clamp(normX + drag.offsetX, 0.08, 0.92);
      const nextCy = clamp(normY + drag.offsetY, 0.08, 0.92);
      onMoveObstacle(nextCx, nextCy);
      return;
    }

    if (drag.mode === 'draw' || drag.mode === 'erase') {
      maskManager.paintStroke(
        drag.lastNormX,
        drag.lastNormY,
        normX,
        normY,
        transform.brushRadiusPx,
        drag.mode
      );
      drag.lastNormX = normX;
      drag.lastNormY = normY;
      onObstacleMaskMutated();
      return;
    }

    if (tool === 'move' && inside && maskManager.hitTestObstacle(normX, normY, transform)) {
      setCursorStyle('grab');
    } else {
      setCursorStyle('crosshair');
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current.mode !== 'none') {
      dragRef.current.mode = 'none';
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setCursorStyle(
        tool === 'move' &&
          hoverRef.current.inside &&
          maskManager.hitTestObstacle(hoverRef.current.normX, hoverRef.current.normY, transform)
          ? 'grab'
          : 'crosshair'
      );
    }
  };

  const handlePointerLeave = () => {
    hoverRef.current.inside = false;
    if (dragRef.current.mode === 'none') {
      setFloatingProbe(null);
      onProbeUpdate(null);
    }
  };

  // Clamp floating probe box so it stays neatly visible near cursor without going off-screen
  const probeLeft = floatingProbe
    ? Math.min(window.innerWidth - 180, floatingProbe.clientX + 16)
    : 0;
  const probeTop = floatingProbe
    ? Math.max(60, Math.min(window.innerHeight - 150, floatingProbe.clientY + 16))
    : 0;

  return (
    <div ref={containerRef} className="canvas-stage">
      <canvas
        ref={canvasRef}
        className="wind-tunnel-canvas"
        style={{ cursor: cursorStyle }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
      />

      {floatingProbe && floatingProbe.active && tool === 'move' && dragRef.current.mode === 'none' && (
        <div className="probe-popover" style={{ left: probeLeft, top: probeTop }}>
          {floatingProbe.isSolid ? (
            <div style={{ color: '#94a3b8', fontWeight: 600 }}>SOLID OBSTACLE</div>
          ) : (
            <>
              <div className="probe-row">
                <span className="probe-key">VELOCITY</span>
                <span className="probe-val">{floatingProbe.speedMs.toFixed(1)} m/s</span>
              </div>
              <div className="probe-row">
                <span className="probe-key">LOCAL MACH</span>
                <span className="probe-val" style={{ color: '#38bdf8' }}>
                  M {floatingProbe.mach.toFixed(3)}
                </span>
              </div>
              <div className="probe-row">
                <span className="probe-key">VORTICITY</span>
                <span className="probe-val">{floatingProbe.vorticity.toFixed(0)} s⁻¹</span>
              </div>
              <div className="probe-row">
                <span className="probe-key">DIVERGENCE</span>
                <span className="probe-val">{floatingProbe.divergence.toFixed(0)} s⁻¹</span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

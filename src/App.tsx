import { useCallback, useMemo, useRef, useState } from 'react';
import { ControlSidebar } from './components/ControlSidebar';
import { LegendBar } from './components/LegendBar';
import { MaskArchitectureModal } from './components/MaskArchitectureModal';
import { PhysicsLimitsModal } from './components/PhysicsLimitsModal';
import { TopHud } from './components/TopHud';
import { WindTunnelCanvas } from './components/WindTunnelCanvas';
import {
  ObstacleMaskManager,
  buildImageCutoutCanvas,
  loadUploadedImageAsset,
} from './geometry/obstaclePipeline';
import { FLUIDS, LBM_NX, LBM_NY, clamp } from './physics/constants';
import { LbmSolver, computeLbmOperatingPoint } from './physics/lbmSolver';
import { SupersonicSolver } from './physics/supersonicSolver';
import { WindTunnelRenderer } from './rendering/windTunnelRenderer';
import type {
  ActiveRegime,
  FluidId,
  InteractionTool,
  ObstaclePresetId,
  ObstacleTransform,
  ProbeReading,
  RegimePreference,
  SimulationParams,
  TelemetryData,
  UploadedImageAsset,
} from './types/simulation';

const INITIAL_PARAMS: SimulationParams = {
  fluid: 'air',
  speedMs: 28,
  viscosityMultiplier: 1.0,
  regimePreference: 'auto',
  nozzleWidthFrac: 1.0,
  nozzleOffsetFrac: 0.0,
  impactAngleDeg: 0,
  visualization: 'mach',
  showParticles: true,
  showStreamlines: false,
  showVelocityArrows: false,
  showShockwaves: true,
};

const INITIAL_TRANSFORM: ObstacleTransform = {
  preset: 'naca2412',
  cxNorm: 0.3,
  cyNorm: 0.5,
  scale: 1.0,
  rotationDeg: 8,
  imageThreshold: 128,
  imageInvert: false,
  brushRadiusPx: 5,
};

export default function App() {
  const [params, setParams] = useState<SimulationParams>(INITIAL_PARAMS);
  const [transform, setTransform] = useState<ObstacleTransform>(INITIAL_TRANSFORM);
  const [tool, setTool] = useState<InteractionTool>('move');
  const [isPlaying, setIsPlaying] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [archModalOpen, setArchModalOpen] = useState(false);
  const [physicsModalOpen, setPhysicsModalOpen] = useState(false);

  const [uploadedAsset, setUploadedAsset] = useState<UploadedImageAsset | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [resetSignal, setResetSignal] = useState(0);
  const [maskSyncSignal, setMaskSyncSignal] = useState(0);
  const [probe, setProbe] = useState<ProbeReading | null>(null);

  // Persistent solver & renderer singletons across frames
  const maskManager = useMemo(() => new ObstacleMaskManager(), []);
  const lbmSolver = useMemo(() => new LbmSolver(INITIAL_PARAMS), []);
  const supersonicSolver = useMemo(() => new SupersonicSolver(), []);
  const renderer = useMemo(() => new WindTunnelRenderer(), []);

  const initialOp = useMemo(() => computeLbmOperatingPoint(INITIAL_PARAMS), []);
  const [telemetry, setTelemetry] = useState<TelemetryData>({
    reynolds: initialOp.reynolds,
    freestreamMach: initialOp.freestreamMach,
    activeRegime: 'subsonic',
    flowState: initialOp.flowState,
    fps: 60,
    lbmTau: initialOp.tau,
    lbmU0: initialOp.u0,
    watchdogResets: 0,
    stepCount: 0,
    solidCells: 0,
    totalCells: LBM_NX * LBM_NY,
    machConeAngleDeg: null,
  });

  const fluid = FLUIDS[params.fluid];
  const freestreamMach = params.speedMs / fluid.speedOfSound;

  const activeRegime: ActiveRegime = useMemo(() => {
    if (!fluid.supportsSupersonic) return 'subsonic';
    if (params.regimePreference === 'subsonic') return 'subsonic';
    if (params.regimePreference === 'supersonic') return 'supersonic';
    return freestreamMach > 1.0 ? 'supersonic' : 'subsonic';
  }, [fluid.supportsSupersonic, params.regimePreference, freestreamMach]);

  const machScaleMax = useMemo(() => {
    if (activeRegime === 'supersonic') {
      return Math.max(1.25, Math.max(1.05, freestreamMach) * 1.15);
    }
    return Math.max(0.015, freestreamMach * 1.45);
  }, [activeRegime, freestreamMach]);

  // Ref snapshot used by Snapshot PNG export
  const exportDataRef = useRef({
    params,
    transform,
    tool,
    activeRegime,
    machScaleMax,
    uploadedAsset,
    telemetry,
  });
  exportDataRef.current = {
    params,
    transform,
    tool,
    activeRegime,
    machScaleMax,
    uploadedAsset,
    telemetry,
  };

  const handleUpdateParams = useCallback((patch: Partial<SimulationParams>) => {
    setParams((prev) => {
      const next = { ...prev, ...patch };
      const f = FLUIDS[next.fluid];
      next.speedMs = clamp(next.speedMs, next.fluid === 'air' ? 1 : 0.5, f.maxSpeedMs);
      return next;
    });
  }, []);

  const handleSelectFluid = useCallback((nextFluid: FluidId) => {
    setParams((prev) => {
      const f = FLUIDS[nextFluid];
      const clampedSpeed = clamp(
        nextFluid === 'water' ? Math.min(prev.speedMs, 12) : prev.speedMs,
        nextFluid === 'air' ? 1 : 0.5,
        f.maxSpeedMs
      );
      return {
        ...prev,
        fluid: nextFluid,
        speedMs: clampedSpeed,
        regimePreference: f.supportsSupersonic ? prev.regimePreference : 'subsonic',
      };
    });
  }, []);

  const handleSelectRegimePreference = useCallback((pref: RegimePreference) => {
    setParams((prev) => {
      const f = FLUIDS[prev.fluid];
      if (!f.supportsSupersonic) {
        return { ...prev, regimePreference: 'subsonic' };
      }
      let nextSpeed = prev.speedMs;
      if (pref === 'supersonic' && prev.speedMs <= f.speedOfSound * 1.05) {
        // Jump cleanly into supersonic range (Mach 1.8)
        nextSpeed = Math.round(f.speedOfSound * 1.8);
      } else if (pref === 'subsonic' && prev.speedMs > f.speedOfSound * 0.28) {
        // Clamp safely into valid low-Mach LBM envelope (M = 0.20 < 0.30)
        nextSpeed = Math.round(f.speedOfSound * 0.2);
      }
      return {
        ...prev,
        regimePreference: pref,
        speedMs: nextSpeed,
      };
    });
  }, []);

  const handleApplyFlowPreset = useCallback(
    (preset: 'laminar' | 'karman' | 'chaotic') => {
      if (preset === 'laminar') {
        setParams((prev) => ({
          ...prev,
          regimePreference: 'subsonic',
          speedMs: prev.fluid === 'air' ? 4 : 0.5,
          viscosityMultiplier: prev.fluid === 'air' ? 250 : 300,
        }));
      } else if (preset === 'karman') {
        // Textbook alternating Karman vortex street: Cylinder at M < 0.2, Re = 150
        maskManager.clearFreehand();
        setTool('move');
        setTransform((prev) => ({
          ...prev,
          preset: 'cylinder',
          cxNorm: 0.26,
          cyNorm: 0.5,
          scale: 1.0,
          rotationDeg: 0,
        }));
        setParams((prev) => ({
          ...prev,
          regimePreference: 'subsonic',
          speedMs: prev.fluid === 'air' ? 18 : 1.2,
          viscosityMultiplier: 200,
          nozzleWidthFrac: 1.0,
          nozzleOffsetFrac: 0.0,
          impactAngleDeg: 0,
          visualization: 'vorticity',
        }));
        setMaskSyncSignal((s) => s + 1);
        setResetSignal((s) => s + 1);
      } else {
        // High-Re 2D chaotic wake within valid low-Mach LBM range (M = 0.20 in air)
        setParams((prev) => ({
          ...prev,
          regimePreference: 'subsonic',
          speedMs: prev.fluid === 'air' ? 68 : 6,
          viscosityMultiplier: 0.5,
        }));
      }
    },
    [maskManager]
  );

  const handleUpdateTransform = useCallback(
    (patch: Partial<ObstacleTransform>) => {
      const nextThreshold = patch.imageThreshold ?? transform.imageThreshold;
      const nextInvert = patch.imageInvert ?? transform.imageInvert;
      setTransform((prev) => ({ ...prev, ...patch }));
      if (
        uploadedAsset &&
        (patch.imageThreshold !== undefined || patch.imageInvert !== undefined)
      ) {
        const rebuiltCutout = buildImageCutoutCanvas(
          uploadedAsset.sourceImage,
          uploadedAsset.hasAlpha,
          nextThreshold,
          nextInvert
        );
        setUploadedAsset((cur) => (cur ? { ...cur, cutoutCanvas: rebuiltCutout } : null));
      }
    },
    [uploadedAsset, transform.imageThreshold, transform.imageInvert]
  );

  const handleSelectPreset = useCallback((preset: ObstaclePresetId) => {
    setTool('move');
    setTransform((prev) => ({
      ...prev,
      preset,
      cxNorm: 0.3,
      cyNorm: 0.5,
      scale: 1.0,
      rotationDeg: preset === 'naca2412' ? 8 : 0,
    }));
  }, []);

  const handleUploadImage = useCallback(
    async (file: File) => {
      setUploadError(null);
      try {
        const asset = await loadUploadedImageAsset(
          file,
          transform.imageThreshold,
          transform.imageInvert
        );
        setUploadedAsset(asset);
        setTool('move');
        setTransform((prev) => ({
          ...prev,
          preset: 'custom_image',
          cxNorm: 0.3,
          cyNorm: 0.5,
          scale: 1.0,
          rotationDeg: 0,
        }));
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : 'Image load failed');
      }
    },
    [transform.imageThreshold, transform.imageInvert]
  );

  const handleMoveObstacle = useCallback((cxNorm: number, cyNorm: number) => {
    setTransform((prev) => ({ ...prev, cxNorm, cyNorm }));
  }, []);

  const handleObstacleMaskMutated = useCallback(() => {
    setMaskSyncSignal((s) => s + 1);
  }, []);

  const handleClearObstacles = useCallback(() => {
    maskManager.clearFreehand();
    setTransform((prev) => ({ ...prev, preset: 'freehand' }));
    setMaskSyncSignal((s) => s + 1);
  }, [maskManager]);

  const handleResetFlow = useCallback(() => {
    setResetSignal((s) => s + 1);
  }, []);

  const handleExportSnapshot = useCallback(() => {
    const snap = exportDataRef.current;
    const op = computeLbmOperatingPoint(snap.params);
    if (snap.activeRegime === 'supersonic') {
      supersonicSolver.solve(
        maskManager.supersonicMask,
        snap.params,
        snap.transform,
        maskManager.version
      );
    }
    renderer.exportSnapshotPng(
      {
        activeRegime: snap.activeRegime,
        params: snap.params,
        transform: snap.transform,
        lbmSolver,
        lbmOp: op,
        supersonicSolver,
        maskManager,
        uploadedAsset: snap.uploadedAsset,
        tool: snap.tool,
        hoverPos: { normX: 0.5, normY: 0.5, inside: false },
        isDraggingObstacle: false,
        probe: null,
        machScaleMax: snap.machScaleMax,
      },
      snap.telemetry
    );
  }, [lbmSolver, supersonicSolver, maskManager, renderer]);

  return (
    <div className="app-shell">
      <TopHud
        telemetry={telemetry}
        isPlaying={isPlaying}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((o) => !o)}
        onTogglePlay={() => setIsPlaying((p) => !p)}
        onResetFlow={handleResetFlow}
        onClearObstacles={handleClearObstacles}
        onExportSnapshot={handleExportSnapshot}
        onOpenPhysicsModal={() => setPhysicsModalOpen(true)}
      />

      <div className="workspace-body">
        <ControlSidebar
          open={sidebarOpen}
          params={params}
          transform={transform}
          tool={tool}
          telemetry={telemetry}
          uploadedAsset={uploadedAsset}
          uploadError={uploadError}
          onUpdateParams={handleUpdateParams}
          onUpdateTransform={handleUpdateTransform}
          onSelectFluid={handleSelectFluid}
          onSelectRegimePreference={handleSelectRegimePreference}
          onApplyFlowPreset={handleApplyFlowPreset}
          onSelectPreset={handleSelectPreset}
          onSelectTool={setTool}
          onUploadImage={handleUploadImage}
          onOpenArchitectureModal={() => setArchModalOpen(true)}
          onOpenPhysicsModal={() => setPhysicsModalOpen(true)}
        />

        <main className="viewport-column">
          <WindTunnelCanvas
            isPlaying={isPlaying}
            params={params}
            transform={transform}
            tool={tool}
            activeRegime={activeRegime}
            machScaleMax={machScaleMax}
            uploadedAsset={uploadedAsset}
            maskManager={maskManager}
            lbmSolver={lbmSolver}
            supersonicSolver={supersonicSolver}
            renderer={renderer}
            resetSignal={resetSignal}
            maskSyncSignal={maskSyncSignal}
            onMoveObstacle={handleMoveObstacle}
            onObstacleMaskMutated={handleObstacleMaskMutated}
            onTelemetryUpdate={setTelemetry}
            onProbeUpdate={setProbe}
          />

          <LegendBar
            visualization={params.visualization}
            machScaleMax={machScaleMax}
            probe={probe}
            tool={tool}
          />
        </main>
      </div>

      <MaskArchitectureModal
        open={archModalOpen}
        solidCells={telemetry.solidCells}
        totalCells={telemetry.totalCells}
        onClose={() => setArchModalOpen(false)}
      />

      <PhysicsLimitsModal
        open={physicsModalOpen}
        onClose={() => setPhysicsModalOpen(false)}
      />
    </div>
  );
}
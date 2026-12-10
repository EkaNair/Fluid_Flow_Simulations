import { useRef, type ChangeEvent } from 'react';
import {
  ChevronRight,
  Compass,
  Droplets,
  Eraser,
  Eye,
  Info,
  Layers,
  Move,
  Pencil,
  Shapes,
  Upload,
  Wind,
} from 'lucide-react';
import { FLUIDS, formatReynolds } from '../physics/constants';
import type {
  ActiveRegime,
  FluidId,
  InteractionTool,
  ObstaclePresetId,
  ObstacleTransform,
  RegimePreference,
  SimulationParams,
  TelemetryData,
  UploadedImageAsset,
  VisualizationMode,
} from '../types/simulation';

interface ControlSidebarProps {
  open: boolean;
  params: SimulationParams;
  transform: ObstacleTransform;
  tool: InteractionTool;
  telemetry: TelemetryData;
  uploadedAsset: UploadedImageAsset | null;
  uploadError: string | null;
  onUpdateParams: (patch: Partial<SimulationParams>) => void;
  onUpdateTransform: (patch: Partial<ObstacleTransform>) => void;
  onSelectFluid: (fluid: FluidId) => void;
  onSelectRegimePreference: (pref: RegimePreference) => void;
  onSelectPreset: (preset: ObstaclePresetId) => void;
  onSelectTool: (tool: InteractionTool) => void;
  onUploadImage: (file: File) => void;
  onOpenArchitectureModal: () => void;
  onApplyFlowPreset: (preset: 'laminar' | 'karman' | 'chaotic') => void;
  onOpenPhysicsModal: () => void;
}

export function ControlSidebar({
  open,
  params,
  transform,
  tool,
  telemetry,
  uploadedAsset,
  uploadError,
  onUpdateParams,
  onUpdateTransform,
  onSelectFluid,
  onSelectRegimePreference,
  onSelectPreset,
  onSelectTool,
  onUploadImage,
  onOpenArchitectureModal,
  onApplyFlowPreset,
  onOpenPhysicsModal,
}: ControlSidebarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fluid = FLUIDS[params.fluid];

  // Logarithmic slider mapping for viscosityMultiplier in [0.05 .. 40.0]
  // Left = low viscosity (high Re -> Turbulent), Right = high viscosity (low Re -> Laminar)
  const logMin = Math.log10(0.05);
  const logMax = Math.log10(400.0);
  const viscSliderVal = (Math.log10(params.viscosityMultiplier) - logMin) / (logMax - logMin);

  const handleViscositySlider = (raw01: number) => {
    const mult = Math.pow(10, logMin + raw01 * (logMax - logMin));
    onUpdateParams({ viscosityMultiplier: Number(mult.toFixed(3)) });
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onUploadImage(file);
    }
    e.target.value = '';
  };

  const activeRegime: ActiveRegime = telemetry.activeRegime;

  return (
    <aside className={`sidebar ${open ? '' : 'collapsed'}`} aria-label="Simulation Controls">
      {/* 1. Fluid & Flow Regime */}
      <section className="control-section">
        <div className="section-header">
          <span className="section-header-title">
            <Wind size={13} color="#38bdf8" />
            Fluid &amp; Flow Regime
          </span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#64748b' }}>
            c = {fluid.speedOfSound} m/s
          </span>
        </div>

        <div className="segmented-group cols-2">
          <button
            type="button"
            className={`seg-btn ${params.fluid === 'air' ? 'active' : ''}`}
            onClick={() => onSelectFluid('air')}
          >
            <Wind size={13} />
            Air
          </button>
          <button
            type="button"
            className={`seg-btn ${params.fluid === 'water' ? 'active' : ''}`}
            onClick={() => onSelectFluid('water')}
            title={FLUIDS.water.cavitationNote}
          >
            <Droplets size={13} />
            Water
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontFamily: 'var(--font-mono)',
            fontSize: '10px',
            color: '#64748b',
          }}
        >
          <span>ρ = {fluid.density} kg/m³</span>
          <span>ν = {fluid.kinematicViscosity.toExponential(1)} m²/s</span>
        </div>

        {params.fluid === 'water' && (
          <div className="inline-tooltip-card" role="note">
            <Info size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
            <span>
              Water is capped in the subsonic regime: speed of sound is ~1,480 m/s and high-velocity
              hydrodynamic cavitation precedes shock formation.
            </span>
          </div>
        )}

        {/* Speed / Mach Slider */}
        <div className="slider-row">
          <div className="slider-meta">
            <span className="slider-label">Flow Speed / Mach</span>
            <span className="slider-val">
              {params.speedMs >= 100
                ? Math.round(params.speedMs)
                : params.speedMs.toFixed(1)}{' '}
              m/s (M {telemetry.freestreamMach.toFixed(2)})
            </span>
          </div>
          <input
            type="range"
            className="lab-slider"
            min={params.fluid === 'air' ? 1 : 0.5}
            max={fluid.maxSpeedMs}
            step={params.fluid === 'air' ? 1 : 0.5}
            value={params.speedMs}
            onChange={(e) => {
              const nextSpeed = parseFloat(e.target.value);
              onUpdateParams({ speedMs: nextSpeed });
            }}
          />
          <div className="mini-pills">
            {params.fluid === 'air' ? (
              <>
                <button
                  type="button"
                  className="mini-pill"
                  onClick={() => onUpdateParams({ speedMs: 2, regimePreference: 'auto' })}
                >
                  2 m/s
                </button>
                <button
                  type="button"
                  className="mini-pill"
                  onClick={() => onUpdateParams({ speedMs: 28, regimePreference: 'auto' })}
                >
                  28 m/s
                </button>
                <button
                  type="button"
                  className="mini-pill"
                  onClick={() =>
                    onUpdateParams({ speedMs: Math.round(343 * 1.4), regimePreference: 'auto' })
                  }
                >
                  M 1.4
                </button>
                <button
                  type="button"
                  className="mini-pill"
                  onClick={() =>
                    onUpdateParams({ speedMs: Math.round(343 * 2.4), regimePreference: 'auto' })
                  }
                >
                  M 2.4
                </button>
                <button
                  type="button"
                  className="mini-pill"
                  onClick={() =>
                    onUpdateParams({ speedMs: Math.round(343 * 3.6), regimePreference: 'auto' })
                  }
                >
                  M 3.6
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="mini-pill"
                  onClick={() => onUpdateParams({ speedMs: 0.5 })}
                >
                  0.5 m/s
                </button>
                <button
                  type="button"
                  className="mini-pill"
                  onClick={() => onUpdateParams({ speedMs: 4 })}
                >
                  4 m/s
                </button>
                <button
                  type="button"
                  className="mini-pill"
                  onClick={() => onUpdateParams({ speedMs: 25 })}
                >
                  25 m/s
                </button>
              </>
            )}
          </div>
        </div>

        {/* Manual or Auto Solver Regime Toggle */}
        <div className="slider-row">
          <div className="slider-meta">
            <span className="slider-label">Solver Regime</span>
            <span className="slider-val" style={{ color: '#7dd3fc' }}>
              {activeRegime === 'supersonic' ? 'Shock (M > 1)' : 'LBM (Subsonic)'}
            </span>
          </div>
          <div className="segmented-group cols-3">
            <button
              type="button"
              className={`seg-btn ${params.regimePreference === 'auto' ? 'active' : ''}`}
              onClick={() => onSelectRegimePreference('auto')}
            >
              Auto
            </button>
            <button
              type="button"
              className={`seg-btn ${params.regimePreference === 'subsonic' ? 'active' : ''}`}
              onClick={() => onSelectRegimePreference('subsonic')}
            >
              Subsonic
            </button>
            <button
              type="button"
              className={`seg-btn ${params.regimePreference === 'supersonic' ? 'active' : ''}`}
              disabled={!fluid.supportsSupersonic}
              title={
                fluid.supportsSupersonic
                  ? 'Force Compressible Supersonic Shock Solver (Mach 1.1–4.0)'
                  : fluid.cavitationNote
              }
              onClick={() => onSelectRegimePreference('supersonic')}
            >
              Supersonic
            </button>
          </div>
        </div>

        {/* Laminar-to-Turbulent Viscosity / Reynolds Multiplier */}
        <div className="slider-row">
          <div className="slider-meta">
            <span className="slider-label">Viscosity (Re Control)</span>
            <span className="slider-val">
              {params.viscosityMultiplier.toFixed(2)}× (Re {formatReynolds(telemetry.reynolds)})
            </span>
          </div>
          <input
            type="range"
            className="lab-slider"
            min={0}
            max={1}
            step={0.005}
            value={viscSliderVal}
            onChange={(e) => handleViscositySlider(parseFloat(e.target.value))}
          />
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '10px',
              color: '#64748b',
            }}
          >
            <span>2D Chaotic (Low ν)</span>
            <span>Laminar (High ν)</span>
          </div>
          <div className="mini-pills">
            <button
              type="button"
              className="mini-pill"
              onClick={() => onApplyFlowPreset('laminar')}
            >
              Laminar
            </button>
            <button
              type="button"
              className="mini-pill"
              title="Cylinder at M = 0.05, Re = 150 (textbook alternating vortex street)"
              onClick={() => onApplyFlowPreset('karman')}
            >
              Kármán Street
            </button>
            <button
              type="button"
              className="mini-pill"
              onClick={() => onApplyFlowPreset('chaotic')}
            >
              High-Re Chaotic
            </button>
          </div>
        </div>
      </section>

      {/* 2. Flow Source Geometry */}
      <section className="control-section">
        <div className="section-header">
          <span className="section-header-title">
            <Compass size={13} color="#38bdf8" />
            Flow Source Geometry
          </span>
        </div>

        <div className="slider-row">
          <div className="slider-meta">
            <span className="slider-label">Nozzle Width / Aperture</span>
            <span className="slider-val">{Math.round(params.nozzleWidthFrac * 100)}%</span>
          </div>
          <input
            type="range"
            className="lab-slider"
            min={0.15}
            max={1.0}
            step={0.01}
            value={params.nozzleWidthFrac}
            onChange={(e) => onUpdateParams({ nozzleWidthFrac: parseFloat(e.target.value) })}
          />
        </div>

        <div className="slider-row">
          <div className="slider-meta">
            <span className="slider-label">Vertical Offset</span>
            <span className="slider-val">
              {params.nozzleOffsetFrac >= 0 ? '+' : ''}
              {Math.round(params.nozzleOffsetFrac * 100)}%
            </span>
          </div>
          <input
            type="range"
            className="lab-slider"
            min={-0.4}
            max={0.4}
            step={0.01}
            value={params.nozzleOffsetFrac}
            onChange={(e) => onUpdateParams({ nozzleOffsetFrac: parseFloat(e.target.value) })}
          />
        </div>

        <div className="slider-row">
          <div className="slider-meta">
            <span className="slider-label">Impact Angle</span>
            <span className="slider-val">
              {params.impactAngleDeg > 0 ? '+' : ''}
              {params.impactAngleDeg}°
            </span>
          </div>
          <input
            type="range"
            className="lab-slider"
            min={-30}
            max={30}
            step={1}
            value={params.impactAngleDeg}
            onChange={(e) => onUpdateParams({ impactAngleDeg: parseFloat(e.target.value) })}
          />
          <div className="mini-pills">
            {[-20, 0, 20].map((deg) => (
              <button
                key={deg}
                type="button"
                className="mini-pill"
                onClick={() => onUpdateParams({ impactAngleDeg: deg })}
              >
                {deg > 0 ? `+${deg}°` : `${deg}°`}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* 3. Obstacle Geometry & Custom Image Upload */}
      <section className="control-section">
        <div className="section-header">
          <span className="section-header-title">
            <Shapes size={13} color="#38bdf8" />
            Obstacles &amp; CAD Mask
          </span>
        </div>

        {/* Interactive Canvas Tool */}
        <div className="segmented-group cols-3">
          <button
            type="button"
            className={`seg-btn ${tool === 'move' ? 'active' : ''}`}
            onClick={() => onSelectTool('move')}
          >
            <Move size={12} />
            Move
          </button>
          <button
            type="button"
            className={`seg-btn ${tool === 'draw' ? 'active' : ''}`}
            onClick={() => onSelectTool('draw')}
          >
            <Pencil size={12} />
            Draw
          </button>
          <button
            type="button"
            className={`seg-btn ${tool === 'erase' ? 'active' : ''}`}
            onClick={() => onSelectTool('erase')}
          >
            <Eraser size={12} />
            Erase
          </button>
        </div>

        {(tool === 'draw' || tool === 'erase') && (
          <div className="slider-row">
            <div className="slider-meta">
              <span className="slider-label">Brush Radius</span>
              <span className="slider-val">{transform.brushRadiusPx} cells</span>
            </div>
            <input
              type="range"
              className="lab-slider"
              min={2}
              max={14}
              step={1}
              value={transform.brushRadiusPx}
              onChange={(e) => onUpdateTransform({ brushRadiusPx: parseInt(e.target.value, 10) })}
            />
          </div>
        )}

        {/* Built-in Presets */}
        <div className="segmented-group cols-2">
          <button
            type="button"
            className={`seg-btn ${transform.preset === 'cylinder' ? 'active' : ''}`}
            onClick={() => onSelectPreset('cylinder')}
          >
            Cylinder
          </button>
          <button
            type="button"
            className={`seg-btn ${transform.preset === 'naca2412' ? 'active' : ''}`}
            onClick={() => onSelectPreset('naca2412')}
          >
            NACA 2412
          </button>
          <button
            type="button"
            className={`seg-btn ${transform.preset === 'wedge' ? 'active' : ''}`}
            onClick={() => onSelectPreset('wedge')}
          >
            Supersonic Wedge
          </button>
          <button
            type="button"
            className={`seg-btn ${transform.preset === 'plate' ? 'active' : ''}`}
            onClick={() => onSelectPreset('plate')}
          >
            Flat Plate
          </button>
        </div>

        {/* Custom Image Upload */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/svg+xml,.png,.jpg,.jpeg,.svg"
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />
        <button
          type="button"
          className="upload-box"
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload size={13} />
          {uploadedAsset ? `Image: ${uploadedAsset.name}` : 'Upload Custom Image (PNG, JPG, SVG)'}
        </button>

        {uploadError && (
          <span style={{ fontSize: '11px', color: '#fda4af' }}>{uploadError}</span>
        )}

        {/* Transform Sliders (active for presets & custom uploaded images) */}
        {transform.preset !== 'freehand' && (
          <>
            <div className="slider-row">
              <div className="slider-meta">
                <span className="slider-label">Scale</span>
                <span className="slider-val">{transform.scale.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                className="lab-slider"
                min={0.35}
                max={2.2}
                step={0.05}
                value={transform.scale}
                onChange={(e) => onUpdateTransform({ scale: parseFloat(e.target.value) })}
              />
            </div>

            <div className="slider-row">
              <div className="slider-meta">
                <span className="slider-label">Rotation / AoA</span>
                <span className="slider-val">{transform.rotationDeg}°</span>
              </div>
              <input
                type="range"
                className="lab-slider"
                min={-180}
                max={180}
                step={1}
                value={transform.rotationDeg}
                onChange={(e) => onUpdateTransform({ rotationDeg: parseInt(e.target.value, 10) })}
              />
              <div className="mini-pills">
                {[-15, 0, 15, 90].map((deg) => (
                  <button
                    key={deg}
                    type="button"
                    className="mini-pill"
                    onClick={() => onUpdateTransform({ rotationDeg: deg })}
                  >
                    {deg > 0 ? `+${deg}°` : `${deg}°`}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {/* Image Mask Controls when custom image is active */}
        {transform.preset === 'custom_image' && uploadedAsset && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              padding: '8px',
              borderRadius: '6px',
              background: 'rgba(15, 23, 42, 0.65)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div className="slider-row">
              <div className="slider-meta">
                <span className="slider-label">
                  {uploadedAsset.hasAlpha ? 'Alpha Cutoff' : 'Luminance Cutoff'}
                </span>
                <span className="slider-val">{transform.imageThreshold}</span>
              </div>
              <input
                type="range"
                className="lab-slider"
                min={5}
                max={250}
                step={1}
                value={transform.imageThreshold}
                onChange={(e) =>
                  onUpdateTransform({ imageThreshold: parseInt(e.target.value, 10) })
                }
              />
            </div>

            <button
              type="button"
              className={`toggle-chip ${transform.imageInvert ? 'active' : ''}`}
              onClick={() => onUpdateTransform({ imageInvert: !transform.imageInvert })}
            >
              <span>Invert Mask</span>
              <span className="toggle-dot" />
            </button>
          </div>
        )}

        <button type="button" className="cad-arch-btn" onClick={onOpenArchitectureModal}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Layers size={13} />
            2D Mask Architecture
          </span>
          <ChevronRight size={14} />
        </button>
        <button type="button" className="cad-arch-btn" onClick={onOpenPhysicsModal}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Info size={13} />
            Physics &amp; Limits
          </span>
          <ChevronRight size={14} />
        </button>
      </section>

      {/* 4. Visualization & Overlays */}
      <section className="control-section">
        <div className="section-header">
          <span className="section-header-title">
            <Eye size={13} color="#38bdf8" />
            Visualization &amp; Overlays
          </span>
        </div>

        <div className="segmented-group cols-2">
          {(
            [
              ['mach', 'Mach'],
              ['vorticity', 'Vorticity'],
              ['divergence', 'Divergence'],
              ['aftermath', 'Aftermath'],
            ] as Array<[VisualizationMode, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`seg-btn ${params.visualization === id ? 'active' : ''}`}
              onClick={() => onUpdateParams({ visualization: id })}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="toggle-list">
          <button
            type="button"
            className={`toggle-chip ${params.showParticles ? 'active' : ''}`}
            onClick={() => onUpdateParams({ showParticles: !params.showParticles })}
          >
            <span>Tracers</span>
            <span className="toggle-dot" />
          </button>

          <button
            type="button"
            className={`toggle-chip ${params.showStreamlines ? 'active' : ''}`}
            onClick={() => onUpdateParams({ showStreamlines: !params.showStreamlines })}
          >
            <span>Streamlines</span>
            <span className="toggle-dot" />
          </button>

          <button
            type="button"
            className={`toggle-chip ${params.showVelocityArrows ? 'active' : ''}`}
            onClick={() => onUpdateParams({ showVelocityArrows: !params.showVelocityArrows })}
          >
            <span>Arrows</span>
            <span className="toggle-dot" />
          </button>

          <button
            type="button"
            className={`toggle-chip ${params.showShockwaves ? 'active' : ''}`}
            disabled={activeRegime !== 'supersonic'}
            style={{ opacity: activeRegime === 'supersonic' ? 1 : 0.45 }}
            onClick={() => onUpdateParams({ showShockwaves: !params.showShockwaves })}
          >
            <span>Shockwaves</span>
            <span className="toggle-dot" />
          </button>
        </div>
      </section>
    </aside>
  );
}

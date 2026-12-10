export type FluidId = 'air' | 'water';

export interface FluidProperties {
  id: FluidId;
  name: string;
  density: number; // kg/m^3
  kinematicViscosity: number; // m^2/s
  speedOfSound: number; // m/s
  gamma: number; // heat capacity ratio (effective for compressible regime)
  maxSpeedMs: number;
  supportsSupersonic: boolean;
  cavitationNote?: string;
}

export type RegimePreference = 'auto' | 'subsonic' | 'supersonic';
export type ActiveRegime = 'subsonic' | 'supersonic';
export type FlowStateBadge = 'Laminar' | 'Transitional' | '2D Chaotic' | 'Supersonic';

export type VisualizationMode = 'mach' | 'vorticity' | 'divergence' | 'aftermath';

export type ObstaclePresetId =
  | 'cylinder'
  | 'naca2412'
  | 'wedge'
  | 'plate'
  | 'custom_image'
  | 'freehand';

export type InteractionTool = 'move' | 'draw' | 'erase';

export interface SimulationParams {
  fluid: FluidId;
  speedMs: number;
  viscosityMultiplier: number; // scales effective viscosity (lower -> higher Re -> 2D chaotic)
  regimePreference: RegimePreference;
  nozzleWidthFrac: number; // 0.15 .. 1.0
  nozzleOffsetFrac: number; // -0.4 .. +0.4
  impactAngleDeg: number; // -30 .. +30
  visualization: VisualizationMode;
  showParticles: boolean;
  showStreamlines: boolean;
  showVelocityArrows: boolean;
  showShockwaves: boolean;
}

export interface ObstacleTransform {
  preset: ObstaclePresetId;
  cxNorm: number; // 0..1 across tunnel width
  cyNorm: number; // 0..1 across tunnel height
  scale: number; // 0.3..2.5
  rotationDeg: number; // -180..180
  imageThreshold: number; // 0..255
  imageInvert: boolean;
  brushRadiusPx: number; // brush radius in LBM lattice units (scaled for display)
}

export interface UploadedImageAsset {
  name: string;
  width: number;
  height: number;
  sourceImage: HTMLImageElement;
  cutoutCanvas: HTMLCanvasElement;
  hasAlpha: boolean;
}

export interface TelemetryData {
  reynolds: number;
  freestreamMach: number;
  activeRegime: ActiveRegime;
  flowState: FlowStateBadge;
  fps: number;
  lbmTau: number;
  lbmU0: number;
  watchdogResets: number;
  stepCount: number;
  solidCells: number;
  totalCells: number;
  machConeAngleDeg: number | null;
}

export interface ProbeReading {
  active: boolean;
  normX: number;
  normY: number;
  clientX: number;
  clientY: number;
  speedMs: number;
  mach: number;
  vorticity: number; // physical 1/s estimate
  divergence: number; // physical 1/s estimate (dux/dx + duy/dy)
  isSolid: boolean;
  uxNorm: number;
  uyNorm: number;
}

export interface ShockCurve {
  type: 'bow' | 'oblique' | 'expansion' | 'mach_cone' | 'tail_shock';
  points: Array<{ x: number; y: number }>; // normalized [0..1, 0..1] domain coords
  machAngleDeg?: number;
  label?: string;
  strength: number; // 0..1
}
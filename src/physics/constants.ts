import type { FluidId, FluidProperties } from '../types/simulation';

export const LBM_NX = 240;
export const LBM_NY = 100;

// High-resolution supersonic grid (2.4:1 aspect matching 240x100)
export const SUPERSONIC_NX = 480;
export const SUPERSONIC_NY = 200;

// High-resolution freehand obstacle surface canvas
export const FREEHAND_W = 960;
export const FREEHAND_H = 400;

// Characteristic physical wind-tunnel test-section scale (meters)
// A 2.5 cm test model inside a wind tunnel gives textbook Laminar/Karman/Turbulent transitions
// right across standard lab speeds and viscosity multipliers.
export const TUNNEL_HEIGHT_METERS = 0.25;
export const OBSTACLE_CHAR_LENGTH_METERS = 0.025;

// Strict LBM stability bounds required by physics engine
export const LBM_MAX_U0 = 0.14;
export const LBM_MIN_U0 = 0.02;
export const LBM_MIN_TAU = 0.53;
export const LBM_MAX_TAU = 1.65;

export const FLUIDS: Record<FluidId, FluidProperties> = {
  air: {
    id: 'air',
    name: 'Air (STP)',
    density: 1.225,
    kinematicViscosity: 1.5e-5,
    speedOfSound: 343,
    gamma: 1.4,
    maxSpeedMs: 343 * 4.0, // Mach 4.0 = 1,372 m/s
    supportsSupersonic: true,
  },
  water: {
    id: 'water',
    name: 'Water (20°C)',
    density: 998,
    kinematicViscosity: 1.0e-6,
    speedOfSound: 1480,
    gamma: 7.0,
    maxSpeedMs: 120, // Capped well below cavitation / supersonic regime in wind/water tunnel
    supportsSupersonic: false,
    cavitationNote:
      "Water remains capped in the subsonic regime: its speed of sound is ~1,480 m/s, and extreme high-speed flows trigger severe hydrodynamic cavitation (vapor bubble collapse) before supersonic shock regimes can stabilize.",
  },
};

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function formatReynolds(re: number): string {
  if (!Number.isFinite(re) || re <= 0) return '0';
  if (re < 1000) return Math.round(re).toString();
  if (re < 10000) return Math.round(re).toLocaleString('en-US');
  const exp = Math.floor(Math.log10(re));
  const mantissa = re / Math.pow(10, exp);
  return `${mantissa.toFixed(2)}×10^${exp}`;
}

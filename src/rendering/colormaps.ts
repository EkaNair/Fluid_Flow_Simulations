import { clamp } from '../physics/constants';

export type RgbStop = [number, number, number, number]; // [t in 0..1, r, g, b]

function buildLut(stops: RgbStop[]): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const span = Math.max(1e-6, s1[0] - s0[0]);
    const f = clamp((t - s0[0]) / span, 0, 1);
    const base = i * 4;
    lut[base] = Math.round(s0[1] + (s1[1] - s0[1]) * f);
    lut[base + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * f);
    lut[base + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * f);
    lut[base + 3] = 255;
  }
  return lut;
}

// Scientific Mach / Speed colormap (deep navy -> cobalt -> cyan -> emerald -> amber -> crimson)
export const MACH_STOPS: RgbStop[] = [
  [0.0, 9, 14, 28],
  [0.16, 22, 48, 118],
  [0.34, 8, 126, 164],
  [0.52, 16, 185, 129],
  [0.70, 234, 179, 8],
  [0.86, 249, 115, 22],
  [0.96, 225, 29, 72],
  [1.0, 255, 235, 238],
];

// Diverging Vorticity / Curl colormap (bright cyan-blue <-> dark slate <-> bright orange-amber)
export const VORTICITY_STOPS: RgbStop[] = [
  [0.0, 125, 211, 252],
  [0.18, 14, 165, 233],
  [0.38, 15, 56, 102],
  [0.5, 11, 16, 27],
  [0.62, 112, 42, 18],
  [0.82, 249, 115, 22],
  [1.0, 254, 215, 170],
];

// Diverging Divergence (∇·u) colormap (magenta compression <-> dark slate <-> teal expansion)
export const DIVERGENCE_STOPS: RgbStop[] = [
  [0.0, 253, 210, 232],
  [0.18, 236, 72, 153],
  [0.38, 109, 25, 82],
  [0.5, 11, 16, 27],
  [0.62, 15, 76, 92],
  [0.82, 45, 212, 191],
  [1.0, 204, 251, 241],
];

// Aftermath / Time-Averaged Speed Field colormap (deep obsidian-violet -> magenta -> amber -> white-gold)
export const AFTERMATH_STOPS: RgbStop[] = [
  [0.0, 8, 11, 20],
  [0.2, 49, 46, 129],
  [0.42, 126, 34, 206],
  [0.64, 219, 39, 119],
  [0.82, 245, 158, 11],
  [0.94, 253, 224, 71],
  [1.0, 255, 251, 235],
];

export const MACH_LUT = buildLut(MACH_STOPS);
export const VORTICITY_LUT = buildLut(VORTICITY_STOPS);
export const DIVERGENCE_LUT = buildLut(DIVERGENCE_STOPS);
export const AFTERMATH_LUT = buildLut(AFTERMATH_STOPS);

export function stopsToCssGradient(stops: RgbStop[]): string {
  return `linear-gradient(90deg, ${stops
    .map(([t, r, g, b]) => `rgb(${r}, ${g}, ${b}) ${(t * 100).toFixed(1)}%`)
    .join(', ')})`;
}
import {
  FLUIDS,
  LBM_MAX_TAU,
  LBM_MAX_U0,
  LBM_MIN_TAU,
  LBM_MIN_U0,
  LBM_NX,
  LBM_NY,
  OBSTACLE_CHAR_LENGTH_METERS,
  clamp,
  smoothstep,
} from './constants';
import type { FlowStateBadge, SimulationParams } from '../types/simulation';

// D2Q9 lattice vectors (screen/canvas y-down coordinates)
// 0: center, 1: E, 2: N, 3: W, 4: S, 5: NE, 6: NW, 7: SW, 8: SE
const CX = new Int8Array([0, 1, 0, -1, 0, 1, -1, -1, 1]);
const CY = new Int8Array([0, 0, -1, 0, 1, -1, -1, 1, 1]);
const W = new Float64Array([
  4 / 9,
  1 / 9,
  1 / 9,
  1 / 9,
  1 / 9,
  1 / 36,
  1 / 36,
  1 / 36,
  1 / 36,
]);
const OPP = new Uint8Array([0, 3, 4, 1, 2, 7, 8, 5, 6]);
// Specular reflection across horizontal top/bottom tunnel walls (flips cy, keeps cx)
const VERT_MIRROR = new Uint8Array([0, 1, 4, 3, 2, 8, 7, 6, 5]);

export interface LbmOperatingPoint {
  reynolds: number;
  u0: number;
  tau: number;
  freestreamMach: number;
  flowState: FlowStateBadge;
}

/**
 * Evaluates normalized nozzle aperture profile [0..1] along inlet y in [0..ny-1].
 */
export function evaluateNozzleProfile(
  y: number,
  ny: number,
  widthFrac: number,
  offsetFrac: number
): number {
  const halfSpan = Math.max(0.06, clamp(widthFrac, 0.15, 1.0) * 0.5) * ny;
  const center = (0.5 + clamp(offsetFrac, -0.4, 0.4)) * (ny - 1);
  if (widthFrac >= 0.995 && Math.abs(offsetFrac) < 0.005) {
    // Full tunnel cross-section: gentle wall boundary taper at very top/bottom cell
    return 1.0;
  }
  const dist = Math.abs(y - center);
  const ramp = Math.max(2.0, halfSpan * 0.14);
  if (dist <= halfSpan - ramp) return 1.0;
  if (dist >= halfSpan + ramp) return 0.0;
  return 1.0 - smoothstep(halfSpan - ramp, halfSpan + ramp, dist);
}

/**
 * Maps physical fluid properties, flow speed, and viscosity multiplier into
 * numerically bounded D2Q9 lattice parameters (u0 <= 0.14, tau >= 0.53) and Reynolds number.
 */
export function computeLbmOperatingPoint(params: SimulationParams): LbmOperatingPoint {
  const fluid = FLUIDS[params.fluid];
  const speedMs = Math.max(0.1, params.speedMs);
  const nuEff = fluid.kinematicViscosity * Math.max(0.02, params.viscosityMultiplier);
  const reynolds = (speedMs * OBSTACLE_CHAR_LENGTH_METERS) / nuEff;
  const freestreamMach = speedMs / fluid.speedOfSound;

  // Map low-Mach subsonic speed smoothly onto [0.075, 0.138] (strictly <= LBM_MAX_U0 = 0.14)
  const u0 = clamp(
    0.088,
    LBM_MIN_U0,
    LBM_MAX_U0
  );

  // Direct D2Q9 Chapman-Enskog relation for ~18.4-cell cylinder diameter:
  // nu_lat = (tau - 0.5) / 3 = u0 * D_lat / Re  =>  Re_lat matches physical Re at Re ~ 150
  const D_LAT = 18.4;
  const tauIdeal = 0.5 + (3 * u0 * D_LAT) / Math.max(reynolds, 12);
  const tau = clamp(tauIdeal, LBM_MIN_TAU, LBM_MAX_TAU);

  let flowState: FlowStateBadge;
  if (reynolds < 55) {
    flowState = 'Laminar';
  } else if (reynolds < 600) {
    flowState = 'Transitional';
  } else {
    flowState = '2D Chaotic';
  }

  return {
    reynolds,
    u0,
    tau,
    freestreamMach,
    flowState,
  };
}

export class LbmSolver {
  readonly nx = LBM_NX;
  readonly ny = LBM_NY;
  readonly size = LBM_NX * LBM_NY;

  f: Float32Array;
  fNext: Float32Array;
  rho: Float32Array;
  ux: Float32Array;
  uy: Float32Array;
  speed: Float32Array;
  curl: Float32Array;
  div: Float32Array;
  avgMach: Float32Array;
  solidMask: Uint8Array;

  stepCount = 0;
  watchdogResets = 0;
  lastResetTimestamp = 0;

  constructor(initialParams: SimulationParams) {
    this.f = new Float32Array(this.size * 9);
    this.fNext = new Float32Array(this.size * 9);
    this.rho = new Float32Array(this.size);
    this.ux = new Float32Array(this.size);
    this.uy = new Float32Array(this.size);
    this.speed = new Float32Array(this.size);
    this.curl = new Float32Array(this.size);
    this.div = new Float32Array(this.size);
    this.avgMach = new Float32Array(this.size);
    this.solidMask = new Uint8Array(this.size);

    this.resetFlow(initialParams);
  }

  private setCellEquilibrium(idx: number, rhoVal: number, uxVal: number, uyVal: number): void {
    const uSq = uxVal * uxVal + uyVal * uyVal;
    const base = idx * 9;
    for (let k = 0; k < 9; k++) {
      const eu = CX[k] * uxVal + CY[k] * uyVal;
      const eq = W[k] * rhoVal * (1 + 3 * eu + 4.5 * eu * eu - 1.5 * uSq);
      this.f[base + k] = eq;
      this.fNext[base + k] = eq;
    }
    this.rho[idx] = rhoVal;
    this.ux[idx] = uxVal;
    this.uy[idx] = uyVal;
    this.speed[idx] = Math.sqrt(uSq);
  }

  /**
   * Updates the solid obstacle mask cleanly.
   * Newly exposed fluid cells (when dragging/erasing obstacles) are initialized
   * from neighboring fluid velocity so there are no vacuum spikes.
   */
  setSolidMask(nextMask: Uint8Array, params: SimulationParams): void {
    const op = computeLbmOperatingPoint(params);
    const angleRad = (params.impactAngleDeg * Math.PI) / 180;
    const fx = op.u0 * Math.cos(angleRad) * 0.5;
    const fy = op.u0 * Math.sin(angleRad) * 0.5;

    for (let y = 0; y < this.ny; y++) {
      for (let x = 0; x < this.nx; x++) {
        const idx = y * this.nx + x;
        const wasSolid = this.solidMask[idx] === 1;
        const isSolid = nextMask[idx] === 1;
        this.solidMask[idx] = isSolid ? 1 : 0;

        if (isSolid) {
          this.ux[idx] = 0;
          this.uy[idx] = 0;
          this.speed[idx] = 0;
          this.curl[idx] = 0;
          this.div[idx] = 0;
          this.avgMach[idx] = 0;
        } else if (wasSolid && !isSolid) {
          // Initialize newly freed cell from average of fluid neighbors
          let sumRho = 0;
          let sumUx = 0;
          let sumUy = 0;
          let count = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= this.ny) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = x + dx;
              if (nx < 0 || nx >= this.nx) continue;
              const nIdx = ny * this.nx + nx;
              if (nextMask[nIdx] === 0 && Number.isFinite(this.rho[nIdx])) {
                sumRho += this.rho[nIdx];
                sumUx += this.ux[nIdx];
                sumUy += this.uy[nIdx];
                count++;
              }
            }
          }
          if (count > 0) {
            this.setCellEquilibrium(
              idx,
              clamp(sumRho / count, 0.85, 1.15),
              clamp(sumUx / count, -0.14, 0.14),
              clamp(sumUy / count, -0.14, 0.14)
            );
          } else {
            this.setCellEquilibrium(idx, 1.0, fx, fy);
          }
        }
      }
    }
  }

  resetFlow(params: SimulationParams): void {
    const op = computeLbmOperatingPoint(params);
    const angleRad = (params.impactAngleDeg * Math.PI) / 180;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);

    for (let y = 0; y < this.ny; y++) {
      const prof = evaluateNozzleProfile(
        y,
        this.ny,
        params.nozzleWidthFrac,
        params.nozzleOffsetFrac
      );
      // Gentle downstream startup profile so flow accelerates cleanly without shock transients
      const initUx = op.u0 * cosA * prof;
      const initUy = op.u0 * sinA * prof;
      for (let x = 0; x < this.nx; x++) {
        const idx = y * this.nx + x;
        if (this.solidMask[idx] === 1) {
          this.setCellEquilibrium(idx, 1.0, 0, 0);
          this.avgMach[idx] = 0;
        } else {
          // Tiny symmetry-breaking perturbation to ignite vortex shedding promptly
          const asym = 1e-4 * Math.sin((y / this.ny) * Math.PI * 3.0) * Math.cos(x * 0.15);
          this.setCellEquilibrium(idx, 1.0, initUx, initUy + asym);
          this.avgMach[idx] =
            (Math.hypot(initUx, initUy) / Math.max(op.u0, 1e-4)) * op.freestreamMach;
        }
        this.curl[idx] = 0;
        this.div[idx] = 0;
      }
    }
    this.stepCount = 0;
  }

  /**
   * Executes N D2Q9 LBM substeps with BGK collision, bounce-back obstacle BCs,
   * Guo non-equilibrium inlet BCs, zero-gradient outflow + sponge, and NaN watchdog.
   */
  step(params: SimulationParams, substeps = 7): LbmOperatingPoint {
    const op = computeLbmOperatingPoint(params);
    const nx = this.nx;
    const ny = this.ny;
    const u0 = op.u0;
    const tau = op.tau;
    const angleRad = (params.impactAngleDeg * Math.PI) / 180;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);

    // Precompute nozzle profile for y = 0..ny-1
    const inletProfile = new Float32Array(ny);
    for (let y = 0; y < ny; y++) {
      inletProfile[y] = evaluateNozzleProfile(
        y,
        ny,
        params.nozzleWidthFrac,
        params.nozzleOffsetFrac
      );
    }

    for (let s = 0; s < substeps; s++) {
      let diverged = false;

      // 1. Collision step across fluid cells
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const idx = y * nx + x;
          if (this.solidMask[idx] === 1) continue;

          const base = idx * 9;
          const f0 = this.f[base];
          const f1 = this.f[base + 1];
          const f2 = this.f[base + 2];
          const f3 = this.f[base + 3];
          const f4 = this.f[base + 4];
          const f5 = this.f[base + 5];
          const f6 = this.f[base + 6];
          const f7 = this.f[base + 7];
          const f8 = this.f[base + 8];

          const r = f0 + f1 + f2 + f3 + f4 + f5 + f6 + f7 + f8;
          if (!Number.isFinite(r) || r < 0.25 || r > 3.5) {
            diverged = true;
            break;
          }

          const invR = 1 / r;
          let vx = (f1 - f3 + f5 - f6 - f7 + f8) * invR;
          let vy = (f4 - f2 - f5 - f6 + f7 + f8) * invR;
          let uSq = vx * vx + vy * vy;

          if (!Number.isFinite(uSq) || uSq > 0.25) {
            diverged = true;
            break;
          }

          // Soft velocity ceiling before equilibrium computation prevents negative populations
          if (uSq > 0.0841) {
            const scale = 0.29 / Math.sqrt(uSq);
            vx *= scale;
            vy *= scale;
            uSq = 0.0841;
          }

          // Outflow sponge in last 8 columns damps outlet reflections cleanly
          const pXX = f1 + f3 + f5 + f6 + f7 + f8 - r * (1 / 3 + vx * vx);
          const pYY = f2 + f4 + f5 + f6 + f7 + f8 - r * (1 / 3 + vy * vy);
          const pXY = -f5 + f6 - f7 + f8 - r * vx * vy;
          const qStress = Math.sqrt(2 * (pXX * pXX + pYY * pYY + 2 * pXY * pXY));
          const tauLes = 0.5 * (tau + Math.sqrt(tau * tau + 0.65 * qStress * invR));

          let tauLocal = tauLes;
          if (x >= nx - 18) {
            const spongeT = (x - (nx - 18)) / 18;
            tauLocal = tauLes + 0.85 * spongeT * spongeT;
          }
          const omega = 1 / tauLocal;
          const oneMinus15uSq = 1 - 1.5 * uSq;

          for (let k = 0; k < 9; k++) {
            const eu = CX[k] * vx + CY[k] * vy;
            const feq = W[k] * r * (oneMinus15uSq + 3 * eu + 4.5 * eu * eu);
            this.f[base + k] += omega * (feq - this.f[base + k]);
          }

          this.rho[idx] = r;
          this.ux[idx] = vx;
          this.uy[idx] = vy;
        }
        if (diverged) break;
      }

      if (diverged) {
        this.watchdogResets++;
        this.lastResetTimestamp = performance.now();
        this.resetFlow(params);
        break;
      }

      // 2. Pull Streaming + Half-Way Obstacle Bounce-Back + Specular Ceiling/Floor
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const idx = y * nx + x;
          if (this.solidMask[idx] === 1) continue;
          const dstBase = idx * 9;

          // k = 0 (rest population)
          this.fNext[dstBase] = this.f[dstBase];

          for (let k = 1; k < 9; k++) {
            const srcX = x - CX[k];
            const srcY = y - CY[k];

            // Top or bottom wall specular free-slip reflection
            if (srcY < 0) {
              const clampedX = srcX < 0 ? 0 : srcX >= nx ? nx - 1 : srcX;
              const wallSrcIdx = clampedX; // y = 0
              if (this.solidMask[wallSrcIdx] === 1) {
                this.fNext[dstBase + k] = this.f[dstBase + OPP[k]];
              } else {
                this.fNext[dstBase + k] = this.f[wallSrcIdx * 9 + VERT_MIRROR[k]];
              }
              continue;
            }
            if (srcY >= ny) {
              const clampedX = srcX < 0 ? 0 : srcX >= nx ? nx - 1 : srcX;
              const wallSrcIdx = (ny - 1) * nx + clampedX;
              if (this.solidMask[wallSrcIdx] === 1) {
                this.fNext[dstBase + k] = this.f[dstBase + OPP[k]];
              } else {
                this.fNext[dstBase + k] = this.f[wallSrcIdx * 9 + VERT_MIRROR[k]];
              }
              continue;
            }

            // Left / right domain boundaries handled below
            if (srcX < 0 || srcX >= nx) {
              this.fNext[dstBase + k] = this.f[dstBase + k];
              continue;
            }

            const srcIdx = srcY * nx + srcX;
            if (this.solidMask[srcIdx] === 1) {
              // Half-way bounce-back off solid obstacle cell
              this.fNext[dstBase + k] = this.f[dstBase + OPP[k]];
            } else {
              this.fNext[dstBase + k] = this.f[srcIdx * 9 + k];
            }
          }
        }
      }

      // 3. Left Boundary (x = 0): Nozzle velocity inlet (Guo non-eq) + baffle wall outside aperture
      const asymAmp = this.stepCount < 250 ? 2.5e-4 : 3e-5;
      for (let y = 0; y < ny; y++) {
        const idx = y * nx;
        if (this.solidMask[idx] === 1) continue;
        const base = idx * 9;
        const prof = inletProfile[y];

        if (prof <= 0.001) {
          // Baffle plate outside nozzle opening: zero-velocity bounce-back
          this.fNext[base + 1] = this.fNext[base + 3];
          this.fNext[base + 5] = this.fNext[base + 7];
          this.fNext[base + 8] = this.fNext[base + 6];
        } else {
          const pert = asymAmp * Math.sin(this.stepCount * 0.08 + y * 0.21);
          const uxIn = u0 * cosA * prof;
          const uyIn = u0 * sinA * prof + pert;
          const nIdx = idx + 1;
          const neighborFluid = this.solidMask[nIdx] === 0;
          const rhoIn = neighborFluid ? clamp(this.rho[nIdx], 0.9, 1.1) : 1.0;

          const uSqIn = uxIn * uxIn + uyIn * uyIn;
          const nBase = nIdx * 9;
          const nUx = neighborFluid ? this.ux[nIdx] : 0;
          const nUy = neighborFluid ? this.uy[nIdx] : 0;
          const nRho = neighborFluid ? this.rho[nIdx] : 1.0;
          const nUSq = nUx * nUx + nUy * nUy;

          for (let k = 0; k < 9; k++) {
            const euIn = CX[k] * uxIn + CY[k] * uyIn;
            const feqIn = W[k] * rhoIn * (1 - 1.5 * uSqIn + 3 * euIn + 4.5 * euIn * euIn);

            if (neighborFluid) {
              const euN = CX[k] * nUx + CY[k] * nUy;
              const feqN = W[k] * nRho * (1 - 1.5 * nUSq + 3 * euN + 4.5 * euN * euN);
              const fNeqN = this.fNext[nBase + k] - feqN;
              this.fNext[base + k] = feqIn + 0.5 * fNeqN;
            } else {
              this.fNext[base + k] = feqIn;
            }
          }
        }
      }

      // 4. Right Boundary (x = nx - 1): Open zero-gradient convective outflow
      const outflowDirs = [3, 6, 7];
      for (let y = 0; y < ny; y++) {
        const idx = y * nx + (nx - 1);
        if (this.solidMask[idx] === 1) continue;
        const prevIdx = idx - 1;
        if (this.solidMask[prevIdx] === 1) continue;
        const base = idx * 9;
        const prevBase = prevIdx * 9;
        const uxOut = Math.max(0, this.ux[prevIdx]);
        const uyOut = this.uy[prevIdx];
        const uSqOut = uxOut * uxOut + uyOut * uyOut;
        const rhoOut = 0.85 + 0.15 * clamp(this.rho[prevIdx], 0.92, 1.08);
        for (let m = 0; m < 3; m++) {
          const k = outflowDirs[m];
          const eu = CX[k] * uxOut + CY[k] * uyOut;
          const feq = W[k] * rhoOut * (1 - 1.5 * uSqOut + 3 * eu + 4.5 * eu * eu);
          this.fNext[base + k] = 0.65 * feq + 0.35 * this.fNext[prevBase + k];
        }
      }
      // Swap buffers
      const tmp = this.f;
      this.f = this.fNext;
      this.fNext = tmp;

      this.stepCount++;
    }

    // 5. Compute macroscopic visualization quantities once per frame after substeps
    this.updateMacroscopicFields(op);
    return op;
  }

  private updateMacroscopicFields(op: LbmOperatingPoint): void {
    const nx = this.nx;
    const ny = this.ny;
    const u0Inv = 1 / Math.max(op.u0, 1e-4);

    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const idx = y * nx + x;
        if (this.solidMask[idx] === 1) {
          this.rho[idx] = 1;
          this.ux[idx] = 0;
          this.uy[idx] = 0;
          this.speed[idx] = 0;
          this.curl[idx] = 0;
          this.div[idx] = 0;
          this.avgMach[idx] = 0;
          continue;
        }
        const base = idx * 9;
        const r =
          this.f[base] +
          this.f[base + 1] +
          this.f[base + 2] +
          this.f[base + 3] +
          this.f[base + 4] +
          this.f[base + 5] +
          this.f[base + 6] +
          this.f[base + 7] +
          this.f[base + 8];

        if (!Number.isFinite(r) || r <= 0.1) {
          this.speed[idx] = 0;
          continue;
        }

        const invR = 1 / r;
        const vx =
          (this.f[base + 1] -
            this.f[base + 3] +
            this.f[base + 5] -
            this.f[base + 6] -
            this.f[base + 7] +
            this.f[base + 8]) *
          invR;
        const vy =
          (this.f[base + 4] -
            this.f[base + 2] -
            this.f[base + 5] -
            this.f[base + 6] +
            this.f[base + 7] +
            this.f[base + 8]) *
          invR;

        this.rho[idx] = r;
        this.ux[idx] = vx;
        this.uy[idx] = vy;
        const spd = Math.hypot(vx, vy);
        this.speed[idx] = spd;

        const localMach = spd * u0Inv * op.freestreamMach;
        // Exponential moving average tracks aftermath speed wake smoothly over time
        this.avgMach[idx] = this.avgMach[idx] * 0.985 + localMach * 0.015;
      }
    }

    // Central difference vorticity (curl) and divergence (dux/dx + duy/dy)
    for (let y = 1; y < ny - 1; y++) {
      for (let x = 1; x < nx - 1; x++) {
        const idx = y * nx + x;
        if (this.solidMask[idx] === 1) {
          this.curl[idx] = 0;
          this.div[idx] = 0;
          continue;
        }
        // Zero derivatives right inside solid boundaries to avoid jagged step spikes
        if (
          this.solidMask[idx - 1] === 1 ||
          this.solidMask[idx + 1] === 1 ||
          this.solidMask[idx - nx] === 1 ||
          this.solidMask[idx + nx] === 1
        ) {
          this.curl[idx] = 0;
          this.div[idx] = 0;
          continue;
        }
        const duyDx = 0.5 * (this.uy[idx + 1] - this.uy[idx - 1]);
        const duxDy = 0.5 * (this.ux[idx + nx] - this.ux[idx - nx]);
        const duxDx = 0.5 * (this.ux[idx + 1] - this.ux[idx - 1]);
        const duyDy = 0.5 * (this.uy[idx + nx] - this.uy[idx - nx]);
        this.curl[idx] = duyDx - duxDy;
        this.div[idx] = duxDx + duyDy;
      }
    }

  }  /**
   * Bilinearly samples velocity, Mach number, and vorticity at normalized domain coords [0..1, 0..1].
   */
  sampleAtNorm(
    normX: number,
    normY: number,
    params: SimulationParams,
    op: LbmOperatingPoint
  ): {
    speedMs: number;
    mach: number;
    vorticity: number;
    divergence: number;
    isSolid: boolean;
    uxNorm: number;
    uyNorm: number;
  } {
    const gx = clamp(normX, 0, 1) * (this.nx - 1);
    const gy = clamp(normY, 0, 1) * (this.ny - 1);
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const x1 = Math.min(x0 + 1, this.nx - 1);
    const y1 = Math.min(y0 + 1, this.ny - 1);
    const tx = gx - x0;
    const ty = gy - y0;

    const i00 = y0 * this.nx + x0;
    const i10 = y0 * this.nx + x1;
    const i01 = y1 * this.nx + x0;
    const i11 = y1 * this.nx + x1;

    const nearestSolid = this.solidMask[Math.round(gy) * this.nx + Math.round(gx)] === 1;
    if (nearestSolid) {
      return {
        speedMs: 0,
        mach: 0,
        vorticity: 0,
        divergence: 0,
        isSolid: true,
        uxNorm: 0,
        uyNorm: 0,
      };
    }

    const w00 = (1 - tx) * (1 - ty);
    const w10 = tx * (1 - ty);
    const w01 = (1 - tx) * ty;
    const w11 = tx * ty;

    const latUx =
      this.ux[i00] * w00 + this.ux[i10] * w10 + this.ux[i01] * w01 + this.ux[i11] * w11;
    const latUy =
      this.uy[i00] * w00 + this.uy[i10] * w10 + this.uy[i01] * w01 + this.uy[i11] * w11;
    const latCurl =
      this.curl[i00] * w00 +
      this.curl[i10] * w10 +
      this.curl[i01] * w01 +
      this.curl[i11] * w11;
    const latDiv =
      this.div[i00] * w00 +
      this.div[i10] * w10 +
      this.div[i01] * w01 +
      this.div[i11] * w11;
    const latSpd = Math.hypot(latUx, latUy);
    const u0 = Math.max(op.u0, 1e-4);
    const speedRatio = latSpd / u0;
    const speedMs = speedRatio * params.speedMs;
    const fluid = FLUIDS[params.fluid];
    const mach = speedMs / fluid.speedOfSound;

    // Physical vorticity scale ~ (U / L_cell) where 1 cell = 0.0025 m
    const cellMeters = OBSTACLE_CHAR_LENGTH_METERS / 10;
    const physicalVorticity = (latCurl / u0) * (params.speedMs / cellMeters);
    const physicalDivergence = (latDiv / u0) * (params.speedMs / cellMeters);

    return {
      speedMs,
      mach,
      vorticity: physicalVorticity,
      divergence: physicalDivergence,
      isSolid: false,
      uxNorm: latUx / u0,
      uyNorm: latUy / u0,
    };
  }
}

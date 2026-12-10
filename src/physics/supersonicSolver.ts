import {
  FLUIDS,
  OBSTACLE_CHAR_LENGTH_METERS,
  SUPERSONIC_NX,
  SUPERSONIC_NY,
  clamp,
  smoothstep,
} from './constants';
import { evaluateNozzleProfile } from './lbmSolver';
import type { ObstacleTransform, ShockCurve, SimulationParams } from '../types/simulation';

const GAMMA = 1.4; // Diatomic gas (Air)

/**
 * Computes Mach cone half-angle mu = arcsin(1 / M) in radians.
 */
export function machAngleRad(mach: number): number {
  if (mach <= 1.0001) return Math.PI / 2;
  return Math.asin(clamp(1 / mach, 0, 1));
}

/**
 * Normal shock downstream Mach number for calorically perfect gas (gamma = 1.4).
 */
export function normalShockMach(m1: number, gamma = GAMMA): number {
  if (m1 <= 1.0) return m1;
  const m1Sq = m1 * m1;
  const num = 1 + 0.5 * (gamma - 1) * m1Sq;
  const den = gamma * m1Sq - 0.5 * (gamma - 1);
  return Math.sqrt(Math.max(0.01, num / Math.max(den, 1e-4)));
}

/**
 * Prandtl-Meyer function nu(M) in radians.
 */
export function prandtlMeyerNu(mach: number, gamma = GAMMA): number {
  if (mach <= 1.0) return 0;
  const k = Math.sqrt((gamma + 1) / (gamma - 1));
  const mTerm = Math.sqrt(Math.max(0, mach * mach - 1));
  return k * Math.atan(mTerm / k) - Math.atan(mTerm);
}

/**
 * Inverts Prandtl-Meyer function nu(M) = targetNu to obtain post-expansion Mach number.
 */
export function inversePrandtlMeyer(targetNu: number, gamma = GAMMA): number {
  const nuMax = (Math.PI / 2) * (Math.sqrt((gamma + 1) / (gamma - 1)) - 1);
  if (targetNu <= 0) return 1.0;
  if (targetNu >= nuMax * 0.96) return 8.0;
  let lo = 1.0;
  let hi = 10.0;
  for (let i = 0; i < 18; i++) {
    const mid = 0.5 * (lo + hi);
    if (prandtlMeyerNu(mid, gamma) < targetNu) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

/**
 * Theta-Beta-Mach relation: returns tan(theta) for given upstream M1 and wave angle beta (rad).
 */
function tanThetaFromBeta(m1: number, beta: number, gamma = GAMMA): number {
  const sinB = Math.sin(beta);
  const cosB = Math.cos(beta);
  const m1Sq = m1 * m1;
  const sinSq = sinB * sinB;
  const num = 2 * (cosB / Math.max(sinB, 1e-6)) * (m1Sq * sinSq - 1);
  const den = m1Sq * (gamma + Math.cos(2 * beta)) + 2;
  return num / Math.max(den, 1e-6);
}

export interface ObliqueShockResult {
  attached: boolean;
  betaRad: number;
  thetaMaxRad: number;
  m2: number;
}

/**
 * Solves the weak-shock branch of the exact Theta-Beta-Mach relation.
 * Automatically detects shock detachment when flow deflection theta >= theta_max(M1).
 */
export function solveObliqueShock(
  m1: number,
  thetaRad: number,
  gamma = GAMMA
): ObliqueShockResult {
  const mu = machAngleRad(m1);
  if (m1 <= 1.01) {
    return { attached: false, betaRad: Math.PI / 2, thetaMaxRad: 0, m2: m1 };
  }
  if (thetaRad <= 1e-4) {
    return { attached: true, betaRad: mu, thetaMaxRad: Math.PI / 4, m2: m1 };
  }

  // Locate maximum deflection angle theta_max and corresponding beta_max via golden/grid scan
  let bestBeta = mu;
  let maxTanTheta = 0;
  const steps = 40;
  const span = Math.PI / 2 - mu;
  for (let i = 1; i < steps; i++) {
    const b = mu + (span * i) / steps;
    const tt = tanThetaFromBeta(m1, b, gamma);
    if (tt > maxTanTheta) {
      maxTanTheta = tt;
      bestBeta = b;
    }
  }
  // Refine peak locally
  let bLo = Math.max(mu, bestBeta - span / steps);
  let bHi = Math.min(Math.PI / 2, bestBeta + span / steps);
  for (let i = 0; i < 12; i++) {
    const b1 = bLo + (bHi - bLo) / 3;
    const b2 = bHi - (bHi - bLo) / 3;
    if (tanThetaFromBeta(m1, b1, gamma) < tanThetaFromBeta(m1, b2, gamma)) {
      bLo = b1;
    } else {
      bHi = b2;
    }
  }
  const betaPeak = 0.5 * (bLo + bHi);
  const thetaMaxRad = Math.atan(Math.max(0, tanThetaFromBeta(m1, betaPeak, gamma)));

  if (thetaRad >= thetaMaxRad * 0.985) {
    return {
      attached: false,
      betaRad: Math.PI / 2,
      thetaMaxRad,
      m2: normalShockMach(m1, gamma),
    };
  }

  // Bisection on weak-shock branch [mu, betaPeak]
  const targetTan = Math.tan(thetaRad);
  let lo = mu;
  let hi = betaPeak;
  for (let i = 0; i < 20; i++) {
    const mid = 0.5 * (lo + hi);
    if (tanThetaFromBeta(m1, mid, gamma) < targetTan) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const beta = 0.5 * (lo + hi);
  const mn1 = m1 * Math.sin(beta);
  const mn2 = normalShockMach(mn1, gamma);
  const sinBmT = Math.max(0.15, Math.sin(beta - thetaRad));
  const m2 = clamp(mn2 / sinBmT, 0.2, m1);

  return {
    attached: true,
    betaRad: beta,
    thetaMaxRad,
    m2,
  };
}

/**
 * High-resolution Compressible Supersonic Shock & Mach-Gradient Solver (480 x 200).
 * Combines exact gas-dynamics relations (Billig bow shock, Theta-Beta-Mach oblique shocks,
 * Prandtl-Meyer expansion fans, and Mach cone geometry) with 2D Euclidean distance fields
 * so both analytic presets and arbitrary uploaded/freehand masks produce physically grounded
 * shock fronts, expansion zones, and Mach aftermath fields.
 */
export class SupersonicSolver {
  readonly nx = SUPERSONIC_NX;
  readonly ny = SUPERSONIC_NY;
  readonly size = SUPERSONIC_NX * SUPERSONIC_NY;

  solidMask = new Uint8Array(this.size);
  machField = new Float32Array(this.size);
  uxNorm = new Float32Array(this.size);
  uyNorm = new Float32Array(this.size);
  curlField = new Float32Array(this.size);
  divField = new Float32Array(this.size);
  avgMachField = new Float32Array(this.size);

  // Scratch buffers for fast Euclidean distance & surface normal computation
  private distField = new Float32Array(this.size);
  private nearSolidX = new Int16Array(this.size);
  private nearSolidY = new Int16Array(this.size);
  private smoothMask = new Float32Array(this.size);

  shockCurves: ShockCurve[] = [];
  freestreamMach = 2.0;
  machAngle = Math.PI / 6;

  private lastSignature = '';

  /**
   * Solves or returns cached supersonic field if inputs are unchanged.
   */
  solve(
    hiResSolidMask: Uint8Array,
    params: SimulationParams,
    transform: ObstacleTransform,
    maskVersion: number,
    force = false
  ): void {
    const fluid = FLUIDS[params.fluid];
    const mInf = clamp(params.speedMs / fluid.speedOfSound, 1.05, 4.0);
    const sig = [
      maskVersion,
      mInf.toFixed(3),
      params.impactAngleDeg.toFixed(2),
      params.nozzleWidthFrac.toFixed(3),
      params.nozzleOffsetFrac.toFixed(3),
      transform.preset,
      transform.cxNorm.toFixed(3),
      transform.cyNorm.toFixed(3),
      transform.scale.toFixed(3),
      transform.rotationDeg.toFixed(2),
      transform.imageThreshold,
      transform.imageInvert ? 1 : 0,
    ].join('|');

    if (!force && sig === this.lastSignature) {
      return;
    }
    this.lastSignature = sig;
    this.solidMask.set(hiResSolidMask);
    this.freestreamMach = mInf;
    this.machAngle = machAngleRad(mInf);

    this.computeDistanceAndNormals();
    this.computeSupersonicFields(mInf, params, transform);
  }

  invalidate(): void {
    this.lastSignature = '';
  }

  /**
   * Computes exact 2-pass Chamfer Euclidean distance + nearest solid cell coordinates
   * and a smoothed mask gradient for clean surface normals on any arbitrary geometry.
   */
  private computeDistanceAndNormals(): void {
    const nx = this.nx;
    const ny = this.ny;
    const INF = 1e6;

    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const idx = y * nx + x;
        if (this.solidMask[idx] === 1) {
          this.distField[idx] = 0;
          this.nearSolidX[idx] = x;
          this.nearSolidY[idx] = y;
        } else {
          this.distField[idx] = INF;
          this.nearSolidX[idx] = -1;
          this.nearSolidY[idx] = -1;
        }
        this.smoothMask[idx] = this.solidMask[idx];
      }
    }

    // Forward pass (top-left -> bottom-right)
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const idx = y * nx + x;
        if (this.solidMask[idx] === 1) continue;
        let bestX = this.nearSolidX[idx];
        let bestY = this.nearSolidY[idx];
        let bestD2 = bestX >= 0 ? (x - bestX) ** 2 + (y - bestY) ** 2 : INF;

        const check = (nxIdx: number) => {
          const sx = this.nearSolidX[nxIdx];
          if (sx < 0) return;
          const sy = this.nearSolidY[nxIdx];
          const d2 = (x - sx) * (x - sx) + (y - sy) * (y - sy);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestX = sx;
            bestY = sy;
          }
        };

        if (x > 0) check(idx - 1);
        if (y > 0) {
          check(idx - nx);
          if (x > 0) check(idx - nx - 1);
          if (x < nx - 1) check(idx - nx + 1);
        }
        this.nearSolidX[idx] = bestX;
        this.nearSolidY[idx] = bestY;
        this.distField[idx] = bestD2 < INF ? Math.sqrt(bestD2) : INF;
      }
    }

    // Backward pass (bottom-right -> top-left)
    for (let y = ny - 1; y >= 0; y--) {
      for (let x = nx - 1; x >= 0; x--) {
        const idx = y * nx + x;
        if (this.solidMask[idx] === 1) continue;
        let bestX = this.nearSolidX[idx];
        let bestY = this.nearSolidY[idx];
        let bestD2 = bestX >= 0 ? (x - bestX) ** 2 + (y - bestY) ** 2 : INF;

        const check = (nxIdx: number) => {
          const sx = this.nearSolidX[nxIdx];
          if (sx < 0) return;
          const sy = this.nearSolidY[nxIdx];
          const d2 = (x - sx) * (x - sx) + (y - sy) * (y - sy);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestX = sx;
            bestY = sy;
          }
        };

        if (x < nx - 1) check(idx + 1);
        if (y < ny - 1) {
          check(idx + nx);
          if (x > 0) check(idx + nx - 1);
          if (x < nx - 1) check(idx + nx + 1);
        }
        this.nearSolidX[idx] = bestX;
        this.nearSolidY[idx] = bestY;
        this.distField[idx] = bestD2 < INF ? Math.sqrt(bestD2) : INF;
      }
    }

    // Two light box-blur passes on smoothMask for smooth normals on freehand/image boundaries
    const tmp = new Float32Array(this.size);
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 1; y < ny - 1; y++) {
        for (let x = 1; x < nx - 1; x++) {
          const i = y * nx + x;
          tmp[i] =
            (this.smoothMask[i - nx - 1] +
              this.smoothMask[i - nx] +
              this.smoothMask[i - nx + 1] +
              this.smoothMask[i - 1] +
              this.smoothMask[i] +
              this.smoothMask[i + 1] +
              this.smoothMask[i + nx - 1] +
              this.smoothMask[i + nx] +
              this.smoothMask[i + nx + 1]) /
            9;
        }
      }
      this.smoothMask.set(tmp);
    }
  }

  private computeSupersonicFields(
    mInf: number,
    params: SimulationParams,
    transform: ObstacleTransform
  ): void {
    const nx = this.nx;
    const ny = this.ny;
    const angleRad = (params.impactAngleDeg * Math.PI) / 180;
    const dirX = Math.cos(angleRad);
    const dirY = Math.sin(angleRad);
    // Transverse unit vector (+90 deg from flow direction: "downward" relative to flow)
    const perpX = -dirY;
    const perpY = dirX;

    const mu = machAngleRad(mInf);
    const tanMu = Math.tan(mu);
    const cotMu = 1 / Math.max(tanMu, 0.15);

    const cxGrid = nx * 0.5;
    const cyGrid = ny * 0.5;

    // Flow-aligned coordinate envelope bins (1.0 cell resolution across full rotated grid)
    const N_MIN = -240;
    const N_MAX = 240;
    const N_LEN = N_MAX - N_MIN + 1; // 481
    const S_MIN_B = -310;
    const S_MAX_B = 310;
    const S_LEN = S_MAX_B - S_MIN_B + 1; // 621

    const frontS = new Float32Array(N_LEN).fill(1e9);
    const backS = new Float32Array(N_LEN).fill(-1e9);
    const nTop = new Float32Array(S_LEN).fill(1e9);
    const nBottom = new Float32Array(S_LEN).fill(-1e9);

    let hasSolid = false;
    let sMin = 1e9;
    let sMax = -1e9;
    let nMin = 1e9;
    let nMax = -1e9;

    // 1. Scan solid cells in flow-aligned (s, n) coordinates without diagonal rotation holes
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        if (this.solidMask[y * nx + x] === 0) continue;
        hasSolid = true;
        const dx = x - cxGrid;
        const dy = y - cyGrid;
        const s = dx * dirX + dy * dirY;
        const n = dx * perpX + dy * perpY;

        if (s < sMin) sMin = s;
        if (s > sMax) sMax = s;
        if (n < nMin) nMin = n;
        if (n > nMax) nMax = n;

        const nb0 = clamp(Math.floor(n - N_MIN), 0, N_LEN - 1);
        const nb1 = clamp(Math.ceil(n - N_MIN), 0, N_LEN - 1);
        if (s < frontS[nb0]) frontS[nb0] = s;
        if (s < frontS[nb1]) frontS[nb1] = s;
        if (s > backS[nb0]) backS[nb0] = s;
        if (s > backS[nb1]) backS[nb1] = s;

        const sb0 = clamp(Math.floor(s - S_MIN_B), 0, S_LEN - 1);
        const sb1 = clamp(Math.ceil(s - S_MIN_B), 0, S_LEN - 1);
        if (n < nTop[sb0]) nTop[sb0] = n;
        if (n < nTop[sb1]) nTop[sb1] = n;
        if (n > nBottom[sb0]) nBottom[sb0] = n;
        if (n > nBottom[sb1]) nBottom[sb1] = n;
      }
    }

    if (!hasSolid) {
      this.shockCurves = [];
      for (let y = 0; y < ny; y++) {
        const prof = evaluateNozzleProfile(
          y,
          ny,
          params.nozzleWidthFrac,
          params.nozzleOffsetFrac
        );
        const jetMach = 0.22 + (mInf - 0.22) * prof;
        for (let x = 0; x < nx; x++) {
          const idx = y * nx + x;
          this.machField[idx] = jetMach;
          this.uxNorm[idx] = dirX * (jetMach / mInf);
          this.uyNorm[idx] = dirY * (jetMach / mInf);
          this.curlField[idx] = 0;
          this.divField[idx] = 0;
          this.avgMachField[idx] = jetMach;
        }
      }
      return;
    }

    const bodyHalfHeight = Math.max(4, 0.5 * (nMax - nMin));
    const bodyLength = Math.max(6, sMax - sMin);

    // Fill any isolated 1-bin gaps in frontS/backS and nTop/nBottom
    for (let b = 1; b < N_LEN - 1; b++) {
      if (frontS[b] > 1e8 && frontS[b - 1] < 1e8 && frontS[b + 1] < 1e8) {
        frontS[b] = 0.5 * (frontS[b - 1] + frontS[b + 1]);
        backS[b] = 0.5 * (backS[b - 1] + backS[b + 1]);
      }
    }

    const sBodyBin0 = clamp(Math.floor(sMin - S_MIN_B), 0, S_LEN - 1);
    const sBodyBin1 = clamp(Math.ceil(sMax - S_MIN_B), 0, S_LEN - 1);
    // Bridge interior longitudinal gaps (e.g. separate parts along flow axis) smoothly
    let lastValidS = -1;
    for (let sb = sBodyBin0; sb <= sBodyBin1; sb++) {
      if (nTop[sb] < 1e8) {
        if (lastValidS >= 0 && sb - lastValidS > 1) {
          const span = sb - lastValidS;
          for (let k = 1; k < span; k++) {
            const t = k / span;
            nTop[lastValidS + k] = nTop[lastValidS] * (1 - t) + nTop[sb] * t;
            nBottom[lastValidS + k] = nBottom[lastValidS] * (1 - t) + nBottom[sb] * t;
          }
        }
        lastValidS = sb;
      }
    }

    // Estimate nose/tail centroids
    let noseN = 0;
    let noseCount = 0;
    let tailN = 0;
    let tailCount = 0;
    for (let b = 0; b < N_LEN; b++) {
      if (frontS[b] <= sMin + 3.5) {
        noseN += N_MIN + b;
        noseCount++;
      }
      if (backS[b] >= sMax - 3.5) {
        tailN += N_MIN + b;
        tailCount++;
      }
    }
    noseN = noseCount > 0 ? noseN / noseCount : 0.5 * (nMin + nMax);
    tailN = tailCount > 0 ? tailN / tailCount : 0.5 * (nMin + nMax);
    const noseBin = clamp(Math.round(noseN - N_MIN), 2, N_LEN - 3);

    // Measure leading nose thickness & sharp wedge oblique attachment check
    let noseFrontWidth = 0;
    for (let b = 0; b < N_LEN; b++) {
      if (frontS[b] <= sMin + 2.2) noseFrontWidth++;
    }

    const isSharpPreset = transform.preset === 'wedge';
    let thetaUpper = Math.PI / 2;
    let thetaLower = Math.PI / 2;
    if (isSharpPreset) {
      const totalRotRad = ((transform.rotationDeg - params.impactAngleDeg) * Math.PI) / 180;
      thetaUpper = clamp(0.30 - totalRotRad, 0.03, Math.PI / 2);
      thetaLower = clamp(0.30 + totalRotRad, 0.03, Math.PI / 2);
    }
    const obliqueUp = solveObliqueShock(mInf, thetaUpper);
    const obliqueDn = solveObliqueShock(mInf, thetaLower);
    const useSharpAttached =
      isSharpPreset && noseFrontWidth <= 6 && obliqueUp.attached && obliqueDn.attached;

    // 2. Outer-Envelope Bow Shock across ALL front-facing points xMin(y) / frontS(n)
    // Guarantees the shock front stands off strictly upstream of every solid pixel,
    // wrapping smoothly around protruding chests, bellies, wings, or multi-part silhouettes.
    const envS = new Float32Array(N_LEN).fill(1e9);
    const envBeta = new Float32Array(N_LEN).fill(mu);
    const localStandoffByBin = new Float32Array(N_LEN).fill(2.5);

    const activeFrontBins: number[] = [];
    for (let j = 0; j < N_LEN; j++) {
      if (frontS[j] < 1e8) activeFrontBins.push(j);
    }

    // Compute local front span / bluntness radius at each front bin j
    for (const j of activeFrontBins) {
      const sJ = frontS[j];
      let span = 1;
      for (let k = j - 1; k >= 0 && j - k <= 45; k--) {
        if (frontS[k] <= sJ + 6.0) span++;
        else break;
      }
      for (let k = j + 1; k < N_LEN && k - j <= 45; k++) {
        if (frontS[k] <= sJ + 6.0) span++;
        else break;
      }
      const localR = clamp(span * 0.55, 4.0, bodyHalfHeight * 1.15);
      const standoffJ = clamp(
        localR * 0.143 * Math.exp(3.24 / (mInf * mInf)),
        2.5,
        42.0
      );
      localStandoffByBin[j] = standoffJ;

      const rcJ = Math.max(
        localR * 0.9,
        localR * (1.143 * Math.exp(0.54 / Math.pow(mInf - 1, 1.2) + 0.01))
      );
      const sApexJ = sJ - standoffJ;

      // Take outer (minimum-s) envelope of local Billig hyperbolas across all transverse bins
      for (let b = 0; b < N_LEN; b++) {
        const absDn = Math.abs(b - j);
        const arg = (absDn * tanMu) / rcJ;
        const sCand = sApexJ + rcJ * cotMu * cotMu * (Math.sqrt(1 + arg * arg) - 1);
        if (sCand < envS[b]) {
          envS[b] = sCand;
        }
      }
    }

    // If sharp wedge has attached oblique shocks that clear all front pixels, blend attached rays
    let attachedClearedAll = false;
    if (useSharpAttached) {
      attachedClearedAll = true;
      for (const j of activeFrontBins) {
        const dn = j - noseBin;
        const absDn = Math.abs(dn);
        if (absDn < 2) continue;
        const beta = dn < 0 ? obliqueUp.betaRad : obliqueDn.betaRad;
        const farBlend = smoothstep(bodyHalfHeight * 1.8, bodyHalfHeight * 5.0, absDn);
        const effBeta = clamp(beta * (1 - farBlend) + mu * farBlend, mu, Math.PI / 2 - 0.02);
        const rayS = sMin + absDn / Math.max(Math.tan(effBeta), 0.15);
        if (rayS > frontS[j] - 0.15) {
          attachedClearedAll = false;
          break;
        }
      }
      if (attachedClearedAll) {
        for (let b = 0; b < N_LEN; b++) {
          const dn = b - noseBin;
          const absDn = Math.abs(dn);
          const beta = dn < 0 ? obliqueUp.betaRad : obliqueDn.betaRad;
          const farBlend = smoothstep(bodyHalfHeight * 1.8, bodyHalfHeight * 5.0, absDn);
          const effBeta = clamp(beta * (1 - farBlend) + mu * farBlend, mu, Math.PI / 2 - 0.02);
          envS[b] = sMin + absDn / Math.max(Math.tan(effBeta), 0.15);
        }
      }
    }

    // Strict clearance guarantee: shock front must remain strictly upstream of every solid pixel
    if (!attachedClearedAll) {
      for (const j of activeFrontBins) {
        const minSafe = frontS[j] - 2.0;
        if (envS[j] > minSafe) envS[j] = minSafe;
        if (j > 0 && envS[j - 1] > minSafe) envS[j - 1] = minSafe;
        if (j < N_LEN - 1 && envS[j + 1] > minSafe) envS[j + 1] = minSafe;
      }
    }

    // Compute local shock angle beta(n) from outer-envelope slope ds/dn
    for (let b = 1; b < N_LEN - 1; b++) {
      const dsDn = 0.5 * (envS[b + 1] - envS[b - 1]);
      envBeta[b] = clamp(Math.atan2(1, Math.abs(dsDn)), mu, Math.PI / 2);
    }
    envBeta[0] = envBeta[1];
    envBeta[N_LEN - 1] = envBeta[N_LEN - 2];

    // Smooth envBeta lightly so stagnation-to-oblique pressure recovery transitions cleanly
    const betaTmp = new Float32Array(envBeta);
    for (let b = 1; b < N_LEN - 1; b++) {
      envBeta[b] = 0.25 * betaTmp[b - 1] + 0.5 * betaTmp[b] + 0.25 * betaTmp[b + 1];
    }

    const sampleEnvShock = (n: number): { sShock: number; betaLocal: number } => {
      const fIdx = clamp(n - N_MIN, 0, N_LEN - 1);
      const b0 = Math.floor(fIdx);
      const b1 = Math.min(b0 + 1, N_LEN - 1);
      const t = fIdx - b0;
      return {
        sShock: envS[b0] * (1 - t) + envS[b1] * t,
        betaLocal: envBeta[b0] * (1 - t) + envBeta[b1] * t,
      };
    };

    // 3. Local Deflection Gradients along upper yTop(x) and lower yBottom(x) envelopes
    // Positive turning = compression (slope pushes into freestream); negative = Prandtl-Meyer expansion
    const INV_MIN = -1300;
    const INV_MAX = 1300;
    const INV_LEN = INV_MAX - INV_MIN + 1;
    const upperTurnLUT = new Float32Array(INV_LEN);
    const lowerTurnLUT = new Float32Array(INV_LEN);

    const splatLUT = (lut: Float32Array, c0: number, c1: number, turnVal: number) => {
      const lo = clamp(Math.floor(Math.min(c0, c1)) - 2, 0, INV_LEN - 1);
      const hi = clamp(Math.ceil(Math.max(c0, c1)) + 2, 0, INV_LEN - 1);
      const span = Math.max(1, hi - lo + 1);
      for (let idx = lo; idx <= hi; idx++) {
        // Keep strongest local wave magnitude (prevents cancellation across step transitions)
        const contribution = turnVal / Math.sqrt(span);
        if (Math.abs(contribution) > Math.abs(lut[idx])) {
          lut[idx] = contribution;
        } else {
          lut[idx] = clamp(lut[idx] + contribution * 0.35, -0.6, 0.65);
        }
      }
    };

    // Track strongest expansion corners on upper & lower contours for vector ray overlays
    let bestExpTopS = sMin + bodyLength * 0.48;
    let bestExpTopN = nMin;
    let bestExpTopStrength = 0;
    let bestExpBotS = sMin + bodyLength * 0.48;
    let bestExpBotN = nMax;
    let bestExpBotStrength = 0;

    for (let sb = sBodyBin0 + 1; sb <= sBodyBin1 - 1; sb++) {
      const sVal = S_MIN_B + sb;
      const sbPrev = Math.max(sBodyBin0, sb - 3);
      const sbNext = Math.min(sBodyBin1, sb + 3);
      const ds = Math.max(1, sbNext - sbPrev);

      if (nTop[sbPrev] < 1e8 && nTop[sbNext] < 1e8 && nTop[sb] < 1e8) {
        const dnTopDs = (nTop[sbNext] - nTop[sbPrev]) / ds;
        // Upper contour: n decreases upward => dnTop/ds < 0 is forward-facing compression;
        // dnTop/ds > 0 is drop-away (e.g. behind a head or step) => expansion!
        const turnTop = clamp(Math.atan(-dnTopDs), -0.6, 0.65);
        const cPrev = nTop[Math.max(sBodyBin0, sb - 1)] + (sVal - 1) * tanMu - INV_MIN;
        const cCurr = nTop[sb] + sVal * tanMu - INV_MIN;
        splatLUT(upperTurnLUT, cPrev, cCurr, turnTop);

        if (-turnTop > bestExpTopStrength && sb > sBodyBin0 + 3) {
          bestExpTopStrength = -turnTop;
          bestExpTopS = sVal;
          bestExpTopN = nTop[sb];
        }
      }

      if (nBottom[sbPrev] > -1e8 && nBottom[sbNext] > -1e8 && nBottom[sb] > -1e8) {
        const dnBotDs = (nBottom[sbNext] - nBottom[sbPrev]) / ds;
        // Lower contour: n increases downward => dnBot/ds > 0 is forward-facing compression;
        // dnBot/ds < 0 is receding upward => expansion!
        const turnBot = clamp(Math.atan(dnBotDs), -0.6, 0.65);
        const cPrev = nBottom[Math.max(sBodyBin0, sb - 1)] - (sVal - 1) * tanMu - INV_MIN;
        const cCurr = nBottom[sb] - sVal * tanMu - INV_MIN;
        splatLUT(lowerTurnLUT, cPrev, cCurr, turnBot);

        if (-turnBot > bestExpBotStrength && sb > sBodyBin0 + 3) {
          bestExpBotStrength = -turnBot;
          bestExpBotS = sVal;
          bestExpBotN = nBottom[sb];
        }
      }
    }

    // Smooth upper & lower characteristic LUTs so Mach lines & expansion fans blend cleanly
    const smoothLut = (lut: Float32Array) => {
      const tmp = new Float32Array(lut.length);
      for (let pass = 0; pass < 3; pass++) {
        for (let i = 1; i < lut.length - 1; i++) {
          tmp[i] = 0.25 * lut[i - 1] + 0.5 * lut[i] + 0.25 * lut[i + 1];
        }
        lut.set(tmp);
      }
    };
    smoothLut(upperTurnLUT);
    smoothLut(lowerTurnLUT);

    // 4. Contour-Following Parabolic Wake Sweep in Flow-Aligned (s, n) Space
    // Trails smoothly from every local trailing edge xMax(y) / backS(n) and recessed cavities,
    // completely eliminating any vertical wake seam at bounding-box sMax.
    const sDomainMax = 0.5 * (nx * Math.abs(dirX) + ny * Math.abs(dirY)) + 8;
    const sWakeStart = Math.floor(sMin) - 2;
    const sWakeEnd = Math.ceil(sDomainMax);
    const sWakeLen = Math.max(2, sWakeEnd - sWakeStart + 1);

    const nWakeMinBin = clamp(Math.floor(nMin - N_MIN) - 48, 0, N_LEN - 1);
    const nWakeMaxBin = clamp(Math.ceil(nMax - N_MIN) + 48, 0, N_LEN - 1);
    const nWakeLen = Math.max(3, nWakeMaxBin - nWakeMinBin + 1);

    const wakeGrid = new Float32Array(sWakeLen * nWakeLen);
    let wakeCurr = new Float32Array(nWakeLen);
    let wakeNext = new Float32Array(nWakeLen);

    const longDecay = 1 / Math.max(24, bodyLength * 0.85);

    for (let ks = 0; ks < sWakeLen; ks++) {
      const sVal = sWakeStart + ks;
      const sBin = clamp(Math.round(sVal - S_MIN_B), 0, S_LEN - 1);
      const topSlope =
        sBin > sBodyBin0 + 2 && sBin < sBodyBin1 - 2 && nTop[sBin + 2] < 1e8 && nTop[sBin - 2] < 1e8
          ? (nTop[sBin + 2] - nTop[sBin - 2]) * 0.25
          : 0;
      const botSlope =
        sBin > sBodyBin0 + 2 && sBin < sBodyBin1 - 2 && nBottom[sBin + 2] > -1e8 && nBottom[sBin - 2] > -1e8
          ? (nBottom[sBin + 2] - nBottom[sBin - 2]) * 0.25
          : 0;

      for (let kn = 0; kn < nWakeLen; kn++) {
        const nb = nWakeMinBin + kn;
        const nVal = N_MIN + nb;
        const gx = Math.round(cxGrid + sVal * dirX + nVal * perpX);
        const gy = Math.round(cyGrid + sVal * dirY + nVal * perpY);
        const isSolidCell =
          gx >= 0 && gx < nx && gy >= 0 && gy < ny && this.solidMask[gy * nx + gx] === 1;

        if (isSolidCell) {
          wakeNext[kn] = 1.0;
          continue;
        }

        // Prevent wake diffusion upstream ahead of any windward front surface
        if (frontS[nb] < 1e8 && sVal < frontS[nb] - 0.5) {
          wakeNext[kn] = 0;
          continue;
        }

        const wL = kn > 0 ? wakeCurr[kn - 1] : 0;
        const wC = wakeCurr[kn];
        const wR = kn < nWakeLen - 1 ? wakeCurr[kn + 1] : 0;

        // Keep windward expanding faces crisp while allowing leeward wakes to spread smoothly
        const nearTopContour = nTop[sBin] < 1e8 && Math.abs(nVal - nTop[sBin]) <= 5;
        const nearBotContour = nBottom[sBin] > -1e8 && Math.abs(nVal - nBottom[sBin]) <= 5;
        const isWindwardSide =
          (nearTopContour && topSlope < -0.12) || (nearBotContour && botSlope > 0.12);
        const alpha = isWindwardSide ? 0.025 : 0.145;
        const diffused = (1 - 2 * alpha) * wC + alpha * (wL + wR);

        // Sheltered concave pockets between upstream/downstream parts recover slowly
        const inShelteredGap = backS[nb] > -1e8 && sVal <= backS[nb];
        const decay = inShelteredGap ? longDecay * 0.45 : isWindwardSide ? longDecay * 2.5 : longDecay;
        wakeNext[kn] = clamp(diffused * (1 - decay), 0, 1);
      }

      wakeGrid.set(wakeNext, ks * nWakeLen);
      const tmp = wakeCurr;
      wakeCurr = wakeNext;
      wakeNext = tmp;
    }

    const sampleWake = (s: number, n: number): number => {
      const fs = s - sWakeStart;
      const fn = n - (N_MIN + nWakeMinBin);
      if (fs <= 0 || fn <= 0 || fn >= nWakeLen - 1) return 0;
      const s0 = Math.min(Math.floor(fs), sWakeLen - 1);
      const s1 = Math.min(s0 + 1, sWakeLen - 1);
      const n0 = Math.floor(fn);
      const n1 = Math.min(n0 + 1, nWakeLen - 1);
      const ts = clamp(fs - s0, 0, 1);
      const tn = clamp(fn - n0, 0, 1);
      const v00 = wakeGrid[s0 * nWakeLen + n0];
      const v10 = wakeGrid[s1 * nWakeLen + n0];
      const v01 = wakeGrid[s0 * nWakeLen + n1];
      const v11 = wakeGrid[s1 * nWakeLen + n1];
      return (v00 * (1 - ts) + v10 * ts) * (1 - tn) + (v01 * (1 - ts) + v11 * ts) * tn;
    };

    // 5. Evaluate Mach field, velocity vectors, and aftermath across 480 x 200 domain
    const shockThickness = attachedClearedAll ? 1.2 : 1.5;

    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const idx = y * nx + x;
        if (this.solidMask[idx] === 1) {
          this.machField[idx] = 0;
          this.uxNorm[idx] = 0;
          this.uyNorm[idx] = 0;
          this.avgMachField[idx] = 0;
          continue;
        }

        const dx = x - cxGrid;
        const dy = y - cyGrid;
        const s = dx * dirX + dy * dirY;
        const n = dx * perpX + dy * perpY;

        // Trace upstream to inlet plane x=0 along flow vector for nozzle aperture profile
        const inletY = y - x * (dirY / Math.max(dirX, 0.25));
        const jetProf = evaluateNozzleProfile(
          clamp(inletY, 0, ny - 1),
          ny,
          params.nozzleWidthFrac,
          params.nozzleOffsetFrac
        );

        const localFreestreamMach = 0.25 + (mInf - 0.25) * jetProf;
        if (localFreestreamMach <= 1.02) {
          this.machField[idx] = localFreestreamMach;
          this.uxNorm[idx] = dirX * (localFreestreamMach / mInf);
          this.uyNorm[idx] = dirY * (localFreestreamMach / mInf);
          this.avgMachField[idx] = localFreestreamMach;
          continue;
        }

        const { sShock, betaLocal } = sampleEnvShock(n);

        // Strictly upstream of outer-envelope shock front: undisturbed freestream
        if (s < sShock - shockThickness) {
          this.machField[idx] = localFreestreamMach;
          this.uxNorm[idx] = dirX * (localFreestreamMach / mInf);
          this.uyNorm[idx] = dirY * (localFreestreamMach / mInf);
          this.avgMachField[idx] = localFreestreamMach;
          continue;
        }

        const shockJump = smoothstep(sShock - shockThickness, sShock + shockThickness, s);
        const mn1 = Math.max(1.0, localFreestreamMach * Math.sin(betaLocal));
        const mn2 = normalShockMach(mn1);
        const thetaDeflect = Math.max(
          0,
          Math.atan(Math.max(0, tanThetaFromBeta(localFreestreamMach, betaLocal)))
        );
        const sinBmT = Math.max(0.18, Math.sin(betaLocal - thetaDeflect));
        const postShockMach = clamp(mn2 / sinBmT, 0.25, localFreestreamMach * 0.96);

        let localMach = localFreestreamMach * (1 - shockJump) + postShockMach * shockJump;

        // Deflect flow smoothly around obstacle surface normals & oblique shock front
        const dist = this.distField[idx];
        const nearX = this.nearSolidX[idx];
        const nearY = this.nearSolidY[idx];

        let nrmX = 0;
        let nrmY = 0;
        if (nearX >= 1 && nearX < nx - 1 && nearY >= 1 && nearY < ny - 1) {
          const nIdx = nearY * nx + nearX;
          const gx = -(this.smoothMask[nIdx + 1] - this.smoothMask[nIdx - 1]);
          const gy = -(this.smoothMask[nIdx + nx] - this.smoothMask[nIdx - nx]);
          const gLen = Math.hypot(gx, gy);
          if (gLen > 1e-4) {
            nrmX = gx / gLen;
            nrmY = gy / gLen;
          }
        }

        let flowDx = dirX;
        let flowDy = dirY;
        const signN = n >= noseN ? 1 : -1;
        const deflectMag = thetaDeflect * shockJump * Math.exp(-Math.abs(s - sShock) * 0.012);
        const nearWallWeight = Math.exp(-dist / Math.max(8, bodyHalfHeight * 0.65));

        if (nrmX !== 0 || nrmY !== 0) {
          const dotFlow = dirX * nrmX + dirY * nrmY;
          let tangX = dirX - dotFlow * nrmX;
          let tangY = dirY - dotFlow * nrmY;
          const tLen = Math.hypot(tangX, tangY);
          if (tLen > 1e-4) {
            tangX /= tLen;
            tangY /= tLen;
            if (tangX * dirX + tangY * dirY < 0) {
              tangX = -tangX;
              tangY = -tangY;
            }
            flowDx = dirX * (1 - nearWallWeight * 0.78) + tangX * (nearWallWeight * 0.78);
            flowDy = dirY * (1 - nearWallWeight * 0.78) + tangY * (nearWallWeight * 0.78);
          }
        }
        const cosD = Math.cos(signN * deflectMag * 0.7);
        const sinD = Math.sin(signN * deflectMag * 0.7);
        const rotDx = flowDx * cosD - flowDy * sinD;
        const rotDy = flowDx * sinD + flowDy * cosD;
        const rLen = Math.hypot(rotDx, rotDy) || 1;
        flowDx = rotDx / rLen;
        flowDy = rotDy / rLen;

        // Local blunt stagnation pocket ahead of ANY forward-facing solid surface (head, chest, cylinder)
        const nBinHere = clamp(Math.round(n - N_MIN), 0, N_LEN - 1);
        const localFront = frontS[nBinHere];
        if (!attachedClearedAll && localFront < 1e8 && s <= localFront + 3.0) {
          const normalStrength = Math.pow(Math.sin(betaLocal), 2);
          const inShockLayer = smoothstep(sShock, sShock + 2.2, s);
          const proxToWall = Math.exp(-Math.max(0, localFront - s) / Math.max(4, localStandoffByBin[nBinHere] * 0.85));
          const stagWeight = clamp(normalStrength * inShockLayer * proxToWall, 0, 1);
          localMach = localMach * (1 - stagWeight * 0.72) + 0.18 * stagWeight * 0.72;
        }

        // Apply local surface deflection gradient modulation along yTop(x) and yBottom(x)
        const sbClamped = clamp(Math.round(s - S_MIN_B), sBodyBin0, sBodyBin1);
        const refTop = nTop[sbClamped] < 1e8 ? nTop[sbClamped] : nMin;
        const refBot = nBottom[sbClamped] > -1e8 ? nBottom[sbClamped] : nMax;

        if (n < refTop) {
          const cIdx = clamp(Math.round(n + s * tanMu - INV_MIN), 0, INV_LEN - 1);
          const turn = upperTurnLUT[cIdx];
          const transDist = Math.max(0, refTop - n);
          const atten = Math.exp(-transDist / (bodyHalfHeight * 4.8));
          if (turn < -0.015) {
            const deltaNu = Math.abs(turn) * 0.75 * atten;
            const expanded = clamp(
              inversePrandtlMeyer(prandtlMeyerNu(Math.max(1.03, localMach)) + deltaNu),
              localMach,
              mInf * 1.2
            );
            localMach = localMach * (1 - 0.65 * atten) + expanded * (0.65 * atten);
          } else if (turn > 0.02) {
            const compFactor = clamp(1 - 0.36 * Math.sin(turn) * atten, 0.52, 1.0);
            localMach *= compFactor;
          }
        } else if (n > refBot) {
          const cIdx = clamp(Math.round(n - s * tanMu - INV_MIN), 0, INV_LEN - 1);
          const turn = lowerTurnLUT[cIdx];
          const transDist = Math.max(0, n - refBot);
          const atten = Math.exp(-transDist / (bodyHalfHeight * 4.8));
          if (turn < -0.015) {
            const deltaNu = Math.abs(turn) * 0.75 * atten;
            const expanded = clamp(
              inversePrandtlMeyer(prandtlMeyerNu(Math.max(1.03, localMach)) + deltaNu),
              localMach,
              mInf * 1.2
            );
            localMach = localMach * (1 - 0.65 * atten) + expanded * (0.65 * atten);
          } else if (turn > 0.02) {
            const compFactor = clamp(1 - 0.36 * Math.sin(turn) * atten, 0.52, 1.0);
            localMach *= compFactor;
          }
        }

        // Contour-following parabolic wake blend (zero vertical seam at sMax)
        const wakeDeficit = sampleWake(s, n);
        if (wakeDeficit > 0.005) {
          const deficitMix = clamp(wakeDeficit * 0.85, 0, 0.86);
          localMach = localMach * (1 - deficitMix) + 0.25 * deficitMix;
        }

        // Smooth recompression Mach cone emanating gently from upper & lower rear corners
        const addRearRecompression = (sRear: number, nRear: number, sign: -1 | 1) => {
          const dnR = sign * (n - nRear);
          if (dnR > 0 && s > sRear - 2) {
            const rayS = sRear + dnR / Math.max(tanMu * 0.92, 0.2);
            const band = Math.exp(-Math.pow((s - rayS) / 3.2, 2));
            const onset = smoothstep(sRear - 2, sRear + 6, s);
            const decay = Math.exp(-dnR / (bodyHalfHeight * 4.0));
            localMach *= 1 - 0.16 * band * onset * decay;
          }
        };
        addRearRecompression(sMax, tailN - bodyHalfHeight * 0.2, -1);
        addRearRecompression(sMax, tailN + bodyHalfHeight * 0.2, 1);

        localMach = clamp(localMach, 0.08, mInf * 1.22);
        this.machField[idx] = localMach;
        this.uxNorm[idx] = flowDx * (localMach / mInf);
        this.uyNorm[idx] = flowDy * (localMach / mInf);
        this.avgMachField[idx] = localMach;
      }
    }

    // 6. Compute curl (vorticity) and divergence (compression shocks < 0, expansions > 0)
    for (let y = 1; y < ny - 1; y++) {
      for (let x = 1; x < nx - 1; x++) {
        const idx = y * nx + x;
        if (
          this.solidMask[idx] === 1 ||
          this.solidMask[idx - 1] === 1 ||
          this.solidMask[idx + 1] === 1 ||
          this.solidMask[idx - nx] === 1 ||
          this.solidMask[idx + nx] === 1
        ) {
          this.curlField[idx] = 0;
          this.divField[idx] = 0;
          continue;
        }
        const duyDx = 0.5 * (this.uyNorm[idx + 1] - this.uyNorm[idx - 1]);
        const duxDy = 0.5 * (this.uxNorm[idx + nx] - this.uxNorm[idx - nx]);
        const duxDx = 0.5 * (this.uxNorm[idx + 1] - this.uxNorm[idx - 1]);
        const duyDy = 0.5 * (this.uyNorm[idx + nx] - this.uyNorm[idx - nx]);
        this.curlField[idx] = duyDx - duxDy;
        this.divField[idx] = duxDx + duyDy;
      }
    }

    // 7. Emit crisp anti-aliased vector ShockCurves matching the exact solved outer-envelope field
    const toNorm = (sVal: number, nVal: number) => ({
      x: (cxGrid + sVal * dirX + nVal * perpX) / nx,
      y: (cyGrid + sVal * dirY + nVal * perpY) / ny,
    });

    const curves: ShockCurve[] = [];

    if (attachedClearedAll) {
      const makeObliqueRay = (sign: -1 | 1, beta: number, label?: string): ShockCurve => {
        const pts: Array<{ x: number; y: number }> = [];
        const samples = 48;
        const maxN = Math.max(ny * 0.9, nx * 0.55);
        for (let i = 0; i <= samples; i++) {
          const absDn = (maxN * i) / samples;
          const farBlend = smoothstep(bodyHalfHeight * 1.8, bodyHalfHeight * 5.0, absDn);
          const effBeta = beta * (1 - farBlend) + mu * farBlend;
          const sPt = sMin + absDn / Math.max(Math.tan(effBeta), 0.15);
          pts.push(toNorm(sPt, noseN + sign * absDn));
        }
        return {
          type: 'oblique',
          points: pts,
          machAngleDeg: (beta * 180) / Math.PI,
          label,
          strength: 1.0,
        };
      };
      curves.push(
        makeObliqueRay(
          -1,
          obliqueUp.betaRad,
          `β = ${((obliqueUp.betaRad * 180) / Math.PI).toFixed(1)}°`
        ),
        makeObliqueRay(1, obliqueDn.betaRad)
      );
    } else {
      // Sample directly from the computed outer-envelope bow shock envS
      const bowPts: Array<{ x: number; y: number }> = [];
      const minSpanN = Math.max(N_MIN, nMin - Math.max(ny * 0.85, nx * 0.32));
      const maxSpanN = Math.min(N_MAX, nMax + Math.max(ny * 0.85, nx * 0.32));
      const samples = 130;
      for (let i = 0; i <= samples; i++) {
        const nPt = minSpanN + ((maxSpanN - minSpanN) * i) / samples;
        const { sShock } = sampleEnvShock(nPt);
        bowPts.push(toNorm(sShock, nPt));
      }
      curves.push({
        type: 'bow',
        points: bowPts,
        machAngleDeg: (mu * 180) / Math.PI,
        label: `Bow Shock  μ=${((mu * 180) / Math.PI).toFixed(1)}°`,
        strength: 1.0,
      });
    }

    // Prandtl-Meyer expansion fan rays anchored at actual strongest contour drop-aways
    const addExpansionFan = (sOrigin: number, nOrigin: number, sign: -1 | 1) => {
      const fanAngles = [mu * 0.95, mu * 0.78, mu * 0.62];
      for (let k = 0; k < fanAngles.length; k++) {
        const ang = fanAngles[k];
        const reach = bodyHalfHeight * 3.0;
        const p0 = toNorm(sOrigin, nOrigin);
        const p1 = toNorm(sOrigin + reach / Math.max(Math.tan(ang), 0.2), nOrigin + sign * reach);
        curves.push({
          type: 'expansion',
          points: [p0, p1],
          strength: 0.55 - k * 0.12,
        });
      }
    };

    if (bestExpTopStrength > 0.04) {
      addExpansionFan(bestExpTopS, bestExpTopN, -1);
    } else {
      addExpansionFan(sMin + bodyLength * 0.48, noseN - bodyHalfHeight * 0.85, -1);
    }
    if (bestExpBotStrength > 0.04) {
      addExpansionFan(bestExpBotS, bestExpBotN, 1);
    } else {
      addExpansionFan(sMin + bodyLength * 0.48, noseN + bodyHalfHeight * 0.85, 1);
    }

    // Trailing Mach Cone & Recompression Tail Shocks (sin(mu) = 1 / M)
    const addTailMachCone = (sign: -1 | 1, withLabel: boolean) => {
      const reach = ny * 0.85;
      const p0 = toNorm(sMax, tailN + sign * bodyHalfHeight * 0.2);
      const p1 = toNorm(
        sMax + reach / Math.max(tanMu * 0.92, 0.2),
        tailN + sign * (bodyHalfHeight * 0.2 + reach)
      );
      curves.push({
        type: 'mach_cone',
        points: [p0, p1],
        machAngleDeg: (mu * 180) / Math.PI,
        label: withLabel ? `Mach Cone μ = ${((mu * 180) / Math.PI).toFixed(1)}°` : undefined,
        strength: 0.72,
      });
    };

    addTailMachCone(-1, true);
    addTailMachCone(1, false);

    this.shockCurves = curves;
  }

  sampleAtNorm(normX: number, normY: number, params: SimulationParams) {
    const gx = clamp(normX, 0, 1) * (this.nx - 1);
    const gy = clamp(normY, 0, 1) * (this.ny - 1);
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const x1 = Math.min(x0 + 1, this.nx - 1);
    const y1 = Math.min(y0 + 1, this.ny - 1);
    const tx = gx - x0;
    const ty = gy - y0;

    if (this.solidMask[Math.round(gy) * this.nx + Math.round(gx)] === 1) {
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

    const i00 = y0 * this.nx + x0;
    const i10 = y0 * this.nx + x1;
    const i01 = y1 * this.nx + x0;
    const i11 = y1 * this.nx + x1;

    const w00 = (1 - tx) * (1 - ty);
    const w10 = tx * (1 - ty);
    const w01 = (1 - tx) * ty;
    const w11 = tx * ty;

    const mach =
      this.machField[i00] * w00 +
      this.machField[i10] * w10 +
      this.machField[i01] * w01 +
      this.machField[i11] * w11;
    const uxN =
      this.uxNorm[i00] * w00 +
      this.uxNorm[i10] * w10 +
      this.uxNorm[i01] * w01 +
      this.uxNorm[i11] * w11;
    const uyN =
      this.uyNorm[i00] * w00 +
      this.uyNorm[i10] * w10 +
      this.uyNorm[i01] * w01 +
      this.uyNorm[i11] * w11;
    const curl =
      this.curlField[i00] * w00 +
      this.curlField[i10] * w10 +
      this.curlField[i01] * w01 +
      this.curlField[i11] * w11;
    const div =
      this.divField[i00] * w00 +
      this.divField[i10] * w10 +
      this.divField[i01] * w01 +
      this.divField[i11] * w11;

    const fluid = FLUIDS[params.fluid];
    const speedMs = mach * fluid.speedOfSound;
    const cellMeters = OBSTACLE_CHAR_LENGTH_METERS / 20;
    const physicalVorticity = curl * (params.speedMs / cellMeters);
    const physicalDivergence = div * (params.speedMs / cellMeters);

    return {
      speedMs,
      mach,
      vorticity: physicalVorticity,
      divergence: physicalDivergence,
      isSolid: false,
      uxNorm: uxN,
      uyNorm: uyN,
    };
  }
}

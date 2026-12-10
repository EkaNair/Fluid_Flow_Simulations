import {
  DOMAIN_ASPECT,
  ObstacleMaskManager,
  getFlatPlatePolygon,
  getNaca2412Polygon,
  getSupersonicWedgePolygon,
  type Point2D,
} from '../geometry/obstaclePipeline';
import {
  FLUIDS,
  FREEHAND_H,
  FREEHAND_W,
  LBM_NX,
  LBM_NY,
  SUPERSONIC_NX,
  SUPERSONIC_NY,
  clamp,
} from '../physics/constants';
import { LbmSolver, type LbmOperatingPoint } from '../physics/lbmSolver';
import { SupersonicSolver } from '../physics/supersonicSolver';
import type {
  ActiveRegime,
  InteractionTool,
  ObstacleTransform,
  ProbeReading,
  ShockCurve,
  SimulationParams,
  TelemetryData,
  UploadedImageAsset,
} from '../types/simulation';
import { AFTERMATH_LUT, DIVERGENCE_LUT, MACH_LUT, VORTICITY_LUT } from './colormaps';

interface TracerParticle {
  x: number; // normalized [0..1]
  y: number; // normalized [0..1]
  px: number;
  py: number;
  age: number;
  maxAge: number;
}

export interface ViewportRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RenderContextData {
  activeRegime: ActiveRegime;
  params: SimulationParams;
  transform: ObstacleTransform;
  lbmSolver: LbmSolver;
  lbmOp: LbmOperatingPoint;
  supersonicSolver: SupersonicSolver;
  maskManager: ObstacleMaskManager;
  uploadedAsset: UploadedImageAsset | null;
  tool: InteractionTool;
  hoverPos: { normX: number; normY: number; inside: boolean };
  isDraggingObstacle: boolean;
  probe: ProbeReading | null;
  machScaleMax: number;
}

export class WindTunnelRenderer {
  private lbmCanvas: HTMLCanvasElement;
  private lbmCtx: CanvasRenderingContext2D;
  private lbmImg: ImageData;

  private superCanvas: HTMLCanvasElement;
  private superCtx: CanvasRenderingContext2D;
  private superImg: ImageData;

  private obstacleScratchCanvas: HTMLCanvasElement;
  private obstacleScratchCtx: CanvasRenderingContext2D;

  private eraseMaskCanvas: HTMLCanvasElement;
  private eraseMaskCtx: CanvasRenderingContext2D;
  private eraseMaskImg: ImageData;
  private lastEraseVersion = -1;

  private particles: TracerParticle[] = [];

  constructor() {
    this.lbmCanvas = document.createElement('canvas');
    this.lbmCanvas.width = LBM_NX;
    this.lbmCanvas.height = LBM_NY;
    this.lbmCtx = this.lbmCanvas.getContext('2d')!;
    this.lbmImg = this.lbmCtx.createImageData(LBM_NX, LBM_NY);

    this.superCanvas = document.createElement('canvas');
    this.superCanvas.width = SUPERSONIC_NX;
    this.superCanvas.height = SUPERSONIC_NY;
    this.superCtx = this.superCanvas.getContext('2d')!;
    this.superImg = this.superCtx.createImageData(SUPERSONIC_NX, SUPERSONIC_NY);

    this.obstacleScratchCanvas = document.createElement('canvas');
    this.obstacleScratchCtx = this.obstacleScratchCanvas.getContext('2d')!;

    this.eraseMaskCanvas = document.createElement('canvas');
    this.eraseMaskCanvas.width = FREEHAND_W;
    this.eraseMaskCanvas.height = FREEHAND_H;
    this.eraseMaskCtx = this.eraseMaskCanvas.getContext('2d')!;
    this.eraseMaskImg = this.eraseMaskCtx.createImageData(FREEHAND_W, FREEHAND_H);

    this.initParticles(900);
  }

  private initParticles(count: number): void {
    this.particles = [];
    for (let i = 0; i < count; i++) {
      const x = Math.random();
      const y = Math.random();
      this.particles.push({
        x,
        y,
        px: x,
        py: y,
        age: Math.floor(Math.random() * 140),
        maxAge: 120 + Math.floor(Math.random() * 120),
      });
    }
  }

  private respawnParticle(p: TracerParticle, params: SimulationParams): void {
    const center = 0.5 + clamp(params.nozzleOffsetFrac, -0.4, 0.4);
    const span = clamp(params.nozzleWidthFrac, 0.15, 1.0);
    // Concentrate 88% inside active nozzle jet, 12% ambient
    const inJet = Math.random() < 0.88;
    const y = inJet
      ? clamp(center + (Math.random() - 0.5) * span * 0.96, 0.015, 0.985)
      : 0.015 + Math.random() * 0.97;
    p.x = Math.random() * 0.015;
    p.y = y;
    p.px = p.x;
    p.py = p.y;
    p.age = 0;
    p.maxAge = 140 + Math.floor(Math.random() * 140);
  }

  updateParticles(data: RenderContextData, dtSec: number): void {
    const { activeRegime, params, lbmSolver, lbmOp, supersonicSolver, maskManager } = data;
    // Scale normalized advection velocity so tracers cross the tunnel cleanly
    const baseRate = activeRegime === 'supersonic' ? 0.52 : 0.34;
    const stepDt = clamp(dtSec, 0.004, 0.04) * baseRate;

    const sampleVel = (nx: number, ny: number): { vx: number; vy: number; solid: boolean } => {
      if (activeRegime === 'supersonic') {
        const s = supersonicSolver.sampleAtNorm(nx, ny, params);
        return { vx: s.uxNorm, vy: s.uyNorm, solid: s.isSolid };
      }
      const s = lbmSolver.sampleAtNorm(nx, ny, params, lbmOp);
      return { vx: s.uxNorm, vy: s.uyNorm, solid: s.isSolid };
    };

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.px = p.x;
      p.py = p.y;
      p.age++;

      if (p.age >= p.maxAge || p.x >= 0.996 || p.x < 0 || p.y <= 0.003 || p.y >= 0.997) {
        this.respawnParticle(p, params);
        continue;
      }

      const v1 = sampleVel(p.x, p.y);
      if (v1.solid) {
        this.respawnParticle(p, params);
        continue;
      }

      // RK2 midpoint advection (normalized aspect: x scales 1/2.4 relative to y)
      const invAspect = 1 / DOMAIN_ASPECT;
      const midX = clamp(p.x + 0.5 * stepDt * v1.vx * invAspect, 0, 1);
      const midY = clamp(p.y + 0.5 * stepDt * v1.vy, 0, 1);
      const v2 = sampleVel(midX, midY);

      const nextX = p.x + stepDt * v2.vx * invAspect;
      const nextY = p.y + stepDt * v2.vy;

      // Check solid collision against LBM mask
      const gx = clamp(Math.floor(nextX * LBM_NX), 0, LBM_NX - 1);
      const gy = clamp(Math.floor(nextY * LBM_NY), 0, LBM_NY - 1);
      if (maskManager.lbmMask[gy * LBM_NX + gx] === 1) {
        this.respawnParticle(p, params);
        continue;
      }

      p.x = nextX;
      p.y = nextY;
    }
  }

  /**
   * Computes centered 2.4:1 viewport rectangle inside CSS canvas dimensions.
   */
  computeViewportRect(cssW: number, cssH: number): ViewportRect {
    const pad = 0;
    const availW = Math.max(100, cssW - pad * 2);
    const availH = Math.max(80, cssH - pad * 2);
    if (availW / availH >= DOMAIN_ASPECT) {
      const h = availH;
      const w = h * DOMAIN_ASPECT;
      return { x: (cssW - w) * 0.5, y: (cssH - h) * 0.5, w, h };
    } else {
      const w = availW;
      const h = w / DOMAIN_ASPECT;
      return { x: (cssW - w) * 0.5, y: (cssH - h) * 0.5, w, h };
    }
  }

  private renderFieldToOffscreen(data: RenderContextData): void {
    const { activeRegime, params, lbmSolver, lbmOp, supersonicSolver, machScaleMax } = data;
    const mode = params.visualization;

    if (activeRegime === 'subsonic') {
      const pixels = this.lbmImg.data;
      const nx = LBM_NX;
      const ny = LBM_NY;
      const u0Inv = 1 / Math.max(lbmOp.u0, 1e-4);
      const freestreamM = Math.max(lbmOp.freestreamMach, 1e-4);
      const curlMax = Math.max(0.032, lbmOp.u0 * 0.34);
      const divMax = Math.max(0.012, lbmOp.u0 * 0.14);

      for (let i = 0; i < nx * ny; i++) {
        const pIdx = i * 4;
        if (lbmSolver.solidMask[i] === 1) {
          pixels[pIdx] = 15;
          pixels[pIdx + 1] = 23;
          pixels[pIdx + 2] = 42;
          pixels[pIdx + 3] = 255;
          continue;
        }

        let lut = MACH_LUT;
        let normVal = 0;
        if (mode === 'mach') {
          const localMach = lbmSolver.speed[i] * u0Inv * freestreamM;
          normVal = clamp(localMach / Math.max(machScaleMax, 1e-4), 0, 1);
          lut = MACH_LUT;
        } else if (mode === 'aftermath') {
          normVal = clamp(lbmSolver.avgMach[i] / Math.max(machScaleMax, 1e-4), 0, 1);
          lut = AFTERMATH_LUT;
        } else if (mode === 'divergence') {
          normVal = clamp(0.5 + 0.5 * (lbmSolver.div[i] / divMax), 0, 1);
          lut = DIVERGENCE_LUT;
        } else {
          // Vorticity diverging
          normVal = clamp(0.5 + 0.5 * (lbmSolver.curl[i] / curlMax), 0, 1);
          lut = VORTICITY_LUT;
        }

        const cIdx = Math.round(normVal * 255) * 4;
        pixels[pIdx] = lut[cIdx];
        pixels[pIdx + 1] = lut[cIdx + 1];
        pixels[pIdx + 2] = lut[cIdx + 2];
        pixels[pIdx + 3] = 255;
      }
      this.lbmCtx.putImageData(this.lbmImg, 0, 0);
    } else {
      const pixels = this.superImg.data;
      const nx = SUPERSONIC_NX;
      const ny = SUPERSONIC_NY;
      const curlMax = 0.085;
      const divMax = 0.12;

      for (let i = 0; i < nx * ny; i++) {
        const pIdx = i * 4;
        if (supersonicSolver.solidMask[i] === 1) {
          pixels[pIdx] = 15;
          pixels[pIdx + 1] = 23;
          pixels[pIdx + 2] = 42;
          pixels[pIdx + 3] = 255;
          continue;
        }

        let lut = MACH_LUT;
        let normVal = 0;
        if (mode === 'mach') {
          normVal = clamp(supersonicSolver.machField[i] / Math.max(machScaleMax, 1.0), 0, 1);
          lut = MACH_LUT;
        } else if (mode === 'aftermath') {
          normVal = clamp(supersonicSolver.avgMachField[i] / Math.max(machScaleMax, 1.0), 0, 1);
          lut = AFTERMATH_LUT;
        } else if (mode === 'divergence') {
          normVal = clamp(0.5 + 0.5 * (supersonicSolver.divField[i] / divMax), 0, 1);
          lut = DIVERGENCE_LUT;
        } else {
          normVal = clamp(0.5 + 0.5 * (supersonicSolver.curlField[i] / curlMax), 0, 1);
          lut = VORTICITY_LUT;
        }

        const cIdx = Math.round(normVal * 255) * 4;
        pixels[pIdx] = lut[cIdx];
        pixels[pIdx + 1] = lut[cIdx + 1];
        pixels[pIdx + 2] = lut[cIdx + 2];
        pixels[pIdx + 3] = 255;
      }
      this.superCtx.putImageData(this.superImg, 0, 0);
    }
  }

  /**
   * Renders the full dual-layer HiDPI scene onto the provided 2D canvas context.
   */
  render(
    ctx: CanvasRenderingContext2D,
    cssW: number,
    cssH: number,
    dpr: number,
    data: RenderContextData
  ): ViewportRect {
    const vp = this.computeViewportRect(cssW, cssH);

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Outer instrument surround
    ctx.fillStyle = '#050810';
    ctx.fillRect(0, 0, cssW, cssH);

    // Clip to wind-tunnel test section viewport
    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.x, vp.y, vp.w, vp.h);
    ctx.clip();

    // 1. Bilinear high-quality upscale of fluid field offscreen canvas
    this.renderFieldToOffscreen(data);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (data.activeRegime === 'subsonic') {
      ctx.drawImage(this.lbmCanvas, vp.x, vp.y, vp.w, vp.h);
    } else {
      ctx.drawImage(this.superCanvas, vp.x, vp.y, vp.w, vp.h);
    }

    // 2. Subtle precision wind-tunnel grid & ruler ticks
    this.drawTunnelGrid(ctx, vp);

    // 3. Overlays: Streamlines, Tracer Particles, Velocity Arrows
    if (data.params.showStreamlines) {
      this.drawStreamlines(ctx, vp, data);
    }
    if (data.params.showParticles) {
      this.drawTracerParticles(ctx, vp);
    }
    if (data.params.showVelocityArrows) {
      this.drawVelocityArrows(ctx, vp, data);
    }

    // 4. Supersonic Anti-Aliased Vector Shockwaves & Mach Cones
    if (data.activeRegime === 'supersonic' && data.params.showShockwaves) {
      this.drawShockCurves(ctx, vp, data.supersonicSolver.shockCurves);
    }

    // 5. Crisp HiDPI Vector Obstacles / Native Uploaded Images / Anti-Aliased Freehand Layer
    this.drawObstaclesHiDPI(ctx, vp, dpr, data);

    // 6. Left-wall Nozzle Aperture Brackets & Flow Angle Indicators
    this.drawNozzleOverlay(ctx, vp, data.params);

    // 7. Hover Probe Crosshair or Draw/Erase Brush Reticle
    this.drawInteractionCursor(ctx, vp, data);

    ctx.restore();

    // Viewport precision bezel border
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(vp.x + 0.5, vp.y + 0.5, vp.w - 1, vp.h - 1);

    ctx.restore();
    return vp;
  }

  private drawTunnelGrid(ctx: CanvasRenderingContext2D, vp: ViewportRect): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.055)';
    ctx.lineWidth = 1;

    // Vertical stations (every 10% across tunnel)
    for (let i = 1; i < 10; i++) {
      const gx = vp.x + (vp.w * i) / 10;
      ctx.beginPath();
      ctx.moveTo(gx, vp.y);
      ctx.lineTo(gx, vp.y + vp.h);
      ctx.stroke();
    }

    // Horizontal lines (every 25%)
    for (let j = 1; j < 4; j++) {
      const gy = vp.y + (vp.h * j) / 4;
      ctx.beginPath();
      if (j === 2) {
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
      } else {
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
      }
      ctx.moveTo(vp.x, gy);
      ctx.lineTo(vp.x + vp.w, gy);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  private drawStreamlines(
    ctx: CanvasRenderingContext2D,
    vp: ViewportRect,
    data: RenderContextData
  ): void {
    const { activeRegime, params, lbmSolver, lbmOp, supersonicSolver, maskManager } = data;
    const count = 20;
    const center = 0.5 + clamp(params.nozzleOffsetFrac, -0.4, 0.4);
    const span = clamp(params.nozzleWidthFrac, 0.15, 1.0);
    const yStart = clamp(center - span * 0.48, 0.03, 0.97);
    const yEnd = clamp(center + span * 0.48, 0.03, 0.97);

    const ds = 0.014;
    const maxSteps = 120;
    const invAspect = 1 / DOMAIN_ASPECT;

    ctx.save();
    ctx.strokeStyle = 'rgba(224, 242, 254, 0.42)';
    ctx.lineWidth = 1.15;

    for (let sIdx = 0; sIdx < count; sIdx++) {
      let x = 0.008;
      let y = count > 1 ? yStart + ((yEnd - yStart) * sIdx) / (count - 1) : center;

      ctx.beginPath();
      ctx.moveTo(vp.x + x * vp.w, vp.y + y * vp.h);

      for (let step = 0; step < maxSteps; step++) {
        const sample =
          activeRegime === 'supersonic'
            ? supersonicSolver.sampleAtNorm(x, y, params)
            : lbmSolver.sampleAtNorm(x, y, params, lbmOp);
        if (sample.isSolid) break;

        const mag = Math.hypot(sample.uxNorm, sample.uyNorm);
        if (mag < 0.04) break;
        const ux = sample.uxNorm / mag;
        const uy = sample.uyNorm / mag;

        x += ux * ds * invAspect;
        y += uy * ds;

        if (x < 0 || x > 0.998 || y < 0.005 || y > 0.995) {
          ctx.lineTo(vp.x + clamp(x, 0, 1) * vp.w, vp.y + clamp(y, 0, 1) * vp.h);
          break;
        }

        const gx = clamp(Math.floor(x * LBM_NX), 0, LBM_NX - 1);
        const gy = clamp(Math.floor(y * LBM_NY), 0, LBM_NY - 1);
        if (maskManager.lbmMask[gy * LBM_NX + gx] === 1) break;

        ctx.lineTo(vp.x + x * vp.w, vp.y + y * vp.h);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawTracerParticles(ctx: CanvasRenderingContext2D, vp: ViewportRect): void {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.65;
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.78)';
    ctx.beginPath();

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const dx = Math.abs(p.x - p.px);
      const dy = Math.abs(p.y - p.py);
      if (dx > 0.08 || dy > 0.08) continue;

      const x0 = vp.x + p.px * vp.w;
      const y0 = vp.y + p.py * vp.h;
      const x1 = vp.x + p.x * vp.w;
      const y1 = vp.y + p.y * vp.h;
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1 + (x1 - x0) * 0.35 + 0.6, y1 + (y1 - y0) * 0.35);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawVelocityArrows(
    ctx: CanvasRenderingContext2D,
    vp: ViewportRect,
    data: RenderContextData
  ): void {
    const { activeRegime, params, lbmSolver, lbmOp, supersonicSolver } = data;
    const cols = 26;
    const rows = 11;

    ctx.save();
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.65)';
    ctx.fillStyle = 'rgba(248, 250, 252, 0.75)';
    ctx.lineWidth = 1.15;

    const maxLen = Math.min(vp.w / cols, vp.h / rows) * 0.72;

    for (let r = 0; r < rows; r++) {
      const ny = (r + 0.5) / rows;
      for (let c = 0; c < cols; c++) {
        const nx = (c + 0.5) / cols;
        const s =
          activeRegime === 'supersonic'
            ? supersonicSolver.sampleAtNorm(nx, ny, params)
            : lbmSolver.sampleAtNorm(nx, ny, params, lbmOp);
        if (s.isSolid) continue;

        const mag = Math.hypot(s.uxNorm, s.uyNorm);
        if (mag < 0.03) continue;

        const len = clamp(mag, 0.15, 1.3) * maxLen * 0.85;
        const dirX = s.uxNorm / mag;
        const dirY = s.uyNorm / mag;

        const cx = vp.x + nx * vp.w;
        const cy = vp.y + ny * vp.h;
        const ex = cx + dirX * len;
        const ey = cy + dirY * len;

        ctx.beginPath();
        ctx.moveTo(cx - dirX * len * 0.25, cy - dirY * len * 0.25);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Crisp micro arrowhead
        const head = Math.max(3, len * 0.28);
        const ang = Math.atan2(dirY, dirX);
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - head * Math.cos(ang - 0.5), ey - head * Math.sin(ang - 0.5));
        ctx.lineTo(ex - head * Math.cos(ang + 0.5), ey - head * Math.sin(ang + 0.5));
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawShockCurves(
    ctx: CanvasRenderingContext2D,
    vp: ViewportRect,
    curves: ShockCurve[]
  ): void {
    ctx.save();
    for (const curve of curves) {
      if (curve.points.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(vp.x + curve.points[0].x * vp.w, vp.y + curve.points[0].y * vp.h);

      if (curve.points.length === 2) {
        ctx.lineTo(vp.x + curve.points[1].x * vp.w, vp.y + curve.points[1].y * vp.h);
      } else {
        for (let i = 1; i < curve.points.length - 1; i++) {
          const xc =
            0.5 * (curve.points[i].x + curve.points[i + 1].x) * vp.w + vp.x;
          const yc =
            0.5 * (curve.points[i].y + curve.points[i + 1].y) * vp.h + vp.y;
          ctx.quadraticCurveTo(
            vp.x + curve.points[i].x * vp.w,
            vp.y + curve.points[i].y * vp.h,
            xc,
            yc
          );
        }
        const last = curve.points[curve.points.length - 1];
        ctx.lineTo(vp.x + last.x * vp.w, vp.y + last.y * vp.h);
      }

      if (curve.type === 'bow' || curve.type === 'oblique') {
        // Outer luminous shock front glow
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.32)';
        ctx.lineWidth = 6.0;
        ctx.stroke();

        // Razor-sharp shock discontinuity line
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.94)';
        ctx.lineWidth = 2.1;
        ctx.stroke();
      } else if (curve.type === 'expansion') {
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = `rgba(196, 181, 253, ${0.48 * curve.strength})`;
        ctx.lineWidth = 1.25;
        ctx.stroke();
      } else {
        // Mach cone
        ctx.setLineDash([7, 5]);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
        ctx.lineWidth = 1.45;
        ctx.stroke();
      }

      if (curve.label) {
        // Find a visible anchor point inside upper-mid domain for crisp telemetry label
        const targetPt =
          curve.type === 'bow'
            ? curve.points[Math.floor(curve.points.length * 0.28)]
            : curve.points[Math.floor(curve.points.length * 0.4)];
        if (
          targetPt &&
          targetPt.x > 0.04 &&
          targetPt.x < 0.9 &&
          targetPt.y > 0.08 &&
          targetPt.y < 0.92
        ) {
          const lx = vp.x + targetPt.x * vp.w + 8;
          const ly = vp.y + targetPt.y * vp.h - 6;
          ctx.setLineDash([]);
          ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          const tw = ctx.measureText(curve.label).width;
          ctx.fillStyle = 'rgba(6, 10, 19, 0.82)';
          ctx.fillRect(lx - 4, ly - 10, tw + 8, 14);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
          ctx.lineWidth = 0.8;
          ctx.strokeRect(lx - 4, ly - 10, tw + 8, 14);
          ctx.fillStyle = '#bae6fd';
          ctx.fillText(curve.label, lx, ly);
        }
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  /**
   * Anti-pixelation Rule #5:
   * Draws all built-in presets via crisp HiDPI vector paths, uploaded images at native
   * full resolution, and freehand strokes from the 960x400 smooth vector stroke canvas.
   * Never draws obstacles from the coarse 240x100 boolean physics Uint8Array.
   */
  private drawObstaclesHiDPI(
    ctx: CanvasRenderingContext2D,
    vp: ViewportRect,
    dpr: number,
    data: RenderContextData
  ): void {
    const { transform, uploadedAsset, maskManager, hoverPos, tool, isDraggingObstacle } = data;
    const hasErase = this.syncEraseMaskIfNeeded(maskManager);

    const drawTargetCtx = (targetCtx: CanvasRenderingContext2D, offX: number, offY: number) => {
      const localVp: ViewportRect = { x: offX, y: offY, w: vp.w, h: vp.h };

      // 1. Built-in geometric preset (smooth anti-aliased vector paths)
      if (
        transform.preset === 'cylinder' ||
        transform.preset === 'naca2412' ||
        transform.preset === 'wedge' ||
        transform.preset === 'plate'
      ) {
        this.drawVectorPreset(targetCtx, localVp, transform);
      }

      // 2. Uploaded PNG/JPG/SVG at native full resolution
      if (transform.preset === 'custom_image' && uploadedAsset) {
        targetCtx.save();
        const cx = localVp.x + transform.cxNorm * localVp.w;
        const cy = localVp.y + transform.cyNorm * localVp.h;
        targetCtx.translate(cx, cy);
        targetCtx.rotate((transform.rotationDeg * Math.PI) / 180);

        const baseH = localVp.h * 0.38 * transform.scale;
        const aspect =
          uploadedAsset.cutoutCanvas.width / Math.max(1, uploadedAsset.cutoutCanvas.height);
        const drawW = baseH * aspect;
        const drawH = baseH;

        targetCtx.shadowColor = 'rgba(56, 189, 248, 0.35)';
        targetCtx.shadowBlur = 8;
        targetCtx.drawImage(uploadedAsset.cutoutCanvas, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
        targetCtx.restore();
      }

      // 3. Smooth high-res freehand paint layer (960x400 -> HiDPI)
      if (maskManager.hasCustomPaint) {
        targetCtx.save();
        targetCtx.imageSmoothingEnabled = true;
        targetCtx.imageSmoothingQuality = 'high';
        targetCtx.drawImage(
          maskManager.freehandDisplayCanvas,
          localVp.x,
          localVp.y,
          localVp.w,
          localVp.h
        );
        targetCtx.restore();
      }
    };

    if (!hasErase) {
      drawTargetCtx(ctx, vp.x, vp.y);
    } else {
      // Composite HiDPI obstacles onto DPR-matched scratch canvas, then carve out erase strokes cleanly
      const pxW = Math.max(1, Math.round(vp.w * dpr));
      const pxH = Math.max(1, Math.round(vp.h * dpr));
      if (
        this.obstacleScratchCanvas.width !== pxW ||
        this.obstacleScratchCanvas.height !== pxH
      ) {
        this.obstacleScratchCanvas.width = pxW;
        this.obstacleScratchCanvas.height = pxH;
      }
      const sCtx = this.obstacleScratchCtx;
      sCtx.save();
      sCtx.setTransform(1, 0, 0, 1, 0, 0);
      sCtx.clearRect(0, 0, pxW, pxH);
      sCtx.scale(dpr, dpr);
      drawTargetCtx(sCtx, 0, 0);

      sCtx.globalCompositeOperation = 'destination-out';
      sCtx.drawImage(this.eraseMaskCanvas, 0, 0, vp.w, vp.h);
      sCtx.restore();

      ctx.save();
      ctx.drawImage(this.obstacleScratchCanvas, vp.x, vp.y, vp.w, vp.h);
      ctx.restore();
    }

    // Subtle selection/drag indicator around movable preset/image when hovered in Move mode
    if (
      tool === 'move' &&
      transform.preset !== 'freehand' &&
      (isDraggingObstacle ||
        (hoverPos.inside && maskManager.hitTestObstacle(hoverPos.normX, hoverPos.normY, transform)))
    ) {
      const cx = vp.x + transform.cxNorm * vp.w;
      const cy = vp.y + transform.cyNorm * vp.h;
      ctx.save();
      ctx.strokeStyle = isDraggingObstacle
        ? 'rgba(56, 189, 248, 0.9)'
        : 'rgba(148, 163, 184, 0.65)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      const boxR = vp.h * 0.22 * clamp(transform.scale, 0.5, 2.0);
      ctx.beginPath();
      ctx.arc(cx, cy, boxR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
  }

  private syncEraseMaskIfNeeded(maskManager: ObstacleMaskManager): boolean {
    if (!maskManager.hasCustomPaint) return false;
    if (this.lastEraseVersion === maskManager.version) {
      // Check quick cached opacity flag
      for (let i = 0; i < maskManager.paintOps.length; i += 4) {
        if (maskManager.paintOps[i] === 2) return true;
      }
      return false;
    }

    this.lastEraseVersion = maskManager.version;
    const ops = maskManager.paintOps;
    const data = this.eraseMaskImg.data;
    let foundErase = false;
    for (let i = 0; i < ops.length; i++) {
      const p = i * 4;
      if (ops[i] === 2) {
        foundErase = true;
        data[p] = 0;
        data[p + 1] = 0;
        data[p + 2] = 0;
        data[p + 3] = 255;
      } else {
        data[p + 3] = 0;
      }
    }
    if (foundErase) {
      this.eraseMaskCtx.putImageData(this.eraseMaskImg, 0, 0);
    }
    return foundErase;
  }

  private drawVectorPreset(
    ctx: CanvasRenderingContext2D,
    vp: ViewportRect,
    transform: ObstacleTransform
  ): void {
    const cx = vp.x + transform.cxNorm * vp.w;
    const cy = vp.y + transform.cyNorm * vp.h;
    const unitPx = vp.h; // isotropic 1.0 height = vp.h px

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((transform.rotationDeg * Math.PI) / 180);
    ctx.scale(transform.scale, transform.scale);

    // Metallic titanium/carbon-composite aerospace finish
    const grad = ctx.createLinearGradient(0, -unitPx * 0.16, 0, unitPx * 0.16);
    grad.addColorStop(0, '#475569');
    grad.addColorStop(0.35, '#1e293b');
    grad.addColorStop(1, '#0f172a');

    ctx.shadowColor = 'rgba(2, 6, 23, 0.75)';
    ctx.shadowBlur = 10;
    ctx.fillStyle = grad;
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.86)';
    ctx.lineWidth = 1.6 / Math.max(0.35, transform.scale);

    ctx.beginPath();
    if (transform.preset === 'cylinder') {
      ctx.arc(0, 0, 0.092 * unitPx, 0, Math.PI * 2);
    } else {
      const poly: Point2D[] =
        transform.preset === 'naca2412'
          ? getNaca2412Polygon(0.38, 72)
          : transform.preset === 'wedge'
            ? getSupersonicWedgePolygon(0.36)
            : getFlatPlatePolygon(0.34, 0.044);
      if (poly.length > 0) {
        ctx.moveTo(poly[0].x * unitPx, poly[0].y * unitPx);
        for (let i = 1; i < poly.length; i++) {
          ctx.lineTo(poly[i].x * unitPx, poly[i].y * unitPx);
        }
        ctx.closePath();
      }
    }
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.stroke();

    // Subtle centerline / chord marker on airfoil & wedge
    if (transform.preset === 'naca2412' || transform.preset === 'wedge') {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
      ctx.lineWidth = 0.85 / Math.max(0.35, transform.scale);
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(-0.16 * unitPx, 0);
      ctx.lineTo(0.18 * unitPx, 0);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  private drawNozzleOverlay(
    ctx: CanvasRenderingContext2D,
    vp: ViewportRect,
    params: SimulationParams
  ): void {
    const center = 0.5 + clamp(params.nozzleOffsetFrac, -0.4, 0.4);
    const halfSpan = clamp(params.nozzleWidthFrac, 0.15, 1.0) * 0.5;
    const yTop = vp.y + clamp(center - halfSpan, 0, 1) * vp.h;
    const yBot = vp.y + clamp(center + halfSpan, 0, 1) * vp.h;
    const yMid = 0.5 * (yTop + yBot);

    ctx.save();
    // Subtle dark baffle walls outside nozzle aperture when narrowed
    if (params.nozzleWidthFrac < 0.995) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      if (yTop > vp.y) {
        ctx.fillRect(vp.x, vp.y, 5, yTop - vp.y);
      }
      if (yBot < vp.y + vp.h) {
        ctx.fillRect(vp.x, yBot, 5, vp.y + vp.h - yBot);
      }
    }

    // Glowing cyan aperture bracket ticks
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(vp.x, yTop);
    ctx.lineTo(vp.x + 11, yTop);
    ctx.moveTo(vp.x, yBot);
    ctx.lineTo(vp.x + 11, yBot);
    ctx.stroke();

    // Small inlet velocity vector indicator showing impact angle (-30..+30 deg)
    const ang = (params.impactAngleDeg * Math.PI) / 180;
    const len = 24;
    const dx = Math.cos(ang) * len;
    const dy = Math.sin(ang) * len;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(vp.x + 4, yMid);
    ctx.lineTo(vp.x + 4 + dx, yMid + dy);
    ctx.stroke();

    ctx.fillStyle = 'rgba(56, 189, 248, 0.9)';
    ctx.beginPath();
    ctx.moveTo(vp.x + 4 + dx, yMid + dy);
    ctx.lineTo(
      vp.x + 4 + dx - 6 * Math.cos(ang - 0.45),
      yMid + dy - 6 * Math.sin(ang - 0.45)
    );
    ctx.lineTo(
      vp.x + 4 + dx - 6 * Math.cos(ang + 0.45),
      yMid + dy - 6 * Math.sin(ang + 0.45)
    );
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  private drawInteractionCursor(
    ctx: CanvasRenderingContext2D,
    vp: ViewportRect,
    data: RenderContextData
  ): void {
    const { hoverPos, tool, transform, probe } = data;
    if (!hoverPos.inside) return;

    const px = vp.x + hoverPos.normX * vp.w;
    const py = vp.y + hoverPos.normY * vp.h;

    ctx.save();
    if (tool === 'draw' || tool === 'erase') {
      const rPx = (transform.brushRadiusPx / LBM_NY) * vp.h;
      ctx.strokeStyle =
        tool === 'draw' ? 'rgba(56, 189, 248, 0.9)' : 'rgba(248, 113, 113, 0.9)';
      ctx.fillStyle =
        tool === 'draw' ? 'rgba(56, 189, 248, 0.14)' : 'rgba(248, 113, 113, 0.14)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px, py, rPx, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (probe && probe.active) {
      // Precision probe reticle
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.38)';
      ctx.lineWidth = 0.85;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px - 18, py);
      ctx.lineTo(px + 18, py);
      ctx.moveTo(px, py - 18);
      ctx.lineTo(px, py + 18);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Exports a high-resolution laboratory report PNG snapshot combining the HiDPI
   * wind tunnel scene with live telemetry metadata and labeled colorbar header/footer.
   */
  exportSnapshotPng(data: RenderContextData, telemetry: TelemetryData): void {
    const exportW = 1920;
    const headerH = 56;
    const tunnelH = 800; // exact 2.4:1 matching 1920x800
    const footerH = 44;
    const exportH = headerH + tunnelH + footerH;

    const out = document.createElement('canvas');
    out.width = exportW;
    out.height = exportH;
    const ctx = out.getContext('2d')!;

    ctx.fillStyle = '#050810';
    ctx.fillRect(0, 0, exportW, exportH);

    // Render tunnel scene cleanly onto dedicated offscreen canvas (since render() uses setTransform)
    const tunnelCanvas = document.createElement('canvas');
    tunnelCanvas.width = exportW;
    tunnelCanvas.height = tunnelH;
    const tCtx = tunnelCanvas.getContext('2d')!;
    this.render(tCtx, exportW, tunnelH, 1, data);
    ctx.drawImage(tunnelCanvas, 0, headerH);

    // Header Lab Telemetry Stamp
    const fluid = FLUIDS[data.params.fluid];
    ctx.fillStyle = '#090e1a';
    ctx.fillRect(0, 0, exportW, headerH);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.beginPath();
    ctx.moveTo(0, headerH - 0.5);
    ctx.lineTo(exportW, headerH - 0.5);
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 18px system-ui, -apple-system, sans-serif';
    ctx.fillText('AeroLab 2D — Fluid Flow & Aerodynamics Snapshot', 24, 34);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 13px ui-monospace, SFMono-Regular, Menlo, monospace';
    const metaText =
      `Fluid: ${fluid.name}  |  Regime: ${telemetry.flowState.toUpperCase()}  |  ` +
      `M∞ = ${telemetry.freestreamMach.toFixed(2)} (${data.params.speedMs.toFixed(1)} m/s)  |  ` +
      `Re = ${Math.round(telemetry.reynolds).toLocaleString('en-US')}  |  ` +
      `Angle = ${data.params.impactAngleDeg.toFixed(0)}°`;
    const mW = ctx.measureText(metaText).width;
    ctx.fillText(metaText, exportW - mW - 24, 34);

    // Footer legend bar
    ctx.fillStyle = '#090e1a';
    ctx.fillRect(0, headerH + tunnelH, exportW, footerH);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    const vizLabel =
      data.params.visualization === 'mach'
        ? `Field: Mach Number / Speed Gradient (0.00 → ${data.machScaleMax.toFixed(2)} M)`
        : data.params.visualization === 'vorticity'
          ? 'Field: Vorticity / Curl (Clockwise Cyan ↔ Counter-Clockwise Amber)'
          : data.params.visualization === 'divergence'
            ? 'Field: Divergence / ∇·u (Compression Magenta ↔ Expansion Teal)'
            : `Field: Time-Averaged Speed Aftermath (0.00 → ${data.machScaleMax.toFixed(2)} M)`;
    ctx.fillText(vizLabel, 24, headerH + tunnelH + 26);

    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
    const sW = ctx.measureText(stamp).width;
    ctx.fillText(stamp, exportW - sW - 24, headerH + tunnelH + 26);

    const url = out.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `aerolab-2d-${telemetry.flowState.toLowerCase()}-M${telemetry.freestreamMach.toFixed(2)}.png`;
    a.click();
  }
}

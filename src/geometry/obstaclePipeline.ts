import {
  FREEHAND_H,
  FREEHAND_W,
  LBM_NX,
  LBM_NY,
  SUPERSONIC_NX,
  SUPERSONIC_NY,
  clamp,
} from '../physics/constants';
import type { ObstaclePresetId, ObstacleTransform, UploadedImageAsset } from '../types/simulation';

export const DOMAIN_ASPECT = LBM_NX / LBM_NY; // 2.4

/**
 * CAD-Ready 2D Mask Architecture Hook.
 * Any external geometry source—including future 3D CAD (.STL) triangular mesh
 * cross-section slicing along plane Z—plugs directly into the solver by returning
 * a binary Uint8Array mask matching grid dimensions (1 = solid, 0 = fluid).
 */
export interface CadSliceMesh {
  triangles: Float32Array; // packed [x0,y0,z0, x1,y1,z1, x2,y2,z2, ...]
}

export function sliceSTLTo2DMaskHook(
  _mesh: CadSliceMesh,
  _sliceZ: number,
  nx: number = LBM_NX,
  ny: number = LBM_NY
): Uint8Array {
  // Architectural stub hook: future STL plane-triangle intersection + scanline fill
  // populates this exact Uint8Array buffer consumed by LbmSolver & SupersonicSolver.
  return new Uint8Array(nx * ny);
}

export interface Point2D {
  x: number;
  y: number;
}

/**
 * Computes exact NACA 2412 airfoil closed polygon in local isotropic units
 * centered around aerodynamic quarter-chord/mid-chord (x in [-0.5*L, +0.5*L]).
 */
export function getNaca2412Polygon(chordIso = 0.36, samples = 64): Point2D[] {
  const m = 0.02; // max camber 2%
  const p = 0.4; // location of max camber 40%
  const t = 0.12; // thickness 12%

  const upper: Point2D[] = [];
  const lower: Point2D[] = [];

  for (let i = 0; i <= samples; i++) {
    // Cosine spacing clusters points smoothly around rounded leading edge
    const beta = (Math.PI * i) / samples;
    const xc = 0.5 * (1 - Math.cos(beta));

    const yt =
      5 *
      t *
      (0.2969 * Math.sqrt(xc) -
        0.126 * xc -
        0.3516 * xc * xc +
        0.2843 * xc * xc * xc -
        0.1036 * xc * xc * xc * xc);

    let yc: number;
    let dycDx: number;
    if (xc < p) {
      yc = (m / (p * p)) * (2 * p * xc - xc * xc);
      dycDx = ((2 * m) / (p * p)) * (p - xc);
    } else {
      yc = (m / ((1 - p) * (1 - p))) * (1 - 2 * p + 2 * p * xc - xc * xc);
      dycDx = ((2 * m) / ((1 - p) * (1 - p))) * (p - xc);
    }

    const theta = Math.atan(dycDx);
    const xu = xc - yt * Math.sin(theta);
    const yu = yc + yt * Math.cos(theta);
    const xl = xc + yt * Math.sin(theta);
    const yl = yc - yt * Math.cos(theta);

    // Canvas y is downward, so positive camber (+yu) goes upward (-y)
    upper.push({ x: (xu - 0.45) * chordIso, y: -yu * chordIso });
    lower.push({ x: (xl - 0.45) * chordIso, y: -yl * chordIso });
  }

  // Combine LE -> upper -> TE -> lower -> LE
  const poly: Point2D[] = [...upper];
  for (let i = lower.length - 2; i >= 1; i--) {
    poly.push(lower[i]);
  }
  return poly;
}

/**
 * Supersonic double-wedge diamond airfoil (~16 deg leading half-angle)
 * ideal for demonstrating attached oblique shocks vs detached bow shocks.
 */
export function getSupersonicWedgePolygon(chordIso = 0.36): Point2D[] {
  const halfL = chordIso * 0.5;
  const maxHalfH = chordIso * 0.145; // ~16.2 deg half angle at leading apex
  const apexShoulderX = -halfL + chordIso * 0.45;
  return [
    { x: -halfL, y: 0 },
    { x: apexShoulderX, y: -maxHalfH },
    { x: halfL, y: 0 },
    { x: apexShoulderX, y: maxHalfH },
  ];
}

/**
 * Rounded-edge flat plate barrier.
 */
export function getFlatPlatePolygon(lengthIso = 0.34, thicknessIso = 0.042): Point2D[] {
  const hl = lengthIso * 0.5;
  const ht = thicknessIso * 0.5;
  const r = ht;
  const pts: Point2D[] = [];
  const arcSteps = 10;
  // Right end cap
  for (let i = 0; i <= arcSteps; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / arcSteps;
    pts.push({ x: hl - r + r * Math.cos(a), y: r * Math.sin(a) });
  }
  // Left end cap
  for (let i = 0; i <= arcSteps; i++) {
    const a = Math.PI / 2 + (Math.PI * i) / arcSteps;
    pts.push({ x: -(hl - r) + r * Math.cos(a), y: r * Math.sin(a) });
  }
  return pts;
}

/**
 * Transforms a world isotropic point into local unscaled/unrotated obstacle coordinates.
 * Positive rotationDeg rotates counterclockwise (aerodynamic pitch-up / nose-up).
 */
export function worldIsoToLocal(
  xIso: number,
  yIso: number,
  transform: ObstacleTransform
): Point2D {
  const cxIso = transform.cxNorm * DOMAIN_ASPECT;
  const cyIso = transform.cyNorm;
  const dx = xIso - cxIso;
  const dy = yIso - cyIso;

  // Counterclockwise positive rotationDeg -> canvas rotation = -rotationDeg
  const rad = (transform.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  // Inverse rotation by -rad is rotation by +rad in y-down? Wait:
  // Forward local->world with pitch-up angle +theta:
  // xW = xL * cos(theta) + yL * sin(theta)
  // yW = -xL * sin(theta) + yL * cos(theta)
  // Check: nose at xL = -0.5, yL = 0 with +15 deg -> xW < 0, yW > 0? Wait!
  // If nose is at -x (LEFT!), pitching NOSE UP means yW decreases (negative y in canvas)!
  // Let's check: for nose (-1, 0) to move UP (yW < 0) when theta > 0:
  // yW = -(-1)*sin(theta) = +sin(theta) -> WRONG! That moved DOWN!
  // For (-1, 0) to move UP (negative yW), we want clockwise? Wait:
  // Top-left is (-x, -y). Rotating (-1, 0) toward (-x, -y) is CLOCKWISE in screen coords!
  // Clockwise rotation by alpha in screen y-down:
  // xW = xL * cos(alpha) - yL * sin(alpha)
  // yW = xL * sin(alpha) + yL * cos(alpha)
  // Test (-1, 0) with alpha = +15 deg:
  // xW = -cos(15), yW = -sin(15) < 0 (NOSE MOVED UP!).
  // Test (+1, 0) tail with alpha = +15 deg:
  // xW = +cos(15), yW = +sin(15) > 0 (TAIL MOVED DOWN!).
  // YES! Clockwise in screen y-down = nose-up pitch for left-facing airfoils!
  const invScale = 1 / Math.max(transform.scale, 0.1);
  return {
    x: (dx * cos + dy * sin) * invScale,
    y: (-dx * sin + dy * cos) * invScale,
  };
}

function pointInPolygon(px: number, py: number, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Generates high-resolution anti-aliased cutout canvas for an uploaded image
 * using alpha or luminance thresholding + invert flag, keeping native crisp edges.
 */
export function buildImageCutoutCanvas(
  img: HTMLImageElement,
  hasAlpha: boolean,
  threshold: number,
  invert: boolean
): HTMLCanvasElement {
  const maxDim = 1024;
  const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height, 1));
  const w = Math.max(1, Math.round((img.naturalWidth || img.width) * ratio));
  const h = Math.max(1, Math.round((img.naturalHeight || img.height) * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  // Soft anti-aliased transition band around threshold (~14 levels)
  const feather = 14;

  let avgSolidLuma = 0;
  let solidCount = 0;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;

    const rawScore = hasAlpha ? a : 255 - luma;
    const score = invert ? 255 - rawScore : rawScore;
    const alphaFactor = clamp((score - (threshold - feather * 0.5)) / feather, 0, 1);

    if (alphaFactor <= 0.01) {
      data[i + 3] = 0;
    } else {
      data[i + 3] = Math.round(alphaFactor * 255);
      avgSolidLuma += luma;
      solidCount++;
    }
  }

  // If solid silhouette is nearly pitch black (invisible on dark wind-tunnel canvas),
  // lift dark tones subtly to a crisp gunmetal slate while preserving bright logos untouched.
  const meanLuma = solidCount > 0 ? avgSolidLuma / solidCount : 128;
  if (meanLuma < 45) {
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 0) {
        data[i] = Math.min(255, Math.round(data[i] * 0.55 + 58));
        data[i + 1] = Math.min(255, Math.round(data[i + 1] * 0.55 + 72));
        data[i + 2] = Math.min(255, Math.round(data[i + 2] * 0.55 + 94));
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

export async function loadUploadedImageAsset(
  file: File,
  threshold: number,
  invert: boolean
): Promise<UploadedImageAsset> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode uploaded image'));
      el.src = url;
    });

    // Probe alpha channel on small sample canvas
    const probeW = Math.min(256, Math.max(1, img.naturalWidth || img.width || 256));
    const probeH = Math.min(256, Math.max(1, img.naturalHeight || img.height || 256));
    const probe = document.createElement('canvas');
    probe.width = probeW;
    probe.height = probeH;
    const pCtx = probe.getContext('2d')!;
    pCtx.drawImage(img, 0, 0, probeW, probeH);
    const pData = pCtx.getImageData(0, 0, probeW, probeH).data;

    let transparentPixels = 0;
    const totalPixels = probeW * probeH;
    for (let i = 3; i < pData.length; i += 4) {
      if (pData[i] < 235) transparentPixels++;
    }
    const hasAlpha = transparentPixels > totalPixels * 0.02;

    const cutoutCanvas = buildImageCutoutCanvas(img, hasAlpha, threshold, invert);
    return {
      name: file.name,
      width: img.naturalWidth || img.width || 256,
      height: img.naturalHeight || img.height || 256,
      sourceImage: img,
      cutoutCanvas,
      hasAlpha,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Manages the unified CAD-ready 2D Uint8Array obstacle masks (240x100 & 480x200)
 * alongside the high-resolution freehand overlay canvas (960x400) for crisp anti-aliased rendering.
 */
export class ObstacleMaskManager {
  readonly lbmMask = new Uint8Array(LBM_NX * LBM_NY);
  readonly supersonicMask = new Uint8Array(SUPERSONIC_NX * SUPERSONIC_NY);

  // High-res user freehand draw/erase override state (at 960x400)
  // 0 = untouched (defer to preset/image), 1 = user-painted solid, 2 = user-erased fluid
  readonly paintOps = new Uint8Array(FREEHAND_W * FREEHAND_H);
  readonly freehandDisplayCanvas: HTMLCanvasElement;
  private freehandCtx: CanvasRenderingContext2D;

  // Rasterization helper for custom images into physics grid
  private imgGridCanvas: HTMLCanvasElement;
  private imgGridCtx: CanvasRenderingContext2D;

  version = 1;
  hasCustomPaint = false;

  constructor() {
    this.freehandDisplayCanvas = document.createElement('canvas');
    this.freehandDisplayCanvas.width = FREEHAND_W;
    this.freehandDisplayCanvas.height = FREEHAND_H;
    this.freehandCtx = this.freehandDisplayCanvas.getContext('2d')!;

    this.imgGridCanvas = document.createElement('canvas');
    this.imgGridCanvas.width = SUPERSONIC_NX;
    this.imgGridCanvas.height = SUPERSONIC_NY;
    this.imgGridCtx = this.imgGridCanvas.getContext('2d', { willReadFrequently: true })!;
  }

  clearFreehand(): void {
    this.paintOps.fill(0);
    this.freehandCtx.clearRect(0, 0, FREEHAND_W, FREEHAND_H);
    this.hasCustomPaint = false;
    this.version++;
  }

  /**
   * Paints or erases a smooth circular stroke segment in normalized domain coords [0..1, 0..1].
   */
  paintStroke(
    x0Norm: number,
    y0Norm: number,
    x1Norm: number,
    y1Norm: number,
    radiusLbmCells: number,
    mode: 'draw' | 'erase'
  ): void {
    const x0 = x0Norm * FREEHAND_W;
    const y0 = y0Norm * FREEHAND_H;
    const x1 = x1Norm * FREEHAND_W;
    const y1 = y1Norm * FREEHAND_H;
    const scaleToFreehand = FREEHAND_W / LBM_NX; // 4x
    const r = Math.max(2, radiusLbmCells * scaleToFreehand);
    const rSq = r * r;

    // 1. Update high-res anti-aliased visual freehand layer
    this.freehandCtx.save();
    this.freehandCtx.lineCap = 'round';
    this.freehandCtx.lineJoin = 'round';
    this.freehandCtx.lineWidth = r * 2;
    if (mode === 'draw') {
      this.freehandCtx.globalCompositeOperation = 'source-over';
      this.freehandCtx.strokeStyle = '#334155';
      this.freehandCtx.fillStyle = '#334155';
    } else {
      this.freehandCtx.globalCompositeOperation = 'destination-out';
      this.freehandCtx.strokeStyle = 'rgba(0,0,0,1)';
      this.freehandCtx.fillStyle = 'rgba(0,0,0,1)';
    }
    this.freehandCtx.beginPath();
    this.freehandCtx.moveTo(x0, y0);
    this.freehandCtx.lineTo(x1, y1);
    this.freehandCtx.stroke();
    this.freehandCtx.beginPath();
    this.freehandCtx.arc(x1, y1, r, 0, Math.PI * 2);
    this.freehandCtx.fill();
    this.freehandCtx.restore();

    // 2. Update high-res paintOps state for exact physics synchronization
    const minX = clamp(Math.floor(Math.min(x0, x1) - r - 1), 0, FREEHAND_W - 1);
    const maxX = clamp(Math.ceil(Math.max(x0, x1) + r + 1), 0, FREEHAND_W - 1);
    const minY = clamp(Math.floor(Math.min(y0, y1) - r - 1), 0, FREEHAND_H - 1);
    const maxY = clamp(Math.ceil(Math.max(y0, y1) + r + 1), 0, FREEHAND_H - 1);

    const dx = x1 - x0;
    const dy = y1 - y0;
    const lenSq = dx * dx + dy * dy;
    const val = mode === 'draw' ? 1 : 2;

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        let t = 0;
        if (lenSq > 1e-4) {
          t = clamp(((x - x0) * dx + (y - y0) * dy) / lenSq, 0, 1);
        }
        const px = x0 + t * dx;
        const py = y0 + t * dy;
        const dSq = (x - px) * (x - px) + (y - py) * (y - py);
        if (dSq <= rSq) {
          this.paintOps[y * FREEHAND_W + x] = val;
        }
      }
    }

    this.hasCustomPaint = true;
    this.version++;
  }

  /**
   * Rebuilds both the 480x200 supersonic mask and 240x100 LBM bounce-back mask
   * from the active preset/image transform plus any freehand draw/erase overrides.
   */
  rebuildMasks(
    transform: ObstacleTransform,
    uploadedAsset: UploadedImageAsset | null
  ): { solidCells: number } {
    const preset: ObstaclePresetId = transform.preset;

    // Reset high-res supersonic mask first
    this.supersonicMask.fill(0);

    if (preset === 'cylinder') {
      const radiusSq = 0.092 * 0.092;
      for (let y = 0; y < SUPERSONIC_NY; y++) {
        const yIso = (y + 0.5) / SUPERSONIC_NY;
        for (let x = 0; x < SUPERSONIC_NX; x++) {
          const xIso = ((x + 0.5) / SUPERSONIC_NX) * DOMAIN_ASPECT;
          const local = worldIsoToLocal(xIso, yIso, transform);
          if (local.x * local.x + local.y * local.y <= radiusSq) {
            this.supersonicMask[y * SUPERSONIC_NX + x] = 1;
          }
        }
      }
    } else if (preset === 'naca2412' || preset === 'wedge' || preset === 'plate') {
      const poly =
        preset === 'naca2412'
          ? getNaca2412Polygon(0.38, 64)
          : preset === 'wedge'
            ? getSupersonicWedgePolygon(0.36)
            : getFlatPlatePolygon(0.34, 0.044);

      for (let y = 0; y < SUPERSONIC_NY; y++) {
        const yIso = (y + 0.5) / SUPERSONIC_NY;
        for (let x = 0; x < SUPERSONIC_NX; x++) {
          const xIso = ((x + 0.5) / SUPERSONIC_NX) * DOMAIN_ASPECT;
          const local = worldIsoToLocal(xIso, yIso, transform);
          if (pointInPolygon(local.x, local.y, poly)) {
            this.supersonicMask[y * SUPERSONIC_NX + x] = 1;
          }
        }
      }
    } else if (preset === 'custom_image' && uploadedAsset) {
      // Rasterize the high-res cutout image onto 480x200 mask with identical transform
      const ctx = this.imgGridCtx;
      ctx.clearRect(0, 0, SUPERSONIC_NX, SUPERSONIC_NY);
      ctx.save();
      ctx.translate(transform.cxNorm * SUPERSONIC_NX, transform.cyNorm * SUPERSONIC_NY);
      ctx.rotate((transform.rotationDeg * Math.PI) / 180);

      // Fit base image nicely to ~38% of tunnel height before scale
      const baseH = SUPERSONIC_NY * 0.38 * transform.scale;
      const aspect =
        uploadedAsset.cutoutCanvas.width / Math.max(1, uploadedAsset.cutoutCanvas.height);
      const drawW = baseH * aspect;
      const drawH = baseH;
      ctx.drawImage(uploadedAsset.cutoutCanvas, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
      ctx.restore();

      const pixels = ctx.getImageData(0, 0, SUPERSONIC_NX, SUPERSONIC_NY).data;
      for (let i = 0; i < this.supersonicMask.length; i++) {
        if (pixels[i * 4 + 3] >= 120) {
          this.supersonicMask[i] = 1;
        }
      }
    }

    // Apply freehand paint/erase overrides (960x400 -> 480x200 2x2 subsampling)
    if (this.hasCustomPaint) {
      for (let y = 0; y < SUPERSONIC_NY; y++) {
        const fy = y * 2;
        for (let x = 0; x < SUPERSONIC_NX; x++) {
          const fx = x * 2;
          // Check 2x2 block in paintOps; last non-zero wins (prioritize erase/draw cleanly)
          const op0 = this.paintOps[fy * FREEHAND_W + fx];
          const op1 = this.paintOps[fy * FREEHAND_W + fx + 1];
          const op2 = this.paintOps[(fy + 1) * FREEHAND_W + fx];
          const op3 = this.paintOps[(fy + 1) * FREEHAND_W + fx + 1];
          const op = op0 || op1 || op2 || op3;
          if (op === 1) {
            this.supersonicMask[y * SUPERSONIC_NX + x] = 1;
          } else if (op === 2) {
            this.supersonicMask[y * SUPERSONIC_NX + x] = 0;
          }
        }
      }
    }

    // Keep inlet column (x=0..1) and outlet column (x=NX-1) clear so flow BCs never stall
    for (let y = 0; y < SUPERSONIC_NY; y++) {
      this.supersonicMask[y * SUPERSONIC_NX] = 0;
      this.supersonicMask[y * SUPERSONIC_NX + 1] = 0;
      this.supersonicMask[y * SUPERSONIC_NX + (SUPERSONIC_NX - 1)] = 0;
    }

    // Downsample 480x200 -> 240x100 LBM Uint8Array mask cleanly
    let solidCells = 0;
    for (let y = 0; y < LBM_NY; y++) {
      const sy = y * 2;
      for (let x = 0; x < LBM_NX; x++) {
        const sx = x * 2;
        const count =
          this.supersonicMask[sy * SUPERSONIC_NX + sx] +
          this.supersonicMask[sy * SUPERSONIC_NX + sx + 1] +
          this.supersonicMask[(sy + 1) * SUPERSONIC_NX + sx] +
          this.supersonicMask[(sy + 1) * SUPERSONIC_NX + sx + 1];
        const isSolid = count >= 2 ? 1 : 0;
        const idx = y * LBM_NX + x;
        this.lbmMask[idx] = isSolid;
        if (isSolid) solidCells++;
      }
    }

    return { solidCells };
  }

  /**
   * Hit-tests whether a normalized cursor position [0..1, 0..1] is inside or near
   * the current movable obstacle for intuitive click-and-drag repositioning.
   */
  hitTestObstacle(normX: number, normY: number, transform: ObstacleTransform): boolean {
    if (transform.preset === 'freehand') return false;
    const xIso = normX * DOMAIN_ASPECT;
    const yIso = normY;
    const local = worldIsoToLocal(xIso, yIso, transform);
    if (transform.preset === 'cylinder') {
      return local.x * local.x + local.y * local.y <= 0.12 * 0.12;
    }
    if (transform.preset === 'naca2412' || transform.preset === 'wedge' || transform.preset === 'plate') {
      return Math.abs(local.x) <= 0.24 && Math.abs(local.y) <= 0.11;
    }
    if (transform.preset === 'custom_image') {
      return Math.abs(local.x) <= 0.28 && Math.abs(local.y) <= 0.25;
    }
    return false;
  }
}

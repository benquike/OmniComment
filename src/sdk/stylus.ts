import type { InkPoint, InkStroke, PdfRect } from '../core/types';

export interface SurfaceRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface StylusRecorderOptions {
  /** Target DOM element (e.g., PDF page overlay or document container) */
  target: {
    addEventListener(type: string, listener: (ev: any) => void, options?: any): void;
    removeEventListener(type: string, listener: (ev: any) => void, options?: any): void;
    getBoundingClientRect(): SurfaceRect;
    setPointerCapture?(pointerId: number): void;
    releasePointerCapture?(pointerId: number): void;
  };
  /** Stroke color (default '#ef4444') */
  color?: string;
  /** Base stroke width in px (default 2.5) */
  width?: number;
  /** Pen vs translucent highlighter tool (default 'pen') */
  tool?: 'pen' | 'highlighter';
  /** When false (default), only accepts pointerType === 'pen'. Set true to allow mouse/touch fallback. */
  allowAllPointers?: boolean;
  /** Optional simplification tolerance in normalized [0..1] units (default 0.0015) */
  simplifyEpsilon?: number;
  onStrokeStart?: (stroke: InkStroke) => void;
  onStrokeMove?: (stroke: InkStroke) => void;
  onStrokeComplete: (stroke: InkStroke) => void;
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

// Invariant: Converts a client-space pointer coordinate into normalized [0, 1] surface coordinates.
// Why: Normalized coordinates stay zoom- and resize-invariant across PDF pages and responsive layouts.
// Example: normalizePointerPoint(150, 200, { left: 100, top: 100, width: 200, height: 400 }, 0.6) -> { x: 0.25, y: 0.25, pressure: 0.6 }
export function normalizePointerPoint(
  clientX: number,
  clientY: number,
  rect: SurfaceRect,
  pressure?: number,
  tiltX?: number,
  tiltY?: number
): InkPoint {
  const x = rect.width > 0 ? clamp01((clientX - rect.left) / rect.width) : 0;
  const y = rect.height > 0 ? clamp01((clientY - rect.top) / rect.height) : 0;
  const pt: InkPoint = {
    x: Number(x.toFixed(5)),
    y: Number(y.toFixed(5))
  };
  if (typeof pressure === 'number' && Number.isFinite(pressure) && pressure > 0) {
    pt.pressure = Number(clamp01(pressure).toFixed(3));
  }
  if (typeof tiltX === 'number' && Number.isFinite(tiltX) && tiltX !== 0) {
    pt.tiltX = Math.round(tiltX);
  }
  if (typeof tiltY === 'number' && Number.isFinite(tiltY) && tiltY !== 0) {
    pt.tiltY = Math.round(tiltY);
  }
  return pt;
}

function perpendicularDistance(pt: InkPoint, a: InkPoint, b: InkPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(pt.x - a.x, pt.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
  return Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
}

// Invariant: Ramer-Douglas-Peucker simplification preserves stroke endpoints and curvature within epsilon.
// Why: Raw 120Hz/240Hz stylus streams bloat JSON storage; simplifying keeps strokes compact and fast.
// Example: simplifyInkPoints(denseLine, 0.002) -> keeps start/end and key inflection points.
export function simplifyInkPoints(points: InkPoint[], epsilon = 0.0015): InkPoint[] {
  if (points.length <= 2 || epsilon <= 0) {
    return points.slice();
  }
  let maxDist = 0;
  let splitIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }
  if (maxDist > epsilon) {
    const left = simplifyInkPoints(points.slice(0, splitIdx + 1), epsilon);
    const right = simplifyInkPoints(points.slice(splitIdx), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

// Invariant: Computes effective stroke width scaled by average pen pressure.
// Why: Gives natural line-weight variation for pressure-sensitive styluses while remaining bounded.
// Example: computePressureWidth(2.5, [{ x: 0, y: 0, pressure: 0.8 }]) -> 2.75
export function computePressureWidth(baseWidth: number, points: InkPoint[]): number {
  const pressures = points
    .map(p => p.pressure)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p) && p > 0);
  if (pressures.length === 0) {
    return baseWidth;
  }
  const avg = pressures.reduce((acc, v) => acc + v, 0) / pressures.length;
  return Number((baseWidth * (0.6 + avg * 0.8)).toFixed(2));
}

// Invariant: Converts normalized InkStroke points into a smooth quadratic SVG path in target pixel space.
// Why: Provides crisp vector rendering across any zoom level without jagged polyline corners.
// Example: inkStrokeToSvgPath(stroke, 800, 1000) -> 'M 100.0 200.0 Q ...'
export function inkStrokeToSvgPath(stroke: InkStroke, width: number, height: number): string {
  const pts = stroke.points || [];
  if (pts.length === 0 || width <= 0 || height <= 0) {
    return '';
  }
  const px = (p: InkPoint) => `${(p.x * width).toFixed(1)} ${(p.y * height).toFixed(1)}`;
  if (pts.length === 1) {
    const x = (pts[0].x * width).toFixed(1);
    const y = (pts[0].y * height).toFixed(1);
    return `M ${x} ${y} L ${(Number(x) + 0.5).toFixed(1)} ${y}`;
  }
  let d = `M ${px(pts[0])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = (((pts[i].x + pts[i + 1].x) / 2) * width).toFixed(1);
    const midY = (((pts[i].y + pts[i + 1].y) / 2) * height).toFixed(1);
    d += ` Q ${px(pts[i])} ${midX} ${midY}`;
  }
  d += ` L ${px(pts[pts.length - 1])}`;
  return d;
}

// Invariant: Computes the tight normalized bounding box enclosing all strokes in an ink annotation.
// Why: Allows connector lines, card sorting, and viewport scrolling to treat ink annotations like rect anchors.
// Example: computeInkBoundingRect([stroke]) -> { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }
export function computeInkBoundingRect(strokes: InkStroke[]): PdfRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    for (const p of s.points || []) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) {
    return null;
  }
  return {
    x: Number(clamp01(minX).toFixed(5)),
    y: Number(clamp01(minY).toFixed(5)),
    w: Number(Math.max(0.005, clamp01(maxX - minX)).toFixed(5)),
    h: Number(Math.max(0.005, clamp01(maxY - minY)).toFixed(5))
  };
}

// Invariant: Captures stylus (pointerType === 'pen') or fallback pointer strokes and emits simplified InkStrokes.
// Why: Provides a reusable, zero-dependency DOM pointer capture controller for any web/PDF/canvas surface.
// Example: const rec = createStylusStrokeRecorder({ target, onStrokeComplete: s => saveInk(s) });
export function createStylusStrokeRecorder(options: StylusRecorderOptions): { dispose(): void } {
  const {
    target,
    color = '#ef4444',
    width = 2.5,
    tool = 'pen',
    allowAllPointers = false,
    simplifyEpsilon = 0.0015,
    onStrokeStart,
    onStrokeMove,
    onStrokeComplete
  } = options;

  let activePointerId: number | null = null;
  let activeStroke: InkStroke | null = null;

  const acceptsPointer = (e: any): boolean => {
    if (!e) return false;
    if (allowAllPointers) return true;
    return e.pointerType === 'pen';
  };

  const onPointerDown = (e: any) => {
    if (activePointerId !== null || !acceptsPointer(e)) return;
    if (typeof e.button === 'number' && e.button !== 0 && e.pointerType !== 'pen') return;
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 1;
    activePointerId = pid;
    try {
      target.setPointerCapture?.(pid);
    } catch {
      // Ignore synthetic PointerEvents without active capture support
    }
    const rect = target.getBoundingClientRect();
    const pt = normalizePointerPoint(e.clientX, e.clientY, rect, e.pressure, e.tiltX, e.tiltY);
    activeStroke = { color, width, tool, points: [pt] };
    onStrokeStart?.(activeStroke);
  };

  const onPointerMove = (e: any) => {
    if (activePointerId === null || !activeStroke) return;
    if (typeof e.pointerId === 'number' && e.pointerId !== activePointerId) return;
    const rect = target.getBoundingClientRect();
    const pt = normalizePointerPoint(e.clientX, e.clientY, rect, e.pressure, e.tiltX, e.tiltY);
    const prev = activeStroke.points[activeStroke.points.length - 1];
    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.0008) {
      return;
    }
    activeStroke.points.push(pt);
    onStrokeMove?.(activeStroke);
  };

  const finishStroke = (e: any) => {
    if (activePointerId === null || !activeStroke) return;
    if (typeof e.pointerId === 'number' && e.pointerId !== activePointerId) return;
    try {
      target.releasePointerCapture?.(activePointerId);
    } catch {
      // Ignore
    }
    const simplified: InkStroke = {
      ...activeStroke,
      points: simplifyInkPoints(activeStroke.points, simplifyEpsilon)
    };
    activePointerId = null;
    activeStroke = null;
    onStrokeComplete(simplified);
  };

  target.addEventListener('pointerdown', onPointerDown);
  target.addEventListener('pointermove', onPointerMove);
  target.addEventListener('pointerup', finishStroke);
  target.addEventListener('pointercancel', finishStroke);

  return {
    dispose() {
      target.removeEventListener('pointerdown', onPointerDown);
      target.removeEventListener('pointermove', onPointerMove);
      target.removeEventListener('pointerup', finishStroke);
      target.removeEventListener('pointercancel', finishStroke);
    }
  };
}

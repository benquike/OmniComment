import type { InkPoint, InkStroke } from '../core/types';

export interface StrokeBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export interface StrokeGroup {
  strokes: InkStroke[];
  box: StrokeBox;
}

function getStrokeBox(strokes: InkStroke[]): StrokeBox {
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
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0, cx: 0, cy: 0 };
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0.001, maxX - minX),
    height: Math.max(0.001, maxY - minY),
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2
  };
}

function isHorizontalBar(s: InkStroke): boolean {
  const b = getStrokeBox([s]);
  return b.width > b.height * 3.2 && b.width > 0.03;
}

function isVerticalBar(s: InkStroke): boolean {
  const b = getStrokeBox([s]);
  return b.height > b.width * 3.0 && b.height > 0.03;
}

function isClosedLoop(s: InkStroke): boolean {
  const pts = s.points || [];
  if (pts.length < 5) return false;
  const b = getStrokeBox([s]);
  const start = pts[0];
  const end = pts[pts.length - 1];
  const gap = Math.hypot(end.x - start.x, end.y - start.y);
  return gap < Math.max(b.width, b.height) * 0.45 && b.height > 0.02 && b.width > 0.015;
}

function directionChanges(pts: InkPoint[]): number {
  if (pts.length < 3) return 0;
  let changes = 0;
  let prevAngle: number | null = null;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - pts[i - 1].x;
    const dy = pts[i].y - pts[i - 1].y;
    if (Math.hypot(dx, dy) < 0.004) continue;
    const angle = Math.atan2(dy, dx);
    if (prevAngle !== null) {
      let diff = Math.abs(angle - prevAngle);
      if (diff > Math.PI) diff = 2 * Math.PI - diff;
      if (diff > Math.PI / 3) changes++;
    }
    prevAngle = angle;
  }
  return changes;
}

// Invariant: Classifies a spatially grouped set of handwritten strokes into a LaTeX symbol token.
// Why: Enables offline, zero-dependency handwritten math recognition for stylus input.
// Example: recognizeSymbolFromStrokes([horiz1, horiz2]) -> '='
export function recognizeSymbolFromStrokes(strokes: InkStroke[]): string {
  if (!strokes || strokes.length === 0) return '';
  const box = getStrokeBox(strokes);

  if (strokes.length === 1) {
    const s = strokes[0];
    const pts = s.points || [];
    if (pts.length === 0) return '';
    if (isHorizontalBar(s)) return '-';
    if (isVerticalBar(s)) return '1';
    if (isClosedLoop(s)) return '0';

    const start = pts[0];
    const end = pts[pts.length - 1];
    const minY = box.minY;
    const midIdx = pts.findIndex(p => p.y <= minY + box.height * 0.15);
    const maxYIdx = pts.findIndex(p => p.y >= box.maxY - box.height * 0.15);
    const bends = directionChanges(pts);

    // Square root check: starts mid-left, drops to bottom, rises steeply to top-right, then extends right
    if (
      pts.length >= 4 &&
      start.x < box.minX + box.width * 0.25 &&
      end.x > box.maxX - box.width * 0.15 &&
      end.y < box.minY + box.height * 0.3 &&
      maxYIdx > 0 &&
      maxYIdx < pts.length - 1
    ) {
      return '\\sqrt';
    }

    // Integral / S-like tall curve
    if (box.height > box.width * 2.2 && start.y < box.cy && end.y > box.cy && bends >= 1) {
      return '\\int';
    }

    // Less-than / greater-than chevron
    if (bends === 1 && box.width > 0.02 && box.height > 0.02) {
      const mid = pts[Math.floor(pts.length / 2)];
      if (mid.x < start.x && mid.x < end.x) return '<';
      if (mid.x > start.x && mid.x > end.x) return '>';
      if (start.y < box.minY + box.height * 0.3 && end.y > box.maxY - box.height * 0.3) return '7';
    }

    // 'c' open left curve
    if (start.x > box.cx && end.x > box.cx && start.y < box.cy && end.y > box.cy) {
      return 'c';
    }

    // '2': top-left -> top-right -> bottom-left -> bottom-right
    if (
      start.y < box.cy &&
      end.y > box.cy &&
      end.x > box.cx &&
      bends >= 2 &&
      midIdx >= 0
    ) {
      return '2';
    }

    return 'x';
  }

  if (strokes.length === 2) {
    const [a, b] = strokes;
    const ba = getStrokeBox([a]);
    const bb = getStrokeBox([b]);

    // '=': two stacked horizontal bars
    if (isHorizontalBar(a) && isHorizontalBar(b)) {
      return '=';
    }

    // '+': one horizontal + one vertical intersecting near center
    if ((isHorizontalBar(a) && isVerticalBar(b)) || (isVerticalBar(a) && isHorizontalBar(b))) {
      return '+';
    }

    // 'x' or '\times': two diagonal strokes crossing
    const pa = a.points || [];
    const pb = b.points || [];
    if (pa.length >= 2 && pb.length >= 2) {
      const da = (pa[pa.length - 1].y - pa[0].y) * (pa[pa.length - 1].x - pa[0].x);
      const db = (pb[pb.length - 1].y - pb[0].y) * (pb[pb.length - 1].x - pb[0].x);
      if (da * db < 0 && Math.abs(ba.cx - bb.cx) < Math.max(ba.width, bb.width) * 0.6) {
        return 'x';
      }
    }

    // 't' or 'i'
    if (ba.height > ba.width * 2 || bb.height > bb.width * 2) {
      return 't';
    }
  }

  if (strokes.length === 3) {
    const horizCount = strokes.filter(isHorizontalBar).length;
    const vertCount = strokes.filter(isVerticalBar).length;
    if (horizCount === 1 && vertCount === 2) return '\\pi';
    if (horizCount >= 2) return '\\sum';
  }

  return 'x';
}

function groupOverlappingStrokes(strokes: InkStroke[]): StrokeGroup[] {
  const sorted = strokes
    .filter(s => s.points && s.points.length > 0)
    .map(s => ({ stroke: s, box: getStrokeBox([s]) }))
    .sort((a, b) => a.box.minX - b.box.minX);

  const groups: StrokeGroup[] = [];
  for (const item of sorted) {
    let merged = false;
    for (const g of groups) {
      const horizOverlap =
        Math.min(g.box.maxX, item.box.maxX) - Math.max(g.box.minX, item.box.minX);
      const minW = Math.min(g.box.width, item.box.width);
      // Merge strokes that overlap horizontally (e.g. '=', '+', 'x', '\pi') unless one is a wide fraction bar
      const eitherIsWideFractionBar =
        (isHorizontalBar(item.stroke) && item.box.width > g.box.width * 1.6) ||
        (g.strokes.length === 1 && isHorizontalBar(g.strokes[0]) && g.box.width > item.box.width * 1.6);
      if (!eitherIsWideFractionBar && horizOverlap > -0.01 && (horizOverlap > minW * 0.25 || Math.abs(g.box.cx - item.box.cx) < 0.03)) {
        g.strokes.push(item.stroke);
        g.box = getStrokeBox(g.strokes);
        merged = true;
        break;
      }
    }
    if (!merged) {
      groups.push({ strokes: [item.stroke], box: item.box });
    }
  }
  return groups.sort((a, b) => a.box.minX - b.box.minX);
}

// Invariant: Converts a sequence of handwritten InkStrokes into a LaTeX math expression, detecting fractions and superscripts/subscripts.
// Why: Gives stylus users an offline handwriting-to-LaTeX math input workflow inside comments and notes.
// Example: recognizeMathStrokesToLatex(strokesForFrac) -> '\\frac{1}{2}'
export function recognizeMathStrokesToLatex(strokes: InkStroke[]): string {
  if (!strokes || strokes.length === 0) return '';

  // Detect wide horizontal fraction bar with strokes above and below it
  const barIdx = strokes.findIndex(s => {
    if (!isHorizontalBar(s)) return false;
    const barBox = getStrokeBox([s]);
    const above = strokes.filter(other => other !== s && getStrokeBox([other]).cy < barBox.minY && getStrokeBox([other]).cx >= barBox.minX - 0.05 && getStrokeBox([other]).cx <= barBox.maxX + 0.05);
    const below = strokes.filter(other => other !== s && getStrokeBox([other]).cy > barBox.maxY && getStrokeBox([other]).cx >= barBox.minX - 0.05 && getStrokeBox([other]).cx <= barBox.maxX + 0.05);
    return above.length > 0 && below.length > 0;
  });

  if (barIdx !== -1) {
    const bar = strokes[barIdx];
    const barBox = getStrokeBox([bar]);
    const leftStrokes: InkStroke[] = [];
    const numStrokes: InkStroke[] = [];
    const denStrokes: InkStroke[] = [];
    const rightStrokes: InkStroke[] = [];
    for (const s of strokes) {
      if (s === bar) continue;
      const b = getStrokeBox([s]);
      if (b.maxX < barBox.minX - 0.01) leftStrokes.push(s);
      else if (b.minX > barBox.maxX + 0.01) rightStrokes.push(s);
      else if (b.cy < barBox.minY) numStrokes.push(s);
      else denStrokes.push(s);
    }
    const left = leftStrokes.length ? recognizeMathStrokesToLatex(leftStrokes) + ' ' : '';
    const num = recognizeMathStrokesToLatex(numStrokes);
    const den = recognizeMathStrokesToLatex(denStrokes);
    const right = rightStrokes.length ? ' ' + recognizeMathStrokesToLatex(rightStrokes) : '';
    return `${left}\\frac{${num}}{${den}}${right}`.trim();
  }

  const groups = groupOverlappingStrokes(strokes);
  if (groups.length === 0) return '';

  const tokens: string[] = [];
  let baseBox: StrokeBox | null = null;
  for (const g of groups) {
    const sym = recognizeSymbolFromStrokes(g.strokes);
    if (baseBox && g.box.maxY < baseBox.cy - baseBox.height * 0.05 && g.box.height < baseBox.height * 0.85) {
      tokens.push(`^{${sym}}`);
    } else if (baseBox && g.box.minY > baseBox.cy + baseBox.height * 0.05 && g.box.height < baseBox.height * 0.85) {
      tokens.push(`_{${sym}}`);
    } else {
      tokens.push(sym);
      baseBox = g.box;
    }
  }

  return tokens
    .join(' ')
    .replace(/\s+\^/g, '^')
    .replace(/\s+_/g, '_')
    .trim();
}

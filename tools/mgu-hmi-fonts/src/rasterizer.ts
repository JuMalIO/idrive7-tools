/**
 * A glyph's outline drawn as 8-bit coverage (alpha): exact area coverage per pixel, from the signed area each edge
 * leaves in the pixels it crosses (the method of font-rs and stb_truetype's newer rasteriser), so the edges are
 * anti-aliased without sampling. Not hinted: stems are not snapped to the pixel grid, as FreeType's hinter does for
 * the PC's baked atlases (the difference is small at the sizes the apps draw: 20 px and up).
 */
import { Outline } from './truetype';

interface Point {
  x: number;
  y: number;
}

export interface GlyphBitmap {
  /** the bitmap's box relative to the pen on the baseline, whole pixels, y down (a capital's top is negative) */
  left: number;
  top: number;
  width: number;
  height: number;
  /** width x height, 8-bit coverage, rows top-down */
  alpha: Buffer;
}

/** a curve is cut into straight pieces no further than this (px) from it */
const FLATNESS_PX = 0.05;
/** a curve is never cut into more pieces than this */
const MAX_CURVE_PIECES = 64;

/**
 * pixelsPerUnit: the size in px over the font's units per em. Null for a glyph without ink (a space).
 */
export function rasterize(
  outline: Outline,
  pixelsPerUnit: number
): GlyphBitmap | null {
  const polygons = outline
    .map((contour) => flattenContour(contour, pixelsPerUnit))
    .filter((polygon) => polygon.length >= 3);

  if (polygons.length === 0) {
    return null;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const polygon of polygons) {
    for (const point of polygon) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
  }

  const left = Math.floor(minX);
  const top = Math.floor(minY);
  const width = Math.ceil(maxX) - left;
  const height = Math.ceil(maxY) - top;

  if (width <= 0 || height <= 0) {
    return null;
  }

  // two spare columns: an edge ending on the box's right side writes one pixel beyond it
  const stride = width + 2;
  const area = new Float32Array(stride * height + 2);

  for (const polygon of polygons) {
    for (let i = 0; i < polygon.length; i++) {
      const from = polygon[i];
      const to = polygon[(i + 1) % polygon.length];

      if (!from || !to) {
        continue;
      }

      addEdge(
        area,
        stride,
        height,
        { x: from.x - left, y: from.y - top },
        { x: to.x - left, y: to.y - top }
      );
    }
  }

  const alpha = Buffer.alloc(width * height);

  for (let row = 0; row < height; row++) {
    let sum = 0;

    for (let column = 0; column < width; column++) {
      sum += area[row * stride + column] ?? 0;
      const coverage = Math.min(Math.abs(sum), 1);
      alpha[row * width + column] = Math.round(coverage * 255);
    }
  }

  return { left, top, width, height, alpha };
}

/** a contour's points (font units, y up) as a polygon in pixels (y down), curves cut into straight pieces */
function flattenContour(
  contour: Outline[number],
  pixelsPerUnit: number
): Point[] {
  const count = contour.length;

  if (count < 2) {
    return [];
  }

  const points = contour.map((p) => ({
    x: p.x * pixelsPerUnit,
    y: -p.y * pixelsPerUnit,
    onCurve: p.onCurve,
  }));

  // start on the curve: the first on-curve point, else the middle between two control points
  let startIndex = points.findIndex((p) => p.onCurve);
  let start: Point;

  if (startIndex >= 0) {
    start = points[startIndex] as Point;
  } else {
    const first = points[0] as Point;
    const last = points[count - 1] as Point;
    start = { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 };
    startIndex = -1;
  }

  const polygon: Point[] = [start];
  let pen = start;
  let control: Point | null = null;

  // the points after the start, round to the start again
  const afterStart = startIndex >= 0 ? startIndex + 1 : 0;
  const remaining = startIndex >= 0 ? count - 1 : count;

  for (let step = 0; step < remaining; step++) {
    const point = points[(afterStart + step) % count];

    if (!point) {
      continue;
    }

    if (point.onCurve) {
      if (control) {
        addCurve(polygon, pen, control, point);
        control = null;
      } else {
        polygon.push({ x: point.x, y: point.y });
      }

      pen = point;
    } else {
      if (control) {
        // two control points in a row: the curve ends in the middle between them
        const middle = {
          x: (control.x + point.x) / 2,
          y: (control.y + point.y) / 2,
        };
        addCurve(polygon, pen, control, middle);
        pen = middle;
      }

      control = point;
    }
  }

  if (control) {
    addCurve(polygon, pen, control, start);
  }

  return polygon;
}

/** a quadratic curve from `from` over `control` to `to`, as straight pieces added to the polygon (the end included) */
function addCurve(
  polygon: Point[],
  from: Point,
  control: Point,
  to: Point
): void {
  // the control point's distance from the chord's middle bounds the curve's distance from the chord
  const deviation = Math.hypot(
    from.x - 2 * control.x + to.x,
    from.y - 2 * control.y + to.y
  );
  const pieces = Math.min(
    MAX_CURVE_PIECES,
    Math.max(1, Math.ceil(Math.sqrt(deviation / (4 * FLATNESS_PX))))
  );

  for (let i = 1; i <= pieces; i++) {
    const t = i / pieces;
    const u = 1 - t;
    polygon.push({
      x: u * u * from.x + 2 * u * t * control.x + t * t * to.x,
      y: u * u * from.y + 2 * u * t * control.y + t * t * to.y,
    });
  }
}

/** one edge's signed area into the pixels it crosses (rows 0..height-1, columns from 0) */
function addEdge(
  area: Float32Array,
  stride: number,
  height: number,
  from: Point,
  to: Point
): void {
  if (from.y === to.y) {
    return;
  }

  const direction = from.y < to.y ? 1 : -1;
  const top = from.y < to.y ? from : to;
  const bottom = from.y < to.y ? to : from;
  const slope = (bottom.x - top.x) / (bottom.y - top.y);
  // the box starts at the outline's leftmost point: a rounding error must not put an edge left of column 0
  let x = Math.max(0, top.x);
  const firstRow = Math.max(0, Math.floor(top.y));
  const lastRow = Math.min(height, Math.ceil(bottom.y));

  if (top.y < 0) {
    x -= top.y * slope;
  }

  for (let row = firstRow; row < lastRow; row++) {
    const rowStart = row * stride;
    const dy = Math.min(row + 1, bottom.y) - Math.max(row, top.y);
    const nextX = Math.max(0, x + slope * dy);
    const signedDy = dy * direction;
    const xLow = Math.min(x, nextX);
    const xHigh = Math.max(x, nextX);
    const xLowFloor = Math.floor(xLow);
    const lowColumn = xLowFloor;
    const highColumn = Math.ceil(xHigh);

    if (highColumn <= lowColumn + 1) {
      // inside one pixel column
      const middle = 0.5 * (x + nextX) - xLowFloor;
      add(area, rowStart + lowColumn, signedDy - signedDy * middle);
      add(area, rowStart + lowColumn + 1, signedDy * middle);
    } else {
      // across several columns: the area of the first and last partial triangles, the rest in even steps
      const s = 1 / (xHigh - xLow);
      const lowFraction = xLow - xLowFloor;
      const firstArea = 0.5 * s * (1 - lowFraction) * (1 - lowFraction);
      const highFraction = xHigh - highColumn + 1;
      const lastArea = 0.5 * s * highFraction * highFraction;
      add(area, rowStart + lowColumn, signedDy * firstArea);

      if (highColumn === lowColumn + 2) {
        add(
          area,
          rowStart + lowColumn + 1,
          signedDy * (1 - firstArea - lastArea)
        );
      } else {
        const secondArea = s * (1.5 - lowFraction);
        add(
          area,
          rowStart + lowColumn + 1,
          signedDy * (secondArea - firstArea)
        );

        for (let column = lowColumn + 2; column < highColumn - 1; column++) {
          add(area, rowStart + column, signedDy * s);
        }

        const beforeLast = secondArea + (highColumn - lowColumn - 3) * s;
        add(
          area,
          rowStart + highColumn - 1,
          signedDy * (1 - beforeLast - lastArea)
        );
      }

      add(area, rowStart + highColumn, signedDy * lastArea);
    }

    x = nextX;
  }
}

function add(area: Float32Array, index: number, value: number): void {
  area[index] = (area[index] ?? 0) + value;
}

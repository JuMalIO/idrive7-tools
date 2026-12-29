/**
 * The part of a TrueType font (glyf outlines) the tool needs to draw text: the glyph for a character (cmap formats 4
 * and 12), its advance (hmtx), its outline (glyf, composite glyphs too) and the font's ascender / descender (hhea).
 * Everything is in the font's units; the rasteriser scales. Not read: hinting instructions, kerning, ligatures,
 * variations: the glyphs are drawn one by one, as the atlases of the apps are.
 */

export interface OutlinePoint {
  x: number;
  y: number;
  /** on the curve (else a quadratic curve's control point) */
  onCurve: boolean;
}

/** a glyph's outline: closed contours, in the font's units, y up */
export type Outline = OutlinePoint[][];

const SFNT_TRUETYPE = 0x00010000;
const SFNT_TRUE = 0x74727565;

const COMPOSITE_ARGS_ARE_WORDS = 0x0001;
const COMPOSITE_ARGS_ARE_XY = 0x0002;
const COMPOSITE_HAS_SCALE = 0x0008;
const COMPOSITE_MORE_COMPONENTS = 0x0020;
const COMPOSITE_HAS_XY_SCALE = 0x0040;
const COMPOSITE_HAS_TWO_BY_TWO = 0x0080;

const SIMPLE_ON_CURVE = 0x01;
const SIMPLE_X_SHORT = 0x02;
const SIMPLE_Y_SHORT = 0x04;
const SIMPLE_REPEAT = 0x08;
const SIMPLE_X_SAME_OR_POSITIVE = 0x10;
const SIMPLE_Y_SAME_OR_POSITIVE = 0x20;

/** composites inside composites: BMW's fonts use one level; a loop in a broken font must end */
const MAX_COMPOSITE_DEPTH = 6;

interface Table {
  offset: number;
  length: number;
}

export class TrueTypeFont {
  readonly unitsPerEm: number;
  /** hhea's ascender (positive) and descender (negative), in the font's units */
  readonly ascender: number;
  readonly descender: number;

  private readonly tables = new Map<string, Table>();
  private readonly numGlyphs: number;
  private readonly longLocations: boolean;
  private readonly numberOfHMetrics: number;
  private readonly characterMap = new Map<number, number>();

  constructor(private readonly bytes: Buffer) {
    const version = bytes.readUInt32BE(0);

    if (version !== SFNT_TRUETYPE && version !== SFNT_TRUE) {
      throw new Error('not a TrueType font (CFF and collections are not read)');
    }

    const tableCount = bytes.readUInt16BE(4);

    for (let i = 0; i < tableCount; i++) {
      const entry = 12 + i * 16;
      const offset = bytes.readUInt32BE(entry + 8);
      const length = bytes.readUInt32BE(entry + 12);

      if (offset + length > bytes.length) {
        throw new Error('a table reaches past the end of the font');
      }

      this.tables.set(bytes.toString('latin1', entry, entry + 4), {
        offset,
        length,
      });
    }

    const head = this.table('head');
    const hhea = this.table('hhea');
    this.unitsPerEm = bytes.readUInt16BE(head.offset + 18);
    this.longLocations = bytes.readInt16BE(head.offset + 50) === 1;
    this.ascender = bytes.readInt16BE(hhea.offset + 4);
    this.descender = bytes.readInt16BE(hhea.offset + 6);
    this.numberOfHMetrics = bytes.readUInt16BE(hhea.offset + 34);
    this.numGlyphs = bytes.readUInt16BE(this.table('maxp').offset + 4);
    this.readCharacterMap();
    this.table('glyf');
    this.table('loca');
    this.table('hmtx');
  }

  /** the glyph of a character (0, the .notdef glyph, without one) */
  glyphIndex(codePoint: number): number {
    return this.characterMap.get(codePoint) ?? 0;
  }

  /** the pen's step after a glyph, in the font's units */
  advance(glyph: number): number {
    const hmtx = this.table('hmtx');
    const metric = Math.min(glyph, this.numberOfHMetrics - 1);
    return this.bytes.readUInt16BE(hmtx.offset + metric * 4);
  }

  /** a glyph's contours (none for a space), composites put together */
  outline(glyph: number, depth = 0): Outline {
    if (glyph >= this.numGlyphs) {
      return [];
    }

    const glyf = this.table('glyf');
    const start = this.glyphOffset(glyph);
    const end = this.glyphOffset(glyph + 1);

    if (end <= start) {
      return [];
    }

    const at = glyf.offset + start;
    const contourCount = this.bytes.readInt16BE(at);

    if (contourCount >= 0) {
      return this.simpleOutline(at, contourCount);
    }

    if (depth >= MAX_COMPOSITE_DEPTH) {
      throw new Error('composite glyphs nested too deep');
    }

    return this.compositeOutline(at + 10, depth);
  }

  private table(name: string): Table {
    const table = this.tables.get(name);

    if (!table) {
      throw new Error('the font has no ' + name + ' table');
    }

    return table;
  }

  private glyphOffset(glyph: number): number {
    const loca = this.table('loca');

    if (this.longLocations) {
      return this.bytes.readUInt32BE(loca.offset + glyph * 4);
    }

    return this.bytes.readUInt16BE(loca.offset + glyph * 2) * 2;
  }

  private simpleOutline(at: number, contourCount: number): Outline {
    const bytes = this.bytes;
    const endPoints: number[] = [];
    let cursor = at + 10;

    for (let i = 0; i < contourCount; i++) {
      endPoints.push(bytes.readUInt16BE(cursor));
      cursor += 2;
    }

    const pointCount = (endPoints[contourCount - 1] ?? -1) + 1;
    const instructionLength = bytes.readUInt16BE(cursor);
    cursor += 2 + instructionLength;

    const flags: number[] = [];

    while (flags.length < pointCount) {
      const flag = bytes.readUInt8(cursor++);
      flags.push(flag);

      if (flag & SIMPLE_REPEAT) {
        let repeats = bytes.readUInt8(cursor++);

        while (repeats-- > 0 && flags.length < pointCount) {
          flags.push(flag);
        }
      }
    }

    const xs: number[] = [];
    let x = 0;

    for (const flag of flags) {
      if (flag & SIMPLE_X_SHORT) {
        const step = bytes.readUInt8(cursor++);
        x += flag & SIMPLE_X_SAME_OR_POSITIVE ? step : -step;
      } else if (!(flag & SIMPLE_X_SAME_OR_POSITIVE)) {
        x += bytes.readInt16BE(cursor);
        cursor += 2;
      }

      xs.push(x);
    }

    const ys: number[] = [];
    let y = 0;

    for (const flag of flags) {
      if (flag & SIMPLE_Y_SHORT) {
        const step = bytes.readUInt8(cursor++);
        y += flag & SIMPLE_Y_SAME_OR_POSITIVE ? step : -step;
      } else if (!(flag & SIMPLE_Y_SAME_OR_POSITIVE)) {
        y += bytes.readInt16BE(cursor);
        cursor += 2;
      }

      ys.push(y);
    }

    const contours: Outline = [];
    let first = 0;

    for (const last of endPoints) {
      const contour: OutlinePoint[] = [];

      for (let i = first; i <= last; i++) {
        contour.push({
          x: xs[i] ?? 0,
          y: ys[i] ?? 0,
          onCurve: ((flags[i] ?? 0) & SIMPLE_ON_CURVE) !== 0,
        });
      }

      contours.push(contour);
      first = last + 1;
    }

    return contours;
  }

  private compositeOutline(at: number, depth: number): Outline {
    const bytes = this.bytes;
    const contours: Outline = [];
    let cursor = at;
    let flags = COMPOSITE_MORE_COMPONENTS;

    while (flags & COMPOSITE_MORE_COMPONENTS) {
      flags = bytes.readUInt16BE(cursor);
      const component = bytes.readUInt16BE(cursor + 2);
      cursor += 4;

      let dx: number;
      let dy: number;

      if (flags & COMPOSITE_ARGS_ARE_WORDS) {
        dx = bytes.readInt16BE(cursor);
        dy = bytes.readInt16BE(cursor + 2);
        cursor += 4;
      } else {
        dx = bytes.readInt8(cursor);
        dy = bytes.readInt8(cursor + 1);
        cursor += 2;
      }

      if (!(flags & COMPOSITE_ARGS_ARE_XY)) {
        throw new Error('a composite glyph placed by points is not read');
      }

      // the 2 x 2 matrix [a b; c d] on (x, y): x' = a x + c y, y' = b x + d y
      let a = 1;
      let b = 0;
      let c = 0;
      let d = 1;

      if (flags & COMPOSITE_HAS_SCALE) {
        a = bytes.readInt16BE(cursor) / 16384;
        d = a;
        cursor += 2;
      } else if (flags & COMPOSITE_HAS_XY_SCALE) {
        a = bytes.readInt16BE(cursor) / 16384;
        d = bytes.readInt16BE(cursor + 2) / 16384;
        cursor += 4;
      } else if (flags & COMPOSITE_HAS_TWO_BY_TWO) {
        a = bytes.readInt16BE(cursor) / 16384;
        b = bytes.readInt16BE(cursor + 2) / 16384;
        c = bytes.readInt16BE(cursor + 4) / 16384;
        d = bytes.readInt16BE(cursor + 6) / 16384;
        cursor += 8;
      }

      for (const part of this.outline(component, depth + 1)) {
        contours.push(
          part.map((point) => ({
            x: a * point.x + c * point.y + dx,
            y: b * point.x + d * point.y + dy,
            onCurve: point.onCurve,
          }))
        );
      }
    }

    return contours;
  }

  private readCharacterMap(): void {
    const cmap = this.table('cmap');
    const subtableCount = this.bytes.readUInt16BE(cmap.offset + 2);
    let best: { offset: number; rank: number } | null = null;

    // Unicode full repertoire (format 12) first, then Unicode BMP (format 4)
    for (let i = 0; i < subtableCount; i++) {
      const record = cmap.offset + 4 + i * 8;
      const platform = this.bytes.readUInt16BE(record);
      const encoding = this.bytes.readUInt16BE(record + 2);
      const offset = cmap.offset + this.bytes.readUInt32BE(record + 4);
      const format = this.bytes.readUInt16BE(offset);
      const isUnicode = platform === 0 || (platform === 3 && encoding <= 10);
      const rank = format === 12 ? 2 : format === 4 ? 1 : 0;

      if (isUnicode && rank > (best?.rank ?? 0)) {
        best = { offset, rank };
      }
    }

    if (!best) {
      throw new Error('the font has no Unicode character map (format 4 or 12)');
    }

    if (best.rank === 2) {
      this.readFormat12(best.offset);
    } else {
      this.readFormat4(best.offset);
    }
  }

  private readFormat4(at: number): void {
    const bytes = this.bytes;
    const segmentCount = bytes.readUInt16BE(at + 6) / 2;
    const endCodes = at + 14;
    const startCodes = endCodes + segmentCount * 2 + 2;
    const deltas = startCodes + segmentCount * 2;
    const rangeOffsets = deltas + segmentCount * 2;

    for (let segment = 0; segment < segmentCount; segment++) {
      const end = bytes.readUInt16BE(endCodes + segment * 2);
      const start = bytes.readUInt16BE(startCodes + segment * 2);
      const delta = bytes.readInt16BE(deltas + segment * 2);
      const rangeOffsetAt = rangeOffsets + segment * 2;
      const rangeOffset = bytes.readUInt16BE(rangeOffsetAt);

      for (let code = start; code <= end && code !== 0xffff; code++) {
        let glyph: number;

        if (rangeOffset === 0) {
          glyph = (code + delta) & 0xffff;
        } else {
          const glyphAt = rangeOffsetAt + rangeOffset + (code - start) * 2;
          const indexed = bytes.readUInt16BE(glyphAt);
          glyph = indexed === 0 ? 0 : (indexed + delta) & 0xffff;
        }

        if (glyph !== 0) {
          this.characterMap.set(code, glyph);
        }
      }
    }
  }

  private readFormat12(at: number): void {
    const groupCount = this.bytes.readUInt32BE(at + 12);

    for (let i = 0; i < groupCount; i++) {
      const group = at + 16 + i * 12;
      const start = this.bytes.readUInt32BE(group);
      const end = this.bytes.readUInt32BE(group + 4);
      const firstGlyph = this.bytes.readUInt32BE(group + 8);

      for (let code = start; code <= end; code++) {
        this.characterMap.set(code, firstGlyph + (code - start));
      }
    }
  }
}

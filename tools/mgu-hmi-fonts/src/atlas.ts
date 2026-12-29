/**
 * A font at one size as a glyph atlas, the format oap-kit's baked-fonts.ts reads (the apps' old baked fonts): the glyphs side by side on shelves in one 8-bit alpha picture, each with its place in the atlas, its
 * offset from the pen on the baseline and its advance.
 */
import { rasterize } from './rasterizer';
import { TrueTypeFont } from './truetype';

/** the atlas' width (the renderer takes up to 1024 px a side) */
export const ATLAS_WIDTH = 1024;

/** [x, y, w, h, ox, oy, advance]: the glyph in the atlas, its offset from (pen x, baseline y), the pen's step (px) */
export type AtlasGlyph = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface Atlas {
  size: number;
  ascent: number;
  descent: number;
  atlasW: number;
  atlasH: number;
  /** by character code */
  glyphs: Record<string, AtlasGlyph>;
  /** atlasW x atlasH, 8-bit alpha, rows top-down */
  alpha: Buffer;
}

interface DrawnGlyph {
  code: number;
  bitmap: ReturnType<typeof rasterize>;
  advance: number;
}

/**
 * FreeType's size metrics: the scaled ascender (and descender) in 26.6 fixed point, 1/64 px, then up to a whole
 * pixel (126.0004 px is 126, not 127)
 */
function wholePixelsUp(pixels: number): number {
  return Math.ceil(Math.round(pixels * 64) / 64);
}

export function makeAtlas(
  font: TrueTypeFont,
  size: number,
  characters: string
): Atlas {
  const pixelsPerUnit = size / font.unitsPerEm;
  const drawn: DrawnGlyph[] = [];
  const seen = new Set<number>();

  for (const character of Array.from(characters)) {
    const code = character.codePointAt(0) ?? 0;

    if (seen.has(code)) {
      continue;
    }

    seen.add(code);
    const glyph = font.glyphIndex(code);
    drawn.push({
      code,
      bitmap: rasterize(font.outline(glyph), pixelsPerUnit),
      advance: font.advance(glyph) * pixelsPerUnit,
    });
  }

  // shelves, left to right, a pixel apart (no bleeding when the GPU filters)
  const places = new Map<number, { x: number; y: number }>();
  let x = 0;
  let y = 0;
  let shelfHeight = 0;

  for (const glyph of drawn) {
    if (!glyph.bitmap) {
      places.set(glyph.code, { x: 0, y: 0 });
      continue;
    }

    if (x + glyph.bitmap.width > ATLAS_WIDTH) {
      x = 0;
      y += shelfHeight + 1;
      shelfHeight = 0;
    }

    places.set(glyph.code, { x, y });
    x += glyph.bitmap.width + 1;
    shelfHeight = Math.max(shelfHeight, glyph.bitmap.height);
  }

  const atlasH = y + shelfHeight + 1;
  const alpha = Buffer.alloc(ATLAS_WIDTH * atlasH);
  const glyphs: Record<string, AtlasGlyph> = {};

  for (const glyph of drawn) {
    const place = places.get(glyph.code) ?? { x: 0, y: 0 };
    const advance = Math.round(glyph.advance * 100) / 100;

    if (!glyph.bitmap) {
      glyphs[String(glyph.code)] = [0, 0, 0, 0, 0, 0, advance];
      continue;
    }

    const bitmap = glyph.bitmap;

    for (let row = 0; row < bitmap.height; row++) {
      bitmap.alpha.copy(
        alpha,
        (place.y + row) * ATLAS_WIDTH + place.x,
        row * bitmap.width,
        (row + 1) * bitmap.width
      );
    }

    glyphs[String(glyph.code)] = [
      place.x,
      place.y,
      bitmap.width,
      bitmap.height,
      bitmap.left,
      bitmap.top,
      advance,
    ];
  }

  return {
    size,
    ascent: wholePixelsUp(font.ascender * pixelsPerUnit),
    descent: wholePixelsUp(-font.descender * pixelsPerUnit),
    atlasW: ATLAS_WIDTH,
    atlasH,
    glyphs,
    alpha,
  };
}

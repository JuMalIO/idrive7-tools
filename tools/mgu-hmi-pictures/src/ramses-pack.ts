/**
 * The HMI's picture packs (RAMSES 19.0.14 resource files: wbitmaps.res, bitmaps.res, each with its names in
 * <pack>.ids): the textures in a pack, their names and pixels. Checked on every pack of MGU_ID7_2311 (1487 packs,
 * 4242 textures, 2026-12-07); another RAMSES version is refused, its layout may differ.
 *
 * A pack, all numbers little-endian:
 *   "[RamsesVersion:19.0.14]\n[GitHash:...]\n", then the records' place and the table's place (each a u64)
 *   records: 16 bytes (the 4th u32: the count), then per texture 52 bytes: its content hash at 8 (16 bytes), its name's
 *            hash at 24 (16 bytes; <pack>.ids: "0x<hash> <name>" per line, wbitmaps.res
 *            names ending in ".png"), width, height, format at 40
 *   table:   a u32 count, then per texture 36 bytes: kind (3) at 0, its content hash at 4, raw size, stored size,
 *            where its payload starts and its length at 20
 *   payload: kind (3), 0, compressed (1: LZ4, 0: as it is), stored size, raw size, 0xffffffff, width, height, format,
 *            mip levels, each level's size (u32s), a 0 byte, then the levels (level 0 first, rows bottom first)
 * The payloads follow the table one after another to the file's end; the table is not always in their order.
 */
import { lz4Block } from './lz4';

const RAMSES_VERSION_LINE = '[RamsesVersion:19.0.14]\n';
const RECORDS_HEAD_BYTES = 16;
const RECORD_BYTES = 52;
const TABLE_ENTRY_BYTES = 36;
const TEXTURE_KIND = 3;
const PAYLOAD_MARK = 0xffffffff;
const PAYLOAD_FIXED_WORDS = 10;
/** larger than any texture of the HMI (its largest: 4096 x 2048 RGBA, 32 MiB with mip levels) */
const MAX_RAW_BYTES = 64 * 1024 * 1024;

/** a texture format's bytes per pixel (the formats the HMI's pictures use; 2 textures of another one are left out) */
const BYTES_PER_PIXEL: Record<number, number | undefined> = {
  /** alpha: a white picture */
  1: 1,
  /** brightness and alpha */
  3: 2,
  /** RGB */
  6: 3,
  /** RGBA */
  9: 4,
};

export interface PackTexture {
  /** its name in <pack>.ids, without ".png" ('' when the names file lacks it) */
  name: string;
  width: number;
  height: number;
  format: number;
  /** where its payload starts in the pack, its length */
  payloadAt: number;
  payloadBytes: number;
}

function u32(pack: Buffer, at: number): number {
  if (at < 0 || at + 4 > pack.length) {
    throw new Error('the pack ends at ' + String(at));
  }

  return pack.readUInt32LE(at);
}

/** a u64 that must fit in 32 bits (every place in a pack does: packs are under 4 GB) */
function place(pack: Buffer, at: number): number {
  if (u32(pack, at + 4) !== 0) {
    throw new Error('a place beyond 4 GB at ' + String(at));
  }

  return u32(pack, at);
}

/** a 128-bit hash as <pack>.ids writes it: its two u64s (each little-endian), high one first, 32 hex digits */
function hashAt(pack: Buffer, at: number): string {
  const high = Buffer.from(pack.subarray(at, at + 8)).reverse();
  const low = Buffer.from(pack.subarray(at + 8, at + 16)).reverse();
  return high.toString('hex') + low.toString('hex');
}

/** <pack>.ids: the name of each hash */
export function namesByHash(idsText: string): Map<string, string> {
  const names = new Map<string, string>();

  for (const line of idsText.split('\n')) {
    const match = /^0x([0-9a-f]{1,32}) (\S+?)(?:\.png)?\s*$/.exec(line);

    if (match?.[1] && match[2]) {
      names.set(match[1].padStart(32, '0'), match[2]);
    }
  }

  return names;
}

/**
 * Every picture of a pack, in the order of their payloads in the file (the numbering of Hmi's GID export:
 * idrive7-hmi/tools/gids.js), without the 1 x 1 placeholders and the textures of a format the HMI's pictures don't use.
 */
export function texturesOf(
  pack: Buffer,
  names: Map<string, string>
): PackTexture[] {
  if (
    pack.toString('latin1', 0, RAMSES_VERSION_LINE.length) !==
    RAMSES_VERSION_LINE
  ) {
    throw new Error(
      'not a RAMSES 19.0.14 pack: ' +
        JSON.stringify(pack.toString('latin1', 0, 40))
    );
  }

  const hashLineEnd = pack.indexOf('\n', RAMSES_VERSION_LINE.length);

  if (hashLineEnd < 0) {
    throw new Error('the pack has no second header line');
  }

  const headerEnd = hashLineEnd + 1;
  const recordsAt = place(pack, headerEnd);
  const tableAt = place(pack, headerEnd + 8);
  const recordCount = u32(pack, recordsAt + 12);
  const tableCount = u32(pack, tableAt);

  if (
    recordCount !== tableCount ||
    recordsAt + RECORDS_HEAD_BYTES + recordCount * RECORD_BYTES !== tableAt
  ) {
    throw new Error(
      'the records and the table disagree (' +
        String(recordCount) +
        ', ' +
        String(tableCount) +
        ')'
    );
  }

  // each texture's name by its content hash (the table names textures by that hash only)
  const nameByContent = new Map<string, string>();

  for (let k = 0; k < recordCount; k++) {
    const record = recordsAt + RECORDS_HEAD_BYTES + k * RECORD_BYTES;
    nameByContent.set(
      hashAt(pack, record + 8),
      names.get(hashAt(pack, record + 24)) ?? ''
    );
  }

  const textures: PackTexture[] = [];

  for (let k = 0; k < tableCount; k++) {
    const entry = tableAt + 4 + k * TABLE_ENTRY_BYTES;

    if (u32(pack, entry) !== TEXTURE_KIND) {
      throw new Error('table entry ' + String(k) + ' is not a texture');
    }

    const payloadAt = u32(pack, entry + 28);
    const payloadBytes = u32(pack, entry + 32);

    if (payloadAt + payloadBytes > pack.length) {
      throw new Error('texture ' + String(k) + ' runs past the pack');
    }

    if (
      u32(pack, payloadAt) !== TEXTURE_KIND ||
      u32(pack, payloadAt + 20) !== PAYLOAD_MARK
    ) {
      throw new Error('texture ' + String(k) + ': not a texture payload');
    }

    textures.push({
      name: nameByContent.get(hashAt(pack, entry + 4)) ?? '',
      width: u32(pack, payloadAt + 24),
      height: u32(pack, payloadAt + 28),
      format: u32(pack, payloadAt + 32),
      payloadAt,
      payloadBytes,
    });
  }

  return textures
    .sort((a, b) => a.payloadAt - b.payloadAt)
    .filter(
      (t) => t.width * t.height > 1 && BYTES_PER_PIXEL[t.format] !== undefined
    );
}

/** a texture's pixels (mip level 0) as RGBA, straight alpha, rows top-down */
export function rgbaOf(pack: Buffer, texture: PackTexture): Buffer {
  const at = texture.payloadAt;
  const bytesPerPixel = BYTES_PER_PIXEL[texture.format];

  if (bytesPerPixel === undefined) {
    throw new Error(
      'format ' + String(texture.format) + ' is not a picture format'
    );
  }

  const compressed = u32(pack, at + 8) === 1;
  const storedBytes = u32(pack, at + 12);
  const rawBytes = u32(pack, at + 16);
  const levels = u32(pack, at + 36);
  const levelBytes = texture.width * texture.height * bytesPerPixel;
  const dataAt = at + (PAYLOAD_FIXED_WORDS + levels) * 4 + 1;
  const dataEnd = dataAt + (compressed ? storedBytes : rawBytes);

  if (
    levels < 1 ||
    rawBytes > MAX_RAW_BYTES ||
    rawBytes < levelBytes ||
    u32(pack, at + 40) !== levelBytes
  ) {
    throw new Error('texture ' + texture.name + ': its sizes disagree');
  }

  if (dataEnd !== at + texture.payloadBytes) {
    throw new Error(
      'texture ' + texture.name + ': its data is not where its payload says'
    );
  }

  const raw = compressed
    ? lz4Block(pack, dataAt, dataEnd, rawBytes)
    : pack.subarray(dataAt, dataEnd);

  if (raw.length < levelBytes) {
    throw new Error('texture ' + texture.name + ': its pixels are incomplete');
  }

  return toRgba(raw, texture.width, texture.height, bytesPerPixel);
}

/** level 0's pixels (bottom row first) as RGBA rows top-down */
function toRgba(
  raw: Buffer,
  width: number,
  height: number,
  bytesPerPixel: number
): Buffer {
  const rgba = Buffer.alloc(width * height * 4);

  for (let y = 0; y < height; y++) {
    const fromRow = (height - 1 - y) * width * bytesPerPixel;
    const toRow = y * width * 4;

    for (let x = 0; x < width; x++) {
      const from = fromRow + x * bytesPerPixel;
      const to = toRow + x * 4;
      const first = raw[from] ?? 0;

      if (bytesPerPixel === 1) {
        // alpha only: a white picture
        rgba[to] = 255;
        rgba[to + 1] = 255;
        rgba[to + 2] = 255;
        rgba[to + 3] = first;
      } else if (bytesPerPixel === 2) {
        // brightness and alpha
        rgba[to] = first;
        rgba[to + 1] = first;
        rgba[to + 2] = first;
        rgba[to + 3] = raw[from + 1] ?? 0;
      } else if (bytesPerPixel === 3) {
        rgba[to] = first;
        rgba[to + 1] = raw[from + 1] ?? 0;
        rgba[to + 2] = raw[from + 2] ?? 0;
        rgba[to + 3] = 255;
      } else {
        rgba[to] = first;
        rgba[to + 1] = raw[from + 1] ?? 0;
        rgba[to + 2] = raw[from + 2] ?? 0;
        rgba[to + 3] = raw[from + 3] ?? 0;
      }
    }
  }

  return rgba;
}

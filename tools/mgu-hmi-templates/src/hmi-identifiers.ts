/**
 * The HMI's identifier numbers. HmiMain3D (the unit's HMI program) names everything its widget files mention (types,
 * children, parameters) by a number: an index into a table of pointers to names compiled into the binary, every name
 * "eGfxId<Kind>_<Name>" (eGfxIdWidgetType_LT_State_Regular_ContentHidden). The number is the name's place in the
 * table, counted from 1, so it belongs to one build of the HMI (idrive7-hmi/re/README.md: "id = 1 + the index").
 *   The table is found as the longest run of consecutive 8-byte pointers (in the program's loaded segments) that
 * point at such names: the pointers of the first run are the table's.
 */
import * as fs from 'fs';

const ELF_LOAD_SEGMENT = 1;
const NAME_PREFIX = 'eGfxId';
const POINTER_BYTES = 8;
/** a table shorter than this is not the identifier table (the unit's HMI has some 55000 names) */
const MIN_NAMES = 1000;
const LONGEST_NAME = 1024;

interface Segment {
  fileOffset: number;
  virtualAddress: number;
  size: number;
}

export class HmiIdentifiers {
  constructor(private readonly numbers: Map<string, number>) {}

  /** a name's number ("WidgetType", "LT_State_Regular_ContentHidden"); throws when this HMI has no such name */
  idOf(kind: string, name: string): number {
    const full = NAME_PREFIX + kind + '_' + name;
    const id = this.numbers.get(full);

    if (id === undefined) {
      throw new Error('this HMI has no identifier ' + full);
    }

    return id;
  }

  get size(): number {
    return this.numbers.size;
  }
}

function readUInt64(bytes: Buffer, offset: number): number {
  return bytes.readUInt32LE(offset) + bytes.readUInt32LE(offset + 4) * 2 ** 32;
}

/** the program's loaded segments (a 64-bit little-endian ELF) */
function loadSegments(bytes: Buffer): Segment[] {
  const headerOffset = readUInt64(bytes, 0x20);
  const headerSize = bytes.readUInt16LE(0x36);
  const headerCount = bytes.readUInt16LE(0x38);
  const segments: Segment[] = [];

  for (let i = 0; i < headerCount; i++) {
    const at = headerOffset + i * headerSize;

    if (bytes.readUInt32LE(at) === ELF_LOAD_SEGMENT) {
      segments.push({
        fileOffset: readUInt64(bytes, at + 8),
        virtualAddress: readUInt64(bytes, at + 16),
        size: readUInt64(bytes, at + 32),
      });
    }
  }

  return segments;
}

/** every name in the file (a NUL, then "eGfxId..." up to the next NUL): its virtual address -> the name */
function namesByAddress(
  bytes: Buffer,
  segments: Segment[]
): Map<number, string> {
  const names = new Map<number, string>();
  const start = Buffer.from('\0' + NAME_PREFIX, 'latin1');

  for (
    let found = bytes.indexOf(start);
    found >= 0;
    found = bytes.indexOf(start, found + 1)
  ) {
    const from = found + 1;
    const end = bytes.indexOf(0, from);
    const segment = segments.find(
      (s) => from >= s.fileOffset && from < s.fileOffset + s.size
    );

    if (segment && end > from && end - from <= LONGEST_NAME) {
      names.set(
        from - segment.fileOffset + segment.virtualAddress,
        bytes.toString('latin1', from, end)
      );
    }
  }

  return names;
}

/** the identifier table of an HMI program's file: names and their numbers */
export function readIdentifiers(hmiFile: string): HmiIdentifiers {
  const bytes = fs.readFileSync(hmiFile);
  const segments = loadSegments(bytes);
  const names = namesByAddress(bytes, segments);
  let best: string[] = [];

  for (const segment of segments) {
    let run: string[] = [];
    const end = segment.fileOffset + segment.size - POINTER_BYTES;

    for (let at = segment.fileOffset; at <= end; at += POINTER_BYTES) {
      const name = names.get(readUInt64(bytes, at));

      if (name === undefined) {
        if (run.length > best.length) {
          best = run;
        }

        run = [];
      } else {
        run.push(name);
      }
    }

    if (run.length > best.length) {
      best = run;
    }
  }

  if (best.length < MIN_NAMES) {
    throw new Error('no identifier table in ' + hmiFile);
  }

  const numbers = new Map<string, number>();
  best.forEach((name, index) => {
    if (!numbers.has(name)) {
      numbers.set(name, index + 1);
    }
  });
  return new HmiIdentifiers(numbers);
}

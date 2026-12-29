/**
 * One LZ4 block (the raw block format, no frame), as the HMI's picture packs store their textures. Every length and
 * back reference is checked against the input and the output: a damaged pack throws, it never reads or writes outside.
 */

/** an LZ4 length's extra bytes: 15 in the token means more bytes follow, each added, until one under 255 */
const MORE_LENGTH = 15;
const LAST_LENGTH_BYTE = 255;
/** a match copies at least this many bytes (the token's low four bits count from here) */
const MIN_MATCH = 4;

/** the block from `start` decoded into exactly `size` bytes */
export function lz4Block(
  input: Buffer,
  start: number,
  end: number,
  size: number
): Buffer {
  const output = Buffer.alloc(size);
  let read = start;
  let written = 0;

  const extendedLength = (length: number): number => {
    if (length !== MORE_LENGTH) {
      return length;
    }

    let total = length;
    let extra = LAST_LENGTH_BYTE;

    while (extra === LAST_LENGTH_BYTE) {
      if (read >= end) {
        throw new Error('lz4: a length runs past the block');
      }

      extra = input[read++] ?? 0;
      total += extra;
    }

    return total;
  };

  while (read < end) {
    const token = input[read++] ?? 0;
    const literals = extendedLength(token >> 4);

    if (read + literals > end || written + literals > size) {
      throw new Error('lz4: literals run past the block or the picture');
    }

    input.copy(output, written, read, read + literals);
    read += literals;
    written += literals;

    // the block's last sequence has literals only
    if (read === end) {
      break;
    }

    if (read + 2 > end) {
      throw new Error('lz4: a match offset runs past the block');
    }

    const offset = input.readUInt16LE(read);
    read += 2;

    if (offset === 0 || offset > written) {
      throw new Error('lz4: a match points before the picture');
    }

    const matchLength = extendedLength(token & 0x0f) + MIN_MATCH;

    if (written + matchLength > size) {
      throw new Error('lz4: a match runs past the picture');
    }

    // byte by byte: a match may overlap what it writes (a repeated run)
    for (let k = 0; k < matchLength; k++) {
      output[written] = output[written - offset] ?? 0;
      written++;
    }
  }

  if (written !== size) {
    throw new Error('lz4: ' + String(written) + ' bytes, not ' + String(size));
  }

  return output;
}

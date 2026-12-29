/**
 * Protobuf messages read and written at wire level, without a schema: a message is its fields as they lie in the bytes
 * (number, wire type, the bytes of the whole field), so a field nobody touches is written back byte for byte. Enough
 * to edit one message of the HMI's widget files (list-template.ts) without the HMI's schemas, which only the PC's
 * Hmi tools have: the paths of field numbers it needs are fixed.
 */

const VARINT = 0;
const FIXED64 = 1;
const LENGTH_DELIMITED = 2;
const FIXED32 = 5;

export interface WireField {
  number: number;
  type: number;
  /** the whole field as encoded: tag and payload */
  raw: Buffer;
  /** the payload: a length-delimited field's bytes, a varint's own bytes */
  payload: Buffer;
}

/** a varint at a position: its value (up to 2^53) and where the next byte is */
function readVarint(
  bytes: Buffer,
  start: number
): { value: number; next: number } {
  let value = 0;
  let scale = 1;
  let at = start;

  for (;;) {
    if (at >= bytes.length || scale > 2 ** 63) {
      throw new Error('protobuf: a varint runs past the end');
    }

    const byte = bytes[at] ?? 0;
    at++;
    value += (byte & 0x7f) * scale;
    scale *= 128;

    if (byte < 0x80) {
      return { value, next: at };
    }
  }
}

function varintBytes(value: number): Buffer {
  const bytes: number[] = [];
  let rest = value;

  while (rest >= 128) {
    bytes.push((rest % 128) + 128);
    rest = Math.floor(rest / 128);
  }

  bytes.push(rest);
  return Buffer.from(bytes);
}

/** the fields of a message, in their order */
export function parseFields(bytes: Buffer): WireField[] {
  const fields: WireField[] = [];
  let at = 0;

  while (at < bytes.length) {
    const start = at;
    const tag = readVarint(bytes, at);
    const number = Math.floor(tag.value / 8);
    const type = tag.value % 8;
    at = tag.next;
    let payloadStart = at;
    let payloadEnd: number;

    if (type === VARINT) {
      payloadEnd = readVarint(bytes, at).next;
    } else if (type === FIXED64) {
      payloadEnd = at + 8;
    } else if (type === FIXED32) {
      payloadEnd = at + 4;
    } else if (type === LENGTH_DELIMITED) {
      const length = readVarint(bytes, at);
      payloadStart = length.next;
      payloadEnd = length.next + length.value;
    } else {
      throw new Error('protobuf: wire type ' + String(type) + ' (a group?)');
    }

    if (payloadEnd > bytes.length) {
      throw new Error('protobuf: a field runs past the end');
    }

    fields.push({
      number,
      type,
      raw: bytes.subarray(start, payloadEnd),
      payload: bytes.subarray(payloadStart, payloadEnd),
    });
    at = payloadEnd;
  }

  return fields;
}

export function serializeFields(fields: WireField[]): Buffer {
  return Buffer.concat(fields.map((field) => field.raw));
}

/** the one field of bytes just encoded */
function singleField(raw: Buffer): WireField {
  const field = parseFields(raw)[0];

  if (!field) {
    throw new Error('protobuf: an encoded field did not read back');
  }

  return field;
}

/** a length-delimited field (a message, a string, bytes) */
export function lengthDelimitedField(
  number: number,
  payload: Buffer
): WireField {
  const raw = Buffer.concat([
    varintBytes(number * 8 + LENGTH_DELIMITED),
    varintBytes(payload.length),
    payload,
  ]);
  return singleField(raw);
}

/** a message as a field: the fields serialized */
export function messageField(number: number, inner: WireField[]): WireField {
  return lengthDelimitedField(number, serializeFields(inner));
}

/** a float field (wire type fixed32, little-endian IEEE 754) */
export function floatField(number: number, value: number): WireField {
  const payload = Buffer.alloc(4);
  payload.writeFloatLE(value, 0);
  return singleField(
    Buffer.concat([varintBytes(number * 8 + FIXED32), payload])
  );
}

export function varintField(number: number, value: number): WireField {
  const raw = Buffer.concat([
    varintBytes(number * 8 + VARINT),
    varintBytes(value),
  ]);
  return singleField(raw);
}

/** the fields with this number */
export function fieldsNumbered(
  fields: WireField[],
  number: number
): WireField[] {
  return fields.filter((field) => field.number === number);
}

/** a varint field's value; undefined when there is none */
export function varintValue(
  fields: WireField[],
  number: number
): number | undefined {
  const field = fieldsNumbered(fields, number).find((f) => f.type === VARINT);
  return field ? readVarint(field.payload, 0).value : undefined;
}

/** the fields of the message inside a length-delimited field */
export function innerFields(field: WireField): WireField[] {
  return parseFields(field.payload);
}

/**
 * The fields, with the message at the end of a path changed: path is field numbers, the first field with each number
 * at every step (the nested message), edit gets that message's fields and returns the new ones.
 */
export function editAt(
  fields: WireField[],
  path: number[],
  edit: (inner: WireField[]) => WireField[]
): WireField[] {
  const [first, ...rest] = path;

  if (first === undefined) {
    return edit(fields);
  }

  const index = fields.findIndex((field) => field.number === first);
  const field = fields[index];

  if (!field) {
    throw new Error('protobuf: no field ' + String(first) + ' on the path');
  }

  const changed = messageField(first, editAt(innerFields(field), rest, edit));
  return fields.slice(0, index).concat([changed], fields.slice(index + 1));
}

/** the message at the end of a path (first field of each number); its fields */
export function fieldsAt(fields: WireField[], path: number[]): WireField[] {
  let current = fields;

  for (const number of path) {
    const field = fieldsNumbered(current, number)[0];

    if (!field) {
      throw new Error('protobuf: no field ' + String(number) + ' on the path');
    }

    current = innerFields(field);
  }

  return current;
}

/** a new field after the last one with this number (before the first with a higher number when there is none) */
export function insertAfterLast(
  fields: WireField[],
  field: WireField
): WireField[] {
  let at = fields.length;

  fields.forEach((existing, i) => {
    if (existing.number === field.number) {
      at = i + 1;
    } else if (existing.number > field.number && at === fields.length) {
      at = i;
    }
  });

  return fields.slice(0, at).concat([field], fields.slice(at));
}

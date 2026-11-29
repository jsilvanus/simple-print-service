/**
 * Minimal IPP/2.0 (RFC 8010) encoder and decoder. Only the operations and value
 * types the agent uses are supported; everything else is kept as raw bytes.
 */

export const OP = Object.freeze({
  PRINT_JOB: 0x0002,
  GET_JOB_ATTRIBUTES: 0x0009,
  GET_PRINTER_ATTRIBUTES: 0x000b,
});

export const GROUP = Object.freeze({
  OPERATION: 0x01,
  JOB: 0x02,
  END: 0x03,
  PRINTER: 0x04,
  UNSUPPORTED: 0x05,
});

const TAG = Object.freeze({
  INTEGER: 0x21,
  BOOLEAN: 0x22,
  ENUM: 0x23,
  OCTET_STRING: 0x30,
  CHARSET: 0x47,
  NATURAL_LANGUAGE: 0x48,
  MIME_MEDIA_TYPE: 0x49,
  KEYWORD: 0x44,
  URI: 0x45,
  NAME_WITHOUT_LANGUAGE: 0x42,
  TEXT_WITHOUT_LANGUAGE: 0x41,
});

const TEXT_TAGS = new Set([
  TAG.CHARSET,
  TAG.NATURAL_LANGUAGE,
  TAG.MIME_MEDIA_TYPE,
  TAG.KEYWORD,
  TAG.URI,
  TAG.NAME_WITHOUT_LANGUAGE,
  TAG.TEXT_WITHOUT_LANGUAGE,
]);

const GROUP_TAGS = new Set([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]);

/**
 * @typedef {{ name: string, tag: number, values: unknown[] }} IppAttribute
 * @typedef {{ tag: number, attributes: Map<string, IppAttribute> }} IppGroup
 * @typedef {{ version: string, statusCode: number, requestId: number, groups: IppGroup[] }} IppResponse
 */

/**
 * Encodes one IPP request.
 * @param {object} request
 * @param {number} request.operation
 * @param {number} [request.requestId]
 * @param {Array<{ tag: number, attributes: Array<{ name: string, tag: number, values: unknown[] }> }>} request.groups
 * @param {Buffer} [request.document] bytes sent after the end-of-attributes tag
 * @returns {Buffer}
 */
export function encodeRequest({ operation, requestId = 1, groups, document }) {
  const parts = [];
  const header = Buffer.alloc(8);
  header.writeUInt8(1, 0);
  header.writeUInt8(1, 1);
  header.writeUInt16BE(operation, 2);
  header.writeInt32BE(requestId, 4);
  parts.push(header);

  for (const group of groups) {
    parts.push(Buffer.from([group.tag]));
    for (const attribute of group.attributes) {
      attribute.values.forEach((value, index) => {
        parts.push(encodeValue(attribute.tag, index === 0 ? attribute.name : "", value));
      });
    }
  }
  parts.push(Buffer.from([GROUP.END]));
  if (document) parts.push(document);
  return Buffer.concat(parts);
}

/**
 * @param {number} tag
 * @param {string} name
 * @param {unknown} value
 * @returns {Buffer}
 */
function encodeValue(tag, name, value) {
  const nameBuf = Buffer.from(name, "utf8");
  let valueBuf;
  if (tag === TAG.INTEGER || tag === TAG.ENUM) {
    valueBuf = Buffer.alloc(4);
    valueBuf.writeInt32BE(/** @type {number} */ (value), 0);
  } else if (tag === TAG.BOOLEAN) {
    valueBuf = Buffer.from([value ? 1 : 0]);
  } else if (tag === TAG.OCTET_STRING && Buffer.isBuffer(value)) {
    valueBuf = value;
  } else {
    valueBuf = Buffer.from(String(value), "utf8");
  }
  const head = Buffer.alloc(3);
  head.writeUInt8(tag, 0);
  head.writeUInt16BE(nameBuf.length, 1);
  const len = Buffer.alloc(2);
  len.writeUInt16BE(valueBuf.length, 0);
  return Buffer.concat([head, nameBuf, len, valueBuf]);
}

/** Helpers to build request attributes concisely. */
export const attr = {
  charset: (name, value) => ({ name, tag: TAG.CHARSET, values: [value] }),
  language: (name, value) => ({ name, tag: TAG.NATURAL_LANGUAGE, values: [value] }),
  uri: (name, value) => ({ name, tag: TAG.URI, values: [value] }),
  text: (name, value) => ({ name, tag: TAG.NAME_WITHOUT_LANGUAGE, values: [value] }),
  mime: (name, value) => ({ name, tag: TAG.MIME_MEDIA_TYPE, values: [value] }),
  keyword: (name, ...values) => ({ name, tag: TAG.KEYWORD, values }),
  integer: (name, value) => ({ name, tag: TAG.INTEGER, values: [value] }),
  enumValue: (name, value) => ({ name, tag: TAG.ENUM, values: [value] }),
};

/**
 * Decodes an IPP response body.
 * @param {Buffer} buffer
 * @returns {IppResponse}
 */
export function decodeResponse(buffer) {
  if (buffer.length < 8) throw new Error("IPP response too short");
  const response = {
    version: `${buffer.readUInt8(0)}.${buffer.readUInt8(1)}`,
    statusCode: buffer.readUInt16BE(2),
    requestId: buffer.readInt32BE(4),
    /** @type {IppGroup[]} */
    groups: [],
  };
  let pos = 8;
  /** @type {IppGroup | null} */
  let group = null;
  /** @type {IppAttribute | null} */
  let last = null;

  while (pos < buffer.length) {
    const tag = buffer.readUInt8(pos);
    pos += 1;
    if (tag === GROUP.END) break;
    if (GROUP_TAGS.has(tag)) {
      group = { tag, attributes: new Map() };
      response.groups.push(group);
      last = null;
      continue;
    }
    if (!group) throw new Error("IPP attribute before any group tag");
    if (pos + 2 > buffer.length) throw new Error("IPP truncated attribute");
    const nameLength = buffer.readUInt16BE(pos);
    pos += 2;
    const name = buffer.toString("utf8", pos, pos + nameLength);
    pos += nameLength;
    const valueLength = buffer.readUInt16BE(pos);
    pos += 2;
    if (pos + valueLength > buffer.length) throw new Error("IPP truncated value");
    const value = decodeValue(tag, buffer.subarray(pos, pos + valueLength));
    pos += valueLength;

    if (name === "" && last) {
      last.values.push(value);
    } else {
      last = { name, tag, values: [value] };
      group.attributes.set(name, last);
    }
  }
  return response;
}

/**
 * @param {number} tag
 * @param {Buffer} value
 * @returns {unknown}
 */
function decodeValue(tag, value) {
  if (tag === TAG.INTEGER || tag === TAG.ENUM) return value.readInt32BE(0);
  if (tag === TAG.BOOLEAN) return value[0] === 1;
  if (TEXT_TAGS.has(tag)) return value.toString("utf8");
  return Buffer.from(value);
}

/**
 * Reads the first value of a named attribute in a group, or undefined.
 * @param {IppResponse} response
 * @param {number} groupTag
 * @param {string} name
 * @returns {unknown[] | undefined}
 */
export function attributeValues(response, groupTag, name) {
  for (const group of response.groups) {
    if (group.tag !== groupTag) continue;
    const found = group.attributes.get(name);
    if (found) return found.values;
  }
  return undefined;
}

export const STATUS = Object.freeze({
  OK: 0x0000,
  OK_IGNORED_OR_SUBSTITUTED: 0x0001,
  CLIENT_BAD_REQUEST: 0x0400,
  CLIENT_FORBIDDEN: 0x0401,
  CLIENT_NOT_AUTHENTICATED: 0x0402,
  CLIENT_NOT_AUTHORIZED: 0x0403,
  CLIENT_NOT_FOUND: 0x0406,
  SERVER_INTERNAL_ERROR: 0x0500,
  SERVER_BUSY: 0x0507,
});

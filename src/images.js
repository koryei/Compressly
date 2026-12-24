// How big a picture is, and what it costs as tokens.
// Claude Code's logs keep pictures as base64 text and never say how big they are, so the size is
// read back out of the file's own header. A header is a few hundred bytes at most, so only the
// start of the text is ever decoded; a JPEG is the one format that can hide its size far in.

import { plainModel } from './prices.js';

// Base64 carries 3 bytes in every 4 characters, and a reader can only start at a group of 4.
const FIRST_READ = 64 * 1024;

// Claude's two picture tiers, from platform.claude.com/docs/en/build-with-claude/vision:
// the longest edge a model keeps, and the most tokens one picture may cost it.
const STANDARD = { edge: 1568, tokens: 1568 };
const HIGH = { edge: 2576, tokens: 4784 };

/** [width, height] of a base64 picture, or null when it is not a picture we can read. Never throws. */
export function pictureSize(base64) {
  if (typeof base64 !== 'string') return null;
  const text = base64.trim();
  if (text.length === 0) return null;

  // Strip line breaks (such as 76-char MIME wrapping) before slicing to a multiple of 4 base64 characters.
  const head = text.slice(0, FIRST_READ * 2).replace(/\s+/g, '');
  const limit = Math.min(head.length, FIRST_READ);
  const start = head.slice(0, limit - (limit % 4));
  const size = read(start);
  if (size !== null) return size;
  if (head.length < FIRST_READ && text.length <= FIRST_READ * 2) return null;

  // A JPEG writes its size after whatever comes first, often a big EXIF block from a phone or a
  // camera, so it is the one format worth reading whole. Every other format is settled by now.
  return startsLikeJpeg(start) ? read(text.replace(/\s+/g, '')) : null;
}

/** The same picture shape with its long edge at most `longest` pixels. Never makes a picture bigger. */
export function shrunk(size, longest) {
  const [width, height] = Array.isArray(size) ? size : [];
  if (!Number.isFinite(width) || !Number.isFinite(height) || !(width >= 1) || !(height >= 1)) return null;
  if (!Number.isFinite(longest)) return null;
  const target = Math.round(longest);
  if (!(target >= 1)) return null; // a longest edge that means nothing tells us nothing
  const across = Math.round(width);
  const down = Math.round(height);
  const longEdge = Math.max(across, down);
  if (target >= longEdge) return [across, down]; // already small enough, so nothing to do
  const scale = target / longEdge;
  return [Math.max(Math.round(across * scale), 1), Math.max(Math.round(down * scale), 1)];
}

/** What one picture costs a model in tokens, after Claude has shrunk it to fit that model's limits. */
export function pictureTokens(size, model) {
  const [width, height] = Array.isArray(size) ? size : [];
  if (!Number.isFinite(width) || !Number.isFinite(height) || !(width >= 1) || !(height >= 1)) return 0; // no readable size means no tokens we can claim
  const [fittedWidth, fittedHeight] = fitted(width, height, isHighTier(model) ? HIGH : STANDARD);
  return tokensFor(fittedWidth, fittedHeight);
}

/** One token covers one 28 by 28 pixel patch, so each side is counted in whole patches. */
const patches = (pixels) => Math.ceil(pixels / 28);
const tokensFor = (width, height) => patches(width) * patches(height);

/** A model is on the high tier from Claude 4.7 on; anything newer is too, and anything older or unknown is not. */
function isHighTier(model) {
  const [major, minor] = versionOf(model);
  if (major === null) return false; // an unknown model is priced at the safe, lower tier
  return major > 4 || (major === 4 && minor >= 7);
}

/** The version in a model's name: 'claude-opus-4-7' is 4.7, 'claude-3-5-sonnet' is 3.5, 'claude-opus-4' is 4.0. */
function versionOf(model) {
  // Strip Vertex "@date", context marks "[200k]" / "[1m]", Bedrock "-v1:0", and 8-digit release dates first.
  const stripped = plainModel(String(model ?? '').replace(/\[[^\]]*\]$/, '').replace(/@[\w.-]+$/, '').replace(/-v\d+:\d+$/i, ''));
  const parts = stripped.toLowerCase().split(/[-_. ]+/);
  const at = parts.findIndex((part) => /^\d+$/.test(part));
  if (at === -1) return [null, null];
  const minor = /^\d+$/.test(parts[at + 1] ?? '') ? Number(parts[at + 1]) : 0;
  return [Number(parts[at]), minor];
}

/**
 * The size Claude turns a picture into, following Claude's own published reference code
 * (vision-coordinates, "How Claude resizes and pads images"): the largest size with the same shape
 * that is inside both the edge limit and the token limit. A picture that already fits is unchanged.
 */
function fitted(width, height, limit) {
  const fits = (across, down) =>
    patches(across) * 28 <= limit.edge &&
    patches(down) * 28 <= limit.edge &&
    tokensFor(across, down) <= limit.tokens;

  if (fits(width, height)) return [width, height];

  // The search below always looks along the longer edge, so a tall picture is turned on its side
  // and back again. Without this the short edge would drive the search.
  if (height > width) {
    const [tall, wide] = fitted(height, width, limit);
    return [wide, tall];
  }

  // The longest edge decides how much of the picture survives, so it is searched for directly:
  // one pixel always fits, the picture's own width never does, and the search closes on the gap.
  const shape = width / height;
  let fitsEdge = 1;
  let tooLong = width;
  while (fitsEdge + 1 < tooLong) {
    const middle = Math.floor((fitsEdge + tooLong) / 2);
    if (fits(middle, Math.max(halfToEven(middle / shape), 1))) fitsEdge = middle;
    else tooLong = middle;
  }
  return [fitsEdge, Math.max(halfToEven(fitsEdge / shape), 1)];
}

/** A half rounds to the nearer even number, as Claude's own code does, so sizes match what the API uses. */
function halfToEven(value) {
  const lower = Math.floor(value);
  if (value - lower !== 0.5) return Math.round(value);
  return lower % 2 === 0 ? lower : lower + 1;
}

/** Turn base64 text into its bytes, or null when the text is not base64. */
function bytes(text) {
  try {
    const binary = atob(text);
    const data = new Uint8Array(binary.length);
    for (let at = 0; at < binary.length; at++) data[at] = binary.charCodeAt(at);
    return data;
  } catch {
    return null;
  }
}

/** The size inside one file's header, whichever of the four formats it is. */
function read(text) {
  const data = bytes(text);
  if (data === null || data.length < 10) return null;
  const size = png(data) ?? jpeg(data) ?? gif(data) ?? webp(data);
  // A picture with a side of zero is not a picture, and a made-up size would be an invented figure.
  return size !== null && size[0] > 0 && size[1] > 0 ? size : null;
}

/** Whether the bytes at `at` spell out `magic`, as every one of these formats starts by doing. */
const magicAt = (data, at, magic) =>
  magic.split('').every((character, step) => data[at + step] === character.charCodeAt(0));

const be16 = (data, at) => (data[at] << 8) | data[at + 1];
const be32 = (data, at) => ((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]) >>> 0;
const le16 = (data, at) => data[at] | (data[at + 1] << 8);
const le24 = (data, at) => data[at] | (data[at + 1] << 8) | (data[at + 2] << 16);

// Every JPEG starts with the two bytes 0xFF 0xD8, which base64 writes as '/9j/'.
const startsLikeJpeg = (text) => text.startsWith('/9j/');

/** PNG: the header block always comes first, and it holds both sides. */
function png(data) {
  if (data.length < 24 || !magicAt(data, 0, '\x89PNG\r\n\x1a\n')) return null;
  if (!magicAt(data, 12, 'IHDR')) return null;
  return [be32(data, 16), be32(data, 20)];
}

/** Whether a JPEG marker is one that carries the picture's size. */
const isSof = (marker) =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/** JPEG: the file is a chain of segments, each saying how long it is, and one of them holds the size. */
function jpeg(data) {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let at = 2;
  while (at + 1 < data.length) {
    if (data[at] !== 0xff) return null; // every segment starts with this byte
    while (data[at + 1] === 0xff) at++; // extra 0xff bytes are padding and mean nothing
    const marker = data[at + 1];
    at += 2;
    if (marker === 0xd9 || marker === 0xda) return null; // end of image or picture data starts here: size came too late
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // these carry no length
    if (at + 1 >= data.length) return null;
    const length = be16(data, at);
    if (length < 2) return null;
    if (isSof(marker)) {
      if (length < 7 || at + 6 >= data.length) return null;
      // After the length comes the sample depth, then the height, then the width.
      return [be16(data, at + 5), be16(data, at + 3)];
    }
    at += length; // any other segment, such as EXIF, is skipped whole
  }
  return null;
}

/** GIF: the screen size sits in the fixed header, before anything else. */
function gif(data) {
  if (data.length < 10) return null;
  if (!magicAt(data, 0, 'GIF87a') && !magicAt(data, 0, 'GIF89a')) return null;
  return [le16(data, 6), le16(data, 8)]; // both sides are stored little-end first
}

/** WebP: a RIFF container whose first chunk says how the size is stored. */
function webp(data) {
  if (data.length < 21 || !magicAt(data, 0, 'RIFF') || !magicAt(data, 8, 'WEBP')) return null;
  if (magicAt(data, 12, 'VP8X')) {
    // The wide form states the whole canvas, three bytes each, one less than the real size.
    if (data.length < 30) return null;
    return [le24(data, 24) + 1, le24(data, 27) + 1];
  }
  if (magicAt(data, 12, 'VP8L')) {
    // The lossless form starts with 0x2f, then packs both sides into four bytes, 14 bits each, again one less.
    if (data.length < 25 || data[20] !== 0x2f) return null;
    const bits = le24(data, 21) | (data[24] << 24);
    return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
  }
  if (magicAt(data, 12, 'VP8 ')) {
    // The lossy form starts with a three-byte frame tag (bit 0 = 0 for a keyframe), a fixed start code, then both sides.
    if (data.length < 30 || (data[20] & 1) !== 0) return null;
    if (data[23] !== 0x9d || data[24] !== 0x01 || data[25] !== 0x2a) return null;
    return [le16(data, 26) & 0x3fff, le16(data, 28) & 0x3fff];
  }
  return null;
}

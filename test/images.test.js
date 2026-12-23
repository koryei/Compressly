// What a picture really measures, and what it costs, without any image files to open.
// Every header here is built byte by byte, so a wrong offset in src/images.js shows up as a wrong size.

import test from 'node:test';
import assert from 'node:assert/strict';
import { pictureSize, pictureTokens, shrunk } from '../src/images.js';

const picture = (bytes) => Buffer.from(bytes).toString('base64'); // how a log holds a picture
const chars = (text) => [...text].map((character) => character.charCodeAt(0));
const be16 = (number) => [(number >>> 8) & 255, number & 255];
const be32 = (number) => [(number >>> 24) & 255, (number >>> 16) & 255, (number >>> 8) & 255, number & 255];
const le16 = (number) => [number & 255, (number >>> 8) & 255];
const le24 = (number) => [number & 255, (number >>> 8) & 255, (number >>> 16) & 255];
const fill = (count, byte) => new Array(count).fill(byte);

const png = (width, height) =>
  picture([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], // the eight bytes every PNG starts with
    ...[0, 0, 0, 13], ...chars('IHDR'), ...be32(width), ...be32(height),
    ...[8, 6, 0, 0, 0], [0, 0, 0, 0], // depth, colour, compression, filter, interlace, then a checksum
  ].flat());

/** A JPEG shaped like a camera's: an EXIF block, a code table, then the segment that holds the size. */
function jpeg(width, height, { exif = 0, sof = 0xc0, filler = 0 } = {}) {
  return picture([
    [0xff, 0xd8].flat(), // the two bytes every JPEG starts with
    exif ? [0xff, 0xe1, ...be16(exif + 2), ...fill(exif, 0x20)].flat() : [],
    [0xff, 0xc4, 0, 4, 0, 0].flat(), // a code table: a segment with a size, but not one
    fill(filler, 0xff), // spare bytes before a marker, which mean nothing
    [0xff, sof, 0, 17, 8, ...be16(height), ...be16(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1].flat(),
  ].flat());
}

const gif = (width, height) => picture([...chars('GIF89a'), ...le16(width), ...le16(height), 0, 0, 0, 0]);

/** The three kinds of WebP, with the size bytes written out as the format stores them. */
const riff = (kind, payload) =>
  picture([...chars('RIFF'), ...le24(payload.length + 12), 0, ...chars('WEBP'), ...chars(kind), ...le24(payload.length), 0, ...payload]);

const webpLossy = (width, height) =>
  riff('VP8 ', [...fill(3, 0), 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height)]); // 320x200 keeps 14 bits a side

// The lossless kind writes both sides one less, 14 bits each: 319 | (199 << 14) is 0x0031c13f,
// which the four bytes below hold least significant first. Written out, so the reader is the only
// thing being tested and not the same sum written twice.
const webpLossless = () => riff('VP8L', [0x2f, 0x3f, 0xc1, 0x31, 0x00]);

const webpWide = (width, height) =>
  riff('VP8X', [0x10, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)]); // a flag byte, then the canvas

test('a PNG says its size in the header block that always comes first', () => {
  assert.deepEqual(pictureSize(png(1024, 768)), [1024, 768]);
  assert.deepEqual(pictureSize(png(1, 1)), [1, 1]);
});

test('a JPEG is walked segment by segment until the one holding the size', () => {
  // The code table (0xC4) sits between the start and the size, and must not be read as a size.
  assert.deepEqual(pictureSize(jpeg(800, 600)), [800, 600]);
  // A progressive file states its size in a different segment, and spare 0xff bytes are padding.
  assert.deepEqual(pictureSize(jpeg(800, 600, { sof: 0xc2, filler: 4 })), [800, 600]);
});

test('a JPEG with a big EXIF block is read to the end, past the first 64 thousand characters', () => {
  // A phone writes EXIF before the size, so the size lands far past what is read first.
  assert.deepEqual(pictureSize(jpeg(4032, 3024, { exif: 60_000 })), [4032, 3024]);
});

test('each of the three WebP kinds gives its size', () => {
  assert.deepEqual(pictureSize(webpLossy(320, 200)), [320, 200]);
  assert.deepEqual(pictureSize(webpLossless()), [320, 200]);
  assert.deepEqual(pictureSize(webpWide(320, 200)), [320, 200]);
});

test('a GIF gives the screen size from its fixed header', () => {
  assert.deepEqual(pictureSize(gif(150, 103)), [150, 103]);
});

test('anything that is not a picture gives null, and nothing throws', () => {
  const notPictures = ['', '   ', 'hello world', '{"type":"image"}', 'not base64 at all!', 'QUJD', '/9j/'];
  for (const text of notPictures) assert.equal(pictureSize(text), null, JSON.stringify(text));
  for (const value of [undefined, null, 42, {}, [1, 2]]) assert.equal(pictureSize(value), null);
});

test('a picture cut off before its size gives null', () => {
  const whole = png(800, 600);
  assert.equal(pictureSize(whole.slice(0, 16)), null); // cut before the size is written
  // A JPEG cut in the middle of the size segment has no size to give.
  assert.equal(pictureSize(picture([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0, 0])), null);
});

test('a picture with a side of zero is not a picture', () => {
  assert.equal(pictureSize(png(0, 100)), null);
  assert.equal(pictureSize(gif(150, 0)), null);
  assert.equal(pictureSize(jpeg(0, 0)), null);
});

test('the documented token table, on both tiers', () => {
  const rows = [
    [[200, 200], 64, 64],
    [[1000, 1000], 1296, 1296],
    [[1092, 1092], 1521, 1521],
    [[1920, 1080], 1560, 2691],
    [[2000, 1500], 1564, 3888],
    [[3840, 2160], 1560, 4784],
  ];
  for (const [size, standard, high] of rows) {
    assert.equal(pictureTokens(size, 'claude-sonnet-4-5'), standard, `${size.join('x')} standard`);
    assert.equal(pictureTokens(size, 'claude-opus-4-7'), high, `${size.join('x')} high`);
  }
});

test('a scan under the edge limit can still cost too much and be shrunk', () => {
  // The page's own example: 1075x1520 fits 1568 px, but costs 2145 tokens, more than 1568.
  assert.equal(pictureTokens([1075, 1520], 'claude-sonnet-4-5'), 1551);
  assert.equal(pictureTokens([1075, 1520], 'claude-opus-4-7'), 2145); // the high tier keeps it whole
});

test('the tier comes from the version in the model name', () => {
  const high = ['claude-opus-4-7', 'claude-opus-4-7[1m]', 'claude-opus-5-6', 'claude-fable-5', 'claude-haiku-5-5', 'claude-mythos-5-2'];
  const standard = [
    'claude-opus-4-6', 'claude-sonnet-4-5', 'claude-opus-4', 'claude-opus-4-1-20250805',
    'claude-3-5-sonnet', 'some-other-model', '', undefined,
  ];
  for (const model of high) assert.equal(pictureTokens([3840, 2160], model), 4784, String(model));
  // An unknown name is priced at the lower tier, so a cost is never overstated.
  for (const model of standard) assert.equal(pictureTokens([3840, 2160], model), 1560, String(model));
});

test('no picture ever costs more than its tier allows, whatever its shape', () => {
  const sizes = [[1, 1], [29, 29], [1568, 1568], [1569, 1568], [30000, 4], [4, 30000], [9000, 9000], [2576, 1449]];
  for (const size of sizes) {
    assert.ok(pictureTokens(size, 'claude-sonnet-4-5') <= 1568, `${size.join('x')} standard`);
    assert.ok(pictureTokens(size, 'claude-opus-4-7') <= 4784, `${size.join('x')} high`);
  }
  assert.equal(pictureTokens(null, 'claude-opus-5-6'), 0); // nothing to count
});

test('shrunk keeps the shape, never enlarges, and never drops a side below one pixel', () => {
  assert.deepEqual(shrunk([1920, 1080], 1568), [1568, 882]);
  assert.deepEqual(shrunk([1080, 1920], 1568), [882, 1568]); // a tall picture keeps its shape too
  assert.deepEqual(shrunk([100, 50], 1000), [100, 50]); // already small, so left alone
  assert.deepEqual(shrunk([1568, 882], 1568), [1568, 882]); // already at the limit
  assert.deepEqual(shrunk([10_000, 10], 100), [100, 1]); // a sliver of a picture keeps one pixel
  assert.deepEqual(shrunk([1000, 1000], 1), [1, 1]);
  assert.equal(shrunk(null, 100), null);
});

test('non-finite dimensions never hang or produce NaN', () => {
  for (const bad of [[Infinity, 100], [100, Infinity], [NaN, 100], [100, -1], [100, 0]]) {
    assert.equal(pictureTokens(bad, 'claude-opus-5-6'), 0, String(bad));
    assert.equal(shrunk(bad, 1000), null, String(bad));
  }
  assert.equal(shrunk([800, 600], Infinity), null);
  assert.equal(shrunk([800, 600], NaN), null);
  assert.equal(shrunk([800, 600], 0), null);
});

test('MIME line-wrapped base64 over 64 KB still parses cleanly for PNG, GIF and WebP', () => {
  const wrap76 = (text) => text.replace(/.{1,76}/g, '$&\n');
  const pad = (b64) => Buffer.concat([Buffer.from(b64, 'base64'), Buffer.alloc(60_000, 0)]).toString('base64');
  assert.deepEqual(pictureSize(wrap76(pad(png(1024, 768)))), [1024, 768]);
  assert.deepEqual(pictureSize(wrap76(pad(gif(150, 103)))), [150, 103]);
  assert.deepEqual(pictureSize(wrap76(pad(webpLossy(320, 200)))), [320, 200]);
  assert.deepEqual(pictureSize(wrap76(jpeg(800, 600, { exif: 60_000 }))), [800, 600]);
});

test('malformed JPEG and WebP headers return null instead of bogus sizes', () => {
  // JPEG SOF segment shorter than 7 bytes (length = 5) is corrupt.
  assert.equal(pictureSize(picture([0xff, 0xd8, 0xff, 0xc0, 0, 5, 8, 1, 2])), null);
  // JPEG EOI (0xd9) ends the image, so a fake SOF after EOI must be ignored.
  assert.equal(pictureSize(picture([0xff, 0xd8, 0xff, 0xd9, 0xff, 0xc0, 0, 17, 8, ...be16(600), ...be16(800), 3, 1, 0, 0, 2, 0, 0, 3, 0, 0])), null);
  // WebP VP8L requires 0x2f signature byte; VP8 lossy requires keyframe bit 0.
  assert.equal(pictureSize(riff('VP8L', [0x00, 0x3f, 0xc1, 0x31, 0x00])), null);
  assert.equal(pictureSize(riff('VP8 ', [0x01, 0, 0, 0x9d, 0x01, 0x2a, ...le16(320), ...le16(200)])), null);
});

test('Bedrock and Vertex version suffixes do not confuse the vision tier', () => {
  assert.equal(pictureTokens([3840, 2160], 'anthropic.claude-opus-4-6-v1:0'), 1560);
  assert.equal(pictureTokens([3840, 2160], 'anthropic.claude-sonnet-4-5-20250929-v1:0'), 1560);
  assert.equal(pictureTokens([3840, 2160], 'claude-sonnet-4-5@20250929'), 1560);
  assert.equal(pictureTokens([3840, 2160], 'anthropic.claude-opus-4-7-v1:0'), 4784);
  assert.equal(pictureTokens([3840, 2160], 'claude-opus-4-7@20260101[1m]'), 4784);
});

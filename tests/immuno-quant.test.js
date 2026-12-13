'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const UTIF = require('utif');

const ctx = { UTIF };
ctx.window = ctx;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../lib/immuno-quant.js'), 'utf8'), ctx);
const { decode, validatePolygon, stats } = ctx.ImmunoQuant;
const rectangle = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

// Build a stripped RGB TIFF with the package's real IFD encoder.
function rgb(width, height, payload, tags = {}) {
  const header = UTIF.encode([{
    t256: [width], t257: [height], t258: [8, 8, 8], t259: [1], t262: [2],
    t273: [512], t277: [3], t278: [height], t279: [payload.length], ...tags,
  }]);
  const out = new Uint8Array(512 + payload.length);
  out.set(new Uint8Array(header)); out.set(payload, 512);
  return out;
}

function pack(codes) {
  const bits = codes.map(([n, width]) => n.toString(2).padStart(width, '0')).join('');
  return Uint8Array.from(bits.match(/.{1,8}/g), s => parseInt(s.padEnd(8, '0'), 2));
}

test('returns exact native bytes for each channel from RGB strips and RGBA', () => {
  const src = rgb(2, 2, [0, 10, 20, 1, 11, 21, 2, 12, 22, 3, 13, 23],
    { t273: [512, 518], t278: [1], t279: [6, 6] });
  for (const [i, channel] of [...'RGB'].entries()) {
    const result = decode(src.buffer, channel);
    assert.equal(result.width, 2); assert.equal(result.height, 2);
    assert.deepEqual([...result.values], [0, 1, 2, 3].map(j => j + i * 10));
  }
  const rgba = UTIF.encodeImage(new Uint8Array([9, 20, 11, 30, 3, 77, 255, 255]), 2, 1);
  assert.deepEqual([...decode(rgba, 'G').values], [20, 77]);
  assert.equal(decode(src, 'G').rgb, undefined);
  const native = decode(src, 'G', {rgb:true});
  assert.deepEqual([...native.rgb], [...src.slice(512)]);
  assert.deepEqual([...native.values], [10,11,12,13]);
  assert.deepEqual([...decode(rgba, 'G', {rgb:true}).rgb], [9,20,11,3,77,255]);
  const padded = Buffer.concat([Buffer.alloc(7), Buffer.from(src), Buffer.alloc(8)]);
  assert.deepEqual([...decode(padded.subarray(7, -8), 'B').values], [20, 21, 22, 23]);
});

test('checks LZW strips, including a clear and an in-dictionary symbol', () => {
  const compressed = pack([256, 11, 22, 33, 258, 33, 257].map(v => [v, 9]));
  const b = rgb(2, 1, compressed, { t259: [5] });
  assert.deepEqual([...decode(b, 'G').values], [22, 22]);
  for (const codes of [[256, 1, 2, 3], [256, 1, 2, 257], [256, 1, 2, 3, 4, 257], [256, 440, 257]]) {
    assert.throws(() => decode(rgb(1, 1, pack(codes.map(n => [n, 9])), { t259: [5] }), 'R'));
  }
});

test('accepts microscope LZW EOI at width change without mutating input', () => {
  // 254 data codes grow the dictionary to 511. Code 258 emits two
  // bytes instead of one, for exactly 255 RGB component values.
  const stream = [256, ...Array.from({ length: 253 }, (_, i) => i), 258];
  const expected = [...Array.from({ length: 253 }, (_, i) => i), 0, 1];
  for (const endBits of [9, 10]) {
    const payload = pack([...stream.map(n => [n, 9]), [257, endBits]]);
    const b = rgb(85, 1, payload, { t259: [5] });
    const saved = b.slice();
    const result = decode(b.buffer, 'B');
    assert.deepEqual([...result.values], expected.filter((v, i) => i % 3 === 2));
    assert.deepEqual(b, saved);
  }
});

test('rejects unsupported formats, damaged strips and huge sizes before decoding', () => {
  const base = rgb(1, 1, [1, 2, 3]);
  for (const tags of [{ t258: [16,16,16] }, { t259: [7] }, { t262: [1] }, { t274: [6] },
    { t277: [1] }, { t284: [2] }, { t278: [0] }, { t273: [10000] }, { t279: [2] }]) {
    assert.throws(() => decode(rgb(1, 1, [1, 2, 3], tags), 'B'));
  }
  assert.throws(() => decode(rgb(12000, 12000, [1, 2, 3]), 'B'), /寸法/);
  assert.throws(() => decode(base, 'TH'));
  assert.throws(() => decode(rgb(1, 1, [1,2,3], { t273: [8] }), 'B'));
  assert.throws(() => decode(rgb(1, 2, [1,2,3,4,5,6], { t273: [512,513], t278: [1], t279: [3,3] }), 'G'));
  assert.throws(() => decode(base.slice(0, -1), 'R'));
  assert.throws(() => decode(new ArrayBuffer(8), 'G'));
  const badCount = base.slice(); new DataView(badCount.buffer).setUint32(14, 0xffffffff);
  assert.throws(() => decode(badCount, 'B'));
});

test('rejects self-contact, repeated points, reversals, invalid or unbounded coordinates', () => {
  for (const p of [[], [[0,0],[1,1]], [[0,0],[2,2],[0,2],[2,0]],
    [[0,0],[3,0],[1,0],[1,3]], [[0,0],[4,0],[2,2],[2,0],[0,4]],
    [[0,0],[2,0],[2,0],[2,2]], [[0,0],[2,0],[0,1],[0,0]], [[0,0],[1,1],[2,2]],
    [[0,0],[NaN,1],[1,1]], rectangle(-1,0,2,2), rectangle(1,1,4,4), Array(1025).fill([0,0])]) {
    assert.throws(() => validatePolygon(p, 4, 4));
  }
  assert.equal(validatePolygon([[0,0],[1,0],[2,0],[2,2],[0,2]], 2, 2), true);
  assert.throws(() => stats({ width: 2, height: 1, values: new Uint8Array(1) }, rectangle(0,0,2,1)));
});

test('histogram gives population SD, even median, endpoints and count of saturated pixels', () => {
  const f = { width: 2, height: 2, values: Uint8Array.of(255, 0, 1, 4) };
  const result = stats(f, rectangle(0,0,2,2));
  assert.deepEqual({ ...result }, { count: 4, min: 0, max: 255, mean: 65, median: 2.5,
    sd: Math.sqrt((190 ** 2 + 65 ** 2 + 64 ** 2 + 61 ** 2) / 4), at255: 1 });
  assert.deepEqual({ ...stats(f, rectangle(0,0,0.45,2)) },
    { count: 0, mean: null, median: null, min: null, max: null, sd: null, at255: 0 });
  assert.deepEqual({ ...stats(f, rectangle(0.5,0.5,1,1)) },
    { count: 1, mean: 255, median: 255, min: 255, max: 255, sd: 0, at255: 1 });
});

test('concave shapes with multiple spans and reversed winding match direct ray casting', () => {
  const f = { width: 8, height: 7, values: Uint8Array.from({ length: 56 }, (_, i) => i) };
  const p = [[0,0],[8,0],[8,7],[6,5.5],[5,2],[2,2],[2,7],[0,7]];
  const expected = [...f.values].filter(i => {
    const x = i % 8 + .5, y = Math.floor(i / 8) + .5;
    return p.reduce((inside, a, j) => {
      const b = p[(j + 1) % p.length];
      return (a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0] ? !inside : inside;
    }, false);
  });
  const s = stats(f, p);
  assert.equal(s.count, expected.length);
  assert.equal(s.mean, expected.reduce((a,b) => a+b) / s.count);
  assert.deepEqual(stats(f, p.slice().reverse()), s);
});

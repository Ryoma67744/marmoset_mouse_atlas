'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('../lib/immuno-mip.js');
require('../stack3d/immuno-renderer.js');
const { create, crop, lut } = globalThis.ImmunoMIP;

const slice = (n, width = 5, height = 3) => ({ n, width, height });
const settings = { channel: 'R', center: 25, radius: 2, box: { x: -2.5, y: -1.5, w: 5, h: 3 } };

function image({ width, height }, red, blue = 0) {
  const frames = {};
  for (const [key, value] of [['R', red], ['B', blue]]) {
    frames[key] = { values: typeof value === 'function' ?
      Uint8Array.from({ length: width * height }, (_, i) => value(i % width, Math.floor(i / width))) :
      new Uint8Array(width * height).fill(value) };
  }
  return { width, height, frames };
}

function paint(projection, enhance) {
  let bytes;
  projection.paint({
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData(pic) { bytes = pic.data; }
  }, enhance);
  return bytes;
}

test('windows count actual section numbers, preserve gaps, and reject held or duplicated inputs', () => {
  const sections = Array.from({ length: 35 }, (_, i) => slice(41 - i));
  const window = (center, radius) => create(sections, { ...settings, center, radius }, 41, 31).list.map(s => s.n);
  assert.deepEqual(window(31, 2), [29, 30, 31, 32, 33]);
  assert.deepEqual(window(7, 2), [7, 8, 9]);
  assert.deepEqual(window(41, 2), [39, 40, 41]);
  assert.deepEqual(window(25, 2), [23, 24, 25]);
  assert.deepEqual(window(28, 2), [28, 29, 30]);
  assert.deepEqual(window(25, 4), [21, 22, 23, 24, 25, 28, 29]);
  assert.deepEqual(window(25, 0), [25]);
  assert.throws(() => window(26, 2), /対象切片/);
  assert.throws(() => create([slice(25), slice(25)], settings, 41, 31), /対象切片/);
  assert.equal(sections[0].n, 41);
});

test('all ties including measured zeros survive across 33 planes, gaps have no hit, no partial readout', () => {
  const all = Array.from({ length: 35 }, (_, i) => slice(7 + i));
  const mip = create(all, { ...settings, radius: 34 }, 101, 101);
  assert.equal(mip.list.length, 33);
  for (const s of [...mip.list].reverse()) {
    assert.equal(mip.hit(50, 50), null);
    const src = image(s, x => x === 2 ? 0 : [7, 15, 41].includes(s.n) ? 251 : 250);
    mip.add(s, src);
    src.frames.R.values.fill(255);
  }
  assert.deepEqual(mip.hit(50, 50), { value: 0, hits: mip.list.map(s => ({ n: s.n, x: 2, y: 1 })) });
  assert.deepEqual(mip.hit(68, 50), { value: 251, hits: [7, 15, 41].map(n => ({ n, x: 3, y: 1 })) });
  assert.equal(mip.hit(0, 0), null);
  assert.equal(mip.hit(101, 50), null);
  assert.throws(() => mip.add(mip.list[0], image(mip.list[0], 0)));
  assert.throws(() => mip.add(all.find(s => s.n === 26), image(slice(26), 255)));
});

test('the common box is fixed in XY, clockwise pose and camera pan are each applied once', () => {
  const s = slice(25);
  const options = { ...settings, box: { x: 9.5, y: -6.5, w: 1, h: 1 }, panX: 13, panY: -20,
    poses: { 25: { angle: 90, dx: 9, dy: -7 } } };
  const mip = create([s], options, 101, 101);
  const src = image(s, (x, y) => 100 * y + x);
  mip.add(s, { source: { width: s.width, height: s.height }, frames: src.frames });
  assert.deepEqual(mip.hit(63, 30), { value: 3, hits: [{ n: 25, x: 3, y: 0 }] });
  assert.equal(mip.hit(63, 85), null);
});

test('an oblique projection leaves 25–28 three times farther apart than 24–25, even from behind', () => {
  const all = [24, 25, 26, 27, 28].map(n => slice(n, 2, 2));
  for (const sign of [1, -1]) {
    const mip = create(all, { ...settings, radius: 3, box: { x: -1, y: -1, w: 2, h: 2 },
      spacing: 10, yaw: sign * Math.PI * 3 / 4 }, 401, 101);
    for (const s of mip.list) mip.add(s, image(s, s.n));
    const values = [-2, -1, 0, 1, 2].map(offset => mip.hit(200 + sign * offset * 93, 50)?.value);
    assert.deepEqual(values, [24, 25, undefined, undefined, 28]);
  }
});

test('display transfer and independent nuclear peaks never compete with the raw maximum', () => {
  const a = slice(25), b = slice(24);
  const mip = create([a, b], { ...settings, gray: true }, 101, 101);
  const plain = create([a, b], settings, 101, 101);
  const blue = create([a, b], { ...settings, channel: 'B', gray: true }, 101, 101);
  for (const p of [mip, plain, blue]) {
    p.add(a, image(a, x => x === 2 ? 20 : 255, 0));
    p.add(b, image(b, x => x === 2 ? 19 : 254, 255));
  }
  const idx = (50 * 101 + 50) * 4;
  assert.ok(paint(mip, true)[idx + 1] > paint(plain, true)[idx + 1]);
  assert.notDeepEqual(paint(mip, true), paint(mip, false));
  assert.deepEqual(mip.hit(50, 50), { value: 20, hits: [{ n: 25, x: 2, y: 1 }] });
  assert.deepEqual(mip.hit(68, 50), { value: 255, hits: [{ n: 25, x: 3, y: 1 }] });
  assert.deepEqual(blue.hit(50, 50), { value: 255, hits: [{ n: 24, x: 2, y: 1 }] });
  for (const channel of ['R', 'G', 'B']) {
    const enhanced = lut(channel), linear = lut(channel, false);
    assert.equal(enhanced[3], 0);
    assert.equal(enhanced[1023], 255);
    for (let v = 1; v < 256; v++) {
      assert.ok(enhanced[4 * v + 3] >= enhanced[(v - 1) * 4 + 3] && enhanced[4 * v + 3] > 0);
      assert.equal(linear[4 * v + 3], v);
    }
  }
});

test('a cropped stack yields exactly the same raw values, integer coordinates, ties and colors', () => {
  const poses = { 23: { angle: -17, dx: 23, dy: 9 }, 24: { angle: 21, dx: 9, dy: -4 },
    25: { angle: 90, dx: 55, dy: -8 } };
  const options = { ...settings, box: { x: -8, y: -11, w: 35, h: 19 }, poses, spacing: 12,
    yaw: 0.71, pitch: -0.32, gray: true, zoom: 1.1 };
  const list = [23, 24, 25].map(n => slice(n, 47, 29));
  const full = create(list, options, 111, 75), cropped = create(list, options, 111, 75);
  for (const s of list) {
    const raw = image(s, (x, y) => (x * 7 + y * s.n) % 256, (x, y) => y * x % 256);
    const small = crop(s, poses[s.n], options.box, raw, ['R', 'B']);
    assert.ok(small.crop.w * small.crop.h < s.width * s.height);
    if (s.n === 25) assert.equal(small.crop.w * small.crop.h, 0);
    assert.notEqual(small.frames.R.values.buffer, raw.frames.R.values.buffer);
    full.add(s, raw);
    cropped.add(s, small);
  }
  let count = 0;
  for (let x = 0; x < 111; x++) for (let y = 0; y < 75; y++) {
    const hit = full.hit(x, y);
    if (hit) count++;
    assert.deepEqual(cropped.hit(x, y), hit);
  }
  assert.ok(count > 1000);
  assert.deepEqual(paint(full, true), paint(cropped, true));
});

test('an included box edge can map to the last pixel of a rotated crop', () => {
  const s = slice(25, 20, 20), raw = image(s, 91), box = { x: -8, y: -2, w: 4, h: 4 };
  const pose = { angle: 90 }, options = { ...settings, box, poses: { 25: pose } };
  const full = create([s], options, 100, 100), cropped = create([s], options, 100, 100);
  full.add(s, raw);
  cropped.add(s, crop(s, pose, box, raw, ['R']));
  assert.equal(full.hit(5, 5).value, 91);
  assert.deepEqual(cropped.hit(5, 5), full.hit(5, 5));
});

test('crop reads selected channels only, thumbnail preview and malformed frames provide no raw value', () => {
  const s = slice(25, 20, 12), raw = image(s, 188), box = { x: -4, y: -2, w: 6, h: 5 };
  const small = crop(s, {}, box, raw, ['R']);
  assert.deepEqual(small.crop, { x: 6, y: 4, w: 6, h: 5 });
  assert.deepEqual(Object.keys(small.frames), ['R']);
  assert.equal(small.frames.R.values.length, 30);
  const mip = create([s], { ...settings, gray: true }, 101, 101);
  assert.throws(() => mip.add(s, small), /画素/);
  assert.throws(() => crop(s, {}, box, image(slice(25), 1), ['R']), /原寸/);
  assert.equal(mip.hit(50, 50), null);
  mip.add(s, image(slice(25), 13));
  assert.equal(mip.hit(50, 50), null);
  assert.ok(paint(mip, false)[(50 * 101 + 50) * 4] > 6);
});

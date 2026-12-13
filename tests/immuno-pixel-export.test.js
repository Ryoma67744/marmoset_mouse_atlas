'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gunzipSync } = require('node:zlib');
require('../lib/immuno-pixel-export.js');

function slice(width, height) {
  const frames = {};
  for (const [j, key] of ['G','R','B'].entries()) {
    frames[key] = { width, height, values: Uint8Array.from({ length: width * height }, (_, i) => i + j) };
  }
  return { n: 25, width, height, native: { frames }, values: { G: [99], R: [88], B: [77] } };
}

test('gzipped pixel CSV preserves raw zeros, saturated pixels and native coordinates across chunks', async () => {
  const input = slice(257, 81), progress = [];
  const blob = await ImmunoPixelExport.csv(input, { onProgress: p => progress.push(p) });
  assert.equal(blob.type, 'application/gzip');
  const lines = gunzipSync(await blob.arrayBuffer()).toString().split('\r\n');
  assert.equal(lines.shift(), 'slice,x,y,TH,TPH2,Hoechst');
  assert.equal(lines.pop(), '');
  assert.equal(lines.length, input.width * input.height);
  lines.forEach((row, i) => {
    assert.equal(row, [25, i % 257, Math.floor(i / 257), i % 256, (i + 1) % 256, (i + 2) % 256].join(','));
  });
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 100);
  assert.ok(progress.every((p, i) => Number.isInteger(p) && (!i || p > progress[i - 1])));
});

test('pixel CSV cancels both before export and during compression', async () => {
  const input = slice(257, 81);
  const controller = new AbortController();
  const options = { signal: controller.signal, onProgress(p) { if (p > 0 && p < 100) controller.abort(); } };
  await assert.rejects(ImmunoPixelExport.csv(input, options), { name: 'AbortError' });
  await assert.rejects(ImmunoPixelExport.csv(input, options), { name: 'AbortError' });
});

test('pixel CSV rejects held sections and missing or mismatched native planes', async () => {
  for (const n of [26, 27]) await assert.rejects(ImmunoPixelExport.csv({ ...slice(3, 2), n }), /切片番号/);
  const s = slice(3, 2);
  s.native.frames.R.width = 2;
  await assert.rejects(ImmunoPixelExport.csv(s), /原寸画素/);
  delete s.native;
  await assert.rejects(ImmunoPixelExport.csv(s), /原寸画素/);
});

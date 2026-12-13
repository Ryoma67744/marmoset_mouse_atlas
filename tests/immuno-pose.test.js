'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('../lib/immuno-pose.js');
const { estimate } = globalThis.ImmunoPose;

function sample({ angle = 0, dx = 0, dy = 0, radiusX = 33, radiusY = 15, step = 32 } = {}) {
  const w = 104, h = 86, B = new Float32Array(w * h);
  const theta = angle * Math.PI / 180, c = Math.cos(theta), s = Math.sin(theta);
  for (let i = 0; i < B.length; i++) {
    const x = (i % w) + 0.5 - w / 2 - dx, y = Math.floor(i / w) + 0.5 - h / 2 - dy;
    const d = ((x * c + y * s) / radiusX) ** 2 + ((y * c - x * s) / radiusY) ** 2;
    B[i] = d <= 1 ? 50 : 3;
  }
  return { n: 12, width: w * step, height: h * step, w, h, step, values: { B } };
}

test('IF display centering ignores isolated bright debris, MSI coordinates and stain amplitudes', () => {
  const slice = sample({ dx: 9, dy: -11 });
  slice.values.B[3 * slice.w + 5] = 255;
  slice.values.R = new Float32Array(slice.w * slice.h).fill(255);
  slice.stack3d = { rotationDeg: 180, offsetXPx: 500 };
  const before = structuredClone(slice);
  const pose = estimate(slice);
  assert.equal(pose.ok, true);
  assert.equal(pose.angle, 0);
  assert.equal(pose.dx, -9 * slice.step);
  assert.equal(pose.dy, 11 * slice.step);
  assert.deepEqual(slice, before);
});

test('IF tilt uses clockwise image coordinates and translates after rotation', () => {
  for (const degrees of [-16, 20]) {
    const slice = sample({ angle: degrees, dx: 5, dy: -3, step: 16 });
    const p = estimate(slice);
    assert.ok(p.ok && Math.abs(p.angle + degrees) <= 2, JSON.stringify(p));
    const theta = p.angle * Math.PI / 180;
    assert.ok(Math.abs(p.dx + (5 * Math.cos(theta) + 3 * Math.sin(theta)) * slice.step) <= slice.step);
    assert.ok(Math.abs(p.dy + (5 * Math.sin(theta) - 3 * Math.cos(theta)) * slice.step) <= slice.step);
  }
});

test('round, slightly tilted and clipped-edge grids do not force a rotation', () => {
  const edge = sample();
  edge.width -= 10; edge.height -= 8;
  const p = estimate(edge);
  assert.ok(p.ok);
  assert.deepEqual([p.dx, p.dy, p.angle], [-5, -4, 0]);
  assert.equal(estimate(sample({ radiusX: 23, radiusY: 23 })).angle, 0);
  assert.equal(estimate(sample({ angle: 4 })).angle, 0);
});

test('uncertain, missing or held IF imagery leaves pose unchanged', () => {
  const split = sample(), uniform = sample(), bad = sample();
  for (let i = 0; i < split.values.B.length; i++) if (Math.abs(i % split.w - 52) < 4) split.values.B[i] = 3;
  uniform.values.B.fill(13); bad.values.B[0] = NaN;
  for (const s of [null, {}, split, uniform, bad, { ...sample(), h: 12 }, { ...sample(), n: 26 }, { ...sample(), n: 27 }]) {
    const p = estimate(s);
    assert.deepEqual([p.ok, p.dx, p.dy, p.angle], [false, 0, 0, 0]);
    assert.ok(p.reason);
  }
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const code = fs.readFileSync(require.resolve('../viewer/immuno-canvas.js'), 'utf8');

function fixture() {
  const events = {}, writes = [], annotations = [], drafts = [], finishes = [], hovers = [];
  const rect = { left: 17, top: 8, width: 240, height: 180 };
  let draw, resize;
  const noop = () => {};
  const window = {
    devicePixelRatio: 2, addEventListener: noop, removeEventListener: noop,
    requestAnimationFrame(fn) { draw = fn; return 1; },
    cancelAnimationFrame() { draw = null; },
    ResizeObserver: class {
      constructor(fn) { resize = fn; }
      observe() {}
      disconnect() { resize = null; }
    }
  };
  const ctx = {
    setTransform: noop, fillRect: noop, save: noop, transform: noop, drawImage: noop, restore: noop,
    beginPath: noop, lineTo: noop, closePath: noop, stroke: noop, arc: noop, fill: noop, setLineDash: noop,
    strokeText: noop, fillText: noop, moveTo(x, y) { annotations.push([x, y]); },
    createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData(image, x, y) { writes.push({ y, bytes: Array.from(image.data) }); }
  };
  const canvas = {
    style: { cursor: 'auto', touchAction: 'auto' }, getContext: () => ctx,
    ownerDocument: { createElement: () => ({ getContext: () => ctx }) },
    getBoundingClientRect: () => rect, setPointerCapture: noop,
    addEventListener(name, fn) { events[name] = fn; },
    removeEventListener(name) { delete events[name]; }
  };
  vm.runInNewContext(code, { window });
  const api = window.ImmunoCanvas.create(canvas, {
    onDraft: p => drafts.push(structuredClone(p)),
    onFinish: p => finishes.push(structuredClone(p)),
    onHover: (x, y) => hovers.push([x, y])
  });
  const frame = { width: 6, height: 2, values: Uint8Array.of(0, 10, 50, 90, 100, 255, 0, 0, 0, 0, 0, 0) };
  api.setFrame(frame, 'G', 10, 90);
  function flush() { const fn = draw; draw = null; fn?.(); }
  function emit(type, x, y, extra = {}) {
    events[type]({ clientX: x + rect.left, clientY: y + rect.top, button: 0,
      pointerId: 7, detail: 1, preventDefault: noop, ...extra });
  }
  return { api, frame, canvas, events, writes, annotations, drafts, finishes, hovers, emit, flush, rect, resize: () => resize() };
}

test('windowing changes only the cached RGBA preview and handles partial strips', () => {
  const { api, frame, writes, flush } = fixture();
  const before = frame.values.slice();
  flush();
  assert.deepEqual(writes[0].bytes.slice(0, 20), [
    0, 0, 0, 255, 0, 0, 0, 255, 0, 128, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255
  ]);
  api.setFrame(frame, 'G', 10, 90);
  api.rotate(90);
  api.setRois([], null);
  flush();
  assert.equal(writes.length, 1);
  for (const [color, rgb] of [['R', [50, 0, 0]], ['B', [0, 0, 50]], ['gray', [50, 50, 50]]]) {
    api.setFrame(frame, color, 0, 255);
    flush();
    assert.deepEqual(writes.at(-1).bytes.slice(8, 11), rgb);
  }
  assert.deepEqual(frame.values, before);
  const values = new Uint8Array(129);
  values[128] = 73;
  api.setFrame({ width: 1, height: 129, values }, 'G');
  flush();
  assert.equal(writes.at(-1).y, 128);
  assert.deepEqual(writes.at(-1).bytes.slice(0, 4), [0, 73, 0, 255]);
});

test('all quarter turns preserve native edges, subpixel vertices and ROI positions at high DPR', () => {
  const { api, canvas, annotations, drafts, hovers, emit, flush, rect, resize } = fixture();
  api.setRois([{ id: 1, name: 'ROI', points: [[1.25, 0.5], [2, 1], [0, 1]] }], 1);
  api.setDrawing(true);
  for (const [x, y, degrees] of [[50, 70, 0], [135, 37.5, 90], [190, 110, 90], [105, 142.5, 90], [190, 110, -90]]) {
    api.rotate(degrees);
    annotations.length = 0;
    flush();
    assert.deepEqual(annotations[0], [x, y]);
    emit('pointermove', x, y);
    assert.deepEqual(hovers.at(-1), [1, 0]);
    emit('click', x, y);
    assert.deepEqual(drafts.at(-1).at(-1), [1.25, 0.5]);
  }
  assert.equal(canvas.width, 480);
  assert.equal(canvas.height, 360);
  rect.width = 120;
  resize();
  flush();
  assert.equal(canvas.width, 240);
  emit('click', 0, 70);
  assert.deepEqual(drafts.at(-1).at(-1), [6, 2]);
  emit('pointermove', 0, 70);
  assert.deepEqual(hovers.at(-1), [5, 1]);
  emit('pointermove', 1, 20);
  assert.deepEqual(hovers.at(-1), [null, null]);
  emit('click', 1, 20);
  assert.equal(drafts.length, 6);
});

test('zoom anchors the pointer and dragging during drawing pans without inserting a vertex', () => {
  const { api, emit, drafts, writes, flush } = fixture();
  api.setDrawing(true);
  api.rotate(-90);
  flush();
  emit('wheel', 105, 142.5, { deltaY: -400, deltaMode: 0 });
  emit('click', 105, 142.5);
  emit('pointerdown', 105, 142.5);
  emit('pointermove', 135, 120);
  emit('pointerup', 135, 120);
  emit('click', 135, 120);
  assert.equal(drafts.length, 1);
  emit('pointerdown', 135, 120);
  emit('pointerup', 135, 120);
  emit('click', 135, 120);
  for (const [x, y] of drafts.at(-1)) {
    assert.ok(Math.abs(x - 1.25) < 1e-8 && Math.abs(y - 0.5) < 1e-8);
  }
  flush();
  assert.equal(writes.length, 1);
});

test('double click finishes once, preserves the draft for validation and teardown releases events', () => {
  const { api, emit, drafts, finishes, frame, canvas, events } = fixture();
  emit('click', 50, 70);
  assert.equal(drafts.length, 0);
  api.setDrawing(true);
  emit('click', 40, 90);
  emit('click', 80, 90);
  emit('dblclick', 80, 90);
  assert.equal(finishes.length, 0);
  emit('click', 80, 110);
  emit('click', 80, 110, { detail: 2 });
  emit('dblclick', 80, 110);
  assert.deepEqual(finishes, [[[1, 1], [2, 1], [2, 1.5]]]);
  api.setDrawing(false);
  api.setFrame(frame, 'gray');
  api.fit();
  api.undo();
  assert.deepEqual(drafts.at(-1), [[1, 1], [2, 1]]);
  api.clearDraft();
  assert.deepEqual(drafts.at(-1), []);
  api.setFrame(null);
  api.setDrawing(true);
  emit('click', 40, 90);
  assert.deepEqual(drafts.at(-1), []);
  api.destroy();
  assert.deepEqual(Object.keys(events), []);
  assert.deepEqual(canvas.style, { cursor: 'auto', touchAction: 'auto' });
});

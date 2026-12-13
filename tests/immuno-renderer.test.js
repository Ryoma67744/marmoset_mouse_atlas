'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const scope = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../stack3d/immuno-renderer.js'), 'utf8'), scope);
const { create, paintPreview } = scope.ImmunoRenderer;

function harness(w = 630, h = 410, devicePixelRatio = 1) {
  const pending = new Map(), tiles = [], listeners = new Map(), refs = new Set();
  let sequence = 0;
  const win = {
    devicePixelRatio,
    requestAnimationFrame(fn) { pending.set(++sequence, fn); return sequence; },
    cancelAnimationFrame(id) { pending.delete(id); },
    addEventListener(type, fn) { refs.add(fn); }, removeEventListener(type, fn) { refs.delete(fn); }
  };
  const doc = { defaultView: win, createElement() { const tile = canvas(); tiles.push(tile); return tile; } };
  function canvas() {
    const ctx = {
      calls: [], labels: [],
      scale: [1, 0, 0, 1, 0, 0],
      setTransform(...matrix) { this.scale = matrix; },
      transform(...matrix) { this.affine = matrix; },
      save() {}, restore() {}, clip() {}, strokeRect() {}, rect(...rect) { this.clipBox = rect; },
      beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
      fillText(label) { this.labels.push(label); },
      fillRect() { this.calls = []; this.labels = []; this.output = null; },
      createImageData(width, height) { return { width, height, data: new Uint8ClampedArray(width * height * 4) }; },
      putImageData(img) { this.output = img; },
      drawImage(source, ...size) { this.calls.push({ source, size, matrix: this.affine, rect: this.clipBox, alpha: this.globalAlpha }); }
    };
    return {
      ownerDocument: doc, style: {}, clientWidth: w, clientHeight: h, tabIndex: -1, ctx,
      getContext(type) { assert.equal(type, '2d'); return ctx; },
      toDataURL(type) { assert.equal(type, 'image/png'); return 'data:image/png;base64,X'; },
      addEventListener(t, f) { listeners.set(t, f); }, removeEventListener(t) { listeners.delete(t); },
      getBoundingClientRect() { return { left: 0, top: 0, width: w, height: h }; },
      focus() {}, setPointerCapture() {}, hasPointerCapture() { return false; }
    };
  }
  const main = canvas();
  return {
    main, tiles, ctx: main.ctx, pending, listeners, refs,
    event(type, e) { listeners.get(type)({ preventDefault() {}, stopPropagation() {}, ...e }); },
    flush() { const callbacks = [...pending.values()]; pending.clear(); callbacks.forEach(fn => fn()); }
  };
}
function sample(n, overrides) {
  const s = { n, width: 5, height: 3, step: 2, w: 3, h: 2, ...overrides };
  s.values = { R: new Float32Array(s.w * s.h), G: new Float32Array(s.w * s.h), B: new Float32Array(s.w * s.h) };
  s.values.G.fill(100 + n); return s;
}
function options() {
  const channel = { enabled: true, high: 255 };
  return { channels: { G: { ...channel }, R: { ...channel }, B: { ...channel } }, spacing: 4, opacity: 0.6 };
}
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, [a, b].join(' != '));

test('native planes preserve scale, missing indices and order from either side, independent of input ordering', () => {
  const h = harness(), app = create(h.main);
  const items = [28, 26, 24, 25, 27].map(n => sample(n));
  app.render(items, options()); h.flush();
  const sections = () => h.ctx.calls.map(c => c.source.ctx.output.data[3] - 100);
  assert.deepEqual(sections(), [28, 25, 24]);
  assert.equal(h.tiles.length, 3);
  assert.ok(h.ctx.labels.includes('26・27 保留'));
  const [a,b,c] = h.ctx.calls.map(r => r.matrix);
  close(a[4] - b[4], 3 * (b[4] - c[4]));
  close(a[5] - b[5], 3 * (b[5] - c[5]));
  for (const call of h.ctx.calls) {
    assert.equal(call.alpha, 0.6);
    assert.deepEqual(call.size, [0,0,6,4]);
    assert.deepEqual(call.rect, [0,0,5,3]);
    assert.deepEqual(call.matrix.slice(0,4), a.slice(0,4));
  }
  for (let i = 0; i < 12; i++) h.event('keydown', { key: 'ArrowLeft' });
  h.flush(); assert.deepEqual(sections(), [24,25,28]);
  assert.deepEqual(items.map(x => x.n), [28,26,24,25,27]);
  assert.equal(h.tiles.length, 3);
  app.destroy();
});

test('transfer keeps weak fractional means, handles mixtures and never changes the source', () => {
  const h = harness(), app = create(h.main), s = sample(12), settings = options();
  s.values.G.set([0, 1/1024, 7.25, 12, 20, 255]); s.values.R[3] = 255; s.values.B[3] = 10;
  const snapshot = structuredClone(s);
  settings.channels.G = { enabled: true, low: 10, high: 20, threshold: 11 };
  app.render([s], settings); h.flush();
  const first = h.tiles[0], bytes = first.ctx.output.data;
  assert.deepEqual([...bytes.slice(0,8)], [0,0,0,0,0,255,0,1]);
  assert.deepEqual([...bytes.slice(8,12)], [0,255,0,92]);
  assert.deepEqual([...bytes.slice(12,16)], [255,153,10,255]);
  assert.deepEqual([...bytes.slice(16)], [0,255,0,255,0,255,0,255]);
  settings.channels.G.enabled = false;
  app.render([s], settings); h.flush();
  assert.equal(first.width, 0);
  assert.deepEqual([...h.tiles[1].ctx.output.data.slice(12,16)], [255,0,10,255]);
  assert.deepEqual(s, snapshot);
  app.destroy();
});

test('pose angles are clockwise in the original image and translation applies in common pixel units', () => {
  const h = harness(), app = create(h.main), settings = options();
  const slices = [sample(7), sample(8)];
  settings.poses = { 8: { angle: 90, dx: 10, dy: -7 } };
  app.render(slices, settings); app.front(); h.flush();
  const [rotated, base] = h.ctx.calls.map(r => r.matrix);
  const scale = base[0];
  close(rotated[0], 0); close(rotated[1], scale); close(rotated[2], -scale); close(rotated[3], 0);
  close(rotated[4] - 1.5 * scale - (base[4] + 2.5 * scale), 10 * scale);
  close(rotated[5] + 2.5 * scale - (base[5] + 1.5 * scale), -7 * scale);
  app.destroy();
});

test('numeric points use true partial block centers, leave gaps and do not round input values', () => {
  const h = harness(100, 80), app = create(h.main), s = sample(7), settings = options();
  s.values.G.fill(0); s.values.G[5] = 153.25; settings.mode = 'points'; settings.opacity = 1;
  app.render([s], settings); app.front(); h.flush();
  const { data, width } = h.ctx.output;
  const green = (x, y) => data[4 * (y * width + x) + 1];
  // x center 4.5/5, y center 2.5/3. The fit uses the smaller of w/12 and h/9 as margin.
  assert.ok(green(83,57) > 153);
  assert.equal(green(92,65), 20);
  assert.equal(green(50,40), 20);
  assert.equal(s.values.G[5], 153.25);
  const previous = green(83,57);
  settings.channels.G.threshold = 154; app.render([s], settings); h.flush();
  assert.equal(green(83,57), previous);
  s.values.G[5] = 7;
  app.render([{...s}], settings); h.flush();
  assert.ok(h.ctx.output.data[4 * (57 * width + 83) + 1] > 20);
  app.destroy();
});

test('preview and planes share the zero-based transfer in every single channel', () => {
  const h = harness(), app = create(h.main), settings = options();
  for (const [i,k] of ['R','G','B'].entries()) {
    const s = sample(25);
    s.values[k].set([0,1/1024,7.9853515625,8,40,80]);
    settings.channels = { [k]: { enabled:true, high:40, low:12, threshold:18 } };
    paintPreview(h.main, s, settings);
    const preview = h.tiles.at(-1).ctx.output.data;
    app.render([s],settings); h.flush();
    assert.deepEqual(h.tiles.at(-1).ctx.output.data, preview);
    assert.deepEqual([...preview.filter((_,j) => j%4===3)], [0,1,51,51,255,255]);
    assert.equal(preview[8+i],255);
  }
  app.destroy();
});

test('preview returns original indices after rotation on HiDPI and ignores unavailable sections', () => {
  const h = harness(304, 504, 2);
  const lookup = paintPreview(h.main, sample(25), { ...options(), poses: {25: {angle:90}} });
  assert.equal(h.main.width,608);
  assert.equal(h.ctx.calls[0].alpha,1);
  assert.deepEqual({...lookup.pixel(52,452)}, {x:4, y:2,index:5});
  assert.deepEqual({...lookup.pixel(252,52)}, {x:0, y:0,index:0});
  assert.equal(lookup.pixel(1,1), null);
  assert.equal(paintPreview(h.main, sample(26), options()).pixel(52,452), null);
  assert.equal(h.ctx.calls.length, 0);
});

test('zoom and pan reuse caches, export uses the current frame, teardown releases canvases and handlers', () => {
  const h = harness(), app = create(h.main), items = [sample(7)], settings = options();
  app.render(items, settings); h.flush();
  const m = h.ctx.calls[0].matrix;
  h.event('wheel', { deltaY:-200,clientX:315,clientY:205 });
  assert.match(app.exportPng(), /^data:image\/png/);
  assert.ok(h.ctx.calls[0].matrix[0] > m[0]);
  const enlarged = h.ctx.calls[0].matrix;
  h.event('pointerdown',{pointerId:1,button:2,clientX:10,clientY:20});
  h.event('pointermove',{pointerId:1,clientX:24,clientY:22});
  h.event('pointerup',{pointerId:1}); h.flush();
  close(h.ctx.calls[0].matrix[4],enlarged[4]+14); close(h.ctx.calls[0].matrix[5],enlarged[5]+2);
  app.reset(); h.flush();
  assert.deepEqual(h.ctx.calls[0].matrix,m);
  assert.equal(h.tiles.length,1);
  app.render([],settings); h.flush();
  assert.equal(h.tiles[0].width,0);
  assert.equal(h.ctx.calls.length,0);
  app.render(items,settings); app.destroy(); app.destroy();
  assert.equal(h.refs.size,0); assert.equal(h.listeners.size,0); assert.equal(h.pending.size,0);
  assert.equal(h.main.tabIndex,-1); assert.throws(() => app.exportPng(), /閉じました/);
});

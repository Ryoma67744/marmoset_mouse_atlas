'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('../lib/immuno-stack.js');
require('../lib/immuno-view.js');
const s = n => ({n, width: 33, height: 1, w: 2, h: 1, step: 32, source: {sha256: String(n).repeat(32)},
  values: {G:[0,255],R:[1.5,0],B:[2,4]}});
const rows = [s(25),s(28)];
const view = () => ({...ImmunoView.initial(), mode:'planes', poses: {25:{dx:2,dy:0,angle:-20},28:{dx:0,dy:1,angle:10}},
  selectedN:25, hidden:new Set([28])});
test('immuno stack settings round-trip by slice + immutable sources, not local blob IDs', () => {
  const a = view();
  const record = JSON.parse(JSON.stringify(ImmunoView.pack(rows,a)));
  assert.deepEqual(ImmunoView.restore(rows.map(s=>({...s,id:'new'+s.n})),record),a);
  record.sections[0].dx = -1;
  assert.equal(a.poses[25].dx,2);
});
test('legacy IF display files preserve geometry and high levels but cannot restore cutoffs', () => {
  const a = view();
  a.channels.R = { enabled: true, high: 103, opacity: 1 };
  const legacy = ImmunoView.pack(rows, a);
  assert.equal(legacy.version, 3);
  legacy.version = 2;
  for (const c of Object.values(legacy.channels)) delete c.opacity;
  assert.deepEqual(ImmunoView.restore(rows,legacy),a);
  legacy.version = 1;
  for (const c of Object.values(legacy.channels)) Object.assign(c, { low: 12, threshold: 18 });
  const restored = ImmunoView.restore(rows,legacy);
  assert.deepEqual(restored,a);
  assert.deepEqual(ImmunoView.pack(rows,restored).channels,a.channels);
  for (const bad of [{low:255},{low:-1},{threshold:256},{threshold:0.5}]) {
    const invalid = structuredClone(legacy);
    Object.assign(invalid.channels.G,bad);
    assert.throws(() => ImmunoView.restore(rows,invalid));
  }
});
test('a partial replacement, invalid view or held section cannot be restored', () => {
  for (const bad of [
    r=>r.sections[0].sha256='a'.repeat(64),r=>r.sections[0].n=26,r=>r.sections.reverse(),r=>r.sections.pop(),
    r=>r.sections[1].width++,r=>r.sections[1].step=1,r=>r.sections[0].angle=181,r=>r.sections[0].dx=NaN,
    r=>r.sections[0].visible=false,r=>r.channels.G.enabled=false,r=>r.channels.R.high=256,
    r=>r.channels.G.high=0,r=>r.channels.B.high=1.5,r=>r.selectedN=27,r=>r.version=4,r=>r.channels.B.opacity=-0.1,r=>r.single=2,r=>{r.single=true;r.selectedN=28;},r=>r.series='different',r=>r.mode='unknown'
  ]) {
    const r=ImmunoView.pack(rows,view());bad(r);
    assert.throws(()=>ImmunoView.restore(rows,r));
  }
});
test('local view defaults follow the TPH2 example and scale together on small sections', () => {
  const slices = [{ n: 31, width: 4050, height: 2480 }, { n: 32, width: 1600, height: 1200 }];
  const local = ImmunoView.initialLocal(slices, 31);
  assert.deepEqual(local.box, { x: -1460, y: -680, w: 2920, h: 1500 });
  assert.deepEqual([local.channel, local.center, local.radius, local.gray, local.enhance], ['R', 31, 2, true, true]);
  assert.deepEqual(ImmunoView.initialLocal(slices, 32).box, { x: -730, y: -340, w: 1460, h: 750 });
  assert.throws(() => ImmunoView.initialLocal(slices, 30));
  for (const n of [26, 27]) assert.throws(() => ImmunoView.initialLocal([s(n)], n));
});
test('default overview exports as v5 and cannot silently restore as a projection or a legacy stack', () => {
  const local = ImmunoView.initialLocal(rows, 28);
  const a = { ...view(), ...ImmunoView.initial(), local };
  assert.equal(a.mode, 'overview');
  const packed = ImmunoView.pack(rows, a);
  assert.equal(packed.version, 5);
  assert.deepEqual(ImmunoView.restore(rows, packed), a);
  for (const mode of ['local','planes','points'])
    assert.throws(() => ImmunoView.restore(rows, { ...packed, mode }));
  for (const version of [1,2,3,4])
    assert.throws(() => ImmunoView.restore(rows, { ...packed, version }));
  assert.throws(() => ImmunoView.restore(rows, { ...packed, local:null }));
  packed.local.center = 26;
  assert.throws(() => ImmunoView.restore(rows, packed));
});
test('v4 retains the local cameras and box independently of the analysis subset', () => {
  const local = ImmunoView.initialLocal(rows, 28);
  Object.assign(local, { radius: 0, channel: 'G', enhance: false, gray: false,
    box: { x: -4.5, y: 0, w: 5, h: 0.75 }, right: { zoom: 32, panX: -7, panY: 3 } });
  Object.assign(local.camera, { yaw: -1.9, pitch: 0.8, zoom: 0.2, panX: 20, panY: 1.5 });
  const a = { ...view(), mode: 'local', single: true, local };
  const packed = ImmunoView.pack(rows, a);
  assert.equal(packed.version, 4);
  const restored = ImmunoView.restore(rows, JSON.parse(JSON.stringify(packed)));
  assert.deepEqual(restored, a);
  packed.local.box.x = 8;
  assert.equal(local.box.x, -4.5);
  assert.equal(restored.local.box.x, -4.5);
  restored.mode = 'points';
  const legacy = ImmunoView.pack(rows, restored);
  assert.equal(legacy.version, 3);
  assert.ok(!('local' in legacy));
});
test('v4 rejects missing, corrupt or mismatched observation settings without altering other views', () => {
  const a = { ...view(), mode: 'local', local: ImmunoView.initialLocal(rows, 25) };
  const good = ImmunoView.pack(rows, a);
  for (const corrupt of [
    r => r.version = 3, r => r.mode = 'planes', r => r.sections[1].sha256 = 'f'.repeat(64),
    r => delete r.local, r => delete r.local.box, r => r.local.center = 26, r => r.local.center = 30,
    r => r.local.channel = 'TH', r => r.local.radius = 1.5, r => r.local.radius = -1, r => r.local.radius = 35,
    r => r.local.gray = 0, r => r.local.enhance = null, r => r.local.box.w = 0, r => r.local.box.x = NaN,
    r => r.local.box.y = 1e30, r => r.local.box.h = -5, r => r.local.camera.yaw = 7, r => r.local.camera.pitch = -2,
    r => r.local.camera.yaw = Math.PI / 2, r => r.local.camera.zoom = 0,
    r => delete r.local.right, r => r.local.right.panX = Infinity,
    r => r.local.right.zoom = 33, r => r.local.right.panY = '0'
  ]) {
    const bad = structuredClone(good);
    corrupt(bad);
    assert.throws(() => ImmunoView.restore(rows, bad));
  }
  assert.deepEqual(ImmunoView.restore(rows, good), a);
});
test('native block CSV includes edge count, zero and unchanged fractional means', () => {
  const lines=ImmunoView.blockCSV(rows[0]).trim().split('\r\n');
  assert.equal(lines.length,3);
  assert.match(lines[1],/,0,0,32,1,32,0,1.5,2$/);
  assert.match(lines[2],/,32,0,33,1,1,255,0,4$/);
});

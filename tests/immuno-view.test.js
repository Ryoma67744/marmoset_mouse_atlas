'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('../lib/immuno-stack.js');
require('../lib/immuno-view.js');
const s = n => ({n, width: 33, height: 1, w: 2, h: 1, step: 32, source: {sha256: String(n).repeat(32)},
  values: {G:[0,255],R:[1.5,0],B:[2,4]}});
const rows = [s(25),s(28)];
const view = () => ({...ImmunoView.initial(), poses: {25:{dx:2,dy:0,angle:-20},28:{dx:0,dy:1,angle:10}},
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
test('native block CSV includes edge count, zero and unchanged fractional means', () => {
  const lines=ImmunoView.blockCSV(rows[0]).trim().split('\r\n');
  assert.equal(lines.length,3);
  assert.match(lines[1],/,0,0,32,1,32,0,1.5,2$/);
  assert.match(lines[2],/,32,0,33,1,1,255,0,4$/);
});

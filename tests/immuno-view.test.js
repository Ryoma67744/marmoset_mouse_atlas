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
test('a partial replacement, invalid view or held section cannot be restored', () => {
  for (const bad of [
    r=>r.sections[0].sha256='a'.repeat(64),r=>r.sections[0].n=26,r=>r.sections.reverse(),r=>r.sections.pop(),
    r=>r.sections[1].width++,r=>r.sections[1].step=1,r=>r.sections[0].angle=181,r=>r.sections[0].dx=NaN,
    r=>r.sections[0].visible=false,r=>r.channels.G.enabled=false,r=>r.channels.R.threshold=256,
    r=>r.channels.G.low=40,r=>r.selectedN=27,r=>r.version=2,r=>r.series='different',r=>r.mode='unknown'
  ]) {
    const r=ImmunoView.pack(rows,view());bad(r);
    assert.throws(()=>ImmunoView.restore(rows,r));
  }
});
test('native block CSV includes edge count, zero and unchanged means even under a threshold', () => {
  const lines=ImmunoView.blockCSV(rows[0]).trim().split('\r\n');
  assert.equal(lines.length,3);
  assert.match(lines[1],/,0,0,32,1,32,0,1.5,2$/);
  assert.match(lines[2],/,32,0,33,1,1,255,0,4$/);
});

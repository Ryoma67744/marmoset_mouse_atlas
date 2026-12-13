'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const XLSX = require('xlsx');
const ctx = { structuredClone, XLSX };
ctx.window = ctx;
for (const file of ['lib/immuno-quant.js', 'lib/immuno-native.js', 'lib/immuno-view.js', 'stack3d/immuno-statistics.js'])
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), ctx);
const { analyze, rois, setRois, records, csv, workbook } = ctx.ImmunoStatistics;
const source = { width: 2, height: 2, sha256: 'a'.repeat(64) };
const roi = { id: 'a', name: '=SUM(1,2)', source, points: [[0,0],[2,0],[2,1],[0,1]] };
const project = { immunoAnalysis: { version: 1, rois: [roi] } };
const frame = (...values) => ({ width: 2, height: 2, values: Uint8Array.from(values) });
const data = {
  source, parts: ['G','R','B'].map((color,i) => ({ color, filename: '2_CH' + (i + 1) + '.tif' })),
  frames: { G: frame(0,1,2,255), R: frame(1,3,0,0), B: frame(255,255,255,255) }
};

test('full native frame includes zeros and uses interpolated quartiles without retaining pixels', () => {
  const analysis = analyze(data, project);
  const { whole, regions } = analysis;
  const g = whole.G;
  assert.deepEqual([g.count,g.min,g.q1,g.median,g.q3,g.max,g.mean,g.at255], [4,0,.75,1.5,65.25,255,64.5,1]);
  assert.equal(whole.R.mean, 1);
  assert.equal(whole.B.sd, 0);
  assert.equal(whole.B.q3, 255);
  assert.equal(regions[0].stats.G.mean, .5);
  assert.equal(regions[0].stats.R.sd, 1);
  assert.equal(regions[0].stats.B.count, 2);
  assert.doesNotMatch(JSON.stringify(analysis), /"values"/);
});

test('all 256 native levels and a dim 0–15 ROI remain in each stain, including zero', () => {
  const src = { ...source, width:16, height:16 };
  const frames = {};
  for (const key of ['G','R','B']) {
    frames[key] = { width:16, height:16, values:Uint8Array.from({ length:256 }, (_, i) => i) };
  }
  const dim = { ...roi, source:src, points:[[0,0],[16,0],[16,1],[0,1]] };
  const result = analyze({ ...data, source:src, frames }, { immunoAnalysis:{ version:1, rois:[dim] } });
  for (const key of Object.keys(frames)) {
    const all = result.whole[key], weak = result.regions[0].stats[key];
    assert.deepEqual([all.count, all.min, all.max, all.mean], [256,0,255,127.5]);
    assert.deepEqual([weak.count, weak.min, weak.max, weak.mean], [16,0,15,7.5]);
  }
});

test('stored mismatches leave whole-frame results intact and ROI updates are atomic', () => {
  const mismatch = { ...source, sha256: 'b'.repeat(64) };
  const bad = { ...roi, id:'other', source:mismatch };
  const analysis = analyze(data, { immunoAnalysis:{ version:1, rois:[roi, bad] } });
  assert.match(analysis.error, /原画像/);
  assert.equal(analysis.whole.G.count, 4);
  assert.equal(analysis.regions.length, 0);
  const slice = { n:25, source, analysis:analyze(data, {}) };
  setRois(slice, data, [roi]);
  rois(slice)[0].points[0][0] = 2;
  assert.throws(() => setRois(slice, data, [roi, bad]), /原画像/);
  assert.throws(() => setRois(slice, { ...data, source:mismatch }, []), /原画像/);
  assert.deepEqual(rois(slice), [roi]);
  setRois(slice, data, [{...roi, points:[[0,0],[.1,0],[0,.1]]}]);
  const g = slice.analysis.regions[0].stats.G;
  assert.deepEqual([g.count,g.mean,g.q1,g.q3], [0,null,null,null]);
  setRois(slice, data, []);
  assert.equal(rois(slice).length, 0);
});

test('CSV and Excel include full precision, identity, and all three channels but exclude held slices', () => {
  const analysis = analyze(data, project);
  const rows = records([25,26,27,28].map(n => ({ n, source, analysis })));
  assert.equal(rows.length, 12);
  assert.equal(rows[7].n, 28);
  const text = csv(rows);
  assert.ok(text.includes(source.sha256));
  assert.ok(text.includes('"2_CH2.tif"'));
  assert.ok(text.includes('"\'=SUM(1,2)"'));
  const book = XLSX.read(XLSX.write(workbook(rows), { bookType:'xlsx', type:'buffer' }), { type:'buffer' });
  const stats = book.Sheets['原画素の統計'];
  assert.equal(stats.J2.v, 64.5);
  assert.equal(stats.F5.t, 's');
  assert.equal(stats.F5.f, undefined);
  assert.equal(stats.F5.v, roi.name);
  const points = XLSX.utils.sheet_to_json(book.Sheets['ROI頂点']);
  assert.equal(points.length, 8);
  assert.deepEqual(points.map(p => [p.x,p.y]).slice(0,4), roi.points);
});

test('3D ROI files include only drawings and validate every source before replacing any geometry', () => {
  const slice = { n:25, source, native:data, analysis:analyze(data,project) };
  const added = {...roi,id:'if3d-12345678-1234-4567-89ab-0123456789ab',name:'new'};
  setRois(slice,data,[roi,added]);
  slice.draftRoiIds = new Set([added.id]);
  const saved = ctx.ImmunoView.packRois(slice);
  assert.equal(saved.rois.length,1);
  assert.equal(saved.rois[0].id,added.id);
  for (const change of [
    r=>r.n=26, r=>r.sha256='b'.repeat(64), r=>r.rois[0].source.width++,
    r=>r.rois[0].name=roi.name, r=>r.rois[0].points.splice(2),
    r=>r.rois.push({...added,name:'duplicate ID'}),r=>r.rois[0].id=roi.id
  ]) {
    const bad=structuredClone(saved);
    change(bad);
    assert.throws(()=>ctx.ImmunoView.restoreRois(slice,bad));
    assert.deepEqual(rois(slice),[roi,added]);
  }
  const restored = {...slice,analysis:analyze(data,project),draftRoiIds:new Set()};
  ctx.ImmunoView.restoreRois(restored,JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(rois(restored),[roi,added]);
  assert.equal(restored.analysis.regions[1].stats.G.mean,.5);
});

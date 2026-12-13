'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const id = 'proj_mu1e4mep_x3hlio';
const rectangle = (left, right) => ({
  poly_msi: [[left - .5, -.5], [right + .5, -.5], [right + .5, .5], [left - .5, .5]]
});

function fixture() {
  const ht = [0, 4, NaN, 10, 6, 7, 1, 2, 3, 1, 4, 20, 7, 8, NaN];
  const d4 = [2, 4, 1, 10, 0, NaN, 1, 2, 3, 4, 5, 5, 6, 7, NaN];
  const arrays = { H: new Float32Array(ht), A: new Float32Array(ht), D: new Float32Array(d4) };
  const roi = {
    roi_names: { left: 'Occipital lobe (V1)', right: 'V2', strip: 'Control' },
    roi_items: { left: [rectangle(0, 5), rectangle(3, 6)], right: [rectangle(8, 13)], strip: [rectangle(0, 3)] }
  };
  const project = { id, grid: { W: ht.length, H: 1 }, roi,
    molecules: [{ key: 'h', name: '5-HT', blobId: 'H' }, { key: 'a', name: 'DA', blobId: 'A' },
      { key: 'd', name: 'D4-5-HT', blobId: 'D' }] };
  let reads = 0;
  const ctx = {
    URL, URLSearchParams, crypto: webcrypto, TextEncoder, Float32Array, Uint8Array,
    ProjectStorage: {
      getProject: () => structuredClone(project),
      getValueRaster(blob) { reads++; return arrays[blob]?.slice(); }
    }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const file of ['lib/msi.js', 'lib/otsu.js', 'lib/normalization-scope.js', 'lib/normalization.js',
    'lib/roi-distribution.js', 'lib/msi-st-pairs.js', 'comparison/msi-project.js', 'comparison/roi-msi.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), ctx, { filename: file });
  }
  const N = ctx.Normalization;
  const load = () => ctx.MsiStProject.load(id, { referenceFor: 'T503' });
  const prepare = async () => ctx.RoiMSI.prepare(await load());
  function layers() {
    for (let i = 0; i < 7; i++) {
      roi.roi_items['b' + i] = [rectangle(i, 14 - i)];
      roi.roi_names['b' + i] = i === 0 ? 'Occipital lobe whole' : i === 6 ? 'White mater' : 'Layer ' + i;
    }
  }
  async function applyRatio() {
    const rasters = await N.loadRasters(project);
    project.normalization = N.createPixelRatioProfile(project, rasters, {
      id: 'example', revision: 1, standardKey: 'd', targetKeys: ['a', 'h'],
      standardApplication: { method: 'uniform_spray', confirmed: true }
    });
  }
  return { ctx, project, arrays, prepare, load, layers, applyRatio, reads: () => reads };
}

test('MSI geometry, raw counts and positive-D4 exploratory mean use the same immutable display snapshot', async () => {
  const f = fixture(), loaded = await f.load(), before = structuredClone(loaded.project);
  f.arrays.H[0] = 100; // underlying storage changes only take effect after reload
  const source = await f.ctx.RoiMSI.prepare(loaded);
  const { geometry, mask, stats } = source.measure('strip', '', ['5-HT', 'DA', 'D4-5-HT', 'NE']);
  assert.equal(geometry, 4);
  assert.deepEqual(Array.from(mask).slice(0, 6), [1, 1, 1, 1, 0, 0]);
  const h = stats['5-HT'];
  assert.deepEqual([h.n, h.median, h.q1, h.q3], [3, 4, 2, 7]);
  assert.ok(Math.abs(h.mean - 14 / 3) < 1e-12);
  assert.equal(h.positiveD4N, 3);
  assert.equal(h.positiveD4Mean, 2 / 3); // mean(0/2, 4/4, 10/10)
  assert.equal(h.correctedMean, null);
  assert.equal(h.correctedN, null);
  assert.equal(h.coverage, null);
  assert.match(h.correctedReason, /補正設定/);
  assert.equal(stats.DA.positiveD4N, undefined);
  assert.equal(stats['D4-5-HT'].correctedMean, null);
  assert.equal(stats.NE.median, null);
  assert.ok(stats.NE.reason);
  assert.equal(source.measure('', '', ['5-HT']).geometry, 14);
  assert.equal(source.measure(null, '', ['5-HT']).geometry, null);
  assert.equal(source.measure('left', '', ['5-HT']).geometry, 7);
  assert.equal(f.reads(), 3);
  assert.deepEqual(loaded.project, before);
});

test('MSI uses V1 intersected with the effective layer, preserving distinct missing/empty/zero outcomes', async () => {
  const f = fixture();
  const absent = (await f.prepare()).measure('left', 'L4', ['5-HT']);
  assert.equal(absent.mask, null);
  assert.equal(absent.geometry, null);
  assert.match(absent.reason, /層ROIなし/);
  assert.equal(absent.stats['5-HT'].median, null);
  f.layers();
  const s = await f.prepare();
  assert.equal(s.rois.find(r => r.id === 'left').region, 'V1');
  const l4 = s.measure('', 'L4', ['5-HT']);
  assert.equal(l4.geometry, 2);
  assert.equal(l4.stats['5-HT'].median, 15);
  assert.equal(s.measure('left', 'L4', ['5-HT']).stats['5-HT'].median, 10);
  assert.equal(s.measure('right', 'L4', ['5-HT']).stats['5-HT'].median, 20);
  assert.equal(s.measure('strip', 'L5', ['5-HT']).geometry, 0);
  assert.equal(s.measure('strip', 'L5', ['5-HT']).stats['5-HT'].mean, null);
  assert.equal(s.measure('left', 'L1', ['5-HT']).stats['5-HT'].median, 0);
  assert.equal(s.measure('left', 'L1', ['5-HT']).stats['5-HT'].positiveD4Mean, 0);
  assert.equal(s.measure('left', 'L3', ['5-HT']).stats['5-HT'].mean, null);
  assert.equal(s.measure('left', 'L5', ['5-HT']).stats['5-HT'].positiveD4N, 0);
  assert.equal(s.measure('left', 'L5', ['5-HT']).stats['5-HT'].positiveD4Mean, null);
  assert.equal(s.measure('left', 'L6', ['5-HT']).stats['5-HT'].positiveD4N, 0);
  assert.equal(s.measure('deleted', '', ['5-HT']).geometry, null);
  f.project.roi.roi_items.b3 = [rectangle(1, 7)];
  const broken = (await f.prepare()).measure('left', 'L4', ['5-HT']);
  assert.equal(broken.mask, null);
  assert.ok(broken.reason);
});

test('v4 normalized means honor configured targets, partial coverage, and unavailable or mismatched inputs', async () => {
  const f = fixture();
  await f.applyRatio();
  const s = await f.prepare();
  assert.equal(s.profile.schemaVersion, 4);
  const stats = s.measure('left', '', ['5-HT', 'DA', 'D4-5-HT']).stats;
  for (const row of [stats['5-HT'], stats.DA]) {
    assert.equal(row.method, 'pixel_ratio');
    assert.equal(row.profileId, 'example');
    assert.equal(row.correctedMean, .75);
    assert.equal(row.n, 6);
    assert.equal(row.correctedN, 4);
    assert.equal(row.status, 'PARTIAL');
    assert.equal(row.coverage, 4 / 6);
    assert.equal(row.reasonCounts.D4_LOW_SIGNAL, 1);
    assert.equal(row.reasonCounts.D4_NOT_MEASURED, 1);
    assert.match(row.warnings, /飽和情報/);
  }
  assert.equal(stats['D4-5-HT'].status, 'RAW_QC');
  f.project.molecules[2].grid = { coordinateFingerprint: 'other' };
  f.project.grid.coordinateFingerprint = 'sample';
  const h = (await f.prepare()).measure('left', '', ['5-HT']).stats['5-HT'];
  assert.equal(h.positiveD4Mean, null);
  assert.match(h.positiveD4Reason, /座標/);
  assert.equal(h.correctedMean, null);
  assert.equal(h.n, 6);
  f.project.molecules.pop();
  const missing = (await f.prepare()).measure('strip', '', ['5-HT']).stats['5-HT'];
  assert.equal(missing.positiveD4Mean, null);
  assert.equal(missing.positiveD4N, null);
  assert.ok(missing.positiveD4Reason);
});

test('saved coverage and saturation criteria govern correction only; DA uses section scaling under a legacy profile', async () => {
  const f = fixture(), N = f.ctx.Normalization, project = f.project;
  const rasters = await N.loadRasters(project);
  project.normalization = N.createProfiles([{ project, rasters, mapping: N.suggestMapping(project.molecules) }], {
    id: 'qc', revision: 1, batchId: 'test', prepId: 'test', quality: 'provisional',
    coordinateMatchConfirmed: true, comparabilityConfirmed: true,
    qc: { minD4: 0, saturationD4: 10, minCoverage: .75 },
    reference: { kind: 'whole_tissue', projectIds: [project.id], roiNames: [] },
    calibration: null, otsuSourceRoles: []
  }).profiles[0].normalization;
  const { stats } = (await f.prepare()).measure('strip', '', ['5-HT', 'DA']);
  const row = stats['5-HT'];
  assert.equal(row.median, 4);
  assert.equal(row.positiveD4Mean, 2 / 3);
  assert.equal(row.correctedN, 2);
  assert.equal(row.correctedMean, null);
  assert.equal(row.reasonCounts.D4_SATURATION, 1);
  assert.ok(row.reasonCodes.includes('INSUFFICIENT_VALID_COVERAGE'));
  assert.equal(stats.DA.method, 'section_scale');
  assert.equal(stats.DA.correctedN, 3);
  assert.ok(Math.abs(stats.DA.correctedMean - 14 / 3) < 1e-12);
});

test('reopen identity detects channel data, correction, source or ROI changes but ignores display settings', async () => {
  const f = fixture(), p = f.project;
  const bare = await f.prepare();
  await f.applyRatio();
  const initial = await f.prepare();
  assert.notEqual(bare.fingerprint, initial.fingerprint);
  p.roi.roi_show_flags = { left: false }; p.otsu = { threshold: 99 };
  p.rotation = { all: 90 }; p.layerDisplay = { h: { vmax: .1 } };
  assert.equal((await f.prepare()).fingerprint, initial.fingerprint);
  p.roi.roi_items.left[0].poly_msi[0][0] += .05;
  const moved = await f.prepare();
  assert.notEqual(moved.fingerprint, initial.fingerprint);
  f.arrays.H[3] += 1;
  const changed = await f.prepare();
  assert.notEqual(changed.fingerprint, moved.fingerprint);
  const row = changed.measure('strip', '', ['5-HT']).stats['5-HT'];
  assert.equal(row.correctedMean, null);
  assert.ok(row.reasonCodes.includes('NORMALIZATION_PROFILE_STALE'));
  assert.equal(row.median, 4);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const UTIF = require('utif');

function app(crypto = webcrypto) {
  const c = { crypto, UTIF, structuredClone };
  c.window = c;
  vm.createContext(c);
  for (const name of ['msi', 'immuno-quant', 'immuno-native']) {
    vm.runInContext(fs.readFileSync(require.resolve('../lib/' + name + '.js'), 'utf8'), c, { filename: name });
  }
  return c;
}
const { ImmunoNative: { group, load, restore, msiStats }, MSIRaster } = app();

function section() {
  return { displayName: 'Mouse_tissue_1set_25', sliceId: '25',
    atlas: { seriesId: 'mouse_tissue_1set', sectionNumber: 25 },
    images: {
      IMMUNO: { filename: 'RED_2-2.tif', blobId: 'overlay', label: 'Overlay', order: 1 },
      IMMUNO_blue: { filename: 'RED_2-2_CH3.TIFF', blobId: 'b', label: 'hoechst', order: 0 },
      IMMUNO_green: { filename: 'RED_2-2_CH1.tif', blobId: 'g', label: ' TH ', order: 3 },
      IMMUNO_red: { filename: 'RED_2-2_CH2.tif', blobId: 'r', label: 'TPH2', order: 2 },
      HE_Stain: { filename: 'other_CH2.tif', blobId: 'he', label: 'TPH2' }
    } };
}

test('group uses acquisition and channel labels, ignoring display order, overlay and unrelated images', () => {
  const p = section(), before = structuredClone(p);
  const channels = () => Array.from(group(p), v => [v.key, v.blobId, v.label, v.color]);
  const expected = [['IMMUNO_green', 'g', 'TH', 'G'], ['IMMUNO_red', 'r', 'TPH2', 'R'],
    ['IMMUNO_blue', 'b', 'Hoechst', 'B']];
  assert.deepEqual(channels(), expected);
  assert.deepEqual(p, before);
  p.images.IMMUNO_red.order = 0;
  p.images.IMMUNO_blue.order = 2;
  delete p.images.IMMUNO;
  assert.deepEqual(channels(), expected);
});

test('group excludes both held sections even when renamed, and load never reads their TIFFs', async () => {
  let reads = 0;
  for (const n of [26, 27]) {
    for (const override of [
      { displayName: 'Mouse_tissue_1set_' + n, atlas: undefined },
      { displayName: 'renamed', atlas: { seriesId: 'mouse_tissue_1set', sectionNumber: n } },
      { displayName: 'renamed', sliceId: String(n) },
    ]) {
      const p = { ...section(), ...override };
      assert.equal(group(p), null);
      await assert.rejects(load(p, async () => { reads++; }), /撮影組/);
    }
  }
  assert.equal(reads, 0);
});

test('group rejects incomplete, mixed, duplicated and relabelled acquisitions', () => {
  assert.equal(group(null), null);
  for (const change of [
    images => { delete images.IMMUNO_red; },
    images => { images.IMMUNO_red.filename = 'RED_2-3_CH2.tif'; },
    images => { images.IMMUNO_red.filename = 'RED_2-2_CH1.tif'; },
    images => { images.IMMUNO_red.filename = 'RED_2-2_CH2.jpg'; },
    images => { images.IMMUNO_red.label = 'TH'; },
    images => { images.IMMUNO_red.blobId = 'g'; },
    images => { delete images.IMMUNO_red.blobId; },
    images => { images.IMMUNO_extra = { ...images.IMMUNO_red, blobId: 'extra' }; }
  ]) {
    const p = section();
    change(p.images);
    assert.equal(group(p), null, String(change));
  }
});

// Real native TIFFs, each with distinct component values and non-opaque alpha.
const tiff = start => Buffer.from(UTIF.encodeImage(Uint8Array.from({ length: 16 }, (_, i) => start + i), 2, 2));
const originals = { g: tiff(1), r: tiff(40), b: tiff(120) };
const reader = files => async id => files[id] ? { blob: new Blob([files[id]]) } : null;
const sha = bytes => createHash('sha256').update(bytes).digest();
const source = { sha256: sha(Buffer.concat(['g', 'r', 'b'].map(id => sha(originals[id])))).toString('hex'),
  width: 2, height: 2 };
function state() {
  return { version: 1, rois: [{ id: 'area-1', name: '黒質', source: { ...source },
    points: [[0, 0], [2, 0], [2, 1.25], [0, 1.25]] }] };
}

test('load verifies the three binary digests in CH order and reads the correct native component', async () => {
  const first = await load(section(), reader(originals));
  assert.deepEqual({ ...first.source }, source);
  assert.deepEqual([...first.frames.G.values], [2, 6, 10, 14]);
  assert.deepEqual([...first.frames.R.values], [40, 44, 48, 52]);
  assert.deepEqual([...first.frames.B.values], [122, 126, 130, 134]);
  const p = section(), copies = {};
  for (const im of Object.values(p.images)) {
    if (!originals[im.blobId]) continue;
    copies['new-' + im.blobId] = originals[im.blobId];
    im.blobId = 'new-' + im.blobId;
  }
  const restored = await load(p, reader(copies));
  assert.deepEqual(restored.source, first.source);
  assert.deepEqual(restore(state(), restored.source), state().rois);
  for (const id of ['g', 'r', 'b']) {
    const changed = await load(p, reader({ ...copies, ['new-' + id]: tiff(180) }));
    assert.notEqual(changed.source.sha256, source.sha256);
    assert.throws(() => restore(state(), changed.source), /原画像/);
  }
});

test('load refuses missing data, unavailable digest and mismatched sizes, and supports cancellation', async () => {
  await assert.rejects(load(section(), reader({ ...originals, r: null })), /CH2/);
  await assert.rejects(app(null).ImmunoNative.load(section(), reader(originals)), /HTTPS/);
  const wrongSize = UTIF.encodeImage(new Uint8Array(4), 1, 1);
  await assert.rejects(load(section(), reader({ ...originals, b: wrongSize })), /原寸/);
  let reads = 0;
  const cancelled = await load(section(), async () => { reads++; return null; }, () => true);
  assert.equal(cancelled, null);
  assert.equal(reads, 1);
});

test('restore validates the entire ROI list before returning a detached copy', () => {
  assert.equal(restore(null, source).length, 0);
  assert.equal(restore({ version: 1, rois: [] }, source).length, 0);
  const saved = state(), copy = restore(saved, source);
  copy[0].points[0][0] = 1;
  copy[0].source.width = 9;
  assert.deepEqual(saved, state());
  for (const invalid of [{ version: 2, rois: [] }, { version: 1, rois: {} }]) {
    assert.throws(() => restore(invalid, source), /形式/);
  }
  for (const override of [
    { source: undefined }, { source: { ...source, width: 3 } }, { source: { ...source, height: 3 } },
    { id: '' }, { id: 'area-1' }, { name: '  ' }, { name: 1 }, { points: [] },
    { points: [[0, 0], [3, 0], [0, 1]] }, { points: [[0, 0], [1, NaN], [0, 1]] },
    { points: [[0, 0], [2, 2], [0, 2], [2, 0]] }
  ]) {
    const bad = state();
    bad.rois.push({ ...bad.rois[0], id: 'area-2', ...override });
    assert.throws(() => restore(bad, source));
  }
});

test('MSI stats count finite values including zeros and negatives only inside the independent MSI ROI', () => {
  const poly_msi = [[-.5, -.5], [2.5, -.5], [2.5, 1.5], [-.5, 1.5]];
  const [roi] = MSIRaster.roiDefinitions({ roi_items: { region: [{ poly_msi }, { poly_msi }] } });
  const raster = { W: 4, H: 2, values: Float32Array.of(0, NaN, -2, 100, Infinity, 8, -Infinity, NaN) };
  const before = raster.values.slice();
  assert.deepEqual({ ...msiStats(roi, raster) }, { count: 3, missing: 3, mean: 2 });
  assert.deepEqual(raster.values, before);
  raster.values.fill(NaN);
  assert.deepEqual({ ...msiStats(roi, raster) }, { count: 0, missing: 6, mean: null });
  assert.equal(msiStats(null, raster), null);
  assert.equal(msiStats(roi, { ...raster, W: 2 }), null);
  assert.equal(msiStats({ ...roi, reasonCodes: ['ROI_BOUNDARY_MISSING'] }, raster), null);
});

'use strict';
// Synthetic, local-only fixtures. These tests never contact the production atlas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const XLSX = require('xlsx');
const { startBrowserHarness } = require('./browser-harness.cjs');
const { sectionId, seedAnalysisStack, scientificSnapshot } = require('./stack3d-analysis-fixture.cjs');

const SAGITTAL = 'legacy_marmoset_sagittal';
const CORONAL = 'legacy_marmoset';
const MOUSE = 'mouse_tissue_1set';
const SOURCE_FOLDER = 'analysis-sagittal';

async function seed(h, options = {}) {
  const count = options.count || 3;
  await seedAnalysisStack(h, { count, missingCorrection: options.missingStandard || false });
  const body = await fs.readFile(require.resolve('xlsx/dist/xlsx.full.min.js'), 'utf8');
  await h.context.route('**/xlsx@*/dist/xlsx.full.min.js', route => route.fulfill({ contentType: 'application/javascript', body }));
  await h.page.evaluate(async ({ count, sourceFolder, saved, invalidated, noRoi, oldView, comparators }) => {
    await ProjectStorage.putFolder({ id: 'analysis-species', name: 'Marmoset', parentId: null });
    await ProjectStorage.putFolder({ id: sourceFolder, name: 'Sagittal', parentId: 'analysis-species',
      ...(saved ? { normalizationGroupId: 'saved-sagittal-group' } : {}) });
    const entries = [];
    for (let number = 1; number <= count; number++) {
      const id = 'analysis-section-' + String(number).padStart(2, '0');
      const project = await ProjectStorage.getProject(id);
      project.displayName = 'Sag_' + number + '_1'; project.folderId = sourceFolder;
      // Legacy sagittal records usually omit explicit plane metadata.
      project.plane = ''; delete project.normalization; delete project.normalizationBinding;
      if (number === 2) {
        const standard = project.molecules.find(m => m.name === 'D4-5-HT');
        if (standard) { standard.name = 'D4-5HT'; standard.key = 'MSI_D4-5HT'; }
      }
      if (number === noRoi) project.roi = {};
      const rasters = {};
      for (const molecule of project.molecules) {
        rasters[molecule.key] = { W: project.grid.W, H: project.grid.H,
          values: await ProjectStorage.getValueRaster(molecule.blobId) };
      }
      entries.push({ project, rasters });
    }
    if (saved) {
      const memberIds = entries.map(entry => entry.project.id);
      const result = Normalization.createSimpleProfiles(entries, {
        id: 'saved-sagittal-profile', revision: 7, mode: 'advanced',
        scope: { type: 'folder-depth', depth: 2, includeDescendants: true,
          groupId: 'saved-sagittal-group', folderPath: ['Marmoset', 'Sagittal'], memberIds },
        // A saved custom reference gives Dref=11, deliberately different from
        // the automatic all-section reference (12). It must never be replaced.
        reference: { kind: 'd4_measured', projectIds: [memberIds[0]], roiNames: [] }
      });
      if (!result.canSave) throw new Error('The saved synthetic profile must be usable');
      for (const entry of entries) {
        entry.project.normalization = result.profiles.find(item => item.projectId === entry.project.id).normalization;
        entry.project.normalizationBinding = { groupId: 'saved-sagittal-group',
          folderPath: ['Marmoset', 'Sagittal'], memberId: entry.project.id };
      }
      if (invalidated) entries[invalidated - 1].project.normalization.invalidated = true;
    }
    for (const { project } of entries) await ProjectStorage.putProject(project);
    if (comparators) {
      const coronal = structuredClone(entries[0].project);
      coronal.id = 'sagittal-analysis-coronal'; coronal.displayName = 'Cor_1_1';
      coronal.folderId = 'analysis-coronal'; delete coronal.normalization; delete coronal.normalizationBinding;
      await ProjectStorage.putProject(coronal);
      const mouse = { id: 'sagittal-analysis-mouse', displayName: 'Mouse_1', plane: 'coronal',
        atlas: { species: 'mouse', seriesId: 'mouse_tissue_1set', seriesName: 'tissue_1set',
          specimenId: 'tissue_1set', sectionNumber: 1, coordinateMode: 'pixel', displaySpacing: 2 },
        grid: { W: 12, H: 8 }, images: {}, molecules: [], rotation: { all: 0, msi: 0, he: 0 },
        roi: structuredClone(entries[0].project.roi), valueDisplay: { mode: 'raw' } };
      const rasters = {}, names = ['GABA-DPP', 'Histamine-DPP', 'Dopamine-DPP',
        'Norepinephrine-DPP', 'Serotonin-DPP', 'Serotonin-d4-DPP'];
      for (const [index, name] of names.entries()) {
        const values = Float32Array.from({ length: 96 }, (_, at) => (at + 1) * (index + 1));
        const key = 'MSI_' + name;
        mouse.molecules.push({ key, name, analyteId: name, blobId: await ProjectStorage.putValueRaster(values),
          stats: MSIRaster.deriveBakeStats(values) });
        rasters[key] = { W: 12, H: 8, values };
      }
      mouse.normalization = Normalization.createPixelRatioProfile(mouse, rasters, {
        id: 'sagittal-analysis-mouse-ratio', revision: 1, standardKey: 'MSI_Serotonin-d4-DPP',
        targetKeys: mouse.molecules.slice(0, 5).map(molecule => molecule.key),
        standardApplication: { method: 'uniform_spray', confirmed: true }
      });
      await ProjectStorage.putProject(mouse);
    }
    sessionStorage.removeItem('atlas-stack3d-analysis-v1:legacy_marmoset_sagittal');
    sessionStorage.removeItem('atlas-stack3d-view-v1:legacy_marmoset_sagittal');
    if (oldView) sessionStorage.setItem('atlas-stack3d-view-v1:legacy_marmoset_sagittal', JSON.stringify({
      ids: entries.map(entry => entry.project.id), selectedId: entries[0].project.id,
      options: { mode: 'normalized', channels: ['DA', 'NE'] }
    }));
  }, { count, sourceFolder: SOURCE_FOLDER, saved: !!options.saved, invalidated: options.invalidated || 0,
    noRoi: options.noRoi || 0, oldView: !!options.oldView, comparators: !!options.comparators });
}

async function snapshot(page) {
  return { ...await scientificSnapshot(page), folders: await page.evaluate(async () =>
    (await ProjectStorage.listFolders()).sort((a, b) => a.id.localeCompare(b.id))) };
}

async function readyScene(page, series = SAGITTAL, count = 3) {
  await page.waitForFunction(({ series, count }) => window.__stack3dReady && Atlas3D.seriesId === series &&
    Atlas3D.sections.length === count && Atlas3D.renderer?.getStats().renderCount > 0 &&
    !document.querySelector('#series-select').disabled, { series, count });
  assert.equal(await page.locator('#render-error').isVisible(), false);
}

async function readyGraph(page, expected = {}) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForFunction(expected => {
    const state = Atlas3D.analysis.getState();
    return !state.loading && state.result && !document.querySelector('#analysis-export-excel').disabled &&
      (!expected.mode || state.result.mode === expected.mode) &&
      (!expected.valueMode || state.result.valueMode === expected.valueMode) &&
      (expected.count === undefined || state.result.selection.count === expected.count);
  }, expected);
}

async function result(page) { return page.evaluate(() => Atlas3D.analysis.getState().result); }
function group(result, channel, roi = 'Caudate') {
  return result.channels.find(item => item.key === channel).groups.find(item => item.roiName === roi);
}

// Independent oracle for the fixture's rectangular Caudate ROI. D4 is constant
// (10 + section number), so the denominator and all-section median are exact.
function oracle(numbers, channel, corrected = true, reference = 12) {
  const scale = { DA: 1, NE: 2, '5-HT': 3 }[channel], values = [];
  for (const number of numbers) for (let y = 0; y < 8; y++) for (let x = 0; x < (number % 3 ? 4 : 3); x++) {
    let value = scale * (number * 10 + x + y * 3);
    if (x === 0 && y === 0) value = 0;
    if (x === 1 && y === 1) value *= 8;
    if (corrected) value *= channel === '5-HT' ? 1 / (10 + number) : reference / (10 + number);
    values.push(value);
  }
  values.sort((a, b) => a - b);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const at = (values.length - 1) / 2;
  return { n: values.length, mean, median: (values[Math.floor(at)] + values[Math.ceil(at)]) / 2 };
}

function assertStatistics(actual, expected) {
  assert.equal(actual.statistics.n, expected.n);
  assert.ok(Math.abs(actual.statistics.mean - expected.mean) < 1e-9, 'mean must come from corrected scientific pixels');
  assert.ok(Math.abs(actual.distribution.median - expected.median) < 1e-9, 'median must retain measured zeros');
}

async function scenePixels(page) {
  return page.evaluate(() => ({ mode: Atlas3D.options().mode,
    sections: Atlas3D.rendered.map(render => ({ visible: render.status.visiblePixels,
      pixels: Array.from(render.canvas.getContext('2d').getImageData(0, 0, render.canvas.width, render.canvas.height).data) })) }));
}

async function openConditions(page) {
  if (!await page.locator('.analysis-controls').evaluate(node => node.open)) await page.locator('#analysis-conditions-summary').click();
}

async function download(h, selector = '#analysis-export-excel') {
  const event = h.page.waitForEvent('download'); await h.page.locator(selector).click();
  const item = await event; assert.equal(await item.failure(), null);
  return XLSX.read(await fs.readFile(await item.path()), { type: 'buffer' });
}

test('sagittal corrected ROI graphs use the existing Marmoset formula while an old corrected 3D view migrates to raw', { timeout: 90000 }, async () => {
  const h = await startBrowserHarness(), page = h.page;
  try {
    await seed(h, { oldView: true }); const before = await snapshot(page);
    await page.goto(h.baseURL + '/stack3d/index.html?series=' + SAGITTAL);
    await readyScene(page); await readyGraph(page, { valueMode: 'normalized', count: 1 });
    assert.equal(await page.locator('#value-mode').isVisible(), false);
    assert.match(await page.locator('#value-mode-fixed').innerText(), /原値/);
    assert.equal(await page.locator('#analysis-value-mode').inputValue(), 'normalized');
    assert.equal(await page.evaluate(() => Atlas3D.analysis.getState().normalization.status), 'DERIVED');
    assert.deepEqual(await page.evaluate(() => Atlas3D.analysis.getState().normalization.derivedSectionIds.slice().sort()),
      [1, 2, 3].map(sectionId));
    assert.ok(await page.locator('#analysis-normalization-note').isVisible());
    assert.equal(await page.locator('input[name="channel"][value="5-HT"]').isChecked(), false);
    assert.equal(await page.locator('[data-analysis-molecule="5-HT"]').isEnabled(), true,
      'the graph can analyze a molecule that is hidden in 3D');
    const scene = await scenePixels(page);
    assert.equal(scene.mode, 'raw'); assert.ok(scene.sections.every(section => section.visible > 0));
    let current = await result(page);
    for (const channel of ['DA', 'NE', '5-HT']) assertStatistics(group(current, channel), oracle([1], channel));
    assert.equal(group(current, '5-HT').unit, '5-HT/D4-5-HT ratio');
    assert.equal(group(current, 'DA').unit, 'normalized a.u.');
    assert.equal(group(current, 'DA').status, 'PROVISIONAL');
    await page.locator('#analysis-value-mode').selectOption('raw'); await readyGraph(page, { valueMode: 'raw' });
    for (const channel of ['DA', 'NE', '5-HT']) assertStatistics(group(await result(page), channel), oracle([1], channel, false));
    assert.deepEqual(await scenePixels(page), scene, 'graph mode must not change the raw MSI scene');
    await page.locator('#analysis-value-mode').selectOption('normalized'); await readyGraph(page, { valueMode: 'normalized' });
    await page.locator('[data-analysis-mode="pooled"]').click(); await readyGraph(page, { mode: 'pooled', count: 3 });
    current = await result(page);
    for (const channel of ['DA', 'NE', '5-HT']) assertStatistics(group(current, channel), oracle([1, 2, 3], channel));
    await openConditions(page); await page.locator('#analysis-range').fill('1'); await page.locator('#analysis-apply-range').click();
    await readyGraph(page, { mode: 'pooled', count: 1 });
    assertStatistics(group(await result(page), 'DA'), oracle([1], 'DA'));
    assert.notEqual(group(await result(page), 'DA').statistics.mean, oracle([1], 'DA', true, 11).mean,
      'changing graph targets must not recompute the all-section D4 reference');
    assert.deepEqual(await scenePixels(page), scene);
    assert.deepEqual(await snapshot(page), before, 'no source project, normalization binding, folder or raster is written');
    const directory = path.join(__dirname, '..', 'test-artifacts'); await fs.mkdir(directory, { recursive: true });
    await page.screenshot({ path: path.join(directory, 'stack3d-sagittal-corrected-graph.png'), fullPage: true });
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('sagittal graph controls and corrected Excel remain independent through compact mode, reload and series roundtrips', { timeout: 120000 }, async () => {
  const h = await startBrowserHarness(), page = h.page;
  try {
    await seed(h, { comparators: true }); const before = await snapshot(page);
    await page.goto(h.baseURL + '/stack3d/index.html?series=' + SAGITTAL);
    await readyScene(page); await readyGraph(page, { valueMode: 'normalized' });
    await page.locator('#analysis-toolbar-toggle').click();
    assert.equal(await page.locator('#analysis-mini-value-mode').isVisible(), true);
    await page.locator('#analysis-mini-value-mode').selectOption('raw'); await readyGraph(page, { valueMode: 'raw' });
    assert.equal(await page.locator('#analysis-value-mode').inputValue(), 'raw');
    await page.reload(); await readyScene(page); await readyGraph(page, { valueMode: 'raw' });
    assert.equal(await page.locator('#analysis-mini-value-mode').inputValue(), 'raw');
    await page.locator('#series-select').selectOption(CORONAL); await readyScene(page, CORONAL, 1);
    await readyGraph(page, { valueMode: 'raw' });
    assert.equal(await page.locator('#analysis-value-mode').isVisible(), false);
    await page.locator('#series-select').selectOption(MOUSE); await readyScene(page, MOUSE, 1);
    await readyGraph(page, { valueMode: 'normalized' });
    assert.equal(await page.locator('#analysis-mini-value-mode').isVisible(), false);
    await page.locator('#series-select').selectOption(SAGITTAL); await readyScene(page);
    await readyGraph(page, { valueMode: 'raw' });
    assert.equal(await page.locator('#analysis-mini-value-mode').inputValue(), 'raw');
    await page.locator('#analysis-mini-value-mode').selectOption('normalized'); await readyGraph(page, { valueMode: 'normalized' });
    const workbook = await download(h, '#analysis-mini-export-excel');
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets.Statistics, { defval: null });
    const conditions = Object.fromEntries(XLSX.utils.sheet_to_json(workbook.Sheets.Conditions, { header: 1, defval: null }).slice(1));
    assert.equal(conditions.seriesId, SAGITTAL); assert.equal(conditions.valueMode, 'normalized');
    assert.equal(conditions.channelKey, 'DA'); assert.equal(conditions.sceneValueMode, 'raw');
    assert.equal(conditions.normalizationApplied, true); assert.equal(conditions.normalizationStatus, 'DERIVED');
    assert.equal(JSON.parse(conditions.normalizationProvenance).transient, true);
    assert.ok(rows.every(row => row['値モード'] === 'normalized' && row['単位'] === 'normalized a.u.'));
    const caudate = rows.find(row => row['ROI名'] === 'Caudate');
    assert.ok(Math.abs(caudate['平均値'] - oracle([1], 'DA').mean) < 1e-9);
    assert.equal(await page.evaluate(() => Atlas3D.options().mode), 'raw');
    assert.deepEqual(await snapshot(page), before);
    // A concurrent edit still blocks export; graph-only preparation must not
    // weaken the existing source-change protection or overwrite that edit.
    const other = await h.context.newPage(); await other.goto(h.baseURL + '/__test_seed');
    await other.evaluate(async id => {
      const project = await ProjectStorage.getProject(id); project.roi.roi_names.caudate = 'Edited Caudate';
      await ProjectStorage.putProject(project);
    }, sectionId(1));
    await page.waitForFunction(() => Atlas3D.analysis.getState().stale);
    assert.equal(await page.locator('#analysis-mini-export-excel').isDisabled(), true);
    assert.equal(await page.evaluate(() => Atlas3D.analysis.exportGraphExcel()), false);
    assert.match(await page.locator('#analysis-stale').innerText(), /更新|再読込/);
    assert.equal(await page.evaluate(async id => (await ProjectStorage.getProject(id)).roi.roi_names.caudate, sectionId(1)), 'Edited Caudate');
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('missing sagittal isotope and absent ROI remain explicit exclusions rather than raw fallback or invented regions', { timeout: 90000 }, async () => {
  const h = await startBrowserHarness(), page = h.page;
  try {
    await seed(h, { count: 4, missingStandard: 3, noRoi: 4 }); const before = await snapshot(page);
    await page.goto(h.baseURL + '/stack3d/index.html?series=' + SAGITTAL);
    await readyScene(page, SAGITTAL, 4); await readyGraph(page, { valueMode: 'normalized' });
    await page.locator('[data-analysis-mode="pooled"]').click(); await readyGraph(page, { mode: 'pooled', count: 4 });
    const corrected = await result(page);
    for (const channel of ['DA', 'NE', '5-HT']) {
      const actual = group(corrected, channel);
      assert.equal(actual.counts.targetSections, 4); assert.equal(actual.counts.roiSections, 3);
      assert.equal(actual.counts.includedSections, 2);
      assertStatistics(actual, oracle([1, 2], channel));
      const unit = channel === '5-HT' ? '5-HT/D4-5-HT ratio' : 'normalized a.u.';
      assert.equal(actual.unit, unit, 'a skipped raw channel must not replace the corrected unit');
      assert.equal(corrected.channels.find(item => item.key === channel).unit, unit);
      assert.ok(actual.exclusions.some(item => item.sectionId === sectionId(3) && item.code === 'NORMALIZATION_UNAVAILABLE'));
      assert.ok(actual.exclusions.some(item => item.sectionId === sectionId(4) && item.code === 'ROI_MISSING'));
    }
    assert.equal(await page.evaluate(() => Atlas3D.analysis.getState().normalization.status), 'PARTIAL');
    assert.ok(await page.evaluate(() => Atlas3D.rendered.every(render => render.status.visiblePixels > 0)),
      'both the missing-standard and unannotated sections still render raw MSI');
    await page.locator('#analysis-value-mode').selectOption('raw'); await readyGraph(page, { valueMode: 'raw', count: 4 });
    for (const channel of ['DA', 'NE', '5-HT']) {
      const actual = group(await result(page), channel);
      assert.equal(actual.counts.includedSections, 3); assertStatistics(actual, oracle([1, 2, 3], channel, false));
    }
    assert.deepEqual(await snapshot(page), before); assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('saved sagittal references and invalidated correction profiles are preserved instead of silently recalculated', { timeout: 90000 }, async () => {
  const h = await startBrowserHarness(), page = h.page;
  try {
    await seed(h, { saved: true, invalidated: 3 }); const before = await snapshot(page);
    await page.goto(h.baseURL + '/stack3d/index.html?series=' + SAGITTAL);
    await readyScene(page); await readyGraph(page, { valueMode: 'normalized' });
    assertStatistics(group(await result(page), 'DA'), oracle([1], 'DA', true, 11));
    assert.deepEqual(await page.evaluate(() => Atlas3D.analysis.getState().normalization.derivedSectionIds), []);
    await page.locator('[data-analysis-mode="pooled"]').click(); await readyGraph(page, { mode: 'pooled', count: 3 });
    const current = await result(page);
    for (const channel of ['DA', 'NE', '5-HT']) {
      const actual = group(current, channel);
      assert.equal(actual.counts.includedSections, 2); assertStatistics(actual, oracle([1, 2], channel, true, 11));
      assert.ok(actual.exclusions.some(item => item.sectionId === sectionId(3) && item.reasonCodes.includes('NORMALIZATION_PROFILE_STALE')),
        'a saved invalidated profile must not be replaced with a new transient correction');
    }
    assert.equal(await page.evaluate(() => Atlas3D.options().mode), 'raw');
    assert.ok(await page.evaluate(() => Atlas3D.rendered.every(render => render.status.visiblePixels > 0)));
    assert.deepEqual(await snapshot(page), before); assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('adding an unloaded sagittal group member marks graph results stale until the complete reference is reloaded', { timeout: 90000 }, async () => {
  const h = await startBrowserHarness(), page = h.page;
  try {
    await seed(h);
    await page.goto(h.baseURL + '/stack3d/index.html?series=' + SAGITTAL);
    await readyScene(page); await readyGraph(page, { valueMode: 'normalized', count: 1 });
    const originalResult = await result(page), originalScene = await scenePixels(page);
    assertStatistics(group(originalResult, 'DA'), oracle([1], 'DA'));
    assert.equal(await page.evaluate(() => Atlas3D.analysis.getState().normalization.provenance.groups[0].Dref), 12);
    const other = await h.context.newPage(); await other.goto(h.baseURL + '/__test_seed');
    await other.evaluate(async ({ first, added }) => {
      const project = structuredClone(await ProjectStorage.getProject(first));
      project.id = added; project.displayName = 'Sag_4_1'; delete project.updatedAt;
      // Reuse the first section's synthetic values (D4=11). The full-group
      // reference changes from median(11,12,13)=12 to median(11,11,12,13)=11.5.
      await ProjectStorage.putProject(project);
    }, { first: sectionId(1), added: sectionId(4) });
    await page.waitForFunction(() => Atlas3D.analysis.getState().stale);
    assert.equal(await page.locator('#analysis-export-excel').isDisabled(), true);
    assert.equal(await page.evaluate(() => Atlas3D.analysis.exportGraphExcel()), false);
    assert.deepEqual(await result(page), originalResult, 'new membership must not silently replace the loaded graph values');
    assert.deepEqual(await scenePixels(page), originalScene, 'the loaded raw scene remains unchanged before reload');
    assert.equal(await page.evaluate(() => Atlas3D.sections.length), 3);
    assert.equal(await page.evaluate(() => Atlas3D.analysis.getState().normalization.provenance.groups[0].Dref), 12);
    await page.locator('#reload').click(); await readyScene(page, SAGITTAL, 4);
    await readyGraph(page, { valueMode: 'normalized', count: 1 });
    assert.equal(await page.evaluate(() => Atlas3D.analysis.getState().stale), false);
    assert.equal(await page.evaluate(() => Atlas3D.analysis.getState().normalization.provenance.groups[0].Dref), 11.5);
    assertStatistics(group(await result(page), 'DA'), oracle([1], 'DA', true, 11.5));
    assert.equal(await page.evaluate(() => Atlas3D.options().mode), 'raw');
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

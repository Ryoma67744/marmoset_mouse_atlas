'use strict';
// Synthetic local fixtures only. The harness blocks all external requests.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startBrowserHarness, seedViewerProject } = require('./browser-harness.cjs');

const SAGITTAL = 'legacy_marmoset_sagittal';
const CORONAL = 'legacy_marmoset';
const MOUSE = 'mouse_tissue_1set';
// Deliberately include a double-digit group, and store the sections backwards.
// Expected order is independent of storage recency and lexical name sorting.
const SAG_NAMES = ['Sag_1_1', 'Sag_2_1', 'Sag_2_2', 'Sag_3_1', 'Sag_3_2',
  'Sag_4_1', 'Sag_4_2', 'Sag_5_1', 'Sag_5_2', 'Sag_6_1', 'Sag_6_2',
  'Sag_7_1', 'Sag_7_2', 'Sag_8_2', 'Sag_10_1'];
const MOUSE_ANALYTES = ['GABA-DPP', 'Histamine-DPP', 'Dopamine-DPP',
  'Norepinephrine-DPP', 'Serotonin-DPP', 'Serotonin-d4-DPP'];
const sagId = name => name.toLowerCase().replaceAll('_', '-');

async function seed(h) {
  await h.context.route(h.baseURL + '/lib/cloud-config.js', route => route.fulfill({
    contentType: 'application/javascript', body: 'window.CLOUD_CONFIG = {};'
  }));
  await seedViewerProject(h.page, h.baseURL, { id: 'sagittal-template' });
  await h.page.evaluate(async ({ names, mouseAnalytes }) => {
    const base = await ProjectStorage.getProject('sagittal-template');
    for (const name of [...names].reverse().concat(['Cor_2_1', 'Cor_1_1'])) {
      const p = structuredClone(base);
      p.id = name.toLowerCase().replaceAll('_', '-'); p.displayName = name;
      delete p.updatedAt; delete p.normalization; delete p.atlas;
      p.valueDisplay = { mode: 'raw' };
      p.grid.umPerPxX = name === 'Sag_5_2' ? 100 : 200;
      p.grid.umPerPxY = p.grid.umPerPxX;
      // Most legacy Sag records have no plane metadata. Keep one explicit
      // plane, with a contradictory sliceID that must not determine its order.
      p.plane = name === 'Sag_6_1' ? 'sagittal' : '';
      if (name === 'Sag_6_1') p.sliceID = '6_11';
      p.rotation = { all: name === 'Sag_5_2' ? 94 : 0, msi: 0, he: 0 };
      p.alignment = {};
      p.roi = name === 'Sag_8_2' ? {} : {
        roi_items: { hippocampus: [{ poly_msi: [[-.5, -.5], [1.5, -.5], [1.5, 1.5], [-.5, 1.5]] }] },
        roi_names: { hippocampus: 'Hippocampus' },
        roi_show_flags: { hippocampus: true }, palette: { hippocampus: [255, 0, 0, 255] }
      };
      await ProjectStorage.putProject(p);
    }
    for (const number of [2, 1]) {
      const p = { id: 'mouse-' + number, displayName: 'Mouse_' + number, plane: 'coronal',
        atlas: { species: 'mouse', seriesId: 'mouse_tissue_1set', seriesName: 'tissue_1set',
          specimenId: 'tissue_1set', sectionNumber: number, coordinateMode: 'pixel', displaySpacing: 2 },
        grid: { W: 12, H: 8, umPerPxX: null, umPerPxY: null }, images: {}, molecules: [],
        rotation: { all: 0, msi: 0, he: 0 }, valueDisplay: { mode: 'raw' }, roi: {} };
      const rasters = {};
      for (const [index, name] of mouseAnalytes.entries()) {
        const values = Float32Array.from({ length: 96 }, (_, i) =>
          i < 12 || i >= 84 ? NaN : (i + 1) * (index + 1) * number);
        const key = 'MSI_' + name;
        p.molecules.push({ key, name, analyteId: name, blobId: await ProjectStorage.putValueRaster(values),
          stats: MSIRaster.deriveBakeStats(values) });
        rasters[key] = { W: 12, H: 8, values };
      }
      p.normalization = Normalization.createPixelRatioProfile(p, rasters, {
        id: 'synthetic-sagittal-mouse-' + number, revision: 1,
        standardKey: 'MSI_Serotonin-d4-DPP', targetKeys: p.molecules.slice(0, 5).map(m => m.key),
        standardApplication: { method: 'uniform_spray', confirmed: true }
      });
      await ProjectStorage.putProject(p);
    }
    await ProjectStorage.deleteProjectRecord('sagittal-template');
  }, { names: SAG_NAMES, mouseAnalytes: MOUSE_ANALYTES });
}

async function snapshot(page) {
  return page.evaluate(async () => {
    const projects = (await ProjectStorage.listProjects()).sort((a, b) => a.id.localeCompare(b.id));
    const rasters = [];
    for (const p of projects) for (const m of p.molecules) {
      const values = await ProjectStorage.getValueRaster(m.blobId);
      rasters.push([p.id, m.key, Array.from(new Uint8Array(values.buffer, values.byteOffset, values.byteLength))]);
    }
    return { projects, rasters };
  });
}

async function ready(page, series, count) {
  await page.waitForFunction(({ series, count }) => window.__stack3dReady &&
    Atlas3D.seriesId === series && Atlas3D.sections.length === count &&
    !document.querySelector('#series-select').disabled && Atlas3D.renderer?.getStats().renderCount > 0,
  { series, count });
  assert.equal(await page.locator('#render-error').isVisible(), false);
}

async function setSlider(page, selector, value) {
  await page.locator(selector).evaluate((input, value) => {
    input.value = String(value); input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function selectSagittal(page, name) {
  await page.getByRole('button', { name: `${SAG_NAMES.indexOf(name) + 1} ${name}`, exact: true }).click();
  await page.waitForFunction(id => Atlas3D.sections[Atlas3D.selected]?.id === id, sagId(name));
}

async function viewerReady(page, id) {
  await page.waitForFunction(id => typeof currentProject !== 'undefined' && currentProject?.id === id &&
    typeof viewerReady !== 'undefined' && viewerReady && /\d/.test(document.getElementById('section-position')?.textContent || ''), id);
}

test('15 sagittal sections render numeric-order MSI and ROI without inventing ROI on an unannotated section', { timeout: 120000 }, async () => {
  const h = await startBrowserHarness(), page = h.page;
  try {
    await seed(h); const before = await snapshot(page);
    await page.goto(h.baseURL + '/stack3d/index.html?series=' + SAGITTAL);
    await ready(page, SAGITTAL, 15);
    assert.deepEqual(await page.evaluate(() => Atlas3D.sections.map(s => s.name)), SAG_NAMES);
    assert.deepEqual((await page.locator('#series-select option').evaluateAll(options => options.map(option => option.value))).sort(),
      [CORONAL, SAGITTAL, MOUSE].sort());
    assert.deepEqual(await page.locator('input[name="channel"]').evaluateAll(inputs => inputs.map(input => input.value)), ['DA', 'NE', '5-HT']);
    const initial = await page.evaluate(() => {
      const section = Atlas3D.sections.find(s => s.name === 'Sag_5_2');
      return { stats: Atlas3D.renderer.getStats(), visible: Atlas3D.rendered.map(r => r.status.visiblePixels),
        geometry: { widthMm: section.widthMm, angleDeg: section.angleDeg } };
    });
    assert.equal(initial.stats.textureCount, 15);
    assert.equal(initial.stats.roi.filter(r => r.contours > 0).length, 14);
    assert.equal(initial.stats.roi.find(r => r.id === 'sag-8-2').contours, 0);
    assert.ok(initial.visible.every(count => count > 0), 'the unannotated section still shows measured MSI by default');
    assert.equal(initial.geometry.widthMm, .4, 'the saved 100 µm pitch is used for a four-pixel-wide section');
    assert.equal(initial.geometry.angleDeg, -86, 'the existing 94-degree display rotation is preserved');
    assert.equal(await page.locator('#brain-visible').isDisabled(), true);
    await page.evaluate(() => Atlas3D.renderer.setBrainContext({ visible: true, opacity: .25 }));
    assert.equal(await page.evaluate(() => Atlas3D.renderer.getStats().brainContextRendered), false,
      'the renderer itself also rejects the coronal schematic for sagittal sections');
    assert.equal(await page.evaluate(() => Atlas3D.renderer.getStats().brainObjectCount), 0);
    assert.doesNotMatch(await page.locator('#direction-label').innerText(), /小脳|嗅球/);

    await page.locator('#roi-clear-all').click();
    await page.locator('input[name="roi-region"][value="Hippocampus"]').check();
    await page.waitForFunction(() => Atlas3D.rendered.every((r, i) =>
      r.status.visiblePixels === (Atlas3D.sections[i].id === 'sag-8-2' ? 0 : 4)));
    await selectSagittal(page, 'Sag_8_2');
    assert.equal(await page.evaluate(() => Atlas3D.renderer.getStats().roi.find(r => r.id === 'sag-8-2').contours), 0);
    await page.locator('#roi-select-all').click();
    await page.waitForFunction(() => Atlas3D.rendered.every(r => r.status.visiblePixels > 0));
    assert.deepEqual(await snapshot(page), before, 'display and ROI filtering must not rewrite any source project or raw raster');
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('sagittal, coronal and mouse keep independent visible slices and display preferences across roundtrips', { timeout: 120000 }, async () => {
  const h = await startBrowserHarness(), page = h.page;
  try {
    await seed(h); const before = await snapshot(page);
    await page.goto(h.baseURL + '/stack3d/index.html?series=' + SAGITTAL); await ready(page, SAGITTAL, 15);
    await selectSagittal(page, 'Sag_5_2');
    await page.locator('input.section-visible[data-section-id="sag-2-1"]').uncheck();
    await page.locator('input[name="channel"][value="DA"]').uncheck();
    await setSlider(page, '#opacity', .31);
    await page.waitForFunction(() => !Atlas3D.options().channels.includes('DA'));

    await page.locator('#series-select').selectOption(CORONAL); await ready(page, CORONAL, 2);
    assert.deepEqual(await page.evaluate(() => Atlas3D.sections.map(s => s.name)), ['Cor_1_1', 'Cor_2_1']);
    assert.equal(await page.locator('input[name="channel"][value="DA"]').isChecked(), true);
    assert.equal(await page.locator('#brain-visible').isEnabled(), true);
    await page.locator('input.section-visible[data-section-id="cor-1-1"]').uncheck();
    await page.locator('input[name="channel"][value="NE"]').uncheck();
    await setSlider(page, '#opacity', .72);
    await page.waitForFunction(() => !Atlas3D.options().channels.includes('NE'));

    await page.locator('#series-select').selectOption(MOUSE); await ready(page, MOUSE, 2);
    assert.deepEqual(await page.evaluate(() => Atlas3D.sections.map(s => s.id)), ['mouse-1', 'mouse-2']);
    assert.equal(await page.evaluate(() => Atlas3D.renderer.getStats().coordinateMode), 'pixel');
    await page.locator('input[name="channel"][value="GABA-DPP"]').uncheck();
    await page.waitForFunction(() => !Atlas3D.options().channels.includes('GABA-DPP'));

    await page.locator('#series-select').selectOption(SAGITTAL); await ready(page, SAGITTAL, 15);
    assert.equal(await page.locator('input.section-visible[data-section-id="sag-2-1"]').isChecked(), false);
    assert.deepEqual(await page.evaluate(() => Atlas3D.hiddenSectionIds), ['sag-2-1']);
    assert.equal(await page.locator('input[name="channel"][value="DA"]').isChecked(), false);
    assert.equal(await page.locator('input[name="channel"][value="NE"]').isChecked(), true);
    assert.equal(await page.locator('#opacity').inputValue(), '0.31');
    assert.equal(await page.locator('#section-name').innerText(), 'Sag_5_2');
    assert.equal(await page.locator('#brain-visible').isDisabled(), true);
    await page.reload(); await ready(page, SAGITTAL, 15);
    assert.equal(await page.locator('#section-name').innerText(), 'Sag_5_2');
    assert.equal(await page.locator('input.section-visible[data-section-id="sag-2-1"]').isChecked(), false);
    assert.equal(await page.locator('#opacity').inputValue(), '0.31');

    await page.locator('#series-select').selectOption(CORONAL); await ready(page, CORONAL, 2);
    assert.equal(await page.locator('input.section-visible[data-section-id="cor-1-1"]').isChecked(), false);
    assert.equal(await page.locator('input[name="channel"][value="NE"]').isChecked(), false);
    assert.equal(await page.locator('#opacity').inputValue(), '0.72');
    await page.locator('#series-select').selectOption(MOUSE); await ready(page, MOUSE, 2);
    assert.equal(await page.locator('input[name="channel"][value="GABA-DPP"]').isChecked(), false);
    assert.deepEqual(await snapshot(page), before);
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('Master sagittal selection opens 3D and Viewer navigation and return stay within the sagittal series', { timeout: 120000 }, async () => {
  const h = await startBrowserHarness(), page = h.page;
  try {
    await seed(h); const before = await snapshot(page);
    await page.goto(h.baseURL + '/index.html?series=' + SAGITTAL);
    await page.waitForFunction(() => document.querySelectorAll('#project-list input.sel').length === 15);
    assert.equal(await page.locator('#atlas-series-filter').inputValue(), SAGITTAL);
    assert.deepEqual((await page.locator('#project-list input.sel').evaluateAll(inputs => inputs.map(input => input.value))).sort(),
      SAG_NAMES.map(sagId).sort());
    await page.locator('#open-stack3d').click(); await ready(page, SAGITTAL, 15);
    await selectSagittal(page, 'Sag_5_2');
    const popup = h.context.waitForEvent('page');
    await page.locator('#open-section').click();
    const detail = await popup; detail.on('pageerror', error => h.errors.push(error.message));
    await viewerReady(detail, 'sag-5-2');
    assert.match(await detail.locator('#section-position').innerText(), /9\s*\/\s*15/);
    assert.equal(new URL(await detail.locator('#back-master').getAttribute('href'), detail.url()).searchParams.get('series'), SAGITTAL);
    await detail.locator('#section-previous').click(); await viewerReady(detail, 'sag-5-1');
    await detail.locator('#section-next').click(); await viewerReady(detail, 'sag-5-2');
    await detail.locator('#section-next').click(); await viewerReady(detail, 'sag-6-1');
    assert.match(await detail.locator('#section-position').innerText(), /10\s*\/\s*15/);
    assert.equal(await page.locator('#section-name').innerText(), 'Sag_5_2', 'detail navigation does not move the original 3D selection');
    await detail.close();

    // Existing same-tab Viewer links must infer the new series from project.
    await page.goto(h.baseURL + '/viewer/index.html?project=sag-5-2&from=stack3d');
    await viewerReady(page, 'sag-5-2');
    await page.locator('#back-stack3d').click(); await ready(page, SAGITTAL, 15);
    assert.equal(await page.locator('#section-name').innerText(), 'Sag_5_2');
    assert.deepEqual(await snapshot(page), before, 'opening, navigating and returning do not save display changes into source data');
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

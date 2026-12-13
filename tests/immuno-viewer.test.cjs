'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startBrowserHarness, seedViewerProject } = require('./browser-harness.cjs');

const utif = require.resolve('utif/UTIF.js');
const roiName = '中央 4 × 4';

async function setup(t, section) {
  const h = await startBrowserHarness();
  t.after(() => h.close());
  const { page, baseURL } = h;
  const id = await seedViewerProject(page, baseURL, { id: 'synthetic-if-' + section });
  await page.addScriptTag({ path: utif });
  const originalRoi = await page.evaluate(async ({ id, section }) => {
    const p = await ProjectStorage.getProject(id);
    p.atlas = { species: 'mouse', seriesId: 'mouse_tissue_1set', seriesName: 'tissue_1set',
      specimenId: 'tissue_1set', sectionNumber: section, coordinateMode: 'pixel' };
    p.sliceId = String(section);
    p.plane = 'coronal';
    p.displayName = 'Mouse_tissue_1set_' + String(section).padStart(2, '0');

    // Three real, uncompressed RGB TIFFs. Each has a distinct signal in just
    // one component of the middle 4 x 4 square. The surrounding pixels are dim.
    const directory = UTIF.encode([{ t256: [8], t257: [8], t258: [8, 8, 8], t259: [1],
      t262: [2], t273: [512], t277: [3], t278: [8], t279: [192], t284: [1] }]);
    const definitions = [['TH', 1, 43], ['TPH2', 0, 117], ['Hoechst', 2, 209]];
    for (const [order, [label, component, level]] of definitions.entries()) {
      const bytes = new Uint8Array(512 + 192);
      bytes.set(new Uint8Array(directory));
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        bytes[512 + (8 * y + x) * 3 + component] = x >= 2 && x < 6 && y >= 2 && y < 6 ? level : 2;
      }
      const filename = '4_CH' + (order + 1) + '.tif', mime = 'image/tiff';
      const blob = new Blob([bytes], { type: mime });
      const blobId = await ProjectStorage.putBlob({ blob, filename, mime });
      p.images['IMMUNO_CH' + (order + 1)] = { blobId, filename, mime, label, order };
    }
    await ProjectStorage.putProject(p);
    return p.roi;
  }, { id, section });

  // The harness normally stubs the CDN, but thumbnails may decode at startup,
  // before the UI is ready for interaction. Supply the local decoder on reload too.
  await page.route('**/UTIF.js', route => route.fulfill({ path: utif, contentType: 'application/javascript' }));
  await page.goto(baseURL + '/viewer/index.html?project=' + id);
  return { ...h, id, originalRoi };
}

async function ready(page) {
  await page.waitForFunction(() => typeof viewerReady !== 'undefined' && viewerReady &&
    document.querySelector('#graph-select-1 option'));
}

async function open(page) {
  await ready(page);
  await page.locator('#immuno-analysis-btn').click();
  await page.locator('#if-workspace').waitFor();
}

async function draw(page) {
  await page.locator('#if-new').click();
  await page.locator('#if-name').fill(roiName);
  const canvas = page.locator('#if-canvas');
  await canvas.waitFor();
  const { width, height } = await canvas.boundingBox();
  const quarter = Math.min(width, height) / 4;
  for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    await canvas.click({ position: { x: width / 2 + x * quarter, y: height / 2 + y * quarter } });
  }
  await page.locator('#if-done').click();
}

async function checkStats(page, channel, level) {
  await page.locator('#if-channel').selectOption(channel);
  await page.waitForFunction(({ channel, level }) => {
    const table = document.querySelector('#if-stats');
    if (!table || document.querySelector('#if-channel')?.value !== channel) return false;
    const numbers = (table.innerText.match(/\d+(?:\.\d+)?/g) || []).map(Number);
    return numbers.includes(16) && numbers.includes(level);
  }, { channel, level });
}

test('native immunostain ROI survives reload, keeps per-channel measurements and leaves MSI ROI intact',
  { timeout: 90000 }, async t => {
    const { page, errors, id, originalRoi } = await setup(t, 8);
    await open(page);
    await draw(page);
    for (const [channel, level] of [['G', 43], ['R', 117], ['B', 209]]) await checkStats(page, channel, level);

    const msi = page.locator('#if-msi-roi');
    assert.equal(await msi.evaluate(el => el.selectedIndex), 0);
    const before = await page.locator('#if-msi-summary').innerText();
    await msi.selectOption({ index: 1 });
    await page.waitForFunction(before => {
      const summary = document.querySelector('#if-msi-summary').innerText;
      const values = (summary.match(/\d+(?:\.\d+)?/g) || []).map(Number);
      return summary !== before && values.includes(8);
    }, before);
    assert.equal(await msi.evaluate(el => el.selectedIndex), 1);

    await page.locator('#if-save').click();
    await page.waitForFunction(async id => (await ProjectStorage.getProject(id)).immunoAnalysis?.rois?.length === 1, id);
    const saved = await page.evaluate(id => ProjectStorage.getProject(id), id);
    assert.deepEqual(saved.roi, originalRoi);
    const [roi] = saved.immunoAnalysis.rois;
    assert.equal(roi.name, roiName);
    assert.deepEqual([roi.source.width, roi.source.height], [8, 8]);
    assert.match(roi.source.sha256, /^[a-f0-9]{64}$/);
    assert.equal(roi.points.length, 4);
    for (const [i, pair] of [[2, 2], [6, 2], [6, 6], [2, 6]].entries()) {
      pair.forEach((v, axis) => assert.ok(Math.abs(roi.points[i][axis] - v) < 0.1));
    }
    await page.locator('#if-close').click();
    await page.locator('#if-workspace').waitFor({ state: 'hidden' });
    await page.reload();
    await open(page);
    await checkStats(page, 'G', 43);
    assert.deepEqual(await page.evaluate(async id => (await ProjectStorage.getProject(id)).roi, id), originalRoi);
    assert.deepEqual(errors, []);
  });

for (const section of [26, 27]) {
  test('held mouse section ' + section + ' retains reference viewing but cannot start IF analysis',
    { timeout: 60000 }, async t => {
      const { page, id, originalRoi, errors } = await setup(t, section);
      await ready(page);
      const button = page.locator('#immuno-analysis-btn');
      assert.equal(await button.isVisible(), false);
      const thumb = page.locator('#thumbnail-container [data-key="IMMUNO_CH2"]');
      await page.waitForFunction(() => document.querySelector('#thumbnail-container [data-key="IMMUNO_CH2"]')?.naturalWidth > 0);
      await thumb.click();
      await page.waitForFunction(() => document.querySelector('#ref-caption').textContent === 'TPH2' &&
        document.querySelector('#atlas-image').naturalWidth === 8);
      assert.equal(await button.isVisible(), false);
      const project = await page.evaluate(id => ProjectStorage.getProject(id), id);
      assert.deepEqual(project.roi, originalRoi);
      assert.equal(project.immunoAnalysis?.rois?.length || 0, 0);
      assert.deepEqual(errors, []);
    });
}

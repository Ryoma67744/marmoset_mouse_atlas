'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { startBrowserHarness, seedViewerProject } = require('./browser-harness.cjs');
const utif = require.resolve('utif/UTIF.js');

async function setup(t, numbers) {
  const h = await startBrowserHarness();
  t.after(() => h.close());
  const { page, baseURL } = h;
  for (const n of numbers) await seedViewerProject(page, baseURL, { id: 'stack-if-' + n });
  await page.addScriptTag({ path: utif });
  const original = await page.evaluate(async numbers => {
    const width = 512, height = 384, size = width * height * 3;
    const ifd = UTIF.encode([{ t256: [width], t257: [height], t258: [8, 8, 8], t259: [1],
      t262: [2], t273: [512], t277: [3], t278: [height], t279: [size], t284: [1] }]);
    for (const n of numbers) {
      const p = await ProjectStorage.getProject('stack-if-' + n);
      p.displayName = 'Mouse_tissue_1set_' + n;
      p.atlas = { species: 'mouse', seriesId: 'mouse_tissue_1set', seriesName: 'tissue_1set',
        specimenId: 'tissue_1set', sectionNumber: n, coordinateMode: 'pixel' };
      p.plane = 'coronal';
      p.sliceId = String(n);
      p.stack3d = { schemaVersion: 1, coordinateMode: 'pixel', offsetXPx: n / 10, offsetYPx: 0, rotationDeg: 7 };
      p.valueDisplay = { mode: 'raw' };
      delete p.normalization;
      // Intentionally keep complete, decodable data on the two held sections.
      // Section 29 has three channels but the blue one belongs to another set.
      const channels = [['TH', 1, 31], ['TPH2', 0, 38], ['Hoechst', 2, 65]];
      for (const [i, [label, component, level]] of channels.entries()) {
        const bytes = new Uint8Array(512 + size);
        bytes.set(new Uint8Array(ifd));
        for (let y = 64; y < 320; y++) for (let x = 96; x < 416; x++)
          bytes[512 + (y * width + x) * 3 + component] = level + n - 25;
        const filename = (n === 29 && i === 2 ? 'other' : n) + '_CH' + (i + 1) + '.tif';
        const mime = 'image/tiff', blob = new Blob([bytes], { type: mime });
        const blobId = await ProjectStorage.putBlob({ blob, filename, mime });
        p.images['IMMUNO_CH' + (i + 1)] = { blobId, filename, mime, label, order: i };
      }
      await ProjectStorage.putProject(p);
    }
    return ProjectStorage.listProjects();
  }, numbers);
  await page.route('**/UTIF.js', route => route.fulfill({ path: utif, contentType: 'application/javascript' }));
  await page.route('**/lib/cloud-config.js', route => route.fulfill({
    contentType: 'application/javascript', body: 'window.CLOUD_CONFIG = {};'
  }));
  await page.goto(baseURL + '/stack3d/index.html?series=mouse_tissue_1set');
  await page.waitForFunction(count => window.__stack3dReady && window.Atlas3D?.sections.length === count, numbers.length);
  // Start measuring reads once the existing MSI workspace has finished loading.
  await page.evaluate(() => {
    window.ifBlobReads = [];
    const getBlob = ProjectStorage.getBlob.bind(ProjectStorage);
    ProjectStorage.getBlob = id => {
      window.ifBlobReads.push(id);
      return getBlob(id);
    };
  });
  return { ...h, original };
}

async function openIF(page) {
  await page.locator('#if3d-open').click();
  await page.locator('#if3d').waitFor();
  await page.waitForFunction(() => /2\s*切片/.test(document.querySelector('#if3d-status')?.textContent) &&
    document.querySelectorAll('#if3d-slice option').length === 2);
  assert.deepEqual(await page.locator('#if3d-slice option').evaluateAll(nodes => nodes.map(o => o.value)), ['25', '28']);
}

async function setNumber(page, id, value) {
  await page.locator('#if3d-' + id).evaluate((control, value) => {
    control.value = String(value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

test('IF 3D loads valid native channels only, renders both modes and preserves every MSI project',
  { timeout: 90000 }, async t => {
    const { page, original, errors } = await setup(t, [28, 26, 29, 27, 25]);
    await openIF(page);
    const allowed = original.filter(p => [25, 28].includes(p.atlas.sectionNumber));
    const expected = allowed.flatMap(p => Object.values(p.images).map(image => image.blobId));
    const all = original.flatMap(p => Object.values(p.images).map(image => image.blobId));
    const reads = await page.evaluate(() => window.ifBlobReads);
    assert.deepEqual(new Set(reads.filter(id => all.includes(id))), new Set(expected));
    await page.locator('#if3d-canvas').waitFor();
    await page.locator('#if3d-preview').waitFor();
    assert.equal(await page.locator('#if3d-G').isChecked(), true);
    await page.locator('#if3d-mode').selectOption('planes');
    await page.locator('#if3d-slice').selectOption('28');
    await page.locator('#if3d-R').uncheck();
    await page.locator('#if3d-B').uncheck();
    await setNumber(page, 'G-threshold', 0);
    await page.waitForFunction(() => {
      const c = document.querySelector('#if3d-preview'), ctx = c.getContext('2d');
      const [r, g, b] = ctx.getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
      return g > r + 20 && g > b + 20;
    });
    await setNumber(page, 'G-threshold', 255);
    await page.waitForFunction(() => {
      const c = document.querySelector('#if3d-preview'), ctx = c.getContext('2d');
      const [r, g, b] = ctx.getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
      return g <= Math.max(r, b) + 20;
    });
    await page.locator('#if3d-R').check();
    await page.locator('#if3d-B').check();
    await page.locator('#if3d-mode').selectOption('points');
    await setNumber(page, 'rotation', 10);
    await setNumber(page, 'dx', 8);
    await setNumber(page, 'dy', -8);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#if3d-png').click()
    ]);
    const png = await fs.readFile(await download.path());
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(png.readUInt32BE(16) > 1 && png.readUInt32BE(20) > 1);
    await page.locator('#if3d-close').click();
    await page.locator('#if3d').waitFor({ state: 'hidden' });
    await openIF(page);
    await page.locator('#if3d-close').click();
    await page.locator('#if3d').waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => ProjectStorage.listProjects()), original);
    assert.deepEqual(errors, []);
  });

test('an MSI series with only held or mismatched IF acquisitions keeps its ordinary 3D view',
  { timeout: 60000 }, async t => {
    const { page, original, errors } = await setup(t, [26, 27, 29]);
    assert.equal(await page.locator('#if3d-open').isVisible(), false);
    assert.deepEqual(await page.evaluate(() => ProjectStorage.listProjects()), original);
    assert.deepEqual(errors, []);
  });

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { startBrowserHarness, seedViewerProject } = require('./browser-harness.cjs');
const utif = require.resolve('utif/UTIF.js');

// Publish the fixture bytes under different, absent project IDs on the mock
// service. Only the metadata reaches Master until openTemporary is called.
function mockRemoteIF() {
  const records = new Map(), readBytes = ProjectStorage.getBlob.bind(ProjectStorage);
  window.ifTemporary = [];
  Cloud.configured = Cloud.signedIn = () => true;
  Cloud.listProjects = async () => {
    const rows = [];
    for (const p of await ProjectStorage.listProjects()) {
      p.id = 'remote-' + p.id;
      records.set(p.id, p);
      rows.push({ id:p.id, display_name:p.displayName, folder_path:[], updated_at:p.updatedAt,
        bundle_path:p.id + '/v1.zip', bundle_rev:1, meta:Cloud.metaOf(p), state:Cloud.stateOf(p) });
    }
    return rows;
  };
  ProjectSync.openTemporary = async (id, options) => {
    window.ifTemporary.push({ id, expected:options.expectedRow?.id, requireAbsent:options.requireAbsent,
      present:!!(await ProjectStorage.getProject(id)) });
    return { project:records.get(id), row:options.expectedRow, storage:{getBlob:readBytes} };
  };
}

async function setup(t, numbers, master = false) {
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
      // Slice 25 has a weak red signal below the old TPH2 threshold of 8.
      const channels = [['TH', 1, 31], ['TPH2', 0, n === 25 ? 7 : 38], ['Hoechst', 2, 65]];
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
  if (master === 'remote') {
    const sync = await fs.readFile(require.resolve('../lib/project-sync.js'), 'utf8');
    await page.route(url => url.origin === baseURL && url.pathname === '/lib/project-sync.js', route => route.fulfill({
      contentType:'application/javascript', body:sync + '\n;(' + mockRemoteIF.toString() + ')();'
    }));
  }
  await page.goto(baseURL + (master ? '/index.html' : '/stack3d/index.html') + '?series=mouse_tissue_1set');
  if (master) await page.locator('#open-immuno3d').waitFor();
  else await page.waitForFunction(count => window.__stack3dReady && window.Atlas3D?.sections.length === count, numbers.length);
  // Only record the reads triggered by opening the IF workspace.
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

async function openIF(page, button = '#if3d-open') {
  await page.locator(button).click();
  await page.locator('#if3d').waitFor();
  await page.waitForFunction(() => /2\s*切片/.test(document.querySelector('#if3d-status')?.textContent) &&
    document.querySelectorAll('#if3d-slice option').length === 2);
  assert.deepEqual(await page.locator('#if3d-slice option').evaluateAll(nodes => nodes.map(o => o.value)), ['25', '28']);
  assert.equal(await page.locator('#if3d-mode').inputValue(), 'overview');
  assert.equal(await page.locator('#if3d-toggle-mip').textContent(), '局所MIPを開く');
  assert.equal(await page.locator('#if3d-mip').count(), 0);
}

async function setNumber(page, id, value) {
  await page.locator('#if3d-' + id).evaluate((control, value) => {
    control.value = String(value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

test('IF 3D loads valid native channels only, keeps TIFF and points available and preserves every MSI project',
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
    await page.locator('#if3d-mode').selectOption('planes');
    assert.equal(await page.locator('#if3d-G').isChecked(), true);
    await page.locator('#if3d-slice').selectOption('28');
    await page.locator('#if3d-R').uncheck();
    await page.locator('#if3d-B').uncheck();
    await page.waitForFunction(() => {
      const c = document.querySelector('#if3d-preview'), ctx = c.getContext('2d');
      const [r, g, b] = ctx.getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
      return g > r + 20 && g > b + 20;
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

test('IF preview preserves weak TPH2 signal even after importing legacy display cutoffs',
  { timeout: 60000 }, async t => {
    const { page, original, errors } = await setup(t, [25, 28]);
    await openIF(page);
    assert.equal(await page.locator('#if3d [id$="-low"], #if3d [id$="-threshold"]').count(), 0);
    await page.locator('#if3d-mode').selectOption('planes');
    await page.locator('#if3d-slice').selectOption('25');
    await page.locator('#if3d-R').check();
    await page.locator('#if3d-G').uncheck();
    const redAtCenter = () => page.locator('#if3d-preview').evaluate(c =>
      c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data[0]);
    const waitForRed = high => page.waitForFunction(h =>
      document.querySelector('#if3d-legend').textContent === 'TPH2 0–' + h, high);
    await waitForRed(255);
    assert.equal(await redAtCenter(), 7);
    await page.locator('#if3d-reset').click();
    await waitForRed(40);
    const faint = await redAtCenter();
    assert.ok(faint > 30 && faint < 80);
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.locator('#if3d-export').click()
    ]);
    const saved = JSON.parse(await fs.readFile(await download.path(), 'utf8'));
    assert.equal(saved.version, 3);
    assert.deepEqual(saved.channels, {
      G: { enabled: false, high: 36, opacity: 1 }, R: { enabled: true, high: 40, opacity: 1 }, B: { enabled: false, high: 72, opacity: 1 }
    });
    await setNumber(page, 'R-high', 20);
    await waitForRed(20);
    assert.ok(await redAtCenter() > faint + 20);

    saved.version = 1;
    for (const c of Object.values(saved.channels)) Object.assign(c, { low: 10, threshold: 15 });
    await page.locator('#if3d-file').setInputFiles({
      name: 'legacy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved))
    });
    await waitForRed(40);
    assert.equal(await redAtCenter(), faint);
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

test('Master opens IF 3D directly without reading MSI rasters, held sections, or mixed channels',
  { timeout: 60000 }, async t => {
    const { page, original, errors } = await setup(t, [27, 26, 29, 25, 28], true);
    const masterUrl = page.url();
    await openIF(page, '#open-immuno3d');
    await page.locator('#if3d-canvas').waitFor();
    const expected = original.filter(p => [25, 28].includes(p.atlas.sectionNumber))
      .flatMap(p => Object.values(p.images).map(image => image.blobId));
    assert.deepEqual(new Set(await page.evaluate(() => window.ifBlobReads)), new Set(expected));
    await page.locator('#if3d-close').click();
    await page.locator('#if3d').waitFor({ state: 'hidden' });
    assert.equal(page.url(), masterUrl);
    assert.deepEqual(await page.evaluate(() => ProjectStorage.listProjects()), original);
    assert.deepEqual(errors, []);
  });

test('Master requests only the two eligible remote IF projects as temporary, revision-guarded reads',
  { timeout: 60000 }, async t => {
    const { page, original, errors } = await setup(t, [25, 26, 27, 28, 29], 'remote');
    assert.deepEqual(await page.evaluate(() => window.ifTemporary), []);
    await openIF(page, '#open-immuno3d');
    const requested = await page.evaluate(() => window.ifTemporary);
    assert.deepEqual(requested, ['remote-stack-if-25', 'remote-stack-if-28'].map(id => ({
      id, expected:id, requireAbsent:true, present:false
    })));
    await page.locator('#if3d-close').click();
    await page.locator('#if3d').waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => ProjectStorage.listProjects()), original);
    assert.deepEqual(errors, []);
  });

test('3D measures native TIFF pixels, compares independent ROIs, and reopens drawings only on the same slice',
  { timeout: 90000 }, async t => {
    const { page, original, errors } = await setup(t, [25,26,27,28]);
    const el = id => page.locator('#if3d-' + id);
    const click = id => el(id).click();
    const select = async n => {
      await el('slice').selectOption(String(n));
      await page.waitForFunction(() => !document.querySelector('#if3d-inspect').disabled);
    };
    await openIF(page);
    await el('mode').selectOption('planes');
    await select(25);
    await click('single');
    await select(28);
    assert.match(await el('status').textContent(), /表示 1枚/);
    assert.equal(await el('visible').isChecked(), true);
    await el('from').selectOption('25');
    await click('range');
    assert.match(await el('status').textContent(), /表示 2枚/);
    await select(25);
    await setNumber(page, 'G-opacity', 0);
    await setNumber(page, 'G-high', 12);
    await el('preview').hover();
    assert.match(await el('values').textContent(), /TH 31.*TPH2 7.*Hoechst 65/);
    await click('inspect');
    await click('detail-new');
    await el('detail-name').fill('test polygon');
    const canvas = el('detail-canvas'), {width,height} = await canvas.boundingBox();
    for (const [x,y] of [[-20,-20],[20,-20],[20,20],[-20,20]])
      await canvas.click({position:{ x:width/2+x,y:height/2+y }});
    await click('detail-done');
    assert.match(await el('detail-stats').innerText(), /平均\s+31\s+7\s+65/);
    await click('detail-close');
    assert.match(await el('roi-info').textContent(), /未保存/);
    await click('msi');
    assert.match(await page.locator('#ifcompare-if-summary').textContent(), /TPH2 7/);
    await page.locator('#ifcompare-msi-roi').selectOption('0');
    await page.locator('#ifcompare-molecule').selectOption('0');
    await page.waitForFunction(() => document.querySelector('#ifcompare-msi-summary').textContent.includes('平均 33.625'));
    await page.locator('#ifcompare-close').click();
    const [roi] = await Promise.all([page.waitForEvent('download'), click('roi-save')]);
    const roiFile = {name:roi.suggestedFilename(),mimeType:'application/json',buffer:await fs.readFile(await roi.path())};
    assert.equal(JSON.parse(roiFile.buffer).rois[0].name, 'test polygon');
    const [pixels] = await Promise.all([page.waitForEvent('download'),click('pixels')]);
    const csv = require('node:zlib').gunzipSync(await fs.readFile(await pixels.path())).toString().trim().split('\r\n');
    assert.equal(csv.length, 512*384+1);
    assert.equal(csv[1], '25,0,0,0,0,0');
    assert.equal(csv[192*512+256+1], '25,256,192,31,7,65');
    await click('close');
    await openIF(page);
    await select(28);
    await el('roi-file').setInputFiles(roiFile);
    await el('alert').waitFor({ state:'visible' });
    assert.match(await el('alert').textContent(), /切片番号/);
    assert.match(await el('roi-info').textContent(), /追加 0件/);
    await select(25);
    await el('roi-file').setInputFiles(roiFile);
    await page.waitForFunction(() => document.querySelector('#if3d-roi-info').textContent.includes('追加 1件'));
    await click('stats');
    await page.locator('#ifstats-region').selectOption('0');
    assert.equal(await page.locator('#ifstats tbody tr').count(),3);
    assert.match(await page.locator('#ifstats tbody tr[data-color=R]').innerText(), /TPH2\s+\d+\s+7\s+7\s+0/);
    await page.locator('#ifstats-close').click();
    await click('close');
    assert.deepEqual(await page.evaluate(() => ProjectStorage.listProjects()), original);
    assert.deepEqual(errors, []);
  });

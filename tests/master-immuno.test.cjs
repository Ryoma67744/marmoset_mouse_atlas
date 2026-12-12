'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startBrowserHarness } = require('./browser-harness.cjs');

// Two decodable 2 × 1 PNGs. Distinct bytes let us verify identity even with equal names.
const red = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP8z8DAwMAAAAYIAQHLR3Z1AAAAAElFTkSuQmCC';
const blue = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNkYPjPwMAAAAQKAQHOAd3hAAAAAElFTkSuQmCC';
const png = (name, data = red) => ({ name, mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });

async function master(t, legacyIds = []) {
  const h = await startBrowserHarness();
  t.after(() => h.close());
  const { page, context, baseURL } = h;
  await context.route(/\/lib\/cloud-config\.js(?:\?.*)?$/, route => route.fulfill({
    contentType: 'application/javascript', body: 'window.CLOUD_CONFIG = {};'
  }));
  if (legacyIds.length) {
    await page.goto(baseURL + '/__test_seed');
    await page.evaluate(async ({ ids, data }) => {
      for (const [index, id] of ids.entries()) {
        const bytes = Uint8Array.from(atob(data[index]), c => c.charCodeAt(0));
        const blob = new Blob([bytes], { type: 'image/png' });
        const blobId = await ProjectStorage.putBlob({ blob, filename: 'scan.png', mime: blob.type });
        const raster = await ProjectStorage.putValueRaster(new Float32Array([2, 3]));
        await ProjectStorage.putProject({
          id, displayName: 'Section ' + id, grid: { W: 2, H: 1 },
          images: { IMMUNO: { blobId, filename: 'scan.png', mime: blob.type } },
          molecules: [{ key: 'MSI_' + id, name: id, blobId: raster }],
          world_coords: { T_he_to_msi: [[1,0,3],[0,1,4],[0,0,1]] }, roi: { roi_names: { a: 'saved ROI' } },
        });
      }
    }, { ids: legacyIds, data: [red, blue] });
  }
  await page.goto(baseURL + '/');
  await page.waitForFunction(count => document.querySelectorAll('#project-list .sel').length === count &&
    !document.querySelector('#project-list').textContent.includes('読み込み中'), legacyIds.length);
  return h;
}

async function snapshot(page) {
  return page.evaluate(async () => {
    const projects = await ProjectStorage.listProjects();
    if (projects.length !== 1) throw new Error('Expected a single project, got ' + projects.length);
    const p = projects[0];
    const stains = await Promise.all(ImmunoImages.entries(p).map(async entry => {
      const blobId = p.images[entry.key].blobId;
      const { blob } = await ProjectStorage.getBlob(blobId);
      return { ...entry, blobId, data: btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer()))) };
    }));
    return { stains, molecules: p.molecules, world: p.world_coords, roi: p.roi };
  });
}

test('Master accumulates dropped and selected stains, honoring labels and duplicate filenames', { timeout: 60000 }, async t => {
  const { page, errors } = await master(t);
  // Only the instrument parser is stubbed. Use the real grouping, registration and IndexedDB code.
  await page.evaluate(() => {
    ImzML.parsePair = async () => ({ W: 2, H: 1, values: new Float32Array([2, 3]), umPerPx: {}, warnings: [] });
  });
  await page.setInputFiles('#msi-input', ['imzML', 'ibd'].map(ext =>
    ({ name: 'NE_Cor_1_10.' + ext, mimeType: 'application/octet-stream', buffer: Buffer.from('synthetic') })));
  assert.equal(await page.locator('#immuno-input').evaluate(input => input.multiple), true);
  await page.locator('#immuno-drop').evaluate((zone, files) => {
    const dataTransfer = new DataTransfer();
    for (const encoded of files) {
      const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
      dataTransfer.items.add(new File([bytes], 'scan.png', { type: 'image/png' }));
    }
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  }, [red, blue]);
  const inputs = page.locator('#immuno-summary input');
  assert.equal(await inputs.count(), 2);
  await inputs.first().fill('TH');
  await page.setInputFiles('#immuno-input', [png('Iba1.png'), png('GFAP.png'), png('omit.png')]);
  await page.locator('#immuno-summary [data-act="remove"]').last().click();
  await page.locator('#immuno-summary [data-act="img-up"]').last().click();
  assert.equal(await inputs.count(), 4);
  assert.equal(await inputs.first().inputValue(), 'TH');
  await page.click('#register-btn');
  await page.locator('#project-list [data-act="contents"]').waitFor();
  const { stains } = await snapshot(page);
  assert.equal(stains.length, 4);
  assert.equal(stains[0].label, 'TH');
  assert.deepEqual(stains.slice(2).map(s => s.label), ['GFAP', 'Iba1']);
  assert.deepEqual(stains.slice(0, 2).map(s => [s.filename, s.data]), [['scan.png', red], ['scan.png', blue]]);
  assert.equal(await inputs.count(), 0);
  assert.deepEqual(errors, []);
});

test('Master edits individual references without losing legacy data or partially saving bad batches', { timeout: 60000 }, async t => {
  const { page, errors } = await master(t, ['DA']);
  const before = await snapshot(page);
  await page.click('#project-list [data-act="contents"]');
  const rows = page.locator('#contents-immuno [data-slot]');
  const ready = () => page.locator('#contents-close:enabled').waitFor();
  await ready();
  assert.equal(await rows.count(), 1);
  await page.evaluate(() => {
    const original = ProjectStorage.putBlob;
    window.stagedBlobs = [];
    ProjectStorage.putBlob = async function(record) {
      const id = await original.call(this, record);
      window.stagedBlobs.push(id);
      return id;
    };
  });
  await page.setInputFiles('#contents-immuno-input', [
    png('first.png'), { name: 'bad.tif', mimeType: 'image/tiff', buffer: Buffer.from('invalid') }
  ]);
  await ready();
  assert.match(await page.locator('#contents-status').textContent(), /bad\.tif/);
  assert.deepEqual(await snapshot(page), before);
  // A concurrent revision must also abort the whole batch without overwriting the other editor.
  await page.evaluate(() => ProjectStorage.patchProjectFields('DA', { displayName: 'Concurrent edit' }));
  await page.setInputFiles('#contents-immuno-input', [png('stale.png')]);
  await ready();
  assert.equal(await page.evaluate(async () => (await ProjectStorage.getProject('DA')).displayName), 'Concurrent edit');
  assert.deepEqual(await snapshot(page), before);
  assert.equal(await page.evaluate(async () => {
    const blobs = await Promise.all(window.stagedBlobs.map(id => ProjectStorage.getBlob(id)));
    return blobs.some(Boolean);
  }), false, 'a failed batch must not leak staged images');
  assert.equal(await rows.count(), 1);
  const [add] = await Promise.all([page.waitForEvent('filechooser'), page.click('#contents-add-immuno')]);
  assert.equal(add.isMultiple(), true);
  await add.setFiles([png('TH.png'), png('GFAP.png', blue)]);
  await ready();
  assert.equal(await rows.count(), 3);
  const added = await snapshot(page);
  assert.equal(added.stains[0].blobId, before.stains[0].blobId);
  const second = rows.nth(1);
  page.once('dialog', d => d.accept('TH-positive'));
  await second.locator('[data-act="img-rename"]').click();
  await ready();
  await second.locator('[data-act="img-up"]').click();
  await ready();
  const first = rows.first();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), first.locator('[data-act="img-set"]').click()]);
  page.once('dialog', d => d.accept());
  await chooser.setFiles(png('another.png', blue));
  await ready();
  const edited = await snapshot(page);
  assert.equal(edited.stains[0].key, added.stains[1].key);
  assert.equal(edited.stains[0].label, 'TH-positive');
  assert.equal(edited.stains[0].data, blue);
  assert.notEqual(edited.stains[0].blobId, added.stains[1].blobId);
  assert.equal(await page.evaluate(async id => !!await ProjectStorage.getBlob(id), added.stains[1].blobId), false);
  page.once('dialog', d => d.accept());
  await second.locator('[data-act="img-del"]').click();
  await ready();
  await page.reload();
  await page.click('#project-list [data-act="contents"]');
  await ready();
  assert.equal(await rows.count(), 2);
  const after = await snapshot(page);
  assert.deepEqual(after.stains.map(s => s.label), ['TH-positive', 'GFAP']);
  assert.equal(after.stains[1].blobId, added.stains[2].blobId);
  assert.deepEqual(after.molecules, before.molecules);
  assert.deepEqual(after.roi, before.roi);
  assert.deepEqual(after.world, before.world);
  assert.deepEqual(errors, []);
});

test('Master keeps both original stains when merging two legacy IMMUNO slots', { timeout: 60000 }, async t => {
  const { page, errors } = await master(t, ['DA', 'NE']);
  for (const id of ['DA', 'NE']) await page.locator('#project-list .sel[value="' + id + '"]').check();
  page.on('dialog', d => d.type() === 'prompt' ? d.dismiss() : d.accept());
  await page.click('#bulk-merge');
  await page.waitForFunction(() => document.querySelectorAll('#project-list .sel').length === 1);
  const { stains, molecules } = await snapshot(page);
  assert.deepEqual(stains.map(s => s.data).sort(), [red, blue].sort());
  assert.equal(new Set(stains.map(s => s.key)).size, 2);
  assert.equal(new Set(stains.map(s => s.label)).size, 2);
  assert.equal(molecules.length, 2);
  assert.deepEqual(errors, []);
});

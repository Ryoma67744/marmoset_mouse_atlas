'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startBrowserHarness, seedViewerProject } = require('./browser-harness.cjs');

async function openReferences(h, definitions) {
  const id = await seedViewerProject(h.page, h.baseURL);
  await h.page.evaluate(async ({ id, definitions }) => {
    const p = await ProjectStorage.getProject(id);
    for (const [key, label, order, width] of definitions) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = 240;
      const context = canvas.getContext('2d');
      context.fillStyle = 'rgb(' + (width % 256) + ',0,0)';
      context.fillRect(0, 0, width, 240);
      const filename = 'section.png', mime = 'image/png';
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const blobId = width ? await ProjectStorage.putBlob({ blob, filename, mime }) : 'missing-test-image';
      p.images[key] = { blobId, filename, mime, ...(label ? { label, order } : {}) };
    }
    await ProjectStorage.putProject(p);
  }, { id, definitions });
  await h.page.goto(h.baseURL + '/viewer/index.html?project=' + id);
  await h.page.waitForFunction(() => document.querySelector('#graph-select-1 option') &&
    [...document.querySelectorAll('#thumbnail-container [role="button"]')].every(img => img.naturalWidth > 0));
}

async function checkReference(page, key, label, width) {
  await page.waitForFunction(width => document.querySelector('#atlas-image').naturalWidth === width, width);
  assert.equal(await page.locator('#ref-caption').textContent(), label);
  assert.equal(await page.locator('#atlas-image').getAttribute('alt'), label);
  assert.equal(await page.locator('.thumbnail.ref-active').getAttribute('data-key'), key);
  assert.equal(await page.locator('.thumbnail[aria-pressed="true"]').getAttribute('data-key'), key);
}

test('Atlas and ordered immunostains switch only the reference pane and use bounded thumbnails', async () => {
  const h = await startBrowserHarness();
  try {
    const { page } = h;
    await openReferences(h, [
      ['IMMUNO', 'TH', 1, 620], ['IMMUNO_gfap', 'GFAP <green>', 0, 650],
      ['ATLAS', null, null, 660], ['IMMUNO_duplicate', 'TH', 2, 710],
      ...Array.from({ length: 10 }, (_, i) => ['IMMUNO_extra_' + i, 'stain ' + i, 3 + i, 750 + i]),
    ]);
    await checkReference(page, 'ATLAS', 'Atlas', 660);
    const thumbs = page.locator('#thumbnail-container .thumbnail[role="button"]');
    const labels = await thumbs.evaluateAll(images => images.map(img => img.alt));
    assert.equal(labels.length, 14);
    assert.deepEqual(labels.slice(0, 4), ['Atlas', 'GFAP <green>', 'TH', 'TH (2)']);
    assert.ok(await thumbs.evaluateAll(images => images.every(img => img.naturalWidth <= 320)));
    assert.ok(await page.locator('#thumbnail-container').evaluate(el => el.scrollWidth > el.clientWidth));
    const layers = () => page.evaluate(() => ({
      options: [...document.querySelectorAll('.layer-check, #graph-select-1 option')].map(el => el.value),
      checked: checkedLayerKeys(), settings: Object.keys(imageSettings), alignment: heLayerKeys(),
    }));
    const before = await layers();
    assert.equal(before.alignment.length, 0);
    assert.ok(before.options.length > 0);
    assert.ok([...before.options, ...before.settings].every(key => key.startsWith('MSI_')));
    await thumbs.nth(1).click();
    await checkReference(page, 'IMMUNO_gfap', 'GFAP <green>', 650);
    await thumbs.nth(3).press('Enter');
    await checkReference(page, 'IMMUNO_duplicate', 'TH (2)', 710);
    // Rapid switching must not allow a slower previous selection to repaint the pane.
    await page.evaluate(() => Promise.all([setActiveImage('IMMUNO'), setActiveImage('IMMUNO_extra_9')]));
    await checkReference(page, 'IMMUNO_extra_9', 'stain 9', 759);
    assert.deepEqual(await layers(), before);
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('legacy immunostain with no label stays readable and a missing first file falls back to the next stain', async () => {
  const h = await startBrowserHarness();
  try {
    await openReferences(h, [['IMMUNO', null, null, 550]]);
    await checkReference(h.page, 'IMMUNO', '免疫染色', 550);
    await openReferences(h, [['IMMUNO_missing', 'absent', 0, 0], ['IMMUNO_only', 'Iba1', 1, 580]]);
    await checkReference(h.page, 'IMMUNO_only', 'Iba1', 580);
    assert.equal(await h.page.locator('.thumbnail[role="button"]').count(), 1);
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startBrowserHarness } = require('./browser-harness.cjs');

async function setup(t) {
  const h = await startBrowserHarness();
  t.after(() => h.close());
  const { baseURL, page } = h;
  await page.goto(baseURL + '/__test_seed');
  for (const sheet of ['styles', 'roi-polygon']) await page.addStyleTag({ url: baseURL + '/comparison/' + sheet + '.css' });
  await page.addScriptTag({ url: baseURL + '/comparison/roi-polygon.js' });
  await page.evaluate(() => {
    document.body.innerHTML = '<main id="marmoset-st-mock"><div id="toolbar"></div>' +
      '<div class="mx-surface mx-st-surface"><canvas id="base"></canvas></div></main>';
    const canvas = document.getElementById('base'), container = document.getElementById('toolbar');
    canvas._roiTransform = { ox: 30, oy: 25, minX: 35, maxY: 102, scale: 50 };
    const section = {
      x: Array.from({length: 25}, (_, i) => 35 + i % 5),
      y: Array.from({length: 25}, (_, i) => 98 + Math.floor(i / 5))
    };
    window.changes = [];
    window.editor = RoiPolygon.mount({ container, canvas, section, onChange(items, id) {
      window.changes.push({ items, id, bins: RoiPolygon.indices(section, items, id ? [id] : []) });
    } });
  });
  return { ...h, field: key => page.locator('[data-rp="' + key + '"]'), overlay: page.locator('.rp-ink') };
}

test('create, edit with undo, duplicate, cancel and delete free ST ROIs with native coordinates', async t => {
  const { page, field, overlay, errors } = await setup(t);
  await field('new').click();
  await field('name').fill('V1 追加');
  const click = (x, y) => overlay.click({ position: { x, y } });
  await click(30, 25);
  await click(130, 25);
  assert.equal(await field('save').isDisabled(), true);
  await click(130, 125);
  await click(30, 125);
  await page.waitForFunction(() => document.querySelector('[data-rp="count"]').textContent.includes('9 bin'));
  await field('save').click();
  const first = await page.evaluate(() => window.changes[0]);
  assert.equal(first.items[0].name, 'V1 追加');
  assert.deepEqual(first.items[0].points, [[35,102], [37,102], [37,100], [35,100]]);
  assert.deepEqual(first.bins, [10,11,12,15,16,17,20,21,22]);
  await field('edit').click();
  const rect = await overlay.boundingBox();
  await page.mouse.move(rect.x + 130, rect.y + 125);
  await page.mouse.down();
  await page.mouse.move(rect.x + 180, rect.y + 125, { steps: 3 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('[data-rp="count"]').textContent.includes('10 bin'));
  await field('undo').click();
  await field('name').fill('境界');
  await field('save').click();
  const edited = await page.evaluate(() => window.changes[1]);
  assert.equal(edited.id, first.id);
  assert.deepEqual(edited.bins, first.bins);
  assert.equal(edited.items[0].name, '境界');
  await field('copy').click();
  await field('save').click();
  const copied = await page.evaluate(() => window.changes[2]);
  assert.notEqual(copied.id, edited.id);
  assert.deepEqual(copied.bins, edited.bins);
  await field('edit').click();
  await field('drop').click();
  await field('cancel').click();
  assert.equal(await page.evaluate(() => window.changes.length), 3);
  page.once('dialog', dialog => dialog.accept());
  await field('remove').click();
  const deleted = await page.evaluate(() => window.changes[3]);
  assert.deepEqual(deleted.items, edited.items);
  assert.equal(deleted.id, '');
  await field('edit').click();
  await page.evaluate(() => window.editor.destroy());
  assert.equal(await overlay.count(), 0);
  assert.deepEqual(errors, []);
});

test('keyboard input, self-intersection feedback and escape work in a compact layout', async t => {
  const { page, field, overlay, errors } = await setup(t);
  await page.setViewportSize({ width: 365, height: 750 });
  await field('new').click();
  for (const key of ['Space','ArrowRight','ArrowDown','Space','ArrowLeft','Space','ArrowUp','ArrowRight','Space']) {
    await overlay.press(key);
  }
  await page.waitForFunction(() => document.querySelector('[data-rp="count"]').textContent.includes('交差'));
  assert.equal(await field('save').isDisabled(), true);
  await overlay.press('Control+z');
  await overlay.press('Enter');
  assert.equal(await page.evaluate(() => window.changes[0].bins.length), 3);
  await field('edit').click();
  await overlay.press('Escape');
  assert.equal(await page.evaluate(() => window.changes.length), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
});

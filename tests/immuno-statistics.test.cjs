'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { startBrowserHarness } = require('./browser-harness.cjs');

test('native statistics dialog filters the plot but exports every visible slice and stain', async t => {
  const { page, baseURL, errors, close } = await startBrowserHarness();
  t.after(close);
  await page.goto(baseURL + '/__test_seed');
  for (const file of ['lib/immuno-quant.js','lib/immuno-native.js','stack3d/immuno-statistics.js'])
    await page.addScriptTag({ url: baseURL + '/' + file });
  await page.addStyleTag({ url: baseURL + '/stack3d/immuno-statistics.css' });
  await page.evaluate(() => {
    const parts = ['G','R','B'].map(color => ({ color, filename: color + '.tif' }));
    const slices = [25,28].map(n => {
      const source = { width:2, height:2, sha256:String(n).repeat(32) };
      const frame = { width:2, height:2, values:Uint8Array.from([0,6,8,10]) };
      const data = { parts, source, frames:{ G:frame, R:frame, B:frame } };
      const slice = { n, source, analysis:ImmunoStatistics.analyze(data,{}) };
      const roi = { id:'roi1', name:'test <b>ROI</b>', source, points:[[0,0],[2,0],[2,1],[0,1]] };
      ImmunoStatistics.setRois(slice, data, [roi]);
      slice.draftRoiIds = new Set([roi.id]);
      return slice;
    });
    window.controller = new AbortController();
    window.compare = () => ImmunoStatistics.open({ slices, selectedN:25, signal:controller.signal });
    compare();
  });
  const dialog = page.locator('#ifstats');
  assert.ok(await page.locator('#ifstats-xlsx').isDisabled());
  assert.equal(await dialog.locator('tbody tr').count(), 6);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  await page.addScriptTag({ path: require.resolve('xlsx/dist/xlsx.full.min.js') });
  await page.evaluate(() => { compare(); });
  await page.selectOption('#ifstats-color','R');
  await page.selectOption('#ifstats-region','0');
  assert.equal(await dialog.locator('tbody tr').count(), 2);
  assert.equal(await dialog.locator('tr.selected td').nth(5).textContent(), '3');
  assert.equal(await dialog.locator('tbody b').count(), 0);
  assert.equal(await dialog.locator('.ifstats-box .median').count(), 2);
  for (const format of ['csv', 'xlsx']) {
    const download = page.waitForEvent('download');
    await page.click('#ifstats-' + format);
    const file = await fs.readFile(await (await download).path());
    if (format === 'csv') {
      assert.equal(file.toString().trim().split('\r\n').length, 13);
      assert.match(file.toString(), /3d_session/);
    } else {
      const book = require('xlsx').read(file, { type:'buffer' });
      assert.equal(book.Sheets['原画素の統計'].J13.v, 3);
      assert.equal(book.Sheets['ROI頂点'].A9.v, 28);
    }
  }
  await page.evaluate(() => controller.abort());
  await dialog.waitFor({state:'detached'});
  assert.deepEqual(errors, []);
});

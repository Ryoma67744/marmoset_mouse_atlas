'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startBrowserHarness } = require('./browser-harness.cjs');

// Exercise the actual temporary importer, reference loader and image display.
// The initial cache error and the cloud are simulated; all writes are forbidden.
async function setup(t) {
  const h = await startBrowserHarness();
  t.after(() => h.close());
  const { context } = h;
  await context.route('**/jszip.min.js', route => route.fulfill({
    contentType: 'application/javascript', path: require.resolve('jszip/dist/jszip.min.js')
  }));
  await context.route(/\/lib\/cloud-config\.js(?:\?.*)?$/, route => route.fulfill({
    contentType: 'application/javascript', body: 'window.CLOUD_CONFIG = {};'
  }));
  const sync = await fs.readFile(path.join(__dirname, '../lib/project-sync.js'), 'utf8');
  await context.route(/\/lib\/project-sync\.js(?:\?.*)?$/, route => route.fulfill({
    contentType: 'application/javascript', body: sync + `
    (() => {
      const mode = new URLSearchParams(location.search).get('test');
      let loggedIn = mode !== 'signed-out', listener;
      window.eventsSeen = [];
      const refuse = () => { eventsSeen.push('write'); throw Error('No persistence permitted'); };
      Cloud.configured = () => true;
      Cloud.signedIn = () => loggedIn;
      Cloud.subscribeSessionChanges = callback => { listener = callback; return () => { listener = null; }; };
      window.logout = () => { loggedIn = false; listener?.({ signedIn: false }); };
      Cloud.uploadBundle = Cloud.patchRowIfUnchanged = Cloud.insertRowIfAbsent = refuse;
      ProjectStorage.putBlob = ProjectStorage.putProject = ProjectStorage.commitImportedProject = refuse;
      ProjectStorage.listFolders = async () => [];
      ProjectStorage.getProject = async id => mode === 'edited' ? { id, cloudPending: true } : null;
      ProjectSync.ensureLocal = async () => {
        eventsSeen.push('cache');
        if (mode === 'network') throw new Error('network unavailable');
        throw new DOMException('browser full', 'QuotaExceededError');
      };
      Cloud.getProject = async id => ({
        id, display_name: 'Sample <b>1</b>', bundle_rev: 1, bundle_path: id + '/test.zip',
        updated_at: '2026-01-01T00:00:00Z', state: { atlas: { seriesId: 'test-series' } }
      });
      Cloud.downloadBundle = async () => {
        eventsSeen.push('temporary');
        const zip = new JSZip(), images = {};
        for (const [order, label] of ['Overlay', 'TH', 'TPH2', 'Hoechst'].entries()) {
          const canvas = document.createElement('canvas');
          canvas.width = 800 + order; canvas.height = 400;
          const filename = label + '.png', path = 'Immuno/' + filename;
          zip.file(path, canvas.toDataURL().split(',')[1], { base64: true });
          images[order ? 'IMMUNO_' + order : 'IMMUNO'] = { label, order, filename, path, mime: 'image/png' };
        }
        zip.file('test.csv', 'x,y,DA\\n1,1,2\\n');
        zip.file('test.json', JSON.stringify({
          format: ZipIO.FORMAT, version: 1, images, grid: { W: 1, H: 1 },
          molecules: [{ key: 'MSI_DA', name: 'DA' }], data: { path: 'test.csv' }
        }));
        return zip.generateAsync({ type: 'blob' });
      };
    })();`
  }));
  return h;
}

test('quota fallback isolates editing, switches original stains, supports zoom and clears on logout',
  { timeout: 60000 }, async t => {
    const { page, baseURL, errors } = await setup(t);
    await page.goto(baseURL + '/viewer/index.html?project=test');
    const image = page.locator('#temporary-frame img');
    await image.waitFor();
    assert.match(await page.locator('#temporary-note').textContent(), /保存容量.*一時/);
    assert.equal(await page.locator('#cloud-save, #roi-draw-undo, #import-zip').count(), 0);
    assert.equal(await page.locator('#temporary-title b').count(), 0);
    assert.equal(await page.locator('#temporary-back').getAttribute('href'), '../index.html?series=test-series');
    assert.deepEqual(await page.locator('#temporary-stains button').allTextContents(), ['Overlay','TH','TPH2','Hoechst']);
    for (const [i, label] of ['Overlay','TH','TPH2','Hoechst'].entries()) {
      await page.locator('#temporary-stains button').nth(i).click();
      await page.waitForFunction(w => document.querySelector('#temporary-frame img')?.naturalWidth === w, 800 + i);
      assert.equal(await image.getAttribute('alt'), label);
    }
    await page.selectOption('#temporary-zoom', '4');
    assert.equal(await image.evaluate(img => img.clientWidth), 803 * 4);
    assert.ok(await page.locator('#temporary-frame').evaluate(el => el.scrollWidth > el.clientWidth));
    await page.evaluate(() => window.logout());
    assert.equal(await page.locator('#temporary-stains button, #temporary-frame img').count(), 0);
    assert.doesNotMatch(await page.locator('body').textContent(), /Sample/);
    assert.deepEqual(await page.evaluate(() => eventsSeen), ['cache', 'temporary']);
    assert.deepEqual(errors, []);
  });

test('Master quota links skip the failed cache attempt and respect login and local changes',
  { timeout: 60000 }, async t => {
    const { page, baseURL } = await setup(t);
    const url = baseURL + '/viewer/index.html?project=test&preview=quota';
    await page.goto(url);
    await page.locator('#temporary-frame img').waitFor();
    assert.deepEqual(await page.evaluate(() => eventsSeen), ['temporary']);
    for (const mode of ['signed-out', 'edited', 'network']) {
      await page.goto((mode === 'network' ? url.split('&preview')[0] : url) + '&test=' + mode);
      await page.waitForFunction(() => document.getElementById('image-viewer')?.textContent.includes('データの読み込みに失敗'));
      assert.equal(await page.locator('#temporary-viewer').count(), 0);
      assert.deepEqual(await page.evaluate(() => eventsSeen), mode === 'network' ? ['cache'] : []);
    }
  });

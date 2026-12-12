'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const JSZip = require('jszip');
const { startBrowserHarness } = require('./browser-harness.cjs');

test('Master keeps each restoration ZIP as a Blob and reports skipped images in the index',
  { timeout: 60000 }, async t => {
    const h = await startBrowserHarness();
    t.after(() => h.close());
    const { page, context, baseURL } = h;
    await context.route(/\/lib\/cloud-config\.js(?:\?.*)?$/, route => route.fulfill({
      contentType: 'application/javascript', body: 'window.CLOUD_CONFIG = {};'
    }));
    await context.route('**/jszip.min.js', route => route.fulfill({
      contentType: 'application/javascript', path: require.resolve('jszip/dist/jszip.min.js')
    }));
    await page.goto(baseURL + '/__test_seed');
    await page.evaluate(async () => {
      for (const id of ['a', 'b', 'c']) {
        const raster = await ProjectStorage.putValueRaster(new Float32Array([1, 2]));
        const images = {};
        for (const label of ['Overlay', 'TH', 'TPH2', 'Hoechst']) {
          const filename = label + '.tif';
          const blobId = id === 'b' && label === 'TPH2' ? 'missing' :
            await ProjectStorage.putBlob({ blob: new Blob([id + '/' + label]), mime: 'image/tiff', filename });
          ImmunoImages.append({ images }, { filename, blobId, label });
        }
        await ProjectStorage.putProject({
          id, displayName: 'Section', images, grid: { W: 2, H: 1 },
          molecules: [{ key: 'MSI_DA', name: 'DA', blobId: raster }]
        });
      }
    });
    await page.goto(baseURL + '/');
    await page.waitForFunction(() => document.querySelectorAll('#project-list .sel').length === 3);
    await page.evaluate(() => {
      const originals = new Set(), exportProject = ZipIO.exportProject, storeZip = OfflineWorkspace.storeZip;
      ZipIO.exportProject = async (...args) => {
        const blob = await exportProject(...args);
        originals.add(blob);
        return blob;
      };
      window.OfflineWorkspace = { ...OfflineWorkspace, storeZip(entries, options) {
        window.reused = entries.filter(e => originals.has(e.blob)).length;
        return storeZip(entries, options);
      } };
    });
    page.once('dialog', dialog => dialog.accept());
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.click('#restore-export-all')
    ]);
    assert.equal(await page.evaluate(() => window.reused), 2);
    assert.match(download.suggestedFilename(), /_PARTIAL\.zip$/);
    const outer = await JSZip.loadAsync(await fs.readFile(await download.path()), { checkCRC32: true });
    const index = JSON.parse(await outer.file('_Restore_Export_Index.json').async('string'));
    assert.equal(index.status, 'PARTIAL');
    assert.equal(index.requestedCount, 3);
    assert.deepEqual(index.records.map(r => r.status), ['success', 'error', 'success']);
    assert.match(index.records[1].error, /TPH2\.tif/);
    assert.match(await outer.file('README.txt').async('string'), /成功 2 件 \/ 未出力 1 件/);
    for (const record of index.records.filter(r => r.status === 'success')) {
      const bytes = await outer.file(record.archivePath).async('uint8array');
      const inner = await JSZip.loadAsync(bytes, { checkCRC32: true });
      for (const label of ['Overlay', 'TH', 'TPH2', 'Hoechst']) {
        assert.equal(await inner.file('Immuno/' + label + '.tif').async('string'), record.projectId + '/' + label);
      }
    }
    assert.deepEqual(h.errors, []);
  });

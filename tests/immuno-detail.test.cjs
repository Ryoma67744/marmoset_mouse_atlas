'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startBrowserHarness } = require('./browser-harness.cjs');

test('IF detail preserves TIFF colour, measures native pixels and isolates new polygons from saved ROIs',
  { timeout: 60000 }, async t => {
    const h = await startBrowserHarness();
    t.after(() => h.close());
    const { page, baseURL, errors } = h;
    await page.goto(baseURL + '/__test_seed');
    for (const file of ['stack3d/style.css', 'stack3d/immuno-detail.css'])
      await page.addStyleTag({ url: baseURL + '/' + file });
    await page.addScriptTag({ path: require.resolve('utif/UTIF.js') });
    for (const file of ['lib/immuno-quant.js', 'lib/immuno-native.js', 'viewer/immuno-canvas.js',
      'stack3d/immuno-statistics.js', 'stack3d/immuno-detail.js'])
      await page.addScriptTag({ url: baseURL + '/' + file });
    await page.evaluate(async () => {
      // The right half has a weak red signal and other recorded RGB components.
      const w = 64, size = w * w * 3;
      const directory = UTIF.encode([{ t256:[w], t257:[w], t258:[8,8,8], t259:[1], t262:[2],
        t273:[512], t277:[3], t278:[w], t279:[size], t284:[1] }]);
      const project = { images:{} }, blobs = {};
      ['TH', 'TPH2', 'Hoechst'].forEach((label, i) => {
        const bytes = new Uint8Array(512 + size);
        bytes.set(new Uint8Array(directory));
        for (let j = 0; j < w * w; j++) {
          const recorded = [[0,1,0], [j % w >= 32 ? 2 : 0,9,7], [0,0,3]];
          bytes.set(recorded[i], 512 + j * 3);
        }
        const blobId = 'blob' + i;
        blobs[blobId] = { blob:new Blob([bytes], { type:'image/tiff' }) };
        project.images['IMMUNO_' + i] = { label, blobId, filename:'25_CH' + (i + 1) + '.tif' };
      });
      const native = await ImmunoNative.load(project, id => blobs[id], null, { rgb:true });
      const { source } = native;
      const saved = { id:'saved', name:'saved', points:[[1,1],[1,10],[10,10],[10,1]], source };
      project.immunoAnalysis = { version:1, rois:[saved] };
      const analysis = ImmunoStatistics.analyze(native, project);
      window.abortDetail = new AbortController();
      window.changes = 0;
      window.detailInput = {
        slice:{ native, source, analysis, n:25 },
        channels:{ G:{high:255,enabled:false}, R:{high:255,enabled:true}, B:{high:255,enabled:false} },
        signal:abortDetail.signal, onChange:() => window.changes++
      };
      const parentDialog = document.createElement('dialog');
      parentDialog.id = 'if3d';
      document.body.append(parentDialog);
      parentDialog.showModal();
      ImmunoDetail.open(detailInput);
    });

    const el = id => page.locator('#if3d-detail-' + id);
    const click = id => el(id).click();
    const pixel = () => el('canvas').evaluate(async canvas => {
      await new Promise(requestAnimationFrame);
      return Array.from(canvas.getContext('2d').getImageData(canvas.width / 2 + 3, canvas.height / 2, 1, 1).data);
    });
    assert.equal(await el('channel').inputValue(), 'R');
    await click('actual');
    assert.deepEqual(await pixel(), [2,9,7,255]);
    // An odd backing width must not shift the native pixel under the cursor.
    const edge = await el('canvas').evaluate(async c => {
      c.style.width = '545px';
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const x = Math.ceil(c.width / 2), y = Math.ceil(c.height / 2);
      const pixels = Array.from(c.getContext('2d').getImageData(x - 1, y, 2, 1).data);
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new PointerEvent('pointermove', { isPrimary:true,
        clientX:r.left + (x - 0.5) * r.width / c.width, clientY:r.top + r.height / 2 }));
      c.style.width = '';
      return pixels;
    });
    assert.deepEqual(edge, [0,9,7,255, 2,9,7,255]);
    assert.match(await el('hover').textContent(), /x 31.*TPH2 0/);
    await el('high').fill('10');
    await el('high').blur();
    assert.deepEqual(await pixel(), [51,0,0,255]);
    await click('raw');
    assert.deepEqual(await pixel(), [2,9,7,255]);
    await el('channel').selectOption('B');
    assert.deepEqual(await pixel(), [0,0,3,255]);
    await click('fit');
    const { width, height } = await el('canvas').boundingBox();
    const quarter = Math.min(width, height) / 4;
    const at = (x, y) => ({ position:{ x:width / 2 + x * quarter, y:height / 2 + y * quarter } });
    await el('canvas').hover(at(1, 0));
    assert.match(await el('hover').textContent(), /TH 1.*TPH2 2.*Hoechst 3/);
    await el('roi').selectOption('saved');
    assert.equal(await el('remove').isVisible(), false);
    await click('new');
    await el('name').fill('Central');
    for (const [x,y] of [[-1,-1],[1,-1],[1,1],[-1,1]]) await el('canvas').click(at(x,y));
    await click('undo');
    await el('canvas').click(at(-1,1));
    await click('done');
    assert.equal(await page.evaluate(() => changes), 1);
    const summary = await el('stats').evaluate(table => Array.from(table.tBodies[0].rows,
      row => Array.from(row.cells).slice(1).map(cell => Number(cell.textContent))));
    assert.deepEqual(summary.slice(0,4), [[1024,1024,1024], [1,1,3], [1,1,3], [0,1,0]]);
    await page.keyboard.press('Escape');
    await page.locator('#if3d-detail').waitFor({ state:'detached' });
    assert.equal(await page.locator('#if3d:modal').count(), 1);
    await page.evaluate(() => ImmunoDetail.open({ ...detailInput, focus:{ x:54, y:19, channel:'R' } }));
    assert.match(await el('point').textContent(), /x 54.*y 19.*TPH2 2/);
    const inspectFocus = async () => {
      const rgba = await el('canvas').evaluate(async c => {
        await new Promise(requestAnimationFrame);
        const r = c.getBoundingClientRect(), x = Math.floor(c.width / 2), y = Math.floor(c.height / 2);
        c.dispatchEvent(new PointerEvent('pointermove', { isPrimary:true,
          clientX:r.left + (x + 0.5) * r.width / c.width,
          clientY:r.top + (y + 0.5) * r.height / c.height }));
        return Array.from(c.getContext('2d').getImageData(x, y, 1, 1).data);
      });
      assert.deepEqual(rgba, [2,9,7,255]); // The crosshair does not cover the source pixel.
      assert.match(await el('hover').textContent(), /x 54.*y 19.*TPH2 2/);
    };
    await inspectFocus();
    await click('fit');
    await click('center');
    await inspectFocus();
    await el('roi').selectOption({ index:2 });
    page.once('dialog', dialog => dialog.accept());
    await click('remove');
    assert.equal(await page.evaluate(() => changes), 2);
    assert.deepEqual(await page.evaluate(() => ImmunoStatistics.rois(detailInput.slice).map(r => r.id)), ['saved']);
    await click('close');

    await page.evaluate(() => {
      const { slice } = detailInput;
      const copy = slice.analysis.regions[0];
      for (let i = 0; i < 256; i++) {
        const id = 'if3d-' + i;
        slice.draftRoiIds.add(id);
        slice.analysis.regions.push({ roi:{ ...copy.roi, id, name:id }, stats:copy.stats });
      }
      ImmunoDetail.open(detailInput);
    });
    assert.equal(await el('new').isDisabled(), true);
    assert.match(await el('status').textContent(), /256/);
    await el('roi').selectOption('if3d-0');
    page.once('dialog', dialog => dialog.accept());
    await click('remove');
    assert.equal(await el('new').isEnabled(), true); // 255 additions and one saved ROI.
    await click('close');
    await page.evaluate(() => {
      detailInput.slice.analysis.error = '原画像が変更されています。';
      ImmunoDetail.open(detailInput);
    });
    assert.equal(await el('status').textContent(), '原画像が変更されています。');
    assert.equal(await el('new').isDisabled(), true);
    await page.evaluate(() => abortDetail.abort());
    assert.equal(await page.locator('#if3d-detail').count(), 0);
    assert.deepEqual(errors, []);
  });

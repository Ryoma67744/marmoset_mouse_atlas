'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { startBrowserHarness, seedViewerProject } = require('./browser-harness.cjs');
const utif = require.resolve('utif/UTIF.js');

// These synthetic channels peak on different slices. The held TIFFs are valid,
// brighter than every other file and must never contribute to a projection.
async function fixture(t, master = false, beforeOpen) {
  const h = await startBrowserHarness();
  t.after(() => h.close());
  const { page, baseURL } = h;
  await seedViewerProject(page, baseURL, { id: 'local-25' });
  await page.addScriptTag({ path: utif });
  const original = await page.evaluate(async () => {
    const seed = await ProjectStorage.getProject('local-25');
    const width = 1088, height = 160, size = width * height * 3;
    const header = UTIF.encode([{ t256:[width], t257:[height], t258:[8,8,8], t259:[1],
      t262:[2], t273:[512], t277:[3], t278:[height], t279:[size], t284:[1] }]);
    for (let n = 23; n <= 33; n++) {
      const p = structuredClone(seed);
      p.id = 'local-' + n;
      p.displayName = 'Mouse_tissue_1set_' + n;
      p.atlas = { species:'mouse', seriesId:'mouse_tissue_1set', seriesName:'tissue_1set',
        specimenId:'tissue_1set', sectionNumber:n, coordinateMode:'pixel' };
      p.plane = 'coronal';
      p.sliceId = String(n);
      p.stack3d = { schemaVersion:1, coordinateMode:'pixel', offsetXPx:0, offsetYPx:0, rotationDeg:0 };
      p.valueDisplay = { mode:'raw' };
      delete p.normalization;
      const levels = [['TH',1,n * 3], ['TPH2',0,n === 32 ? 43 : 7], ['Hoechst',2,255 - n]];
      for (const [i, [label, component, level]] of levels.entries()) {
        const bytes = new Uint8Array(512 + size);
        bytes.set(new Uint8Array(header));
        for (let j = 512 + component, x = 0; j < bytes.length; j += 3, x++) {
          // Slice 32 alternates by single pixel. Its overview and 32px block
          // means differ from the native values 43/123 near the frame center.
          const stripe = n === 32 && component === 0 && x % 2;
          bytes[j] = n === 26 || n === 27 ? 255 : stripe ? 123 : level;
        }
        const filename = n + '_CH' + (i + 1) + '.tif', mime = 'image/tiff';
        const blobId = await ProjectStorage.putBlob({ blob:new Blob([bytes], { type:mime }), filename, mime });
        p.images['IMMUNO_CH' + (i + 1)] = { blobId, filename, mime, label, order:i };
      }
      await ProjectStorage.putProject(p);
    }
    return ProjectStorage.listProjects();
  });
  await page.route('**/UTIF.js', route => route.fulfill({ path:utif, contentType:'application/javascript' }));
  await page.route('**/lib/cloud-config.js', route => route.fulfill({
    contentType:'application/javascript', body:'window.CLOUD_CONFIG = {};'
  }));
  await page.goto(baseURL + (master ? '/index.html' : '/stack3d/index.html') + '?series=mouse_tissue_1set');
  if (beforeOpen) await page.evaluate(beforeOpen);
  await page.locator(master ? '#open-immuno3d' : '#if3d-open').click();
  const el = id => page.locator('#if3d-' + id);
  await el('slice').waitFor();
  assert.equal(await el('slice').inputValue(), '31');
  await el('slice').selectOption('25');
  await page.locator('#if3d-inspect:enabled').waitFor();
  const ready = () => page.locator('#if3d-local-state[data-state=ready]').waitFor();
  async function download(id) {
    const [file] = await Promise.all([page.waitForEvent('download'), el(id).click()]);
    return fs.readFile(await file.path());
  }
  async function finish() {
    await el('close').click();
    await page.locator('#if3d').waitFor({ state:'hidden' });
    assert.deepEqual(await page.evaluate(() => ProjectStorage.listProjects()), original);
    assert.deepEqual(h.errors, []);
  }
  return { page, el, ready, download, finish };
}

test('the full nonlinear stack opens alone and closing an in-flight MIP frees the canvas and stops reads',
  { timeout:60000 }, async t => {
    const { page, el, ready, download, finish } = await fixture(t, false, () => {
      // Track projection-only reads independently of the normal TIFF inspector.
      const { load } = ImmunoStack;
      window.projections = [];
      window.ImmunoStack = { ...ImmunoStack, async load(...args) {
        const stack = await load(...args);
        const { readLocal } = stack;
        stack.readLocal = async (slice, keys, signal) => {
          projections.push(signal);
          if (projections.length === 1) {
            await new Promise(resolve => signal.addEventListener('abort', resolve, { once:true }));
            throw new DOMException('Cancelled', 'AbortError');
          }
          return readLocal(slice, keys, signal);
        };
        return stack;
      } };
    });
    const toggle = el('toggle-mip');
    const settings = async () => JSON.parse(await download('export'));
    const width = async () => (await el('canvas').boundingBox()).width;
    assert.equal(await el('mode').inputValue(), 'overview');
    assert.equal(await el('local-channel').inputValue(), 'R');
    assert.ok(await el('local-enhance').isChecked());
    assert.equal(await el('mip').count(), 0);
    assert.equal(await el('local-box').count(), 0);
    const fullWidth = await width();
    assert.ok(fullWidth > page.viewportSize().width * 0.6);
    await el('canvas').press('ArrowRight');
    await el('canvas').press('+');
    await el('local-channel').selectOption('G');
    const full = await settings();
    assert.equal(full.version, 5);
    assert.equal(full.mode, 'overview');
    assert.equal(full.local.channel, 'G');
    assert.ok(full.local.camera.zoom > 1);
    assert.equal(await page.evaluate(() => projections.length), 0);
    await toggle.click();
    await page.waitForFunction(() => projections.length > 0);
    assert.equal(await toggle.textContent(), '局所MIPを閉じる');
    assert.ok(await width() < fullWidth * 0.6);
    assert.equal(await el('local-channel').inputValue(), 'G');
    assert.ok(await el('png').isDisabled());
    await toggle.click();
    assert.ok(await page.evaluate(() => projections[0].aborted));
    assert.equal(await width(), fullWidth);
    for (const id of ['mip', 'local-box', 'local-range', 'local-gray']) assert.ok(await el(id).isHidden());
    assert.ok(await el('png').isEnabled());
    const png = await download('png');
    assert.deepEqual([...png.subarray(0,8)], [137,80,78,71,13,10,26,10]);
    assert.deepEqual((await settings()).local, full.local);
    assert.equal(await page.evaluate(() => projections.length), 1);
    await el('strip').getByRole('button', { name:'Slice 25', exact:true }).click();
    await toggle.click();
    await ready();
    assert.equal(await el('local-center').inputValue(), '25');
    await el('local-one').click();
    await ready();
    await el('close').click();
    await page.locator('#if3d-open').click();
    await toggle.waitFor();
    assert.equal(await toggle.textContent(), '局所MIPを開く');
    assert.equal(await el('mip').count(), 0);
    assert.equal((await settings()).local.radius, 0);
    await el('local-channel').selectOption('R');
    await el('file').setInputFiles({
      name:'overview.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(full))
    });
    await page.waitForFunction(() => document.querySelector('#if3d-local-channel').value === 'G');
    assert.deepEqual(await settings(), full);
    assert.equal(await el('mip').count(), 0);
    await finish();
  });

test('local projection traces native maxima, preserves the statistical subset and round-trips the camera and box',
  { timeout:90000 }, async t => {
    const { page, el, ready, download, finish } = await fixture(t);
    await el('mode').selectOption('planes');
    await el('slice').selectOption('25');
    await el('single').click();
    async function stats() {
      await el('stats').click();
      const rows = await page.locator('#ifstats tbody tr').allInnerTexts();
      await page.locator('#ifstats-close').click();
      return rows;
    }
    const before = await stats();
    assert.equal(before.length, 3);
    assert.ok(before.every(text => text.includes('Slice 25')));
    await el('mode').selectOption('overview');
    await el('toggle-mip').click();
    await ready();
    assert.equal(await el('local-center').inputValue(), '31');
    assert.equal(await el('local-channel').inputValue(), 'R');
    assert.match(await el('local-range').textContent(), /29\D+30\D+31\D+32\D+33/);
    await el('front').click();
    for (const [key, name, peak, value] of [['R','TPH2',32,null], ['G','TH',33,99], ['B','Hoechst',29,226]]) {
      if (key !== 'R') await el('local-channel').selectOption(key);
      await ready();
      await el('mip').click();
      const hit = await el('local-hit').textContent();
      assert.ok(hit.includes(name) && hit.includes(String(peak)) && (value === null || hit.includes(String(value))), hit);
      if (key === 'R') {
        await el('local-open').click();
        await el('detail-title').waitFor();
        assert.match(await el('detail-title').textContent(), /Slice 32/);
        assert.equal(await el('detail-channel').inputValue(), 'R');
        const point = await el('detail-point').textContent();
        const [, x, y, native] = /x (\d+)\s+y (\d+).*TPH2 (\d+)/.exec(point);
        assert.equal(Number(native), Number(x) % 2 ? 123 : 43);
        for (const part of [x, y, native]) assert.ok(hit.includes(part), hit);
        assert.match(await el('detail-stats').innerText(), /平均\s+96\s+83\s+223/);
        await el('detail-close').click();
        assert.equal(await el('local-center').inputValue(), '31');
      }
    }
    await el('local-channel').selectOption('R');
    await el('local-center').selectOption('25');
    await ready();
    assert.match(await el('local-range').textContent(), /23\D+24\D+25/);
    assert.doesNotMatch(await el('local-range').textContent(), /28/);
    await el('mip').click();
    const ties = await el('local-ties').locator('option').allTextContents();
    assert.deepEqual(ties.map(text => Number(text.match(/\d+/)[0])), [23,24,25]);
    assert.ok(await el('local-hit').isVisible(), 'The tie selector must leave room for source values');
    await el('local-ties').selectOption({index:1});
    await el('local-open').click();
    await el('detail-title').waitFor();
    assert.match(await el('detail-title').textContent(), /Slice 24/);
    assert.match(await el('detail-point').textContent(), /TPH2 7$/);
    await el('detail-close').click();
    assert.equal(await el('local-center').inputValue(), '25');
    await el('local-one').click();
    await ready();
    assert.equal(await el('local-radius').inputValue(), '0');
    await el('local-radius').fill('4');
    await el('local-radius').press('Tab');
    await ready();
    assert.match(await el('local-range').textContent(), /23\D+24\D+25\D+28\D+29/);
    const png = await download('png');
    assert.deepEqual([...png.subarray(0,8)], [137,80,78,71,13,10,26,10]);
    const baseline = JSON.parse(await download('export'));
    assert.equal(baseline.version, 4);
    assert.equal(baseline.mode, 'local');
    assert.deepEqual(baseline.sections.filter(s => s.visible).map(s => s.n), [25]);
    assert.deepEqual(baseline.sections.map(s => s.n), [23,24,25,28,29,30,31,32,33]);
    await el('local-gray').uncheck();
    await el('local-enhance').uncheck();
    const box = await el('local-box').boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x - 20, y - 10);
    await page.mouse.down();
    await page.mouse.move(x + 20, y + 10, { steps:4 });
    await page.mouse.up();
    await el('canvas').press('ArrowLeft');
    await el('mip').evaluate(canvas => {
      const r = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new WheelEvent('wheel', {
        deltaY:-160, clientX:r.x + r.width/2, clientY:r.y + r.height/2, cancelable:true
      }));
    });
    await ready();
    const saved = JSON.parse(await download('export'));
    assert.notDeepEqual(saved.local.box, baseline.local.box);
    assert.notEqual(saved.local.camera.yaw, baseline.local.camera.yaw);
    assert.equal(saved.local.camera.zoom, baseline.local.camera.zoom);
    assert.ok(saved.local.right.zoom > baseline.local.right.zoom);
    assert.equal(saved.local.gray, false);
    assert.equal(saved.local.enhance, false);
    assert.deepEqual(await stats(), before);
    await el('toggle-mip').click();
    assert.deepEqual(JSON.parse(await download('export')).local, saved.local);
    assert.deepEqual(await stats(), before);
    await el('toggle-mip').click();
    await ready();
    assert.deepEqual(JSON.parse(await download('export')), saved);
    await el('local-clear').click();
    await el('mode').selectOption('planes');
    assert.equal(await el('mip').isVisible(), false);
    await el('file').setInputFiles({
      name:'view.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(saved))
    });
    await ready();
    assert.deepEqual(JSON.parse(await download('export')), saved);
    await finish();
  });

test('Master local projection blocks a partial native result, retries and discards stale hits',
  { timeout:60000 }, async t => {
    const { page, el, ready, finish } = await fixture(t, true);
    await page.evaluate(async () => {
      const get = ProjectStorage.getBlob.bind(ProjectStorage);
      const failed = (await ProjectStorage.getProject('local-33')).images.IMMUNO_CH2.blobId;
      window.dropLocal = true;
      ProjectStorage.getBlob = id => window.dropLocal && id === failed ? null : get(id);
    });
    await el('toggle-mip').click();
    await page.locator('#if3d-local-state[data-state=error]').waitFor();
    assert.match(await el('local-state').textContent(), /33/);
    assert.ok(await el('png').isDisabled());
    await el('mip').click();
    assert.ok(await el('local-open').isDisabled());
    await page.evaluate(() => { window.dropLocal = false; });
    await el('local-retry').click();
    await ready();
    assert.ok(await el('png').isEnabled());
    await el('front').click();
    await ready();
    await el('mip').click();
    assert.ok(await el('local-open').isEnabled());
    await el('local-center').selectOption('28');
    await ready();
    assert.ok(await el('local-open').isDisabled());
    assert.match(await el('local-range').textContent(), /28\D+29\D+30/);
    assert.doesNotMatch(await el('local-range').textContent(), /25/);
    await finish();
  });

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const XLSX = require('xlsx');
const JSZip = require('jszip');
const { startBrowserHarness, seedViewerProject } = require('./browser-harness.cjs');

// Real bundled cortical counts, isolated synthetic MSI. This fixture intentionally
// has no MSI layer boundaries: the T503 annotations cannot manufacture them.
const project = 'proj_mu2doxrs_euob1x';
async function setup(t, direct) {
  const h = await startBrowserHarness();
  t.after(() => h.close());
  const { context, page, baseURL } = h;
  await context.route('**/xlsx.full.min.js', route => route.fulfill({
    path: require.resolve('xlsx/dist/xlsx.full.min.js'), contentType: 'application/javascript'
  }));
  await context.route('**/jszip.min.js', route => route.fulfill({
    path: require.resolve('jszip/dist/jszip.min.js'), contentType: 'application/javascript'
  }));
  await seedViewerProject(page, baseURL, { id: project });
  const roiBefore = await page.evaluate(async id => {
    const p = await ProjectStorage.getProject(id);
    for (const [key, name, x] of [['left', 'Occipital lobe (V1)', -.5], ['right', 'V2', 1.5]]) {
      p.roi.roi_items[key] = [{ poly_msi: [[x, -.5], [x + 2, -.5], [x + 2, 1.5], [x, 1.5]] }];
      p.roi.roi_names[key] = name;
      p.roi.palette[key] = [0, 128, 160, 255];
      p.roi.roi_show_flags[key] = true;
    }
    await ProjectStorage.putProject(p);
    return p.roi;
  }, project);
  await page.goto(baseURL + '/comparison/index.html?st=T503' + (direct ? '&view=roi' : ''));
  if (!direct) {
    await page.locator('#mx-layer-panel').waitFor();
    await page.locator('#rc-open').click();
  }
  await page.locator('#rc-run:enabled').waitFor();
  assert.equal(await page.locator('#mx-layer-panel').isVisible(), false);
  assert.match(await page.locator('#rc-context').innerText(), /Cor_2_3.*T503/);
  assert.equal(await page.locator('#rc-source').inputValue(), project);
  assert.deepEqual(await page.locator('#rc-groups .rc-group').evaluateAll(rows =>
    rows.map(row => [...row.querySelectorAll('select')].map(el => el.value))), [['rleft','V1'],['rright','V2']]);
  return { ...h, roiBefore };
}

async function run(page) {
  await page.locator('#rc-run').click();
  await page.locator('#rc-run:enabled').waitFor();
  assert.ok(await page.locator('#rc-results').isVisible(), await page.locator('#rc-message').innerText());
}
async function download(page, id) {
  const pending = page.waitForEvent('download');
  await page.locator('#rc-' + id).click();
  const file = await pending;
  assert.equal(await file.failure(), null);
  return fs.readFile(await file.path());
}
function mode(page, value) {
  return page.locator('#rc-modes button[data-mode="' + value + '"]').click();
}
function row(page, label, name) {
  return page.locator('#rc-plot tbody tr')
    .filter({ has: page.getByRole('button', { name: label, exact: true }) })
    .filter({ has: page.getByText(name, { exact: true }) }).locator('td').allTextContents();
}

test('ROI tab links MSI and ST selections, real T503 V1×L4 stays available without MSI layers', async t => {
  const { page, errors, roiBefore } = await setup(t, false);
  assert.equal(await page.locator('#rc-layer').inputValue(), 'all');
  await run(page);
  const mask = page.locator('#mx-roi-overlay .rc-mask');
  const leftPath = await mask.getAttribute('d');
  await page.locator('#rc-plot [data-column="1"][data-series="0"]').click();
  assert.notEqual(await mask.getAttribute('d'), leftPath);
  assert.match(await page.locator('#rc-highlight').innerText(), /V2.*4 画素.*2,796 bin/);
  await mode(page, 'table');
  const msi = await row(page, 'V1', '5-HT');
  // Original pixels [0,2,50,60], including the zero. D4 = 2.
  assert.deepEqual(msi.slice(2,4), ['26','28']);
  assert.equal(parseFloat(msi[5]), 14);
  await page.locator('#rc-layer').selectOption('layers');
  assert.equal(await page.locator('#rc-results').isVisible(), false);
  await run(page);
  await mode(page, 'heatmap');
  const cell = page.locator('#rc-plot [data-column="3"][data-series="1"]');
  assert.match(await cell.getAttribute('aria-label'), /HTR2A.*537.*545/);
  await cell.click();
  assert.match(await page.locator('#rc-highlight').innerText(), /V1.*L4.*層ROIなし.*545 bin/);
  assert.equal(await mask.count(), 0);
  assert.match(await page.locator('#mx-st-heading').innerText(), /HTR2A/);
  await page.locator('#rc-relative').check();
  assert.equal(await cell.locator('text').textContent(), '100%');
  await mode(page, 'table');
  const st = await row(page, 'V1・L4', 'HTR2A');
  assert.ok(Math.abs(Number(st[7]) - 2.674622) < .00001);
  assert.equal(st[8], '537 / 545');
  assert.equal((await row(page, 'V1・L4', '5-HT'))[2], 'NA');
  await mode(page, 'qc');
  assert.match((await row(page, 'V1・L4', '5-HT')).join(' '), /層ROIなし/);
  assert.deepEqual((await row(page, 'V1・L4', 'HTR2A')).slice(2,4), ['545','545']);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const view of ['table', 'heatmap']) {
    await mode(page, view);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  }
  await page.setViewportSize({ width: 1350, height: 960 });
  await page.locator('#mx-pair-select').selectOption('T462');
  await page.locator('#rc-run:enabled').waitFor();
  assert.match(await page.locator('#rc-context').innerText(), /Cor_9_3.*T462/);
  assert.equal(await page.locator('#rc-results').isVisible(), false);
  assert.equal(await page.locator('#rc-groups .rc-group').count(), 1);
  await page.locator('#rc-normal').click();
  await page.locator('#mx-layer-panel').waitFor();
  assert.deepEqual(await page.evaluate(async id => (await ProjectStorage.getProject(id)).roi, project), roiBefore);
  assert.deepEqual(errors, []);
});

test('ROI deep link validates JSON before restoring, and exports consistent Excel and CSV scopes', async t => {
  const { page, errors } = await setup(t, true);
  await page.locator('#rc-options summary').click();
  await page.locator('#rc-genes').fill('HTR2A, htr2a HTR1B');
  await page.locator('#rc-set-name').fill('Test receptors');
  await page.locator('#rc-keep-set').click();
  await page.locator('#rc-genes').fill('GAD1');
  await page.locator('#rc-apply').click();
  assert.deepEqual((await page.locator('#rc-genes').inputValue()).split(/\s+/), ['HTR2A', 'HTR1B']);
  await page.locator('#rc-metric').selectOption('ratio');
  await run(page);
  await page.locator('#rc-session').click();
  const settings = JSON.parse((await download(page, 'json')).toString('utf8'));
  assert.deepEqual(settings.genes, ['HTR2A','HTR1B']);
  assert.equal(settings.projectId, project);
  assert.equal(settings.columns, undefined);
  await page.locator('#rc-layer').selectOption('L1');
  const upload = data => page.locator('#rc-file').setInputFiles({
    name: 'settings.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(data))
  });
  await upload({ ...settings, fingerprint:'different' });
  await page.locator('#rc-message').filter({hasText:/MSI.*再確認/}).waitFor();
  assert.equal(await page.locator('#rc-layer').inputValue(), 'L1');
  assert.equal(await page.locator('#rc-results').isVisible(), false);
  await upload(settings);
  await page.locator('#rc-results').waitFor();
  assert.equal(await page.locator('#rc-layer').inputValue(), 'all');
  const book = XLSX.read(await download(page, 'xlsx'), { type:'buffer' });
  const rows = name => XLSX.utils.sheet_to_json(book.Sheets[name]);
  const msi = rows('MSI').find(r => r.label === 'V1' && r.molecule === '5-HT');
  assert.equal(msi.measured_pixels, 4);
  assert.equal(msi.positive_d4_mean, 14);
  const qc = rows('品質確認').find(r => r.scope_id === msi.scope_id && r.feature === '5-HT');
  assert.equal(qc.coverage_pct, 100);
  assert.equal(qc.excluded, 0);
  const st = rows('ST').find(r => r.scope_id === msi.scope_id && r.gene === 'HTR2A');
  assert.equal(st.detected_bins, 2041);
  assert.equal(st.eligible_bins, 2483);
  assert.equal(st.comparison_id, msi.comparison_id);
  const zip = await JSZip.loadAsync(await download(page, 'csv'));
  const csv = await zip.file('04_ST.csv').async('string');
  assert.match(csv, /V1,T503,HTR2A,[0-9.]+,2041,2483,/);
  assert.deepEqual(errors, []);
});

test('a late viewer response cannot replace the verified T512 ROI map or remove its genes', async t => {
  const h = await startBrowserHarness();
  t.after(() => h.close());
  const { page, baseURL, errors } = h;
  await page.addInitScript(() => {
    localStorage.setItem('marmoset-st-explorer-v2', JSON.stringify({
      section:'T512', visible:['HTR1B'], active:'HTR1B', mode:'gene'
    }));
    const original = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      if (String(url).includes('/stomics/api/explore/api/schema')) return Response.json({ var:['DRD1'] });
      if (!String(url).endsWith('/stomics/api/explore/api/data')) return original(url,opts);
      await new Promise(resolve => { window.releaseViewer = resolve; });
      const bytes = Uint8Array.from(atob(window.MARMOSET_BOOTSTRAP), c => c.charCodeAt(0));
      const payload = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
      const s = payload.sections.find(item => item.id === 'T512');
      const reply = Response.json({
        embeddings:[{ coordinates:{ spatial_1:s.x, spatial_2:s.y } }],
        values:{ HTR1B:{ indices:[], values:[] } }
      });
      const decode = reply.json.bind(reply);
      reply.json = async () => {
        const data = await decode();
        setTimeout(() => { window.viewerDone = true; }, 0);
        return data;
      };
      return reply;
    };
  });
  await page.goto(baseURL + '/comparison/index.html?st=T512&view=roi');
  await page.locator('#rc-run:enabled').waitFor();
  const before = await page.locator('#mx-st-stat').innerText();
  assert.match(before, /値>0/);
  assert.match(await page.locator('#mx-st-data-note').innerText(), /検証済みRNAカウント/);
  await page.evaluate(() => window.releaseViewer());
  await page.waitForFunction(() => window.viewerDone);
  assert.equal(await page.locator('#mx-st-stat').innerText(), before);
  assert.deepEqual(errors, []);
});

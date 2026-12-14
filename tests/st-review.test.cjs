'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const XLSX = require('xlsx');
const JSZip = require('jszip');
const { startBrowserHarness, seedViewerProject } = require('./browser-harness.cjs');

async function setup(t) {
  const h = await startBrowserHarness();
  t.after(() => h.close());
  const requests = [];
  h.page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.includes('/layer-analysis/') || url.hostname.endsWith('genomics.cn')) {
      requests.push(url.pathname.split('/').pop());
    }
  });
  return { ...h, requests };
}

async function checkSelection(page, pair) {
  const { st, section, projectId, reviewLabel } = pair;
  await page.locator('#rc-context').filter({ hasText: section + ' × ' + st }).waitFor();
  await page.locator('#rc-run:enabled').waitFor();
  const query = new URL(page.url()).searchParams;
  assert.equal(query.get('st'), st);
  assert.equal(query.get('section'), section);
  assert.equal(query.get('project'), projectId);
  assert.equal(query.get('view'), 'roi');
  assert.ok(!query.has('msiReference'));
  for (const id of ['mx-atlas-link', 'comparison-stack3d']) {
    const url = new URL(await page.locator('#' + id).getAttribute('href'), page.url());
    assert.equal(url.searchParams.get('project'), projectId, id + ' from ' + section);
  }
  assert.equal(await page.locator('#rc-source').inputValue(), projectId);
  assert.equal(await page.locator('#mx-msi-id').innerText(), section);
  assert.ok((await page.locator('#rc-context').innerText()).includes(reviewLabel));
  const note = await page.locator('#mx-extra-note').innerText();
  assert.ok(note.includes(reviewLabel), note);
  const collisions = { T470: 5, T452: 7, T450: 7 }[st];
  if (collisions) assert.ok(note.includes(String(collisions)) && note.includes('座標'), note);
}

test('all 18 review choices keep their own MSI route and reuse exactly 11 local ST packs', async t => {
  const { page, baseURL, requests, errors } = await setup(t);
  await page.goto(baseURL + '/comparison/index.html?st=T499');
  await page.locator('#rc-run:enabled').waitFor();
  const pairs = await page.evaluate(() => MsiStPairs.reviewPairs);
  const select = page.locator('#mx-pair-select');
  const counts = await select.locator('optgroup').evaluateAll(groups =>
    groups.map(g => [g.label, g.querySelectorAll('option').length]));
  assert.equal(counts.find(([name]) => name.includes('条件付き'))?.[1], 7);
  assert.equal(counts.find(([name]) => name.includes('保留'))?.[1], 11);
  assert.equal(await select.locator('option').count(), 30);
  assert.equal(pairs.length, 18);
  const seen = new Set();
  for (const pair of pairs) {
    const { st, section } = pair;
    const key = seen.has(st) ? st + ':' + section : st;
    if (await select.inputValue() !== key) await select.selectOption(key);
    await checkSelection(page, pair);
    assert.equal(await select.inputValue(), key);
    seen.add(st);
    assert.equal(requests.length, seen.size, section + ' fetched unexpected ST assets');
  }
  assert.equal(seen.size, 11);
  assert.deepEqual(requests.sort(), [...seen].map(st => 'extra-' + st.toLowerCase() + '.json.gz').sort());
  assert.deepEqual(errors, []);
});

test('T471 keeps conditional matches opt-in and isolates deferred ROIs and saved settings across MSI projects', async t => {
  const { page, baseURL, requests, errors } = await setup(t);
  const conditional = { st: 'T471', section: 'Cor_8_4', projectId: 'proj_msy1xb0i_n42gkf', reviewLabel: '条件付き' };
  const deferred = { st: 'T471', section: 'Cor_8_1', projectId: 'proj_msx0y04e_mcwo3a', reviewLabel: '保留' };
  // Both projects have a uniquely named, measurable MSI ROI. A missing ROI
  // must not be the reason an unapproved pair remains unselected.
  for (const pair of [conditional, deferred]) {
    await seedViewerProject(page, baseURL, { id: pair.projectId });
    await page.evaluate(async id => {
      const project = await ProjectStorage.getProject(id);
      project.roi.roi_names.all = 'Thalamus';
      await ProjectStorage.putProject(project);
    }, pair.projectId);
  }
  await page.goto(baseURL + '/comparison/index.html?st=T471');
  await checkSelection(page, conditional);
  const source = page.locator('#rc-source');
  const rows = page.locator('#rc-auto-table tbody tr');
  const groups = () => page.locator('#rc-groups .rc-group select').evaluateAll(fields => fields.map(f => f.value));
  await page.locator('#rc-auto').click();
  assert.equal(await page.locator('#rc-auto-mode').inputValue(), 'paired');
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().innerText(), /Thalamus.*Tha.*1,230/);
  assert.equal(await rows.locator('input:checked').count(), 0);
  assert.ok(await page.locator('#rc-auto-add').isDisabled());
  await rows.locator('input').check();
  await page.locator('#rc-auto-add').click();
  assert.deepEqual(await groups(), ['rall', 'Tha']);
  await page.locator('#rc-session').click();
  await page.locator('#rc-name').fill('T471 check');
  await page.locator('#rc-save').click();
  assert.equal(await page.locator('#rc-saved').inputValue(), 'T471 check');

  await source.selectOption(deferred.projectId);
  await checkSelection(page, deferred);
  assert.equal(await page.locator('#mx-pair-select').inputValue(), 'T471:Cor_8_1');
  assert.deepEqual(await groups(), ['-', '']);
  assert.ok(await page.locator('#rc-load').isDisabled());
  await page.locator('#rc-auto').click();
  assert.equal(await page.locator('#rc-auto-mode').inputValue(), 'all');
  assert.equal(await rows.locator('input:checked').count(), 0);
  const tha = rows.filter({ has: page.getByText('Tha', { exact: true }) });
  assert.match(await tha.innerText(), /STのみ/);
  await tha.locator('input').check();
  await page.locator('#rc-auto-add').click();
  assert.deepEqual(await groups(), ['-', 'Tha']);
  await source.selectOption(conditional.projectId);
  await checkSelection(page, conditional);
  assert.deepEqual(await groups(), ['rall', 'Tha']);
  assert.equal(requests.length, 1);

  await source.selectOption(deferred.projectId);
  await checkSelection(page, deferred);
  assert.deepEqual(await groups(), ['-', 'Tha']);
  await page.reload();
  await checkSelection(page, deferred);
  assert.ok(await page.locator('#rc-load').isDisabled());
  await source.selectOption(conditional.projectId);
  await checkSelection(page, conditional);
  await page.locator('#rc-session').click();
  await page.locator('#rc-load').click();
  await page.locator('#rc-results').waitFor();
  assert.deepEqual(await groups(), ['rall', 'Tha']);
  assert.deepEqual(errors, []);
});

test('T452 Excel and CSV preserve conditional Cd/Pu counts after excluding seven ambiguous coordinates', async t => {
  const { page, context, baseURL, errors } = await setup(t);
  for (const [file, path] of [['xlsx.full.min.js', 'xlsx/dist/xlsx.full.min.js'], ['jszip.min.js', 'jszip/dist/jszip.min.js']]) {
    await context.route('**/' + file, route => route.fulfill({ path: require.resolve(path), contentType: 'application/javascript' }));
  }
  await page.goto(baseURL + '/comparison/index.html?st=T452');
  await page.locator('#rc-run:enabled').waitFor();
  await page.locator('#rc-auto').click();
  const rows = page.locator('#rc-auto-table tbody tr');
  assert.equal(await rows.count(), 2);
  assert.equal(await rows.locator('input:checked').count(), 0);
  for (const area of ['Cd', 'Pu']) await page.getByRole('checkbox', { name: area + ' を追加', exact: true }).check();
  await page.locator('#rc-auto-add').click();
  await page.locator('#rc-run').click();
  await page.locator('#rc-results').waitFor();
  async function download(format) {
    const pending = page.waitForEvent('download');
    await page.locator('#rc-' + format).click();
    const file = await pending;
    assert.equal(await file.failure(), null);
    return fs.readFile(await file.path());
  }
  const book = XLSX.read(await download('xlsx'), { type: 'buffer' });
  const zip = await JSZip.loadAsync(await download('csv'), { checkCRC32: true });
  async function csv(name) {
    const bytes = await zip.file(name + '.csv').async('nodebuffer');
    const file = XLSX.read(bytes, { type: 'buffer', raw: true });
    return file.Sheets[file.SheetNames[0]];
  }
  // Independently computed in Python from the RDS panel and original region
  // metadata, omitting three Cd and four Pu overlaps before averaging CP10k.
  const expected = [
    ['Cd', 'HTR2A', 507, 88, 0.30365338948367754],
    ['Cd', 'HTR1B', 507, 49, 0.13215976879029276],
    ['Pu', 'HTR2A', 795, 93, 0.2293930100708987],
    ['Pu', 'HTR1B', 795, 50, 0.10559478145596406]
  ];
  for (const sheets of [
    [book.Sheets['対応表'], book.Sheets.ST, book.Sheets['条件']],
    [await csv('02_scopes'), await csv('04_ST'), await csv('06_settings')]
  ]) {
    const [scopes, st, settings] = sheets.map(sheet => XLSX.utils.sheet_to_json(sheet));
    const setting = key => JSON.parse(settings.find(s => s.key === key).value_json);
    assert.equal(setting('quarantined_coordinates'), 7);
    assert.equal(setting('adoption'), 'conditional');
    assert.deepEqual(setting('suggested_areas'), ['Cd', 'Pu']);
    assert.equal(scopes.length, 2);
    assert.equal(st.length, expected.length);
    for (const [area, gene, eligible, detected, mean] of expected) {
      const scope = scopes.find(row => row.st_area === area);
      assert.equal(scope.pair_type, '条件付き');
      assert.equal(scope.msi_section, 'Cor_12_2');
      assert.equal(Number(scope.selected_bins), eligible);
      const row = st.find(r => r.scope_id === scope.scope_id && r.gene === gene);
      assert.equal(row.st_section, 'T452');
      assert.equal(Number(row.eligible_bins), eligible);
      assert.equal(Number(row.detected_bins), detected);
      assert.ok(Math.abs(Number(row.mean_cp10k) - mean) < 1e-10);
      assert.ok(Math.abs(Number(row.detection_pct) - 100 * detected / eligible) < 1e-10);
    }
  }
  assert.deepEqual(errors, []);
});

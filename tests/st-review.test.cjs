'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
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

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startBrowserHarness,seedViewerProject } = require('./browser-harness.cjs');

async function setup(t) {
  const h=await startBrowserHarness();
  t.after(()=>h.close());
  const requests=[];
  h.page.on('request', r=>{if (r.url().includes('/layer-analysis/') || r.url().includes('genomics.cn')) requests.push(r.url());});
  return {...h,requests};
}

test('native ST regions preview, append, deduplicate and undo alongside synthetic MSI', async t=>{
  const {page,baseURL,requests,errors}=await setup(t);
  const project='proj_mu1dvo7t_s8ggob';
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
  await page.goto(baseURL+'/comparison/index.html?st=T506');
  await page.locator('#rc-run:enabled').waitFor();
  assert.match(page.url(),/view=roi/);
  assert.ok(await page.locator('#rc-normal').isDisabled());
  assert.equal(await page.locator('#mx-st-mode').inputValue(),'region');
  await page.locator('#rc-auto').click();
  const rows=page.locator('#rc-auto-table tbody');
  assert.equal(await rows.locator('input:checked').count(),2);
  assert.match(await rows.innerText(),/2,535/);
  assert.match(await rows.innerText(),/3,189/);
  assert.doesNotMatch(await rows.innerText(),/V3/);
  await page.locator('#rc-auto-add').click();
  assert.equal(await page.locator('#rc-groups .rc-group').count(),2);
  await page.locator('#rc-auto').click();
  assert.equal(await rows.locator('input:disabled').count(),2);
  await page.locator('#rc-auto-close').click();
  await page.locator('#rc-auto-undo').click();
  assert.equal(await page.locator('#rc-groups .rc-group').count(),1);
  await page.locator('#rc-auto').click();
  await page.locator('#rc-auto-layer').selectOption('layers');
  assert.equal(await rows.locator('tr').count(),12);
  assert.equal(await rows.locator('input:checked').count(),0);
  assert.deepEqual(await page.evaluate(async id=>(await ProjectStorage.getProject(id)).roi,project),roiBefore);
  assert.equal(requests.length,1);assert.match(requests[0],/extra-t506\.json\.gz/);
  assert.deepEqual(errors,[]);
});

test('rapid switching and corrupt payloads cannot mix pairs, layer summaries or expression sources',async t=>{
  const {page,baseURL,context,requests,errors}=await setup(t);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await context.route('**/extra-t460.json.gz*',async r=>{await gate;await r.continue();});
  await context.route('**/extra-t474.json.gz*',r=>r.fulfill({status:200,body:'partial'}),{times:1});
  await page.goto(baseURL+'/comparison/index.html?st=T454');
  await page.locator('#rc-run:enabled').waitFor();
  await page.locator('#rc-auto').click();
  const rows=page.locator('#rc-auto-table tbody tr');
  assert.equal(await rows.count(),3);
  assert.match(await rows.first().innerText(),/761/);
  assert.match(await rows.last().innerText(),/1,121/);
  for(const row of await rows.all()) assert.match(await row.innerText(),/2\/2 遺伝子/);
  await page.locator('#rc-auto-close').click();
  await page.locator('#mx-st-mode').selectOption('gene');
  assert.equal(await page.locator('#mx-map-source').inputValue(),'raw');
  assert.match(await page.locator('#mx-st-availability').innerText(),/対象外.*8,165.*収録された2,961/);
  await page.locator('#mx-map-source').selectOption('viewer');
  assert.match(await page.locator('#mx-st-availability').innerText(),/対象外.*2,961.*収録された8,165/);
  const select=page.locator('#mx-pair-select');
  await select.selectOption('T460');
  await page.locator('#mx-pair-status').waitFor();
  await select.selectOption('T511');
  await page.locator('#rc-context').filter({hasText:'T511'}).waitFor();
  const response=page.waitForResponse('**/extra-t460.json.gz*');
  release();await response;
  await select.selectOption('T474');
  await page.locator('#mx-pair-status button').waitFor();
  assert.equal(await select.inputValue(),'T511');
  assert.match(page.url(),/st=T511/);
  await page.locator('#mx-pair-status button').click();
  await page.locator('#rc-context').filter({hasText:'T474'}).waitFor();
  await page.locator('#rc-run:enabled').waitFor();
  assert.match(page.url(),/st=T474/);
  assert.ok(requests.every(url=>url.includes('extra-')));
  await select.selectOption('T503');
  await page.locator('#rc-normal').click();
  await page.locator('#la-save:enabled').waitFor();
  assert.match(await page.locator('#la-status').innerText(),/T503/);
  assert.deepEqual(errors,[]);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {startBrowserHarness} = require('./browser-harness.cjs');

test('linked profile and heatmap, missing values and standalone SVG/PNG output',async t=>{
  const {page,baseURL,errors,close}=await startBrowserHarness();
  t.after(close);
  await page.goto(baseURL+'/__test_seed');
  await page.addScriptTag({url:baseURL+'/comparison/roi-charts.js'});
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>{
    const container=document.createElement('div');container.id='chart';document.body.append(container);
    window.hits=[];
    window.renderTest=(mode,relative)=>RoiCharts.render(container,{
      title:'T503 < L1 & L2',subtitle:'別標本 / 近傍参照',
      columns:['L1','L2','L4'].map(layer=>({label:'V1 '+layer,group:'V1',layer})),
      series:[{kind:'MSI',label:'5-HT',unit:'a.u.',values:[1,0,2],details:['MSI 15画素']},
        {kind:'ST',label:'HTR2A',unit:'CP10k',values:[2,null,3],details:['ST 36 bin','未収録']},
        {kind:'ST',label:'<script>alert()</script>',unit:'CP10k',values:[0,0,0]}],
      mode,relative,selected:2,onSelect:(i,j)=>hits.push([i,j])});
    renderTest('profile',false);
  });
  const figure=page.locator('#chart svg');
  assert.equal(await figure.locator('[data-column]').count(),9);
  assert.equal(await figure.locator('script').count(),0);
  // Only L1→L2 joins for the two measured series. L3 is not selected,
  // and the unmeasured L2 of HTR2A must not form a bridge either.
  assert.equal(await figure.locator('line[stroke-width="2.4"]').count(),2);
  assert.equal(await page.evaluate(()=>{
    const scroller=document.querySelector('[data-roi-scroll]');
    scroller.scrollTo(60,0);
    renderTest('profile',false);
    return document.querySelector('[data-roi-scroll]').scrollLeft;
  }),60);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  const point=figure.locator('[data-column="0"][data-series="0"]');
  await point.click();
  await figure.locator('[data-column="1"][data-series="1"]').press('Enter');
  assert.deepEqual(await page.evaluate(()=>hits),[[0,0],[1,1]]);
  await page.emulateMedia({colorScheme:'dark'});
  await page.evaluate(()=>renderTest('heatmap',true));
  assert.match(await figure.locator('[data-column="0"][data-series="0"] text').textContent(),/^50%$/);
  assert.equal(await figure.locator('[data-column="1"][data-series="1"] text').textContent(),'NA');
  assert.equal(await figure.locator('[data-column="1"][data-series="2"] text').textContent(),'0');
  assert.match(await point.getAttribute('aria-label'),/15画素/);
  for (const format of ['svg','png']) {
    const wait=page.waitForEvent('download',{timeout:10000});
    await page.evaluate(format=>RoiCharts.download(document.getElementById('chart'),format,'ROI'),format);
    const file=await wait;
    assert.equal(file.suggestedFilename(),'ROI.'+format);
    const bytes=await fs.readFile(await file.path());
    if (format==='svg') {
      const xml=bytes.toString();
      assert.match(xml,/T503 &lt; L1 &amp; L2/);
      assert.match(xml,/近傍参照/);
      assert.doesNotMatch(xml,/<script|NaN|Infinity/);
    } else {
      assert.equal(bytes.subarray(1,4).toString(),'PNG');
      assert.ok(bytes.readUInt32BE(16)>500);
    }
  }
  assert.deepEqual(errors,[]);
});

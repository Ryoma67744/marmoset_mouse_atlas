'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const host = {window:{}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../comparison/roi-charts.js'),'utf8'), host);
const scales = (columns,series) => JSON.parse(JSON.stringify(host.window.RoiCharts.scales(columns,series)));
const layers = [
  {group:'V1', layer:'L1'}, {group:'V2',layer:'L1'},
  {group:'V1',layer:'L4'}, {group:'V2',layer:'L3'}, {group:'V2',layer:'L4'}
];

test('each anatomical profile has an independent peak and retains the column identities', () => {
  const series = {label:'HTR2A',kind:'ST',unit:'CP10k',values:[0, .35, 2.1, null, .9]};
  const factors=scales(layers,[series]);
  assert.deepEqual(factors.map(({group,maximum,relative,indices})=>[group,maximum,relative,indices]),[
    ['V1',2.1,true,[0,2]],['V2',.9,true,[1,3,4]]
  ]);
  assert.deepEqual(series.values,[0,.35,2.1,null,.9]);
});

test('missing, zero-only, and negative series are never silently normalized', () => {
  const factors=scales(layers,[{values:[null,0,NaN,0,null]},{values:[1,-2,3,-1,-5]}]);
  assert.deepEqual(factors.map(x=>x.maximum),[null,0,3,-1]);
  assert.equal(factors[0].note,'データなし');
  assert.equal(factors[1].note,'全て0');
  assert.ok(factors.every(x=>!x.relative));
});

test('regions and single-layer comparisons use one categorical scale without losing duplicate groups', () => {
  for (const columns of [[{group:'V1',layer:''},{group:'V2',layer:''}],
    [layers[0],layers[1]], [layers[0],layers[0],layers[3]]]) {
    const [scale] = scales(columns,[{values:[0,1,2]}]);
    assert.equal(scale.group,'');
    assert.deepEqual(scale.indices,columns.map((c,i)=>i));
    assert.equal(scale.maximum,columns.length-1);
  }
});

'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
global.RoiPolygon = require('../comparison/roi-polygon.js');
const cfg = require('../comparison/roi-config.js');
const context = {
  source:{section:'Cor_2_2',mode:'reference',projectId:'ref'},version:'v1',
  section:{x:[0,1,2],y:[0,1,2],id:'T503',region:{categories:['V1','V2']}},
  msi:{fingerprint:'fp',rois:[{id:'V1'}]}
};
const settings = {
  format:cfg.format,st:'T503',msi:'Cor_2_2',projectId:'ref',reference:true,version:'v1',fingerprint:'fp',
  polygons:[{id:'p1',name:'roi 1',points:[[0,0],[2,0],[2,2]]}],
  genes:['HTR2A'],molecules:['5-HT'],groups:[{name:'V1',area:'V1',roiId:'V1',ids:['p1']}],
  layer:'layers',selected:3,mode:'profile',metric:'ratio',stMetric:'mean',relative:false
};
test('ROI comparison rejects stale inputs, geometry, unsupported assignments and mismatched anatomy before restore',()=>{
  assert.equal(cfg.validate(settings,context),settings);
  for (const change of [{st:'T512'},{projectId:'copy'},{reference:false},{msi:'Cor_2_3'},
    {version:'moved'},{fingerprint:'changed'},{polygons:[]},{groups:[settings.groups[0],settings.groups[0]]},
    {selected:6},{genes:[]},{molecules:['DA']},{layer:'L7'},{metric:'other'},{stMetric:'raw'}]) {
    assert.throws(()=>cfg.validate({...settings,...change},context));
  }
  for (const change of [{area:'Cd'},{ids:['p2']},{roiId:'other'}]) {
    assert.throws(()=>cfg.validate({...settings,groups:[{...settings.groups[0],...change}]},context));
  }
});
test('gene sets keep pasted order and unmatched symbols, de-duplicate aliases and never silently truncate',()=>{
  const catalog=new Set(['HTR2A','HTR1B','X1']);
  assert.deepEqual(cfg.parseGenes('htr1B, ＨＴＲ２Ａ\nHTR1B、U0',catalog),['HTR1B','HTR2A','U0']);
  assert.throws(()=>cfg.parseGenes(Array.from({length:49},(_,i)=>'g'+i).join(','),catalog));
});
test('ROI condition saves require explicit overwrite and stay isolated between workspaces and projects',()=>{
  const data=new Map();
  global.localStorage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};
  const saved=cfg.shelf('T503/ref');
  saved.save('A',settings);
  assert.throws(()=>saved.save('A',{}));
  assert.deepEqual(saved.list()[0].data,settings);
  assert.deepEqual(cfg.shelf('T503/main').list(),[]);
  global.ATLAS_OFFLINE_WORKSPACE_ID='different';
  assert.deepEqual(cfg.shelf('T503/ref').list(),[]);
  saved.save('A',{...settings,selected:5},true);
  assert.equal(saved.list()[0].data.selected,5);
  saved.remove('A');assert.equal(saved.list().length,0);
});

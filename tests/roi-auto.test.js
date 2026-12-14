'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { gunzipSync } = require('node:zlib');
const auto = require('../comparison/roi-auto.js');
const st = require('../comparison/roi-st.js');

const window = {};
vm.runInNewContext(fs.readFileSync(require.resolve('../lib/msi-st-pairs.js'),'utf8'),{window});
function readSection(id) {
  const section=JSON.parse(gunzipSync(fs.readFileSync(require.resolve(
    '../comparison/data/layer-analysis/extra-'+id.toLowerCase()+'.json.gz'))));
  section.atlasExtra=true;
  return section;
}
const readPair=id=>window.MsiStPairs.getPairForSt(id);
function msi(...names) {
  return {
    rois:names.map((name,i)=>({id:'r'+i,name,available:true})),
    measure(id,layer) { return layer ? {reason:'層ROIなし'} : {geometry:120}; }
  };
}

test('Only approved anatomical comparisons match. Automatic and manual selections contain the same native bin IDs',()=>{
  const expected={
    T506:{V1:2535,V2:3189}, T511:{V1:2758,V2:3499}, T474:{Tha:637},
    T460:{Cd:357,Tha:1839}, T454:{Cd:761,Pu:1079,Tha:1121}, T451:{Cd:506,Pu:760}
  };
  const atlas=msi('Occipital lobe (V1)','V2','Caudate','Putaman','Thalamus','Cingulate','Geniculate nucleus');
  for (const [id,counts] of Object.entries(expected)) {
    const s=readSection(id), pair=readPair(id);
    const picks=auto.candidates(s,atlas,pair);
    assert.deepEqual(Object.fromEntries(picks.map(c=>[c.group.area,c.indices.length])),counts);
    assert.ok(picks.every(c=>c.preselect));
    const all=auto.candidates(s,atlas,pair,'all',false);
    for (const c of all) {
      assert.equal(!!c.roi, Object.hasOwn(counts,c.group.area));
      assert.deepEqual(c.indices,st.indices(s,c.group.area,''));
      assert.equal(c.sizes.reduce((n,v)=>n+v,0),c.indices.length);
      if (id==='T454' && c.group.area==='Cd') assert.deepEqual(c.sizes,[393,368]);
      if (id==='T460' && c.group.area==='Cd') assert.deepEqual(c.sizes,[196,161]);
    }
    assert.equal(new Set(all.flatMap(c=>c.indices)).size,s.x.length);
    assert.deepEqual(auto.candidates(s,atlas,null),[]);
    assert.deepEqual(auto.candidates(s,atlas,{st:'T000',autoAreas:pair.autoAreas}),[]);
    assert.deepEqual(auto.approvedAreas({id:'T000'},null),[]);
  }
});

test('all review projects start with no selected MSI mask independent of their proposed areas',()=>{
  const labels=['V1','V2','Tha','Cd','Pu','A24a','A32','A32V'];
  const masks=msi('V1','V2','Thalamus','Caudate','Putamen','Cingulate');
  const {reviewPairs,getPairForSt}=window.MsiStPairs;
  assert.equal(reviewPairs.length,18);
  for (const registered of reviewPairs) {
    const pair=getPairForSt(registered.st,registered.projectId);
    const s={id:registered.st,atlasExtra:true,x:labels.map((_,i)=>i),y:labels.map(()=>0),
      region:{categories:labels,values:labels.map((_,i)=>i)}};
    const expected=Array.from(pair.suggestedAreas);
    assert.deepEqual(auto.candidates(s,masks,pair).map(c=>c.group.area),expected);
    const picks=auto.candidates(s,masks,pair,'all',false);
    assert.ok(picks.every(c=>!c.preselect));
    assert.deepEqual(picks.filter(c=>c.roi).map(c=>c.group.area),expected);
    if (pair.adoption==='deferred') assert.ok(picks.every(c=>c.group.roiId===null));
  }
});

test('shared ST section never transfers a conditional suggestion to a deferred MSI source',()=>{
  const s={id:'T471',atlasExtra:true,x:[0,1,2],y:[0,1,0],
    region:{categories:['Tha','Cd','None'],values:[0,1,2]},layer:{categories:['None'],values:[0,0,0]}};
  const masks=msi('Thalamus','Caudate');
  const review={st:s.id,section:'Cor_8_4',adoption:'conditional',autoAreas:[],suggestedAreas:['Tha']};
  assert.deepEqual(auto.approvedAreas(s,review),[]);
  const proposed=auto.candidates(s,masks,review);
  assert.equal(proposed.length,1);
  assert.equal(proposed[0].group.roiId,'r0');
  assert.match(proposed[0].reason,/要確認/);
  assert.equal(proposed[0].preselect,false);
  assert.equal(auto.additions([],proposed,'all')[0].roiId,'r0');
  const all=auto.candidates(s,masks,review,'all',false);
  assert.deepEqual(all.map(c=>[c.group.area,c.group.roiId,c.preselect]),[['Tha','r0',false],['Cd',null,false]]);
  assert.equal(auto.candidates(s,msi('Thalamus','Thalamus'),review)[0].group.roiId,null);
  assert.equal(auto.candidates(s,null,review)[0].group.roiId,null);
  assert.deepEqual(auto.candidates(s,masks,{...review,st:'T470'}),[]);
  // Even accidental candidate or approval metadata must not match a deferred source.
  const held={...review,section:'Cor_8_1',adoption:'deferred',autoAreas:['Tha']};
  assert.deepEqual(auto.candidates(s,masks,held),[]);
  const only=auto.candidates(s,masks,held,'all',false);
  assert.deepEqual(only.map(c=>[c.group.area,c.group.roiId,c.preselect]),[['Tha',null,false],['Cd',null,false]]);
});

test('Non-unique names and unavailable MSI masks leave ST untouched and unpaired',()=>{
  const s=readSection('T454'),pair=readPair('T454');
  const masks=msi(' Caudate ','Putaman','Putamen','Thalamus');
  masks.rois[3].available=false;
  const [caudate,putamen,thalamus]=auto.candidates(s,masks,pair);
  assert.equal(caudate.group.roiId,'r0');
  assert.equal(putamen.group.roiId,null);
  assert.match(putamen.reason,/同名候補 2件/);
  assert.equal(thalamus.group.roiId,null);
  assert.equal(auto.candidates(s,msi('Putamen'),pair)[1].group.roiId,'r0');
  assert.ok(auto.candidates(s,null,pair).every(c=>c.group.roiId===null && c.indices.length));
  assert.equal(auto.candidates(s,msi('Thalamus left'),pair)[2].group.roiId,null);
});

test('ST layers use measured labels only. Missing MSI layers do not inherit full-region masks',()=>{
  const s={id:'T503',x:[0,1,2,3,4],y:[1,1,1,1,1],region:{categories:['V1','V2','None'],values:[0,0,0,1,2]},
    layer:{categories:['L2','L2-Allo','L6'],values:[0,1,2,2,0]}};
  const masks=msi('Occipital  lobe（ V1 ）','V2');
  const picks=auto.candidates(s,masks,null,'layers',false);
  assert.deepEqual(picks.map(c=>[c.group.area,c.group.layer,c.indices]),[['V1','L2',[0]],['V1','L6',[2]],['V2','L6',[3]]]);
  assert.ok(picks.every(c=>!c.roi && c.group.roiId===null && c.reason==='層ROIなし'));
  assert.deepEqual(auto.candidates(s,masks,null)[0].indices,[0,1,2]);
  assert.equal(auto.candidates(s,masks,null)[0].group.roiId,'r0');
  assert.equal(auto.candidates(readSection('T474'),masks,readPair('T474'),'layers').length,0);
});

test('8-neighbour components retain isolated bins, diagonals and gaps without wrapping or filling',()=>{
  const s={x:[-2,-1,0,1,2,2,-2],y:[-1,0,1,2,3,-2,3]};
  assert.deepEqual(auto.components(s,[0,1,2,3,4,5,6]),[5,1,1]);
  assert.deepEqual(auto.components(s,[0,1,3,4]),[2,2]);
  assert.deepEqual(auto.components(s,[]),[]);
});

test('Batch creation preserves manual groups, avoids exact duplicates, and rejects over-capacity changes atomically',()=>{
  const s=readSection('T506'),picks=auto.candidates(s,null,readPair(s.id));
  const manual=[{name:'V2',area:'V1',ids:[],roiId:null}];
  const copy=structuredClone(manual);
  const batch=auto.additions(manual,[...picks,...picks],'all');
  assert.equal(batch.length,1);assert.equal(batch[0].area,'V2');
  assert.notEqual(batch[0].name,'V2');assert.match(batch[0].autoKey,/^anatomy-v1\/T506\/V2\/all$/);
  assert.deepEqual(auto.additions([...manual,...batch],picks,'all'),[]);
  const layered=auto.candidates(s,null,readPair(s.id),'layers');
  assert.equal(layered.length,12);
  assert.equal(auto.additions(manual,layered,'layers').length,6);
  assert.throws(()=>auto.additions(manual,layered,'all'),/12組/);
  assert.deepEqual(manual,copy);
});

test('T462 preserves both Caudate components and excludes Lgn from Thalamus',()=>{
  const reader={window:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../comparison/data/t462/manifest.js'),'utf8'),reader);
  const section=reader.window.MSI_ST_T462;
  const rows=auto.candidates(section,msi('Caudate','Thalamus','Geniculate nucleus'),readPair('T462'));
  assert.deepEqual(rows.map(c=>[c.group.area,c.sizes]),[['Cd',[143,140]],['Tha',[2023]]]);
  const existing={name:'Caudate / Cd',area:'Cd',roiId:'r0',ids:[]};
  assert.deepEqual(auto.additions([existing],rows,'all').map(g=>g.area),['Tha']);
});

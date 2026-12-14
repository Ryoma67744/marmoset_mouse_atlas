'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const root = path.join(__dirname, '..');
const ctx = {window:{},URL,URLSearchParams};
for (const file of ['lib/msi-st-pairs.js','comparison/extra-manifest.js','comparison/extra-sections.js']) {
  vm.runInNewContext(fs.readFileSync(path.join(root,file),'utf8'),ctx);
}
const {MsiStPairs:registry,MSI_ST_EXTRA:manifest,MsiStExtra:extra} = ctx.window;
const accepted = {
  T506:['proj_mu1dvo7t_s8ggob','Cor_2_1',{V1:2535,V2:3189}],
  T511:['proj_msrhzf87_s9xxeq','Cor_1_9',{V1:2758,V2:3499}],
  T474:['proj_mswzgp61_qwm22d','Cor_7_4',{Tha:637}],
  T460:['proj_msy53ywr_gw94bp','Cor_9_4',{Cd:357,Tha:1839}],
  T454:['proj_msy5ljeu_ikf563','Cor_11_6',{Cd:761,Pu:1079,Tha:1121}],
  T451:['proj_msy5ohry_5pfbuc','Cor_12_4',{Cd:506,Pu:760}]
};
const packed = id => fs.readFileSync(path.join(root,'comparison/data/layer-analysis',manifest[id].file));
test('six accepted anatomical references remain separate from review choices', () => {
  assert.deepEqual(Object.keys(manifest).filter(id=>manifest[id].quarantined===undefined).sort(),Object.keys(accepted).sort());
  assert.deepEqual(Array.from(registry.pairs.filter(p=>p.autoAreas),p=>p.st).sort(),Object.keys(accepted).sort());
  for (const [st,[projectId,section,regions]] of Object.entries(accepted)) {
    const pair=registry.getPairForSt(st);
    assert.equal(pair.projectId,projectId);
    assert.equal(pair.section,section);
    assert.deepEqual(Array.from(pair.autoAreas),Object.keys(regions));
    assert.equal(pair.registration,'not_registered');
    assert.match(registry.comparisonUrl({id:projectId},{baseUrl:'https://example.org/atlas/stack3d/index.html'}), /view=roi/);
  }
  for (const p of registry.reviewPairs) assert.ok(!registry.pairs.includes(p) && !p.autoAreas.length);
});
test('local public ST packs verify compressed bytes, provenance, annotations and quantitative boundaries', () => {
  let bins=0,cortical=0;
  for (const [id,ref] of Object.entries(manifest)) {
    const bytes=packed(id);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),ref.sha256);
    assert.equal(bytes.length,ref.bytes);
    const json=gunzipSync(bytes).toString();
    assert.doesNotMatch(json,/"(?:roi_items|roi_names|msiValues|nativePolygons|poly_msi|projectId)"\s*:/);
    const s=extra.validate(JSON.parse(json),id,ref);
    if (accepted[id]) { bins+=s.n;cortical+=s.sources[0].n; }
    assert.equal(ref.genes.length,['T421','T469'].includes(id)?96:97);
    for (const [name,n] of Object.entries(accepted[id]?.[2] || {})) {
      assert.equal(s.region.values.filter(i=>s.region.categories[i]===name).length,n);
    }
    for(const source of s.sources){
      const {offset,n}=source;
      assert.ok(source.binIds.every((name,i)=>name===id+'_'+s.x[offset+i]+'_'+s.y[offset+i]));
      for (const gene of ref.genes) {
        const v=s.verifiedCounts[gene]?.slice(offset,offset+n);
        if (source.rawGenes?.includes(gene)) assert.deepEqual(Array.from(v),source.rawCounts[gene]);
        else assert.ok(!v||v.every(x=>x===null));
      }
    }
  }
  assert.equal(bins,54278);
  assert.equal(cortical,45532);
});
test('reject corrupt section ID, source order, coordinates and raw-count coverage', () => {
  const id='T454',ref=manifest[id],s=JSON.parse(gunzipSync(packed(id)));
  assert.throws(()=>extra.validate(s,'T451',ref));
  const offset=s.sources[1].offset;
  s.sources[1].offset++;
  assert.throws(()=>extra.validate(s,id,ref));
  s.sources[1].offset=offset;
  const x=s.x[1],y=s.y[1]; s.x[1]=s.x[0];s.y[1]=s.y[0];
  assert.throws(()=>extra.validate(s,id,ref)); s.x[1]=x;s.y[1]=y;
  s.sources[0].rawGenes=['HTR1A'];s.sources[0].sha256='0'.repeat(64);
  s.sources[0].rawCounts={HTR1A:[0]};
  assert.throws(()=>extra.validate(s,id,ref));
});

test('review panels contain only unambiguous bins, preserve each source conflict and never quantify display data', async () => {
  const roi = require('../comparison/roi-st.js');
  const expected = {
    T499:[7768,{V1:2184,V2:1005}], T471:[9508,{Tha:1230}], T470:[9468,{Cd:194,Tha:1423}],
    T469:[8024,{Cd:180}], T468:[8221,{Cd:162}], T452:[10540,{Cd:507,Pu:795}],
    T432:[6691,{Cd:750,Pu:578}], T450:[9965,{Cd:649,Pu:770}],
    T425:[5272,{A24a:255,A24b:237,A25:381}], T423:[5055,{A32:23}], T421:[4873,{A32:570,A32V:144}]
  };
  const conflicts = {T470:5,T452:7,T450:7};
  assert.equal(Object.keys(manifest).length,17);
  assert.deepEqual([...new Set(registry.reviewPairs.map(p=>p.st))].sort(),Object.keys(expected).sort());
  let total=0, records=0;
  for (const [id,[n,areas]] of Object.entries(expected)) {
    const ref=manifest[id], s=extra.validate(JSON.parse(gunzipSync(packed(id))),id,ref);
    assert.equal(s.quarantine.length,conflicts[id]||0);
    assert.equal(roi.indices(s,'','all').length,n);
    assert.equal(s.n,n);
    total+=s.n;
    const used=new Set(s.x.map((x,i)=>x+','+s.y[i]));
    for (const q of s.quarantine) {
      assert.equal(used.has(q.x+','+q.y),false);
      assert.equal(q.records.length,2);
      assert.notEqual(q.records[0].nCounts,q.records[1].nCounts);
      records+=q.records.length;
    }
    assert.equal(!!s.genes.HTR3C,!['T421','T469'].includes(id));
    for (const pair of registry.getPairsForSt(id)) {
      for (const area of pair.suggestedAreas) assert.ok(areas[area]>0);
    }
    for (const [area,count] of Object.entries(areas)) assert.equal(roi.indices(s,area,'all').length,count);
    for (const [gene,vector] of Object.entries(s.genes)) {
      assert.ok(vector.slice(0,s.sources[0].n).every(Number.isSafeInteger));
      assert.ok(vector.slice(s.sources[0].n).every(v=>v===null));
      assert.equal(roi.canQuantify(s,gene),false);
    }
    const [row]=await roi.compute({section:s, genes:['HTR2A'], scopes:[{area:'',layer:'all'}]});
    assert.equal(row.HTR2A.mean,null);
    assert.equal(row.HTR2A.n,null);
    assert.match(row.HTR2A.reason,/未検証/);
  }
  assert.equal(total,85385);
  assert.equal(records,38);
});

test('ambiguous coordinates cannot be reintroduced by a corrupt section', () => {
  const id='T452', ref=manifest[id], s=JSON.parse(gunzipSync(packed(id)));
  const dropped=s.quarantine.pop();
  assert.throws(()=>extra.validate(s,id,ref));
  s.quarantine.push(dropped);
  dropped.x=s.x[0]; dropped.y=s.y[0];
  for (const record of dropped.records) record.binId=s.sources[0].binIds[0];
  assert.throws(()=>extra.validate(s,id,ref));
});

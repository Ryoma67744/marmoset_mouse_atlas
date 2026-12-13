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
test('exact six anatomical references with approved areas only, no tentative alternatives', () => {
  assert.deepEqual(Object.keys(manifest).sort(),Object.keys(accepted).sort());
  assert.deepEqual(Array.from(registry.pairs.filter(p=>p.autoAreas),p=>p.st).sort(),Object.keys(accepted).sort());
  for (const [st,[projectId,section,regions]] of Object.entries(accepted)) {
    const pair=registry.getPairForSt(st);
    assert.equal(pair.projectId,projectId);
    assert.equal(pair.section,section);
    assert.deepEqual(Array.from(pair.autoAreas),Object.keys(regions));
    assert.equal(pair.registration,'not_registered');
    assert.match(registry.comparisonUrl({id:projectId},{baseUrl:'https://example.org/atlas/stack3d/index.html'}), /view=roi/);
  }
  for (const st of ['T499','T471','T470','T469','T468','T452','T432']) assert.equal(registry.getPairForSt(st),null);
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
    bins+=s.n;cortical+=s.sources[0].n;
    assert.equal(ref.genes.length,97);
    for (const [name,n] of Object.entries(accepted[id][2])) {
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

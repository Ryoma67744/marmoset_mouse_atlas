'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const c = vm.createContext({console});
c.window = c;
for (const lib of ['section-display', 'stack3d', 'stain-levels']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib', lib + '.js'), 'utf8'), c);
}
const project = {atlas: {seriesId: 'marmoset_o18_200630', sectionNumber: 60, species: 'marmoset', coordinateMode: 'physical'},
  plane: 'coronal', molecules: ['DA','[18]O-DA','5HT','[18]O-5HT'].map(name => ({name}))};

test('Set3 catalogue, viewer and stack keep all four channels separate', () => {
  const ids = Array.from(c.Stack3D.analytesFor([project]));
  assert.deepEqual(ids, ['DA','DAplus2','5-HT','HTplus2']);
  assert.deepEqual(ids.map(id => c.Stack3D.analyteLabel(id, c.Stack3D.seriesOf(project))), project.molecules.map(m=>m.name));
  assert.deepEqual(Array.from(c.Stack3D.analytesFor([{}])), ['DA','NE','5-HT']);
  assert.equal(Object.keys(c.SectionDisplay.SET3.defaultRotation).length, 40);
  assert.equal(c.SectionDisplay.SET3.defaultRotation[60], 180);
  assert.equal(c.SectionDisplay.isSet3({atlas:{seriesId:'mouse_tissue_1set'}}), false);
  assert.match(c.SectionDisplay.SET3.warning, /未補正/);
});

test('fixed gain is invertible on the entire input range, RGB is scaled equally and alpha is preserved', () => {
  for (const [gain,max] of [[140,181],[125,203]]) {
    for (let x=0;x<=max;x++) {
      const p = c.StainLevels.apply(new Uint8ClampedArray([x,x,x,255]),gain);
      assert.ok(p[0]<255);
      assert.deepEqual(Array.from(p), [p[0],p[0],p[0],255]);
      assert.equal(Math.round(100*p[0]/gain), x);
    }
  }
  assert.throws(()=>c.StainLevels.apply(new Uint8ClampedArray([255,0,0,255]),125),/Out of range/);
});
test('other series and other reference types stay untouched', async () => {
  assert.equal(await c.StainLevels.present({},'IMMUNO_ref_1', {}),null);
  assert.equal(await c.StainLevels.present(project,'HE_Stain',{}),null);
  assert.equal(await c.StainLevels.present(project,'ATLAS',{}),null);
});

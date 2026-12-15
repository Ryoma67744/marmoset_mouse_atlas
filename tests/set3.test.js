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
  assert.equal(c.SectionDisplay.SET3.defaultRotation[60], 90);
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

test('legacy Set3 views turn CCW once across gallery, stack and viewer; manual angles survive', () => {
  const { displayRotation, savedRotation, SET3 } = c.SectionDisplay;
  const prior = [-90,-90,0,0,0,180,-176,0,-6,-3,3,0,-10,-4,-4,180,173,180,174,170,180,180,176,0,0,0,0,180,180,180,180,180,180,85,90,-90,-90,174,180,177];
  const keys = Object.keys(SET3.defaultRotation);
  for (const [i,n] of keys.entries()) {
    const p = {...project, atlas:{...project.atlas,sectionNumber:Number(n)},
      grid:{W:20,H:10,umPerPxX:150,umPerPxY:150},rotation:Object.freeze({all:prior[i],he:0,msi:0})};
    const a=displayRotation(p);
    assert.equal((a.all-prior[i]+720)%360,270);
    assert.equal(a.all,SET3.defaultRotation[n]);
    assert.equal(displayRotation({...p,rotation:null}).all,a.all);
    assert.equal(c.Stack3D.geometry(p).angleDeg,a.all-180);
    assert.equal(displayRotation({...p,rotation:a}).all,a.all);
    assert.equal(displayRotation({...p,rotation:savedRotation(p,a)}).all,a.all);
    assert.equal(displayRotation({...p,rotation:savedRotation(p,p.rotation)}).all,prior[i]);
    assert.equal(displayRotation({...p,rotation:{all:17.5}}).all,17.5);
  }
  const mouse={atlas:{seriesId:'mouse_tissue_1set',sectionNumber:12},rotation:{all:180,msi:2,he:-7}};
  assert.equal(displayRotation(mouse),mouse.rotation);
  assert.equal(JSON.stringify(savedRotation(mouse,mouse.rotation)),JSON.stringify({all:180,he:-7,msi:2}));
});
test('reference orientation uses original pixels, transposed bounds and a CCW rotation only on Set3', () => {
  const source={naturalWidth:100,naturalHeight:65};
  const draw=[];
  c.document={createElement:()=>({getContext:()=>({setTransform(...m){draw.push(m)},drawImage(...a){draw.push(a)}})})};
  try {
    const rotate=c.SectionDisplay.showReference;
    assert.equal(rotate({},'IMMUNO_ref_1',source),source);
    assert.equal(rotate(project,'HE_Stain',source),source);
    const out=rotate(project,'IMMUNO_ref_1',source);
    assert.deepEqual([out.width,out.height],[65,100]);
    assert.deepEqual(draw,[[0,-1,1,0,0,100],[source,0,0]]);
  } finally {delete c.document;}
});

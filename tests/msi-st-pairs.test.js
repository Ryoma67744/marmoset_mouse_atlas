'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const context = { URL, URLSearchParams }; context.window = context;
vm.runInNewContext(fs.readFileSync(path.join(root, 'lib/msi-st-pairs.js'), 'utf8'), context);
const registry = context.MsiStPairs;

test('all twelve project IDs resolve consistently from both app entry points, including Pages subpaths', () => {
  assert.equal(registry.pairs.length, 12);
  assert.equal(new Set(registry.pairs.map(p => p.projectId)).size, 12);
  for (const pair of registry.pairs) for (const from of ['viewer', 'stack3d']) {
    const project = { id: pair.projectId, displayName: pair.section };
    const url = new URL(registry.comparisonUrl(project, { from,
      baseUrl: 'https://example.com/marmoset_mouse_atlas/' + from + '/index.html?project=old' }));
    assert.equal(url.pathname, '/marmoset_mouse_atlas/comparison/index.html');
    assert.equal(url.searchParams.get('project'), pair.projectId);
    assert.equal(url.searchParams.get('section'), pair.section);
    assert.equal(url.searchParams.get('st'), pair.st);
    assert.equal(url.searchParams.get('from'), from);
    assert.equal(registry.resolveQuery(url.search).pair, pair);
    assert.equal(registry.resolveQuery('?section=' + pair.section).pair, pair);
    assert.equal(registry.getPairForProject({ project }), pair);
  }
});

test('copies with the same name, explicit mouse/sagittal/other-series projects never show a registered snapshot', () => {
  const pair = registry.pairs[0], original = { id: pair.projectId, displayName: pair.section };
  assert.equal(registry.getPairForProject({ ...original, displayName: 'renamed section' }), pair);
  for (const project of [null, {}, { ...original, id: 'copy' },
    { ...original, plane: 'sagittal' }, { ...original, atlas: { species: 'mouse' } },
    { ...original, atlas: { seriesId: 'another-marmoset' } },
    { ...original, atlas: { coordinateMode: 'pixel' } }]) {
    assert.equal(registry.getPairForProject(project), null);
    assert.equal(registry.comparisonUrl(project), null);
  }
});

test('explicit unknown, contradictory, empty, or duplicate identifiers fail closed', () => {
  const [a, b] = registry.pairs;
  for (const search of ['?project=unknown', '?section=', '?st=unknown',
    `?project=${a.projectId}&section=${b.section}`, `?section=${a.section}&st=${b.st}`,
    `?project=unknown&st=${a.st}`, `?section=${a.section}&section=${a.section}`]) {
    const result = registry.resolveQuery(search);
    assert.equal(result.pair, null);
    assert.ok(result.error);
  }
  assert.equal(registry.resolveQuery('').error, null);
  assert.equal(registry.resolveQuery('?from=https://untrusted.example').from, null);
});

test('navigation registry matches the MSI project metadata and public ST payload', () => {
  const html = fs.readFileSync(path.join(root, 'comparison/index.html'), 'utf8');
  const embedded = id => JSON.parse(html.match(new RegExp('<script[^>]*id="' + id + '"[^>]*>([\\s\\S]*?)<\\/script>'))[1]);
  const meta = embedded('mx-section-metadata');
  const bootstrap = fs.readFileSync(path.join(root, 'comparison/bootstrap.js'), 'utf8');
  const packed = JSON.parse(bootstrap.match(/^window\.MARMOSET_BOOTSTRAP=("[^"]+");/)[1]);
  const data = JSON.parse(require('node:zlib').gunzipSync(Buffer.from(packed, 'base64')));
  for (const pair of registry.pairs) {
    assert.equal(meta[pair.st].section, pair.section);
    assert.equal(new URL(meta[pair.st].app_url).searchParams.get('project'), pair.projectId);
    if (pair.autoAreas) {
      assert.equal(meta[pair.st].adoption, 'anatomical_reference');
      assert.ok(!data.sections.some(s => s.id === pair.st), 'additional data must be lazy');
      continue;
    }
    assert.ok(data.catalogs[pair.st].length > 20000);
    assert.ok(data.sections.find(section => section.id === pair.st));
  }
  for (const name of ['app.js', 'bootstrap.js', 'route.js'])
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(root, 'comparison', name), 'utf8'), { filename: name }));
});

test('the selected anatomical reference round-trips independently of the registered pair', () => {
  const reference = registry.getReferenceForSt('T503');
  assert.equal(reference.section, 'Cor_2_2');
  for (const query of ['?msiReference=Cor_2_2', '?st=T503&section=Cor_2_3&msiReference=Cor_2_2']) {
    const route = registry.resolveQuery(query);
    assert.equal(route.error, null);
    assert.equal(route.reference, reference);
    assert.equal(route.pair.section, 'Cor_2_3');
  }
  assert.equal(registry.resolveQuery('?st=T503').reference, null);
  for (const q of ['?st=T462&msiReference=Cor_2_2', '?st=T503&msiReference=unknown',
    '?st=T503&msiReference=Cor_2_2&msiReference=Cor_2_2']) {
    assert.ok(registry.resolveQuery(q).error);
  }
  const elements = new Map();
  const location = new URL('https://example.com/atlas/comparison/index.html?st=T503');
  const env = { URL, URLSearchParams, location, MsiStPairs: registry,
    document: { getElementById(id) { if (!elements.has(id)) elements.set(id, {}); return elements.get(id); } },
    history: { replaceState(_state, _title, url) { location.href = url.href; } } };
  env.window = env;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'comparison/route.js'), 'utf8'), env);
  env.MSI_ST_ROUTE.update('T503', reference.projectId);
  assert.equal(registry.resolveQuery(location.search).reference, reference);
  for (const id of ['mx-atlas-link', 'comparison-stack3d']) {
    assert.equal(new URL(elements.get(id).href).searchParams.get('project'), reference.projectId);
  }
  env.MSI_ST_ROUTE.update('T512');
  assert.equal(location.searchParams.has('msiReference'), false);
  assert.equal(registry.resolveQuery(location.search).pair.st, 'T512');
});

test('shared ST sections resolve by exact project or section, with review status kept separate', () => {
  assert.equal(registry.allPairs.length, 30);
  assert.equal(new Set(registry.allPairs.map(p=>p.projectId)).size, 30);
  assert.equal(new Set(registry.allPairs.map(p=>p.st)).size, 23);
  assert.equal(registry.reviewPairs.filter(p=>p.adoption==='conditional').length, 7);
  assert.equal(registry.reviewPairs.filter(p=>p.adoption==='deferred').length, 11);
  for (const [st, order] of Object.entries({
    T471:['Cor_8_4','Cor_8_1','Cor_8_2','Cor_8_3'],
    T432:['Cor_13_5','Cor_13_2','Cor_13_3','Cor_13_4'],
    T421:['Cor_13_10','Cor_13_11']
  })) {
    assert.deepEqual(Array.from(registry.getPairsForSt(st), p=>p.section),order);
    assert.equal(registry.resolveQuery('?st='+st).pair.section,order[0]);
    assert.equal(registry.getPairForSt(st, 'unknown'),null);
    const [a,b] = registry.getPairsForSt(st);
    for (const q of ['?st='+st+'&st='+st, '?st='+st+'&msiReference=Cor_2_2',
      '?section='+a.section+'&st='+st+'&project='+b.projectId]) {
      assert.ok(registry.resolveQuery(q).error);
    }
  }
  for (const pair of registry.reviewPairs) {
    assert.equal(registry.getPairForSt(pair.st, pair.projectId),pair);
    assert.equal(registry.resolveQuery('?section='+pair.section).pair,pair);
    assert.equal(registry.resolveQuery('?project='+pair.projectId+'&st='+pair.st).pair,pair);
    assert.ok(pair.reviewNote && !pair.autoAreas.length);
    assert.equal(!!pair.suggestedAreas.length,pair.adoption==='conditional');
    for (const from of ['viewer','stack3d']) {
      const url = new URL(registry.comparisonUrl({id:pair.projectId},{from,baseUrl:'https://example.com/atlas/viewer/'}));
      assert.equal(url.searchParams.get('view'),'roi');
      assert.equal(registry.resolveQuery(url.search).pair,pair);
    }
  }
});

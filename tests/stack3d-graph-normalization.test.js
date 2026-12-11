'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function app() {
  const c = { console, Float32Array, Float64Array, Uint8Array, ArrayBuffer, DataView, Date, setTimeout };
  c.window = c; vm.createContext(c);
  for (const file of ['msi.js', 'normalization-scope.js', 'normalization.js', 'display-range.js', 'section-display.js',
    'stack3d.js', 'roi-distribution.js', 'intensity-axis.js', 'stack3d-analysis.js', 'stack3d-graph-normalization.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib', file), 'utf8'), c, { filename: file });
  }
  return c;
}
const plain = value => JSON.parse(JSON.stringify(value));
const bits = values => Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString('hex');
const ring = width => [[-0.5, -0.5], [width - 0.5, -0.5], [width - 0.5, 0.5], [-0.5, 0.5]];
function fixture(c, standards = [[10, 10], [20, 20], [40, 40]]) {
  const folders = [{ id: 'marmoset', name: 'Marmoset', parentId: null },
    { id: 'sagittal', name: 'Sagittal', parentId: 'marmoset' }];
  const entries = standards.map((d4, index) => {
    const id = 's' + (index + 1), W = d4?.length || 2, folderId = 'leaf-' + id;
    folders.push({ id: folderId, name: 'Marmoset_Sagittal_' + (index + 1), parentId: 'sagittal' });
    const project = { id, displayName: 'Sag_' + (index + 1) + '_1', folderId, updatedAt: 'source-revision',
      grid: { W, H: 1, umPerPxX: 200, umPerPxY: 200 }, images: {}, rotation: {},
      molecules: [{ key: 'da', name: 'DA', blobId: id + ':da' }, { key: 'ne', name: 'NE', blobId: id + ':ne' },
        { key: 'ht', name: '5-HT', blobId: id + ':ht' }],
      roi: { roi_items: { region: [{ poly_msi: ring(W) }] }, roi_names: { region: 'Region' }, roi_show_flags: { region: true } } };
    const rasters = Object.fromEntries(['da', 'ne', 'ht'].map(key => [key, { W, H: 1,
      values: Float32Array.from({ length: W }, (_, i) => key === 'ht' ? 100 : key === 'ne' ? 5 * (i + 1) : 10 * (i + 1)) }]));
    if (d4) {
      project.molecules.push({ key: 'd4', name: index === 1 ? 'D4-5HT' : 'D4-5-HT', blobId: id + ':d4' });
      rasters.d4 = { W, H: 1, values: Float32Array.from(d4) };
    }
    return { project, rasters };
  });
  const projects = entries.map(entry => entry.project);
  const load = () => entries.map(entry => c.Stack3D.createSection(entry.project, entry.rasters, { folders, projects }));
  const series = c.Stack3D.seriesOf(projects[0]);
  return { folders, entries, projects, series, load };
}
const prepare = (c, f, source = f.load(), overrides = {}) => c.Stack3DGraphNormalization.prepare(source,
  { series: f.series, folders: f.folders, projects: f.projects, ...overrides });
const request = (sections, changes = {}) => ({ mode: 'pooled', sectionIds: sections.map(section => section.id),
  roiNames: ['Region'], channels: ['DA'], valueMode: 'normalized', ...changes });
function attachSaved(c, f) {
  const groupId = 'saved-group'; f.folders[1].normalizationGroupId = groupId;
  const out = c.Normalization.createSimpleProfiles(f.entries, { id: 'saved-profile', revision: 7,
    scope: { type: 'folder-depth', depth: 2, includeDescendants: true, groupId,
      folderPath: ['Marmoset', 'Sagittal'], memberIds: f.projects.map(project => project.id) } });
  out.profiles.forEach((row, index) => {
    f.projects[index].normalization = row.normalization;
    f.projects[index].normalizationBinding = { groupId, memberId: f.projects[index].id, folderPath: ['Marmoset', 'Sagittal'] };
  });
}

test('sagittal graph uses the existing folder correction with fixed full-group reference and both D4 aliases', async () => {
  const c = app(), f = fixture(c), source = f.load(), before = JSON.stringify(f.projects);
  const rawBefore = f.entries.map(entry => Object.fromEntries(Object.entries(entry.rasters).map(([key, raster]) => [key, bits(raster.values)])));
  const prepared = prepare(c, f, source);
  assert.equal(prepared.status, 'DERIVED'); assert.equal(prepared.provenance.source, 'session-only');
  assert.equal(prepared.provenance.transient, true);
  assert.deepEqual(plain(prepared.derivedSectionIds), ['s1', 's2', 's3']);
  assert.deepEqual(plain(prepared.provenance.groups[0].folderPath), ['Marmoset', 'Sagittal']);
  assert.equal(prepared.provenance.groups[0].Dref, 20);
  assert.deepEqual(plain(prepared.provenance.groups[0].sections.map(row => row.k)), [2, 1, 0.5]);
  assert.deepEqual(prepared.sections.map(section => Array.from(section.evaluation.channels.ht.values)), [[10, 10], [5, 5], [2.5, 2.5]]);
  assert.deepEqual(prepared.sections.map(section => Array.from(section.evaluation.channels.da.values)), [[20, 40], [10, 20], [5, 10]]);
  assert.deepEqual(prepared.sections.map(section => Array.from(section.evaluation.channels.ne.values)), [[10, 20], [5, 10], [2.5, 5]]);
  for (let i = 0; i < source.length; i++) {
    assert.notEqual(prepared.sections[i], source[i]); assert.notEqual(prepared.sections[i].project, source[i].project);
    assert.equal(prepared.sections[i].rasters, source[i].rasters);
    assert.equal(source[i].channels.DA.normalized, null); assert.equal(source[i].evaluation.profile, null);
    assert.equal(prepared.sections[i].project.normalization.quality, 'provisional');
    assert.equal(prepared.sections[i].project.normalization.coordinateMatchConfirmed, false);
    assert.equal(prepared.sections[i].project.normalization.comparabilityConfirmed, false);
    assert.equal(prepared.sections[i].project.normalization.standardApplication, undefined);
    assert.equal(prepared.sections[i].scope.status, 'CURRENT');
  }
  const combined = await c.Stack3DAnalysis.analyze(prepared.sections, request(prepared.sections));
  assert.equal(combined.channels[0].groups[0].compatibility.status, 'COMPATIBLE');
  assert.equal(combined.channels[0].groups[0].statistics.n, 6);
  const selected = await c.Stack3DAnalysis.analyze(prepared.sections, request(prepared.sections, { mode: 'selected', sectionIds: ['s1'] }));
  assert.equal(selected.channels[0].groups[0].statistics.mean, 30);
  assert.equal(prepared.sections[0].evaluation.section.Dref, 20);
  assert.equal(JSON.stringify(f.projects), before);
  assert.deepEqual(f.entries.map(entry => Object.fromEntries(Object.entries(entry.rasters).map(([key, raster]) => [key, bits(raster.values)]))), rawBefore);
});

test('whole-group reference is independent of absent ROIs and preserves the existing per-pixel QC rules', async () => {
  const c = app(), f = fixture(c, [[10, 0, -2, NaN], [20, 20, 20, 20]]);
  f.projects[1].roi = { roi_items: {}, roi_names: {}, roi_show_flags: {} };
  const prepared = prepare(c, f);
  assert.equal(prepared.provenance.groups[0].Dref, 15);
  assert.deepEqual(Array.from(prepared.sections[0].evaluation.channels.ht.values), [10, NaN, NaN, NaN]);
  assert.deepEqual(Array.from(prepared.sections[0].evaluation.channels.da.values), [15, 30, 45, 60]);
  const result = await c.Stack3DAnalysis.analyze(prepared.sections, request(prepared.sections, { channels: ['5-HT'] }));
  assert.equal(result.channels[0].groups[0].counts.nIncluded, 1);
  assert.ok(result.channels[0].groups[0].exclusions.some(row => row.sectionId === 's2' && row.code === 'ROI_MISSING'));
});

test('a genuinely absent standard is skipped without substituting raw values into normalized plots', async () => {
  const c = app(), f = fixture(c, [[10, 10], [20, 20], null]), prepared = prepare(c, f);
  assert.equal(prepared.status, 'PARTIAL'); assert.ok(prepared.reasonCodes.includes('GRAPH_NORMALIZATION_NO_STANDARD'));
  assert.equal(prepared.provenance.groups[0].Dref, 15);
  assert.deepEqual(plain(prepared.derivedSectionIds), ['s1', 's2']);
  assert.equal(prepared.sections[2].evaluation.status, 'SKIPPED'); assert.equal(prepared.sections[2].channels.DA.normalized, null);
  const result = await c.Stack3DAnalysis.analyze(prepared.sections, request(prepared.sections));
  assert.equal(result.channels[0].groups[0].counts.nIncluded, 4);
  assert.equal(result.channels[0].groups[0].counts.includedSections, 2);
  assert.equal(result.channels[0].groups[0].unit, 'normalized a.u.');
  assert.equal(result.channels[0].unit, 'normalized a.u.');
  assert.ok(result.channels[0].groups[0].exclusions.some(row => row.sectionId === 's3' && row.code === 'NORMALIZATION_UNAVAILABLE'));
  const serotonin = await c.Stack3DAnalysis.analyze(prepared.sections, request(prepared.sections, { channels: ['5-HT'] }));
  assert.equal(serotonin.channels[0].groups[0].unit, '5-HT/D4-5-HT ratio');
  assert.equal(serotonin.channels[0].unit, '5-HT/D4-5-HT ratio');
});

test('registered but unusable D4 blocks a new group instead of silently changing the reference set', () => {
  const c = app(), f = fixture(c, [[10, 10], [0, 0]]), prepared = prepare(c, f);
  assert.equal(prepared.status, 'UNAVAILABLE'); assert.equal(prepared.derivedSectionIds.length, 0);
  assert.ok(prepared.reasonCodes.includes('GRAPH_NORMALIZATION_CALCULATION_UNAVAILABLE'));
  assert.ok(prepared.reasonCodes.includes('REFERENCE_PARTIAL'));
  assert.ok(prepared.sections.every(section => section.evaluation.profile === null && section.channels.DA.normalized === null));
});

test('incomplete group, unknown folder context, and mixed series cannot manufacture a smaller or fictitious scope', () => {
  const c = app(), f = fixture(c), source = f.load();
  const partial = prepare(c, f, source.slice(0, 2));
  assert.equal(partial.status, 'UNAVAILABLE'); assert.ok(partial.reasonCodes.includes('GRAPH_NORMALIZATION_INCOMPLETE_GROUP'));
  const noFolders = prepare(c, f, source, { folders: undefined });
  assert.ok(noFolders.reasonCodes.includes('GRAPH_NORMALIZATION_CONTEXT_MISSING'));
  assert.equal(noFolders.provenance.groups.length, 0);
  const rootOnly = fixture(c); rootOnly.projects[0].folderId = 'marmoset';
  assert.ok(prepare(c, rootOnly).reasonCodes.includes('GRAPH_NORMALIZATION_FOLDER_INVALID'));
  f.projects.push({ id: 'another-series', displayName: 'Cor_1_1', folderId: 'leaf-s1' });
  const mixed = prepare(c, f, source);
  assert.ok(mixed.reasonCodes.includes('GRAPH_NORMALIZATION_MIXED_SERIES'));
  assert.equal(mixed.derivedSectionIds.length, 0);
});

test('saved profiles, including invalidated profiles, are preserved and are never replaced by temporary defaults', async () => {
  const c = app(), f = fixture(c); attachSaved(c, f);
  f.projects[0].normalization.invalidated = { reason: 'raw-changed' };
  const source = f.load(), before = JSON.stringify(f.projects), prepared = prepare(c, f, source);
  assert.equal(prepared.status, 'SAVED'); assert.equal(prepared.provenance.transient, false);
  assert.equal(prepared.derivedSectionIds.length, 0);
  assert.deepEqual(plain(prepared.sections[0].project.normalization), plain(source[0].project.normalization));
  assert.equal(prepared.sections[0].project.normalization.revision, 7);
  assert.equal(prepared.sections[0].evaluation.status, 'UNAVAILABLE');
  assert.equal(prepared.sections[0].channels.DA.normalized, null);
  const result = await c.Stack3DAnalysis.analyze(prepared.sections, request(prepared.sections, { mode: 'selected', sectionIds: ['s1'] }));
  assert.equal(result.channels[0].groups[0].statistics.n, 0);
  assert.equal(JSON.stringify(f.projects), before);
});

test('partially configured groups retain saved values and leave missing profiles unavailable', () => {
  const c = app(), f = fixture(c); attachSaved(c, f);
  delete f.projects[2].normalization;
  const prepared = prepare(c, f);
  assert.equal(prepared.status, 'PARTIAL');
  assert.ok(prepared.reasonCodes.includes('GRAPH_NORMALIZATION_SAVED_PARTIAL'));
  assert.equal(prepared.derivedSectionIds.length, 0);
  assert.equal(prepared.sections[0].project.normalization.id, 'saved-profile');
  assert.equal(prepared.sections[2].evaluation.profile, null);
});

test('loaded local snapshots take precedence over later cloud metadata when deciding whether a profile exists', () => {
  const c = app(), f = fixture(c); attachSaved(c, f);
  const source = f.load(), cloud = plain(f.projects);
  for (const project of cloud) { delete project.normalization; delete project.normalizationBinding; }
  const prepared = prepare(c, f, source, { projects: cloud });
  assert.equal(prepared.status, 'SAVED'); assert.equal(prepared.derivedSectionIds.length, 0);
  assert.equal(prepared.sections[0].project.normalization.id, 'saved-profile');
  assert.equal(cloud[0].normalization, undefined);
});

test('separate actual folders retain independent references and existing graph compatibility blocks pooling them', async () => {
  const c = app(), f = fixture(c);
  f.folders.push({ id: 'sagittal-b', name: 'Sagittal B', parentId: 'marmoset' });
  f.folders.find(folder => folder.id === 'leaf-s3').parentId = 'sagittal-b';
  const prepared = prepare(c, f);
  assert.equal(prepared.provenance.groups.length, 2);
  assert.deepEqual(plain(prepared.provenance.groups.map(group => group.Dref)), [15, 40]);
  const result = await c.Stack3DAnalysis.analyze(prepared.sections, request(prepared.sections));
  assert.equal(result.channels[0].groups[0].compatibility.status, 'BLOCKED');
  assert.equal(result.channels[0].groups[0].statistics.n, 0);
});

test('ambiguous standard definitions and coordinate mismatches cannot create corrected graph data', () => {
  const c = app(), ambiguous = fixture(c);
  ambiguous.projects[0].molecules.push({ key: 'd4-other', name: '5-HT-d4', blobId: 'other' });
  ambiguous.entries[0].rasters['d4-other'] = { ...ambiguous.entries[0].rasters.d4 };
  const first = prepare(c, ambiguous);
  assert.equal(first.status, 'UNAVAILABLE'); assert.ok(first.reasonCodes.includes('D4_AMBIGUOUS'));
  const mismatch = fixture(c), loaded = mismatch.load();
  mismatch.entries[0].rasters.d4 = { W: 1, H: 1, values: new Float32Array([10]) };
  const second = prepare(c, mismatch, loaded);
  assert.equal(second.status, 'UNAVAILABLE'); assert.equal(second.derivedSectionIds.length, 0);
});

test('coronal and mouse series are not changed by the sagittal preparation helper', () => {
  const c = app(), f = fixture(c), source = f.load();
  for (const series of [{ id: 'legacy_marmoset', species: 'marmoset', plane: 'coronal' },
    { id: 'mouse_tissue_1set', species: 'mouse', plane: 'coronal' }]) {
    const result = prepare(c, f, source, { series });
    assert.equal(result.status, 'NOT_APPLICABLE'); assert.equal(result.derivedSectionIds.length, 0);
    assert.equal(result.sections[0].evaluation.profile, null); assert.equal(result.sections[0].channels.DA.normalized, null);
  }
});

test('shared correction prepares 3D display windows from the same corrected values used by ROI graphs', async () => {
  const c = app(), f = fixture(c, [[10, 10], [20, 20], null]);
  c.DisplayRange.setManual(f.projects[0], 'da', 'raw', 0, 100);
  c.DisplayRange.setManual(f.projects[0], 'da', 'normalized', 0, 50);
  c.DisplayRange.setStrategy(f.projects[1], 'da', 'normalized', 'common');
  const before = JSON.stringify(f.projects), source = f.load(), prepared = prepare(c, f, source);
  const views = source.map((section, index) => c.Stack3DGraphNormalization.viewSection(section, prepared.sections[index]));
  const first = views[0].channels.DA;
  assert.equal(first.normalized, prepared.sections[0].evaluation.channels.da.values, '3D and graphs share one numerical array');
  assert.equal(first.ranges.normalized.source, 'manual');
  assert.equal(first.ranges.normalized.min, 0); assert.equal(first.ranges.normalized.max, 50);
  assert.equal(first.ranges.normalized.nFinite, 2);
  assert.deepEqual(plain(first.ranges.raw), plain(source[0].channels.DA.ranges.raw));
  assert.equal(views[1].channels.DA.ranges.normalized.strategy, 'individual', 'a section window does not borrow a folder common window');
  assert.equal(views[1].channels.DA.ranges.normalized.actualMax, 15);
  assert.equal(views[2].channels.DA.normalized, null);
  assert.equal(views[2].channels.DA.ranges.normalized, undefined);
  const corrected = c.Stack3D.computeCommonRanges(views, 'normalized');
  const raw = c.Stack3D.computeCommonRanges(views, 'raw');
  assert.equal(corrected.DA.nFinite, 4); assert.equal(corrected.DA.actualMin, 7.5); assert.equal(corrected.DA.actualMax, 30);
  assert.deepEqual(plain(corrected.DA.memberIds), ['s1', 's2']);
  assert.deepEqual(plain(corrected.DA.normalizationGroups), [prepared.provenance.groups[0].groupId]);
  assert.deepEqual(plain(raw), plain(c.Stack3D.computeCommonRanges(source, 'raw')));
  assert.equal(prepared.provenance.groups[0].Dref, 15);
  c.Stack3D.computeCommonRanges(views.slice(0, 1), 'normalized');
  assert.equal(prepared.provenance.groups[0].Dref, 15, 'display visibility must not change the correction reference');
  const analyzed = await c.Stack3DAnalysis.analyze(prepared.sections, request(prepared.sections));
  assert.equal(analyzed.channels[0].groups[0].statistics.mean, 16.875);
  assert.equal(JSON.stringify(f.projects), before);
  assert.equal(source[0].channels.DA.normalized, null);
});

test('render views follow live poses while keeping temporary correction away from source and save metadata', () => {
  const c = app(), f = fixture(c), source = f.load(), prepared = prepare(c, f, source);
  const section = source[0], scientific = prepared.sections[0], originalProject = section.project;
  section.offsetXUm = 123; section.offsetYUm = -456; section.rotationDeg = 17; section.zIndex = 9;
  const view = c.Stack3DGraphNormalization.viewSection(section, scientific);
  assert.equal(view.offsetXUm, 123); assert.equal(view.offsetYUm, -456); assert.equal(view.rotationDeg, 17); assert.equal(view.zIndex, 9);
  assert.equal(view.project, scientific.project); assert.equal(view.evaluation, scientific.evaluation);
  assert.equal(view.channels, scientific.channels); assert.equal(view.scope, scientific.scope);
  assert.equal(view._images, section._images); assert.equal(view.rasters, section.rasters);
  assert.equal(view.sourceRevision, section.sourceRevision); assert.equal(view.sourceFingerprint, section.sourceFingerprint);
  assert.equal(section.project, originalProject); assert.equal(section.project.normalization, undefined);
  assert.equal(section.project.normalizationBinding, undefined); assert.equal(section.evaluation.profile, null);
  assert.equal(scientific.offsetXUm, 0, 'pose changes do not mutate the scientific snapshot');
  assert.equal(c.Stack3DGraphNormalization.viewSection(section, null), section);
  assert.throws(() => c.Stack3DGraphNormalization.viewSection(section, prepared.sections[1]), /一致しません/);
  assert.throws(() => c.Stack3DGraphNormalization.viewSection({ ...section, rasters: { ...section.rasters } }, scientific), /一致しません/);
  c.Stack3D.releaseSection(section);
  assert.equal(c.Stack3DGraphNormalization.viewSection(section, scientific), section);
  assert.equal(c.Stack3D.computeCommonRanges([section], 'normalized').DA.nFinite, 0, 'released sources cannot be revived through prepared data');
});

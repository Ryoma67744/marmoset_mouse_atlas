/* ROI comparison uses one read-only MSI snapshot. No display levels,
 * color ranges, Otsu thresholds or ST coordinates enter these calculations. */
(function (global) {
  'use strict';
  const N = global.Normalization, R = global.MSIRaster;
  const explain = codes => [...new Set(codes)].map(N.reasonText).join(' ');
  const missing = reason => ({
    n: null, mean: null, median: null, q1: null, q3: null, correctedN: null,
    correctedMean: null, coverage: null, method: '', unit: '', reason, correctedReason: reason,
    status: 'UNAVAILABLE', warnings: '', reasonCounts: {}, rawReasonCodes: [], reasonCodes: [],
    profileId: null, profileRevision: null
  });

  async function identity(project, evaluation, assessment) {
    // Reopening a condition after editing a polygon (including either boundary
    // of a virtual layer), a source grid, a value, or a correction must prompt
    // a new check. Presentation flags and display rotation are not inputs.
    const { commonRanges, ...normalization } = project.normalization || {};
    const polygons = Object.fromEntries(Object.entries(project.roi?.roi_items || {}).map(
      ([id, records]) => [id, [project.roi.roi_names?.[id] || id,
        Array.isArray(records) ? records.map(item => item?.poly_msi) : null]]));
    const content = N.stableStringify({
      id: project.id, rule: R.ROI_LAYER_RULE_VERSION, polygons,
      channels: project.molecules.map(m => [m.key, m.name, m.analyteId]),
      raw: evaluation.fingerprint, normalization, scope: assessment.status,
      correctionStatus: evaluation.status, errors: evaluation.reasonCodes
    });
    const bytes = await global.crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  }

  function summary(row, profile, channel) {
    const { distribution, raw, normalized } = row;
    const warnings = [];
    if (normalized.mean != null && row.reasonCodes.length) warnings.push(explain(row.reasonCodes));
    if (profile.scopeStatus && !['CURRENT', 'LEGACY', 'UNCONFIGURED'].includes(profile.scopeStatus)) {
      warnings.push(profile.scopeReason);
    }
    return {
      n: raw.n, mean: raw.mean, median: distribution?.median ?? null,
      q1: distribution?.q1 ?? null, q3: distribution?.q3 ?? null,
      // An unconfigured or invalid correction has no population to count.
      // A configured correction may have zero valid pixels in this ROI.
      correctedN: channel?.values ? row.nValid : null, correctedMean: normalized.mean,
      unit: row.unit, method: row.method, coverage: channel?.values ? row.coverage : null,
      status: row.status, warnings: warnings.join(' '),
      reason: raw.n ? '' : explain(row.rawReasonCodes),
      correctedReason: normalized.mean == null ? explain(row.reasonCodes) : '',
      reasonCounts: row.reasonCounts, reasonCodes: row.reasonCodes, rawReasonCodes: row.rawReasonCodes,
      profileId: profile.id, profileRevision: profile.revision
    };
  }

  // Optional descriptive check for 5-HT only. It must remain separate from
  // the saved calibration / QC and can never stand in for a missing correction.
  function ratioReader(project, rasters, keys) {
    const mapping = N.suggestMapping(project.molecules);
    const ht = rasters[mapping.ht], d4 = rasters[mapping.d4];
    const unavailable = reason => ({ positiveD4Mean: null, positiveD4N: null, positiveD4Reason: reason });
    if (!ht || !d4 || mapping.ht !== keys.get('5-HT') || mapping.d4 !== keys.get('D4-5-HT')) {
      return () => unavailable('5-HTとD4-5-HTの両方を一意に特定できません。');
    }
    // Absent axis metadata inherits the common native grid. Reject any
    // explicitly different dimensions, axes or spatial calibration.
    const grids = [project.grid, ht, d4, ...project.molecules
      .filter(m => m.key === mapping.ht || m.key === mapping.d4).map(m => m.grid)];
    for (const field of ['W', 'H', 'xs', 'ys', 'xCoordinates', 'yCoordinates', 'coordinateFingerprint', 'umPerPxX', 'umPerPxY']) {
      const values = grids.map(g => g?.[field]).filter(v => v != null);
      if (new Set(values.map(N.stableStringify)).size > 1) return () => unavailable(N.reasonText('COORDINATE_MISMATCH'));
    }
    return ({ mask, reason }) => {
      if (!mask) return unavailable(reason);
      let sum = 0, count = 0;
      for (let i = 0; i < mask.length; i++) {
        if (!mask[i] || !Number.isFinite(ht.values[i]) || !Number.isFinite(d4.values[i]) || d4.values[i] <= 0) continue;
        sum += ht.values[i] / d4.values[i];
        count++;
      }
      return { positiveD4Mean: count ? sum / count : null, positiveD4N: count,
        positiveD4Reason: count ? '' : reason || '5-HTが実測され、D4-5-HTが正の画素がありません。' };
    };
  }

  async function prepare(loaded) {
    const { project, nativeByBlob, moleculeKeys } = loaded;
    const section = Object.values(loaded.roiData.sections)[0];
    if (!section || section.source.projectId !== project.id) throw Error('MSI切片の識別情報が一致しません。');
    const { width, height } = section;
    const storage = global.ProjectStorage;
    // Existing normalization fingerprints include *all* project channels. If
    // a saved profile uses more than the four display channels, read those
    // additional immutable blobs by the IDs of the loaded revision only.
    const rasters = await N.loadRasters(project, { storage: {
      getValueRaster: id => nativeByBlob.has(id) ? nativeByBlob.get(id) :
        project.normalization ? storage.getValueRaster(id) : null
    } });
    const [folders, projects] = project.normalization?.scope
      ? await Promise.all([storage.listFolders?.(), storage.listProjects?.()]) : [];
    const context = global.NormalizationScope.resolveContext(project, folders, projects);
    const evaluation = N.evaluate(context.project, rasters), saved = evaluation.profile;
    const ratio = ratioReader(project, rasters, moleculeKeys);
    const fingerprint = await identity(project, evaluation, context.assessment);
    const profile = {
      id: saved?.id ?? null, revision: saved?.revision ?? null, schemaVersion: saved?.schemaVersion ?? null,
      methodVersion: saved?.methodVersion ?? null, qc: saved?.qc ?? null, status: evaluation.status,
      scopeStatus: context.assessment.status, scopeReason: context.assessment.reason
    };
    const rois = section.rois.map(({ id, name, region, kind, available, reason }) =>
      ({ id, name, region, kind, available, reason }));
    const definitions = R.roiDefinitions(project.roi);
    const byId = new Map(definitions.map(r => [r.key, r]));
    const byLayer = new Map(definitions.filter(r => r.kind === 'cortical-layer').map(r => ['L' + r.layer, r]));

    function select(roiId, layer) {
      if (roiId == null) return { mask: null, geometry: null, reason: 'MSI ROI未選択' };
      const masks = [];
      for (const [key, catalog, reason] of [[roiId, byId, '選択したMSI ROIがありません。'], [layer, byLayer, '層ROIなし']]) {
        if (!key) continue;
        if (!catalog.has(key)) return { mask: null, geometry: null, reason };
        const resolved = R.roiMask(catalog.get(key), width, height);
        if (!resolved.available) return { mask: null, geometry: null, reason: R.roiReasonText(resolved.reasonCodes) };
        masks.push(resolved.mask);
      }
      const mask = masks[0] || new Uint8Array(width * height);
      if (!masks.length) {
        // Whole measured field is the union of finite values in the four
        // comparison channels. A drawn ROI keeps unmeasured pixels in geometry.
        for (const values of nativeByBlob.values()) {
          for (let i = 0; i < mask.length; i++) if (Number.isFinite(values[i])) mask[i] = 1;
        }
      } else if (masks.length === 2) {
        for (let i = 0; i < mask.length; i++) mask[i] &= masks[1][i];
      }
      const geometry = mask.reduce((n, v) => n + v, 0);
      return { mask, geometry, reason: geometry ? '' : '選択したMSI範囲に画素がありません。' };
    }

    function measure(roiId, layer, molecules) {
      const range = select(roiId, layer), keys = molecules.map(id => moleculeKeys.get(id)).filter(Boolean);
      // The shared engine counts all finite pixels, applies saved QC and
      // computes exact quartiles. We don't need its optional point cloud.
      const rows = range.mask && keys.length ? N.quantifyRoi(context.project, rasters, evaluation, range.mask,
        { distribution: { mode: 'raw', keys, maxPoints: 2 } }) : [];
      const lookup = new Map(rows.map(row => [row.key, row]));
      const stats = Object.fromEntries(molecules.map(id => {
        const row = lookup.get(moleculeKeys.get(id));
        return [id, row ? summary(row, profile, evaluation.channels[row.key])
          : missing(range.reason || 'この分子の生信号が登録されていません。')];
      }));
      if (stats['5-HT']) Object.assign(stats['5-HT'], ratio(range));
      return { ...range, stats };
    }
    return { width, height, fingerprint, profile, rois, measure };
  }

  global.RoiMSI = Object.freeze({ prepare });
})(window);

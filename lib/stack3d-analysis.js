/* Read-only intensity analysis of loaded sections. No display or storage state is changed. */
(function (global) {
  'use strict';
  const MODES = ['selected', 'by-section', 'pooled'];
  const CHANNELS = ['DA', 'NE', '5-HT'];
  const ALL_MEASURED = Symbol('all-measured');
  const MAX_CACHE_ENTRIES = 1024, MAX_CACHE_BYTES = 16 * 1024 * 1024;
  let sectionCache = new WeakMap(), cacheLru = new Map(), cacheBytes = 0;
  const nameOf = value => String(value == null ? '' : value).normalize('NFC').trim();
  const unique = values => Array.from(new Set(values));
  const emptyStatistics = () => ({ mean: null, sd: null, n: 0 });
  const abort = signal => { if (signal && signal.aborted) { const error = new Error('解析を中止しました'); error.name = 'AbortError'; throw error; } };
  const yieldTask = () => typeof global.setTimeout === 'function' ? new Promise(resolve => global.setTimeout(resolve, 0)) : Promise.resolve();

  function parseSelection(text, sections) {
    const count = sections.length, source = String(text == null ? '' : text).trim();
    if (!source) throw new Error('対象切片を指定してください（例：5–20, 24, 30–35）。');
    const selected = new Set();
    for (const token of source.split(/[,、，]/)) {
      const match = token.trim().match(/^(\d+)\s*(?:[-–—−]\s*(\d+))?$/);
      if (!match) throw new Error('切片番号または範囲をカンマで区切って指定してください。');
      const first = Number(match[1]), last = match[2] === undefined ? first : Number(match[2]);
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last > count || last < first) {
        throw new Error(`切片番号は1〜${count}の昇順範囲で指定してください。`);
      }
      for (let i = first; i <= last; i++) selected.add(i);
    }
    const numbers = Array.from(selected).sort((a, b) => a - b);
    return { sectionIds: numbers.map(n => sections[n - 1].id), numbers, count: numbers.length };
  }

  function definitionsFor(section) {
    // roi_show_flags controls 3D presentation, not this independent analysis selection.
    return global.Stack3D.roiDefinitions(section, { groupByName: true }).filter(definition => nameOf(definition.name));
  }
  function regionCatalog(sections) {
    const found = new Map();
    for (const section of sections) for (const name of unique(definitionsFor(section).map(definition => nameOf(definition.name)))) {
      if (!found.has(name)) found.set(name, []);
      found.get(name).push(section.id);
    }
    return Array.from(found, ([name, sectionIds]) => ({ name, sectionIds, sectionCount: sectionIds.length }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  function clearCache() { sectionCache = new WeakMap(); cacheLru.clear(); cacheBytes = 0; }
  function forget(entry) {
    if (!cacheLru.delete(entry)) return;
    cacheBytes -= entry.mask.byteLength;
    if (entry.owner.get(entry.name) === entry) entry.owner.delete(entry.name);
  }
  function sampleEntry(section, roiName, sampleScope, catalog) {
    const allMeasured = sampleScope === 'all-measured', key = allMeasured ? ALL_MEASURED : roiName;
    const definitions = allMeasured ? [] : (catalog || definitionsFor(section)).filter(definition => nameOf(definition.name) === roiName);
    const definition = definitions.find(item => item.kind === 'cortical-layer') || definitions[0];
    if (!allMeasured && !definition) return null;
    const W = section.W, H = section.H;
    if (!Number.isSafeInteger(W) || !Number.isSafeInteger(H) || W < 1 || H < 1 || W * H > 16777216) throw new Error('切片の画素寸法が不正です。');
    const signature = JSON.stringify([W, H, definition && { kind: definition.kind, polys: definition.polys,
      outerPolys: definition.outerPolys, innerPolys: definition.innerPolys, boundaryChain: definition.boundaryChain,
      reasonCodes: definition.reasonCodes, sourceKeys: definition.sourceKeys, ruleVersion: definition.ruleVersion }]);
    let owner = sectionCache.get(section);
    if (!owner) { owner = new Map(); sectionCache.set(section, owner); }
    const old = owner.get(key);
    if (old && old.signature === signature && old.rasters === section.rasters && old.evaluation === section.evaluation) {
      cacheLru.delete(old); cacheLru.set(old, true); return old;
    }
    if (old) forget(old);
    const geometry = allMeasured ? { mask: new Uint8Array(W * H), available: true, reasonCodes: [], geometryQc: null }
      : global.MSIRaster.roiMask(definition, W, H);
    const mask = geometry.mask;
    if (allMeasured) {
      // This is a set of measured image coordinates, not an anatomical/tissue
      // ROI. Every molecule still contributes only its own finite values,
      // including measured zeros, independently of 3D visibility and thresholds.
      for (const molecule of section.project.molecules || []) {
        const raster = section.rasters[molecule.key];
        if (!raster || raster.W !== W || raster.H !== H || raster.values?.length !== mask.length) continue;
        for (let i = 0; i < mask.length; i++) if (Number.isFinite(raster.values[i])) mask[i] = 1;
      }
    }
    const rows = geometry.available ? global.Normalization.quantifyRoi(section.project, section.rasters, section.evaluation, mask) : [];
    const nGeometry = !geometry.available ? null : rows.length ? rows[0].nGeometry : mask.reduce((sum, value) => sum + value, 0);
    const entry = { owner, name: key, signature, mask, rows, nGeometry, geometry, definition, rasters: section.rasters, evaluation: section.evaluation };
    if (mask.byteLength <= MAX_CACHE_BYTES) {
      owner.set(key, entry); cacheLru.set(entry, true); cacheBytes += mask.byteLength;
      while (cacheLru.size > MAX_CACHE_ENTRIES || cacheBytes > MAX_CACHE_BYTES) forget(cacheLru.keys().next().value);
    }
    return entry;
  }

  function pixelRatioCompatibility(parts) {
    const signatures = new Set(), reasons = [];
    for (const part of parts) {
      const { section, channel, row } = part, profile = section.evaluation.profile, atlas = section.project.atlas;
      const target = profile?.targets?.find(item => item.key === row.key);
      const molecule = section.project.molecules?.find(item => item.key === row.key);
      const standard = section.project.molecules?.find(item => item.key === profile?.mapping?.d4);
      if (!global.Normalization.isPixelRatioProfile(profile) ||
        profile.methodVersion !== global.Normalization.PIXEL_RATIO_METHOD_VERSION ||
        !atlas?.seriesId || !target || target.method !== 'pixel_ratio' ||
        !molecule || target.analyteId !== (molecule.analyteId || molecule.name) ||
        target.analyteId !== channel.analyteId || channel.method !== 'pixel_ratio' ||
        channel.unit !== `${target.analyteName} / ${profile.standardAnalyteId} ratio` ||
        !['VALID', 'PROVISIONAL', 'PARTIAL'].includes(channel.status) ||
        !standard || !global.Normalization.isInternalStandard(standard) ||
        (standard.analyteId || standard.name) !== profile.standardAnalyteId ||
        profile.invalidated || profile.rawFingerprint !== section.evaluation.fingerprint ||
        profile.qc?.minD4 !== 0 || profile.qc.saturationD4 !== null || profile.qc.minCoverage !== 0 || profile.qc.enforceCoverage !== false ||
        profile.scope !== null || profile.reference !== null || profile.section !== null || profile.calibration !== null) {
        reasons.push('NORMALIZATION_INCOMPATIBLE'); continue;
      }
      if (profile.standardApplication?.method !== 'uniform_spray' || profile.standardApplication.confirmed !== true) {
        reasons.push('MEASUREMENT_COMPARABILITY_UNCONFIRMED');
      }
      // A local isotope ratio has no shared reference section or folder scope.
      // Identity is the dataset and calculation protocol, not per-section
      // profile IDs, raw fingerprints, raster sizes or physical calibration.
      signatures.add(global.Normalization.stableStringify({
        schemaVersion: profile.schemaVersion, methodVersion: profile.methodVersion,
        seriesId: atlas.seriesId, species: atlas.species || null,
        specimenId: atlas.specimenId || null, sourceSha256: atlas.sourceSha256 || null,
        standardAnalyteId: profile.standardAnalyteId, analyteId: target.analyteId,
        method: target.method, unit: channel.unit, qc: profile.qc,
        standardApplication: { method: profile.standardApplication?.method, confirmed: profile.standardApplication?.confirmed },
        batchId: profile.batchId || null, prepId: profile.prepId || null
      }));
    }
    if (signatures.size > 1) reasons.push('NORMALIZATION_INCOMPATIBLE');
    return { status: reasons.length ? 'BLOCKED' : 'COMPATIBLE', reasonCodes: unique(reasons) };
  }

  function normalizationCompatibility(parts, valueMode) {
    if (valueMode === 'raw') return { status: 'NOT_APPLICABLE', reasonCodes: [] };
    if (parts.length < 2) return { status: 'SINGLE_SECTION', reasonCodes: [] };
    if (parts.some(part => global.Normalization.isPixelRatioProfile(part.section.evaluation.profile))) {
      return pixelRatioCompatibility(parts);
    }
    const signatures = new Set(), reasons = [];
    for (const part of parts) {
      const profile = part.section.evaluation.profile, channel = part.channel;
      if (!profile || !profile.scope || !profile.scope.groupId) {
        reasons.push('NORMALIZATION_SCOPE_UNVERIFIED'); continue;
      }
      if (['MIXED', 'MOVED', 'COMPOSITION_CHANGED', 'UNCONFIGURED'].includes(part.section.scope && part.section.scope.status)) {
        reasons.push('NORMALIZATION_SCOPE_INCOMPATIBLE');
      }
      // Ds and k legitimately differ by section. They must not be equality gates.
      // Raw/geometry fingerprints also describe separate sections, not a shared reference.
      const reference = profile.reference || {};
      const entries = (reference.entries || []).map(entry => ({
        id: entry.memberId || entry.projectId, Ds: entry.Ds,
        rawFingerprint: entry.rawFingerprint, geometryFingerprint: entry.geometryFingerprint
      })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
      signatures.add(global.Normalization.stableStringify({
        schemaVersion: profile.schemaVersion, methodVersion: profile.methodVersion,
        id: profile.id, revision: profile.revision,
        scope: { groupId: profile.scope.groupId, type: profile.scope.type, depth: profile.scope.depth,
          includeDescendants: profile.scope.includeDescendants,
          memberIds: (profile.scope.memberIds || []).slice().sort() },
        method: channel.method, unit: channel.unit, quality: profile.quality,
        qc: profile.qc, batchId: profile.batchId || null, prepId: profile.prepId || null,
        Dref: profile.section && profile.section.Dref,
        reference: { kind: reference.kind, ids: (reference.projectIds || []).slice().sort(),
          roiNames: (reference.roiNames || []).map(nameOf).sort(), entries }
      }));
    }
    if (signatures.size > 1) reasons.push('NORMALIZATION_INCOMPATIBLE');
    return { status: reasons.length ? 'BLOCKED' : 'COMPATIBLE', reasonCodes: unique(reasons) };
  }

  function exclusion(section, code, reasonCodes) {
    return { sectionId: section.id, sectionName: section.name, code, reasonCodes: unique(reasonCodes && reasonCodes.length ? reasonCodes : [code]) };
  }
  function selectedSections(sections, request) {
    const ids = request.sectionIds === undefined ? sections.map(section => section.id) : request.sectionIds;
    if (!Array.isArray(ids)) throw new TypeError('sectionIds must be an array');
    const desired = new Set(ids);
    if (ids.some(id => !sections.some(section => section.id === id))) throw new Error('選択した切片が読み込まれていません。対象を確認してください。');
    const selected = sections.filter(section => desired.has(section.id));
    return request.mode === 'selected' ? selected.slice(0, 1) : selected;
  }

  /**
   * Analyze loaded immutable section snapshots. An optional async summarize(values,
   * {signal,maxPoints,includeUpperTailValues}) hook may transfer its private Float64Array to a Worker;
   * source raster buffers and cached masks are never passed to that hook.
   */
  async function analyze(sections, request, options) {
    options = options || {}; request = Object.assign({ mode: 'selected', valueMode: 'raw', sampleScope: 'roi',
      channels: global.Stack3D.analytesFor(sections) }, request || {});
    if (!MODES.includes(request.mode) || !['raw', 'normalized'].includes(request.valueMode)) throw new TypeError('解析モードが不正です。');
    if (!['roi', 'all-measured'].includes(request.sampleScope)) throw new TypeError('解析する画素の範囲が不正です。');
    const display = global.SectionDisplay;
    const qc = sections.some(section => display?.isSet3?.(section));
    if (qc && (!sections.every(display.isSet3) || request.mode !== 'selected' || request.valueMode !== 'raw' || request.sampleScope !== 'roi')) {
      throw new TypeError('Set3の登録確認には選択した1切片のROI内の未補正値だけを使用できます。');
    }
    const knownChannels = qc ? display.SET3.channels : [...CHANNELS, ...(global.Stack3D.MOUSE_ANALYTES || [])];
    if (!Array.isArray(request.channels) || request.channels.some(key => !knownChannels.includes(key))) throw new TypeError('解析分子が不正です。');
    const maxPoints = options.maxPoints === undefined ? 2000 : options.maxPoints;
    if (!Number.isInteger(maxPoints) || maxPoints < 2) throw new RangeError('maxPoints must be at least 2');
    if (!global.IntensityAxis) throw new Error('Load intensity-axis.js before analyzing intensities.');
    abort(options.signal);
    const selected = selectedSections(sections, request), channels = unique(request.channels);
    if (selected.some(section => section.released)) throw new Error('切片データが解放されています。再読込してください。');
    const allMeasured = request.sampleScope === 'all-measured';
    // Reuse one immutable geometry snapshot per section for every layer and
    // molecular channel in this analysis. Boundary masks are shared as well.
    const catalogs = new Map(selected.map(section => [section, allMeasured ? [] : definitionsFor(section)]));
    const knownDefinitions = Array.from(catalogs.values()).flat();
    const defaultNames = unique(knownDefinitions.map(definition => definition.name)).sort((a, b) => a.localeCompare(b));
    const roiNames = allMeasured ? [] : unique((request.roiNames === undefined ? defaultNames : request.roiNames)
      .map(name => global.MSIRaster.roiCanonicalName(name, knownDefinitions))).filter(Boolean);
    if (!allMeasured && request.mode === 'by-section' && roiNames.length !== 1) throw new Error('切片別比較ではROIを1つ選択してください。');
    const selection = { sectionIds: selected.map(section => section.id), names: selected.map(section => section.name),
      numbers: selected.map(section => sections.indexOf(section) + 1), count: selected.length };
    const layerDefinitions = allMeasured ? [] : selected.flatMap(section => catalogs.get(section).filter(definition => definition.kind === 'cortical-layer')
      .map(definition => ({ sectionId: section.id, key: definition.key, name: definition.name, definition: definition.definition,
        sourceKeys: definition.sourceKeys, outerKeys: definition.outerKeys, innerKeys: definition.innerKeys, ruleVersion: definition.ruleVersion })));
    const result = { mode: request.mode, valueMode: request.valueMode, sampleScope: request.sampleScope, selection, roiNames, channels: [],
      layerRuleVersion: layerDefinitions.length ? global.MSIRaster.ROI_LAYER_RULE_VERSION : null, layerDefinitions };
    const specifications = request.mode === 'by-section'
      ? selected.map(section => ({ key: section.id, name: section.name, roiName: allMeasured ? null : roiNames[0], sections: [section], sectionId: section.id }))
      : (allMeasured ? [null] : roiNames).map(roiName => ({ key: allMeasured ? '__all_measured__' : roiName,
        name: allMeasured ? 'Whole measured pixels' : roiName, roiName, sections: selected,
        ...(request.mode === 'selected' && selected[0] ? { sectionId: selected[0].id } : {}) }));
    let completed = 0;
    const total = specifications.length * channels.length;
    if (options.onProgress) options.onProgress({ completed, total });
    for (const analyte of channels) {
      const output = { key: analyte, name: qc ? display.SET3.labels[analyte] : analyte, unit: request.valueMode === 'raw' ? 'Intensity (a.u.)' : '補正値（単位未確定）',
        status: 'UNAVAILABLE', compatibility: { status: 'NOT_APPLICABLE', reasonCodes: [] }, groups: [] };
      // All groups within one molecular plot share a numerical axis. Verify the whole
      // comparison, including disjoint ROIs that each occur in only one section.
      const comparisonParts = [];
      const temporaryTails = new Map();
      for (const spec of specifications) {
        abort(options.signal);
        const counts = { targetSections: spec.sections.length, roiSections: 0, includedSections: 0,
          nGeometry: 0, nMeasured: 0, nValid: 0, nIncluded: 0 };
        const group = { key: spec.key, name: spec.name, roiName: spec.roiName, sampleScope: request.sampleScope, sectionIds: spec.sections.map(section => section.id),
          ...(spec.sectionId ? { sectionId: spec.sectionId } : {}), distribution: null, statistics: emptyStatistics(),
          counts, exclusions: [], status: 'UNAVAILABLE', unit: output.unit, warnings: [], roiKind: allMeasured ? 'all-measured' : 'normal',
          roiDefinition: '', sourceRoiKeys: [], geometryReasonCodes: [], geometryQc: [], roiRuleVersion: null,
          // null preserves the existing absent-ROI contract; false means an
          // existing definition failed geometry checks in every available section.
          geometryAvailable: null };
        const parts = [];
        for (const section of spec.sections) {
          abort(options.signal);
          const entry = sampleEntry(section, spec.roiName, request.sampleScope, catalogs.get(section));
          if (!entry) { group.exclusions.push(exclusion(section, 'ROI_MISSING')); continue; }
          counts.roiSections++;
          if (entry.definition) {
            group.roiKind = entry.definition.kind; group.roiDefinition = entry.definition.definition;
            group.sourceRoiKeys = unique([...group.sourceRoiKeys, ...entry.definition.sourceKeys]); group.roiRuleVersion = entry.definition.ruleVersion;
          }
          group.geometryReasonCodes = unique([...group.geometryReasonCodes, ...entry.geometry.reasonCodes]);
          group.geometryQc.push({ sectionId: section.id, available: entry.geometry.available, reasonCodes: entry.geometry.reasonCodes,
            ...(entry.geometry.geometryQc || {}) });
          if (!entry.geometry.available) {
            if (group.geometryAvailable !== true) group.geometryAvailable = false;
            group.exclusions.push(exclusion(section, 'ROI_GEOMETRY_UNAVAILABLE', entry.geometry.reasonCodes)); continue;
          }
          group.geometryAvailable = true;
          counts.nGeometry += entry.nGeometry;
          const mapped = section.channels[analyte], row = mapped && entry.rows.find(row => row.key === mapped.key);
          if (!row) { group.exclusions.push(exclusion(section, 'CHANNEL_MISSING')); continue; }
          const channel = section.evaluation.channels[mapped.key];
          counts.nMeasured += row.nMeasured;
          const corrected = request.valueMode === 'normalized', statistic = corrected ? row.normalized : row.raw;
          counts.nValid += corrected ? row.nValid : row.raw.n;
          const values = corrected ? channel && channel.values : section.rasters[mapped.key] && section.rasters[mapped.key].values;
          const reasons = corrected ? row.reasonCodes : row.rawReasonCodes;
          if (corrected && !global.Normalization.isCorrectedChannel(channel)) {
            group.exclusions.push(exclusion(section, 'NORMALIZATION_UNAVAILABLE', reasons)); continue;
          }
          if (!values || !statistic.n || !Number.isFinite(statistic.mean)) {
            group.exclusions.push(exclusion(section, corrected ? 'NORMALIZATION_UNAVAILABLE' : 'NO_MEASURED_PIXELS', reasons)); continue;
          }
          const unit = corrected ? channel.unit : 'Intensity (a.u.)';
          const part = { section, entry, row, channel, values, n: statistic.n, unit };
          // Only accepted values establish the unit. A later skipped standard
          // must not relabel an already corrected pool as raw intensity.
          parts.push(part); comparisonParts.push(part); group.unit = unit;
          // Yield even within a pooled group, allowing rapid condition changes to cancel.
          await yieldTask(); abort(options.signal);
        }
        group.compatibility = normalizationCompatibility(parts, request.valueMode);
        if (group.compatibility.status === 'BLOCKED') {
          group.status = 'BLOCKED';
          for (const part of parts) group.exclusions.push(exclusion(part.section, 'NORMALIZATION_INCOMPATIBLE', group.compatibility.reasonCodes));
        } else if (parts.length) {
          const n = parts.reduce((sum, part) => sum + part.n, 0), pooled = new Float64Array(n);
          let offset = 0;
          for (const part of parts) {
            const mask = part.entry.mask, values = part.values;
            for (let i = 0; i < mask.length; i++) if (mask[i] && Number.isFinite(values[i])) pooled[offset++] = values[i];
          }
          if (offset !== n) throw new Error('画素数とROI集計が一致しません。再読込して確認してください。');
          group.statistics = global.Normalization.statistics(pooled);
          const summary = await (options.summarize
            ? options.summarize(pooled, { signal: options.signal, maxPoints, includeUpperTailValues: true })
            : global.RoiDistribution.summarize(pooled, { maxPoints, includeUpperTailValues: true }));
          abort(options.signal);
          if (summary) {
            const { upperTailValues, ...distribution } = summary;
            group.distribution = distribution;
            temporaryTails.set(group, upperTailValues);
          }
          counts.includedSections = parts.length; counts.nIncluded = n;
          const partial = group.exclusions.length || parts.some(part => request.valueMode === 'raw' ? part.row.rawStatus === 'PARTIAL' : part.row.status === 'PARTIAL');
          group.status = partial ? 'PARTIAL' : request.valueMode === 'normalized' && parts.some(part => part.row.status === 'PROVISIONAL') ? 'PROVISIONAL' : 'VALID';
          group.reasonCodes = unique(parts.flatMap(part => request.valueMode === 'normalized' ? part.row.reasonCodes : part.row.rawReasonCodes));
          if (parts.length > 1) group.warnings.push('PIXEL_WEIGHTED');
          if (new Set(parts.map(part => `${part.section.umPerPxX}:${part.section.umPerPxY}`)).size > 1) group.warnings.push('MIXED_PIXEL_SIZE');
        }
        if (group.geometryAvailable === false) {
          // Unknown geometry is not an observed empty region. Retain section
          // counts/exclusions, but leave all pixel counts unavailable.
          counts.nGeometry = null; counts.nMeasured = null; counts.nValid = null; counts.nIncluded = null;
        }
        if (group.unit) output.unit = group.unit;
        output.groups.push(group); completed++;
        if (options.onProgress) options.onProgress({ completed, total });
        await yieldTask(); abort(options.signal);
      }
      if (request.mode !== 'selected') {
        const distinctParts = Array.from(new Map(comparisonParts.map(part => [part.section.id, part])).values());
        const comparison = normalizationCompatibility(distinctParts, request.valueMode);
        if (comparison.status === 'BLOCKED') for (const group of output.groups) {
          if (!group.distribution) continue;
          group.compatibility = comparison; group.distribution = null; group.statistics = emptyStatistics();
          group.counts.nIncluded = 0; group.counts.includedSections = 0; group.status = 'BLOCKED';
          for (const id of group.sectionIds) {
            const section = selected.find(section => section.id === id);
            if (section && !group.exclusions.some(row => row.sectionId === id)) {
              group.exclusions.push(exclusion(section, 'NORMALIZATION_INCOMPATIBLE', comparison.reasonCodes));
            }
          }
        }
      }
      const blocked = output.groups.filter(group => group.status === 'BLOCKED');
      const available = output.groups.filter(group => group.distribution);
      // Normalized comparison filtering above can invalidate otherwise valid
      // individual groups. Resolve the common axis only from the final groups.
      const autoDomain = global.IntensityAxis.autoDomain(available.map(group => group.distribution));
      output.plot = { autoDomain };
      for (const group of available) {
        const distribution = group.distribution, tail = temporaryTails.get(group);
        if (distribution.max <= autoDomain[1]) distribution.aboveAutoCount = 0;
        else {
          if (!tail || tail.length !== distribution.upperTailCount) throw new Error('Exact upper-tail values are required for automatic-axis counts.');
          distribution.aboveAutoCount = global.IntensityAxis.countAbove(tail, autoDomain[1]);
        }
      }
      temporaryTails.clear();
      output.compatibility = { status: blocked.length ? 'BLOCKED' : request.valueMode === 'raw' ? 'NOT_APPLICABLE' : 'COMPATIBLE',
        reasonCodes: unique(blocked.flatMap(group => group.compatibility.reasonCodes)) };
      output.status = available.length ? (available.length < output.groups.length || available.some(group => group.status === 'PARTIAL') ? 'PARTIAL'
        : available.some(group => group.status === 'PROVISIONAL') ? 'PROVISIONAL' : 'VALID') : blocked.length ? 'BLOCKED' : 'UNAVAILABLE';
      result.channels.push(output);
    }
    return result;
  }

  global.Stack3DAnalysis = { parseSelection, regionCatalog, analyze, clearCache };
})(typeof window !== 'undefined' ? window : globalThis);

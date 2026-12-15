/* Serial section data and display. Z is an ordinal display axis. */
(function (global) {
  'use strict';
  const ANALYTES = Object.freeze(['DA', 'NE', '5-HT']);
  const MOUSE_ANALYTES = Object.freeze(['GABA-DPP', 'Histamine-DPP', 'Dopamine-DPP', 'Norepinephrine-DPP', 'Serotonin-DPP', 'Serotonin-d4-DPP']);
  const { SET3, isSet3 = () => false } = global.SectionDisplay;
  const KNOWN_ANALYTES = Object.freeze([...new Set([...ANALYTES, ...MOUSE_ANALYTES, ...(SET3?.channels || [])])]);
  const referenceCache = [];
  const referenceQueue = [];
  let activeReferenceLoads = 0;
  function enqueueReferenceLoad(run) {
    return new Promise((resolve, reject) => {
      referenceQueue.push({ run, resolve, reject });
      drainReferenceLoads();
    });
  }
  function drainReferenceLoads() {
    while (activeReferenceLoads < 2 && referenceQueue.length) {
      const job = referenceQueue.shift(); activeReferenceLoads++;
      Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => {
        activeReferenceLoads--; drainReferenceLoads();
      });
    }
  }
  const number = (value, fallback) => Number.isFinite(Number(value)) && value != null && value !== '' ? Number(value) : fallback;
  const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
  function nameOf(project) { return typeof project === 'string' ? project : String(project && (project.displayName || project.name) || ''); }
  function planeOf(value) {
    const project = value && (value.project || value), declared = project && project.plane;
    if (declared != null && String(declared).trim()) return String(declared).trim().toLowerCase();
    return /^Sag[_-]\d+[_-]\d+(?=$|[\s_.(\-])/i.test(nameOf(project).trim()) ? 'sagittal' : 'coronal';
  }
  function seriesOf(value) {
    const project = value && (value.project || value), atlas = project && project.atlas, plane = planeOf(project);
    if (!atlas || !atlas.seriesId) return { id: plane === 'sagittal' ? 'legacy_marmoset_sagittal' : 'legacy_marmoset',
      name: plane === 'sagittal' ? 'Marmoset / Sagittal' : 'Marmoset', species: 'marmoset', coordinateMode: 'physical', plane };
    return { id: String(atlas.seriesId), name: String(atlas.seriesName || atlas.seriesId),
      species: String(atlas.species || ''), coordinateMode: atlas.coordinateMode === 'pixel' ? 'pixel' : 'physical', plane };
  }
  function analyteLabel(id, series) {
    return isSet3(series) && Object.hasOwn(SET3.labels, id) ? SET3.labels[id] : String(id || '');
  }
  function analytesFor(values) {
    const items = Array.isArray(values) ? values : values ? [values] : [], found = new Set();
    for (const item of items) {
      const project = item && (item.project || item);
      if (!project?.atlas) { ANALYTES.forEach(id => found.add(id)); continue; }
      for (const id of Object.keys(item.channels || channelMap(project.molecules, project))) found.add(id);
    }
    const available = items.length && items.every(isSet3) ? SET3.channels : KNOWN_ANALYTES;
    return available.filter(id => found.has(id));
  }
  function naturalCor(project) {
    if (project && typeof project === 'object' && project.atlas) {
      const atlas = project.atlas, section = number(atlas.sectionNumber, NaN);
      if (!atlas.seriesId || !Number.isSafeInteger(section) || section < 1 ||
          (project.plane && project.plane !== 'coronal')) return null;
      return { group: 0, section, canonical: String(atlas.seriesId) + ':' + section };
    }
    const match = nameOf(project).trim().match(/^Cor[_-](\d+)[_-](\d+)(?=$|[\s_.(\-])/i);
    return match ? { group: Number(match[1]), section: Number(match[2]), canonical: 'Cor_' + Number(match[1]) + '_' + Number(match[2]) } : null;
  }
  function sortCoronal(projects) {
    return (projects || []).filter(p => naturalCor(p)).slice().sort((a, b) => {
      const x = naturalCor(a), y = naturalCor(b);
      return seriesOf(a).id.localeCompare(seriesOf(b).id) || x.group - y.group || x.section - y.section ||
        nameOf(a).localeCompare(nameOf(b)) || String(a.id || '').localeCompare(String(b.id || ''));
    });
  }
  // Keep the Cor-only APIs above for existing consumers. New serial views use
  // this order without assigning an anatomical direction to legacy Sag names.
  function naturalSection(project) {
    const plane = planeOf(project);
    if (!['coronal', 'sagittal'].includes(plane)) return null;
    if (project && typeof project === 'object' && project.atlas) {
      const atlas = project.atlas, value = atlas.sectionNumber, section = number(value, NaN);
      if (typeof atlas.seriesId !== 'string' || !atlas.seriesId.trim() ||
          !['number', 'string'].includes(typeof value) || !Number.isSafeInteger(section) || section < 1) return null;
      return { group: 0, section, canonical: String(atlas.seriesId) + ':' + section };
    }
    const match = nameOf(project).trim().match(/^(Cor|Sag)[_-](\d+)[_-](\d+)(?=$|[\s_.(\-])/i);
    if (!match || (match[1].toLowerCase() === 'sag' ? 'sagittal' : 'coronal') !== plane) return null;
    const group = Number(match[2]), section = Number(match[3]);
    return Number.isSafeInteger(group) && Number.isSafeInteger(section)
      ? { group, section, canonical: (plane === 'sagittal' ? 'Sag_' : 'Cor_') + group + '_' + section } : null;
  }
  function sortSections(projects) {
    return (projects || []).filter(p => naturalSection(p)).slice().sort((a, b) => {
      const x = naturalSection(a), y = naturalSection(b);
      return seriesOf(a).id.localeCompare(seriesOf(b).id) || x.group - y.group || x.section - y.section ||
        nameOf(a).localeCompare(nameOf(b)) || String(a.id || '').localeCompare(String(b.id || ''));
    });
  }
  function alias(value) { return String(value || '').normalize('NFKC').replace(/^MSI[_-]/i, '').toLowerCase().replace(/[\s_\-‐‑‒–—―ー]/g, ''); }
  function channelMap(molecules, series) {
    const accepted = { DA: ['da', 'dopamine'], NE: ['ne', 'norepinephrine', 'noradrenaline'], '5-HT': ['5ht', 'serotonin', '5hydroxytryptamine'] };
    const result = {}, qc = isSet3(series);
    for (const analyte of qc ? SET3.channels : KNOWN_ANALYTES) {
      // Explicit identity keeps the derivative and isotope-labelled signal
      // distinct. Legacy names still resolve exactly as before.
      let found = (molecules || []).filter(m => m.analyteId === analyte);
      const explicit = found.length > 0;
      if (!found.length && qc) found = (molecules || []).filter(m => !m.analyteId &&
        [SET3.labels[analyte], analyte].includes(m.name || m.key));
      if (!found.length && !qc && accepted[analyte]) found = (molecules || []).filter(m => !m.analyteId && accepted[analyte].includes(alias(m.name || m.key)));
      if (!found.length && analyte === 'NE') found = (molecules || []).filter(m => !m.analyteId && alias(m.name || m.key) === 'na');
      if (found.length > 1 && !explicit) {
        const exact = found.filter(m => alias(m.name || m.key) === alias(analyte));
        if (exact.length === 1) found = exact;
      }
      if (found.length > 1) throw new Error(analyte + ' に対応する分子が複数あります。分子名を確認してください。');
      if (found.length) result[analyte] = found[0];
    }
    return result;
  }
  function geometry(project) {
    const grid = project.grid || {}, W = number(grid.W, NaN), H = number(grid.H, NaN);
    if (!Number.isSafeInteger(W) || !Number.isSafeInteger(H) || W < 1 || H < 1 || W * H > 16777216) throw new Error('MSI グリッドの寸法が不正です');
    const coordinateMode = seriesOf(project).coordinateMode, rotation = isSet3(project) ? global.SectionDisplay.displayRotation(project) : project.rotation || {}, placement = project.stack3d || {};
    if (isSet3(project) && (coordinateMode !== 'physical' || planeOf(project) !== 'coronal')) {
      throw new Error('Set3の断面またはXY画素サイズの単位が一致しません。');
    }
    if (coordinateMode === 'pixel') {
      if (placement.coordinateMode && placement.coordinateMode !== 'pixel') throw new Error('切片と配置の座標単位が一致しません');
      // Pixels are a display coordinate, never an invented physical pitch.
      // Placement is world-Y-up, counterclockwise, about the image centre.
      return { W, H, coordinateMode, unitLabel: 'px', umPerPxX: null, umPerPxY: null,
        scenePitchX: 1, scenePitchY: 1, previewPitchX: 1, previewPitchY: 1,
        sceneWidth: W, sceneHeight: H, displaySpacing: number(project.atlas.displaySpacing, 2),
        angleDeg: number(rotation.all, 0) + number(rotation.msi, 0),
        heAngleDeg: number(rotation.all, 0) + number(rotation.he, 0),
        offsetXPx: number(placement.offsetXPx, 0), offsetYPx: number(placement.offsetYPx, 0), rotationDeg: number(placement.rotationDeg, 0) };
    }
    const pitch = project.world_coords && project.world_coords.msi_um_per_px || {};
    const umPerPxX = number(grid.umPerPxX, number(pitch.x, NaN)), umPerPxY = number(grid.umPerPxY, number(pitch.y, NaN));
    if (!(umPerPxX > 0) || !(umPerPxY > 0)) throw new Error('XY 画素サイズが未設定です。Master で設定してください。');
    return { W, H, coordinateMode, unitLabel: 'mm', umPerPxX, umPerPxY,
      scenePitchX: umPerPxX / 1000, scenePitchY: umPerPxY / 1000, previewPitchX: umPerPxX, previewPitchY: umPerPxY,
      sceneWidth: W * umPerPxX / 1000, sceneHeight: H * umPerPxY / 1000,
      widthMm: W * umPerPxX / 1000, heightMm: H * umPerPxY / 1000,
      // The existing Viewer applies CCW90 twice. Camera pan/zoom is excluded.
      angleDeg: number(rotation.all, 0) + number(rotation.msi, 0) - 180,
      heAngleDeg: number(rotation.all, 0) + number(rotation.he, 0) - 180,
      offsetXUm: number(placement.offsetXUm, 0), offsetYUm: number(placement.offsetYUm, 0), rotationDeg: number(placement.rotationDeg, 0) };
  }
  function scenePlacement(section, he) {
    const angle = number(he ? section.heAngleDeg : section.angleDeg, 0), rotation = number(section.rotationDeg, 0);
    // Pixel stacks register raw MSI coordinates directly in world XY. Viewer
    // display rotations belong only to the 2D previews, not this saved pose.
    // HE planes are already warped into raw MSI coordinates by T_he_to_msi.
    return section.coordinateMode === 'pixel'
      ? { x: number(section.offsetXPx, 0), y: number(section.offsetYPx, 0), angleDeg: rotation }
      : { x: number(section.offsetXUm, 0) / 1000, y: -number(section.offsetYUm, 0) / 1000, angleDeg: -(angle + rotation) };
  }
  function previewPitch(section) {
    return section.coordinateMode === 'pixel' ? { x: 1, y: 1 }
      : { x: section.umPerPxX, y: section.umPerPxY };
  }
  function createSection(project, rasters, options) {
    const opts = options || {}, shape = geometry(project), mappings = channelMap(project.molecules, project);
    // Set3 lacks the D4 reference. Ignore any legacy profile in an imported
    // project without rewriting it or borrowing a reference from another series.
    const qc = isSet3(project);
    const context = global.NormalizationScope.resolveContext(qc ? { ...project, normalization: null } : project, opts.folders, opts.projects);
    const effective = context.project, evaluation = global.Normalization.evaluate(effective, rasters);
    // DisplayRange migrates presentation preferences in place. Work only on a
    // separate copy: neither opening 3D nor changing its controls edits 2D state.
    const displayProject = Object.assign({}, effective, { layerDisplay: copy(project.layerDisplay || {}), valueDisplay: copy(project.valueDisplay || {}) });
    global.DisplayRange.prepareProject(displayProject);
    const channels = {};
    for (const analyte of analytesFor(project)) {
      const molecule = mappings[analyte]; if (!molecule) continue;
      const raster = rasters[molecule.key];
      if (!raster || !raster.values || raster.W !== shape.W || raster.H !== shape.H || raster.values.length !== shape.W * shape.H) {
        throw new Error(analyte + ' のラスタが欠損、または座標数が一致しません');
      }
      const corrected = evaluation.channels[molecule.key], ranges = {};
      for (const mode of qc ? ['raw'] : ['raw', 'normalized']) {
        const values = mode === 'raw' ? raster.values : corrected && corrected.values;
        if (!values) continue;
        const state = global.DisplayRange.layerState(displayProject, molecule.key, mode);
        // Individual includes the saved manual window, but never borrows a
        // folder-wide common window while claiming to be section-specific.
        if (state.strategy === 'common') state.strategy = 'individual';
        ranges[mode] = global.DisplayRange.resolve({ project: displayProject, key: molecule.key, mode,
          values, channel: corrected, rawFingerprint: evaluation.fingerprint });
      }
      const settings = project.layerDisplay && project.layerDisplay[molecule.key] || {};
      channels[analyte] = { key: molecule.key, name: molecule.name, raw: raster.values,
        normalized: qc ? null : corrected && corrected.values || null, corrected, ranges,
        opacity: settings.applyOpacity === false ? 1 : number(settings.opacity, 1) };
    }
    if (!Object.keys(channels).length) throw new Error('表示できる分子の測定ラスタがありません');
    return Object.assign({ id: project.id, name: nameOf(project), project, channels, rasters, evaluation, scope: context.assessment,
      sourceRevision: project.updatedAt || null, sourceFingerprint: evaluation.fingerprint, _storage: opts.storage || global.ProjectStorage,
      _images: new Map(), released: false }, shape);
  }
  async function loadSections(projects, options) {
    const opts = options || {}, storage = opts.storage || global.ProjectStorage;
    let folders = opts.folders;
    if (folders === undefined && storage && storage.listFolders) folders = await storage.listFolders();
    const ordered = sortSections(projects), sections = [], errors = [];
    const series = new Set(ordered.map(project => { const s = seriesOf(project); return JSON.stringify([s.id, s.species, s.coordinateMode, s.plane]); }));
    if (series.size > 1) throw new Error('異なる系列・断面・座標単位の切片は同じ3Dに読み込めません。系列を選択してください。');
    const seen = new Set();
    for (const project of ordered) {
      const key = naturalSection(project).canonical;
      if (seen.has(key)) throw new Error('同じ切片番号が複数あるため、配置順を確定できません：' + key);
      seen.add(key);
    }
    for (let i = 0; i < ordered.length; i++) {
      if (opts.signal && opts.signal.aborted) throw new Error('3D データの読み込みを中止しました');
      const project = ordered[i];
      try {
        const rasters = await global.Normalization.loadRasters(project, { storage });
        sections.push(createSection(project, rasters, { storage, folders, projects: opts.allProjects || projects }));
      } catch (error) { errors.push({ id: project.id, name: nameOf(project), message: error.message }); }
      if (opts.onProgress) opts.onProgress({ completed: i + 1, total: ordered.length, loaded: sections.length, project, errors: errors.slice() });
      // Yield between sections so progress and cancellation remain responsive.
      if (typeof global.requestAnimationFrame === 'function') await new Promise(resolve => global.setTimeout(resolve, 0));
    }
    sections.forEach((section, index) => {
      section.index = index;
      // Explicit section numbers retain the ordinal gap if a section was
      // omitted or could not be loaded. Legacy name-based stacks compact gaps.
      section.zIndex = section.project.atlas ? section.project.atlas.sectionNumber - 1 : index;
    });
    sections.errors = errors;
    return sections;
  }
  function usableChannel(section, analyte, mode) {
    const channel = section.channels[analyte];
    if (!channel || section.released) return null;
    if (mode !== 'normalized') return channel;
    if (isSet3(section)) return null;
    return channel.normalized && channel.corrected && ['VALID', 'PROVISIONAL', 'PARTIAL'].includes(channel.corrected.status) ? channel : null;
  }
  function computeCommonRanges(sections, mode) {
    mode = mode === 'normalized' ? 'normalized' : 'raw';
    const ranges = {};
    for (const analyte of analytesFor(sections)) {
      const arrays = [], memberIds = [], normalizationGroups = new Set(); let size = 0;
      for (const section of sections) {
        const channel = usableChannel(section, analyte, mode); if (!channel) continue;
        const values = channel[mode]; arrays.push(values); size += values.length; memberIds.push(section.id);
        const scope = section.project.normalization && section.project.normalization.scope;
        if (mode === 'normalized' && scope) normalizationGroups.add(scope.groupId);
      }
      const pooled = new Float64Array(size); let offset = 0;
      for (const values of arrays) { pooled.set(values, offset); offset += values.length; }
      ranges[analyte] = Object.assign(global.DisplayRange.stats(pooled), { mode, analyte, memberIds,
        normalizationGroups: Array.from(normalizationGroups), source: '3d-series', strategy: 'common' });
    }
    return ranges;
  }
  // Section instances own immutable raw raster snapshots until release. Never
  // use the selected molecule, its normalized validity or ROI as a footprint.
  const edgeMaskCache = new WeakMap();
  function hideOuterEdge(section, result, width) {
    if (!width) return;
    let mask = edgeMaskCache.get(section);
    if (!mask || mask.bandWidth !== width) {
      if (!global.Stack3DEdgeMask) throw new Error('外周表示マスクを読み込めませんでした');
      mask = global.Stack3DEdgeMask.fromSection(section, width);
      if (mask.status !== 'available') throw new Error(`外周表示マスクを計算できませんでした：${mask.reason}`);
      edgeMaskCache.set(section, mask);
    }
    for (const canvas of [result.canvas, result.previewCanvas]) {
      const ctx = canvas.getContext('2d'), image = ctx.getImageData(0, 0, section.W, section.H);
      for (let i = 0; i < mask.hiddenMask.length; i++) if (mask.hiddenMask[i]) image.data[i * 4 + 3] = 0;
      ctx.putImageData(image, 0, 0);
      if (canvas === result.canvas) {
        result.visiblePixels = mask.hiddenMask.reduce((n, _, i) => n + (image.data[i * 4 + 3] > 0 ? 1 : 0), 0);
      }
    }
    result.edgeHiddenPixels = mask.hiddenPixels;
  }
  function renderSection(section, options) {
    if (section.released) throw new Error('読み込み済みデータは解放されています');
    const opts = options || {}, mode = opts.mode === 'normalized' ? 'normalized' : 'raw';
    const allowed = isSet3(section) ? SET3.channels : KNOWN_ANALYTES;
    const requested = Array.from(new Set(opts.channels || analytesFor(section))).filter(a => allowed.includes(a));
    const layers = [], ranges = {}, unavailableChannels = [];
    for (const analyte of requested) {
      const channel = usableChannel(section, analyte, mode);
      if (!channel) { unavailableChannels.push(analyte); continue; }
      let values = channel[mode], rawValues = channel.raw;
      const signalMask = mode === 'normalized' && opts.signalMasks?.[analyte];
      if (signalMask) {
        if (signalMask.length !== section.W * section.H) throw new Error('高値表示マスクの画素数が一致しません');
        // Mask one channel before additive composition. Removing the merged
        // pixel would also erase other molecules; leaving raw behind would
        // instead turn a deliberately hidden value into invalid-value gray.
        if (signalMask.some(Boolean)) {
          values = values.slice(); rawValues = rawValues.slice();
          for (let i = 0; i < signalMask.length; i++) if (signalMask[i]) { values[i] = NaN; rawValues[i] = NaN; }
        }
      }
      const common = opts.commonRanges && opts.commonRanges[analyte];
      if (opts.rangeMode === 'common' && (!common || common.mode !== mode)) throw new Error('現在の表示モードに対応する共通色範囲がありません');
      const range = opts.rangeMode === 'common' ? common : channel.ranges[mode];
      ranges[analyte] = range;
      layers.push({ canvas: global.SectionDisplay.paintChannel(values, rawValues, section.W, section.H,
        { analyte, range, derived: mode === 'normalized' }), values, rawValues, derived: mode === 'normalized', range, opacity: channel.opacity });
    }
    const result = global.SectionDisplay.mergeChannels(layers, section.W, section.H, opts);
    const definitions = roiDefinitions(section), selection = roiSelection(opts, definitions), roiGeometryIssues = [];
    if (selection.regions !== null || !selection.includeUnassigned) {
      const mask = new Uint8Array(section.W * section.H);
      const selected = selection.regions === null ? null : new Set(selection.regions);
      const legacyVisibleOnly = new Set(selection.legacyVisibleOnlyNames);
      for (const definition of definitions) if ((selected === null || selected.has(definition.name)) &&
          (!legacyVisibleOnly.has(definition.name) || definition.visible)) {
        const geometry = global.MSIRaster.roiMask(definition, section.W, section.H);
        if (!geometry.available) { roiGeometryIssues.push({ name: definition.name, reasonCodes: geometry.reasonCodes }); continue; }
        for (let i = 0; i < mask.length; i++) if (geometry.mask[i]) mask[i] = 1;
      }
      if (selection.includeUnassigned) {
        // Hidden annotations are still annotations. Their pixels must never
        // become "unassigned" merely because a contour is not displayed.
        const annotated = new Uint8Array(mask.length);
        for (const polygon of rawRoiPolygons(section)) global.MSIRaster.markRoiMask(annotated, section.W, section.H, polygon.vertices);
        for (let i = 0; i < mask.length; i++) if (!annotated[i]) mask[i] = 1;
      }
      for (const canvas of [result.canvas, result.previewCanvas]) {
        const ctx = canvas.getContext('2d'), image = ctx.getImageData(0, 0, section.W, section.H);
        for (let i = 0; i < mask.length; i++) if (!mask[i]) image.data.fill(0, i * 4, i * 4 + 4);
        ctx.putImageData(image, 0, 0);
      }
      const pixels = result.canvas.getContext('2d').getImageData(0, 0, section.W, section.H).data;
      result.visiblePixels = mask.reduce((n, _, i) => n + (pixels[i * 4 + 3] > 0 ? 1 : 0), 0);
    }
    hideOuterEdge(section, result, opts.outerEdgeWidth === 2 ? 2 : 0);
    const unavailable = requested.length > 0 && !layers.length;
    result.status = { code: unavailable ? 'UNAVAILABLE' : result.invalidPixels || unavailableChannels.length || roiGeometryIssues.length ? 'PARTIAL' : mode === 'raw' ? 'RAW' : section.evaluation.status,
      message: unavailable ? (mode === 'normalized' ? '補正値を表示できません。原値表示で確認できます。' : '選択分子の測定値がありません。')
        : (result.invalidPixels ? '灰色は測定済み・補正値を算出できない画素です。' : '') + (roiGeometryIssues.length
          ? ' 層ROIを表示できません：' + roiGeometryIssues.map(item => item.name + ' (' + global.MSIRaster.roiReasonText(item.reasonCodes) + ')').join('、') : ''),
      mode, unavailableChannels, invalidPixels: result.invalidPixels, measuredPixels: result.measuredPixels,
      visiblePixels: result.visiblePixels, edgeHiddenPixels: result.edgeHiddenPixels || 0, ranges, otsuApplied: false, scope: section.scope,
      roiGeometryIssues, reasonCodes: [...(mode === 'normalized' ? section.evaluation.reasonCodes || [] : []),
        ...new Set(roiGeometryIssues.flatMap(item => item.reasonCodes))] };
    const rawPreview = result.previewCanvas;
    result.previewCanvas = orientCanvas(section, rawPreview, { pixelScale: opts.previewPixelScale });
    if (opts.roi) paintRoiPreview(section, result.previewCanvas, { roiRegions: roiRegions(opts),
      angleDeg: section.angleDeg, pixelScale: Math.max(0.01, number(opts.previewPixelScale, 1))
    });
    rawPreview.width = 0; rawPreview.height = 0;
    for (const layer of layers) { layer.canvas.width = 0; layer.canvas.height = 0; }
    result.ranges = ranges;
    return result;
  }
  function orientCanvas(section, source, options) {
    const opts = options || {};
    const angle = ((opts.he ? section.heAngleDeg : section.angleDeg) + number(opts.rotationDeg, 0)) * Math.PI / 180;
    // Render square screen pixels while preserving anisotropic source pitch.
    const pitch = previewPitch(section), scale = Math.min(pitch.x, pitch.y), width = section.W * pitch.x / scale,
      height = section.H * pitch.y / scale;
    const c = Math.cos(angle), s = Math.sin(angle), canvas = document.createElement('canvas');
    const boundsW = Math.abs(width * c) + Math.abs(height * s), boundsH = Math.abs(width * s) + Math.abs(height * c);
    let pixelScale = Math.max(0.01, number(opts.pixelScale, 1));
    if (number(opts.maxSize, 0) > 0) pixelScale = Math.min(pixelScale, opts.maxSize / Math.max(boundsW, boundsH));
    canvas.width = Math.max(1, Math.ceil(boundsW * pixelScale - 1e-9));
    canvas.height = Math.max(1, Math.ceil(boundsH * pixelScale - 1e-9));
    const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = !!opts.he;
    ctx.translate(canvas.width / 2, canvas.height / 2); ctx.rotate(angle);
    ctx.drawImage(source, -width * pixelScale / 2, -height * pixelScale / 2, width * pixelScale, height * pixelScale);
    return canvas;
  }
  function rawRoiPolygons(section) {
    const roi = section.project.roi || {}, records = [];
    for (const [key, polygons] of Object.entries(roi.roi_items || {})) {
      if (!Array.isArray(polygons)) continue;
      const sourceColor = roi.palette && roi.palette[key];
      const color = Array.isArray(sourceColor) && sourceColor.length >= 3 && sourceColor.slice(0, 3).every(Number.isFinite)
        ? sourceColor.slice(0, 3).map(value => Math.round(Math.max(0, Math.min(255, value)))) : [160, 200, 255];
      for (const polygon of polygons) {
        const vertices = polygon && polygon.poly_msi;
        // Reject an invalid ring as a whole rather than joining points across
        // missing coordinates and displaying a different anatomical boundary.
        if (!Array.isArray(vertices) || vertices.length < 3 || vertices.some(vertex => !Array.isArray(vertex) || vertex.length < 2 ||
          !Number.isFinite(vertex[0]) || !Number.isFinite(vertex[1]))) continue;
        records.push({ key, name: String(roi.roi_names?.[key] || key).normalize('NFC').trim(), vertices, color, visible: !(roi.roi_show_flags && roi.roi_show_flags[key] === false) });
      }
    }
    return records;
  }
  function roiDefinitions(section, options) {
    return global.MSIRaster.roiDefinitions(section.project.roi, options)
      .filter(definition => definition.kind === 'cortical-layer' || definition.polys.length);
  }
  function roiPolygons(section) {
    return roiDefinitions(section).flatMap(definition => global.MSIRaster.roiContours(definition).map(contour => ({
      key: definition.key, name: definition.name, vertices: contour.vertices, color: definition.color,
      visible: definition.visible, kind: definition.kind, contourRole: contour.role, definition: definition.definition
    })));
  }
  function roiSummary(section) {
    const polygons = roiPolygons(section);
    return { visiblePolygons: polygons.filter(polygon => polygon.visible).length, totalPolygons: polygons.length };
  }
  // New selections independently choose registered regions and unassigned
  // pixels. Old named selections used only visible contours; retain that
  // per-name restriction until the user explicitly changes that region.
  function normalizeRoiSelection(state, polygons) {
    const source = state || {}, current = source.selectionVersion === 2;
    const names = values => [...new Set((Array.isArray(values) ? values : []).filter(value => typeof value === 'string')
      .map(value => global.MSIRaster.roiCanonicalName(value, polygons)).filter(Boolean))];
    const original = source.regions !== undefined ? source.regions : source.region ? [source.region] : null;
    let regions = original === null ? null : names(original);
    if (regions && Array.isArray(polygons)) {
      const known = new Set(polygons.filter(polygon => current || polygon.visible).map(polygon => polygon.name));
      regions = regions.filter(name => known.has(name));
    }
    const legacy = regions === null ? [] : current ? names(source.legacyVisibleOnlyNames).filter(name => regions.includes(name)) : regions.slice();
    return { selectionVersion: 2, regions, includeUnassigned: current ? source.includeUnassigned === true : regions === null,
      legacyVisibleOnlyNames: legacy };
  }
  // Keep the old single-region API for existing standalone callers.
  function roiRegions(options) {
    if (Object.hasOwn(options, 'roiRegions')) return Array.isArray(options.roiRegions) ? options.roiRegions : null;
    return options.roiRegion ? [options.roiRegion] : null;
  }
  function roiSelection(options, definitions) {
    return normalizeRoiSelection({ selectionVersion: options.roiSelectionVersion, regions: roiRegions(options),
      includeUnassigned: options.roiIncludeUnassigned, legacyVisibleOnlyNames: options.roiLegacyVisibleOnlyNames }, definitions);
  }
  function selectedRoiPolygons(section, options) {
    const regions = roiRegions(options), definitions = roiDefinitions(section),
      selected = regions === null ? null : new Set(regions.map(name => global.MSIRaster.roiCanonicalName(name, definitions)));
    return roiPolygons(section).filter(polygon => polygon.visible && (selected === null || selected.has(polygon.name)));
  }
  function paintRoiPreview(section, canvas, options) {
    const polygons = selectedRoiPolygons(section, options);
    if (!polygons.length) return;
    const sample = previewPitch(section), pitch = Math.min(sample.x, sample.y), angle = options.angleDeg * Math.PI / 180;
    const xScale = options.pixelScale * sample.x / pitch, yScale = options.pixelScale * sample.y / pitch;
    const c = Math.cos(angle), s = Math.sin(angle), ctx = canvas.getContext('2d');
    const point = (x, y) => {
      const dx = (x - section.W / 2) * xScale, dy = (y - section.H / 2) * yScale;
      return [canvas.width / 2 + c * dx - s * dy, canvas.height / 2 + s * dx + c * dy];
    };
    const path = vertices => {
      ctx.beginPath(); ctx.moveTo(...point(vertices[0][0], vertices[0][1]));
      for (let i = 1; i < vertices.length; i++) ctx.lineTo(...point(vertices[i][0], vertices[i][1]));
      ctx.closePath();
    };
    ctx.save();
    // Points below are already projected to final canvas pixels. The MSI
    // preview context still carries its image orientation transform.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // Clip in the ROI/MSI frame, independently of the HE layer's saved rotation.
    path([[0, 0], [section.W, 0], [section.W, section.H], [0, section.H]]); ctx.clip();
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    // Paint vectors at final preview resolution with a uniform screen-space
    // stroke. Anisotropic measurement pitch must not distort line thickness.
    ctx.lineWidth = Math.max(1.25, Math.max(canvas.width, canvas.height) / 400);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const polygon of polygons) {
      ctx.strokeStyle = `rgb(${polygon.color.join(',')})`; path(polygon.vertices); ctx.stroke();
    }
    ctx.restore();
  }
  async function loadReferenceImage(section, key) {
    if (section.released) throw new Error('データは解放されています');
    if (section._images.has(key)) return section._images.get(key);
    const meta = section.project.images && section.project.images[key];
    if (!meta || !meta.blobId) return null;
    const pending = enqueueReferenceLoad(async () => {
      if (section.released) throw new Error('データは解放されています');
      const record = await section._storage.getBlob(meta.blobId);
      if (!record || !record.blob) throw new Error('参照画像のデータがありません');
      const url = await global.Ingest.imageBlobToDataUrl(record.blob, meta.filename || record.filename);
      return new Promise((resolve, reject) => {
        const image = new global.Image();
        image.onload = () => resolve(image); image.onerror = () => reject(new Error('参照画像を読み込めません')); image.src = url;
      });
    });
    section._images.set(key, pending);
    referenceCache.push({ section, key, pending });
    // Decoded HE images are much larger than the MSI rasters. Bound the cache
    // across the whole stack, including during rapid section navigation.
    while (referenceCache.length > 4) {
      const oldest = referenceCache.shift();
      if (oldest.section._images.get(oldest.key) === oldest.pending) oldest.section._images.delete(oldest.key);
    }
    try { return await pending; } catch (error) {
      if (section._images.get(key) === pending) section._images.delete(key);
      throw error;
    }
  }
  function heTransform(section) {
    const T = section.project.world_coords && section.project.world_coords.T_he_to_msi;
    if (!Array.isArray(T) || T.length !== 3 || T.some(row => !Array.isArray(row) || row.length !== 3 || row.some(x => !Number.isFinite(x))) ||
        !Number.isFinite(T[0][0] * T[1][1] - T[0][1] * T[1][0]) ||
        Math.abs(T[0][0] * T[1][1] - T[0][1] * T[1][0]) < 1e-12) throw new Error('HE の保存済み位置合わせが不正です');
    return T;
  }
  function hePixelScale(T, xScale, yScale) {
    // The inverse smallest singular value preserves native HE samples in the
    // most compressed direction, including saved affine shear/reflection.
    const a = T[0][0] * xScale, b = T[0][1] * xScale, c = T[1][0] * yScale, d = T[1][1] * yScale;
    const largest = (Math.hypot(a + d, c - b) + Math.hypot(a - d, c + b)) / 2;
    return largest / Math.abs(a * d - b * c);
  }
  function heCanvasLimit(options, fallback) {
    return Math.max(1, Math.min(4096, Math.floor(number(options && options.maxSize, fallback))));
  }
  async function renderHePlane(section, options) {
    const image = await loadReferenceImage(section, 'HE_Stain'); if (!image) return null;
    if (section.released) throw new Error('データは解放されています');
    const T = heTransform(section), limit = heCanvasLimit(options, 768);
    const pixelScale = Math.min(hePixelScale(T, 1, 1), limit / Math.max(section.W, section.H));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(section.W * pixelScale - 1e-9));
    canvas.height = Math.max(1, Math.ceil(section.H * pixelScale - 1e-9));
    const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    // T maps native HE pixels into raw MSI coordinates. Keep this plane
    // unrotated: scenePlacement applies the registered pixel pose, or the
    // legacy physical-series HE display angle plus placement rotation.
    ctx.scale(canvas.width / section.W, canvas.height / section.H);
    ctx.transform(T[0][0], T[1][0], T[0][1], T[1][1], T[0][2], T[1][2]); ctx.drawImage(image, 0, 0);
    return canvas;
  }
  async function renderHePreview(section, options) {
    const image = await loadReferenceImage(section, 'HE_Stain'); if (!image) return null;
    if (section.released) throw new Error('データは解放されています');
    const opts = options || {}, T = heTransform(section), limit = heCanvasLimit(opts, 2048);
    const sample = previewPitch(section), pitch = Math.min(sample.x, sample.y), xScale = sample.x / pitch, yScale = sample.y / pitch;
    const angle = (section.heAngleDeg + number(opts.rotationDeg, 0)) * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    const width = section.W * xScale, height = section.H * yScale;
    let boundsW = Math.abs(width * c) + Math.abs(height * s), boundsH = Math.abs(width * s) + Math.abs(height * c);
    const roiAngleDeg = section.angleDeg + number(opts.rotationDeg, 0);
    if (opts.roi && selectedRoiPolygons(section, opts).length) {
      // poly_msi belongs to the MSI plane, not to native HE pixels. Preserve
      // each layer's saved angle; use their union so a different HE rotation
      // cannot rotate the ROI coordinates or crop their measured plane.
      const roiAngle = roiAngleDeg * Math.PI / 180, rc = Math.cos(roiAngle), rs = Math.sin(roiAngle);
      boundsW = Math.max(boundsW, Math.abs(width * rc) + Math.abs(height * rs));
      boundsH = Math.max(boundsH, Math.abs(width * rs) + Math.abs(height * rc));
    }
    const pixelScale = Math.min(hePixelScale(T, xScale, yScale), limit / Math.max(boundsW, boundsH));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(boundsW * pixelScale - 1e-9));
    canvas.height = Math.max(1, Math.ceil(boundsH * pixelScale - 1e-9));
    const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2); ctx.rotate(angle); ctx.scale(pixelScale * xScale, pixelScale * yScale);
    ctx.translate(-section.W / 2, -section.H / 2);
    // Clip to the same measured MSI plane before applying the saved HE warp.
    // Draw the native image once: no intermediate MSI-sized thumbnail can
    // discard tissue detail before the high-resolution preview is produced.
    ctx.beginPath(); ctx.rect(0, 0, section.W, section.H); ctx.clip();
    ctx.transform(T[0][0], T[1][0], T[0][1], T[1][1], T[0][2], T[1][2]); ctx.drawImage(image, 0, 0);
    ctx.restore();
    if (opts.roi) paintRoiPreview(section, canvas, { angleDeg: roiAngleDeg, pixelScale, roiRegions: roiRegions(opts) });
    return canvas;
  }
  function releaseSection(section) {
    edgeMaskCache.delete(section);
    section.released = true; section.channels = {}; section.rasters = null; section.evaluation = null;
    if (section._images) section._images.clear();
    for (let i = referenceCache.length - 1; i >= 0; i--) if (referenceCache[i].section === section) referenceCache.splice(i, 1);
  }
  global.Stack3D = { ANALYTES, MOUSE_ANALYTES, COLORS: global.SectionDisplay.COLORS, seriesOf, analytesFor, analyteLabel,
    naturalCor, sortCoronal, naturalSection, sortSections, channelMap, geometry, scenePlacement, previewPitch,
    createSection, loadSections, computeCommonRanges, renderSection, orientCanvas, roiDefinitions, roiPolygons, roiSummary, normalizeRoiSelection,
    loadReferenceImage, renderHePlane, renderHePreview, releaseSection };
})(window);

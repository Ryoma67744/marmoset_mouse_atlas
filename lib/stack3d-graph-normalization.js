/* Shared, read-only use of the existing Marmoset folder correction in 3D and graphs.
 * Source projects, rasters, saved profiles, and 3D sections are never changed.
 * The complete actual folder group fixes the reference before graph filtering.
 */
(function (global) {
  'use strict';
  const unique = values => Array.from(new Set(values));
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const nameOf = project => project.displayName || project.name || project.id;
  const FORMULAS = {
    '5-HT': '5-HT / D4-5-HT（同じ画素）',
    DA: 'DA × D_ref / D_s', NE: 'NE × D_ref / D_s',
    Ds: '切片のD4実測領域にある正の有限値の中央値',
    Dref: '同じ第2階層フォルダの全補正対象切片のD_sの中央値'
  };
  const MESSAGES = {
    GRAPH_NORMALIZATION_CONTEXT_MISSING: '補正の基準となるフォルダ全体を確認できません。Masterでフォルダの補正設定を確認してください。',
    GRAPH_NORMALIZATION_FOLDER_INVALID: '補正の第2階層フォルダを確認できない切片があります。',
    GRAPH_NORMALIZATION_GROUP_CONFLICT: 'フォルダの補正グループが重複・混在しているため、一時補正は作成していません。',
    GRAPH_NORMALIZATION_INCOMPLETE_GROUP: '同じフォルダの全切片を読み込めていないため、基準を減らした補正は作成していません。',
    GRAPH_NORMALIZATION_MIXED_SERIES: '同じフォルダに異なる系列が含まれるため、一時補正は作成していません。',
    GRAPH_NORMALIZATION_SAVED_PARTIAL: '保存済みの補正設定を保持しています。補正未設定の切片はMasterの同じフォルダで設定してください。',
    GRAPH_NORMALIZATION_CALCULATION_UNAVAILABLE: '同じフォルダの全対象切片でD4の補正基準を計算できません。内部標準・座標・数値データを確認してください。',
    GRAPH_NORMALIZATION_NO_STANDARD: '内部標準がない切片の補正値は作成していません。'
  };

  function snapshot(section) {
    const project = clone(section.project), original = section.evaluation;
    const evaluation = original && { ...original,
      profile: project.normalization || clone(original.profile), section: clone(original.section),
      reasonCodes: (original.reasonCodes || []).slice(),
      channels: Object.fromEntries(Object.entries(original.channels || {}).map(([key, channel]) => [key, { ...channel,
        reasonCodes: (channel.reasonCodes || []).slice(), reasonCounts: { ...channel.reasonCounts } }])) };
    return { ...section, project, evaluation, scope: clone(section.scope),
      channels: Object.fromEntries(Object.entries(section.channels || {}).map(([key, channel]) => [key, { ...channel,
        corrected: evaluation?.channels?.[channel.key] || channel.corrected, ranges: clone(channel.ranges) }])) };
  }
  function sectionRecord(section) {
    const profile = section.evaluation?.profile || section.project.normalization;
    return { id: section.id, name: section.name || nameOf(section.project), memberId: global.NormalizationScope.memberId(section.project),
      profileId: profile?.id || null, revision: profile?.revision || null,
      schemaVersion: profile?.schemaVersion || null, methodVersion: profile?.methodVersion || null,
      quality: profile?.quality || null, qc: clone(profile?.qc),
      rawFingerprint: section.evaluation?.fingerprint || null, sourceRevision: section.sourceRevision || null,
      Ds: profile?.section?.Ds ?? null, Dref: profile?.section?.Dref ?? null, k: profile?.section?.k ?? null,
      status: section.evaluation?.status || 'UNAVAILABLE', reasonCodes: (section.evaluation?.reasonCodes || []).slice() };
  }
  function saved(section) { return section.project.normalization != null || section.evaluation?.profile != null; }
  function sag(series) {
    return series?.species === 'marmoset' && series?.plane === 'sagittal' && !global.SectionDisplay?.isSet3?.(series);
  }

  // Numerical snapshots never become the authoritative source project used by
  // sync or placement saves. A render view combines their shared values with
  // the live section pose; discarding a source also invalidates this view.
  function viewSection(source, prepared) {
    if (!prepared || source?.released) return source;
    if (!source || source.id !== prepared.id || source.rasters !== prepared.rasters) {
      throw new Error('補正値と切片の読込データが一致しません。再読込してください。');
    }
    return { ...source, project: prepared.project, channels: prepared.channels,
      evaluation: prepared.evaluation, scope: prepared.scope };
  }

  function prepare(source, options) {
    const opts = options || {}, series = opts.series || global.Stack3D.seriesOf(source?.[0]?.project);
    const sections = (source || []).map(snapshot);
    const output = { sections, status: 'NOT_APPLICABLE', derivedSectionIds: [], savedSectionIds: [], reasonCodes: [], notes: [],
      provenance: { transient: false, source: 'none', formulas: { ...FORMULAS }, groups: [] } };
    if (!sag(series) || !sections.length) return output;
    output.savedSectionIds = sections.filter(saved).map(section => section.id);
    const block = (code, record, extra = []) => {
      const codes = unique([code, ...extra]);
      output.reasonCodes.push(...codes);
      if (MESSAGES[code]) output.notes.push(MESSAGES[code]);
      if (record) { record.source = 'blocked'; record.reasonCodes = codes; output.provenance.groups.push(record); }
    };
    const finish = () => {
      output.reasonCodes = unique(output.reasonCodes); output.notes = unique(output.notes);
      const derived = output.derivedSectionIds.length, preserved = output.savedSectionIds.length;
      output.provenance.transient = derived > 0;
      output.provenance.source = derived && preserved ? 'mixed' : derived ? 'session-only' : preserved ? 'saved' : 'none';
      output.status = output.reasonCodes.length ? (derived || preserved ? 'PARTIAL' : 'UNAVAILABLE') : derived ? 'DERIVED' : preserved ? 'SAVED' : 'UNAVAILABLE';
      return output;
    };
    if (!Array.isArray(opts.folders) || !Array.isArray(opts.projects)) {
      block('GRAPH_NORMALIZATION_CONTEXT_MISSING'); return finish();
    }
    const ids = sections.map(section => section.id);
    if (new Set(ids).size !== ids.length || new Set(opts.projects.map(project => project.id)).size !== opts.projects.length) {
      block('GRAPH_NORMALIZATION_FOLDER_INVALID'); return finish();
    }
    const loaded = new Map(sections.map(section => [section.id, section]));
    // Loaded immutable snapshots win over later metadata reads. In particular,
    // local unsynced edits must not be replaced by cloud metadata here.
    const projects = opts.projects.map(project => loaded.get(project.id)?.project || project);
    for (const section of sections) if (!projects.some(project => project.id === section.id)) projects.push(section.project);
    const built = global.NormalizationScope.buildGroups(projects, opts.folders), processed = new Set();
    for (const section of sections) {
      const descriptor = global.NormalizationScope.groupForFolder(section.project.folderId, opts.folders);
      const group = descriptor && built.groups.find(item => item.folderId === descriptor.folderId);
      if (!group) { block('GRAPH_NORMALIZATION_FOLDER_INVALID'); continue; }
      if (processed.has(group.folderId)) continue;
      processed.add(group.folderId);
      const present = group.projectIds.map(id => loaded.get(id)).filter(Boolean);
      const record = { folderId: group.folderId, folderPath: group.path.slice(), groupId: group.groupId || null,
        source: 'blocked', memberIds: group.projects.map(global.NormalizationScope.memberId),
        memberNames: group.projects.map(nameOf), Dref: null, sections: present.map(sectionRecord), reasonCodes: [] };
      // Never replace a saved profile, including stale or partially configured
      // profiles, with freshly calculated defaults. Existing analysis gates
      // remain responsible for saved-profile validity and compatibility.
      if (group.projects.some(project => project.normalization != null) || present.some(saved)) {
        record.source = 'saved';
        const values = unique(record.sections.map(item => item.Dref).filter(value => value != null));
        record.Dref = values.length === 1 ? values[0] : null;
        output.provenance.groups.push(record);
        if (group.projects.some(project => project.normalization == null) || present.some(item => !saved(item))) {
          record.reasonCodes = ['GRAPH_NORMALIZATION_SAVED_PARTIAL'];
          block('GRAPH_NORMALIZATION_SAVED_PARTIAL');
        }
        continue;
      }
      const guard = global.NormalizationScope.snapshot(projects, opts.folders, group.folderId);
      if (!guard.valid || group.identityConflict) {
        block('GRAPH_NORMALIZATION_GROUP_CONFLICT', record, (guard.errors || []).map(error => error.code)); continue;
      }
      if (group.projects.some(project => {
        const memberSeries = global.Stack3D.seriesOf(project);
        return !sag(memberSeries) || memberSeries.id !== series.id;
      })) { block('GRAPH_NORMALIZATION_MIXED_SERIES', record); continue; }
      if (present.length !== group.projects.length || present.some(item => item.released)) {
        block('GRAPH_NORMALIZATION_INCOMPLETE_GROUP', record); continue;
      }
      // Only the ID is ephemeral. The path and complete member list describe
      // the real folder, never a fabricated folder made from a series label.
      const groupId = group.groupId || 'graph-only:' + series.id + ':' + group.folderId;
      const config = { id: 'graph-only:' + series.id + ':' + group.folderId, revision: 1, mode: 'simple',
        scope: { type: 'folder-depth', depth: 2, includeDescendants: true, groupId,
          folderPath: group.path.slice(), memberIds: group.projects.map(global.NormalizationScope.memberId).sort() } };
      let made;
      try {
        made = global.Normalization.createSimpleProfiles(present.map(item => ({ project: item.project, rasters: item.rasters })), config);
      } catch (error) {
        block('GRAPH_NORMALIZATION_CALCULATION_UNAVAILABLE', record, error.code ? [error.code] : []);
        record.message = error.message; continue;
      }
      if (!made.canSave) {
        block('GRAPH_NORMALIZATION_CALCULATION_UNAVAILABLE', record, made.reasonCodes || []); continue;
      }
      const profiles = new Map(made.profiles.map(item => [item.projectId, item.normalization]));
      for (const item of present) {
        const profile = profiles.get(item.id);
        item.project.normalization = profile;
        item.project.normalizationBinding = { groupId, memberId: global.NormalizationScope.memberId(item.project), folderPath: group.path.slice() };
      }
      const folders = opts.folders.map(folder => folder.id === group.folderId ? { ...folder, normalizationGroupId: groupId } : folder);
      const applied = projects.map(project => loaded.get(project.id)?.project || project);
      for (const item of present) {
        const context = global.NormalizationScope.resolveContext(item.project, folders, applied);
        item.project = context.project; item.scope = context.assessment;
        item.evaluation = global.Normalization.evaluate(item.project, item.rasters);
        // Resolve corrected display windows with the same policy as ordinary
        // loaded sections. DisplayRange may migrate preferences, so it receives
        // a separate display copy, never the source or numerical snapshot.
        const displayProject = { ...item.project, layerDisplay: clone(item.project.layerDisplay || {}),
          valueDisplay: clone(item.project.valueDisplay || {}) };
        global.DisplayRange.prepareProject(displayProject);
        item.channels = Object.fromEntries(Object.entries(item.channels).map(([analyte, channel]) => {
          const corrected = item.evaluation.channels[channel.key];
          const ranges = { ...channel.ranges };
          if (corrected?.values) {
            const state = global.DisplayRange.layerState(displayProject, channel.key, 'normalized');
            if (state.strategy === 'common') state.strategy = 'individual';
            ranges.normalized = global.DisplayRange.resolve({ project: displayProject, key: channel.key, mode: 'normalized',
              values: corrected.values, channel: corrected, rawFingerprint: item.evaluation.fingerprint });
          } else delete ranges.normalized;
          return [analyte, { ...channel, corrected, normalized: corrected?.values || null, ranges }];
        }));
        if (global.Normalization.isSkippedProfile(item.project.normalization)) {
          output.reasonCodes.push('GRAPH_NORMALIZATION_NO_STANDARD'); output.notes.push(MESSAGES.GRAPH_NORMALIZATION_NO_STANDARD);
        } else output.derivedSectionIds.push(item.id);
      }
      record.groupId = groupId; record.source = 'derived'; record.profileId = config.id; record.revision = config.revision;
      record.sections = present.map(sectionRecord);
      record.Dref = record.sections.find(item => item.Dref != null)?.Dref ?? null;
      record.reasonCodes = unique(record.sections.flatMap(item => item.reasonCodes));
      output.provenance.groups.push(record);
    }
    return finish();
  }
  global.Stack3DGraphNormalization = { prepare, viewSection };
})(window);

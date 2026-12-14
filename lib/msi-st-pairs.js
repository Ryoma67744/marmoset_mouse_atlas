/* Adopted anatomical pairs. Different specimens; no coordinate registration.
 * Match project IDs, never a display name alone: the MSI snapshot belongs to
 * one registered project, and copies may contain different measurements. */
(function (global) {
  'use strict';
  const pairs = Object.freeze([
    ['proj_msygjfit_em2hnv', 'Cor_13_12', 'T420'],
    ['proj_msygg6w6_kq1bom', 'Cor_13_6', 'T430'],
    ['proj_msy523hn_590k3n', 'Cor_9_3', 'T462'],
    ['proj_msrnmxr7_j7c1kx', 'Cor_6_3', 'T479'],
    ['proj_mu2doxrs_euob1x', 'Cor_2_3', 'T503'],
    ['proj_msrhau7t_ygecge', 'Cor_1_8', 'T512'],
    ['proj_msrhzf87_s9xxeq', 'Cor_1_9', 'T511', ['V1', 'V2']],
    ['proj_mu1dvo7t_s8ggob', 'Cor_2_1', 'T506', ['V1', 'V2']],
    ['proj_mswzgp61_qwm22d', 'Cor_7_4', 'T474', ['Tha']],
    ['proj_msy53ywr_gw94bp', 'Cor_9_4', 'T460', ['Cd', 'Tha']],
    ['proj_msy5ljeu_ikf563', 'Cor_11_6', 'T454', ['Cd', 'Pu', 'Tha']],
    ['proj_msy5ohry_5pfbuc', 'Cor_12_4', 'T451', ['Cd', 'Pu']]
  ].map(([projectId, section, st, autoAreas]) => Object.freeze({ projectId, section, st,
    species: 'marmoset', plane: 'coronal', adoption: autoAreas ? 'anatomical_reference' : 'user_selected',
    ...(autoAreas ? { autoAreas: Object.freeze(autoAreas) } : {}),
    registration: 'not_registered', msiSnapshotDate: autoAreas ? '2026-12-10' : '2026-11-16' })));
  // The 2026-12-14 review is separate from accepted comparisons. Where a
  // tissue section is shared, put the conditional option first for ST-only
  // links. An explicit MSI selector always takes precedence over that default.
  const reviewPairs = Object.freeze([
    ['proj_mu2e7dcg_61m4o3', 'Cor_2_5', 'T499', ['V1', 'V2'], 'T500との間隔が広く、V2の形に差があります。後頭部の溝とV2の範囲を確認してください。'],
    ['proj_msy1xb0i_n42gkf', 'Cor_8_4', 'T471', ['Tha'], 'T471には尾状核の注釈がありません。黒質周辺の形を確認し、視床だけを比較候補とします。'],
    ['proj_msy1xuia_zrv1wf', 'Cor_8_5', 'T470', ['Cd', 'Tha'], '尾状核は上下に分かれます。中脳水道周囲灰白質と黒質の断面に差があります。'],
    ['proj_msy4vkq4_ft6m50', 'Cor_9_1', 'T469', ['Cd'], '視床の注釈はありません。中脳の形を確認し、上下の尾状核を比較候補とします。'],
    ['proj_msy50hdw_mfsdwb', 'Cor_9_2', 'T468', ['Cd'], '視床の注釈はありません。T467も近く、上下の尾状核の範囲を確認してください。'],
    ['proj_msy5noqu_nek0r2', 'Cor_12_2', 'T452', ['Cd', 'Pu'], '尾状核・被殻が候補です。皮質と皮質下の境界、視床と線条体の境界で座標が重なります。'],
    ['proj_msygf0qu_v27guw', 'Cor_13_5', 'T432', ['Cd', 'Pu'], 'T432を共有する4枚で前後位置が最も近い候補です。前障周辺を確認してください。'],
    ['proj_msx0y04e_mcwo3a', 'Cor_8_1', 'T471', [], 'T472も近く、前後位置の再確認が必要です。T471は近傍参照に限ります。'],
    ['proj_msy1wo4r_6rbim0', 'Cor_8_2', 'T471', [], 'T472との優先順位が照合条件で変わります。T471には尾状核の注釈がありません。'],
    ['proj_msy1vxpv_8ow8lm', 'Cor_8_3', 'T471', [], 'Cor_8_4と同じT471を参照します。黒質周辺の形が標準MRIと異なります。'],
    ['proj_msy5pwud_8n3maw', 'Cor_12_5', 'T450', [], 'T449も近いため、中隔・海馬周辺での比較が必要です。'],
    ['proj_msygd3di_dayn8e', 'Cor_13_2', 'T432', [], 'T432の形は近いものの、前後位置の推定によっては範囲外です。位置はT434に近い切片です。'],
    ['proj_msygdq86_3nzf72', 'Cor_13_3', 'T432', [], '前後位置はT434に近く、T432をCor_13_5と共有しています。'],
    ['proj_msygef5i_bufgfs', 'Cor_13_4', 'T432', [], '前後位置はT433に近く、T432をCor_13_5と共有しています。'],
    ['proj_msygh9iu_7ahmx7', 'Cor_13_8', 'T425', [], 'A24a・A24b・A25は個別に選択できます。帯状皮質全体との対応は未確定です。'],
    ['proj_msyghtcm_nwqjy0', 'Cor_13_9', 'T423', [], 'A24a・A24b・A25・A32は個別に選択できます。帯状皮質全体との対応は未確定です。'],
    ['proj_msygibdx_smhmzv', 'Cor_13_10', 'T421', [], 'T422も近く、A32・A32Vを帯状皮質全体とみなすことはできません。'],
    ['proj_msygixj1_m52bv9', 'Cor_13_11', 'T421', [], 'T420も近く、T421はCor_13_10と共有します。A32・A32Vと帯状皮質全体の対応は未確定です。']
  ].map(([projectId, section, st, areas, reviewNote]) => {
    const adoption = areas.length ? 'conditional' : 'deferred';
    return Object.freeze({ projectId, section, st, adoption, mode: adoption, reviewNote,
      reviewLabel: areas.length ? '条件付き' : '保留', suggestedAreas: Object.freeze(areas),
      autoAreas: Object.freeze([]), species: 'marmoset', plane: 'coronal',
      registration: 'not_registered', msiSnapshotDate: '2026-12-10' });
  }));
  const allPairs = Object.freeze([...pairs, ...reviewPairs]);
  // The nearby Cor_2_2 is a named anatomical reference, separate from the adopted pairs.
  const corticalReference = Object.freeze({ projectId: 'proj_mu1e4mep_x3hlio', section: 'Cor_2_2', st: 'T503', mode: 'reference' });
  function getReferenceForSt(st) {
    return st === corticalReference.st ? corticalReference : null;
  }
  const byProject = new Map(allPairs.map(pair => [pair.projectId, pair]));
  const bySection = new Map(allPairs.map(pair => [pair.section, pair]));
  const bySt = new Map();
  for (const pair of allPairs) {
    if (!bySt.has(pair.st)) bySt.set(pair.st, []);
    bySt.get(pair.st).push(pair);
  }
  for (const options of bySt.values()) Object.freeze(options);
  function getPairsForSt(st) { return bySt.get(st) || []; }
  function getPairForSt(st, projectId) {
    const options = getPairsForSt(st);
    if (projectId === undefined) return options[0] || null;
    return options.find(pair => pair.projectId === projectId) || null;
  }
  const sources = new Set(['viewer', 'stack3d']);

  function isMarmosetCoronalProject(project) {
    if (!project || typeof project !== 'object') return false;
    if (project.plane && project.plane !== 'coronal') return false;
    const atlas = project.atlas;
    return !(atlas && ((atlas.species && atlas.species !== 'marmoset') ||
        (atlas.seriesId && atlas.seriesId !== 'legacy_marmoset') || atlas.coordinateMode === 'pixel'));
  }
  function getPairForProject(value) {
    const project = value && (value.project || value);
    return isMarmosetCoronalProject(project) ? byProject.get(project.id) || null : null;
  }
  function comparisonUrl(project, { baseUrl, from } = {}) {
    const pair = getPairForProject(project);
    if (!pair) return null;
    const url = new URL('../comparison/index.html', baseUrl || global.location.href);
    url.searchParams.set('project', pair.projectId);
    url.searchParams.set('section', pair.section);
    url.searchParams.set('st', pair.st);
    if (pair.autoAreas) url.searchParams.set('view', 'roi');
    if (sources.has(from)) url.searchParams.set('from', from);
    return url.href;
  }
  function resolveQuery(search) {
    const params = new URLSearchParams(search), selectors = [['project', byProject], ['section', bySection]];
    let pair = null;
    for (const [key, index] of selectors) {
      if (!params.has(key)) continue;
      if (params.getAll(key).length !== 1) return { pair: null, error: '切片の指定が重複しています。元の画面から開き直してください。' };
      const candidate = index.get(params.get(key));
      if (!candidate) return { pair: null, error: 'この切片のST対応は未登録です。切片一覧から選び直してください。' };
      if (pair && pair !== candidate) return { pair: null, error: 'MSIとSTの切片指定が一致しません。元の画面から開き直してください。' };
      pair = candidate;
    }
    if (params.has('st')) {
      if (params.getAll('st').length !== 1) return { pair: null, error: 'ST切片の指定が重複しています。' };
      const st = params.get('st');
      if (pair && pair.st !== st) return { pair: null, error: 'MSIとSTの切片指定が一致しません。' };
      pair = pair || getPairForSt(st);
      if (!pair) return { pair: null, error: 'このST切片は未登録です。切片一覧から選び直してください。' };
    }
    let reference = null;
    if (params.has('msiReference')) {
      if (params.getAll('msiReference').length !== 1 || params.get('msiReference') !== corticalReference.section ||
          (pair && pair.st !== corticalReference.st)) {
        return { pair: null, error: 'このMSI参照切片とSTの対応を確認できません。' };
      }
      reference = corticalReference;
      pair = getPairForSt(reference.st);
    }
    return { pair, reference, error: null, from: sources.has(params.get('from')) ? params.get('from') : null };
  }
  global.MsiStPairs = Object.freeze({ pairs, getReferenceForSt, isMarmosetCoronalProject, getPairForProject, comparisonUrl, resolveQuery,
    reviewPairs, allPairs, getPairForSt, getPairsForSt });
})(window);

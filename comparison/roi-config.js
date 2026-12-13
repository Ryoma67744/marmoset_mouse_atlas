/* Portable comparison settings contain geometry and identities, never intensities or cached results. */
(function (global) {
  'use strict';
  const format = 'atlas-msi-st-roi-v2', legacy = 'atlas-msi-st-roi-v1';
  const molecules = ['5-HT', 'DA', 'NE', 'D4-5-HT'];
  const presets = {
    '5-HT受容体': 'HTR1A HTR1B HTR1D HTR1E HTR1F HTR2A HTR2B HTR2C HTR3A HTR3B HTR4 HTR5A HTR6 HTR7',
    'ドーパミン受容体': 'DRD1 DRD2 DRD3 DRD4 DRD5',
    'アドレナリン受容体': 'ADRA1A ADRA1B ADRA1D ADRA2A ADRA2B ADRA2C ADRB1 ADRB2 ADRB3',
    '合成・分解・輸送': 'TH TPH1 TPH2 DDC DBH MAOA MAOB COMT SLC6A2 SLC6A3 SLC6A4 SLC18A2',
    '細胞種マーカー': 'SLC17A7 GAD1 GAD2 PVALB SST VIP GFAP AQP4 MBP CX3CR1'
  };
  const validText = (v, n = 80) => typeof v === 'string' && v.length <= n && !!v.trim() && !/[\u0000-\u001f]/.test(v);
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }
  function unique(list, limit, validate) {
    return Array.isArray(list) && list.length <= limit && new Set(list).size === list.length && list.every(validate);
  }
  function parseGenes(text, catalog) {
    const lookup = new Map();
    for (const g of catalog) {
      const key = g.toUpperCase();
      lookup.set(key, lookup.has(key) ? null : g);
    }
    const values = text.normalize('NFKC').split(/[\s,、;]+/).filter(Boolean);
    const genes = [...new Set(values.map(g => catalog.has(g) ? g : lookup.get(g.toUpperCase()) || g))];
    check(genes.length && unique(genes, 48, g => validText(g, 120)), '遺伝子を1〜48個指定してください。');
    return genes;
  }
  function validate(data, context) {
    const { source, section, msi, version } = context;
    check(data?.format === format || data?.format === legacy, 'ROI比較の設定ファイルではありません。');
    check(data.st === section.id && data.projectId === source.projectId && data.msi === source.section &&
      data.reference === (source.mode === 'reference'), '切片または登録ペア・近傍参照が異なります。元の組を開いてください。');
    check(data.version === version, 'STのデータ版・座標が変わりました。領域を再確認してください。');
    check(data.fingerprint === (msi?.fingerprint || null), 'MSIの原値・ROI・補正条件または読込状態が変わりました。対応を再確認してください。');
    check(Array.isArray(data.polygons) && data.polygons.length <= 64, '自由ROIを確認してください（64個まで）。');
    global.RoiPolygon.validate(section, data.polygons);
    check(unique(data.genes,48,g => validText(g,120) && !/[\s,、;]/.test(g)) && data.genes.length, '遺伝子の指定が不正です。');
    check(unique(data.molecules,4,m => molecules.includes(m)) && data.molecules.length, 'MSI分子を選択してください。');
    check(['median','mean','corrected','ratio'].includes(data.metric) && ['mean','pct'].includes(data.stMetric) &&
      ['profile','heatmap','table','qc'].includes(data.mode) && typeof data.relative === 'boolean' &&
      /^(all|layers|L[1-6])$/.test(data.layer) && typeof data.layer === 'string', '集計・表示条件を確認してください。');
    if (data.metric === 'ratio') check(data.molecules.includes('5-HT'), 'D4比を確認するには5-HTを選択してください。');
    check(Array.isArray(data.groups) && data.groups.length > 0 && data.groups.length <= 12, '比較する組を1〜12件指定してください。');
    const names = new Set();
    let columns = 0;
    for (const item of data.groups) {
      check(validText(item?.name, 36) && !names.has(item.name.trim()), '比較名は重複しないように1〜36文字で入力してください。');
      names.add(item.name.trim());
      check(item.roiId === null || (msi && (item.roiId === '' || msi.rois.some(r => r.id === item.roiId))), 'MSIの保存ROIを確認してください。');
      check(item.area === '' || section.region.categories.includes(item.area), 'この切片にないST領域が含まれています。');
      if (data.format === legacy) {
        check(item.areas === undefined && item.layer === undefined && item.autoKey === undefined,
          '旧形式の設定には複数領域や組ごとの層を指定できません。');
      }
      if (item.areas !== undefined) {
        const labels = section.region.categories;
        check(unique(item.areas, labels.length, a => labels.includes(a)) && item.areas.length &&
          (!item.area || item.area === item.areas[0]), 'ST領域の組合せを確認してください。');
      }
      check(item.layer === undefined || (typeof item.layer === 'string' && /^(all|L[1-6])$/.test(item.layer)),
        '組ごとの層を確認してください。');
      check(item.autoKey === undefined || validText(item.autoKey, 160), 'ST領域の自動選択条件を確認してください。');
      check(unique(item.ids, 64, id => data.polygons.some(p => p.id === id)), '選択した自由ROIを確認してください。');
      columns += (item.layer || data.layer) === 'layers' ? 6 : 1;
    }
    check(Number.isInteger(data.selected) && data.selected >= 0 && data.selected < columns,
      '選択列を確認してください。');
    return data;
  }
  function shelf(key) {
    // Keep v1 saves discoverable. Each entry has its own format marker.
    const prefix = legacy + '/' + (global.ATLAS_OFFLINE_WORKSPACE_ID || 'online') + '/' + key;
    const list = () => {
      const data = JSON.parse(global.localStorage.getItem(prefix) || '[]');
      check(Array.isArray(data) && data.every(x => validText(x?.name)), '保存された一覧を読み取れません。');
      return data;
    };
    return {
      list,
      save(name, data, overwrite = false) {
        check(validText(name), '名前は1〜80文字で指定してください。');
        const items = list(), i = items.findIndex(item => item.name === name);
        check(i < 0 || overwrite, '同名の保存があります。別名で保存または上書きしてください。');
        items.splice(i < 0 ? items.length : i, i < 0 ? 0 : 1, { name, data });
        global.localStorage.setItem(prefix, JSON.stringify(items));
      },
      remove(name) {
        global.localStorage.setItem(prefix, JSON.stringify(list().filter(x => x.name !== name)));
      }
    };
  }
  const api = { format, presets, molecules, parseGenes, validate, shelf };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.RoiConfig = api;
})(globalThis);

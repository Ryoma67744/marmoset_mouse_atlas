/* MSI / ST comparisons. Both downloads use the same snapshot, in native units.
 * No pixel or expression arrays go into the workbook or CSV files. */
(function (root) {
  'use strict';

  const finite = Number.isFinite;
  const difference = (total, n) => finite(total) && finite(n) ? total - n : null;
  const codes = values => Array.isArray(values) ? values.join(' / ') : '';
  const scopeId = i => 'R' + String(i + 1).padStart(3, '0');
  function cell(value) {
    if (value == null || (typeof value === 'number' && !finite(value))) return null;
    if (typeof value === 'number') return value;
    const text = String(value);
    if (text.length > 32767) throw Error('項目が長すぎます。名称を短くして再試行してください。');
    return text;
  }

  // Excel limits a single cell to 32,767 UTF-16 units. Keep long lists of
  // vertices and settings intact, even at a surrogate pair or escaped quote.
  function addSetting(rows, source, key, value) {
    if (value === undefined) return;
    const raw = JSON.stringify(value, (name, v) => {
      if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) throw Error('数値配列を比較条件に保存できません。');
      return v;
    });
    const chunks = [];
    for (let i = 0; i < raw.length;) {
      let end = Math.min(i + 14000, raw.length);
      if (/[\uD800-\uDBFF]/.test(raw[end - 1])) end--;
      chunks.push(raw.slice(i, end));
      i = end;
    }
    chunks.forEach((chunk, i) => rows.push([source, key, i + 1, chunks.length,
      chunks.length === 1 ? raw : JSON.stringify(chunk)]));
  }

  function tables(report, now = new Date()) {
    const { st, msi, projectId, columns, molecules, genes, settings, evaluation } = report;
    if (!st || !msi || !Array.isArray(columns) || !columns.length ||
        !Array.isArray(genes) || !Array.isArray(molecules) || !(genes.length + molecules.length)) {
      throw Error('出力するROIの比較結果がありません。');
    }
    const stamp = now.toISOString();
    const id = [st, msi, stamp.replace(/[-:.]/g, '')].join('_');
    const candidate = root.MsiStPairs?.getPairForSt(st, projectId);
    const pair = !report.reference && candidate && candidate.section === msi && candidate.projectId === projectId
      ? candidate : null;
    const anatomical = pair?.adoption === 'anatomical_reference';
    const review = pair?.adoption === 'conditional' ? '条件付き' : pair?.adoption === 'deferred' ? '保留' : '';
    const pairing = review || (report.reference ? '近傍参照' : anatomical ? '解剖学的参照' : '登録ペア');
    const guide = [
      ['対象', '比較名', report.title],
      ['対象', '条件', report.subtitle],
      ['対象', '切片', 'MSI ' + msi + '　/　ST ' + st + '　' + pairing],
      ['解釈', '別標本・座標未登録', '左右で個別に選択した領域の記述統計です。画素とbinの一対一の対応はありません。'],
      ['結合', 'comparison_id / scope_id', '同じ出力の中で、対応表の1行ごとにscope_idを付けています。名前が同じ場合もIDで照合します。'],
      ['対応表', '領域・層', 'layerは絞り込んだ層です。st_areaとst_polygonsにはSTの領域と自由ROIを記録します。空欄はその条件で絞り込んでいません。'],
      ['対応表', 'st_areas_json', 'STラベルの一覧です。複数ラベルの和集合に、自由ROIの和集合と層の条件を適用し、各binを1回だけ数えます。'],
      ['対応表', 'auto_key / st_only', 'auto_keyはST領域を自動選択した辞書の版と項目です。st_onlyが1の組はMSIを集計していません。'],
      ['MSI', 'raw / corrected', '原値はa.u.です。補正欄は有効な設定で計算した画素の平均です。補正条件、単位、有効数を確認してください。'],
      ['MSI', 'raw_q1_au / raw_q3_au', '原値の第1・第3四分位数です。raw_iqr_auはその差です。'],
      ['ST', 'mean_cp10k', '各binの遺伝子カウントを同じbinの総RNAカウントで割って10,000倍し、実測0のbinを含めて平均しています。'],
      ['ST', 'detection_pct', '検出率（%）は100 × 検出bin数 ÷ 遺伝子別の有効bin数。bin数は細胞数や個体数とは異なります。'],
      ['ST', 'selected_bins', 'ST原カウントが未検証でも対象bin数を示します。表示用の値を発現量や検出率の集計に使用しません。'],
      ['数値', '0と空欄', '測定値0は数値の0です。空欄は未測定・算出不可・適用外などを表します。対象数と理由を併せて確認してください。'],
      ['品質確認', 'coverage_pct', 'MSIは補正有効画素数 ÷ 原値実測画素数、STは有効bin数 ÷ 選択bin数です。百分率で表示します。'],
      ['品質確認', 'excluded / reason_counts', 'MSIは原値実測のうち補正に使えない画素数と理由別件数、STは選択範囲内の対象外bin数を示します。'],
      ['条件', 'value_json', '各項目はJSON形式です。複数行に分割した場合は各行をJSON文字列として復号し、part順に連結してからJSONとして読み取ります。'],
      ['条件', '表示', '相対表示であっても、MSIとSTの表には相対化前の値を出力します。'],
      ['遺伝子', 'gene_order', '選択した遺伝子を指定順に収録します。切片に未収録の場合も名前を残します。'],
      ['CSV', '文字列', '表計算ソフトで数式として解釈されるおそれがある文字列には、先頭にアポストロフィを付加しています。'],
    ];
    if (anatomical) {
      guide.push(['条件', 'auto_areas', '解剖学的参照としてMSIとの対応候補にしたST領域の一覧です。実際に選択した範囲は対応表に記録します。']);
    }
    if (review) {
      guide.push(['対象', review, pair.reviewNote]);
      guide.push(['条件', 'suggested_areas', '条件付きの組で確認を要する候補です。保留の組では自動でMSIを対応付けません。実際の選択は対応表を確認してください。']);
      guide.push(['品質確認', 'quarantined_coordinates', '複数の由来で重複し、ROI作成・集計前に除外したST座標の数です。']);
    }
    if (anatomical || review) {
      guide.push(['条件', 'st_sources', 'STの由来ごとに、照合方法（verifiedBy）、照合対象（sha256Scope）、検証済みの収録遺伝子数（raw_gene_count）と選択中の検証済み遺伝子（verified_genes）を記録します。']);
      guide.push(['品質確認', 'partial', 'STの対象binの一部だけで原カウントが確認できた場合です。未検証・未収録のbinは分母に含めません。']);
    }
    const includeRatio = settings?.metric === 'ratio';
    if (includeRatio) {
      guide.push(['MSI', 'positive_d4_mean', '探索用。5-HTが実測され、D4-5-HTが有限かつ正である画素ごとに5-HTをD4-5-HTで割り、平均した値です。保存補正とは別に集計します。']);
    }
    const mapping = [], msiRows = [], stRows = [], qc = [], conditions = [];
    const metadata = { exported_at: stamp, app_version: root.APP_VERSION, st_section: st, msi_section: msi,
      project_id: projectId, pairing, adoption: pair?.adoption, auto_areas: pair?.autoAreas,
      review_note: pair?.reviewNote, suggested_areas: pair?.suggestedAreas,
      registration: 'not_registered', molecules, genes, relative: !!report.relative };
    for (const [source, data] of [['comparison', metadata], ['settings', settings], ['evaluation', evaluation]]) {
      for (const [key, value] of Object.entries(data || {})) addSetting(conditions, source, key, value);
    }
    if (report.relative && report.series?.length) {
      const scales = root.RoiCharts.scales(columns, report.series);
      scales.forEach(({ indices, ...scale }, i) =>
        addSetting(conditions, 'display_scale', String(i + 1), { ...scale, scopes: indices.map(scopeId) }));
      guide.push(['条件', 'display_scale', '系列と対象範囲ごとの最大値を記録します。relativeがtrueのとき、表示値は元の集計値 ÷ 最大値 × 100です。']);
    }
    columns.forEach((column, index) => {
      const scope = scopeId(index);
      const { label, group, layer, geometry, bins } = column;
      const selection = settings?.groups?.find(item => item.name === group);
      const areas = column.areas ?? selection?.areas ?? (column.area ? [column.area] : []);
      const stOnly = column.roiId === null;
      const msiReason = column.reason || (stOnly ? '対象外（STのみ）' : '');
      mapping.push([scope, label, group, layer, msi, column.roiName, column.roiId, geometry,
        st, areas.join(' ∪ '), column.polygons?.length ? JSON.stringify(column.polygons) : null, bins, pairing, msiReason,
        areas.length ? JSON.stringify(areas) : null, column.autoKey ?? selection?.autoKey, Number(stOnly)]);
      for (const molecule of molecules) {
        const m = column.stats?.[molecule] || {};
        const reason = m.reason || msiReason || (!finite(m.median) ? '原値なし' : '');
        const corrReason = m.correctedReason || (!finite(m.correctedMean) ? reason || '補正値なし' : '');
        const ratio = includeRatio && molecule === '5-HT';
        const coverage = m.coverage;
        const iqr = difference(m.q3, m.q1);
        msiRows.push([scope, label, msi, molecule, geometry, m.n, m.median, m.mean, m.q1, m.q3, iqr,
          m.correctedMean, m.correctedN, m.method, m.unit, reason, corrReason,
          ...(ratio ? [m.positiveD4Mean, m.positiveD4N, difference(m.n, m.positiveD4N), m.positiveD4Reason || reason] : [])]);
        qc.push([scope, label, 'MSI', molecule, geometry, m.n, difference(geometry, m.n), m.correctedN,
          difference(m.n, m.correctedN), finite(coverage) ? 100 * coverage : null, m.status, reason, corrReason,
          m.warnings, codes(m.rawReasonCodes), codes(m.reasonCodes), JSON.stringify(m.reasonCounts || {}), m.profileId, m.profileRevision]);
      }
      for (const gene of genes) {
        const g = column.expression?.[gene] || {};
        const reason = g.reason || (!finite(g.mean) ? '有効な発現量なし' : '');
        stRows.push([scope, label, st, gene, g.mean, g.detected, g.n, g.pct, bins, reason]);
        const status = !finite(g.mean) ? 'unavailable' : (anatomical || review) && g.n < bins ? 'partial' : 'ok';
        qc.push([scope, label, 'ST', gene, bins, null, null, g.n, difference(bins, g.n),
          bins > 0 && finite(g.n) ? 100 * g.n / bins : null, status, reason]);
      }
    });

    function table(name, file, fields, rows) {
      const header = [...fields.split(' '), 'comparison_id'];
      const data = rows.map(row => header.map((key, i) => key === 'comparison_id' ? id : cell(row[i])));
      return { name, file, header, data };
    }
    return [
      table('説明', '01_guide', '区分 項目 説明', guide),
      table('対応表', '02_scopes', 'scope_id label group layer msi_section msi_roi msi_roi_id roi_pixels st_section st_area st_polygons selected_bins pair_type msi_reason st_areas_json auto_key st_only', mapping),
      table('MSI', '03_MSI', 'scope_id label msi_section molecule roi_pixels measured_pixels raw_median_au raw_mean_au raw_q1_au raw_q3_au raw_iqr_au corrected_mean corrected_pixels method unit raw_reason corrected_reason' +
        (includeRatio ? ' positive_d4_mean positive_d4_pixels positive_d4_excluded positive_d4_reason' : ''), msiRows),
      table('ST', '04_ST', 'scope_id label st_section gene mean_cp10k detected_bins eligible_bins detection_pct selected_bins reason', stRows),
      table('品質確認', '05_QC', 'scope_id label type feature selected measured_pixels missing_raw_pixels valid excluded coverage_pct status reason corrected_reason warnings raw_codes correction_codes reason_counts profile_id profile_revision', qc),
      table('条件', '06_settings', 'source key part parts value_json', conditions),
      table('遺伝子', '07_genes', 'gene_order gene st_section', genes.map((gene, i) => [i + 1, gene, st])),
    ];
  }

  function csvCell(value) {
    if (value == null) return '';
    if (typeof value === 'number') return String(value);
    let text = String(value);
    if (/^[\s\u0000-\u001f]*[=+@\-＝＋＠－]|^[\r\n\t]/u.test(text)) text = "'" + text;
    return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }

  function csvZip(snapshot) {
    const zip = new root.JSZip();
    for (const { file, header, data } of snapshot) {
      const lines = [header, ...data].map(row => row.map(csvCell).join(','));
      zip.file(file + '.csv', '\uFEFF' + lines.join('\r\n') + '\r\n');
    }
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  }

  function workbook(snapshot) {
    const xlsx = root.XLSX, book = xlsx.utils.book_new();
    for (const { name, header, data } of snapshot) {
      // Supply strings to aoa_to_sheet, never user-authored formula objects.
      const sheet = xlsx.utils.aoa_to_sheet([header, ...data], { dense: true });
      sheet['!cols'] = header.map((key, i) => {
        const width = data.reduce((max, row) => typeof row[i] === 'string' ?
          Math.max(max, row[i].replace(/[^\x00-\x7f]/g, 'xx').length) : max, key.length);
        return { wch: Math.max(14, Math.min(key === '説明' ? 118 : 58, width + 3)) };
      });
      sheet['!autofilter'] = { ref: sheet['!ref'] };
      xlsx.utils.book_append_sheet(book, sheet, name);
    }
    return xlsx.write(book, { bookType: 'xlsx', type: 'buffer', compression: true });
  }

  const loading = new Map();
  function dependency(key, field) {
    if (root[key]) return Promise.resolve();
    if (!loading.has(key)) {
      const script = root.document.createElement('script');
      const src = root.document.querySelector('#mx-layer-panel')?.dataset[field];
      if (!src) throw Error(key + ' の出力設定を確認してください。');
      script.src = src;
      loading.set(key, new Promise((resolve, reject) => {
        const fail = () => reject(Error(key + ' の出力ライブラリを読み込めませんでした。再試行してください。'));
        script.onload = () => root[key] ? resolve() : fail();
        script.onerror = fail;
        root.document.head.append(script);
      }).finally(() => { loading.delete(key); script.remove(); }));
    }
    return loading.get(key);
  }

  async function download(report, format) {
    if (format !== 'csv' && format !== 'xlsx') throw Error('ExcelまたはCSVを選択してください。');
    const snapshot = tables(report), csv = format === 'csv';
    const name = ('ROI_' + report.msi + '_' + report.st).replace(/[^A-Za-z0-9_-]/g, '_');
    if (csv) await dependency('JSZip', 'jszipSrc');
    else await dependency('XLSX', 'xlsxSrc');
    const blob = new Blob([csv ? await csvZip(snapshot) : workbook(snapshot)], {
      type: csv ? 'application/zip' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = root.document.createElement('a');
    try {
      link.href = url;
      link.download = name + (csv ? '_CSV.zip' : '.xlsx');
      root.document.body.append(link);
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  }

  root.RoiExport = Object.freeze({ download });
  if (typeof module === 'object' && module.exports) module.exports = { download, tables, csvZip, workbook };
})(typeof window === 'object' ? window : globalThis);

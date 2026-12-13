// Native fluorescence summaries. Retain statistics and geometry only, never the decoded TIFFs.
(function (g) {
  'use strict';
  const stains = { G: 'TH', R: 'TPH2', B: 'Hoechst' };
  const keys = Object.keys(stains);
  function measure(data, points) {
    return Object.fromEntries(keys.map(k => [k, g.ImmunoQuant.stats(data.frames[k], points, { quartiles: true })]));
  }
  function regions(data, state) {
    return g.ImmunoNative.restore(state, data.source).map(roi => ({ roi, stats: measure(data, roi.points) }));
  }
  function analyze(data, project) {
    const { width, height } = data.source;
    const files = Object.fromEntries(data.parts.map(p => [p.color, p.filename]));
    const whole = measure(data, [[0,0], [width,0], [width,height], [0,height]]);
    const result = { whole, files, regions: [], error: '' };
    try { result.regions = regions(data, project?.immunoAnalysis); }
    catch (err) { result.error = '保存済みの免染ROIを集計できません。' + err.message; }
    return result;
  }
  function rois(slice) {
    return structuredClone(slice.analysis.regions.map(r => r.roi));
  }
  function setRois(slice, data, rois) {
    if (!['sha256','width','height'].every(k => slice.source[k] === data.source[k]))
      throw new Error('免染ROIの原画像が一致しません。');
    slice.analysis.regions = regions(data, { version: 1, rois });
  }

  function records(slices) {
    const rows = [];
    for (const s of slices) {
      if ([26,27].includes(Number(s.n)) || !s.analysis) continue;
      const { whole, files, regions, error } = s.analysis;
      for (const { roi, stats } of [{ stats: whole }, ...regions]) {
        const origin = roi ? (s.draftRoiIds?.has(roi.id) ? '3d_session' : 'saved') : '';
        for (const key of keys) {
          rows.push({ n: s.n, sha: s.source.sha256, file: files[key], key, roi, origin, stats: stats[key], error });
        }
      }
    }
    return rows;
  }
  function table(rows) {
    return [
      ['slice','source_sha256','file','scope','roi_id','roi_name','stain','component','n_pixels','mean',
        'median','sd_population','min','q1_inc','q3_inc','max','n_255','roi_origin','warning'],
      ...rows.map(({n, sha, file, roi, key, stats: s, origin, error}) => [
        n, sha, file, roi ? 'roi' : 'full_frame', roi?.id || '', roi?.name || '', stains[key], key,
        s.count, s.mean, s.median, s.sd, s.min, s.q1, s.q3, s.max, s.at255, origin, error
      ])
    ];
  }
  function csv(rows) {
    function cell(value) {
      if (value == null || typeof value === 'number') return String(value ?? '');
      const text = String(value);
      return '"' + (/^\s*[=+@-]/.test(text) ? "'" : '') + text.replaceAll('"','""') + '"';
    }
    return table(rows).map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
  }
  function workbook(rows) {
    const x = g.XLSX;
    if (!x?.utils) throw new Error('Excel出力を利用できません。CSVをお使いください。');
    const book = x.utils.book_new();
    x.utils.book_append_sheet(book, x.utils.aoa_to_sheet(table(rows)), '原画素の統計');
    // Preserve native polygon vertices as numeric cells, independent of the 3D pose.
    const points = [['slice','source_sha256','roi_id','roi_name','vertex','x','y']];
    for (const {n, sha, roi, key} of rows) {
      if (!roi || key !== keys[0]) continue;
      roi.points.forEach(([x,y], i) => points.push([n,sha,roi.id,roi.name,i + 1,x,y]));
    }
    if (points.length > 1) x.utils.book_append_sheet(book, x.utils.aoa_to_sheet(points), 'ROI頂点');
    return book;
  }

  const markup = [
    '<header><h2 id="ifstats-title">免染の原画素を比較</h2><button id="ifstats-close">閉じる</button></header>',
    '<p>3Dに表示中の切片について、TIFFの元の画素値（0〜255）を0も含めて集計します。画像全体には組織外の背景も含みます。表示の濃淡や不透明度は集計に影響しません。</p>',
    '<div class="ifstats-tools"><label>染色 <select id="ifstats-color"><option value="">3色すべて</option></select></label>',
    '<label>領域 <select id="ifstats-region"><option value="frame">画像全体</option><option value="all">画像全体と全ROI</option></select></label>',
    '<span id="ifstats-size"></span></div>',
    '<p>箱は第1〜第3四分位数、白線は中央値、ひげは最小〜最大値。横軸は全行共通の0〜255です。標準偏差は画素数を分母にして計算します。</p>',
    '<div class="ifstats-scroll" tabindex="0"><table><thead><tr>',
    ...['切片','領域','染色','分布　0 〜 255','画素数','平均','中央値','標準偏差','最小','第1四分位','第3四分位','最大','強度255の画素数'].map(x => '<th>' + x + '</th>'),
    '</tr></thead><tbody></tbody></table></div>',
    '<footer><button id="ifstats-csv">全集計をCSV出力</button><button id="ifstats-xlsx">全集計をExcel出力</button>',
    '<span>表示中の切片の全領域・3色を出力します。ExcelにはROIの頂点座標も含まれます。</span></footer>',
    '<p>同名のROIは切片ごとに独立しています。撮影条件や背景による違いがあり、数値は絶対量を表しません。</p>',
    '<p id="ifstats-warning" role="alert" hidden></p><p id="ifstats-error" role="alert" hidden></p>'
  ].join('');
  function boxplot(s) {
    const plot = document.createElement('div');
    plot.className = 'ifstats-box';
    plot.setAttribute('aria-hidden','true');
    function line(cls, a, b) {
      const bar = document.createElement('span');
      bar.className = cls;
      bar.style.left = (a / 255 * 100) + '%';
      bar.style.width = ((b - a) / 255 * 100) + '%';
      plot.append(bar);
    }
    line('extent', s.min, s.max);
    line('quartiles', s.q1, s.q3);
    line('median', s.median, s.median);
    return plot;
  }
  function open({ slices, selectedN, signal }) {
    if (signal?.aborted || document.getElementById('ifstats')) return;
    const rows = records(slices);
    if (!rows.length) throw new Error('表示中の切片で原画素の集計を利用できません。');
    const dialog = document.createElement('dialog');
    dialog.id = 'ifstats';
    dialog.setAttribute('aria-labelledby','ifstats-title');
    dialog.innerHTML = markup;
    const el = name => dialog.querySelector('#ifstats-' + name);
    const color = el('color'), region = el('region'), body = dialog.querySelector('tbody');
    for (const k of keys) color.add(new Option(stains[k], k));
    const names = [...new Set(rows.filter(r => r.roi).map(r => r.roi.name))];
    names.forEach((name,i) => region.add(new Option('ROI　' + name, String(i))));
    const warnings = rows.filter(r => !r.roi && r.key === keys[0] && r.error);
    if (warnings.length) {
      el('warning').textContent = warnings.map(r => 'Slice ' + r.n + '　' + r.error).join(' / ');
      el('warning').hidden = false;
    }
    function render() {
      const filtered = rows.filter(r =>
        (!color.value || color.value === r.key) && (region.value === 'all' ||
          (region.value === 'frame' ? !r.roi : r.roi?.name === names[Number(region.value)])));
      el('size').textContent = new Set(filtered.map(r => r.n)).size + ' 切片';
      body.replaceChildren();
      for (const { n, roi, origin, key, stats: s } of filtered) {
        const tr = body.insertRow();
        tr.dataset.color = key;
        if (n === selectedN) tr.className = 'selected';
        const label = roi ? roi.name + (origin === '3d_session' ? '（3Dで追加）' : '（保存済み）') : '画像全体';
        for (const v of ['Slice ' + n, label, stains[key]]) tr.insertCell().textContent = v;
        const box = tr.insertCell();
        if (s.count) box.append(boxplot(s));
        else box.textContent = '対象画素なし';
        for (const v of [s.count,s.mean,s.median,s.sd,s.min,s.q1,s.q3,s.max,s.at255])
          tr.insertCell().textContent = v == null ? '—' : Number.isInteger(v) ? String(v) : String(+v.toFixed(3));
      }
    }
    color.onchange = region.onchange = render;
    const close = () => dialog.close();
    el('close').onclick = close;
    dialog.onkeydown = e => e.stopPropagation();
    dialog.onclose = () => {
      signal?.removeEventListener('abort', close);
      dialog.remove();
    };
    function download(format) {
      el('error').hidden = true;
      try {
        if (format === 'xlsx') return g.XLSX.writeFile(workbook(rows), 'IF_native_statistics.xlsx');
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob(['\uFEFF', csv(rows)], {type:'text/csv;charset=utf-8'}));
        link.download = 'IF_native_statistics.csv';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      } catch (err) {
        el('error').hidden = false;
        el('error').textContent = '出力できません。' + err.message;
      }
    }
    el('csv').onclick = () => download('csv');
    el('xlsx').onclick = () => download('xlsx');
    el('xlsx').disabled = !g.XLSX?.utils || !g.XLSX.writeFile;
    render();
    document.body.append(dialog);
    dialog.showModal();
    signal?.addEventListener('abort', close, { once: true });
    return dialog;
  }
  g.ImmunoStatistics = Object.freeze({ analyze, rois, setRois, open, records, csv, workbook });
})(typeof window === 'undefined' ? globalThis : window);

// Inspect one source TIFF at a time. All geometry and readings use native coordinates.
(function (g) {
  'use strict';

  const stains = { G: 'TH', R: 'TPH2', B: 'Hoechst' };
  const keys = Object.keys(stains);
  const maxAdditions = 256;
  const markup = `
    <header>
      <h2 id="if3d-detail-title"></h2>
      <span id="if3d-detail-size"></span>
      <button id="if3d-detail-close">閉じる</button>
    </header>
    <div class="ifdetail-body">
      <div class="ifdetail-main">
        <div class="ifdetail-controls">
          <select id="if3d-detail-channel" aria-label="表示する染色"></select>
          <label>表示上限 <input id="if3d-detail-high" type="number" min="1" max="255"></label>
          <button id="if3d-detail-raw">TIFF原色</button>
          <div class="ifdetail-zoom">
            <button id="if3d-detail-out" aria-label="縮小">−</button>
            <button id="if3d-detail-in" aria-label="拡大">＋</button>
            <button id="if3d-detail-actual" title="原画素を画面の1ピクセルに対応させます">等倍</button>
            <button id="if3d-detail-fit">全体表示</button>
          </div>
        </div>
        <p id="if3d-detail-file"></p>
        <div class="ifdetail-controls" id="if3d-detail-focus" hidden>
          <output id="if3d-detail-point"></output>
          <button id="if3d-detail-center">この画素を等倍で表示</button>
        </div>
        <div class="ifdetail-frame">
          <canvas id="if3d-detail-canvas" aria-label="免染TIFFの原画と多角形ROI"></canvas>
        </div>
        <output id="if3d-detail-hover" aria-live="off"></output>
        <p>ホイールで拡大・縮小、ドラッグで移動。表示上限はこの画面だけに適用します。</p>
      </div>
      <div class="ifdetail-panel">
        <h3>解析する領域</h3>
        <select id="if3d-detail-roi" aria-label="解析する領域"></select>
        <div class="ifdetail-controls">
          <button id="if3d-detail-new">＋ ROIを作成</button>
          <button id="if3d-detail-remove" hidden>追加を取り消す</button>
        </div>
        <div id="if3d-detail-editor" hidden>
          <label>ROI名 <input id="if3d-detail-name" maxlength="128" autocomplete="off"></label>
          <p>画像上をクリックして3点以上で囲み、確定してください。最後の点でダブルクリックしても確定できます。</p>
          <div class="ifdetail-controls">
            <button id="if3d-detail-undo">1点戻す</button>
            <button id="if3d-detail-cancel">中止</button>
            <button id="if3d-detail-done">確定</button>
          </div>
        </div>
        <p id="if3d-detail-status" role="alert"></p>
        <p>保存済みROIは読み取り専用です。新しいROIを残すには免染3D画面で「追加ROIを保存」を押してください。</p>
        <h3>原画素の集計 <span>0〜255</span></h3>
        <table id="if3d-detail-stats">
          <thead><tr><th>指標</th><th>TH</th><th>TPH2</th><th>Hoechst</th></tr></thead>
          <tbody></tbody>
        </table>
        <p>0を含む各染色の原画素を集計します。画像全体には組織外の背景も含まれます。SDは母標準偏差です。</p>
      </div>
    </div>`;

  function open({ slice, channels, signal, onChange, focus }) {
    if (signal?.aborted || document.getElementById('if3d-detail')) return;
    const { native: data, analysis } = slice;
    const { frames, source } = data;
    const dialog = document.createElement('dialog');
    dialog.id = 'if3d-detail';
    dialog.setAttribute('aria-labelledby', 'if3d-detail-title');
    dialog.innerHTML = markup;
    const el = name => dialog.querySelector('#if3d-detail-' + name);
    const channel = el('channel'), high = el('high'), region = el('roi'), name = el('name');
    const additions = slice.draftRoiIds ??= new Set();
    const upper = {};
    for (const k of keys) {
      channel.add(new Option(stains[k], k));
      upper[k] = channels[k].high;
    }
    channel.value = keys.find(k => channels[k].enabled) || 'G';
    if (Number.isInteger(focus?.x) && Number.isInteger(focus.y) &&
        focus.x >= 0 && focus.x < source.width && focus.y >= 0 && focus.y < source.height) {
      const { x, y } = focus;
      const key = keys.includes(focus.channel) ? focus.channel : channel.value;
      channel.value = key;
      upper[key] = 255;
      el('focus').hidden = false;
      el('point').textContent = 'MIPの元画素　x ' + x + '　y ' + y + '　｜　' +
        stains[key] + ' ' + frames[key].values[y * source.width + x];
      el('center').onclick = () => canvas.focusPixel(x, y);
    }
    el('title').textContent = '免染TIFF　Slice ' + slice.n;
    el('size').textContent = source.width + ' × ' + source.height + ' px';
    let draft = [];
    const canvas = g.ImmunoCanvas.create(el('canvas'), {
      onHover(x, y) {
        el('hover').textContent = x == null ? '画像にカーソルを合わせて3色の原画素値を確認' :
          'x ' + x + '　y ' + y + '　｜　' + keys.map(k =>
            stains[k] + ' ' + frames[k].values[y * source.width + x]).join('　');
      },
      onDraft(points) {
        draft = points;
        el('undo').disabled = !draft.length;
        el('done').disabled = draft.length < 3;
        el('status').textContent = analysis.error || '';
      },
      onFinish: finish
    });
    function showFrame() {
      const k = channel.value;
      high.value = upper[k];
      const raw = upper[k] === 255;
      el('raw').setAttribute('aria-pressed', raw);
      const original = frames[k].rgb;
      el('raw').textContent = original ? 'TIFF原色' : '0〜255';
      el('file').textContent = analysis.files[k] + '　' +
        (raw && original ? '記録色' : k + '成分' + (raw ? '' : 'を表示用に強調'));
      canvas.setFrame(frames[k], k, 0, upper[k]);
    }
    channel.onchange = showFrame;
    high.onchange = () => {
      if (high.validity.valid && high.value) upper[channel.value] = high.valueAsNumber;
      showFrame();
    };
    el('raw').onclick = () => { upper[channel.value] = 255; showFrame(); };
    el('fit').onclick = canvas.fit;
    el('actual').onclick = canvas.actual;
    el('in').onclick = () => canvas.scaleBy(1.5);
    el('out').onclick = () => canvas.scaleBy(1 / 1.5);

    function showStats() {
      const selected = analysis.regions.find(r => r.roi.id === region.value);
      const stats = selected ? selected.stats : analysis.whole;
      canvas.setRois(analysis.regions.map(r => r.roi), region.value);
      el('remove').hidden = !additions.has(region.value) || !!analysis.error;
      const body = el('stats').tBodies[0];
      body.replaceChildren();
      const labels = { count: '画素数', mean: '平均', median: '中央値', sd: 'SD',
        min: '最小', max: '最大', at255: '255の数' };
      for (const [metric, label] of Object.entries(labels)) {
        const row = body.insertRow();
        row.insertCell().textContent = label;
        for (const k of keys) {
          const value = stats[k][metric];
          row.insertCell().textContent = value == null ? '—' : String(+value.toFixed(3));
        }
      }
    }
    function listRegions(id = '') {
      const full = additions.size >= maxAdditions;
      el('new').disabled = full || !!analysis.error;
      el('status').textContent = analysis.error || (full ? '1切片に追加できるROIは' + maxAdditions + '件までです。' : '');
      region.replaceChildren(new Option('画像全体', ''));
      for (const { roi } of analysis.regions) {
        region.add(new Option(roi.name + (additions.has(roi.id) ? '（3Dで追加）' : '（保存済み）'), roi.id));
      }
      region.value = id;
      showStats();
    }
    function edit(drawing) {
      el('editor').hidden = !drawing;
      el('new').hidden = drawing;
      el('remove').disabled = region.disabled = drawing;
      canvas.setDrawing(drawing);
      canvas.clearDraft();
      if (drawing) {
        let i = 1;
        while (analysis.regions.some(r => r.roi.name.trim() === 'ROI ' + i)) i++;
        name.value = 'ROI ' + i;
        name.select();
      }
    }
    function finish() {
      if (el('editor').hidden || analysis.error || additions.size >= maxAdditions) return;
      const label = name.value.trim();
      const rois = g.ImmunoStatistics.rois(slice);
      try {
        if (!label) throw new Error('ROI名を入力してください。');
        if (rois.some(r => r.name.trim() === label)) throw new Error('この切片内で重複しないROI名にしてください。');
        if (!g.ImmunoQuant.stats(frames.G, draft).count) throw new Error('画素の中心を含む範囲を囲んでください。');
        const id = 'if3d-' + g.crypto.randomUUID();
        g.ImmunoStatistics.setRois(slice, data, [...rois, { id, name: label, source, points: draft }]);
        additions.add(id);
        edit(false);
        listRegions(id);
      } catch (err) {
        el('status').textContent = err.message;
        return;
      }
      onChange?.();
    }
    region.onchange = showStats;
    el('new').onclick = () => edit(true);
    el('undo').onclick = canvas.undo;
    el('cancel').onclick = () => edit(false);
    el('done').onclick = finish;
    el('remove').onclick = () => {
      const id = region.value;
      if (!additions.has(id) || analysis.error || !g.confirm('選択したROIの追加を取り消しますか？')) return;
      try {
        g.ImmunoStatistics.setRois(slice, data, g.ImmunoStatistics.rois(slice).filter(r => r.id !== id));
      } catch (err) {
        el('status').textContent = err.message;
        return;
      }
      additions.delete(id);
      listRegions();
      onChange?.();
    };

    function dispose() {
      if (!dialog.isConnected) return;
      signal?.removeEventListener('abort', dispose);
      canvas.destroy();
      el('canvas').width = el('canvas').height = 0;
      dialog.close();
      dialog.remove();
    }
    function close() {
      if (!draft.length || g.confirm('描画中のROIを破棄して閉じますか？')) dispose();
    }
    el('close').onclick = close;
    dialog.onkeydown = event => event.stopPropagation();
    dialog.oncancel = event => { event.preventDefault(); close(); };
    dialog.onclose = dispose;
    signal?.addEventListener('abort', dispose, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    showFrame();
    listRegions();
    if (!el('focus').hidden) canvas.focusPixel(focus.x, focus.y);
  }
  g.ImmunoDetail = Object.freeze({ open, maxAdditions });
})(window);

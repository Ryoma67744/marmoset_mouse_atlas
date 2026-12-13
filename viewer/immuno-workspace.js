/* Independent ROI review. MSI is read only, selected explicitly and never projected. */
(function (g) {
  'use strict';
  const markup = [
    '<header><div><h2 id="if-title">免染の数値とROI</h2><p id="if-source"></p></div>',
    '<button id="if-close">閉じる</button></header>',
    '<p id="if-status" role="status" aria-live="polite">3色のTIFF原画像を照合中…</p>',
    '<div class="if-body" hidden><section class="if-image">',
    '<div class="if-row"><select id="if-channel" aria-label="免染チャンネル">',
    '<option value="G">TH・緑</option><option value="R">TPH2・赤</option><option value="B">Hoechst・青</option></select>',
    '<label><input type="checkbox" id="if-gray"> 白黒</label>',
    '<label>表示範囲 <input id="if-low" type="number" min="0" max="254" aria-label="下限"></label>',
    '〜 <input id="if-high" type="number" min="1" max="255" aria-label="上限">',
    '<button id="if-reset">0–255</button><button id="if-rotate">右90°</button><button id="if-fit">全体表示</button></div>',
    '<div class="if-stage"><canvas id="if-canvas" aria-label="免染原画像と独立したROI"></canvas></div>',
    '<output id="if-hover"></output><p>ホイールで拡大、ドラッグで移動。回転と濃淡は表示専用です。</p>',
    '</section><aside><h3>免染ROI</h3>',
    '<div class="if-row"><select id="if-roi" aria-label="免染ROIを選択"></select>',
    '<button id="if-new" class="if-primary">新規ROI</button><button id="if-rename">名称変更</button><button id="if-delete">削除</button></div>',
    '<div id="if-editor" hidden><label>ROI名 <input id="if-name" maxlength="100" autocomplete="off"></label>',
    '<p>画像上で3点以上クリックし「確定」または最後の点をダブルクリックします。</p>',
    '<div class="if-row"><span id="if-points"></span><button id="if-undo">1点戻す</button>',
    '<button id="if-cancel">取消</button><button id="if-done" class="if-primary">確定</button></div></div>',
    '<div id="if-stats"></div><p>原寸画素の相対強度（0〜255）。0を含み、背景は差し引きません。撮影条件の違いにご注意ください。</p>',
    '<div class="if-row"><button id="if-save" class="if-primary">免染ROIを保存</button><button id="if-csv">全免染ROIをCSV出力</button></div>',
    '<h3>MSIの既存ROIと比較<span>任意</span></h3>',
    '<div class="if-row"><select id="if-msi-roi" aria-label="MSIのROI"></select><select id="if-molecule" aria-label="MSIの分子"></select></div>',
    '<p id="if-msi-summary"></p><p>別々に選んだ領域の参考値です。MSIは補正前の生値を使用します。画素や単位の対応付けは行いません。</p>',
    '</aside></div>'
  ].join('');

  function csvFile(project, rois, parts, measure) {
    const rows = [['section', 'roi_id', 'roi_name', 'source_sha256', 'file', 'stain', 'channel', 'n', 'mean', 'median', 'min', 'max', 'sd_population', 'n_255']];
    for (const roi of rois) {
      const stats = measure(roi);
      parts.forEach(({filename, label, color}, i) => {
        const s = stats[i];
        rows.push([project.displayName, roi.id, roi.name, roi.source.sha256, filename, label, color, s.count, s.mean, s.median, s.min, s.max, s.sd, s.at255]);
      });
    }
    const escape = v => {
      const s = String(v ?? '');
      return '"' + (/^\s*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
    };
    const text = rows.map(r => r.map(escape).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF', text], {type:'text/csv;charset=utf-8'}));
    a.download = 'IF_ROI_' + String(project.displayName || 'slice').replace(/[^\w.-]+/g, '_') + '.csv';
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }

  async function open({ project, roiData, rasters, save }) {
    if (document.getElementById('if-workspace') || !ImmunoNative.group(project)) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'if-workspace';
    dialog.setAttribute('aria-labelledby', 'if-title');
    dialog.innerHTML = markup;
    document.body.append(dialog);
    const el = id => dialog.querySelector('#if-' + id);
    const say = (message, error = false) => {
      el('status').textContent = message;
      el('status').classList.toggle('if-error', error);
    };
    let canvas, dirty = false, writing = false, drawing = false;
    const unload = ev => { if (dirty || writing || drawing) { ev.preventDefault(); ev.returnValue = ''; } };
    const close = () => {
      if (writing || ((dirty || drawing) && !confirm('保存していない免染ROIの編集を破棄しますか？'))) return;
      dialog.close();
    };
    el('close').onclick = close;
    dialog.oncancel = ev => { ev.preventDefault(); close(); };
    dialog.onkeydown = ev => ev.stopPropagation();
    dialog.onclose = () => {
      g.removeEventListener('beforeunload', unload);
      canvas?.destroy(); dialog.remove();
    };
    g.addEventListener('beforeunload', unload);
    dialog.showModal();
    try {
      const data = await ImmunoNative.load(project, id => ProjectStorage.getBlob(id), () => !dialog.open);
      if (!dialog.open || !data) return;
      const { source, parts, frames } = data;
      const { width, height } = source;
      const rois = ImmunoNative.restore(project.immunoAnalysis, source);
      let selected = rois[0], draft = [];
      const cache = new WeakMap();
      const measure = roi => {
        if (!cache.has(roi)) cache.set(roi, parts.map(p => ImmunoQuant.stats(frames[p.color], roi.points)));
        return cache.get(roi);
      };
      const fmt = n => Number.isFinite(n) ? String(+n.toPrecision(6)) : '—';
      el('source').textContent = [project.displayName, width + ' × ' + height + ' px', ...parts.map(p => p.filename)].join('  /  ');
      const ranges = { G:[12,36], R:[0,40], B:[0,72] };
      function showChannel() {
        const color = el('channel').value, [low, high] = ranges[color];
        el('low').value = low; el('high').value = high;
        canvas.setFrame(frames[color], el('gray').checked ? 'gray' : color, low, high);
      }
      function updateButtons() {
        el('editor').hidden = !drawing;
        el('points').textContent = draft.length + '点';
        el('done').disabled = draft.length < 3;
        el('undo').disabled = !draft.length;
        el('new').disabled = drawing || writing;
        for (const id of ['roi', 'delete', 'rename', 'csv']) el(id).disabled = !selected || drawing || writing;
        el('save').disabled = !dirty || drawing || writing;
        el('close').disabled = writing;
      }
      function render() {
        el('roi').replaceChildren(...rois.map(r => new Option(r.name, r.id)));
        if (selected) el('roi').value = selected.id;
        else el('roi').add(new Option('ROIなし', ''));
        canvas.setRois(rois, selected?.id);
        updateButtons();
        const box = el('stats');
        if (!selected) { box.textContent = '「新規ROI」で原画像上に領域を描くと、同じ範囲を3色で集計します。'; return; }
        const values = measure(selected);
        const table = document.createElement('table');
        const row = (cells, tag = 'td') => {
          const tr = table.insertRow();
          cells.forEach(v => { const cell = document.createElement(tag); cell.textContent = v; tr.append(cell); });
        };
        row(['原寸', ...parts.map(p => p.label)], 'th');
        for (const [name,key] of [['画素数','count'],['平均','mean'],['中央値','median'],['最小','min'],['最大','max'],['標準偏差','sd'],['255の画素数','at255']])
          row([name, ...values.map(v => key === 'sd' || key === 'mean' ? fmt(v[key]) : v[key] ?? '—')]);
        box.replaceChildren(table);
      }
      const status = () => say(dirty ? '未保存の変更があります。「免染ROIを保存」でこの端末に保存できます。' : '免染原画像の座標で計測します。');
      function endDraft() {
        drawing = false; canvas.setDrawing(false); canvas.clearDraft(); render(); status();
      }
      function finish() {
        if (!drawing) return;
        const name = el('name').value.trim();
        if (!name || rois.some(r => r.name === name)) return say('重複しないROI名を入力してください。', true);
        try {
          ImmunoQuant.validatePolygon(draft, width, height);
          const roi = { name, id: g.crypto.randomUUID(), source, points: structuredClone(draft) };
          if (!measure(roi)[0].count) return say('画素中心を含むように領域を広げてください。', true);
          rois.push(roi); selected = roi; dirty = true; endDraft();
        } catch (err) { say(err.message, true); }
      }
      dialog.querySelector('.if-body').hidden = false;
      canvas = ImmunoCanvas.create(el('canvas'), {
        onDraft(points) { draft = points; updateButtons(); },
        onFinish: finish,
        onHover(x, y) {
          el('hover').textContent = x == null ? '左上の画素を (0, 0) として表示' :
            ['x ' + x + '  y ' + y, ...parts.map(p => p.label + ' ' + frames[p.color].values[y * width + x])].join('   /   ');
        }
      });
      el('channel').onchange = el('gray').onchange = showChannel;
      el('low').onchange = el('high').onchange = () => {
        const low = el('low').valueAsNumber, high = el('high').valueAsNumber;
        if (low >= 0 && low < high && high <= 255) ranges[el('channel').value] = [low,high];
        showChannel();
      };
      el('reset').onclick = () => { ranges[el('channel').value] = [0,255]; showChannel(); };
      el('fit').onclick = canvas.fit;
      el('rotate').onclick = () => canvas.rotate(90);
      el('new').onclick = () => {
        let i = rois.length + 1;
        while (rois.some(r => r.name === 'ROI ' + i)) i++;
        el('name').value = 'ROI ' + i;
        drawing = true; canvas.setDrawing(true); updateButtons();
        el('name').select(); say('新しい領域を描画中です。確定するまでは直前の集計を表示します。');
      };
      el('undo').onclick = canvas.undo;
      el('cancel').onclick = endDraft;
      el('done').onclick = finish;
      el('roi').onchange = () => { selected = rois.find(r => r.id === el('roi').value); render(); };
      el('rename').onclick = () => {
        const name = prompt('新しいROI名', selected.name)?.trim();
        if (!name || name === selected.name) return;
        if (name.length > 100 || rois.some(r => r.name === name)) return say('重複しない100文字以内の名前を指定してください。', true);
        selected.name = name; dirty = true; render(); status();
      };
      el('delete').onclick = () => {
        if (!confirm('免染ROI「' + selected.name + '」を削除しますか？')) return;
        rois.splice(rois.indexOf(selected), 1); selected = rois[0]; dirty = true; render(); status();
      };
      el('csv').onclick = () => csvFile(project, rois, parts, measure);
      el('save').onclick = async () => {
        if (drawing || writing || !dirty) return;
        writing = true; updateButtons(); say('保存中…');
        try {
          await save({ version: 1, rois: structuredClone(rois) });
          dirty = false; say('この端末に保存しました。共有する場合はViewerで「クラウドに保存」を行ってください。');
        } catch (err) { say('未保存です。' + err.message, true); }
        finally { writing = false; updateButtons(); }
      };
      showChannel(); render(); status();

      const defs = MSIRaster.roiDefinitions(roiData || {}), mol = el('molecule'), choice = el('msi-roi');
      choice.add(new Option(defs.length ? 'MSIのROIを選択' : 'MSIのROIなし', ''));
      defs.forEach((d,i) => choice.add(new Option(d.name, String(i))));
      for (const m of project.molecules || []) if (rasters[m.key]) mol.add(new Option(m.name || m.key, m.key));
      choice.disabled = !defs.length || !mol.length;
      function compare() {
        const def = defs[choice.value], box = el('msi-summary');
        if (!mol.length) { box.textContent = 'MSIの数値を利用できません。'; return; }
        if (!def) { box.textContent = defs.length ? '比較する領域を選択してください。' : '必要に応じてViewerでMSIのROIを作成できます。'; return; }
        const s = ImmunoNative.msiStats(def, rasters[mol.value]);
        box.textContent = s?.count ? 'MSI生値　平均 ' + fmt(s.mean) + '　有効 ' + s.count + '画素　欠測 ' + s.missing + '画素' : '集計可能な画素がありません。';
      }
      choice.onchange = mol.onchange = compare;
      compare();
    } catch (err) { say(err.message, true); }
  }
  g.ImmunoWorkspace = { open };
})(window);

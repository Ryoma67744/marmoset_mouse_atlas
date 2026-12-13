/* Read-only view of native IF sections. No project/ROI/cloud/placement writes. */
(function (g) {
  'use strict';
  const stains = [['G','TH','緑'], ['R','TPH2','赤'], ['B','Hoechst','青']];
  const channelRows = stains.map(([k, label, color]) =>
    '<div class="if3-channel"><label><input type="checkbox" id="if3d-' + k + '">' + label + '</label>' +
      '<span>0 〜</span><input id="if3d-' + k + '-high" type="number" min="1" max="255"' +
        ' aria-label="' + label + ' 表示上限">' +
      '<input id="if3d-' + k + '-opacity" type="range" min="0" max="100" aria-label="' + label + ' 3D不透明度">' +
      '<output id="if3d-' + k + '-out"></output><span class="if3-ramp if3-' + k + '" title="' + color + '"></span></div>'
  ).join('');
  const template = [
    '<div class="if3-head"><div><strong id="if3d-title">免染 3D</strong> <span>Mouse · tissue_1set</span></div>',
    '<span id="if3d-status" role="status"></span><button id="if3d-close">閉じる</button></div>',
    '<div id="if3d-loading"><progress id="if3d-progress"></progress><p id="if3d-message"></p></div>',
    '<div id="if3d-body" hidden>',
    '<div class="if3-scene"><div class="if3-row">',
    '<select id="if3d-mode" aria-label="免染の描画方式"><option value="overview">全体3D（非線形）</option><option value="planes">TIFF 切片画像</option><option value="points">点群（32 × 32 平均）</option></select>',
    '<button id="if3d-toggle-mip" class="if3-primary" aria-expanded="false">局所MIPを開く</button>',
    '<button id="if3d-default">視点リセット</button><button id="if3d-front">正面</button>',
    '<button id="if3d-stats" class="if3-primary">原画素の統計・箱ひげ図</button>',
    '<button id="if3d-png">PNG保存</button></div>',
    '<div class="if3-main"><canvas id="if3d-canvas" aria-label="免染の3D表示。矢印キーで回転、プラスとマイナスで拡大縮小"></canvas></div>',
    '<div class="if3-key"><span id="if3d-legend"></span><span>26・27 は保留 ｜ 補間なし</span></div>',
    '<p>ドラッグで回転、ホイールで拡大縮小、Shift＋ドラッグで移動。矢印キーでも回転できます。</p>',
    '<div class="if3-row if3-range"><button id="if3d-all">すべて</button><button id="if3d-single">選択の1枚</button>',
    '<select id="if3d-from" aria-label="開始切片"></select><span>〜</span><select id="if3d-to" aria-label="終了切片"></select>',
    '<button id="if3d-range">範囲を表示</button></div>',
    '<div id="if3d-strip" aria-label="切片を選択"></div>',
    '<p>免染同士の概略配置です。奥行きは切片番号の差を使い、実距離・左右・MSIとの対応は未確定です。</p>',
    '<details id="if3d-diagnostics" hidden><summary id="if3d-summary"></summary><div id="if3d-errors"></div></details>',
    '</div>',
    '<div class="if3-sidebar">',
    '<div class="if3-settings" id="if3d-settings">',
    '<h3>全体3D <span>原画素 0〜255</span></h3>',
    '<div class="if3-row"><label for="if3d-local-channel">主染色</label>',
    '<select id="if3d-local-channel"><option value="G">TH　緑</option><option value="R">TPH2　赤</option><option value="B">Hoechst　青</option></select>',
    '<label><input id="if3d-local-enhance" type="checkbox"> 濃淡を強調</label></div>',
    '<p class="if3-solo">弱い信号ほど透けます。強調を外すと信号の強さに比例します。統計には0を含む原画素値を使います。</p>',
    '<p id="if3d-local-stats"></p></div>',
    '<div class="if3-original"><h3>染色と強度 <span>8 bit ・ 0〜255</span></h3>',
    '<div class="if3-channel"><span>表示色</span><span></span><span>表示上限</span><span>3D不透明度</span></div>',
    channelRows,
    '<div class="if3-row"><button id="if3d-full">TIFF原色 0〜255</button><button id="if3d-reset">濃淡を強調</button></div>',
    '<p>単色・上限255でTIFFの原色を確認できます。濃淡と不透明度は解析値に影響しません。</p></div>',
    '<label class="if3-slider">不透明度<input id="if3d-opacity" type="range" min="0" max="100"><output id="if3d-opacity-out"></output></label>',
    '<label class="if3-slider">表示間隔<input id="if3d-spacing" type="range" min="32" max="600"><output id="if3d-spacing-out"></output></label>',
    '<h3>選択切片のTIFF <span id="if3d-raw-state"></span></h3>',
    '<div class="if3-row"><select id="if3d-slice" aria-label="対象切片"></select>',
    '<label class="if3-original"><input id="if3d-visible" type="checkbox"> 3Dに表示</label></div>',
    '<canvas id="if3d-preview" aria-label="選択切片の免染プレビュー"></canvas>',
    '<output id="if3d-values"></output>',
    '<div class="if3-row"><button id="if3d-retry" hidden>原寸を再読込</button>',
    '<button id="if3d-inspect" class="if3-primary" disabled>原寸で開く・ROI作成</button>',
    '<button id="if3d-msi">MSIのROIと比較</button></div>',
    '<p id="if3d-roi-info"></p><div class="if3-row"><button id="if3d-roi-save" disabled>追加ROIを保存</button>',
    '<button id="if3d-roi-load" disabled>ROIを読込</button><input id="if3d-roi-file" type="file" accept=".json" hidden>',
    '<button id="if3d-pixels" disabled>全画素CSV.gz</button></div>',
    '<p>3Dで作成したROIは切片ごとにJSONで保存できます。既存のROIは変更しません。</p>',
    '<h3>切片の位置調整</h3><p id="if3d-pose"></p>',
    '<div class="if3-pose"><label>右へ (px)<input id="if3d-dx" type="number" step="any"></label>',
    '<label>下へ (px)<input id="if3d-dy" type="number" step="any"></label>',
    '<label>時計回り (°)<input id="if3d-rotation" type="number" min="-180" max="180" step="any"></label></div>',
    '<div class="if3-row"><button id="if3d-estimate">推定位置</button><button id="if3d-native">原位置</button>',
    '<button id="if3d-csv" hidden>点群の32 × 32平均CSV</button></div>',
    '<p>配置と濃淡は免染3D専用です。MSI、H&amp;E、ROI、数値は変わりません。</p>',
    '<h3>表示設定の持ち出し</h3><div class="if3-row"><button id="if3d-export">設定を書き出す</button>',
    '<button id="if3d-import">設定を読み込む</button><input id="if3d-file" type="file" accept=".json" hidden></div>',
    '<p>同じ切片と原画像の組で復元できます。ページを離れる前に設定を保存してください。</p>',
    '</div></div><div id="if3d-alert" role="alert" hidden></div>'
  ].join('');
  function download(link, name) {
    const a = document.createElement('a');
    a.href = link; a.download = name; a.click();
  }
  function file(text, name, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    download(url, name); setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  const copyPose = ({dx,dy,angle}) => ({ dx, dy, angle });
  const fields = [['dx','dx'],['dy','dy'],['rotation','angle']];
  let lastView = null;
  function open(items, currentNumber, { openTemporary } = {}) {
    if (document.getElementById('if3d') || !items.length) return;
    const controller = new AbortController();
    const root = document.createElement('dialog');
    root.id = 'if3d'; root.setAttribute('aria-labelledby','if3d-title');
    root.innerHTML = template;
    document.body.append(root);
    const $ = id => root.querySelector('#if3d-' + id);
    let view, slices, scene, preview, resize, frame, active = true;
    let local, inspectedN, previousCamera;
    const paired = () => view?.mode === 'local';
    const overview = () => view?.mode === 'overview' || paired();
    let stack, selected, nativeError, exportTask, request = 0;
    const visible = () => slices.filter(s => !view.hidden.has(s.n));
    const proposed = new Map(), choices = new Map();
    // Browsing a local maximum never changes the analysis selection or visibility.
    const current = () => slices.find(s => s.n === (overview() ? inspectedN : view.selectedN));
    function alertUser(message) {
      $('alert').hidden = !message; $('alert').textContent = message || '';
    }
    function unsaved() { return slices?.filter(s => s.dirty).map(s => s.n) || []; }
    function confirmClose() {
      const missing = unsaved();
      if (!missing.length || g.confirm('Slice ' + missing.join('、') + ' の未保存の追加ROIを破棄して閉じますか？')) close();
    }
    function warnOnExit(e) {
      if (unsaved().length) { e.preventDefault(); e.returnValue = ''; }
    }
    function close() {
      if (!active) return;
      active = false;
      controller.abort();
      exportTask?.abort();
      local?.destroy();
      stack?.release();
      ImmunoRenderer.releasePreview($('preview'));
      if (selected) delete selected.native;
      stack = selected = null;
      g.removeEventListener('beforeunload', warnOnExit);
      unsubscribe?.();
      if (scene && view && slices) lastView = ImmunoView.pack(slices, view);
      if (frame != null) cancelAnimationFrame(frame);
      resize?.disconnect(); scene?.destroy();
      preview = scene = slices = null;
      $('preview').width = $('preview').height = 1;
      g.removeEventListener('pagehide', close);
      if (root.open) root.close();
      root.remove();
    }
    const unsubscribe = g.Cloud?.subscribeSessionChanges?.(({ signedIn }) => {
      if (!signedIn) { close(); lastView = null; }
    });
    $('close').onclick = confirmClose;
    root.oncancel = ev => { ev.preventDefault(); confirmClose(); };
    g.addEventListener('beforeunload', warnOnExit);
    root.onclose = close;
    root.onkeydown = ev => ev.stopPropagation();
    g.addEventListener('pagehide', close);
    root.showModal();
    $('progress').max = items.length; $('progress').value = 0;
    $('message').textContent = '3色の原画像を切片ごとに確認します。閉じると読み込みを中止します。';
    if (openTemporary) {
      const remote = items.filter(item => item.project.__cloudOnly).length;
      $('message').textContent = '端末の版 ' + (items.length - remote) + '切片。' +
        (remote ? '未取得の' + remote + '切片はクラウドから1切片ずつ一時取得します。通信量にご注意ください。' : '') +
        '閉じると次の切片の取得を中止します。';
    }
    $('status').textContent = '免染データを準備中…';
    function previewInfo() {
      const s = current();
      $('values').textContent = s.width + ' × ' + s.height + ' px　' +
        (s.native ? '画像上で原画素値を確認' : nativeError || '原寸を読み込み中…');
    }
    function controls() {
      const s = current();
      $('raw-state').textContent = s.native ? '原寸読込済み' : '縮小表示';
      $('retry').hidden = !nativeError;
      $('inspect').disabled = !s.native;
      $('pixels').disabled = !s.native && !exportTask;
      $('roi-save').disabled = !s.draftRoiIds.size;
      $('roi-load').disabled = !s.native || !!s.analysis.error;
      $('roi-info').textContent = s.analysis.error || '免染ROI ' + s.analysis.regions.length + '件　追加 ' +
        s.draftRoiIds.size + '件' + (s.dirty ? '（未保存）' : '');
    }
    async function loadNative(s) {
      const ticket = ++request;
      if (selected) delete selected.native;
      selected = s; nativeError = '';
      controls();
      try {
        const data = await stack.native(s);
        if (active && ticket === request) s.native = data;
      } catch (e) {
        if (active && ticket === request) nativeError = '原寸を表示できません。' + e.message;
      }
      if (active && ticket === request) { controls(); draw(); }
    }
    function scope(only, from, to) {
      view.single = only;
      view.hidden = new Set(slices.filter(s => s.n < from || s.n > to).map(s => s.n));
      alertUser(); editPreview();
    }
    function draw() {
      if (!active || !scene) return;
      const shown = visible();
      $('csv').hidden = view.mode !== 'points';
      scene.render(overview() ? slices : shown, view);
      if (paired()) local.render(view);
      preview = ImmunoRenderer.paintPreview($('preview'), current(), overview() ? ImmunoLocal.previewSettings(view) : view);
      previewInfo();
      const gray = paired() && view.local.gray && view.local.channel !== 'B';
      $('legend').textContent = overview() ? ImmunoLocal.legend(view.local, gray) : stains.filter(([k]) => view.channels[k].enabled).map(([k,label]) => {
        const c = view.channels[k];
        return label + ' 0–' + c.high;
      }).join('　');
      $('status').textContent = overview() ? '全体 ' + slices.length + '切片　·　統計 ' + shown.length + '枚' :
        slices.length + '切片　·　表示 ' + shown.length + '枚';
    }
    function redraw() {
      if (frame != null) return;
      frame = requestAnimationFrame(() => { frame = null; draw(); });
    }
    function editPreview() {
      const s = current(), pose = view.poses[s.n], estimate = proposed.get(s.n);
      if (selected !== s) loadNative(s);
      $('slice').value = String(s.n);
      const shown = visible();
      if (overview()) {
        $('mode').options[0].textContent = view.local.enhance ? '全体3D（非線形）' : '全体3D（比例）';
        $('local-stats').textContent = shown.length === slices.length ? '統計対象　全' + shown.length + '切片' :
          '統計対象 ' + shown.length + '枚　' + shown.map(t => t.n).join(' · ') + '（TIFF 切片画像で変更）';
      }
      $('from').value = shown[0].n; $('to').value = shown[shown.length - 1].n;
      $('all').setAttribute('aria-pressed', !view.single && !view.hidden.size);
      $('single').setAttribute('aria-pressed', view.single);
      $('visible').checked = !view.hidden.has(s.n);
      $('pose').textContent = '自動推定　' + estimate.reason;
      for (const [id,k] of fields) {
        const input = $(id), limit = k === 'angle' ? 180 : k === 'dx' ? s.width : s.height;
        input.min = -limit; input.max = limit; input.value = pose[k];
      }
      for (const [n, b] of choices) {
        b.setAttribute('aria-pressed', String(n === (overview() ? view.local.center : s.n)));
        b.classList.toggle('if3-in-range', paired() && Math.abs(n - view.local.center) <= view.local.radius);
        b.classList.toggle('if3-off', !overview() && view.hidden.has(n));
      }
      draw();
    }
    function select(n) {
      if (overview()) {
        inspectedN = n;
        alertUser(); editPreview(); return;
      }
      alertUser();
      view.selectedN = n;
      if (view.single) scope(true, n, n);
      else editPreview();
    }
    function switchLayout() {
      const wasLocal = root.classList.contains('if3-local');
      const wasOverview = root.classList.contains('if3-overview');
      root.classList.toggle('if3-overview', overview());
      root.classList.toggle('if3-local', paired());
      $('toggle-mip').hidden = $('settings').hidden = !overview();
      $('toggle-mip').textContent = paired() ? '局所MIPを閉じる' : '局所MIPを開く';
      $('toggle-mip').setAttribute('aria-expanded', String(paired()));
      if (wasLocal && !paired()) local.stop();
      if (overview()) {
        if (!wasOverview) previousCamera = scene.camera();
        view.local ??= ImmunoView.initialLocal(slices, slices.some(s => s.n === 31) ? 31 : view.selectedN);
        inspectedN = view.local.center;
        $('local-channel').value = view.local.channel;
        $('local-enhance').checked = view.local.enhance;
        if (paired()) local ??= ImmunoLocal.create({ root, stack, scene, slices, alertUser,
          refresh: editPreview, inspect: select, openPixel });
        scene.setCamera(view.local.camera);
      } else if (wasOverview) {
        scene.setCamera(previousCamera);
      }
    }
    function detail(s, focus) {
      ImmunoDetail.open({ slice: s, channels: overview() ? ImmunoLocal.previewSettings(view, true).channels : view.channels,
        focus, signal: controller.signal, onChange() {
          s.dirty = !!s.draftRoiIds.size;
          controls();
        } });
    }
    async function openPixel(point, channel, expected, valid) {
      const s = slices.find(item => item.n === point.n);
      if (s !== current() || !s.native) {
        inspectedN = s.n;
        const loading = loadNative(s);
        editPreview();
        await loading;
      }
      if (!active || !paired() || current() !== s || !valid()) return;
      if (!s.native) return alertUser(nativeError || '原画を読込中です。');
      if (s.native.frames[channel].values[point.y * s.width + point.x] !== expected)
        return alertUser('原画と投影の値が異なります。再読み込みしてください。');
      alertUser();
      detail(s, { x:point.x, y:point.y, channel });
    }
    function sync() {
      switchLayout();
      for (const [key] of stains) {
        const c = view.channels[key]; $(key).checked = c.enabled;
        $(key + '-high').value = c.high;
        $(key + '-opacity').value = Math.round(100 * c.opacity);
        $(key + '-out').value = $(key + '-opacity').value + '%';
      }
      $('mode').value = overview() ? 'overview' : view.mode; $('opacity').value = Math.round(view.opacity * 100);
      $('spacing').value = view.spacing;
      $('opacity-out').value = $('opacity').value + '%'; $('spacing-out').value = view.spacing + ' px';
      editPreview();
    }
    function diagnostics(errors) {
      if (!errors.length) return;
      $('diagnostics').hidden = false;
      $('summary').textContent = '表示できない切片 ' + errors.length + '件';
      for (const item of errors) {
        const p = document.createElement('p'); p.textContent = 'Slice ' + item.n + '　' + item.message;
        $('errors').append(p);
      }
    }
    function setup() {
      for (const s of slices) {
        s.draftRoiIds = new Set();
        for (const id of ['slice', 'from', 'to']) $(id).add(new Option('Slice ' + s.n, String(s.n)));
        const b = document.createElement('button'); b.type = 'button'; b.textContent = s.n;
        b.setAttribute('aria-label','Slice ' + s.n);
        b.onclick = () => {
          if (overview()) view.local.center = s.n;
          select(s.n);
        };
        choices.set(s.n,b);
      }
      // Held and absent slots are explicit and never selectable.
      let previous;
      for (const [n,b] of choices) {
        if (previous != null && n > previous + 1) {
          const gap = document.createElement('span');
          gap.textContent = (previous + 1) + (n > previous + 2 ? '–' + (n-1) : '') + ' 空き';
          $('strip').append(gap);
        }
        $('strip').append(b); previous = n;
      }
      $('all').onclick = () => scope(false, -Infinity, Infinity);
      $('single').onclick = () => scope(true, view.selectedN, view.selectedN);
      $('range').onclick = () => {
        const from = Number($('from').value), to = Number($('to').value);
        if (from > to) return alertUser('開始切片を終了切片以下にしてください。');
        if (view.selectedN < from || view.selectedN > to) view.selectedN = from;
        scope(false, from, to);
      };
      $('retry').onclick = () => loadNative(current());
      $('slice').onchange = () => select(Number($('slice').value));
      $('visible').onchange = () => {
        if ($('visible').checked) view.hidden.delete(view.selectedN);
        else if (view.hidden.size < slices.length - 1) view.hidden.add(view.selectedN);
        else { $('visible').checked = true; alertUser('1枚以上の切片を表示してください。'); return; }
        view.single = false; alertUser(); editPreview();
      };
      $('preview').onpointerleave = previewInfo;
      $('preview').onpointermove = e => {
        const r = $('preview').getBoundingClientRect();
        const p = preview?.pixel(e.clientX-r.left, e.clientY-r.top);
        const s = current();
        if (!p || !s.native) return previewInfo();
        const index = p.y * s.width + p.x;
        $('values').textContent = 'x ' + p.x + '  y ' + p.y + '　' +
          stains.map(([k,label]) => label + ' ' + s.native.frames[k].values[index]).join('　');
      };
      for (const [key] of stains) {
        $(key).onchange = () => {
          if (!stains.some(([k]) => $(k).checked)) {
            $(key).checked = true; alertUser('少なくとも1色選択してください。'); return;
          }
          view.channels[key].enabled = $(key).checked; alertUser(); redraw();
        };
        const opacity = $(key + '-opacity');
        opacity.oninput = () => {
          view.channels[key].opacity = Number(opacity.value) / 100;
          $(key + '-out').value = opacity.value + '%'; redraw();
        };
        const input = $(key + '-high');
        input.oninput = () => {
          const value = input.valueAsNumber;
          if (!input.validity.valid || !Number.isInteger(value)) {
            alertUser('表示上限は1〜255の整数で指定してください。'); return;
          }
          view.channels[key].high = value; alertUser(); redraw();
        };
        input.onchange = () => { input.oninput(); input.value = view.channels[key].high; };
      }
      $('full').onclick = () => {
        for (const c of Object.values(view.channels)) c.high = 255;
        alertUser(); sync();
      };
      $('reset').onclick = () => {
        for (const [k] of stains) view.channels[k].high = ImmunoView.contrast[k];
        alertUser(); sync();
      };
      $('opacity').oninput = () => {
        view.opacity = Number($('opacity').value)/100; $('opacity-out').value = $('opacity').value + '%'; redraw();
      };
      $('spacing').oninput = () => {
        view.spacing = Number($('spacing').value); $('spacing-out').value = view.spacing + ' px'; redraw();
      };
      $('mode').onchange = () => { view.mode = $('mode').value; alertUser(); sync(); };
      $('toggle-mip').onclick = () => {
        view.mode = paired() ? 'overview' : 'local';
        alertUser(); sync();
      };
      $('local-channel').onchange = () => { view.local.channel = $('local-channel').value; editPreview(); };
      $('local-enhance').onchange = () => { view.local.enhance = $('local-enhance').checked; editPreview(); };
      for (const [id,k] of fields) {
        const input = $(id);
        input.oninput = () => {
          if (!input.validity.valid || !Number.isFinite(input.valueAsNumber)) return;
          view.poses[current().n][k] = input.valueAsNumber; redraw();
        };
        input.onchange = () => { input.oninput(); input.value = view.poses[current().n][k]; };
      }
      $('native').onclick = () => { view.poses[current().n] = {dx:0,dy:0,angle:0}; editPreview(); };
      $('estimate').onclick = () => { view.poses[current().n] = copyPose(proposed.get(current().n)); editPreview(); };
      $('default').onclick = () => { if (paired()) local.fit(); scene.reset(); };
      $('front').onclick = () => { if (paired()) local.fit(); scene.front(); };
      $('png').onclick = () => {
        draw();
        if (paired()) {
          const url = local.exportPng();
          if (url) download(url, 'IF_3D_' + local.stain() + '_Slice' + view.local.center + '_MIP.png');
          return;
        }
        if (overview()) {
          const stain = stains.find(([k]) => k === view.local.channel)[1];
          download(scene.exportPng(), 'IF_3D_' + stain + '_overview' + (view.local.enhance ? '_enhanced' : '') + '.png');
          return;
        }
        const channels = stains.filter(([k]) => view.channels[k].enabled).map(([,label]) => label);
        download(scene.exportPng(), 'IF_3D_' + channels.join('_') + '_' + view.mode + '.png');
      };
      $('stats').onclick = () => ImmunoStatistics.open({ slices: visible(), selectedN: view.selectedN, signal: controller.signal });
      $('msi').onclick = () => ImmunoComparison.open({ slice: current(), item: items.find(i => i.n === current().n),
        openTemporary, signal: controller.signal });
      $('inspect').onclick = () => {
        const s = current();
        if (!s.native) return;
        detail(s);
      };
      $('roi-save').onclick = () => {
        const s = current();
        file(JSON.stringify(ImmunoView.packRois(s)), 'IF_Slice' + s.n + '_ROIs.json', 'application/json');
        s.dirty = false; controls();
      };
      $('roi-load').onclick = () => $('roi-file').click();
      $('roi-file').onchange = async () => {
        const s = current(), f = $('roi-file').files[0]; $('roi-file').value = '';
        if (!f) return;
        try {
          if (f.size > 16 * 1024 * 1024) throw new Error('ROIファイルが大きすぎます。');
          const record = JSON.parse(await f.text());
          if (!active || s !== current()) return;
          if (s.dirty && !g.confirm('この切片の未保存の追加ROIをファイルの内容で置き換えますか？')) return;
          ImmunoView.restoreRois(s, record);
          s.dirty = false; controls(); alertUser();
        } catch (e) { if (active) alertUser('ROIを復元できません。' + e.message); }
      };
      $('pixels').onclick = async () => {
        if (exportTask) return exportTask.abort();
        const s = current();
        if (!s.native) return;
        exportTask = new AbortController();
        const button = $('pixels');
        try {
          alertUser();
          const result = await ImmunoPixelExport.csv(s, { signal: exportTask.signal, onProgress(p) {
            button.textContent = 'Slice ' + s.n + ' ' + p + '% ・ 中止';
          } });
          if (active && !exportTask.signal.aborted) file(result, 'IF_Slice' + s.n + '_pixels.csv.gz', 'application/gzip');
        } catch (e) { if (active && !exportTask.signal.aborted) alertUser('画素を出力できません。' + e.message); }
        finally { exportTask = null; if (active) { button.textContent = '全画素CSV.gz'; controls(); } }
      };
      $('csv').onclick = () => file('\uFEFF' + ImmunoView.blockCSV(current()), 'IF_Slice' + view.selectedN + '_blocks.csv', 'text/csv;charset=utf-8');
      $('export').onclick = () => file(JSON.stringify(ImmunoView.pack(slices,view),null,2), 'IF_3D_view.json','application/json');
      $('import').onclick = () => $('file').click();
      $('file').onchange = async () => {
        const selected = $('file').files[0]; $('file').value = '';
        if (!selected) return;
        try {
          if (selected.size > 1024 * 1024) throw new Error('設定ファイルが大きすぎます。');
          const record = JSON.parse(await selected.text());
          if (!active) return;
          view = ImmunoView.restore(slices,record); alertUser(); sync();
        } catch (e) { if (active) alertUser('設定を復元できません。' + e.message); }
      };
    }
    async function start() {
      const result = await ImmunoStack.load(items, {
        tiff: true, preferredN: lastView?.local?.center ?? (items.some(i => i.n === 31) ? 31 : currentNumber), analyze: ImmunoStatistics.analyze,
        openTemporary, signal: controller.signal,
        cancelled: () => !active,
        onProgress({completed,total,n}) {
          if (!active) return;
          $('progress').value = completed; $('status').textContent = 'Slice ' + n + '　' + completed + ' / ' + total;
        }
      });
      if (!active) return;
      stack = result; slices = result.slices;
      if (!slices.length) throw new Error(result.errors.map(e => 'Slice ' + e.n + '　' + e.message).join(' / ') || '免染の原画像を確認できません。');
      $('status').textContent = '免染の表示位置を推定中…';
      view = { ...ImmunoView.initial(), poses:{}, hidden:new Set(), selectedN:
        slices.some(s => s.n === currentNumber) ? currentNumber : slices[0].n };
      for (const s of slices) {
        if (!active) return;
        const pose = ImmunoPose.estimate(s);
        proposed.set(s.n, pose); view.poses[s.n] = copyPose(pose);
        await new Promise(resolve => setTimeout(resolve,0));
      }
      if (!active) return;
      if (lastView) {
        // Reopening the workspace never starts a projection in the background.
        // Explicit settings imports restore the saved layout.
        try { view = ImmunoView.restore(slices,lastView); view.mode = 'overview'; }
        catch (_) { alertUser('対象の切片または画像が変わったため、初期配置を使います。'); }
      }
      $('loading').hidden = true; $('body').hidden = false;
      scene = ImmunoRenderer.create($('canvas'), camera => {
        if (paired()) local.camera(camera);
        else if (overview()) view.local.camera = camera;
      });
      setup(); diagnostics(result.errors); sync();
      if (g.ResizeObserver) {
        resize = new ResizeObserver(redraw); resize.observe($('preview'));
      }
    }
    start().catch(error => {
      if (!active) return;
      $('status').textContent = '免染を表示できません。'; $('loading').hidden = false;
      $('progress').hidden = true; $('message').textContent = error.message;
    });
  }
  g.ImmunoDialog = { open };
})(window);

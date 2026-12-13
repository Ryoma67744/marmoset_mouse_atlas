/* Read-only view of native IF sections. No project/ROI/cloud/placement writes. */
(function (g) {
  'use strict';
  const stains = [['G','TH','緑'], ['R','TPH2','赤'], ['B','Hoechst','青']];
  const channelRows = stains.map(([k, label, color]) =>
    '<div class="if3-channel"><label><input type="checkbox" id="if3d-' + k + '">' + label + '</label>' +
      ['low','high','threshold'].map((field,i) => '<input id="if3d-' + k + '-' + field +
        '" type="number" min="' + (i === 1 ? 1 : 0) + '" max="' + (i ? 255 : 254) +
        '" aria-label="' + label + ' ' + ['表示下限','表示上限','閾値'][i] + '">').join('') +
      '<span class="if3-ramp if3-' + k + '" title="' + color + '"></span></div>'
  ).join('');
  const template = [
    '<div class="if3-head"><div><strong id="if3d-title">免染 3D</strong> <span>Mouse · tissue_1set</span></div>',
    '<span id="if3d-status" role="status"></span><button id="if3d-close">閉じる</button></div>',
    '<div id="if3d-loading"><progress id="if3d-progress"></progress><p id="if3d-message"></p></div>',
    '<div id="if3d-body" hidden>',
    '<div class="if3-scene"><div class="if3-row">',
    '<select id="if3d-mode" aria-label="免染の描画方式"><option value="planes">切片画像</option><option value="points">強度の点群</option></select>',
    '<button id="if3d-default">視点リセット</button><button id="if3d-front">正面</button>',
    '<button id="if3d-png">PNG保存</button></div>',
    '<div class="if3-main"><canvas id="if3d-canvas" aria-label="免染の3D表示。矢印キーで回転、プラスとマイナスで拡大縮小"></canvas></div>',
    '<div class="if3-key"><span id="if3d-legend"></span><span>26・27 は保留 ｜ 補間なし</span></div>',
    '<p>ドラッグで回転、ホイールで拡大縮小、Shift＋ドラッグで移動。矢印キーでも回転できます。</p>',
    '<div id="if3d-strip" aria-label="切片を選択"></div>',
    '<p>免染同士の概略配置です。奥行きは切片番号の差を使い、実距離・左右・MSIとの対応は未確定です。</p>',
    '<details id="if3d-diagnostics" hidden><summary id="if3d-summary"></summary><div id="if3d-errors"></div></details>',
    '</div>',
    '<div class="if3-sidebar">',
    '<h3>染色と強度 <span>8 bit ・ 0〜255</span></h3>',
    '<div class="if3-channel"><span>表示色</span><span>下限</span><span>上限</span><span>閾値</span></div>',
    channelRows,
    '<p>原寸32 × 32画素の平均。閾値未満は非表示です。下限以下は透明、上限以上は最大の明るさになります。</p>',
    '<div class="if3-row"><button id="if3d-full">全色 0〜255</button><button id="if3d-reset">初期の濃淡</button></div>',
    '<label class="if3-slider">不透明度<input id="if3d-opacity" type="range" min="0" max="100"><output id="if3d-opacity-out"></output></label>',
    '<label class="if3-slider">表示間隔<input id="if3d-spacing" type="range" min="32" max="600"><output id="if3d-spacing-out"></output></label>',
    '<h3>切片の確認と微調整</h3><div class="if3-row"><select id="if3d-slice" aria-label="対象切片"></select>',
    '<label><input id="if3d-visible" type="checkbox"> 3Dに表示</label></div>',
    '<canvas id="if3d-preview" aria-label="選択切片の免染プレビュー"></canvas>',
    '<output id="if3d-values"></output><p id="if3d-pose"></p>',
    '<div class="if3-pose"><label>右へ (px)<input id="if3d-dx" type="number" step="any"></label>',
    '<label>下へ (px)<input id="if3d-dy" type="number" step="any"></label>',
    '<label>時計回り (°)<input id="if3d-rotation" type="number" min="-180" max="180" step="any"></label></div>',
    '<div class="if3-row"><button id="if3d-estimate">推定位置</button><button id="if3d-native">原位置</button>',
    '<button id="if3d-csv">この切片のCSV</button></div>',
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
    const proposed = new Map(), choices = new Map();
    const current = () => slices.find(s => s.n === view.selectedN);
    function alertUser(message) {
      $('alert').hidden = !message; $('alert').textContent = message || '';
    }
    function close() {
      if (!active) return;
      active = false;
      controller.abort();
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
    $('close').onclick = close;
    root.oncancel = ev => { ev.preventDefault(); close(); };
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
      $('values').textContent = s.width + ' × ' + s.height + ' px　｜　画像上で3色の平均を確認';
    }
    function draw() {
      if (!active || !scene) return;
      const shown = slices.filter(s => !view.hidden.has(s.n));
      scene.render(shown, view);
      preview = ImmunoRenderer.paintPreview($('preview'), current(), view);
      previewInfo();
      $('legend').textContent = stains.filter(([k]) => view.channels[k].enabled).map(([k,label]) => {
        const c = view.channels[k];
        return label + ' ' + c.low + '–' + c.high + '  (≥' + c.threshold + ')';
      }).join('　');
      $('status').textContent = slices.length + '切片　·　表示 ' + shown.length + '枚';
    }
    function redraw() {
      if (frame != null) return;
      frame = requestAnimationFrame(() => { frame = null; draw(); });
    }
    function editPreview() {
      const s = current(), pose = view.poses[s.n], estimate = proposed.get(s.n);
      $('slice').value = String(s.n);
      $('visible').checked = !view.hidden.has(s.n);
      $('pose').textContent = '自動推定　' + estimate.reason;
      for (const [id,k] of fields) {
        const input = $(id), limit = k === 'angle' ? 180 : k === 'dx' ? s.width : s.height;
        input.min = -limit; input.max = limit; input.value = pose[k];
      }
      for (const [n, b] of choices) {
        b.setAttribute('aria-pressed', String(n === s.n));
        b.classList.toggle('if3-off', view.hidden.has(n));
      }
      draw();
    }
    function select(n) { view.selectedN = n; editPreview(); }
    function sync() {
      for (const [key] of stains) {
        const c = view.channels[key]; $(key).checked = c.enabled;
        for (const f of ['low','high','threshold']) $(key + '-' + f).value = c[f];
      }
      $('mode').value = view.mode; $('opacity').value = Math.round(view.opacity * 100);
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
        $('slice').add(new Option('Slice ' + s.n, String(s.n)));
        const b = document.createElement('button'); b.type = 'button'; b.textContent = s.n;
        b.setAttribute('aria-label','Slice ' + s.n); b.onclick = () => select(s.n); choices.set(s.n,b);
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
      $('slice').onchange = () => select(Number($('slice').value));
      $('visible').onchange = () => {
        if ($('visible').checked) view.hidden.delete(view.selectedN);
        else if (view.hidden.size < slices.length - 1) view.hidden.add(view.selectedN);
        else { $('visible').checked = true; alertUser('1枚以上の切片を表示してください。'); return; }
        alertUser(); editPreview();
      };
      $('preview').onpointerleave = previewInfo;
      $('preview').onpointermove = e => {
        const r = $('preview').getBoundingClientRect();
        const p = preview?.pixel(e.clientX-r.left, e.clientY-r.top);
        if (!p) return previewInfo();
        const s = current();
        $('values').textContent = 'x ' + p.x + '  y ' + p.y + ' ・ ' + ImmunoStack.count(s,p.index) + '画素の平均　' +
          stains.map(([k,label]) => label + ' ' + s.values[k][p.index].toFixed(2)).join('　');
      };
      for (const [key] of stains) {
        $(key).onchange = () => {
          if (!stains.some(([k]) => $(k).checked)) {
            $(key).checked = true; alertUser('少なくとも1色選択してください。'); return;
          }
          view.channels[key].enabled = $(key).checked; alertUser(); redraw();
        };
        for (const f of ['low','high','threshold']) {
          const input = $(key + '-' + f);
          input.oninput = () => {
            const value = input.valueAsNumber, c = view.channels[key];
            if (!input.validity.valid || !Number.isInteger(value) ||
              (f === 'low' && value >= c.high) || (f === 'high' && value <= c.low)) {
              alertUser('0〜255の整数で、下限より上限を大きく設定してください。'); return;
            }
            c[f] = value; alertUser(); redraw();
          };
          input.onchange = () => { input.oninput(); input.value = view.channels[key][f]; };
        }
      }
      $('full').onclick = () => {
        Object.values(view.channels).forEach(c => Object.assign(c,{low:0,high:255,threshold:0}));
        alertUser(); sync();
      };
      $('reset').onclick = () => {
        const defaults = ImmunoView.initial().channels;
        for (const [k] of stains) view.channels[k] = {...defaults[k],enabled:view.channels[k].enabled};
        alertUser(); sync();
      };
      $('opacity').oninput = () => {
        view.opacity = Number($('opacity').value)/100; $('opacity-out').value = $('opacity').value + '%'; redraw();
      };
      $('spacing').oninput = () => {
        view.spacing = Number($('spacing').value); $('spacing-out').value = view.spacing + ' px'; redraw();
      };
      $('mode').onchange = () => { view.mode = $('mode').value; redraw(); };
      for (const [id,k] of fields) {
        const input = $(id);
        input.oninput = () => {
          if (!input.validity.valid || !Number.isFinite(input.valueAsNumber)) return;
          view.poses[view.selectedN][k] = input.valueAsNumber; redraw();
        };
        input.onchange = () => { input.oninput(); input.value = view.poses[view.selectedN][k]; };
      }
      $('native').onclick = () => { view.poses[view.selectedN] = {dx:0,dy:0,angle:0}; editPreview(); };
      $('estimate').onclick = () => { view.poses[view.selectedN] = copyPose(proposed.get(view.selectedN)); editPreview(); };
      $('default').onclick = () => scene.reset(); $('front').onclick = () => scene.front();
      $('png').onclick = () => {
        draw();
        const channels = stains.filter(([k]) => view.channels[k].enabled).map(([,label]) => label);
        download(scene.exportPng(), 'IF_3D_' + channels.join('_') + '_' + view.mode + '.png');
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
        openTemporary, signal: controller.signal,
        cancelled: () => !active,
        onProgress({completed,total,n}) {
          if (!active) return;
          $('progress').value = completed; $('status').textContent = 'Slice ' + n + '　' + completed + ' / ' + total;
        }
      });
      if (!active) return;
      slices = result.slices;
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
        try { view = ImmunoView.restore(slices,lastView); }
        catch (_) { alertUser('対象の切片または画像が変わったため、初期配置を使います。'); }
      }
      $('loading').hidden = true; $('body').hidden = false;
      scene = ImmunoRenderer.create($('canvas'));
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

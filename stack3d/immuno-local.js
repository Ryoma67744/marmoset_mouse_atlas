/* Paired stack and projection. The observation window never participates in
 * analysis, project storage, or acquisition registration. */
(function (g) {
  'use strict';
  const stains = { G:'TH', R:'TPH2', B:'Hoechst' };
  const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
  const degrees = rad => (rad * 180 / Math.PI).toFixed(1) + '°';
  const limits = { preview:220000, cache:56 * 1024 * 1024, pixels:2 * 1024 * 1024 };
  const pane = `
    <div class="if3-pair-only if3-left-caption"><strong>全体 3D</strong><span id="if3d-local-total"></span></div>
    <div class="if3-pair-only if3-right-caption"><strong>局所 MIP</strong><span id="if3d-local-count"></span></div>
    <div class="if3-pair-only if3-projection">
      <canvas id="if3d-mip" tabindex="0" aria-label="局所最大値投影。クリックで元切片を照会、矢印で回転、プラスとマイナスで拡大縮小"></canvas>
      <span id="if3d-local-marker" hidden></span>
    </div>`;
  const readout = `
    <div class="if3-pair-only if3-readout">
      <div><span id="if3d-local-state" role="status"></span><button id="if3d-local-retry" hidden>再読込</button></div>
      <div><output id="if3d-local-hit"></output>
        <select id="if3d-local-ties" aria-label="同じ最大値の切片" hidden></select>
        <button class="if3-primary" id="if3d-local-open" disabled>元のTIFFを開く</button></div>
    </div>`;
  const sidebar = `
    <div class="if3-pair-only if3-settings">
      <h3>局所の観察 <span>原画素 0〜255</span></h3>
      <div class="if3-row">
        <label for="if3d-local-channel">主染色</label>
        <select id="if3d-local-channel">
          <option value="G">TH　緑</option><option value="R">TPH2　赤</option><option value="B">Hoechst　青</option>
        </select>
        <label><input id="if3d-local-enhance" type="checkbox"> 濃淡を強調</label>
      </div>
      <label><input id="if3d-local-gray" type="checkbox"> 局所に核を重ねる（Hoechst・灰色）</label>
      <p id="if3d-local-note">核と主染色の最大値は異なる切片に由来することがあります。</p>
      <h3>観察範囲 <span>切片番号で指定</span></h3>
      <div class="if3-row">
        <select id="if3d-local-center" aria-label="中心切片"></select>
        <label>± <input id="if3d-local-radius" type="number" min="0" max="34" step="1" aria-label="前後の切片数"></label>
        <button id="if3d-local-one">中心のみ</button><button id="if3d-local-five">±2</button>
      </div>
      <div id="if3d-local-range"></div>
      <canvas id="if3d-local-box" aria-label="中心切片の正面像。ドラッグして黄色の観察枠を指定"></canvas>
      <div class="if3-row"><span>ドラッグで観察枠を指定</span><button id="if3d-local-clear">枠をリセット</button></div>
      <p>黄色の枠は観察用です。定量は原寸TIFFで作成したROIを使います。</p>
      <p id="if3d-local-stats"></p>
    </div>`;

  function create({ root, stack, scene, slices, alertUser, refresh, inspect, openPixel }) {
    const left = root.querySelector('#if3d-canvas');
    left.parentElement.insertAdjacentHTML('beforeend', pane);
    left.parentElement.insertAdjacentHTML('afterend', readout);
    root.querySelector('.if3-sidebar').insertAdjacentHTML('afterbegin', sidebar);
    const el = name => root.querySelector('#if3d-local-' + name);
    const png = root.querySelector('#if3d-png'), canvas = root.querySelector('#if3d-mip');
    const ctx = canvas.getContext('2d', { alpha:false }), boxCanvas = el('box');
    const crops = new Map();
    let data, config, preview, ready, picked, task, timeout, raf, key, bytes = 0, drag, boxDrag;
    const stain = () => stains[config.channel];
    const withGray = () => config.channel !== 'B' && config.gray;
    const range = () => slices.filter(s => Math.abs(s.n - config.center) <= config.radius);
    const numbers = rows => rows.map(s => s.n).join(' · ');
    const legend = () => stain() + (config.enhance ? '　濃淡強調' : '　0–255') +
      (withGray() ? '　＋ 核（灰色）' : '') + '　｜　閾値なし';
    function previewSettings(view, original = false) {
      const { channel, enhance } = view.local;
      const channels = ImmunoView.initial().channels;
      for (const [k, ch] of Object.entries(channels)) {
        ch.enabled = k === channel;
        if (enhance && !original) ch.high = ImmunoView.contrast[k];
      }
      return { channels, poses: view.poses };
    }
    function drawBox(box = config.box) {
      const slice = slices.find(s => s.n === config.center);
      // Use the direct thumbnail here, even if the inspector has a large native frame.
      preview = ImmunoRenderer.paintPreview(boxCanvas, slice, previewSettings(data), { overviewOnly:true });
      preview.outline(box);
    }
    function render(view, shown) {
      data = view; config = view.local;
      el('center').value = config.center;
      el('channel').value = config.channel;
      el('gray').checked = withGray(); el('gray').disabled = config.channel === 'B';
      el('note').hidden = !withGray();
      el('enhance').checked = config.enhance;
      el('radius').value = config.radius;
      el('one').setAttribute('aria-pressed', config.radius === 0);
      el('five').setAttribute('aria-pressed', config.radius === 2);
      el('total').textContent = slices.length + '切片　·　' + stain();
      const rows = range();
      el('count').textContent = rows.length + '枚　·　' + stain() + (withGray() ? ' ＋ 核' : '');
      el('range').textContent = numbers(rows);
      el('stats').textContent = '統計対象 ' + shown.length + '枚　' + numbers(shown);
      drawBox();
      update();
    }
    function clearHit(message) {
      picked = null;
      el('marker').hidden = el('ties').hidden = true;
      el('open').disabled = true;
      el('hit').textContent = message || '局所MIPをクリックして元の切片を確認';
    }
    function status(state, text) {
      el('state').dataset.state = state;
      el('state').textContent = text;
      el('retry').hidden = state !== 'error';
      png.disabled = state !== 'ready';
    }
    function cancel() {
      clearTimeout(timeout);
      if (raf != null) cancelAnimationFrame(raf);
      raf = null;
      task?.abort(); task = ready = null;
      clearHit();
    }
    function stop() {
      cancel();
      crops.clear(); bytes = 0;
      config = preview = data = key = drag = boxDrag = null;
      ImmunoRenderer.releasePreview(boxCanvas);
      canvas.width = boxCanvas.width = 1;
      png.disabled = false;
    }
    // The projection is sampled at screen resolution. Geometry uses raw canvas
    // units, while both cameras store pan in CSS pixels across device scales.
    function update(force = false) {
      if (!config) return;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      const factor = Math.min(g.devicePixelRatio || 1, 2, Math.sqrt(limits.pixels / (w*h)), 4096 / Math.max(w,h));
      const width = Math.max(1, Math.round(w*factor)), height = Math.max(1, Math.round(h*factor));
      const { yaw, pitch } = config.camera, { zoom, panX, panY } = config.right;
      const opts = { channel: config.channel, gray: withGray(), center: config.center, radius: config.radius,
        spacing: data.spacing, box: { ...config.box }, yaw, pitch, zoom, panX:panX*factor, panY:panY*factor,
        poses: Object.fromEntries(range().map(s => [s.n, { ...data.poses[s.n] }])) };
      const next = JSON.stringify([opts, width, height]);
      if (key === next && !force) {
        if (ready) ready.paint(ctx, config.enhance);
        return;
      }
      key = next;
      cancel();
      status('preview', 'プレビュー　·　縮小表示');
      const signal = (task = new AbortController()).signal;
      raf = requestAnimationFrame(() => {
        raf = null;
        if (signal.aborted) return;
        try {
          // Keep pointer feedback cheap even on high-DPI displays. Never use
          // this reduced buffer for an intensity lookup or a saved figure.
          const scale = Math.min(1, Math.sqrt(limits.preview / (width * height)));
          const draftWidth = Math.max(1, Math.round(width * scale));
          const draftHeight = Math.max(1, Math.round(height * scale));
          if (canvas.width !== draftWidth) canvas.width = draftWidth;
          if (canvas.height !== draftHeight) canvas.height = draftHeight;
          const low = ImmunoMIP.create(slices,
            { ...opts, panX:opts.panX * scale, panY:opts.panY * scale }, draftWidth, draftHeight);
          for (const s of low.list) low.add(s, s.overview);
          low.paint(ctx, config.enhance);
          timeout = setTimeout(() => resolvePixels(opts, width, height, signal), 210);
        } catch (err) { status('error', 'プレビューを表示できません。' + err.message); }
      });
    }

    // Cache bounded native crops, not entire slides. A pose, box or stain
    // change invalidates that crop. Each verified acquisition belongs to this dialog.
    async function region(s, opts, signal) {
      const keys = opts.gray ? [opts.channel, 'B'] : [opts.channel];
      const id = JSON.stringify([s.n, opts.poses[s.n], opts.box, keys]);
      if (crops.has(id)) {
        const entry = crops.get(id);
        crops.delete(id); crops.set(id, entry);
        return entry.image;
      }
      const source = await stack.readLocal(s, keys, signal);
      if (signal.aborted) return;
      const image = ImmunoMIP.crop(s, opts.poses[s.n], opts.box, source, keys);
      const size = image.crop.w * image.crop.h * keys.length;
      if (size <= limits.cache) {
        while (crops.size && (bytes + size > limits.cache || crops.size >= 64)) {
          const first = crops.keys().next().value;
          bytes -= crops.get(first).size;
          crops.delete(first);
        }
        crops.set(id, { image, size }); bytes += size;
      }
      return image;
    }
    async function resolvePixels(opts, width, height, signal) {
      let n;
      try {
        const mip = ImmunoMIP.create(slices, opts, width, height);
        const failures = stack.errors.filter(e => Math.abs(e.n - opts.center) <= opts.radius && ![26,27].includes(e.n));
        if (failures.length) {
          status('error', '読込未完了　Slice ' + failures.map(e => e.n).join('・') + '　免染3Dを開き直してください。');
          el('retry').hidden = true;
          return;
        }
        for (const [i,s] of mip.list.entries()) {
          if (signal.aborted) return;
          n = s.n;
          status('loading', '原寸TIFF読込中　' + (i+1) + ' / ' + mip.list.length + '　Slice ' + n);
          const image = await region(s, opts, signal);
          if (signal.aborted) return;
          mip.add(s, image);
          if (i % 3 === 2) await new Promise(resolve => setTimeout(resolve, 0));
        }
        if (signal.aborted) return;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        mip.paint(ctx, config.enhance);
        ready = mip;
        status('ready', '原寸TIFFから再描画済み');
      } catch (err) {
        if (!signal.aborted) status('error', '読込未完了　' + (n ? 'Slice ' + n + '　' : '') + err.message);
      }
    }

    function showHit() {
      const { hits, value } = picked;
      const point = hits[el('ties').selectedIndex];
      el('hit').textContent = stain() + ' ' + value + '　·　Slice ' + point.n + '　·　x ' + point.x + '　y ' + point.y +
        (hits.length > 1 ? '　同値 ' + numbers(hits) : '');
    }
    function pick(e) {
      if (!ready) return;
      const bounds = canvas.getBoundingClientRect();
      const u = (e.clientX - bounds.left) / bounds.width, v = (e.clientY - bounds.top) / bounds.height;
      picked = ready.hit(Math.floor(u * canvas.width), Math.floor(v * canvas.height));
      if (!picked) return clearHit('この位置に切片はありません');
      const marker = el('marker');
      marker.style.left = u*100 + '%'; marker.style.top = v*100 + '%'; marker.hidden = false;
      const ties = el('ties');
      ties.replaceChildren(...picked.hits.map(p => new Option('Slice ' + p.n, p.n)));
      ties.hidden = picked.hits.length < 2;
      el('open').disabled = false;
      showHit();
    }
    el('ties').onchange = showHit;
    el('open').onclick = async () => {
      const choice = picked, index = el('ties').selectedIndex;
      if (!choice) return;
      const valid = () => choice === picked && index === el('ties').selectedIndex;
      el('open').disabled = true;
      try { await openPixel(choice.hits[index], config.channel, choice.value, valid); }
      finally { if (picked) el('open').disabled = false; }
    };
    el('retry').onclick = () => update(true);
    for (const s of slices) el('center').add(new Option('Slice ' + s.n, s.n));
    function center(n) {
      config.center = n; inspect(n);
    }
    el('center').onchange = () => center(Number(el('center').value));
    el('radius').onchange = () => {
      const input = el('radius');
      if (input.validity.valid && Number.isInteger(input.valueAsNumber)) {
        config.radius = input.valueAsNumber;
        refresh();
      } else input.value = config.radius;
    };
    el('one').onclick = () => { config.radius = 0; refresh(); };
    el('five').onclick = () => { config.radius = 2; refresh(); };
    el('channel').onchange = () => { config.channel = el('channel').value; refresh(); };
    el('gray').onchange = () => { config.gray = el('gray').checked; refresh(); };
    el('enhance').onchange = () => { config.enhance = el('enhance').checked; refresh(); };
    function fit() { config.right = { zoom:1, panX:0, panY:0 }; }
    el('clear').onclick = () => {
      config.box = ImmunoView.initialLocal(slices, config.center).box;
      fit(); refresh();
    };
    function world(e) {
      const r = boxCanvas.getBoundingClientRect();
      return preview.world(clamp(e.clientX - r.left, 0, r.width), clamp(e.clientY - r.top, 0, r.height));
    }
    boxCanvas.onpointerdown = e => {
      if (boxDrag || e.button !== 0) return;
      boxCanvas.setPointerCapture(e.pointerId);
      boxDrag = { id:e.pointerId, start:world(e), x:e.clientX, y:e.clientY };
    };
    function rectangle(e) {
      const a = boxDrag.start, b = world(e);
      return { x:Math.min(a.x,b.x), y:Math.min(a.y,b.y), w:Math.abs(a.x-b.x), h:Math.abs(a.y-b.y) };
    }
    boxCanvas.onpointermove = e => {
      if (boxDrag?.id === e.pointerId) drawBox(rectangle(e));
    };
    boxCanvas.onpointerup = e => {
      if (boxDrag?.id !== e.pointerId) return;
      const box = rectangle(e);
      if (Math.abs(e.clientX-boxDrag.x) >= 3 && Math.abs(e.clientY-boxDrag.y) >= 3 &&
          box.w >= 0.0001 && box.h >= 0.0001) {
        config.box = box; fit();
      }
      boxDrag = null; refresh();
    };
    boxCanvas.onlostpointercapture = () => { if (boxDrag) { boxDrag = null; drawBox(); } };
    function camera(value) {
      config.camera = value;
      update();
    }
    function zoomBy(factor, x = 0, y = 0) {
      const right = config.right, next = clamp(right.zoom * factor, 0.2, 32);
      const scale = next / right.zoom;
      right.panX = x + (right.panX-x)*scale; right.panY = y + (right.panY-y)*scale;
      right.zoom = next; update();
    }
    canvas.oncontextmenu = e => e.preventDefault();
    canvas.onpointerdown = e => {
      if (drag || e.button > 2) return;
      canvas.focus({ preventScroll:true }); canvas.setPointerCapture(e.pointerId);
      drag = { id:e.pointerId, x:e.clientX, y:e.clientY, pan:e.shiftKey || e.button !== 0, moved:false };
    };
    canvas.onpointermove = e => {
      if (drag?.id !== e.pointerId) return;
      const dx = e.clientX-drag.x, dy = e.clientY-drag.y;
      if (!drag.moved && Math.hypot(dx,dy) < 3) return;
      drag.x = e.clientX; drag.y = e.clientY; drag.moved = true;
      if (drag.pan) {
        config.right.panX += dx; config.right.panY += dy; update();
      } else scene.rotate(-dx * 0.009, dy * 0.009);
    };
    canvas.onpointerup = e => {
      if (drag?.id !== e.pointerId) return;
      if (!drag.pan && !drag.moved) pick(e);
      drag = null;
    };
    canvas.onlostpointercapture = e => { if (drag?.id === e.pointerId) drag = null; };
    canvas.onwheel = e => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect(), unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1;
      zoomBy(Math.exp(-e.deltaY * unit * 0.0015), e.clientX-r.left-r.width/2, e.clientY-r.top-r.height/2);
    };
    canvas.onkeydown = e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const step = 5 * Math.PI / 180;
      switch (e.key) {
        case 'ArrowLeft': scene.rotate(step, 0); break;
        case 'ArrowRight': scene.rotate(-step, 0); break;
        case 'ArrowUp': scene.rotate(0, -step); break;
        case 'ArrowDown': scene.rotate(0, step); break;
        case '=': case '+': zoomBy(1.2); break;
        case '-': zoomBy(1/1.2); break;
        case '0': fit(); update(); break;
        default: return;
      }
      e.preventDefault();
    };

    function exportPng() {
      update();
      if (!ready) { alertUser('原寸TIFFの再描画後に保存できます。'); return; }
      // Flush pending left-side motion and use the exact canvases on screen.
      scene.flush();
      const out = document.createElement('canvas');
      const w = Math.max(720, left.width, canvas.width), gap = 14, pad = 28;
      const h = Math.round(w * canvas.height / canvas.width);
      out.width = 2*w + gap + pad*2; out.height = h + 202;
      const p = out.getContext('2d');
      p.fillStyle = '#101e2e'; p.fillRect(0,0,out.width,out.height);
      const line = (text,x,y,font,color,max) => {
        p.font = font + 'px system-ui,sans-serif'; p.fillStyle = color;
        p.fillText(text,x,y,max || out.width-2*pad);
      };
      const { yaw, pitch } = config.camera;
      line('免染 3D　／　Mouse · tissue_1set　　' + stain(),pad,38,'bold 23','#edf5ff');
      line('全体 3D　' + slices.length + '切片　·　縮小像',pad,78,'bold 19','#c9dfef',w);
      line('局所 MIP　' + ready.list.length + '枚　·　原寸TIFFから投影',pad+w+gap,78,'bold 19','#92e4cd',w);
      p.drawImage(left,pad,96,w,h); p.drawImage(canvas,pad+w+gap,96,w,h);
      line('局所　Slice ' + numbers(ready.list) + '　｜　' + legend(),pad,h+125,'17','#a7e4d4');
      line('回転 ' + degrees(yaw) + '　傾き ' + degrees(pitch) + '　間隔 ' + data.spacing +
        ' px　全体の不透明度 ' + Math.round(data.opacity*100) + '%　｜　26・27 保留　切片間補間なし',pad,h+154,'16','#ccdae8');
      line('奥行きは番号差による概略位置。' + (withGray() ? '核と主染色の最大値は別の切片に由来する場合があります。' : '') +
        '定量は原画で行います。',pad,h+182,'15','#a5bbd1');
      return out.toDataURL('image/png');
    }
    const observer = new ResizeObserver(() => { if (config) { drawBox(); update(); } });
    observer.observe(canvas); observer.observe(boxCanvas);
    return { render, fit, stop, camera, center, stain, legend, previewSettings, exportPng,
      destroy() { observer.disconnect(); stop(); } };
  }
  g.ImmunoLocal = Object.freeze({ create });
})(window);

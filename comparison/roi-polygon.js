/* ST freehand regions use the original (Y-up) bin coordinates, never canvas pixels. */
(function (global) {
  'use strict';
  const MAX_POINTS = 512;
  const MAX_NAME = 80;
  const MAX_REGIONS = 64;
  const validName = value => typeof value === 'string' && value.trim() &&
    value.length <= MAX_NAME && !/[\u0000-\u001f\u007f]/.test(value);
  const bounds = section => section.bounds || [
    Math.min(...section.x), Math.max(...section.x), Math.min(...section.y), Math.max(...section.y)
  ];

  // Use the same boundary test for hit counting, the exported selection and edge crossings.
  function side(a, b, x, y) {
    const u = (b[0] - a[0]) * (y - a[1]), v = (b[1] - a[1]) * (x - a[0]);
    return Math.abs(u - v) <= 16 * Number.EPSILON * (Math.abs(u) + Math.abs(v)) ? 0 : Math.sign(u - v);
  }
  function between(a, b, x, y) {
    return x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0]) &&
      y >= Math.min(a[1], b[1]) && y <= Math.max(a[1], b[1]);
  }
  function intersects(a, b, c, d) {
    const p = side(a, b, ...c), q = side(a, b, ...d), r = side(c, d, ...a), s = side(c, d, ...b);
    return (!p && between(a, b, ...c)) || (!q && between(a, b, ...d)) ||
      (!r && between(c, d, ...a)) || (!s && between(c, d, ...b)) || (p * q < 0 && r * s < 0);
  }
  function shapeError(points, [minX, maxX, minY, maxY]) {
    if (!Array.isArray(points) || points.length < 3) return '頂点を3つ以上指定してください。';
    const n = points.length;
    if (n > MAX_POINTS) return '頂点を' + MAX_POINTS + '個以内にしてください。';
    for (const p of points) {
      if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) ||
          p[0] < minX || p[0] > maxX || p[1] < minY || p[1] > maxY) return '切片の範囲内に頂点を置いてください。';
    }
    for (let i = 0; i < n; i++) {
      const a = points[i], b = points[(i + 1) % n], c = points[(i + 2) % n];
      if (a[0] === b[0] && a[1] === b[1]) return '重なった頂点を移動してください。';
      if (!side(a, b, ...c) && !between(a, c, ...b)) return '直線上で折り返した辺を修正してください。';
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (intersects(a, b, points[j], points[(j + 1) % n])) return '辺の交差や重なりを修正してください。';
      }
    }
    return '';
  }
  function validate(section, items) {
    if (!Array.isArray(items) || items.length > MAX_REGIONS) throw Error('ST自由ROIは64個まで登録できます。');
    const seen = new Set(), box = bounds(section);
    for (const item of items) {
      if (!item || typeof item.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(item.id) ||
          seen.has(item.id)) throw Error('ST自由ROIの識別子が不正または重複しています。');
      seen.add(item.id);
      if (!validName(item.name)) throw Error('ST自由ROIの名前を確認してください。');
      const error = shapeError(item.points, box);
      if (error) throw Error(error);
    }
    return true;
  }
  function contains(points, x, y) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[j], b = points[i];
      if (y < Math.min(a[1], b[1]) || y > Math.max(a[1], b[1])) continue;
      const sign = side(a, b, x, y);
      if (!sign && between(a, b, x, y)) return true;
      if ((a[1] > y) !== (b[1] > y) && (sign > 0) === (b[1] > a[1])) inside = !inside;
    }
    return inside;
  }
  function selectBins(section, polygons) {
    const out = [];
    for (let i = 0; i < section.x.length; i++) {
      for (const points of polygons) {
        if (contains(points, section.x[i], section.y[i])) { out.push(i); break; }
      }
    }
    return out;
  }
  function indices(section, items, ids) {
    if (!Array.isArray(ids)) throw Error('ST自由ROIの選択が不正です。');
    if (!ids.length) return [];
    validate(section, items);
    const byId = new Map(items.map(item => [item.id, item.points]));
    const polygons = Array.from(new Set(ids), id => {
      if (!byId.has(id)) throw Error('選択したST自由ROIが見つかりません。');
      return byId.get(id);
    });
    return selectBins(section, polygons);
  }

  function mount({ container, canvas, section, items = [], onChange, onEditing }) {
    validate(section, items);
    const doc = canvas.ownerDocument, box = bounds(section);
    let draft = null, selected = -1, cursor = null, drag = null, undo = [], pending = 0;
    const tools = doc.createElement('div');
    tools.className = 'rp-tools';
    tools.innerHTML = `
      <div class="rp-row" data-rp="browse">
        <strong>ST自由ROI</strong>
        <button type="button" data-rp="new">ROI作成</button>
        <select data-rp="list" aria-label="編集するST自由ROI"></select>
        <button type="button" data-rp="edit">編集</button>
        <button type="button" data-rp="copy">複製</button>
        <button type="button" data-rp="remove">削除</button>
      </div>
      <div data-rp="editor" hidden>
        <div class="rp-row">
          <input data-rp="name" aria-label="ST自由ROI名" placeholder="ROI名" maxlength="${MAX_NAME}">
          <button type="button" data-rp="undo" title="操作を戻す（Ctrl / ⌘ + Z）">元に戻す</button>
          <button type="button" data-rp="drop">頂点削除</button>
          <button type="button" data-rp="save" class="mx-primary">確定</button>
          <button type="button" data-rp="cancel">取消</button>
        </div>
        <div class="rp-hint">地図をクリックして頂点を追加、ドラッグで移動。境界上のbin中心を含みます。地図外の入力は端に合わせます。</div>
        <details><summary>キー操作</summary>地図上で矢印キーを押して移動、Shift併用で大きく移動。スペースで頂点追加、[ ] で頂点選択、Deleteで頂点削除、Enterで確定、Escで取消。</details>
        <div data-rp="count" role="status"></div>
      </div>`;
    const el = key => tools.querySelector('[data-rp="' + key + '"]');
    const surface = canvas.parentElement, list = el('list'), name = el('name');
    const overlay = doc.createElement('canvas');
    overlay.className = 'rp-ink';
    overlay.tabIndex = 0;
    overlay.setAttribute('role', 'application');
    overlay.setAttribute('aria-label', 'ST自由ROIの頂点を指定。矢印で移動、スペースで頂点追加、Enterで確定。');
    container.replaceChildren(tools);

    function options(id) {
      list.replaceChildren();
      for (const item of items) {
        const option = doc.createElement('option');
        option.value = item.id;
        option.textContent = item.name;
        list.append(option);
      }
      if (items.some(item => item.id === id)) list.value = id;
      for (const key of ['list', 'edit', 'copy', 'remove']) el(key).hidden = !items.length;
      for (const key of ['new', 'copy']) {
        el(key).disabled = items.length >= MAX_REGIONS;
        el(key).title = el(key).disabled ? 'ST自由ROIは64個まで登録できます。' : '';
      }
    }
    const current = () => items.find(item => item.id === list.value);
    function uniqueName(base) {
      const names = new Set(items.map(item => item.name));
      let candidate = base.slice(0, MAX_NAME);
      for (let i = 2; names.has(candidate); i++) {
        const suffix = ' (' + i + ')';
        candidate = base.slice(0, MAX_NAME - suffix.length) + suffix;
      }
      return candidate;
    }
    function begin(item, copy = false) {
      const id = item && !copy ? item.id : 'st-' + global.crypto.getRandomValues(new Uint32Array(4)).join('-');
      const points = item ? item.points.slice() : [];
      name.value = !item ? uniqueName('自由ROI ' + (items.length + 1)) :
        (copy ? uniqueName(item.name.slice(0, MAX_NAME - 4) + ' の複製') : item.name);
      draft = { id, points, inserting: !!item };
      cursor = [(box[0] + box[1]) / 2, (box[2] + box[3]) / 2];
      selected = -1; undo = [];
      el('browse').hidden = true;
      el('editor').hidden = false;
      surface.append(overlay);
      onEditing?.(true);
      overlay.focus({ preventScroll: true });
      redraw();
    }
    function end() {
      if (!draft) return;
      cancelAnimationFrame(pending); pending = 0;
      draft = drag = null;
      overlay.remove();
      el('editor').hidden = true;
      el('browse').hidden = false;
      onEditing?.(false);
    }
    function save() {
      if (!draft || drag) return;
      if (!validName(name.value)) { name.focus(); redraw(); return; }
      if (shapeError(draft.points, box)) { redraw(); return; }
      const record = { id: draft.id, name: name.value.trim(), points: draft.points.slice() };
      const next = items.some(item => item.id === record.id) ?
        items.map(item => item.id === record.id ? record : item) : items.concat(record);
      validate(section, next);
      items = next;
      end();
      options(record.id);
      el('edit').focus({ preventScroll: true });
      onChange(items, record.id);
    }
    function cancel() {
      end();
      el('new').focus({ preventScroll: true });
    }
    el('new').onclick = () => begin();
    el('edit').onclick = () => begin(current());
    el('copy').onclick = () => begin(current(), true);
    el('remove').onclick = () => {
      const item = current();
      if (!item || !global.confirm('ST自由ROI「' + item.name + '」を削除しますか？')) return;
      items = items.filter(other => other.id !== item.id);
      options();
      onChange(items, '');
    };
    el('save').onclick = save;
    el('cancel').onclick = cancel;
    tools.onkeydown = e => {
      if (!draft || e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); cancel(); }
      if (e.key === 'Enter' && e.target === name) { e.preventDefault(); save(); }
    };

    // Points are immutable pairs. An undo entry holds the prior list, not a bin mask.
    function checkpoint() {
      undo.push({ points: draft.points.slice(), selected });
      if (undo.length > 100) undo.shift();
    }
    function restore() {
      if (!undo.length || !draft) return;
      const prior = undo.pop();
      draft.points = prior.points;
      selected = prior.selected;
      drag = null;
      redraw();
    }
    function drop() {
      if (!draft?.points.length || drag) return;
      checkpoint();
      draft.points.splice(selected, 1);  // -1 defaults to the last vertex.
      selected = Math.min(selected, draft.points.length - 1);
      redraw();
    }
    el('undo').onclick = restore;
    el('drop').onclick = drop;
    const clamp = (x, y) => [Math.max(box[0], Math.min(box[1], x)), Math.max(box[2], Math.min(box[3], y))];
    function pixel([x, y]) {
      const t = canvas._roiTransform;
      return [t.ox + (x - t.minX) * t.scale, t.oy + (t.maxY - y) * t.scale];
    }
    function nativePoint(event) {
      const rect = overlay.getBoundingClientRect(), t = canvas._roiTransform;
      return clamp(t.minX + (event.clientX - rect.left - t.ox) / t.scale,
        t.maxY - (event.clientY - rect.top - t.oy) / t.scale);
    }

    function requestDraw() {
      if (!pending) pending = requestAnimationFrame(() => { pending = 0; redraw(); });
    }
    function redraw() {
      if (!draft) return;
      const points = draft.points, n = points.length;
      const error = shapeError(points, box);
      const bins = error ? [] : selectBins(section, [points]);
      el('undo').disabled = !undo.length;
      el('drop').disabled = !n;
      const nameError = validName(name.value) ? '' : 'ROI名を確認してください。';
      el('save').disabled = !!error || !!nameError;
      const count = el('count');
      count.classList.toggle('rp-error', !!nameError || (!!error && n >= 3));
      count.textContent = n + ' 頂点　' + (nameError || error || (bins.length.toLocaleString() + ' bin' +
        (bins.length ? '（領域・層の絞り込み前）' : '　対象なし・集計値はNA')));
      const t = canvas._roiTransform;
      const { width, height } = overlay.getBoundingClientRect();
      if (!t || !(t.scale > 0) || !width || !height) return;
      const ratio = Math.min(global.devicePixelRatio || 1, 2);
      overlay.width = Math.round(width * ratio);
      overlay.height = Math.round(height * ratio);
      const ctx = overlay.getContext('2d');
      ctx.scale(ratio, ratio);
      const bad = error && n >= 3, ink = bad ? '#c52943' : '#007c74';
      if (n) {
        ctx.beginPath();
        points.forEach((p, i) => i ? ctx.lineTo(...pixel(p)) : ctx.moveTo(...pixel(p)));
        if (n >= 3) ctx.closePath();
        ctx.fillStyle = bad ? 'rgba(255,86,110,.17)' : 'rgba(46,220,188,.16)';
        ctx.fill();
        ctx.lineWidth = 4; ctx.strokeStyle = '#ffffffe0'; ctx.stroke();
        ctx.lineWidth = 2; ctx.strokeStyle = ink; ctx.stroke();
        ctx.fillStyle = '#0cf4cc';
        const dot = Math.max(1.2, Math.min(3, t.scale * .56));
        for (const i of bins) {
          const [x, y] = pixel([section.x[i], section.y[i]]);
          ctx.fillRect(x - dot / 2, y - dot / 2, dot, dot);
        }
        points.forEach((p, i) => {
          ctx.beginPath();
          ctx.arc(...pixel(p), i === selected ? 6 : 4, 0, Math.PI * 2);
          ctx.fillStyle = i === selected ? '#ffcf66' : '#fff';
          ctx.fill();
          ctx.strokeStyle = i === selected ? '#784b05' : ink;
          ctx.stroke();
        });
      }
      if (cursor && selected < 0 && overlay.matches(':focus-visible')) {
        const [cx, cy] = pixel(cursor);
        ctx.beginPath();
        ctx.moveTo(cx - 9, cy); ctx.lineTo(cx + 9, cy);
        ctx.moveTo(cx, cy - 9); ctx.lineTo(cx, cy + 9);
        ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.stroke();
        ctx.lineWidth = 2; ctx.strokeStyle = '#183f60'; ctx.stroke();
      }
    }
    name.oninput = requestDraw;
    overlay.onfocus = overlay.onblur = requestDraw;

    // While refining a saved shape, clicking adds a vertex on the nearest edge in its winding order.
    function insertionIndex(p) {
      const points = draft.points;
      if (!draft.inserting || points.length < 3) return points.length;
      let nearest = Infinity, result = points.length;
      for (let i = 0; i < points.length; i++) {
        const [x, y] = points[i], end = points[(i + 1) % points.length];
        const dx = end[0] - x, dy = end[1] - y;
        const t = Math.max(0, Math.min(1, ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy || 1)));
        const distance = Math.hypot(x + t * dx - p[0], y + t * dy - p[1]);
        if (distance < nearest) { nearest = distance; result = i + 1; }
      }
      return result;
    }
    function add(p) {
      if (draft.points.length >= MAX_POINTS) {
        el('count').textContent = '頂点の上限は' + MAX_POINTS + '個です。';
        return false;
      }
      checkpoint();
      selected = insertionIndex(p);
      draft.points.splice(selected, 0, p);
      return true;
    }
    overlay.onpointerdown = event => {
      if (!draft || drag || event.button !== 0 || !canvas._roiTransform) return;
      event.preventDefault();
      overlay.focus({ preventScroll: true });
      const p = nativePoint(event);
      let hit = -1, best = event.pointerType === 'touch' ? 12 : 7;
      draft.points.forEach(([x, y], i) => {
        const distance = Math.hypot(x - p[0], y - p[1]) * canvas._roiTransform.scale;
        if (distance <= best) { best = distance; hit = i; }
      });
      if (hit < 0 && !add(p)) return;
      if (hit >= 0) selected = hit;
      drag = { id: event.pointerId, changed: hit < 0, start: p };
      overlay.setPointerCapture(event.pointerId);
      requestDraw();
    };
    overlay.onpointermove = event => {
      if (!drag || event.pointerId !== drag.id) return;
      const p = nativePoint(event);
      if (!drag.changed) {
        if (Math.hypot(p[0] - drag.start[0], p[1] - drag.start[1]) * canvas._roiTransform.scale < 1) return;
        checkpoint();
        drag.changed = true;
      }
      draft.points[selected] = p;
      requestDraw();
    };
    overlay.onlostpointercapture = overlay.onpointerup = event => {
      if (drag && event.pointerId === drag.id) drag = null;
    };
    overlay.onpointercancel = event => {
      if (drag && event.pointerId === drag.id) {
        if (drag.changed) restore();
        drag = null;
      }
    };
    overlay.onkeydown = event => {
      if (!draft || event.isComposing) return;
      const key = event.key, n = draft.points.length;
      if (key === 'Escape') cancel();
      else if (drag) return;
      else if (key === 'Enter') save();
      else if (key === 'Delete' || key === 'Backspace') drop();
      else if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'z') restore();
      else if ((key === '[' || key === ']') && n) {
        selected = (selected + (key === ']' ? 1 : n)) % (n + 1);
        if (selected === n) selected = -1;
        else cursor = draft.points[selected];
      } else if (key === ' ') {
        if (selected >= 0) cursor = draft.points[selected];
        else add(cursor);
        selected = -1;
      } else if (key.startsWith('Arrow')) {
        const [x, y] = selected < 0 ? cursor : draft.points[selected];
        const step = event.shiftKey ? 5 : 1;
        cursor = clamp(x + (key === 'ArrowRight' ? step : key === 'ArrowLeft' ? -step : 0),
          y + (key === 'ArrowUp' ? step : key === 'ArrowDown' ? -step : 0));
        if (selected >= 0) {
          checkpoint();
          draft.points[selected] = cursor;
        }
      } else return;
      event.preventDefault();
      event.stopPropagation();
      if (draft) requestDraw();
    };
    options();
    return {
      redraw, cancel, editing: () => !!draft,
      select(id) { if (!draft && items.some(item => item.id === id)) list.value = id; },
      destroy() { end(); tools.remove(); }
    };
  }

  const api = Object.freeze({ indices, validate, mount });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.RoiPolygon = api;
})(typeof window === 'object' ? window : globalThis);

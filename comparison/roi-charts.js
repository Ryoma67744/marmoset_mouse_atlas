/* MSI–ST comparison figures. Render only derived display values. The chart,
 * value inspector and exports all refer back to the same original columns. */
(function (global) {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const FONT = 'system-ui, "Noto Sans CJK JP", "Yu Gothic", sans-serif';
  let patternId = 0;

  // Align layer profiles by layer number, even if the supplied columns are
  // interleaved or incomplete. Never connect two unrelated anatomical labels.
  function layout(columns) {
    const groups = new Map();
    let layerwise = new Set(columns.map(c => c.layer)).size > 1;
    columns.forEach(({group, layer}, index) => {
      if (!/^L[1-6]$/.test(layer)) { layerwise = false; return; }
      if (!groups.has(group)) groups.set(group, Array(6).fill(null));
      const line = groups.get(group);
      const position = Number(String(layer).slice(1)) - 1;
      if (line[position] != null) layerwise = false;
      line[position] = index;
    });
    // An individual layer selected per ROI is a category, not a curve.
    // Scaling a one-point profile independently would always yield 100%.
    if ([...groups.values()].some(line => line.filter(i => i !== null).length === 1)) layerwise = false;
    if (layerwise) {
      return {layerwise, labels: ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'],
        groups: Array.from(groups, ([name, indices]) => ({name, indices}))};
    }
    return {layerwise, labels: columns.map(c => c.label),
      groups: [{name: '', indices: columns.map((_, index) => index)}]};
  }

  // The original array is never mutated. If one profile includes a negative
  // result, use raw units on the entire shared axis to avoid blending units.
  function scaleLine(series, indices, relative, negative) {
    const raw = indices.map(i => i === null ? null : series.values[i]);
    const finite = raw.filter(Number.isFinite);
    const low = Math.min(0, ...finite), high = Math.max(0, ...finite);
    const scaled = relative && !negative && high > 0;
    const note = !finite.length ? 'データなし' : !low && !high ? '全て0' :
      relative && negative ? '負値あり・集計値' : '';
    return {
      note, scaled, low, high, maximum: finite.length ? Math.max(...finite) : null,
      values: raw.map(v => !Number.isFinite(v) ? null : scaled ? v / high * 100 : v)
    };
  }

  // Exports record the factors used by the displayed rows. A negative value
  // disables relative display on the shared axis, including its other groups.
  function scales(columns, series) {
    const {groups} = layout(columns);
    return series.flatMap(s => {
      const negative = s.values.some(x => Number.isFinite(x) && x < 0);
      return groups.map(({name, indices}) => {
        const {maximum, scaled, note} = scaleLine(s, indices, true, negative);
        return {label:s.label, kind:s.kind, unit:s.unit, group:name, maximum,
          relative:scaled, indices:indices.filter(i => i != null), note};
      });
    });
  }

  function format(value) {
    if (!Number.isFinite(value)) return 'NA';
    const n = Math.abs(value);
    if (n && (n < .001 || n >= 1e6)) return value.toExponential(2);
    return Number(value.toPrecision(4)).toString();
  }

  function color(value, limit) {
    // Diverging negative values use amber. The text always gives the sign.
    const end = value < 0 ? [147, 61, 22] : [0, 93, 93];
    const ratio = limit ? Math.min(1, Math.abs(value) / limit) : 0;
    const rgb = [240, 247, 249].map((channel, i) => Math.round(channel + (end[i] - channel) * ratio));
    return {background: 'rgb(' + rgb.join(',') + ')', text: ratio > .66 ? '#fff' : '#081b2c'};
  }

  function render(container, {columns, series, mode, relative, selected, title, subtitle, onSelect}) {
    const previous = container.querySelector('[data-roi-scroll]');
    const offset = previous?.dataset.roiScroll === mode ? [previous.scrollLeft, previous.scrollTop] : null;
    container.replaceChildren();
    if (!columns.length || !series.length) {
      container.textContent = '比較する範囲と分子・遺伝子を選んでください。';
      return;
    }
    const {layerwise, labels, groups} = layout(columns);
    const heatmap = mode === 'heatmap';
    const dark = global.matchMedia('(prefers-color-scheme: dark)').matches;
    const bg = dark ? '#142130' : '#ffffff', ink = dark ? '#e9f1fb' : '#17334c';
    const muted = dark ? '#b1c1d4' : '#536c81', border = dark ? '#334c60' : '#d8e3ec';
    const focus = dark ? '#ffcb6a' : '#a35009';
    const palette = dark ? ['#56dbc5', '#a8b7ff', '#ffbe75', '#f296b7', '#72bcff', '#d7e48a',
      '#f68f76', '#65d1ed', '#e0a5ff', '#9cd888', '#f9d26a', '#bfcddd'] :
      ['#007565', '#5854ab', '#ac5211', '#ac3261', '#1c67ae', '#657b13',
      '#bb3e33', '#07839a', '#9344ab', '#288142', '#916915', '#49617b'];
    const hatch = 'roi-missing-' + (++patternId);
    const scroll = document.createElement('div');
    scroll.dataset.roiScroll = mode;
    scroll.style.cssText = 'overflow:auto;max-width:100%;min-width:0;max-height:min(72vh,860px);';
    const svg = document.createElementNS(NS, 'svg');
    svg.style.display = 'block';
    svg.setAttribute('role', 'group');
    svg.setAttribute('aria-label', [title, heatmap ? 'ヒートマップ' : 'プロファイル'].join(' '));
    svg.setAttribute('font-family', FONT);
    const measure = document.createElement('canvas').getContext('2d');
    function widthOf(text, size = 12) {
      measure.font = '600 ' + size + 'px ' + FONT;
      return measure.measureText(text).width;
    }
    function add(parent, tag, attributes, text) {
      const node = document.createElementNS(NS, tag);
      for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
      if (text != null) node.textContent = text;
      parent.append(node);
      return node;
    }
    function words(x, y, text, fill = ink, size = 12, weight = 400, anchor = 'start', parent = svg) {
      return add(parent, 'text', {x, y, fill, 'font-size': size, 'text-anchor': anchor,
        'font-weight': weight, style: 'font-variant-numeric:tabular-nums'}, text);
    }
    function line(x1, y1, x2, y2, stroke = border, dash = '', thickness = 1) {
      add(svg, 'line', {x1, y1, x2, y2, stroke, 'stroke-width': thickness, 'stroke-dasharray': dash || 'none'});
    }
    function shorten(text, available, size = 12) {
      if (widthOf(text, size) <= available) return text;
      let out = '';
      for (const ch of text) {
        if (widthOf(out + ch + '…', size) > available) break;
        out += ch;
      }
      return out + '…';
    }
    function caption(x, y, text, available, anchor = 'start', fill = ink, size = 12) {
      const node = words(x, y, shorten(text, available, size), fill, size, 600, anchor);
      add(node, 'title', {}, text);
    }
    const left = heatmap ? 218 : 88, right = heatmap ? 18 : 38;
    const cellMin = heatmap ? 92 : layerwise ? 63 : 112;
    const width = Math.max(540, Math.min(container.clientWidth || 920, 1440), left + right + labels.length * cellMin);
    const dx = (width - left - right) / labels.length;
    const X = i => left + dx * (i + .5);
    const background = add(svg, 'rect', {width, fill: bg});
    const pattern = add(add(svg, 'defs', {}), 'pattern',
      {id: hatch, width: 7, height: 7, patternUnits: 'userSpaceOnUse'});
    add(pattern, 'rect', {width: 7, height: 7, fill: bg});
    add(pattern, 'path', {d: 'M0 7 L7 0', stroke: border, 'stroke-width': 1.3});
    const missingFill = 'url(#' + hatch + ')';
    let top = 24;
    function header(text, size, fill, weight) {
      if (!text) return;
      let part = '';
      for (const ch of text) {
        if (ch === '\n' || widthOf(part + ch, size) > width - 48) {
          words(18, top, part, fill, size, weight);
          top += size + 7;
          part = '';
        }
        if (ch !== '\n') part += ch;
      }
      words(18, top, part, fill, size, weight);
      top += size + 7;
    }
    header(title || 'MSI・ST ROI比較', 16, ink, 700);
    header(subtitle, 12, muted, 500);
    const formatLabel = heatmap ? 'ヒートマップ' : layerwise ? '層別プロファイル' : '領域別プロファイル';
    const relativeLabel = relative ? (layerwise ? '系列・領域別' : '系列別') + 'の最大値を100%に換算' : '元の集計値';
    header(formatLabel + '　｜　' + relativeLabel + '　｜　NA は欠測', 12, muted, 500);
    if (heatmap) header('各行で絶対値の最大を最も濃く表示。正は緑、負は茶。', 12, muted, 400);
    if (layerwise && groups.some(g => g.indices.includes(null))) {
      header('— は未選択の層。未選択や欠測の層を補間しません。', 12, muted, 400);
    }
    const info = document.createElement('div');
    info.style.cssText = 'font-size:13px;line-height:1.65;overflow-wrap:anywhere;padding:7px 12px;';
    info.setAttribute('role', 'status');
    info.textContent = '値を選ぶと両地図で比較範囲を確認できます。';
    function cell(index, seriesIndex, value, scaled) {
      if (index === null) return add(svg, 'g', {});
      const s = series[seriesIndex];
      const original = Number.isFinite(s.values[index]) ? s.values[index] + ' ' + s.unit : 'NA';
      const description = [columns[index].label, s.label, original,
        scaled && Number.isFinite(value) ? format(value) + '%' : '', s.details?.[index]].filter(Boolean).join('　');
      const node = add(svg, 'g', {role: 'button', tabindex: 0, 'aria-label': description,
        'aria-pressed': index === selected, 'data-column': index,
        'data-series': seriesIndex, cursor: 'pointer'});
      add(node, 'title', {}, description);
      const inspect = () => { info.textContent = description; };
      node.addEventListener('pointerenter', inspect);
      node.addEventListener('focus', inspect);
      node.addEventListener('click', () => { inspect(); onSelect?.(index, seriesIndex); });
      node.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect?.(index, seriesIndex);
        }
      });
      return node;
    }

    function matrix() {
      top += 7;
      words(18, top, layerwise ? '系列・領域' : '系列', muted, 12, 600);
      labels.forEach((name, i) => caption(X(i), top, name, dx - 6, 'middle', muted));
      top += 10;
      series.forEach((s, si) => {
        const negative = s.values.some(x => Number.isFinite(x) && x < 0);
        groups.forEach(({indices, name}) => {
          const {values, low, high, note, scaled} = scaleLine(s, indices, relative, negative);
          const limit = scaled ? 100 : Math.max(-low, high);
          const label = [s.label, name].filter(Boolean).join('　');
          caption(18, top + 17, label, left - 25);
          caption(18, top + 34, [s.kind, scaled ? '%' : s.unit, note].filter(Boolean).join(' · '),
            left - 25, 'start', muted, 11);
          indices.forEach((index, j) => {
            const value = values[j], present = Number.isFinite(value);
            const g = cell(index, si, value, scaled);
            const colors = present ? color(value, limit) : {background: missingFill, text: muted};
            add(g, 'rect', {x: left + j * dx + 2, y: top + 2, width: dx - 4, height: 41, rx: 3,
              fill: colors.background, stroke: index !== null && index === selected ? focus : 'none', 'stroke-width': 2.4});
            words(X(j), top + 27, index === null ? '—' : format(value) + (scaled && present ? '%' : ''),
              colors.text, 12, 600, 'middle', g);
          });
          top += 45;
        });
        top += 6;
      });
    }
    const groupColor = i => palette[i % palette.length];
    const groupDash = i => ['', '6 4', '2 4', '9 4 2 4'][i % 4];
    function point(parent, x, y, gi) {
      const stroke = groupColor(gi);
      if (gi % 2) add(parent, 'rect', {x: x - 4, y: y - 4, width: 8, height: 8, fill: bg, stroke, 'stroke-width': 2});
      else add(parent, 'circle', {cx: x, cy: y, r: 4.8, fill: stroke, stroke: bg, 'stroke-width': 1.3});
    }
    function profiles() {
      if (layerwise) {
        let x = 20;
        for (const [gi, g] of groups.entries()) {
          const name = g.name || '選択範囲';
          const box = Math.min(width - 42, widthOf(name) + 70);
          if (x + box > width - 15) { top += 23; x = 20; }
          line(x, top - 3, x + 28, top - 3, groupColor(gi), groupDash(gi), 2.3);
          point(svg, x + 14, top - 3, gi);
          caption(x + 37, top + 1, name, box - 47);
          x += box;
        }
        top += 19;
      }
      series.forEach((s, si) => {
        const negative = s.values.some(x => Number.isFinite(x) && x < 0);
        const lines = groups.map(g => scaleLine(s, g.indices, relative, negative));
        const scaled = lines.some(l => l.scaled);
        const values = lines.flatMap(l => l.values).filter(Number.isFinite);
        const min = Math.min(0, ...values), max = Math.max(0, ...values);
        const ceiling = scaled ? 100 : min === max ? 1 : max;
        const note = !values.length ? 'データなし' : min === max ? '全て0' : negative && relative ? '負値あり・集計値' : '';
        line(18, top, width - 18, top);
        const active = selected == null ? -1 : groups.findIndex(g => g.indices.includes(selected));
        let markerWidth = 0;
        if (active >= 0) {
          const current = lines[active];
          const value = current.values[groups[active].indices.indexOf(selected)];
          const formatted = format(value) + (current.scaled && value !== null ? '%' : '');
          const suffix = '　' + (current.note === '全て0' ? '全て0' : formatted);
          const label = shorten(columns[selected].label, width * .33 - widthOf(suffix));
          const summary = label + suffix;
          markerWidth = widthOf(summary) + 22;
          words(width - 18, top + 23, summary, focus, 12, 600, 'end');
        }
        caption(18, top + 23, [s.kind, s.label, scaled ? '%' : s.unit, note].filter(Boolean).join('　 /　'),
          width - 42 - markerWidth, 'start', ink, 13);
        top += 43;
        const height = 97;
        const Y = v => top + height * (ceiling - v) / (ceiling - min);
        const focusIndex = active >= 0 ? groups[active].indices.indexOf(selected) : -1;
        if (focusIndex >= 0) add(svg, 'rect', {x: X(focusIndex) - dx * .41, y: top - 9,
          width: dx * .82, height: height + 18, fill: focus, opacity: .1, rx: 4});
        for (const v of [min, (min + ceiling) / 2, ceiling]) {
          line(left, Y(v), width - right, Y(v));
          words(left - 9, Y(v) + 4, format(v), muted, 11, 500, 'end');
        }
        if (min < 0 && ceiling > 0) line(left, Y(0), width - right, Y(0), muted, '4 3');
        // Missing badges get their own rows if the chart is narrow or many
        // anatomical groups share one layer. No missing data at y=0.
        const badgesAcross = Math.min(groups.length, Math.floor(dx / 30));
        let badgeRows = 0;
        groups.forEach(({indices}, gi) => {
          const {values, scaled} = lines[gi];
          const stroke = groupColor(gi);
          values.forEach((value, i) => {
            if (!Number.isFinite(value)) return;
            if (layerwise && Number.isFinite(values[i - 1])) {
              line(X(i - 1), Y(values[i - 1]), X(i), Y(value), stroke, groupDash(gi), 2.4);
            } else if (!layerwise) line(X(i), Y(0), X(i), Y(value), stroke, '', 2.8);
          });
          indices.forEach((index, j) => {
            if (index === null) return;
            const value = values[j], g = cell(index, si, value, scaled);
            if (!Number.isFinite(value)) {
              const row = Math.floor(gi / badgesAcross);
              badgeRows = Math.max(badgeRows, row + 1);
              const x = X(j) + 30 * ((gi % badgesAcross) - (badgesAcross - 1) / 2);
              const y = top + height + 9 + row * 20;
              add(g, 'rect', {x: x - 13, y, width: 26, height: 17, rx: 2,
                fill: missingFill, stroke: index === selected ? focus : stroke});
              words(x, y + 12, 'NA', stroke, 10, 700, 'middle', g);
            } else {
              const x = X(j), y = Y(value);
              add(g, 'circle', {cx: x, cy: y, r: 10, fill: 'transparent',
                stroke: index === selected ? focus : 'none', 'stroke-width': 2});
              point(g, x, y, gi);
            }
          });
        });
        top += height + badgeRows * 20 + 24;
        labels.forEach((name, i) => caption(X(i), top, name, dx - 4, 'middle', muted));
        top += 18;
      });
    }
    if (heatmap) matrix(); else profiles();
    top += 14;
    background.setAttribute('height', top);
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + top);
    svg.setAttribute('width', width);
    svg.setAttribute('height', top);
    scroll.append(svg);
    container.append(scroll, info);
    if (offset) scroll.scrollTo(...offset);
  }

  async function download(container, format, basename) {
    const svg = container.querySelector('svg');
    if (!svg || !['svg', 'png'].includes(format)) throw Error('先に比較図を表示してください。');
    let blob = new Blob([new XMLSerializer().serializeToString(svg)], {type: 'image/svg+xml;charset=utf-8'});
    if (format === 'png') {
      const url = URL.createObjectURL(blob);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const {width, height} = svg.viewBox.baseVal;
        const scale = Math.min(2, 16384 / width, 16384 / height, Math.sqrt(24000000 / (width * height)));
        if (scale < .45) throw Error('図が大きすぎます。SVGで保存するか表示項目を減らしてください。');
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw Error('PNGに変換できませんでした。');
      } finally { URL.revokeObjectURL(url); }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = basename + '.' + format;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  global.RoiCharts = Object.freeze({render, download, scales});
})(window);

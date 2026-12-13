/* Orthographic fluorescence stack. Image planes and measured block points
 * share source coordinates. No interpolation between sections. */
(function (g) {
  'use strict';
  const RAD = Math.PI / 180, BG = '#0a1421';
  const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
  const number = (x, fallback) => Number.isFinite(x) ? x : fallback;
  const allowed = s => Number.isSafeInteger(s?.n) && s.n !== 26 && s.n !== 27;

  function viewport(canvas) {
    const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
    const dpr = Math.min(canvas.ownerDocument.defaultView.devicePixelRatio || 1, 2, 4096 / Math.max(w, h));
    const width = Math.max(1, Math.round(w * dpr)), height = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    return { w, h, dpr };
  }

  // Normalized intensity sets each output RGB component independently.
  // Factoring out the strongest channel as alpha keeps weak pixels translucent
  // without multiplying the intensity twice on a black background.
  const colors = ['R', 'G', 'B'];
  function transfer(channels, preview = false) {
    return colors.map(key => {
      const ch = channels?.[key];
      return {
        high: ch?.enabled ? clamp(number(ch.high, 255), 1, 255) : 0,
        opacity: preview || !ch?.enabled ? 1 : clamp(number(ch.opacity, 1), 0, 1)
      };
    });
  }
  function level(v, ch) {
    return ch.high && Number.isFinite(v) && v > 0 ? Math.min(1, v / ch.high) * 255 * ch.opacity : 0;
  }
  function encode(pixels, k, r, green, b) {
    const alpha = Math.max(r, green, b);
    const gain = alpha ? 255 / alpha : 0;
    pixels[k] = r * gain; pixels[k+1] = green * gain; pixels[k+2] = b * gain;
    // A positive fractional mean must survive conversion to 8-bit alpha.
    pixels[k+3] = alpha ? Math.max(1, alpha) : 0;
  }
  function texture(doc, s, ramp, source, { asPoints, previewRGB, recordedChannel, lookup } = {}) {
    const frames = source?.frames;
    const width = frames ? source.width ?? source.source.width : s.w;
    const height = frames ? source.height ?? source.source.height : s.h;
    const [R, G, B] = lookup ? [] : colors.map(key => frames ? frames[key].values : s.values[key]);
    // Point sprites use only block means and never allocate an image surface.
    if (asPoints) {
      const pixels = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < width * height; i++)
        encode(pixels, i * 4, level(R[i], ramp[0]), level(G[i], ramp[1]), level(B[i], ramp[2]));
      return { pixels };
    }
    const surface = doc.createElement('canvas');
    surface.width = width; surface.height = height;
    const context = surface.getContext('2d');
    // Limit scratch RGBA storage to 4 MiB even for a large native frame.
    const rows = Math.min(height, Math.max(1, Math.floor(1048576 / width)));
    const image = context.createImageData(width, rows), pixels = image.data;
    if (lookup) {
      // The overview is already bounded to 1024 × 1024. Copy whole RGBA
      // entries without applying display contrast again or mixing stains.
      const values = frames[lookup.channel].values;
      const out = new Uint32Array(pixels.buffer);
      for (let i = 0; i < out.length; i++) out[i] = lookup.rgba[values[i]];
      context.putImageData(image, 0, 0);
      return { surface, source };
    }
    const [red, green, blue] = ramp.map(ch => Float64Array.from({ length: 256 }, (_, v) => level(v, ch)));
    // At full range on a single stain, use its own recorded components.
    // Missing components in an overview represent all-zero planes.
    const recorded = frames?.[recordedChannel], rgb = recorded?.rgb;
    const components = recorded?.other && colors.map(k =>
      k === recordedChannel ? recorded.values : recorded.other[k]);
    for (let y = 0; y < height; y += rows) {
      const end = width * Math.min(y + rows, height);
      for (let i = y * width, k = 0; i < end; i++, k += 4) {
        if (previewRGB) {
          pixels[k] = previewRGB[i*3]; pixels[k+1] = previewRGB[i*3+1]; pixels[k+2] = previewRGB[i*3+2]; pixels[k+3] = 255;
        } else if (rgb) {
          encode(pixels, k, rgb[i*3], rgb[i*3+1], rgb[i*3+2]);
        } else if (components) {
          encode(pixels, k, components[0]?.[i] ?? 0, components[1]?.[i] ?? 0, components[2]?.[i] ?? 0);
        } else if (frames) {
          encode(pixels, k, red[R[i]], green[G[i]], blue[B[i]]);
        } else {
          encode(pixels, k, level(R[i], ramp[0]), level(G[i], ramp[1]), level(B[i], ramp[2]));
        }
      }
      context.putImageData(image, 0, y);
    }
    return { surface, source };
  }
  function releaseTexture(tile) {
    if (tile?.surface) tile.surface.width = tile.surface.height = 0;
  }

  // Z increases into the scene from the front. Positive pose angles are
  // clockwise in the source coordinate system (x right, y down).
  function basis(yaw, pitch) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    return { a: cy, b: sy * sp, c: 0, d: cp, zx: sy, zy: -cy * sp, depth: cy * cp };
  }
  function transform(s, pose, axis, z) {
    const t = number(pose?.angle, 0) * RAD, cos = Math.cos(t), sin = Math.sin(t);
    const dx = number(pose?.dx, 0), dy = number(pose?.dy, 0);
    const a = axis.a * cos + axis.c * sin, c = -axis.a * sin + axis.c * cos;
    const b = axis.b * cos + axis.d * sin, d = -axis.b * sin + axis.d * cos;
    const x = axis.a * dx + axis.c * dy + axis.zx * z, y = axis.b * dx + axis.d * dy + axis.zy * z;
    return { a, b, c, d, x: x - (a * s.width + c * s.height) / 2, y: y - (b * s.width + d * s.height) / 2 };
  }
  function frame(planes, w, h, zoom, panX, panY, margin, origin) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const { slice, m } of planes) {
      for (const x of [0, slice.width]) for (const y of [0, slice.height]) {
        const u = m.x + m.a * x + m.c * y, v = m.y + m.b * x + m.d * y;
        x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v);
      }
    }
    const scale = zoom * Math.min(Math.max(1, w - 2 * margin) / Math.max(1, x1 - x0),
      Math.max(1, h - 2 * margin) / Math.max(1, y1 - y0));
    const left = w / 2 + panX - scale * (x0 + x1) / 2, top = h / 2 + panY - scale * (y0 + y1) / 2;
    if (origin) { origin.x = left; origin.y = top; }
    for (const { m } of planes) {
      m.x = left + scale * m.x;
      m.y = top + scale * m.y;
      m.a *= scale; m.b *= scale; m.c *= scale; m.d *= scale;
    }
    return scale;
  }
  // The observation box lives in common XY. Do not reapply a section's
  // rotation or offset: those are already included in its image matrix.
  function outline(ctx, box, origin, scale, axis, z, edge = true) {
    if (!box) return;
    const { x, y, w, h } = box;
    ctx.save();
    ctx.beginPath();
    const u = origin.x + scale * (axis.a * x + axis.c * y + axis.zx * z);
    const v = origin.y + scale * (axis.b * x + axis.d * y + axis.zy * z);
    const ax = scale * axis.a * w, ay = scale * axis.b * w;
    const bx = scale * axis.c * h, by = scale * axis.d * h;
    ctx.moveTo(u, v); ctx.lineTo(u + ax, v + ay); ctx.lineTo(u + ax + bx, v + ay + by);
    ctx.lineTo(u + bx, v + by); ctx.closePath();
    ctx.lineJoin = 'round'; ctx.lineWidth = edge ? 1.25 : 0.75;
    ctx.strokeStyle = edge ? 'rgba(255,208,121,.9)' : 'rgba(255,208,121,.5)';
    ctx.stroke();
    ctx.restore();
  }
  function plane(ctx, { slice: s, m }, tile, opacity, marker, quality = 'medium') {
    ctx.save();
    ctx.transform(m.a, m.b, m.c, m.d, m.x, m.y);
    if (tile) {
      ctx.globalAlpha = opacity;
      ctx.beginPath(); ctx.rect(0, 0, s.width, s.height); ctx.clip();
      if (tile.source) {
        ctx.imageSmoothingEnabled = quality !== null;
        if (quality) ctx.imageSmoothingQuality = quality;
        ctx.drawImage(tile.surface, 0, 0, s.width, s.height);
      } else {
        // Legacy block planes may have a partial last block.
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tile.surface, 0, 0, s.w * s.step, s.h * s.step);
      }
    }
    if (marker) {
      ctx.globalAlpha = 0.75;
      ctx.lineWidth = 1.5 / Math.max(0.0001, Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      ctx.strokeStyle = '#ffc877'; ctx.strokeRect(0, 0, s.width, s.height);
    }
    ctx.restore();
  }

  // Software point sprites keep hundreds of thousands of samples practical
  // on machines without a WebGL context. Positions use actual cell centers.
  function points(target, { slice: s, m }, tile, opacity, dpr, scale) {
    const { data, width, height } = target, { pixels } = tile;
    const side = clamp(Math.round(s.step * scale * dpr * 0.45), 1, Math.round(8 * dpr) || 1);
    const size = s.step;
    for (let iy = 0; iy < s.h; iy++) {
      const y = iy * size + Math.min(s.height - iy * size, size) / 2;
      const tx = m.x + y * m.c, ty = m.y + y * m.d;
      for (let ix = 0; ix < s.w; ix++) {
        const k = 4 * (iy * s.w + ix);
        if (!pixels[k+3]) continue;
        const x = ix * size + Math.min(s.width - ix * size, size) / 2;
        const left = Math.round((tx + x * m.a) * dpr - side / 2), top = Math.round((ty + x * m.b) * dpr - side / 2);
        if (left >= width || top >= height || left + side <= 0 || top + side <= 0) continue;
        const alpha = pixels[k+3] * (opacity / 255), inv = 1 - alpha;
        for (let v = Math.max(0, top); v < Math.min(height, top + side); v++) {
          for (let u = Math.max(0, left); u < Math.min(width, left + side); u++) {
            const i = 4 * (v * width + u);
            data[i] = data[i] * inv + pixels[k] * alpha;
            data[i+1] = data[i+1] * inv + pixels[k+1] * alpha;
            data[i+2] = data[i+2] * inv + pixels[k+2] * alpha;
          }
        }
      }
    }
  }

  function guide(ctx, w, h, axis, slices) {
    if (w < 180 || h < 110) return;
    const ox = 43, oy = h - 44;
    ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineWidth = 1.4;
    for (const [label, x, y, color] of [['X', axis.a, axis.b, '#e9a196'], ['Y', axis.c, axis.d, '#92dcaf'], ['Z', axis.zx, axis.zy, '#9bc7fc']]) {
      const length = Math.hypot(x, y);
      if (length < 0.12) continue;
      ctx.strokeStyle = ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox + x * 27, oy + y * 27); ctx.stroke();
      ctx.fillText(label, ox + x * (27 + 9 / length), oy + y * (27 + 9 / length));
    }
    const first = slices[0].n, last = slices.at(-1).n;
    const x0 = Math.min(116, w * 0.5), r = Math.min(w - 27 - x0, 300), y = h - 24;
    if (first === last || r < 105) {
      ctx.fillStyle = '#d5e1eb'; ctx.fillText(first === last ? 'Slice ' + first : first + ' – ' + last, (x0 + w) / 2, y);
      return;
    }
    const x = n => x0 + (n - first) * r / (last - first);
    ctx.strokeStyle = '#7792ae'; ctx.fillStyle = '#bdccdc';
    ctx.beginPath();
    for (const s of slices) { ctx.moveTo(x(s.n), y - 4); ctx.lineTo(x(s.n), y + 4); }
    ctx.stroke();
    ctx.fillText('Z', x0 - 18, y); ctx.fillText(first, x0, y + 14); ctx.fillText(last, x(last), y + 14);
    if (first <= 25 && last >= 28) {
      ctx.fillStyle = '#f7bc79'; ctx.fillText('26・27 保留', clamp(x(26.5), x0 + 33, w - 44), y - 17);
      ctx.strokeStyle = '#e0a568'; ctx.beginPath(); ctx.moveTo(x(26), y); ctx.lineTo(x(27), y); ctx.stroke();
    }
  }

  const previews = new WeakMap();
  function releasePreview(canvas) {
    releaseTexture(previews.get(canvas)?.tile);
    previews.delete(canvas);
  }
  function paintPreview(canvas, slice, settings = {}, { zoom = 1, panX = 0, panY = 0, overviewOnly = false } = {}) {
    const ctx = canvas.getContext('2d'), { w, h, dpr } = viewport(canvas);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
    if (!allowed(slice)) { releasePreview(canvas); return { pixel: () => null, world: () => null, outline() {} }; }
    const axis = basis(0, 0), origin = {};
    const m = transform(slice, settings.poses?.[slice.n], axis, 0), item = { m, slice };
    const scale = frame([item], w, h, zoom, panX, panY, 2, origin);
    const source = overviewOnly ? slice.overview : slice.native || slice.overview;
    const ramp = transfer(settings.channels, true), key = JSON.stringify(ramp);
    const active = colors.filter(k => settings.channels?.[k]?.enabled);
    // A lone channel at full range can show the exact recorded color,
    // including components outside the nominal stain component.
    const rgb = !overviewOnly && active.length === 1 && settings.channels[active[0]].high === 255
      ? slice.native?.frames[active[0]].rgb : null;
    let cached = previews.get(canvas);
    if (!cached || cached.slice !== slice || cached.tile.source !== source || cached.key !== key || cached.rgb !== rgb) {
      releasePreview(canvas);
      const tile = texture(canvas.ownerDocument, slice, ramp, source, { previewRGB: rgb });
      cached = { tile, slice, key, rgb };
      previews.set(canvas, cached);
    }
    // Smooth minification only. At 1:1 and beyond, retain each native pixel.
    const nativeScale = source && source === slice.native && scale * dpr >= 1 - 1e-9;
    plane(ctx, item, cached.tile, 1, false, nativeScale ? null : 'high');
    return {
      world(u, v) { return { x: (u - origin.x) / scale, y: (v - origin.y) / scale }; },
      outline(box) { outline(ctx, box, origin, scale, axis, 0); },
      pixel(u, v) {
        const dx = u - m.x, dy = v - m.y, det = m.a * m.d - m.b * m.c;
        const x = Math.floor((m.d * dx - m.c * dy) / det), y = Math.floor((m.a * dy - m.b * dx) / det);
        if (!(x >= 0 && x < slice.width && y >= 0 && y < slice.height)) return null;
        return { x, y, index: Math.floor(y / slice.step) * slice.w + Math.floor(x / slice.step) };
      }
    };
  }

  function create(canvas, onCameraChange) {
    const ctx = canvas.getContext('2d'), doc = canvas.ownerDocument, win = doc.defaultView;
    let slices = [], settings = {}, yaw, pitch, zoom, panX, panY, pointer, pending = null, disposed = false;
    let ramp, rampKey, buffer, detail, recordedChannel, planeOpacity, lookup;
    const cache = new Map(), oldStyle = { touchAction: canvas.style.touchAction, cursor: canvas.style.cursor };
    const tabIndex = canvas.tabIndex;
    canvas.tabIndex = 0; canvas.style.touchAction = 'none'; canvas.style.cursor = 'grab';
    function drop(slice) {
      releaseTexture(cache.get(slice)); cache.delete(slice);
    }
    function cached(s, asPoints = false) {
      const source = asPoints ? undefined : lookup ? s.overview : s.overview || s.native;
      if (cache.has(s) && cache.get(s).source !== source) drop(s);
      if (lookup && !source) return null;
      if (!cache.has(s)) cache.set(s, texture(doc, s, ramp, source, { asPoints, recordedChannel, lookup }));
      return cache.get(s);
    }
    function imagePlane(s) {
      // Only the selected section may use an additional full-size texture.
      // The overview remains cached for inexpensive pointer movement.
      if (!lookup && s.n === settings.selectedN && s.native && s.overview && !pointer) {
        if (detail?.source !== s.native) {
          releaseTexture(detail);
          detail = texture(doc, s, ramp, s.native, { recordedChannel });
        }
        return detail;
      }
      return cached(s);
    }
    function draw() {
      if (disposed) return;
      const { w, h, dpr } = viewport(canvas);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = lookup ? '#060d17' : BG; ctx.fillRect(0, 0, w, h);
      if (!slices.length) return;
      const spacing = Math.max(1, number(settings.spacing, 180)), opacity = clamp(number(settings.opacity, 0.55), 0, 1);
      const axis = basis(yaw, pitch), mid = (slices[0].n + slices.at(-1).n) / 2;
      const planes = slices.map(slice => ({ slice, m: transform(slice, settings.poses?.[slice.n], axis, (slice.n - mid) * spacing) }));
      const origin = {}, margin = lookup ? Math.min(w, h) * 0.055 : Math.min(52, w / 12, h / 9);
      const scale = frame(planes, w, h, zoom, panX, panY, margin, origin);
      // Parallel sections are drawn far-to-near. Turning past the side of
      // the stack reverses the order even when in-plane poses differ.
      if (axis.depth >= 0) planes.reverse();
      if (settings.mode === 'points') {
        if (buffer?.width !== canvas.width || buffer?.height !== canvas.height) buffer = ctx.createImageData(canvas.width, canvas.height);
        const rgba = buffer.data;
        for (let i = 0; i < rgba.length; i += 4) {
          rgba[i] = 10; rgba[i+1] = 20; rgba[i+2] = 33; rgba[i+3] = 255;
        }
        for (const item of planes) points(buffer, item, cached(item.slice, true), opacity, dpr, scale);
        ctx.putImageData(buffer, 0, 0);
      } else {
        for (const item of planes) plane(ctx, item, imagePlane(item.slice),
          opacity * planeOpacity, false, pointer ? 'low' : 'medium');
      }
      if (lookup) {
        // The full-size overview shares the paired view's exact textures,
        // but never draws the observation box or an inspector outline.
        if (settings.mode !== 'local') return;
        const { center, radius, box } = settings.local;
        const subset = slices.filter(s => Math.abs(s.n - center) <= radius);
        subset.forEach(({ n }, i) => {
          const edge = subset[i-1]?.n !== n-1 || subset[i+1]?.n !== n+1;
          outline(ctx, box, origin, scale, axis, (n - mid) * spacing, edge);
        });
        return;
      }
      const selected = planes.find(p => p.slice.n === settings.selectedN);
      if (selected) plane(ctx, selected, null, 1, true);
      guide(ctx, w, h, axis, slices);
    }
    function schedule() {
      if (!disposed && pending === null) pending = win.requestAnimationFrame(() => { pending = null; draw(); });
    }
    function render(items, options) {
      if (disposed) return;
      // Keep the scheduled frame's mode consistent with its texture cache
      // while the dialog prepares the next render.
      settings = { ...options };
      slices = items.filter(allowed).sort((a, b) => a.n - b.n);
      ramp = transfer(settings.channels);
      // For one stain its opacity is a common multiplier for the whole
      // plane. Use globalAlpha so the slider can reuse full-size textures.
      const active = ramp.filter(ch => ch.high);
      const single = settings.mode !== 'points' && active.length === 1 ? active[0] : null;
      recordedChannel = single?.high === 255 ? colors[ramp.indexOf(single)] : null;
      planeOpacity = single?.opacity ?? 1;
      if (single) single.opacity = 1;
      const local = (settings.mode === 'overview' || settings.mode === 'local') && settings.local;
      const key = local ? JSON.stringify(['local', local.channel, local.enhance])
        : JSON.stringify([settings.mode === 'points', ramp]);
      if (local) {
        planeOpacity = 1;
        if (key !== rampKey) {
          const values = g.ImmunoMIP.lut(local.channel, local.enhance);
          lookup = { channel: local.channel, rgba: new Uint32Array(values.buffer, values.byteOffset, 256) };
        }
      } else lookup = null;
      for (const slice of cache.keys()) if (key !== rampKey || !slices.includes(slice)) drop(slice);
      if (detail && (key !== rampKey || !slices.some(s => s.n === settings.selectedN && s.native === detail.source))) {
        releaseTexture(detail); detail = null;
      }
      rampKey = key;
      if (!slices.length || settings.mode !== 'points') buffer = null;
      schedule();
    }
    function camera() { return { yaw, pitch, zoom, panX, panY }; }
    function changed() {
      schedule();
      if (!disposed) onCameraChange?.(camera());
    }
    function setCamera(next) {
      yaw = number(next.yaw, yaw); pitch = number(next.pitch, pitch);
      zoom = number(next.zoom, zoom); panX = number(next.panX, panX); panY = number(next.panY, panY);
      schedule();
    }
    function view(front, notify = true) {
      const local = settings.mode === 'overview' || settings.mode === 'local';
      yaw = (front ? 0 : local ? 46 : 58) * RAD; pitch = (front ? 0 : local ? -15 : -19) * RAD;
      zoom = 1; panX = panY = 0;
      if (notify) changed(); else schedule();
    }
    function magnify(factor, x = 0, y = 0) {
      const next = clamp(zoom * factor, 0.2, 32), ratio = next / zoom;
      panX = x + (panX - x) * ratio; panY = y + (panY - y) * ratio; zoom = next;
      changed();
    }
    function rotate(dx, dy) {
      yaw = (yaw + dx) % (2 * Math.PI);
      pitch = clamp(pitch + dy, -85 * RAD, 85 * RAD);
      // Exactly edge-on, a plane has no projected area.
      if (Math.abs(Math.cos(yaw)) < 0.004) yaw += (dx >= 0 ? 1 : -1) * 0.009;
      changed();
    }
    function release(event) {
      if (pointer && pointer.id === event.pointerId) { pointer = null; canvas.style.cursor = 'grab'; schedule(); }
    }
    const handlers = {
      contextmenu(e) { e.preventDefault(); },
      pointerdown(e) {
        if (pointer || ![0, 1, 2].includes(e.button)) return;
        canvas.focus({ preventScroll: true }); canvas.setPointerCapture(e.pointerId); canvas.style.cursor = 'grabbing';
        pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, pan: e.shiftKey || e.button !== 0 };
      },
      pointermove(e) {
        if (!pointer || pointer.id !== e.pointerId) return;
        const dx = e.clientX - pointer.x, dy = e.clientY - pointer.y;
        pointer.x = e.clientX; pointer.y = e.clientY;
        if (pointer.pan) { panX += dx; panY += dy; changed(); }
        else rotate(-dx * 0.009, dy * 0.009);
      },
      pointerup: release, pointercancel: release, lostpointercapture: release,
      wheel(e) {
        e.preventDefault();
        const r = canvas.getBoundingClientRect(), unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1;
        magnify(Math.exp(-e.deltaY * unit * 0.0015), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
      },
      keydown(e) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const step = RAD * 5;
        switch (e.key) {
          case '0': view(false); break;
          case 'F': case 'f': view(true); break;
          case '=': case '+': magnify(1.2); break;
          case '-': magnify(1 / 1.2); break;
          case 'ArrowLeft': rotate(step, 0); break;
          case 'ArrowRight': rotate(-step, 0); break;
          case 'ArrowUp': rotate(0, -step); break;
          case 'ArrowDown': rotate(0, step); break;
          default: return;
        }
        e.preventDefault(); e.stopPropagation();
      }
    };
    for (const [type, handler] of Object.entries(handlers)) canvas.addEventListener(type, handler, { passive: false });
    const observer = win.ResizeObserver && new win.ResizeObserver(schedule);
    observer?.observe(canvas); win.addEventListener('resize', schedule);
    view(false, false);
    return {
      render, camera, setCamera, rotate, flush: draw, reset: () => view(false), front: () => view(true), resize: schedule,
      exportPng() {
        if (disposed) throw new Error('免染3D表示を閉じました。');
        draw(); return canvas.toDataURL('image/png');
      },
      destroy() {
        if (disposed) return;
        disposed = true;
        if (pending !== null) win.cancelAnimationFrame(pending);
        observer?.disconnect(); win.removeEventListener('resize', schedule);
        for (const [type, handler] of Object.entries(handlers)) canvas.removeEventListener(type, handler);
        if (pointer && canvas.hasPointerCapture(pointer.id)) canvas.releasePointerCapture(pointer.id);
        for (const slice of cache.keys()) drop(slice);
        releaseTexture(detail); detail = null;
        slices = []; settings = {}; pointer = buffer = null;
        Object.assign(canvas.style, oldStyle); canvas.tabIndex = tabIndex;
        canvas.width = canvas.height = 1;
      }
    };
  }

  const geometry = Object.freeze({ basis, transform, frame });
  g.ImmunoRenderer = Object.freeze({ create, paintPreview, releasePreview, geometry });
})(typeof window === 'undefined' ? globalThis : window);

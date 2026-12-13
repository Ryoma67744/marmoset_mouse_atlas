/* Native IF pixels stay immutable. Only the cached preview is windowed.
 * The caller owns the ROIs and decides when a draft can be discarded. */
(function (global) {
  'use strict';

  const turns = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  const clamp = (x, low, high) => Math.max(low, Math.min(high, x));

  // Native pixel edges -> CSS pixels. Keep the DPR out of pointer coordinates.
  function view(frame, width, height, turn, zoom, dx, dy, actual = false) {
    const [c, s] = turns[turn], w = frame.width, h = frame.height;
    // At 1:1 the canvas backing dimensions are integral even when the CSS
    // rectangle or DPR is fractional. Snap the origin to a physical pixel
    // edge, and use the very same transform for drawing and cursor readout.
    const dpr = global.devicePixelRatio || 1;
    const sx = actual ? Math.round(width * dpr) / width : 1;
    const sy = actual ? Math.round(height * dpr) / height : 1;
    const scale = actual ? 1 : zoom * Math.min(width / (s ? h : w), height / (s ? w : h));
    const a = scale * c, b = scale * s;
    let tx = (width * sx - a * w + b * h) / 2 + dx * sx;
    let ty = (height * sy - b * w - a * h) / 2 + dy * sy;
    if (actual) { tx = Math.round(tx); ty = Math.round(ty); }
    return {
      scale, matrix: [a / sx, b / sy, -b / sx, a / sy, tx / sx, ty / sy],
      native(x, y) {
        const u = (x * sx - tx) / scale, v = (y * sy - ty) / scale;
        return [c * u + s * v, c * v - s * u];
      },
      screen(x, y) { return [(a * x - b * y + tx) / sx, (b * x + a * y + ty) / sy]; }
    };
  }

  function paintSource(source, frame, channel, low, high) {
    const { width, height, values } = frame;
    const rgb = channel !== 'gray' && low === 0 && high === 255 ? frame.rgb : null;
    if (source.width !== width) source.width = width;
    if (source.height !== height) source.height = height;
    const ctx = source.getContext('2d', { alpha: false });
    // Build RGBA tuples as bytes, then copy whole pixels in native byte order.
    const colors = new Uint32Array(256), bytes = new Uint8ClampedArray(colors.buffer);
    for (let i = 0; i < 256; i++) {
      const value = Math.round(255 * clamp((i - low) / (high - low), 0, 1));
      if (channel === 'R' || channel === 'gray') bytes[4 * i] = value;
      if (channel === 'G' || channel === 'gray') bytes[4 * i + 1] = value;
      if (channel === 'B' || channel === 'gray') bytes[4 * i + 2] = value;
      bytes[4 * i + 3] = 255;
    }
    // Avoid allocating another full RGBA image on every window adjustment.
    const rows = Math.min(128, height), strip = ctx.createImageData(width, rows);
    const pixels = new Uint32Array(strip.data.buffer);
    for (let y = 0; y < height; y += rows) {
      const offset = y * width, count = width * Math.min(rows, height - y);
      if (rgb) {
        // Keep all three recorded components when showing the unmodified TIFF.
        const out = strip.data;
        for (let i = offset * 3, j = 0; j < count * 4; i += 3, j += 4) {
          out[j] = rgb[i];
          out[j + 1] = rgb[i + 1];
          out[j + 2] = rgb[i + 2];
          out[j + 3] = 255;
        }
      } else {
        for (let j = 0; j < count; j++) pixels[j] = colors[values[offset + j]];
      }
      ctx.putImageData(strip, 0, y);
    }
  }

  function create(canvas, { onDraft, onHover, onFinish } = {}) {
    const ctx = canvas.getContext('2d');
    const source = canvas.ownerDocument.createElement('canvas');
    const original = { cursor: canvas.style.cursor, touchAction: canvas.style.touchAction };
    canvas.style.touchAction = 'none';
    let frame = null, channel, low, high, dirty = false;
    let turn = 0, zoom = 1, dx = 0, dy = 0, actual = false;
    let rois = [], activeId, drawing = false, draft = [], hover = null, marker = null;
    let drag = null, dragged = false, pending = null, destroyed = false;
    const snapshot = () => draft.map(p => p.slice());
    const geometry = rect => view(frame, rect.width, rect.height, turn, zoom, dx, dy, actual);
    function invalidate() {
      if (!destroyed && pending === null) pending = global.requestAnimationFrame(render);
    }
    function render() {
      pending = null;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const ratio = global.devicePixelRatio || 1;
      const w = Math.round(rect.width * ratio), h = Math.round(rect.height * ratio);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.setTransform(w / rect.width, 0, 0, h / rect.height, 0, 0);
      ctx.fillStyle = '#090e17';
      ctx.fillRect(0, 0, rect.width, rect.height);
      if (!frame) return;
      if (dirty) {
        paintSource(source, frame, channel, low, high);
        dirty = false;
      }
      const transform = geometry(rect);
      ctx.save();
      ctx.transform(...transform.matrix);
      ctx.imageSmoothingEnabled = !actual && transform.scale * ratio < 1;
      if (ctx.imageSmoothingEnabled) ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0);
      ctx.restore();

      // Draw annotations in CSS pixels for legible strokes at every zoom.
      ctx.lineJoin = 'round';
      ctx.font = 'bold 12px sans-serif';
      for (const roi of rois) {
        if (!roi.points.length) continue;
        const color = roi.id === activeId ? '#ffe25a' : '#6de7ff';
        const points = roi.points.map(p => transform.screen(...p));
        outline(points, color, true);
        if (roi.name) {
          const [x, y] = points[0];
          ctx.strokeText(roi.name, x + 4, y - 6);
          ctx.fillStyle = color;
          ctx.fillText(roi.name, x + 4, y - 6);
        }
      }
      if (draft.length) {
        const points = draft.map(p => transform.screen(...p));
        outline(points, '#ff95e8', false);
        if (drawing && hover) {
          ctx.setLineDash([4, 4]);
          outline([points[points.length - 1], transform.screen(...hover), points[0]], '#ff95e8', false);
          ctx.setLineDash([]);
        }
        for (const [x, y] of points) {
          ctx.beginPath();
          ctx.arc(x, y, 3.5, 0, 2 * Math.PI);
          ctx.stroke();
          ctx.fillStyle = '#ff95e8';
          ctx.fill();
        }
      }
      if (marker) {
        // Draw a crosshair around the source pixel without covering it.
        const [x, y] = transform.screen(marker.x + 0.5, marker.y + 0.5);
        const gap = Math.max(5, transform.scale / 2 + 2);
        for (const sign of [-1, 1]) {
          outline([[x + sign * gap, y], [x + sign * (gap + 12), y]], '#ffce67', false);
          outline([[x, y + sign * gap], [x, y + sign * (gap + 12)]], '#ffce67', false);
        }
      }
    }
    function outline(points, color, closed) {
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
      if (closed) ctx.closePath();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#080b11';
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeStyle = color;
      ctx.stroke();
      ctx.strokeStyle = '#080b11';
    }

    function point(event) {
      const r = canvas.getBoundingClientRect();
      if (!frame || !r.width || !r.height) return null;
      const [x, y] = geometry(r).native(event.clientX - r.left, event.clientY - r.top);
      if (x < -1e-8 || y < -1e-8 || x > frame.width + 1e-8 || y > frame.height + 1e-8) return null;
      return [clamp(x, 0, frame.width), clamp(y, 0, frame.height)];
    }
    function updateHover(event) {
      hover = event ? point(event) : null;
      if (hover) onHover?.(Math.min(frame.width - 1, Math.floor(hover[0])), Math.min(frame.height - 1, Math.floor(hover[1])));
      else onHover?.(null, null);
      if (drawing && draft.length) invalidate();
    }
    function cursor() {
      canvas.style.cursor = drag && dragged ? 'grabbing' : drawing ? 'crosshair' : 'grab';
    }
    function down(event) {
      if (!frame || drag || event.button !== 0 || event.isPrimary === false) return;
      dragged = false;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, dx, dy };
      canvas.setPointerCapture(event.pointerId);
    }
    function move(event) {
      if (event.isPrimary === false) return;
      if (drag && drag.id === event.pointerId) {
        const x = event.clientX - drag.x, y = event.clientY - drag.y;
        if (dragged || Math.hypot(x, y) >= 4) {
          dragged = true;
          dx = drag.dx + x;
          dy = drag.dy + y;
          cursor();
          invalidate();
        }
      }
      updateHover(event);
    }
    function release(event) {
      if (!drag || drag.id !== event.pointerId) return;
      drag = null;
      cursor();
    }
    function click(event) {
      // The second click of a double click must not duplicate the last vertex.
      if (!drawing || dragged || event.detail > 1) return;
      const next = point(event);
      if (!next) return;
      draft.push(next);
      changed();
    }
    function finish(event) {
      if (drawing && !dragged && draft.length >= 3 && point(event)) onFinish?.(snapshot());
    }
    function wheel(event) {
      if (!frame || drag) return;
      event.preventDefault();
      const r = canvas.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? r.height : 1;
      // Scale the translation about the pointer, keeping its native point fixed.
      const x = event.clientX - r.left - r.width / 2, y = event.clientY - r.top - r.height / 2;
      scaleBy(Math.exp(-event.deltaY * unit * 0.0015), x, y, event);
    }
    function scaleBy(factor, x = 0, y = 0, event = null) {
      if (actual) {
        actual = false;
        const scale = geometry(canvas.getBoundingClientRect()).scale * (global.devicePixelRatio || 1);
        if (scale) zoom /= scale;
      }
      setZoom(clamp(zoom * factor, Math.min(1, zoom), Math.max(256, zoom)), x, y, event);
    }
    function setZoom(next, x = 0, y = 0, event = null) {
      dx = x + (dx - x) * next / zoom;
      dy = y + (dy - y) * next / zoom;
      zoom = next;
      updateHover(event);
      invalidate();
    }
    function changed() {
      invalidate();
      onDraft?.(snapshot());
    }
    function fit() {
      actual = false;
      zoom = 1;
      dx = dy = 0;
      updateHover(null);
      invalidate();
    }

    const events = { pointerdown: down, pointermove: move, pointerup: release,
      pointercancel: release, lostpointercapture: release, pointerleave: () => updateHover(null),
      click, dblclick: finish, wheel };
    for (const [event, listener] of Object.entries(events)) canvas.addEventListener(event, listener, { passive: false });
    const observer = global.ResizeObserver && new global.ResizeObserver(invalidate);
    observer?.observe(canvas);
    global.addEventListener('resize', invalidate);
    cursor();
    invalidate();

    return {
      setFrame(next, color = 'gray', min = 0, max = 255) {
        const reset = !next || !frame || frame.width !== next.width || frame.height !== next.height;
        dirty = dirty || reset || frame.values !== next.values || frame.rgb !== next.rgb ||
          color !== channel || low !== min || high !== max;
        frame = next;
        channel = color;
        low = min;
        high = max;
        if (!frame) source.width = source.height = 0;
        if (reset) { marker = null; turn = 0; fit(); }
        else invalidate();
      },
      setRois(items, id) { rois = items || []; activeId = id; invalidate(); },
      setDrawing(value) { drawing = !!value; cursor(); invalidate(); },
      clearDraft() { draft = []; changed(); },
      undo() { if (draft.length) { draft.pop(); changed(); } },
      fit,
      scaleBy,
      actual() {
        if (!frame || actual) return;
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const scale = geometry(rect).scale * (global.devicePixelRatio || 1);
        actual = true;
        setZoom(zoom / scale);
      },
      focusPixel(x, y) {
        if (!frame || !Number.isInteger(x) || !Number.isInteger(y) ||
            x < 0 || y < 0 || x >= frame.width || y >= frame.height) return;
        const rect = canvas.getBoundingClientRect(), dpr = global.devicePixelRatio || 1;
        const w = Math.round(rect.width * dpr), h = Math.round(rect.height * dpr);
        if (!w || !h) return;
        // Place the chosen native pixel exactly at the central backing pixel,
        // including odd image/viewport dimensions and non-integral DPR.
        marker = { x, y };
        turn = 0;
        zoom = 1;
        actual = true;
        dx = (Math.floor(w / 2) - x - (w - frame.width) / 2) * rect.width / w;
        dy = (Math.floor(h / 2) - y - (h - frame.height) / 2) * rect.height / h;
        updateHover(null);
        invalidate();
      },
      rotate(deg) { turn = ((turn + Math.round(deg / 90)) % 4 + 4) % 4; fit(); },
      destroy() {
        destroyed = true;
        if (pending !== null) global.cancelAnimationFrame(pending);
        observer?.disconnect();
        global.removeEventListener('resize', invalidate);
        for (const [event, listener] of Object.entries(events)) canvas.removeEventListener(event, listener);
        if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id);
        Object.assign(canvas.style, original);
        source.width = source.height = 0;
        frame = drag = null;
        rois = [];
        draft = [];
      }
    };
  }

  global.ImmunoCanvas = { create };
})(typeof window === 'undefined' ? globalThis : window);

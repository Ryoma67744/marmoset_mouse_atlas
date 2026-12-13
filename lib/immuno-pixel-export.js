// Pixel coordinates refer to the original TIFF, with (0,0) at the top left.
(function (g) {
  'use strict';

  async function csv(slice, { signal, onProgress } = {}) {
    signal?.throwIfAborted();
    if (typeof g.CompressionStream !== 'function')
      throw new Error('このブラウザではCSVの圧縮に対応していません。最新版のブラウザをお使いください。');
    const { n, width, height, native } = slice;
    const total = width * height;
    if (!Number.isSafeInteger(n) || n < 1 || n === 26 || n === 27 ||
        ![width, height].every(v => Number.isInteger(v) && v > 0 && v <= 16384) || total > 24000000)
      throw new Error('切片番号または原画像の寸法が不正です。');
    const [th, tph2, hoechst] = ['G', 'R', 'B'].map(key => {
      const frame = native?.frames?.[key];
      if (!(frame?.values instanceof Uint8Array) || frame.values.length !== total ||
          (frame.width != null && frame.width !== width) || (frame.height != null && frame.height !== height))
        throw new Error('免染3色の原寸画素が揃っていません。');
      return frame.values;
    });

    // Feed only one small block per pull. A full slice can exceed 500 MB as text.
    const encoder = new TextEncoder();
    const prefix = Array.from({ length: width }, (_, x) => n + ',' + x + ',');
    let i = 0, progress = 0, lastYield = Date.now();
    onProgress?.(0);
    signal?.throwIfAborted();
    const input = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('slice,x,y,TH,TPH2,Hoechst\r\n'));
      },
      async pull(controller) {
        if (Date.now() - lastYield >= 32) {
          await new Promise(resolve => setTimeout(resolve, 0));
          lastYield = Date.now();
        }
        signal?.throwIfAborted();
        let text = '';
        const end = Math.min(i + 8192, total);
        for (; i < end; i++) {
          text += prefix[i % width] + Math.floor(i / width) + ',' + th[i] + ',' + tph2[i] + ',' + hoechst[i] + '\r\n';
        }
        controller.enqueue(encoder.encode(text));
        if (i === total) controller.close();
        const percent = Math.floor(100 * i / total);
        if (percent > progress && percent < 100) {
          progress = percent;
          onProgress?.(percent);
        }
      }
    });
    const compressed = input.pipeThrough(new g.CompressionStream('gzip'), { signal });
    const response = new Response(compressed, { headers: { 'Content-Type': 'application/gzip' } });
    const blob = await response.blob().catch(error => {
      // Chromium may report a failed body read instead of the original abort.
      signal?.throwIfAborted();
      throw error;
    });
    signal?.throwIfAborted();
    onProgress?.(100);
    return blob;
  }

  g.ImmunoPixelExport = Object.freeze({ csv });
})(typeof window === 'undefined' ? globalThis : window);

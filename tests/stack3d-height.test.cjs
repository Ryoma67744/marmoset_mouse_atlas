'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startBrowserHarness } = require('./browser-harness.cjs');

test('3D height is a reversible scene-only delta, never saved as manual translation', async () => {
  const h = await startBrowserHarness();
  try {
    await h.page.goto(h.baseURL + '/__test_seed');
    for (const name of ['lib/section-display', 'lib/stack3d', 'stack3d/vendor/three-orbit.min', 'stack3d/roi', 'stack3d/height', 'stack3d/renderer']) {
      await h.page.addScriptTag({ url: h.baseURL + '/' + name + '.js' });
    }
    const actual = await h.page.evaluate(() => {
      const container = document.body.appendChild(document.createElement('div'));
      const renderer = Stack3DRenderer.createRenderer(container);
      const project = { id: 'unrelated', displayName: 'O18_Cor_003', grid: { W: 64, H: 90 } };
      const d = { id: project.id, name: project.displayName, project, zIndex: 1, sceneWidth: 9.6, sceneHeight: 13.5,
        coordinateMode: 'physical', offsetXUm: 510, offsetYUm: 200, rotationDeg: 4, W: 64, H: 90 };
      const untouched = StackHeight.lookup(d);
      window.StackHeight = { lookup: () => 1.72 };
      const snapshot = JSON.stringify(d);
      const pos = () => renderer.getStats().placements[0].position;
      renderer.setSections([d]);
      const on = pos();
      renderer.setHeightEnabled(false);
      const off = pos();
      renderer.setHeightEnabled(true);
      renderer.setHeightEnabled(true);
      renderer.setSpacing(1.4);
      const again = pos();
      renderer.setPlacement(d.id, { offsetYUm: 420 });
      const manual = pos();
      renderer.setHeightEnabled(false);
      const raw = pos();
      renderer.dispose();
      return { untouched, stable: snapshot === JSON.stringify(d), on, off, again, manual, raw };
    });
    assert.equal(actual.untouched, null);
    assert.ok(actual.stable);
    assert.deepEqual(actual.off, [0.51, -0.2, 0]);
    assert.deepEqual(actual.on, [0.51, 1.52, 0]);
    assert.deepEqual(actual.again, actual.on);
    assert.ok(Math.abs(actual.manual[1] - 1.3) < 1e-9);
    assert.equal(actual.raw[1], -0.42);
  } finally { await h.close(); }
});

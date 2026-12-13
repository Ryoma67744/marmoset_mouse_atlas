'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { indices, validate } = require('../comparison/roi-polygon.js');

// Five-by-five native ST lattice. The origin is deliberately not (0, 0).
const section = {
  x: Array.from({ length: 25 }, (_, i) => 35 + i % 5),
  y: Array.from({ length: 25 }, (_, i) => 98 + Math.floor(i / 5))
};
const region = (id, points) => ({ id, name: 'ST ' + id, points });
const a = region('a', [[35, 98], [37, 98], [37, 100], [35, 100]]);
const b = region('b', [[36, 99], [36, 101], [38, 101], [38, 99]]);

test('native bin centers on horizontal, vertical and diagonal edges and vertices are included once', () => {
  const tri = region('t', [[35, 98], [37, 100], [35, 100]]);
  assert.deepEqual(indices(section, [tri], ['t']), [0, 5, 6, 10, 11, 12]);
  assert.deepEqual(indices(section, [a, b], ['a', 'b', 'a']), [0, 1, 2, 5, 6, 7, 8, 10, 11, 12, 13, 16, 17, 18]);
  assert.deepEqual(indices(section, [b, a], ['b']), [6, 7, 8, 11, 12, 13, 16, 17, 18]);
  assert.deepEqual(indices(section, [a], []), []);
  assert.throws(() => indices(section, [a], ['not-here']), /見つかりません/);
});

test('concave polygon selection is invariant under reversal, serialization and display transforms', () => {
  const notch = region('n', [[35, 98], [38, 98], [38, 99], [36, 99], [36, 101], [35, 101]]);
  const result = [0, 1, 2, 3, 5, 6, 7, 8, 10, 11, 15, 16];
  assert.deepEqual(indices(section, [notch], ['n']), result);
  const copy = JSON.parse(JSON.stringify(notch));
  copy.points.reverse();
  assert.deepEqual(indices({ ...section, scale: 12, bounds: [35, 39, 98, 102] }, [copy], ['n']), result);
  const empty = region('e', [[35.1, 98.2], [35.8, 98.2], [35.8, 98.9]]);
  assert.deepEqual(indices(section, [empty], ['e']), []);
});

test('invalid or unsafe imported polygons fail before selection', () => {
  for (const points of [
    null, [], [[35, 98], [36, 100]], [[35, 98], [36, 99], [37, 100]],
    [[35, 98], [37, 100], [35, 100], [39, 98]],
    [[35, 98], [39, 98], [36, 98], [35, 100]],
    [[35, 98], [39, 98], [36, 100], [36, 98], [35, 100]],
    [[35, 98], [37, 99], [37, 99], [35, 100]],
    [[35, 98], [40, 99], [38, 100]], [[35, 98], [36, NaN], [38, 100]],
    [[35, 98], ['36', 99], [38, 100]], Array.from({ length: 513 }, () => [37, 100])
  ]) assert.throws(() => validate(section, [region('bad', points)]));
  assert.throws(() => validate(section, [a, a]));
  assert.throws(() => validate(section, [{ ...a, name: '  ' }]));
  assert.throws(() => validate(section, [{ ...a, id: 'a#' }]));
  assert.throws(() => validate(section, { a }));
  assert.equal(validate(section, [a, b]), true);
});

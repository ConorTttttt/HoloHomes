import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluatePhotoGuidance } from './photoGuidance';

test('evaluatePhotoGuidance emits helpful non-blocking tips and visible-privacy reminder', () => {
  const tips = evaluatePhotoGuidance([
    { is_cover: true, category: 'Living room', width: 640, height: 960 },
  ]);

  const ids = new Set(tips.map((t) => t.id));
  assert.equal(ids.has('add-exterior'), true);
  assert.equal(ids.has('add-sleeping'), true);
  assert.equal(ids.has('add-bathroom-kitchen'), true);
  assert.equal(ids.has('landscape-cover'), true);
  assert.equal(ids.has('low-res'), false); // max(640, 960) >= 800
  assert.equal(ids.has('visible-privacy'), true);

  const lowResTips = evaluatePhotoGuidance([
    { is_cover: true, category: 'Exterior', width: 640, height: 480 },
    { is_cover: false, category: 'Bedroom', width: 1200, height: 900 },
    { is_cover: false, category: 'Bathroom', width: 1200, height: 900 },
    { is_cover: false, category: 'Kitchen', width: 1200, height: 900 },
  ]);
  assert.deepEqual(
    lowResTips.map((t) => t.id),
    ['low-res', 'visible-privacy'],
  );
});

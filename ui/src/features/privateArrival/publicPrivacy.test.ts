import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PUBLIC_PRIVACY_LEVELS,
  detectRuralLocation,
  effectivePublicSearchRadiusKm,
  formatApproximateDistance,
  formatPublicAreaLabel,
  getPublicPrivacyLevel,
  hasPreciseLocationWarning,
} from './publicPrivacy';

test('PUBLIC_PRIVACY_LEVELS exposes supported resolutions 7, 6, and 5 with accessible labels', () => {
  assert.deepEqual(
    PUBLIC_PRIVACY_LEVELS.map((l) => l.resolution),
    [7, 6, 5],
  );
  assert.equal(getPublicPrivacyLevel(7).label, 'Neighbourhood — approximately 5 km²');
  assert.equal(getPublicPrivacyLevel(6).label, 'Wider local area — approximately 36 km²');
  assert.equal(getPublicPrivacyLevel(5).label, 'Regional area — approximately 250 km²');
});

test('detectRuralLocation flags villages, hamlets, and isolated dwellings', () => {
  const urban = detectRuralLocation({ neighbourhood: 'Alfama', city: 'Lisbon', country: 'Portugal' }, 'house');
  assert.equal(urban.isRural, false);
  assert.equal(urban.recommendedResolution, 7);

  const village = detectRuralLocation({ city: 'St Ives', region: 'Cornwall', country: 'United Kingdom' }, 'village');
  assert.equal(village.isRural, true);
  assert.equal(village.recommendedResolution, 6);

  const hamlet = detectRuralLocation({ region: 'Highlands', country: 'United Kingdom' }, 'isolated_dwelling');
  assert.equal(hamlet.isRural, true);
  assert.equal(hamlet.recommendedResolution, 5);
});

test('formatPublicAreaLabel strips street names, house numbers, and postcodes and scales with resolution', () => {
  const addr = {
    neighbourhood: 'Gion',
    city: 'Kyoto',
    region: 'Kyoto Prefecture',
    country: 'Japan',
  };
  assert.equal(formatPublicAreaLabel(addr, 'Hanamikoji-dori, Gion, Kyoto, Japan', 7), 'Gion, Kyoto, Japan');
  assert.equal(formatPublicAreaLabel(addr, 'Gion, Kyoto, Japan', 6), 'Kyoto, Japan');
  assert.equal(formatPublicAreaLabel(addr, 'Gion, Kyoto, Japan', 5), 'Kyoto Prefecture, Japan');

  const dirtyFallback = formatPublicAreaLabel(null, '12 Leighton Road, NW5 2QE, Camden, London, United Kingdom', 7);
  assert.ok(!dirtyFallback.includes('Leighton'));
  assert.ok(!dirtyFallback.includes('NW5'));
  assert.equal(dirtyFallback, 'Camden, London, United Kingdom');

  // Sparse hamlet does not emit hyper-local hamlet name even at resolution 7
  const hamlet = formatPublicAreaLabel(
    { neighbourhood: 'Upper Croft Hamlet', city: 'Ullapool', region: 'Highlands', country: 'United Kingdom' },
    'Upper Croft Hamlet, Ullapool, United Kingdom',
    7,
    'hamlet',
  );
  assert.equal(hamlet, 'Ullapool, United Kingdom');
});

test('hasPreciseLocationWarning flags postcodes and numbered street addresses', () => {
  assert.ok(hasPreciseLocationWarning('Flat near NW5 2QE'));
  assert.ok(hasPreciseLocationWarning('Meet at 12 Leighton Road'));
  assert.equal(hasPreciseLocationWarning('Quiet sunlit loft near the river'), null);
});

test('approximate distance and small search radius padding behave as documented', () => {
  assert.equal(formatApproximateDistance(0.4), 'about < 1 km');
  assert.equal(formatApproximateDistance(3.24), 'about 3.2 km');
  assert.equal(effectivePublicSearchRadiusKm(2), 3.5);
  assert.equal(effectivePublicSearchRadiusKm(15), 15);
});

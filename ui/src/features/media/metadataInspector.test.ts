import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyOrientationDimensions,
  computeTargetDimensions,
  detectImageFormat,
  filenameLooksIdentifying,
  inspectImageMetadata,
  sanitizeDefaultCaption,
  stripJpegMetadataBytes,
  stripPngMetadataBytes,
  verifyCleanImageBytes,
} from './metadataInspector';
import {
  buildHeicHeaderFixture,
  buildJpegWithAllSensitiveMetadata,
  buildPngWithSensitiveMetadata,
} from './testFixtures';

test('inspects and completely strips GPS, EXIF, XMP, IPTC, comments, timestamps & embedded thumbnail from JPEG', () => {
  const dirtyJpeg = buildJpegWithAllSensitiveMetadata(6, 3000, 2000);
  const before = inspectImageMetadata(dirtyJpeg, 'image/jpeg', '42-fictional-oak-road-nw5-2xx.jpg');

  assert.equal(before.format, 'jpeg');
  assert.equal(before.orientation, 6);
  assert.equal(before.hasExif, true);
  assert.equal(before.hasGps, true);
  assert.equal(before.hasXmp, true);
  assert.equal(before.hasIptc, true);
  assert.equal(before.hasComments, true);
  assert.equal(before.hasEmbeddedThumbnail, true);
  assert.equal(before.hasDeviceInfo, true);
  assert.equal(before.hasTimestamp, true);

  const stripped = stripJpegMetadataBytes(dirtyJpeg);
  const cleanCheck = verifyCleanImageBytes(stripped);
  assert.equal(cleanCheck.clean, true, cleanCheck.violations.join('; '));

  const decodedText = new TextDecoder().decode(stripped);
  assert.equal(decodedText.includes('Fictional Oak Road'), false);
  assert.equal(decodedText.includes('998877'), false);
  assert.equal(decodedText.includes('51.5007'), false);

  const after = inspectImageMetadata(stripped);
  assert.equal(after.width, 3000);
  assert.equal(after.height, 2000);
  assert.equal(after.orientation, 1);
});

test('inspects and strips eXIf, tEXt, iTXt XMP, and tIME chunks from PNG', () => {
  const dirtyPng = buildPngWithSensitiveMetadata(1400, 1050);
  const before = inspectImageMetadata(dirtyPng, 'image/png');
  assert.equal(before.format, 'png');
  assert.equal(before.hasExif, true);
  assert.equal(before.hasXmp, true);
  assert.equal(before.hasTimestamp, true);
  assert.equal(before.hasPngMetadata, true);

  const stripped = stripPngMetadataBytes(dirtyPng);
  const clean = verifyCleanImageBytes(stripped);
  assert.equal(clean.clean, true, clean.violations.join('; '));
  const after = inspectImageMetadata(stripped);
  assert.equal(after.width, 1400);
  assert.equal(after.height, 1050);
});

test('detects unsupported HEIC, SVG, and invalid files accurately', () => {
  const heic = buildHeicHeaderFixture();
  assert.equal(detectImageFormat(heic, 'image/heic', 'IMG_1024.HEIC'), 'heic');

  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
  assert.equal(detectImageFormat(svg, 'image/svg+xml', 'diagram.svg'), 'svg');

  const junk = new Uint8Array([0, 1, 2, 3, 4, 5, 6]);
  assert.equal(detectImageFormat(junk, 'image/jpeg', 'corrupt.jpg'), 'unknown');
});

test('preserves visual dimensions for EXIF orientations 5-8 and resizes without upscaling or cropping', () => {
  const rotated = applyOrientationDimensions(3000, 2000, 6);
  assert.deepEqual(rotated, { width: 2000, height: 3000 });

  assert.deepEqual(computeTargetDimensions(4000, 3000, 2400), { width: 2400, height: 1800 });
  assert.deepEqual(computeTargetDimensions(2400, 1800, 960), { width: 960, height: 720 });
  assert.deepEqual(computeTargetDimensions(2400, 1800, 480), { width: 480, height: 360 });

  // Never upscales small images
  assert.deepEqual(computeTargetDimensions(640, 480, 1600), { width: 640, height: 480 });
  assert.deepEqual(computeTargetDimensions(320, 240, 480), { width: 320, height: 240 });
});

test('never populates default captions from filenames containing fictional addresses', () => {
  assert.equal(filenameLooksIdentifying('42-fictional-oak-road-nw5-2xx.jpg'), true);
  assert.equal(sanitizeDefaultCaption(), '');
});

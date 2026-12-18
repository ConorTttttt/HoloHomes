import type { ProcessedPhotoResult } from './types';

function be16(v: number): number[] {
  return [(v >> 8) & 0xff, v & 0xff];
}

function be32(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function asciiBytes(text: string): number[] {
  return Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
}

/**
 * Builds a minimal valid-header TIFF/EXIF payload with Orientation, Make/Owner/Serial,
 * DateTimeOriginal, GPS IFD, and IFD1 embedded thumbnail pointer.
 */
function buildExifTiffBytes(orientation = 6): Uint8Array {
  // Little-endian TIFF: header (8) + IFD0 (6 entries: 2 + 6*12 + 4 = 78 bytes -> ends @ 86)
  // ExifIFD at 86 (3 entries: 2 + 36 + 4 = 42 bytes -> ends @ 128)
  // GPSIFD at 128 (2 entries: 2 + 24 + 4 = 30 bytes -> ends @ 158)
  // IFD1 at 158 (1 entry: 2 + 12 + 4 = 18 bytes -> ends @ 176)
  const buf = new Uint8Array(192);
  const le16 = (off: number, val: number) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >> 8) & 0xff;
  };
  const le32 = (off: number, val: number) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >> 8) & 0xff;
    buf[off + 2] = (val >> 16) & 0xff;
    buf[off + 3] = (val >> 24) & 0xff;
  };
  const writeEntry = (off: number, tag: number, type: number, count: number, value: number) => {
    le16(off, tag);
    le16(off + 2, type);
    le32(off + 4, count);
    le32(off + 8, value);
  };

  // TIFF header 'II' + 42 + IFD0@8
  buf[0] = 0x49;
  buf[1] = 0x49;
  le16(2, 42);
  le32(4, 8);

  // IFD0 at 8 (6 entries)
  le16(8, 6);
  writeEntry(10, 0x010f, 2, 4, 176); // Make
  writeEntry(22, 0x0112, 3, 1, orientation); // Orientation
  writeEntry(34, 0x0132, 2, 4, 180); // DateTime
  writeEntry(46, 0xa430, 2, 4, 184); // CameraOwnerName
  writeEntry(58, 0x8769, 4, 1, 86); // ExifIFDPointer
  writeEntry(70, 0x8825, 4, 1, 128); // GPSInfoIFDPointer
  le32(82, 158); // next IFD -> IFD1

  // ExifIFD at 86 (2 entries)
  le16(86, 2);
  writeEntry(88, 0x9003, 2, 4, 180); // DateTimeOriginal
  writeEntry(100, 0xa431, 2, 4, 188); // BodySerialNumber
  le32(112, 0);

  // GPSIFD at 128 (2 entries)
  le16(128, 2);
  writeEntry(130, 0x0001, 2, 2, 0x4e); // 'N'
  writeEntry(142, 0x0003, 2, 2, 0x57); // 'W'
  le32(154, 0);

  // IFD1 at 158 (1 entry: embedded thumbnail offset)
  le16(158, 1);
  writeEntry(160, 0x0201, 4, 1, 176);
  le32(172, 0);

  return buf;
}

/**
 * Builds a JPEG binary stream containing EXIF (GPS, Orientation, Owner, Serial, DateTime, Thumbnail),
 * XMP, IPTC, COM comment, SOF0 dimensions (1600x1200), and SOS scan payload.
 */
export function buildJpegWithAllSensitiveMetadata(orientation = 6, w = 1600, h = 1200): Uint8Array {
  const exifData = [
    ...asciiBytes('Exif\0\0'),
    ...Array.from(buildExifTiffBytes(orientation)),
  ];
  const xmpData = [
    ...asciiBytes('http://ns.adobe.com/xap/1.0/\0'),
    ...asciiBytes('<x:xmpmeta><rdf:RDF gps="51.5007,-0.1246"/></x:xmpmeta>'),
  ];
  const iptcData = [
    ...asciiBytes('Photoshop 3.0\0'),
    ...asciiBytes('42 Fictional Oak Road NW5 2XX'),
  ];
  const commentData = asciiBytes('Photographer: Fiction Camera Serial 998877');
  const sof0Data = [8, ...be16(h), ...be16(w), 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0];

  const out: number[] = [
    0xff, 0xd8, // SOI
    0xff, 0xe1, ...be16(exifData.length + 2), ...exifData,
    0xff, 0xe1, ...be16(xmpData.length + 2), ...xmpData,
    0xff, 0xed, ...be16(iptcData.length + 2), ...iptcData,
    0xff, 0xfe, ...be16(commentData.length + 2), ...commentData,
    0xff, 0xc0, ...be16(sof0Data.length + 2), ...sof0Data,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0xaa, 0xbb, 0xcc,
    0xff, 0xd9, // EOI
  ];
  return new Uint8Array(out);
}

/**
 * Builds a PNG stream containing IHDR (1200x900) plus eXIf, tEXt, iTXt (XMP), tIME, IDAT, IEND.
 */
export function buildPngWithSensitiveMetadata(w = 1200, h = 900): Uint8Array {
  const chunk = (type: string, data: number[]) => [
    ...be32(data.length),
    ...asciiBytes(type),
    ...data,
    ...be32(0), // dummy CRC for structural metadata tests
  ];
  const ihdr = [...be32(w), ...be32(h), 8, 2, 0, 0, 0];
  const xmp = asciiBytes('XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta author="Test"/>');
  const text = asciiBytes('Comment\u0000' + '12 Fictional Street, London');
  const time = [0x07, 0xea, 12, 18, 12, 0, 0];
  const exif = Array.from(buildExifTiffBytes(1));

  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', ihdr),
    ...chunk('eXIf', exif),
    ...chunk('tEXt', text),
    ...chunk('iTXt', xmp),
    ...chunk('tIME', time),
    ...chunk('IDAT', [1, 2, 3, 4]),
    ...chunk('IEND', []),
  ]);
}

export function buildHeicHeaderFixture(): Uint8Array {
  return new Uint8Array([
    ...be32(24),
    ...asciiBytes('ftypheic'),
    ...asciiBytes('mif1heic'),
    0x00, 0x00, 0x00, 0x00,
  ]);
}

export function buildMockProcessedResult(hashSuffix = 'abc123', w = 1600, h = 1200): ProcessedPhotoResult {
  const makeBytes = (tag: string, size = 16) => {
    const b = new Uint8Array(size);
    b[0] = 0x52;
    b[1] = 0x49;
    b[2] = 0x46;
    b[3] = 0x46;
    for (let i = 4; i < size; i++) b[i] = (tag.charCodeAt(i % tag.length) + i) & 0xff;
    return b;
  };
  const hash = `sha256_${hashSuffix.padEnd(20, '0')}`;
  return {
    contentHash: hash,
    mimeType: 'image/webp',
    originalSizeBytes: 2_400_000,
    originalWidth: w,
    originalHeight: h,
    width: w,
    height: h,
    orientationApplied: 1,
    inspectionBefore: {
      format: 'jpeg',
      width: w,
      height: h,
      orientation: 6,
      hasExif: true,
      hasGps: true,
      hasXmp: true,
      hasIptc: true,
      hasComments: false,
      hasEmbeddedThumbnail: true,
      hasDeviceInfo: true,
      hasTimestamp: true,
      hasPngMetadata: false,
      hasWebpMetadata: false,
      removedMarkers: ['EXIF', 'GPS', 'XMP', 'IPTC'],
    },
    inspectionAfter: { clean: true, violations: [] },
    variants: {
      fullscreen: {
        variant: 'fullscreen',
        mimeType: 'image/webp',
        width: w,
        height: h,
        bytes: makeBytes('full', 120_000),
        sizeBytes: 120_000,
        contentHash: hash,
      },
      gallery: {
        variant: 'gallery',
        mimeType: 'image/webp',
        width: Math.min(w, 1600),
        height: Math.min(h, 1200),
        bytes: makeBytes('gal', 80_000),
        sizeBytes: 80_000,
        contentHash: `${hash}_gal`,
      },
      card: {
        variant: 'card',
        mimeType: 'image/webp',
        width: Math.min(w, 960),
        height: Math.min(h, 720),
        bytes: makeBytes('card', 40_000),
        sizeBytes: 40_000,
        contentHash: `${hash}_card`,
      },
      thumbnail: {
        variant: 'thumbnail',
        mimeType: 'image/webp',
        width: Math.min(w, 480),
        height: Math.min(h, 360),
        bytes: makeBytes('thumb', 15_000),
        sizeBytes: 15_000,
        contentHash: `${hash}_thumb`,
      },
    },
    processingMs: 42,
  };
}

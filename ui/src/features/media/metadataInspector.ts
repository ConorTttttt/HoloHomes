import type { ExifOrientation, ImageFormat, MetadataInspectionReport } from './types';

function readUint16(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  if (offset + 2 > bytes.length) return 0;
  return littleEndian
    ? bytes[offset]! | (bytes[offset + 1]! << 8)
    : (bytes[offset]! << 8) | bytes[offset + 1]!;
}

function readUint32(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  if (offset + 4 > bytes.length) return 0;
  if (littleEndian) {
    return (
      (bytes[offset]! |
        (bytes[offset + 1]! << 8) |
        (bytes[offset + 2]! << 16) |
        (bytes[offset + 3]! << 24)) >>>
      0
    );
  }
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function asciiAt(bytes: Uint8Array, start: number, len: number): string {
  if (start < 0 || start + len > bytes.length) return '';
  let out = '';
  for (let i = start; i < start + len; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

export function detectImageFormat(
  bytes: Uint8Array,
  mimeType = '',
  fileName = '',
): ImageFormat {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    bytes.length >= 12 &&
    asciiAt(bytes, 0, 4) === 'RIFF' &&
    asciiAt(bytes, 8, 4) === 'WEBP'
  ) {
    return 'webp';
  }
  if (bytes.length >= 12 && asciiAt(bytes, 4, 4) === 'ftyp') {
    const brand = asciiAt(bytes, 8, 4).toLowerCase();
    if (
      brand === 'heic' ||
      brand === 'heix' ||
      brand === 'hevc' ||
      brand === 'hevx' ||
      brand === 'mif1' ||
      brand === 'msf1' ||
      brand === 'avif'
    ) {
      if (brand !== 'avif') return 'heic';
    }
  }
  const headText = asciiAt(bytes, 0, Math.min(256, bytes.length)).trimStart().toLowerCase();
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return 'svg';
  }
  const lowerMime = mimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();
  if (
    lowerMime.includes('heic') ||
    lowerMime.includes('heif') ||
    lowerName.endsWith('.heic') ||
    lowerName.endsWith('.heif')
  ) {
    return 'heic';
  }
  if (lowerMime.includes('svg') || lowerName.endsWith('.svg')) {
    return 'svg';
  }
  return 'unknown';
}

function emptyReport(format: ImageFormat): MetadataInspectionReport {
  return {
    format,
    width: null,
    height: null,
    orientation: 1,
    hasExif: false,
    hasGps: false,
    hasXmp: false,
    hasIptc: false,
    hasComments: false,
    hasEmbeddedThumbnail: false,
    hasDeviceInfo: false,
    hasTimestamp: false,
    hasPngMetadata: false,
    hasWebpMetadata: false,
    removedMarkers: [],
  };
}

function parseTiffExif(tiff: Uint8Array, report: MetadataInspectionReport): void {
  if (tiff.length < 8) return;
  const endianStr = asciiAt(tiff, 0, 2);
  if (endianStr !== 'II' && endianStr !== 'MM') return;
  const le = endianStr === 'II';
  if (readUint16(tiff, 2, le) !== 42) return;
  const ifd0Offset = readUint32(tiff, 4, le);
  if (ifd0Offset + 2 > tiff.length) return;

  const visited = new Set<number>();
  const scanIfd = (offset: number, kind: 'ifd0' | 'exif' | 'gps' | 'ifd1') => {
    if (offset <= 0 || offset + 2 > tiff.length || visited.has(offset)) return;
    visited.add(offset);
    const count = readUint16(tiff, offset, le);
    const maxEntries = Math.min(count, Math.floor((tiff.length - offset - 2) / 12));
    for (let i = 0; i < maxEntries; i++) {
      const entryOff = offset + 2 + i * 12;
      const tag = readUint16(tiff, entryOff, le);
      const valueOrOffset = readUint32(tiff, entryOff + 8, le);

      if (kind === 'ifd0') {
        if (tag === 0x0112) {
          const val = readUint16(tiff, entryOff + 8, le);
          if (val >= 1 && val <= 8) {
            report.orientation = val as ExifOrientation;
          }
        } else if (tag === 0x010f || tag === 0x0110 || tag === 0x0131) {
          report.hasDeviceInfo = true;
        } else if (tag === 0x013b || tag === 0xa430) {
          report.hasDeviceInfo = true;
        } else if (tag === 0x0132) {
          report.hasTimestamp = true;
        } else if (tag === 0x8769) {
          scanIfd(valueOrOffset, 'exif');
        } else if (tag === 0x8825) {
          report.hasGps = true;
          scanIfd(valueOrOffset, 'gps');
        }
      } else if (kind === 'exif') {
        if (tag === 0x9003 || tag === 0x9004) {
          report.hasTimestamp = true;
        } else if (tag === 0xa430 || tag === 0xa431 || tag === 0xa432 || tag === 0xa434) {
          report.hasDeviceInfo = true;
        }
      } else if (kind === 'ifd1') {
        if (tag === 0x0201 || tag === 0x0202) {
          report.hasEmbeddedThumbnail = true;
        }
      }
    }

    const nextIfdPos = offset + 2 + maxEntries * 12;
    if (kind === 'ifd0' && nextIfdPos + 4 <= tiff.length) {
      const ifd1Offset = readUint32(tiff, nextIfdPos, le);
      if (ifd1Offset > 0 && ifd1Offset < tiff.length) {
        report.hasEmbeddedThumbnail = true;
        scanIfd(ifd1Offset, 'ifd1');
      }
    }
  };

  scanIfd(ifd0Offset, 'ifd0');
}

export function inspectImageMetadata(bytes: Uint8Array, mimeType = '', fileName = ''): MetadataInspectionReport {
  const format = detectImageFormat(bytes, mimeType, fileName);
  const report = emptyReport(format);
  const markers = new Set<string>();

  if (format === 'jpeg') {
    let pos = 2;
    while (pos + 4 <= bytes.length) {
      if (bytes[pos] !== 0xff) break;
      const marker = bytes[pos + 1]!;
      if (marker === 0xda || marker === 0xd9) break; // SOS or EOI
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
        pos += 2;
        continue;
      }
      const len = readUint16(bytes, pos + 2, false);
      if (len < 2 || pos + 2 + len > bytes.length) break;
      const segStart = pos + 4;
      const segDataLen = len - 2;

      // SOF0..SOF3, SOF5..SOF15 (frame dimensions)
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb)) {
        if (segDataLen >= 5) {
          report.height = readUint16(bytes, segStart + 1, false);
          report.width = readUint16(bytes, segStart + 3, false);
        }
      } else if (marker === 0xe1) {
        const header = asciiAt(bytes, segStart, Math.min(32, segDataLen));
        if (header.startsWith('Exif\0\0')) {
          report.hasExif = true;
          markers.add('EXIF');
          parseTiffExif(bytes.subarray(segStart + 6, segStart + segDataLen), report);
        } else if (header.startsWith('http://ns.adobe.com/xap/')) {
          report.hasXmp = true;
          markers.add('XMP');
        }
      } else if (marker === 0xed) {
        const header = asciiAt(bytes, segStart, Math.min(20, segDataLen));
        if (header.startsWith('Photoshop') || segDataLen > 0) {
          report.hasIptc = true;
          markers.add('IPTC');
        }
      } else if (marker === 0xfe) {
        report.hasComments = true;
        markers.add('COM');
      } else if (marker >= 0xe2 && marker <= 0xef && marker !== 0xe2) {
        // Non-ICC APP segments often carry Adobe/Ducky/vendor blobs
        markers.add(`APP${marker - 0xe0}`);
      }

      pos += 2 + len;
    }
  } else if (format === 'png') {
    let pos = 8;
    while (pos + 12 <= bytes.length) {
      const len = readUint32(bytes, pos, false);
      const chunkType = asciiAt(bytes, pos + 4, 4);
      const dataStart = pos + 8;
      if (dataStart + len + 4 > bytes.length) break;

      if (chunkType === 'IHDR' && len >= 8) {
        report.width = readUint32(bytes, dataStart, false);
        report.height = readUint32(bytes, dataStart + 4, false);
      } else if (chunkType === 'eXIf') {
        report.hasExif = true;
        report.hasPngMetadata = true;
        markers.add('PNG:eXIf');
        parseTiffExif(bytes.subarray(dataStart, dataStart + len), report);
      } else if (chunkType === 'tEXt' || chunkType === 'zTXt' || chunkType === 'iTXt') {
        report.hasPngMetadata = true;
        report.hasComments = true;
        markers.add(`PNG:${chunkType}`);
        const textPreview = asciiAt(bytes, dataStart, Math.min(64, len));
        if (textPreview.includes('com.adobe.xmp')) {
          report.hasXmp = true;
        }
      } else if (chunkType === 'tIME') {
        report.hasPngMetadata = true;
        report.hasTimestamp = true;
        markers.add('PNG:tIME');
      } else if (chunkType === 'IEND') {
        break;
      }

      pos += 12 + len;
    }
  } else if (format === 'webp') {
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const chunkId = asciiAt(bytes, pos, 4);
      const chunkSize = readUint32(bytes, pos + 4, true);
      const dataStart = pos + 8;
      if (chunkId === 'VP8X' && chunkSize >= 10 && dataStart + 10 <= bytes.length) {
        const wMinus1 =
          bytes[dataStart + 4]! | (bytes[dataStart + 5]! << 8) | (bytes[dataStart + 6]! << 16);
        const hMinus1 =
          bytes[dataStart + 7]! | (bytes[dataStart + 8]! << 8) | (bytes[dataStart + 9]! << 16);
        report.width = wMinus1 + 1;
        report.height = hMinus1 + 1;
      } else if (chunkId === 'EXIF') {
        report.hasExif = true;
        report.hasWebpMetadata = true;
        markers.add('WEBP:EXIF');
        const tiffStart =
          asciiAt(bytes, dataStart, 6) === 'Exif\0\0' ? dataStart + 6 : dataStart;
        if (tiffStart < bytes.length) {
          parseTiffExif(bytes.subarray(tiffStart, Math.min(bytes.length, dataStart + chunkSize)), report);
        }
      } else if (chunkId === 'XMP ') {
        report.hasXmp = true;
        report.hasWebpMetadata = true;
        markers.add('WEBP:XMP');
      }
      const padded = chunkSize + (chunkSize & 1);
      if (padded === 0 || dataStart + padded > bytes.length) break;
      pos = dataStart + padded;
    }
  }

  if (report.hasGps) markers.add('GPS');
  if (report.hasDeviceInfo) markers.add('Device/Owner');
  if (report.hasTimestamp) markers.add('Timestamp');
  if (report.hasEmbeddedThumbnail) markers.add('EmbeddedThumbnail');
  if (report.orientation !== 1) markers.add(`Orientation=${report.orientation}`);
  report.removedMarkers = Array.from(markers);
  return report;
}

/**
 * Strips APP1 (EXIF & XMP), APP13 (IPTC/Photoshop), non-ICC APPn segments, and COM segments
 * from a JPEG byte stream while preserving SOI, SOF, DQT, DHT, ICC APP2, and entropy scan data.
 */
export function stripJpegMetadataBytes(bytes: Uint8Array): Uint8Array {
  if (detectImageFormat(bytes) !== 'jpeg') return bytes;
  const chunks: Uint8Array[] = [bytes.subarray(0, 2)]; // SOI
  let pos = 2;

  while (pos + 2 <= bytes.length) {
    if (bytes[pos] !== 0xff) {
      chunks.push(bytes.subarray(pos));
      break;
    }
    const marker = bytes[pos + 1]!;
    if (marker === 0xda) {
      // SOS and rest of scan data through EOI
      chunks.push(bytes.subarray(pos));
      break;
    }
    if (marker === 0xd9) {
      chunks.push(bytes.subarray(pos, pos + 2));
      break;
    }
    if (pos + 4 > bytes.length) break;
    const len = readUint16(bytes, pos + 2, false);
    const totalLen = 2 + len;
    if (len < 2 || pos + totalLen > bytes.length) {
      chunks.push(bytes.subarray(pos));
      break;
    }

    const dropMarker =
      marker === 0xe1 || // EXIF / XMP
      marker === 0xed || // IPTC / Photoshop
      marker === 0xfe || // COM comment
      (marker >= 0xe3 && marker <= 0xef); // Adobe/proprietary APPn

    if (!dropMarker) {
      chunks.push(bytes.subarray(pos, pos + totalLen));
    }
    pos += totalLen;
  }

  const outLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(outLen);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

/**
 * Strips ancillary metadata chunks (`eXIf`, `tEXt`, `zTXt`, `iTXt`, `tIME`) from a PNG byte stream.
 */
export function stripPngMetadataBytes(bytes: Uint8Array): Uint8Array {
  if (detectImageFormat(bytes) !== 'png') return bytes;
  const chunks: Uint8Array[] = [bytes.subarray(0, 8)]; // PNG signature
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len = readUint32(bytes, pos, false);
    const chunkType = asciiAt(bytes, pos + 4, 4);
    const totalLen = 12 + len;
    if (pos + totalLen > bytes.length) break;

    const dropChunk =
      chunkType === 'eXIf' ||
      chunkType === 'tEXt' ||
      chunkType === 'zTXt' ||
      chunkType === 'iTXt' ||
      chunkType === 'tIME';

    if (!dropChunk) {
      chunks.push(bytes.subarray(pos, pos + totalLen));
    }
    pos += totalLen;
    if (chunkType === 'IEND') break;
  }

  const outLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(outLen);
  let cursor = 0;
  for (const c of chunks) {
    out.set(c, cursor);
    cursor += c.length;
  }
  return out;
}

/**
 * Verifies encoded output contains zero EXIF, GPS, XMP, IPTC, timestamps,
 * embedded thumbnails, comments, or ancillary metadata chunks.
 */
export function verifyCleanImageBytes(bytes: Uint8Array): { clean: boolean; violations: string[] } {
  const report = inspectImageMetadata(bytes);
  const violations: string[] = [];
  if (report.hasExif) violations.push('EXIF segment present');
  if (report.hasGps) violations.push('GPS metadata present');
  if (report.hasXmp) violations.push('XMP metadata present');
  if (report.hasIptc) violations.push('IPTC metadata present');
  if (report.hasComments) violations.push('Comment segment present');
  if (report.hasEmbeddedThumbnail) violations.push('Embedded EXIF thumbnail present');
  if (report.hasDeviceInfo) violations.push('Camera/owner metadata present');
  if (report.hasTimestamp) violations.push('Original timestamp metadata present');
  if (report.hasPngMetadata) violations.push('PNG metadata chunk present');
  if (report.hasWebpMetadata) violations.push('WebP metadata chunk present');
  if (report.orientation !== 1) violations.push('Residual non-1 EXIF orientation flag');
  return { clean: violations.length === 0, violations };
}

export function applyOrientationDimensions(
  width: number,
  height: number,
  orientation: ExifOrientation,
): { width: number; height: number } {
  if (orientation >= 5 && orientation <= 8) {
    return { width: height, height: width };
  }
  return { width, height };
}

/**
 * Computes aspect-ratio-preserving target dimensions capped at `maxLongEdge` without upscaling.
 */
export function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  maxLongEdge: number,
): { width: number; height: number } {
  if (srcWidth <= 0 || srcHeight <= 0 || maxLongEdge <= 0) {
    return { width: Math.max(1, srcWidth), height: Math.max(1, srcHeight) };
  }
  const longEdge = Math.max(srcWidth, srcHeight);
  if (longEdge <= maxLongEdge) {
    return { width: Math.round(srcWidth), height: Math.round(srcHeight) };
  }
  const scale = maxLongEdge / longEdge;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

/**
 * Public captions MUST NEVER be populated from original upload filenames, which frequently contain
 * property street addresses, postcodes, camera timestamps, or personal names.
 */
export function sanitizeDefaultCaption(): string {
  return '';
}

export function filenameLooksIdentifying(fileName: string): boolean {
  const base = fileName.replace(/\.[^.]+$/, '');
  return (
    /\d/.test(base) ||
    /\b(img|dsc|pxl|photo|dcim|street|road|lane|ave|avenue|close|flat|apt|unit|postcode)\b/i.test(
      base,
    )
  );
}

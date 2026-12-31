/**
 * Photos live on the DHT as small JPEGs. Redrawing each one here shrinks it to fit and drops
 * everything but the pixels, including the GPS position phones record in every picture, which
 * would otherwise publish exactly where the home is. Validation refuses photos with metadata.
 */

// Keep in step with dnas/rentals/zomes/integrity/rentals/src/photo.rs.
export const MAX_PHOTOS = 10;
const MAX_PHOTO_BYTES = 400 * 1024;

const TARGET_SIDE_PIXELS = 1280;

export async function preparePhoto(file: File): Promise<Uint8Array> {
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file);
  } catch {
    throw new Error(`${file.name} is not an image this app can read`);
  }
  try {
    for (const side of [TARGET_SIDE_PIXELS, 960, 640]) {
      const scale = Math.min(1, side / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#fff'; // JPEG has no transparency.
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.82, 0.65]) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob && blob.size <= MAX_PHOTO_BYTES) return new Uint8Array(await blob.arrayBuffer());
      }
    }
  } finally {
    image.close();
  }
  throw new Error(`${file.name} could not be made small enough`);
}

let shown: string[] = [];

/** A URL for an `<img>`, valid until the next `releasePhotos()`. */
export function photoUrl(jpeg: Uint8Array): string {
  const url = URL.createObjectURL(new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }));
  shown.push(url);
  return url;
}

/** Frees every photo handed out so far. Call when replacing the results on screen. */
export function releasePhotos() {
  shown.forEach((url) => URL.revokeObjectURL(url));
  shown = [];
}

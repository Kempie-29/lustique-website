/**
 * Client-side photo preparation for the portfolio upload (P6).
 *
 * A phone photo is 3–6 MB; a 4 MB hero would tank the largest contentful paint.
 * Everything is resized to 1600 px on the long edge and re-encoded as WebP
 * before it ever leaves the browser.
 */

export interface PreparedImage {
  blob: Blob;
  width: number;
  height: number;
  bytes: number;
}

const MAX_EDGE = 1600;
const TARGET_BYTES = 450_000;

async function decode(file: File): Promise<{ source: CanvasImageSource; width: number; height: number }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height };
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("That file could not be read as an image."));
      el.src = url;
    });
    return { source: image, width: image.naturalWidth, height: image.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("This browser could not encode the photo."))),
      "image/webp",
      quality,
    );
  });
}

/** Resize to fit MAX_EDGE, convert to WebP, and step the quality down if heavy. */
export async function prepareImage(file: File): Promise<PreparedImage> {
  const { source, width, height } = await decode(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot resize images.");
  ctx.drawImage(source, 0, 0, w, h);

  let blob = await encode(canvas, 0.82);
  for (const quality of [0.7, 0.6, 0.5]) {
    if (blob.size <= TARGET_BYTES) break;
    blob = await encode(canvas, quality);
  }

  return { blob, width: w, height: h, bytes: blob.size };
}

/** Object key for a new upload: `portfolio/<uuid>.webp`. */
export function portfolioObjectKey(): string {
  return `portfolio/${crypto.randomUUID()}.webp`;
}

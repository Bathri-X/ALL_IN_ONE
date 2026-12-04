/**
 * Prepare a logo picked on this computer for upload (Settings → Academy). Any picture the browser can open (PNG, JPEG,
 * WebP, SVG, GIF …) is drawn onto a canvas at most 512 px on its longest side and saved as PNG (WebP if the PNG is too
 * big), so the server only ever receives a small raster picture. The server checks the type and size again.
 */
export const LOGO_MAX_BYTES = 256 * 1024;
const MAX_SOURCE_BYTES = 10 * 1024 * 1024;

export interface PreparedLogo {
  dataUrl: string;
  bytes: number;
  width: number;
  height: number;
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('This file is not a picture the browser can open. Use a PNG, JPEG, WebP or SVG file.'));
    img.src = url;
  });
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('The picture could not be read.'));
    r.readAsDataURL(blob);
  });
}

export async function prepareLogo(file: File): Promise<PreparedLogo> {
  if (!file.type.startsWith('image/') && !/\.(png|jpe?g|webp|svg|gif)$/i.test(file.name)) {
    throw new Error('Choose a picture file (PNG, JPEG, WebP or SVG).');
  }
  if (file.size > MAX_SOURCE_BYTES) throw new Error('The file is larger than 10 MB. Choose a smaller picture.');
  const img = await loadImage(file);
  try {
    // A drawing (SVG) has no fixed size: draw it as large as allowed so it stays sharp. Photos are only made smaller.
    const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
    const w0 = img.naturalWidth || 512;
    const h0 = img.naturalHeight || 512;
    for (const side of [512, 384, 256]) {
      const scale = isSvg ? side / Math.max(w0, h0) : Math.min(1, side / Math.max(w0, h0));
      const width = Math.max(1, Math.round(w0 * scale));
      const height = Math.max(1, Math.round(h0 * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const g = canvas.getContext('2d');
      if (!g) throw new Error('This browser cannot prepare the picture.');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, width, height);
      for (const [type, q] of [['image/png', undefined], ['image/webp', 0.9]] as const) {
        const blob = await toBlob(canvas, type, q);
        if (blob && blob.type === type && blob.size <= LOGO_MAX_BYTES) {
          return { dataUrl: await blobToDataUrl(blob), bytes: blob.size, width, height };
        }
      }
    }
    throw new Error('The picture stays larger than 256 KB even when made smaller. Use a simpler logo.');
  } finally {
    URL.revokeObjectURL(img.src);
  }
}

const TWO_MB = 2 * 1024 * 1024;
const MAX_DIMENSION = 2400;

/**
 * Compresses oversized phone camera photos (>2 MB JPEG/PNG) down to a crisp
 * max-2400px JPEG (~1-1.5 MB) for fast mobile uploads while keeping OCR sharp.
 * PDFs and smaller images pass through untouched.
 */
export async function compressImageIfNeeded(file: File): Promise<File> {
  if (file.size <= TWO_MB) return file;
  if (file.type !== 'image/jpeg' && file.type !== 'image/png') return file;

  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.85),
    );
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.(png|jpe?g)$/i, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg' });
  } finally {
    bitmap.close();
  }
}

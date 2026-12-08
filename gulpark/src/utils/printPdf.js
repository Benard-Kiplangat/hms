import pdfjsUrl from 'pdfjs-dist/build/pdf.min.mjs?url';
import { ThermalPrinter } from '@delicity/capacitor-thermal-printer';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';

// Your base64 PDF -> Print
export async function printBase64Pdf(pdfBase64) {
  const pdfjsLib = await import(/* @vite-ignore */ pdfjsUrl);
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();

  const { value: printerId } = await Preferences.get({ key: 'gulpark_printer_id' });
  if (!printerId) throw new Error('No printer saved');

  // 1. Clean base64 - remove prefix if your API includes it
  const cleanBase64 = pdfBase64.includes(',')
    ? pdfBase64.split(',')[1]  // data:application/pdf;base64,JVBER...
    : pdfBase64;               // JVBERi0xLjQ...

  // 2. Base64 -> bytes for pdf.js
  const pdfData = Uint8Array.from(atob(cleanBase64), c => c.charCodeAt(0));

  const pdf = await pdfjsLib.getDocument({ data: pdfData }).promise;
  const page = await pdf.getPage(1);

  // 3. PDF page -> Canvas image (576px = 72mm printable)
  const viewport = page.getViewport({ scale: 1 });
  const scale = 576 / viewport.width;
  const scaled = page.getViewport({ scale: scale * 2 });

  const canvas = document.createElement('canvas');
  canvas.width = scaled.width;
  canvas.height = scaled.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: scaled }).promise;

  // 4. Canvas -> PNG file (8.5.5 needs filePath, not base64)
  const pngBase64 = canvas.toDataURL('image/png').split(',')[1];
  const saved = await Filesystem.writeFile({
    path: `receipt-${Date.now()}.png`,
    data: pngBase64,
    directory: Directory.Cache,
  });

  // 5. Print - auto-connects in 8.5.5
  await ThermalPrinter.printImage({
    printerId,
    image: { filePath: saved.uri },
  });
}
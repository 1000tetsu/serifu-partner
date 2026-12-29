import * as pdfjsLib from './vendor/pdf.min.mjs';
import { analyzeDocument, looksGarbled } from './pdf-layout.mjs';
import { normalizePageRange } from './pdf-range.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;

function createLoadingTask(data) {
  return pdfjsLib.getDocument({
    data,
    cMapUrl: new URL('./vendor/cmaps/', import.meta.url).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('./vendor/standard_fonts/', import.meta.url).href,
    wasmUrl: new URL('./vendor/wasm/', import.meta.url).href,
    useWorkerFetch: true
  });
}

export async function getPdfPageCount(file) {
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await createLoadingTask(data).promise;
  const pageCount = pdf.numPages;
  await pdf.destroy();
  return pageCount;
}

export async function extractPdfText(file, onProgress = () => {}, requestedRange = {}, chosenNames = []) {
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = createLoadingTask(data);
  const pdf = await loadingTask.promise;
  const pageCount = pdf.numPages;
  const range = normalizePageRange(requestedRange.start, requestedRange.end, pageCount);
  const pages = [];

  for (let pageNumber = range.start; pageNumber <= range.end; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent({ includeMarkedContent: false });
    pages.push({ items: content.items, styles: content.styles, viewTransform: viewport.transform, height: viewport.height });
    const completed = pageNumber - range.start + 1;
    onProgress({
      page: completed,
      total: range.count,
      pageNumber,
      pageCount,
      percent: Math.round((completed / range.count) * 100)
    });
    page.cleanup();
  }

  const { text, sheets, candidates } = analyzeDocument(pages, chosenNames);
  const lines = sheets.flatMap((sheet, index) => sheet.map(line => ({ page: range.start + index, text: line.text.replace(/\t/g, ' ') })))
    .filter(line => line.text.length >= 2);
  await pdf.destroy();
  return { text: text.trim(), lines, candidates, garbled: looksGarbled(pages.map(page => page.items.map(item => item.str).join('')).join('')), pages: pageCount, startPage: range.start, endPage: range.end, readPages: range.count };
}

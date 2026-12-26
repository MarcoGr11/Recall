// Потік worker_threads для PdfjsTextExtractor: вилучення текстового шару PDF поза event loop.
import { readFile } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const data = new Uint8Array(await readFile(workerData.path));
// pdfjs-dist 6.x не виконує eval (шлях CVE-2024-4367 вилучено разом з опцією isEvalSupported).
const loadingTask = getDocument({ data, useSystemFonts: false, verbosity: 0 }); // без попереджень у журналі
const doc = await loadingTask.promise;
const pages = [];
// Документ понад ліміт сторінок не розбирається: повертається лише їх кількість (BR-23).
const toRead = doc.numPages > (workerData.maxPages ?? Infinity) ? 0 : doc.numPages;
for (let i = 1; i <= toRead; i += 1) {
  const content = await (await doc.getPage(i)).getTextContent();
  pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
}
parentPort?.postMessage({ text: pages.join('\n').trim(), pageCount: doc.numPages });
await loadingTask.destroy();

// Copies fonts and the PDF reader from npm into public/vendor, so the site loads nothing from other hosts.
import { cpSync, mkdirSync } from "node:fs";

const files = {
  "@fontsource-variable/newsreader/files/newsreader-latin-opsz-normal.woff2": "newsreader.woff2",
  "@fontsource-variable/newsreader/files/newsreader-latin-opsz-italic.woff2": "newsreader-italic.woff2",
  "@fontsource-variable/public-sans/files/public-sans-latin-wght-normal.woff2": "public-sans.woff2",
  "pdfjs-dist/legacy/build/pdf.min.mjs": "pdf.min.mjs",
  "pdfjs-dist/legacy/build/pdf.worker.min.mjs": "pdf.worker.min.mjs",
};
mkdirSync("public/vendor", { recursive: true });
for (const [from, to] of Object.entries(files)) cpSync(`node_modules/${from}`, `public/vendor/${to}`);

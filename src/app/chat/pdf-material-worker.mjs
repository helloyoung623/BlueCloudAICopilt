// Import order is deliberate: the guard executes before PDF.js initializes its
// worker message handler. The Vite-built worker contains only local code.
import './pdf-material-guard.mjs'
import 'pdfjs-dist/build/pdf.worker.min.mjs'

const fs = require('fs');
const path = require('path');
const { createWorker } = require('tesseract.js');
const { fromPath } = require('pdf2pic');

const CACHE_DIR = path.join(__dirname, 'pdf_cache');
const PENDING_DIR = path.join(__dirname, 'pdf_pending');
const STATE_DIR = path.join(__dirname, 'state');

// Load pending PDFs list
const pendingPath = path.join(STATE_DIR, 'pending_pdfs.json');
const pendingPdfs = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));

// Process with OCR - convert PDF to images first
async function extractWithOcr(pdfPath, sha256) {
  const outputDir = path.join(PENDING_DIR, 'ocr_images', sha256);
  fs.mkdirSync(outputDir, { recursive: true });

  // Convert PDF to images
  const options = {
    density: 300,
    saveFilename: 'page',
    savePath: outputDir,
    format: 'png',
    width: 2480,
    height: 3508
  };

  const converter = fromPath(pdfPath, options);
  const results = await converter.bulk(-1); // -1 = all pages
  
  console.log(`  Converted ${results.length} pages to images`);

  // OCR each page
  const worker = await createWorker('ben+eng');
  let fullText = '';

  for (const result of results) {
    const pageResult = await worker.recognize(result.path);
    fullText += `\n--- Page ${result.pageNumber} ---\n`;
    fullText += pageResult.data.text;
  }

  await worker.terminate();
  
  // Clean up images
  fs.rmSync(outputDir, { recursive: true, force: true });

  return fullText;
}

async function processWithOcr() {
  // Start with first 2 PDFs (smallest ones)
  const toProcess = pendingPdfs.slice(0, 2);
  
  for (const pdfInfo of toProcess) {
    const sha256 = pdfInfo.sha256;
    const cachePath = path.join(CACHE_DIR, `${sha256}.json`);
    const pendingPdfPath = path.join(PENDING_DIR, `${sha256}.pdf`);

    if (!fs.existsSync(pendingPdfPath)) {
      console.log(`PDF not found: ${sha256}`);
      continue;
    }

    // Check if already has real extraction
    const existingCache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (existingCache && !existingCache.pendingExtraction) {
      console.log(`Already extracted: ${sha256}`);
      continue;
    }

    console.log(`Processing with OCR: ${sha256} (${pdfInfo.orgName})`);
    
    try {
      const text = await extractWithOcr(pendingPdfPath, sha256);
      console.log(`  Extracted ${text.length} characters`);
      
      // Update cache with OCR text
      existingCache.ocrText = text;
      existingCache.pendingExtraction = false;
      existingCache.extractedAt = new Date().toISOString();
      fs.writeFileSync(cachePath, JSON.stringify(existingCache, null, 2), 'utf8');
      console.log(`  Updated cache`);
    } catch (err) {
      console.error(`  OCR failed: ${err.message}`);
    }
  }
  
  console.log('Done with first batch');
}

processWithOcr().catch(console.error);
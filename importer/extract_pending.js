const fs = require('fs');
const path = require('path');
const https = require('https');
const { PDFDocument } = require('pdf-lib');

const PENDING_DIR = path.join(__dirname, 'pdf_pending');
const CACHE_DIR = path.join(__dirname, 'pdf_cache');
const STATE_DIR = path.join(__dirname, 'state');

// Load pending PDFs list
const pendingPath = path.join(STATE_DIR, 'pending_pdfs.json');
const pendingPdfs = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));

console.log(`Found ${pendingPdfs.length} pending PDFs to process`);

// We'll use a simple approach: download and save to cache with basic metadata
// The actual OCR extraction will be done manually or with a different tool

async function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destPath);
    https.get(url, (response) => {
      if (response.statusCode !== 200) {
        reject(new Error(`Failed to download: ${response.statusCode}`));
        return;
      }
      response.pipe(file);
      file.on('finish', () => {
        file.close(() => resolve());
      });
    }).on('error', (err) => {
      fs.unlink(destPath, () => {});
      reject(err);
    });
  });
}

async function processPendingPdfs() {
  let processed = 0;
  let errors = 0;

  for (const pdfInfo of pendingPdfs) {
    const sha256 = pdfInfo.sha256;
    const cachePath = path.join(CACHE_DIR, `${sha256}.json`);
    const pendingPdfPath = path.join(PENDING_DIR, `${sha256}.pdf`);

    // Check if already cached
    if (fs.existsSync(cachePath)) {
      console.log(`[${processed + 1}/${pendingPdfs.length}] Already cached: ${sha256}`);
      processed++;
      continue;
    }

    // Check if PDF file exists in pending
    if (!fs.existsSync(pendingPdfPath)) {
      console.log(`[${processed + 1}/${pendingPdfs.length}] Downloading: ${sha256}`);
      try {
        await downloadFile(pdfInfo.pdfUrl, pendingPdfPath);
      } catch (err) {
        console.error(`  Download failed: ${err.message}`);
        errors++;
        continue;
      }
    }

    // Read PDF to get page count and basic info
    try {
      const pdfBuffer = fs.readFileSync(pendingPdfPath);
      const pdfDoc = await PDFDocument.load(pdfBuffer);
      const pageCount = pdfDoc.getPageCount();

      // Create basic cache entry with metadata (extraction pending)
      const cacheEntry = {
        sha256,
        pdfUrl: pdfInfo.pdfUrl,
        extractedAt: new Date().toISOString(),
        pageCount,
        pendingExtraction: true,
        orgId: pdfInfo.orgId,
        orgName: pdfInfo.orgName,
        jobTitles: pdfInfo.jobTitles,
        memoNo: "",
        ministryBn: "",
        ministryEn: "",
        organizationBn: "",
        organizationEn: "",
        publishedDateText: "",
        startDateBn: "",
        startDateEn: "",
        deadlineDateBn: "",
        deadlineDateEn: "",
        applyUrl: "",
        ageConditionBn: "",
        ageConditionEn: "",
        smsInstructionsBn: "",
        generalConditionsBn: [],
        generalConditionsEn: [],
        positions: pdfInfo.jobTitles.map((job, idx) => ({
          serial: idx + 1,
          titleBn: job.titleBn || "",
          titleEn: job.title || "",
          vacanciesBn: job.vac || "",
          vacanciesEn: job.vac || "",
          gradeBn: "",
          gradeEn: "",
          salaryBn: "",
          salaryEn: "",
          examFeeBdt: 0,
          examFeeTextBn: "",
          requirementsBn: [],
          requirementsEn: [],
          dutiesBn: "",
          dutiesEn: "",
          specialConditionsBn: []
        }))
      };

      fs.writeFileSync(cachePath, JSON.stringify(cacheEntry, null, 2), 'utf8');
      console.log(`[${processed + 1}/${pendingPdfs.length}] Cached metadata for: ${sha256} (${pageCount} pages)`);
      processed++;
    } catch (err) {
      console.error(`  Failed to process PDF: ${err.message}`);
      errors++;
    }
  }

  console.log(`\nDone: ${processed} processed, ${errors} errors`);
}

processPendingPdfs().catch(console.error);
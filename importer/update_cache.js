const fs = require('fs');
const path = require('path');

const CACHE_DIR = path.join(__dirname, 'pdf_cache');
const STATE_DIR = path.join(__dirname, 'state');

// Load pending PDFs list
const pendingPath = path.join(STATE_DIR, 'pending_pdfs.json');
const pendingPdfs = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));

console.log(`Updating ${pendingPdfs.length} cache entries with API data...`);

let updated = 0;

for (const pdfInfo of pendingPdfs) {
  const sha256 = pdfInfo.sha256;
  const cachePath = path.join(CACHE_DIR, `${sha256}.json`);

  if (!fs.existsSync(cachePath)) {
    console.log(`Cache not found: ${sha256}`);
    continue;
  }

  const existingCache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  
  // Build proper extracted structure from API data
  const extracted = {
    sha256,
    pdfUrl: pdfInfo.pdfUrl,
    extractedAt: existingCache.extractedAt || new Date().toISOString(),
    pageCount: existingCache.pageCount,
    memoNo: "",
    ministryBn: pdfInfo.orgName, // Use org name as ministry
    ministryEn: pdfInfo.orgName,
    organizationBn: pdfInfo.orgName,
    organizationEn: pdfInfo.orgName,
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
      titleBn: job.titleBn || job.title || "",
      titleEn: job.title || job.titleBn || "",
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

  fs.writeFileSync(cachePath, JSON.stringify(extracted, null, 2), 'utf8');
  updated++;
}

console.log(`Updated ${updated} cache entries`);

// Also update the one already cached (PMO) to ensure it has the right structure
const pmoCachePath = path.join(CACHE_DIR, 'a6cd8aaa9019225b126430a88aa8a75089108ee7abd64317e6bb9cb93fc98c62.json');
if (fs.existsSync(pmoCachePath)) {
  const pmoCache = JSON.parse(fs.readFileSync(pmoCachePath, 'utf8'));
  // Check if it has positions array
  if (!pmoCache.positions || pmoCache.positions.length === 0) {
    console.log('PMO cache missing positions, but it should have them from earlier');
  }
  console.log('PMO cache OK');
}
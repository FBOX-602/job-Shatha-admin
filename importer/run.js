require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const {
  fetchAllGovtOrgs,
  fetchOrgJobs,
  fetchJobDetails,
  downloadPdf
} = require('./alljobsClient');
const { extractPdfContent } = require('./pdfReader');
const { mapCircularToDb } = require('./mapper');
const {
  loadLedger,
  saveLedger,
  getSupabaseAdmin,
  fetchExistingCirculars,
  validateMappedPayload,
  saveDraftCircular
} = require('./dbImporter');
const { createImportReport, writeReportFiles } = require('./reporter');

function parseArgs(argv) {
  const opts = { orgId: null, orgLimit: null, all: false, dryRun: false, fee: 99 };
  for (const a of argv) {
    if (a.startsWith('--org=')) opts.orgId = Number(a.split('=')[1]);
    else if (a.startsWith('--orgs=')) opts.orgLimit = Number(a.split('=')[1]);
    else if (a === '--all') opts.all = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a.startsWith('--fee=')) opts.fee = Number(a.split('=')[1]);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const scopeLabel = opts.orgId
    ? `single_org_${opts.orgId}${opts.dryRun ? '_dry_run' : ''}`
    : opts.orgLimit
      ? `first_${opts.orgLimit}_orgs${opts.dryRun ? '_dry_run' : ''}`
      : `all_orgs${opts.dryRun ? '_dry_run' : ''}`;

  const report = createImportReport(scopeLabel);
  const ledger = loadLedger();
  const supabaseAdmin = getSupabaseAdmin();
  const existingRows = await fetchExistingCirculars(supabaseAdmin);

  let targetOrgs = [];
  if (opts.orgId) {
    targetOrgs = [{ id: opts.orgId }];
  } else {
    const limit = opts.all ? Infinity : (opts.orgLimit || 1);
    targetOrgs = await fetchAllGovtOrgs(limit);
  }

  const readPdfHashes = new Set();

  for (const orgSummary of targetOrgs) {
    report.summary.totalOrganizationsScanned += 1;
    let orgJobsRes;
    try {
      orgJobsRes = await fetchOrgJobs(orgSummary.id);
    } catch (err) {
      report.items.push({
        orgId: orgSummary.id,
        orgName: orgSummary.name || `Org #${orgSummary.id}`,
        status: 'FAILED',
        error: `Org jobs fetch failed: ${err.message}`
      });
      continue;
    }

    const orgJobs = orgJobsRes.jobs || [];
    for (const listing of orgJobs) {
      report.summary.totalListingsDiscovered += 1;
      const orgName = listing.job_utilities_govtorganization?.name || orgSummary.name || `Org #${orgSummary.id}`;
      const itemLog = {
        orgId: orgSummary.id,
        orgName,
        numericId: listing.id,
        jobId: listing.job_id || `ID-${listing.id}`,
        title: listing.job_title,
        status: 'DISCOVERED',
        pdfUrl: '',
        sourceUrl: '',
        pdfSource: '',
        dbId: null,
        conflicts: [],
        error: null
      };

      try {
        const { details, pdfUrl, sourceUrl } = await fetchJobDetails(listing.id);
        itemLog.jobId = details.job_id || itemLog.jobId;
        itemLog.pdfUrl = pdfUrl;
        itemLog.sourceUrl = sourceUrl;

        let downloaded;
        try {
          downloaded = await downloadPdf(pdfUrl);
          report.summary.totalPdfsDownloaded += 1;
          itemLog.status = 'PDF_DOWNLOADED';
        } catch (dlErr) {
          report.summary.failedPdfDownloads += 1;
          itemLog.status = 'FAILED';
          itemLog.error = dlErr.message;
          report.items.push(itemLog);
          continue;
        }

        let pdfRes;
        try {
          pdfRes = await extractPdfContent({
            pdfBuffer: downloaded.buffer,
            sha256: downloaded.sha256,
            pdfUrl
          });
          if (!readPdfHashes.has(downloaded.sha256)) {
            readPdfHashes.add(downloaded.sha256);
            report.summary.uniquePdfsRead += 1;
          }
          itemLog.pdfSource = pdfRes.source;
          itemLog.status = 'PDF_READ';
        } catch (pdfErr) {
          if (pdfErr.code === 'NEEDS_MANUAL_REVIEW') {
            report.summary.unreadablePdfs += 1;
            report.summary.recordsRequiringManualReview += 1;
            itemLog.status = 'NEEDS_MANUAL_REVIEW';
          } else {
            report.summary.failedPdfDownloads += 1;
            itemLog.status = 'FAILED';
          }
          itemLog.error = pdfErr.message;
          report.items.push(itemLog);
          continue;
        }

        let mapped;
        try {
          mapped = mapCircularToDb({
            details,
            orgInfo: orgSummary,
            sourceUrl,
            pdfUrl,
            pdfSha256: downloaded.sha256,
            extractedPdf: pdfRes.extracted,
            serviceFee: opts.fee
          });
          itemLog.status = 'DATA_EXTRACTED';
          report.summary.totalCircularsExtracted += 1;
          itemLog.conflicts = mapped.conflicts || [];
          if (itemLog.conflicts.length > 0) {
            report.summary.conflictingSourceInformation += 1;
          }
        } catch (mapErr) {
          report.summary.recordsRequiringManualReview += 1;
          itemLog.status = 'NEEDS_MANUAL_REVIEW';
          itemLog.error = mapErr.message;
          report.items.push(itemLog);
          continue;
        }

        const missingFields = validateMappedPayload(mapped);
        if (missingFields.length > 0) {
          report.summary.missingRequiredInformation += 1;
          report.summary.recordsRequiringManualReview += 1;
          itemLog.status = 'NEEDS_MANUAL_REVIEW';
          itemLog.error = `Missing required fields: ${missingFields.join(', ')}`;
          report.items.push(itemLog);
          continue;
        }
        itemLog.status = 'DATA_VALIDATED';

        const dbRes = await saveDraftCircular({
          supabaseAdmin,
          existingRows,
          ledger,
          mapped,
          dryRun: opts.dryRun
        });
        itemLog.dbId = dbRes.dbId;

        if (dbRes.outcome === 'DUPLICATE') {
          report.summary.duplicateRecordsDetected += 1;
          if (dbRes.isPublished) report.summary.totalPublishedDetected += 1;
          itemLog.status = 'DUPLICATE';
        } else if (dbRes.outcome === 'SAVED_AS_DRAFT') {
          report.summary.totalRecordsSavedAsDraft += 1;
          itemLog.status = 'SAVED_AS_DRAFT';
        } else {
          itemLog.status = dbRes.outcome;
        }

        report.items.push(itemLog);
      } catch (err) {
        itemLog.status = 'FAILED';
        itemLog.error = err.message;
        report.items.push(itemLog);
      }
    }
  }

  if (!opts.dryRun) {
    saveLedger(ledger);
  }
  const files = writeReportFiles(report);
  console.log(JSON.stringify({ summary: report.summary, reportFiles: files }, null, 2));
}

main().catch(err => {
  console.error('Importer crashed:', err);
  process.exit(1);
});

const fs = require('fs');
const path = require('path');

const REPORTS_DIR = path.join(__dirname, 'reports');

function createImportReport(scopeLabel) {
  return {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    scope: scopeLabel,
    summary: {
      totalOrganizationsScanned: 0,
      totalListingsDiscovered: 0,
      totalPdfsDownloaded: 0,
      uniquePdfsRead: 0,
      totalCircularsExtracted: 0,
      totalRecordsSavedAsDraft: 0,
      totalPublishedDetected: 0,
      duplicateRecordsDetected: 0,
      failedPdfDownloads: 0,
      unreadablePdfs: 0,
      missingRequiredInformation: 0,
      conflictingSourceInformation: 0,
      recordsRequiringManualReview: 0
    },
    items: []
  };
}

function writeReportFiles(report) {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  report.finishedAt = new Date().toISOString();
  const stamp = report.startedAt.replace(/[:.]/g, '-');
  const jsonPath = path.join(REPORTS_DIR, `import-report-${stamp}.json`);
  const mdPath = path.join(REPORTS_DIR, `import-report-${stamp}.md`);

  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');

  const s = report.summary;
  const mdLines = [
    `# Alljobs Government Circular Import Report`,
    `- **Scope:** ${report.scope}`,
    `- **Started:** ${report.startedAt}`,
    `- **Finished:** ${report.finishedAt}`,
    ``,
    `## Summary Counts`,
    `| Metric | Count |`,
    `|---|---:|`,
    `| Total organizations scanned | ${s.totalOrganizationsScanned} |`,
    `| Total individual job listings discovered | ${s.totalListingsDiscovered} |`,
    `| Total PDFs downloaded | ${s.totalPdfsDownloaded} |`,
    `| Unique PDFs read / extracted | ${s.uniquePdfsRead} |`,
    `| Total circulars extracted | ${s.totalCircularsExtracted} |`,
    `| Total records saved as Draft (\`is_active=false\`) | ${s.totalRecordsSavedAsDraft} |`,
    `| Duplicate records detected | ${s.duplicateRecordsDetected} |`,
    `| Failed PDF downloads | ${s.failedPdfDownloads} |`,
    `| Unreadable PDFs | ${s.unreadablePdfs} |`,
    `| Missing required information | ${s.missingRequiredInformation} |`,
    `| Conflicting source information | ${s.conflictingSourceInformation} |`,
    `| Records requiring manual review | ${s.recordsRequiringManualReview} |`,
    ``,
    `## Per-Circular Processing Log`,
    `| Job ID | Organization | Title | Status | DB ID | PDF Source | Notes / Conflicts |`,
    `|---|---|---|---|---:|---|---|`,
    ...report.items.map(it =>
      `| ${it.jobId || '-'} | ${String(it.orgName || '-').replace(/\|/g, '/')} | ${String(it.title || '-').replace(/\|/g, '/')} | \`${it.status}\` | ${it.dbId ?? '-'} | ${it.pdfSource || '-'} | ${String((it.conflicts || []).join('; ') || it.error || '-').replace(/\|/g, '/')} |`
    )
  ];

  fs.writeFileSync(mdPath, mdLines.join('\n'), 'utf8');
  return { jsonPath, mdPath };
}

module.exports = {
  REPORTS_DIR,
  createImportReport,
  writeReportFiles
};

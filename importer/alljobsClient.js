const crypto = require('crypto');

const BASE_URL = 'https://alljobs.teletalk.com.bd';
const MEDIA_BASE = `${BASE_URL}/media`;
const REQUEST_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Accept: 'application/json, text/plain, */*'
};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchJsonWithRetry(url, retries = 2) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, { headers: REQUEST_HEADERS });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(500 * (attempt + 1));
    }
  }
  throw lastErr;
}

/**
 * Fetch one page of government organizations from Alljobs.
 */
async function fetchGovtOrgsPage(page = 1, limit = 20) {
  const url = `${BASE_URL}/api/v1/govt-jobs/org-list?page=${page}&limit=${limit}`;
  const data = await fetchJsonWithRetry(url);
  return {
    totalCount: Number(data?.count || 0),
    orgs: Array.isArray(data?.govtOrgJobs) ? data.govtOrgJobs : []
  };
}

/**
 * Fetch all active government organizations across pages.
 */
async function fetchAllGovtOrgs(maxOrgs = Infinity) {
  const all = [];
  let page = 1;
  let totalCount = Infinity;
  while (all.length < totalCount && all.length < maxOrgs) {
    const res = await fetchGovtOrgsPage(page, 20);
    totalCount = res.totalCount || res.orgs.length;
    if (!res.orgs.length) break;
    for (const org of res.orgs) {
      all.push(org);
      if (all.length >= maxOrgs) break;
    }
    page += 1;
    await sleep(250);
  }
  return all;
}

/**
 * Fetch every individual job listing belonging to one organization.
 */
async function fetchOrgJobs(orgId) {
  const url = `${BASE_URL}/api/v1/govt-jobs/list?orgId=${encodeURIComponent(orgId)}&skipLimit=YES`;
  const data = await fetchJsonWithRetry(url);
  return {
    count: Number(data?.count || 0),
    jobs: Array.isArray(data?.govtJobs) ? data.govtJobs : []
  };
}

/**
 * Fetch individual job details + advertisement PDF path for a single listing ID.
 */
async function fetchJobDetails(numericId) {
  const url = `${BASE_URL}/api/v1/govt-jobs/public-details?id=${encodeURIComponent(numericId)}`;
  const data = await fetchJsonWithRetry(url);
  if (!data?.details) {
    throw new Error(`Missing job details for ID ${numericId}`);
  }
  const details = data.details;
  const pdfPath = String(details.advertisement_file || '').trim().replace(/^\/+/, '');
  const pdfUrl = pdfPath ? `${MEDIA_BASE}/${pdfPath}` : '';
  const orgId = details.job_utilities_govtorganization?.id || details.organization_id;
  const sourceUrl = `${BASE_URL}/jobs/government/${orgId}?jobId=${details.id}`;
  return {
    details,
    pdfUrl,
    sourceUrl
  };
}

/**
 * Download an original PDF advertisement and verify %PDF- header + SHA-256 hash.
 */
async function downloadPdf(pdfUrl) {
  if (!pdfUrl) {
    throw new Error('No advertisement PDF URL provided.');
  }
  const res = await fetch(pdfUrl, {
    headers: { 'User-Agent': REQUEST_HEADERS['User-Agent'] }
  });
  if (!res.ok) {
    throw new Error(`PDF download failed (HTTP ${res.status}) at ${pdfUrl}`);
  }
  const ab = await res.arrayBuffer();
  const buffer = Buffer.from(ab);
  if (buffer.length < 100 || !buffer.subarray(0, 5).toString('latin1').startsWith('%PDF-')) {
    throw new Error(`Downloaded file is not a valid PDF (${buffer.length} bytes) at ${pdfUrl}`);
  }
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    buffer,
    bytes: buffer.length,
    sha256,
    mimeType: res.headers.get('content-type') || 'application/pdf'
  };
}

module.exports = {
  BASE_URL,
  MEDIA_BASE,
  fetchGovtOrgsPage,
  fetchAllGovtOrgs,
  fetchOrgJobs,
  fetchJobDetails,
  downloadPdf
};

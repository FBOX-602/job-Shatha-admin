const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { normalizeTitle } = require('./mapper');

const STATE_DIR = path.join(__dirname, 'state');
const LEDGER_PATH = path.join(STATE_DIR, 'import_ledger.json');

function loadLedger() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  if (!fs.existsSync(LEDGER_PATH)) {
    return { records: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
  } catch (_) {
    return { records: {} };
  }
}

function saveLedger(ledger) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2), 'utf8');
}

function getSupabaseAdmin() {
  const url = process.env.SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) {
    throw new Error('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing in environment.');
  }
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
}

async function fetchExistingCirculars(supabaseAdmin) {
  const { data, error } = await supabaseAdmin
    .from('job_circulars')
    .select('id, org, org_en, title, title_en, deadline, deadline_en, vacancies_en, description, description_en, official_url, is_active')
    .order('id', { ascending: true });
  if (error) throw new Error(`Failed loading existing circulars: ${error.message}`);
  return data || [];
}

function findDuplicateInDb(existingRows, mapped) {
  const jobId = String(mapped?.meta?.jobId || '').trim();
  const normOrgEn = normalizeTitle(mapped.dbPayload.org_en);
  const normTitleEn = normalizeTitle(mapped.dbPayload.title_en);
  const normOrgBn = normalizeTitle(mapped.dbPayload.org);
  const normTitleBn = normalizeTitle(mapped.dbPayload.title);

  if (jobId) {
    const byJobId = existingRows.find(r =>
      String(r.description_en || '').includes(`Source Ref: ${jobId}`) ||
      String(r.description || '').includes(jobId)
    );
    if (byJobId) return { row: byJobId, matchReason: 'job_id' };
  }

  const byTitleOrg = existingRows.find(r =>
    (normalizeTitle(r.org_en) === normOrgEn && normalizeTitle(r.title_en) === normTitleEn) ||
    (normalizeTitle(r.org) === normOrgBn && normalizeTitle(r.title) === normTitleBn)
  );
  if (byTitleOrg) return { row: byTitleOrg, matchReason: 'org_and_title' };

  return null;
}

/**
 * Validate required DB fields before writing.
 */
function validateMappedPayload(mapped) {
  const p = mapped?.dbPayload || {};
  const missing = [];
  if (!p.title) missing.push('title');
  if (!p.title_en) missing.push('title_en');
  if (!p.org) missing.push('org');
  if (!p.org_en) missing.push('org_en');
  if (!p.end_date) missing.push('end_date');
  if (!['admin', 'education', 'health', 'finance'].includes(p.category)) missing.push('category');
  if (!['open', 'soon'].includes(p.status)) missing.push('status');
  if (!Array.isArray(p.requirements) || p.requirements.length === 0) missing.push('requirements');
  return missing;
}

async function saveDraftCircular({ supabaseAdmin, existingRows, ledger, mapped, dryRun = false }) {
  const jobId = mapped.meta.jobId;
  const dup = findDuplicateInDb(existingRows, mapped);
  const prevLedger = ledger.records[jobId] || null;

  if (dup) {
    const existing = dup.row;
    const contentChanged =
      prevLedger &&
      (prevLedger.pdfSha256 !== mapped.meta.pdfSha256 ||
        existing.deadline_en !== mapped.dbPayload.deadline_en ||
        existing.vacancies_en !== mapped.dbPayload.vacancies_en);

    if (!contentChanged) {
      ledger.records[jobId] = {
        ...prevLedger,
        jobId,
        dbId: existing.id,
        orgId: mapped.meta.orgId,
        sourceUrl: mapped.meta.sourceUrl,
        pdfUrl: mapped.meta.pdfUrl,
        pdfSha256: mapped.meta.pdfSha256,
        adNo: mapped.meta.adNo,
        status: existing.is_active ? 'PUBLISHED' : 'DUPLICATE',
        conflicts: mapped.conflicts,
        lastCheckedAt: new Date().toISOString()
      };
      return {
        outcome: 'DUPLICATE',
        dbId: existing.id,
        isPublished: Boolean(existing.is_active),
        matchReason: dup.matchReason
      };
    }

    if (dryRun) {
      return { outcome: 'DRY_RUN_UPDATE', dbId: existing.id };
    }

    const updatePayload = { ...mapped.dbPayload, is_active: existing.is_active };
    const { data: updated, error: upErr } = await supabaseAdmin
      .from('job_circulars')
      .update(updatePayload)
      .eq('id', existing.id)
      .select('id, is_active')
      .single();

    if (upErr || !updated?.id) {
      throw new Error(`DB update failed for ${jobId}: ${upErr?.message || 'no row returned'}`);
    }

    ledger.records[jobId] = {
      jobId,
      dbId: updated.id,
      orgId: mapped.meta.orgId,
      sourceUrl: mapped.meta.sourceUrl,
      pdfUrl: mapped.meta.pdfUrl,
      pdfSha256: mapped.meta.pdfSha256,
      adNo: mapped.meta.adNo,
      status: updated.is_active ? 'PUBLISHED' : 'SAVED_AS_DRAFT',
      conflicts: mapped.conflicts,
      updatedAt: new Date().toISOString()
    };

    return { outcome: 'SAVED_AS_DRAFT', updatedExisting: true, dbId: updated.id };
  }

  if (dryRun) {
    return { outcome: 'DRY_RUN_VALIDATED', dbId: null };
  }

  const { data: inserted, error: insErr } = await supabaseAdmin
    .from('job_circulars')
    .insert({ ...mapped.dbPayload, is_active: false })
    .select('id, is_active')
    .single();

  if (insErr || !inserted?.id) {
    throw new Error(`DB insert failed for ${jobId}: ${insErr?.message || 'no row returned'}`);
  }

  existingRows.push({
    id: inserted.id,
    ...mapped.dbPayload
  });

  ledger.records[jobId] = {
    jobId,
    dbId: inserted.id,
    orgId: mapped.meta.orgId,
    sourceUrl: mapped.meta.sourceUrl,
    pdfUrl: mapped.meta.pdfUrl,
    pdfSha256: mapped.meta.pdfSha256,
    adNo: mapped.meta.adNo,
    status: 'SAVED_AS_DRAFT',
    conflicts: mapped.conflicts,
    savedAt: new Date().toISOString()
  };

  return { outcome: 'SAVED_AS_DRAFT', dbId: inserted.id };
}

module.exports = {
  loadLedger,
  saveLedger,
  getSupabaseAdmin,
  fetchExistingCirculars,
  validateMappedPayload,
  saveDraftCircular
};

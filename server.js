require('dotenv').config();
const path = require('path');
const { circularStatus } = require('./lib/circularStatus');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');
const {
  isDriveConfigured,
  ensureClientFolders,
  uploadBufferToDrive,
  getDriveFileStream
} = require('./lib/driveStorage');
const { appendOrderToSheet, updateSheetOrderStatus } = require('./lib/sheetsStorage');
const { encryptSecret, isCredentialCryptoConfigured } = require('./lib/credentialCrypto');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }
});

const WORK_STATUS_VALUES = [
  'Pending',
  'Awaiting Payment',
  'Payment Confirmed',
  'Order Received',
  'Under Review',
  'In Progress',
  'Processing',
  'Waiting for Customer',
  'Completed',
  'Rejected',
  'Cancelled',
  'Refunded'
];

const DELIVERY_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp'
]);

const PORT = Number(process.env.PORT) || 3001;
const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const ADMIN_USERNAME = String(process.env.ADMIN_USERNAME || '').trim();
const ADMIN_PASSWORD_HASH = String(process.env.ADMIN_PASSWORD_HASH || '').trim();
const ADMIN_TOKEN_SECRET = String(process.env.ADMIN_TOKEN_SECRET || '').trim();

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 12;
const loginAttempts = new Map();

const supabaseAdmin = SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false }
    })
  : null;

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '256kb' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});

const PUBLIC_FILES = new Set([
  '/',
  '/index.html',
  '/logo.svg',
  '/favicon.ico',
  '/style.css',
  '/app.js'
]);

function safeStringEqual(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, saltHex, hashHex] = parts;
  if (!saltHex || !hashHex) return false;
  const derived = crypto.scryptSync(String(password || ''), Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function signSessionToken(username) {
  if (!ADMIN_TOKEN_SECRET) {
    throw new Error('Server session secret is missing.');
  }
  const payload = Buffer.from(
    JSON.stringify({
      sub: username,
      exp: Date.now() + TOKEN_TTL_MS,
      nonce: crypto.randomBytes(12).toString('hex')
    })
  ).toString('base64url');

  const sig = crypto
    .createHmac('sha256', ADMIN_TOKEN_SECRET)
    .update(payload)
    .digest('base64url');

  return `${payload}.${sig}`;
}

function verifySessionToken(token) {
  if (!ADMIN_TOKEN_SECRET || !token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', ADMIN_TOKEN_SECRET)
    .update(payload)
    .digest('base64url');

  if (!safeStringEqual(sig, expectedSig)) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data?.sub || !data?.exp || Date.now() > Number(data.exp)) return null;
    if (!safeStringEqual(String(data.sub).toLowerCase(), ADMIN_USERNAME.toLowerCase())) {
      return null;
    }
    return data;
  } catch (_) {
    return null;
  }
}

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    const fresh = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    loginAttempts.set(ip, fresh);
    return { blocked: false, entry: fresh };
  }
  if (entry.count >= MAX_LOGIN_ATTEMPTS) {
    return { blocked: true, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { blocked: false, entry };
}

function requireAdmin(req, res, next) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!supabaseAdmin) {
    return res.status(503).json({
      error: 'Database configuration is missing on server.'
    });
  }
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD_HASH || !ADMIN_TOKEN_SECRET) {
    return res.status(503).json({
      error: 'Admin login credentials are not configured on server.'
    });
  }

  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  const session = verifySessionToken(token);
  if (!session) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  req.adminUser = session.sub;
  next();
}

function mapDbJobToFrontend(row) {
  // Read-only expiry status (Asia/Dhaka) — shown as a badge on the admin desk.
  const lifecycle = circularStatus(row);
  return {
    id: Number(row.id),
    // Public fields (shown on Job Card)
    jobDesignation: row.title || '',
    jobDesignationEn: row.title_en || row.title || '',
    ministryCompanyName: row.ministry || row.org || '',
    ministryCompanyNameEn: row.ministry_en || row.org_en || row.ministry || row.org || '',
    jobId: String(row.id),
    jobCode: row.job_code || '',
    applyStartDate: row.start_date || '',
    applyStartDateEn: row.start_en || row.start_date || '',
    applyEndDate: row.end_date || row.deadline || '',
    applyEndDateEn: row.end_en || row.deadline_en || row.end_date || '',
    fee: Number(row.fee ?? 0),
    // Fields the single Add/Edit form does not render, but which must survive
    // an edit or a hide/publish toggle untouched (e.g. the vacancy count and
    // long-form text of a Teletalk-imported or PDF-imported circular).
    category: row.category || '',
    shortName: row.short_name || '',
    shortEn: row.short_en || '',
    vacancies: row.vacancies || '',
    vacanciesEn: row.vacancies_en || '',
    grade: row.grade || '',
    gradeEn: row.grade_en || '',
    salary: row.salary || '',
    salaryEn: row.salary_en || '',
    description: row.description || '',
    descriptionEn: row.description_en || '',
    requirements: Array.isArray(row.requirements) ? row.requirements : [],
    requirementsEn: Array.isArray(row.requirements_en) ? row.requirements_en : [],
    duties: row.duties || '',
    dutiesEn: row.duties_en || '',
    qualification: row.qualification || '',
    qualificationEn: row.qualification_en || '',
    experience: row.experience || '',
    experienceEn: row.experience_en || '',
    // Provenance from the additive Teletalk migration in the public-site repo
    // (20261223000001_teletalk_public_cards.sql). These columns are `undefined`
    // until that migration is applied, so every row stays readable either way.
    // Admin Desk only — never sent to the public frontend.
    source: row.source || null,
    externalId: row.external_id !== undefined && row.external_id !== null ? row.external_id : null,
    sourceUrl: row.source_url || '',
    sourceLabel: row.source_label || '',
    importedAt: row.imported_at || null,
    // Admin-only field (sent ONLY to Admin Desk, never to public frontend)
    ministryApplicationLink: row.official_url && row.official_url !== '#' ? row.official_url : '',
    status: row.status || 'open',
    isActive: row.is_active !== false,
    lifecycleStatus: lifecycle.status,
    lifecycleLabel: lifecycle.label,
    lifecycleBadge: lifecycle.badge,
    lifecycleEndYmd: lifecycle.endYmd,
    lifecycleHoursLeft: lifecycle.hoursLeft
  };
}

// ---- Bulk job circular entry helpers -------------------------------------
const BN_MONTHS_SHORT = [
  'জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন',
  'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'
];

const toBnDigits = (value) => String(value).replace(/[0-9]/g, (digit) => '০১২৩৪৫৬৭৮৯'[Number(digit)]);

function isIsoDate(value) {
  const iso = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso;
}

/** Convert an HTML date input value to the display strings used by job_circulars. */
function dateTexts(iso) {
  const date = new Date(`${iso}T12:00:00Z`);
  const en = date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  });
  const bn = `${toBnDigits(String(date.getUTCDate()).padStart(2, '0'))} ${BN_MONTHS_SHORT[date.getUTCMonth()]} ${toBnDigits(date.getUTCFullYear())}`;
  return { iso, bn, en };
}

async function reserveJobCodes(count) {
  const { data, error } = await supabaseAdmin.rpc('next_job_codes', { p_count: count });
  if (error) {
    // The additive migration may not have been run yet. The bulk route can
    // still save the positions, but without permanent codes.
    const missing = error.code === '42883' || /does not exist|Could not find the function|PGRST202|42883/i.test(error.message || '');
    if (missing) return { codes: [], migrationPending: true };
    throw new Error(error.message);
  }
  const codes = Array.isArray(data) ? data : [];
  if (codes.length !== count) throw new Error('Job code reservation returned an invalid result.');
  return { codes, migrationPending: false };
}

const BULK_ONLY_COLUMNS = [
  'job_code',
  'qualification',
  'qualification_en',
  'experience',
  'experience_en'
];

function withoutBulkOnlyColumns(row) {
  const legacyRow = { ...row };
  BULK_ONLY_COLUMNS.forEach((column) => delete legacyRow[column]);
  return legacyRow;
}

function isMissingBulkColumnError(error) {
  const message = String(error?.message || '');
  return error?.code === '42703' || /column .*does not exist|could not find.*column|PGRST204|42703/i.test(message);
}

function parseLinesField(val) {
  if (Array.isArray(val)) return val.map(v => String(v).trim()).filter(Boolean);
  return String(val || '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);
}

const JOB_CATEGORIES = ['admin', 'education', 'health', 'finance'];
const JOB_STATUSES = ['open', 'soon'];

function buildDbJobPayload(b, { forUpdate = false } = {}) {
  const title = String(b.jobDesignation || b.title || '').trim();
  const ministry = String(b.ministryCompanyName || b.ministry || '').trim();
  const org = String(b.ministryCompanyName || b.org || ministry).trim();

  if (!title || !ministry) {
    throw new Error('Job Designation and Ministry / Company Name are required.');
  }

  const has = (key) => Object.hasOwn(b, key);

  // Generate short name from ministry (unless the caller preserved one, e.g.
  // an imported circular whose stored short_name is shorter than the org name)
  const shortName = String(b.shortName || b.short || ministry.slice(0, 12)).trim();

  // Map new field names to existing DB columns
  const startDate = String(b.applyStartDate || b.start_date || b.start || '').trim();
  const endDate = String(b.applyEndDate || b.end_date || b.deadline || b.end || '').trim();
  const startEn = String(b.applyStartDateEn || b.start_en || b.startEn || startDate).trim();
  const endEn = String(b.applyEndDateEn || b.end_en || b.deadlineEn || b.endEn || endDate).trim();

  const category = JOB_CATEGORIES.includes(b.category) ? b.category : 'admin';
  const status = JOB_STATUSES.includes(b.status) ? b.status : 'open';

  const payload = {
    org,
    org_en: String(b.ministryCompanyNameEn || b.orgEn || ministry).trim(),
    short_name: shortName,
    short_en: String(b.shortEn || shortName).trim(),
    title,
    title_en: String(b.jobDesignationEn || b.titleEn || title).trim(),
    ministry,
    ministry_en: String(b.ministryCompanyNameEn || b.ministryEn || ministry).trim(),
    category,
    // Long-form / bulk-only fields: honour them when the client sends them
    // (edit-form preservation + hide/publish toggles), otherwise keep the
    // historic empty defaults for plain inserts.
    vacancies: String(b.vacancies ?? '').trim(),
    vacancies_en: String(b.vacanciesEn ?? b.vacancies ?? '').trim(),
    grade: String(b.grade || b.gradeEn || '').trim(),
    grade_en: String(b.gradeEn || b.grade || '').trim(),
    salary: String(b.salary ?? '').trim(),
    salary_en: String(b.salaryEn ?? b.salary ?? '').trim(),
    start_date: startDate,
    start_en: startEn,
    end_date: endDate,
    end_en: endEn,
    deadline: endDate,
    deadline_en: endEn,
    status,
    fee: Math.max(0, Math.round(Number(b.fee || 0))),
    // qualification columns ship with the additive migration, so only send them
    // when the client actually provides them (older panel builds / pre-migration DBs).
    ...(has('qualification') || has('qualificationEn')
      ? {
          qualification: String(b.qualification || '').trim(),
          qualification_en: String(b.qualificationEn || b.qualification || '').trim()
        }
      : {}),
    description: String(b.description ?? '').trim(),
    description_en: String(b.descriptionEn ?? b.description ?? '').trim(),
    requirements: parseJsonListField(b.requirements),
    requirements_en: parseJsonListField(b.requirementsEn ?? b.requirements),
    duties: String(b.duties ?? '').trim(),
    duties_en: String(b.dutiesEn ?? b.duties ?? '').trim(),
    official_url: String(b.ministryApplicationLink || b.official || '#').trim() || '#',
    is_active: b.isActive !== false
  };

  if (forUpdate) {
    // An edit must never wipe fields the form does not render. Omit any
    // long-form column the client did not actually send, so the stored
    // value (vacancy count, description, requirements, …) stays untouched.
    // Identity/provenance columns (job_code, source, external_id, …) are
    // never part of this payload, so an imported card keeps its identity.
    const dropIfAbsent = (columns, keys) => {
      if (!keys.some(has)) columns.forEach((column) => delete payload[column]);
    };
    dropIfAbsent(['short_name', 'short_en'], ['shortName', 'short', 'shortEn']);
    dropIfAbsent(['vacancies', 'vacancies_en'], ['vacancies', 'vacanciesEn']);
    dropIfAbsent(['salary', 'salary_en'], ['salary', 'salaryEn']);
    dropIfAbsent(['description', 'description_en'], ['description', 'descriptionEn']);
    dropIfAbsent(['requirements', 'requirements_en'], ['requirements', 'requirementsEn']);
    dropIfAbsent(['duties', 'duties_en'], ['duties', 'dutiesEn']);
    if (!JOB_CATEGORIES.includes(b.category)) delete payload.category;
    if (!JOB_STATUSES.includes(b.status)) delete payload.status;
  }

  return payload;
}

function parseJsonListField(val) {
  if (Array.isArray(val)) return val;
  const raw = String(val || '').trim();
  if (!raw) return [];
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch (_) {}
  }
  return parseLinesField(raw).map((line, i) => ({
    key: `field_${i + 1}`,
    labelBn: line,
    labelEn: line
  }));
}

function mapDbServiceToFrontend(row) {
  return {
    id: Number(row.id),
    tier: row.tier || '',
    tierEn: row.tier_en || row.tier || '',
    badge: row.badge || '',
    badgeEn: row.badge_en || row.badge || '',
    title: row.title || '',
    titleEn: row.title_en || row.title || '',
    description: row.description || '',
    descriptionEn: row.description_en || row.description || '',
    price: Number(row.price ?? 99),
    unit: row.unit || '/ প্রতি আবেদন',
    unitEn: row.unit_en || row.unit || '/ application',
    features: Array.isArray(row.features) ? row.features : [],
    featuresEn: Array.isArray(row.features_en) ? row.features_en : [],
    ctaText: row.cta_text || 'সার্ভিস নিন ↗',
    ctaTextEn: row.cta_text_en || row.cta_text || 'Choose Service ↗',
    btnStyle: ['outline', 'light', 'primary'].includes(row.btn_style) ? row.btn_style : 'outline',
    isFeatured: Boolean(row.is_featured),
    sortOrder: Number(row.sort_order ?? 10),
    isActive: row.is_active !== false,
    category: row.category || 'govt_jobs',
    deliveryTime: row.delivery_time || '',
    deliveryTimeEn: row.delivery_time_en || row.delivery_time || '',
    instructionsBn: row.instructions_bn || '',
    instructionsEn: row.instructions_en || row.instructions_bn || '',
    requiredFields: Array.isArray(row.required_fields) ? row.required_fields : [],
    requiredDocs: Array.isArray(row.required_docs) ? row.required_docs : [],
    isAvailable: row.is_available !== false
  };
}

function buildDbServicePayload(b) {
  const title = String(b.title || '').trim();
  if (!title) {
    throw new Error('Service Title is required.');
  }
  const tier = String(b.tier || '').trim();
  const badge = String(b.badge || '').trim();
  const desc = String(b.description || '').trim();
  const unit = String(b.unit || '/ প্রতি আবেদন').trim();
  const ctaText = String(b.ctaText || 'সার্ভিস নিন ↗').trim();
  const featBn = parseLinesField(b.features);
  const featEn = parseLinesField(b.featuresEn);
  const btnStyle = ['outline', 'light', 'primary'].includes(b.btnStyle) ? b.btnStyle : 'outline';
  const reqDocs = Array.isArray(b.requiredDocs) ? b.requiredDocs : parseLinesField(b.requiredDocs);
  const reqFields = parseJsonListField(b.requiredFields);

  return {
    tier,
    tier_en: String(b.tierEn || tier).trim(),
    badge,
    badge_en: String(b.badgeEn || badge).trim(),
    title,
    title_en: String(b.titleEn || title).trim(),
    description: desc,
    description_en: String(b.descriptionEn || desc).trim(),
    price: Math.max(0, Math.round(Number(b.price ?? 99) || 0)),
    unit,
    unit_en: String(b.unitEn || unit).trim(),
    features: featBn,
    features_en: featEn.length > 0 ? featEn : featBn,
    cta_text: ctaText,
    cta_text_en: String(b.ctaTextEn || ctaText).trim(),
    btn_style: btnStyle,
    is_featured: Boolean(b.isFeatured),
    sort_order: Math.max(0, Math.round(Number(b.sortOrder ?? 10) || 0)),
    is_active: b.isActive !== false,
    category: String(b.category || 'govt_jobs').trim().slice(0, 64),
    delivery_time: String(b.deliveryTime || '').trim().slice(0, 120),
    delivery_time_en: String(b.deliveryTimeEn || b.deliveryTime || '').trim().slice(0, 120),
    instructions_bn: String(b.instructionsBn || '').trim().slice(0, 1200),
    instructions_en: String(b.instructionsEn || b.instructionsBn || '').trim().slice(0, 1200),
    required_fields: reqFields,
    required_docs: reqDocs,
    is_available: b.isAvailable !== false
  };
}

function stripExtendedServiceCols(payload) {
  const base = { ...payload };
  delete base.category;
  delete base.delivery_time;
  delete base.delivery_time_en;
  delete base.instructions_bn;
  delete base.instructions_en;
  delete base.required_fields;
  delete base.required_docs;
  delete base.is_available;
  return base;
}

async function safeInsertNotification(row) {
  try {
    if (row && row.user_id) {
      await supabaseAdmin.from('notifications').insert(row);
    }
  } catch (_) {}
}

async function safeInsertActivityLog(actor, action, entityType, entityId, details = {}) {
  try {
    await supabaseAdmin.from('admin_activity_logs').insert({
      actor: String(actor || 'admin'),
      action: String(action || ''),
      entity_type: String(entityType || ''),
      entity_id: String(entityId || ''),
      details
    });
  } catch (_) {}
}

async function safeInsertSheetLog(orderId, action, status, errorMsg = '', payloadSummary = {}) {
  try {
    await supabaseAdmin.from('google_sheets_sync_logs').insert({
      order_id: String(orderId || ''),
      action,
      status,
      error_message: errorMsg ? String(errorMsg).slice(0, 500) : '',
      payload_summary: payloadSummary
    });
  } catch (_) {}
}

function sanitizeFileName(name) {
  const base = path.basename(name || 'document').replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'document';
}

app.post('/api/login', (req, res) => {
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD_HASH || !ADMIN_TOKEN_SECRET) {
    return res.status(503).json({
      error: 'Admin login credentials are not configured on server.'
    });
  }

  const ip = req.ip || 'unknown';
  const rl = checkRateLimit(ip);
  if (rl.blocked) {
    return res.status(429).json({
      error: `Too many failed attempts. Please retry in ${rl.retryAfterSec}s.`
    });
  }

  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  const userOk = safeStringEqual(username.toLowerCase(), ADMIN_USERNAME.toLowerCase());
  const passOk = userOk && verifyPassword(password, ADMIN_PASSWORD_HASH);

  if (!userOk || !passOk) {
    rl.entry.count += 1;
    return res.status(401).json({
      error: 'ইউজার আইডি বা পাসওয়ার্ড সঠিক নয়।'
    });
  }

  loginAttempts.delete(ip);
  const token = signSessionToken(ADMIN_USERNAME);
  return res.json({
    token,
    username: ADMIN_USERNAME,
    expiresAt: Date.now() + TOKEN_TTL_MS
  });
});

app.get('/api/session', requireAdmin, (req, res) => {
  res.json({ ok: true, username: req.adminUser });
});

app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  try {
    const [
      jobsRes,
      servicesRes,
      ordersRes,
      profilesRes,
      docsRes,
      slotsRes,
      appsRes,
      histRes,
      delivRes,
      reviewsRes,
      sheetLogsRes,
      actLogsRes,
      promosRes
    ] = await Promise.all([
      supabaseAdmin.from('job_circulars').select('*').order('id', { ascending: false }),
      supabaseAdmin
        .from('service_packages')
        .select('*')
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
      supabaseAdmin.from('payment_orders').select('*').order('created_at', { ascending: false }),
      supabaseAdmin
        .from('profiles')
        .select('*')
        .order('created_at', { ascending: false }),
      supabaseAdmin
        .from('client_documents')
        .select('id, user_id, client_code, doc_type, file_name, mime_type, file_size, created_at')
        .order('created_at', { ascending: false }),
      supabaseAdmin
        .from('document_slots')
        .select('*')
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
      supabaseAdmin.from('job_applications').select('*').order('created_at', { ascending: true }),
      supabaseAdmin.from('application_status_history').select('*').order('created_at', { ascending: false }).limit(300),
      supabaseAdmin
        .from('application_deliveries')
        .select('id, application_id, order_id, user_id, portal_url, app_user_id, pin_encrypted, password_encrypted, tracking_number, payment_ref, submitted_date, instructions, confirmation_doc_id, delivered_at, updated_at'),
      supabaseAdmin.from('service_reviews').select('*').order('created_at', { ascending: false }),
      supabaseAdmin.from('google_sheets_sync_logs').select('*').order('created_at', { ascending: false }).limit(80),
      supabaseAdmin.from('admin_activity_logs').select('*').order('created_at', { ascending: false }).limit(80),
      supabaseAdmin.from('promo_codes').select('*').order('created_at', { ascending: false })
    ]);

    const deliveriesSanitized = (delivRes?.data || []).map(d => ({
      id: d.id,
      application_id: d.application_id,
      order_id: d.order_id,
      user_id: d.user_id,
      portal_url: d.portal_url || '',
      app_user_id: d.app_user_id || '',
      has_pin: Boolean(d.pin_encrypted),
      has_password: Boolean(d.password_encrypted),
      tracking_number: d.tracking_number || '',
      payment_ref: d.payment_ref || '',
      submitted_date: d.submitted_date || '',
      instructions: d.instructions || '',
      confirmation_doc_id: d.confirmation_doc_id || null,
      delivered_at: d.delivered_at || d.updated_at || null
    }));

    const appsMissing = appsRes?.error && /relation|does not exist/i.test(appsRes.error.message);

    res.json({
      username: req.adminUser,
      cryptoConfigured: isCredentialCryptoConfigured(),
      driveConfigured: isDriveConfigured(),
      migrationPending: Boolean(appsMissing),
      jobs: (jobsRes.data || []).map(mapDbJobToFrontend),
      jobsError: jobsRes.error?.message || null,
      services: (servicesRes.data || []).map(mapDbServiceToFrontend),
      servicesError: servicesRes.error?.message || null,
      orders: ordersRes.data || [],
      profiles: profilesRes.data || [],
      documents: docsRes.data || [],
      slots: slotsRes.data || [],
      slotsError: slotsRes.error?.message || null,
      applications: appsRes?.error ? [] : (appsRes.data || []),
      histories: histRes?.error ? [] : (histRes.data || []),
      deliveries: delivRes?.error ? [] : deliveriesSanitized,
      reviews: reviewsRes?.error ? [] : (reviewsRes.data || []),
      sheetSyncLogs: sheetLogsRes?.error ? [] : (sheetLogsRes.data || []),
      activityLogs: actLogsRes?.error ? [] : (actLogsRes.data || []),
      promoCodes: promosRes?.error ? [] : (promosRes.data || [])
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/jobs', requireAdmin, async (req, res) => {
  try {
    const payload = buildDbJobPayload(req.body || {});
    let { data, error } = await supabaseAdmin
      .from('job_circulars')
      .insert(payload)
      .select('*')
      .single();

    // Qualification/PDF columns ship with the additive migration. If they are
    // not there yet, retry once with the legacy columns so saving never breaks.
    if (error && isMissingBulkColumnError(error)) {
      ({ data, error } = await supabaseAdmin
        .from('job_circulars')
        .insert(withoutBulkOnlyColumns(payload))
        .select('*')
        .single());
    }

    if (error) throw new Error(error.message);
    res.status(201).json({ job: mapDbJobToFrontend(data) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/jobs/bulk', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const common = body.common || {};
    const positions = Array.isArray(body.positions) ? body.positions : [];

    if (positions.length === 0) throw new Error('অন্তত একটি পদ যোগ করুন।');
    if (!isIsoDate(common.applyStartDate) || !isIsoDate(common.applyEndDate)) {
      throw new Error('আবেদনের শুরুর ও শেষ তারিখ ক্যালেন্ডার থেকে নির্বাচন করুন।');
    }
    if (common.applyStartDate > common.applyEndDate) {
      throw new Error('শুরুর তারিখ শেষ তারিখের পরে হতে পারে না।');
    }

    const start = dateTexts(common.applyStartDate);
    const end = dateTexts(common.applyEndDate);
    const ministry = String(common.ministryCompanyName || '').trim();
    const ministryEn = String(common.ministryCompanyNameEn || ministry).trim();
    if (!ministry) throw new Error('মন্ত্রণালয় / প্রতিষ্ঠানের নাম দিন।');

    const link = String(common.applicationLink || common.officialUrl || '').trim();
    if (link && !/^https?:\/\//i.test(link)) throw new Error('আবেদন লিংক http(s):// দিয়ে শুরু হতে হবে।');

    const rows = positions.map((position, index) => {
      const designation = String(position.jobDesignation || '').trim();
      if (!designation) throw new Error(`পদ #${index + 1}: Job Designation (বাংলা) দিন।`);

      // Reuse the existing builder so every legacy column keeps its exact shape.
      const base = buildDbJobPayload({
        jobDesignation: designation,
        jobDesignationEn: position.jobDesignationEn,
        ministryCompanyName: ministry,
        ministryCompanyNameEn: ministryEn,
        applyStartDate: start.bn,
        applyStartDateEn: start.en,
        applyEndDate: end.bn,
        applyEndDateEn: end.en,
        fee: position.fee
      });

      return {
        ...base,
        vacancies: String(position.vacancies ?? '').trim(),
        vacancies_en: String(position.vacancies ?? '').trim(),
        grade: String(position.grade ?? '').trim(),
        grade_en: String(position.grade ?? '').trim(),
        salary: String(position.salary ?? '').trim(),
        salary_en: String(position.salaryEn ?? position.salary ?? '').trim(),
        qualification: String(position.qualification ?? '').trim(),
        qualification_en: String(position.qualificationEn ?? position.qualification ?? '').trim(),
        experience: String(position.experience ?? '').trim(),
        experience_en: String(position.experienceEn ?? position.experience ?? '').trim(),
        description: String(position.otherInfo ?? '').trim(),
        description_en: String(position.otherInfoEn ?? position.otherInfo ?? '').trim(),
        official_url: link || base.official_url || '#'
      };
    });

    let reservation = await reserveJobCodes(rows.length);
    let codes = reservation.codes;
    let migrationPending = reservation.migrationPending;
    let insertRows = rows.map((row, index) => ({
      ...row,
      ...(codes[index] ? { job_code: codes[index] } : {})
    }));

    let { data, error } = await supabaseAdmin.from('job_circulars').insert(insertRows).select('*');

    // If the additive migration has not been applied, its new columns are
    // absent too. Retry once with only the legacy columns so existing single
    // and bulk entries remain usable during rollout.
    if (error && isMissingBulkColumnError(error)) {
      migrationPending = true;
      codes = [];
      insertRows = rows.map(withoutBulkOnlyColumns);
      ({ data, error } = await supabaseAdmin.from('job_circulars').insert(insertRows).select('*'));
    }

    // A sequence can be behind manually inserted codes. Reserve a fresh set
    // once; the first failed multi-row insert is atomic and inserted nothing.
    if (error && codes.length === rows.length && /duplicate key|unique/i.test(error.message || '')) {
      const retry = await reserveJobCodes(rows.length);
      if (!retry.migrationPending && retry.codes.length === rows.length) {
        codes = retry.codes;
        migrationPending = false;
        insertRows = rows.map((row, index) => ({
          ...row,
          ...(codes[index] ? { job_code: codes[index] } : {})
        }));
        ({ data, error } = await supabaseAdmin.from('job_circulars').insert(insertRows).select('*'));
      }
    }

    if (error) throw new Error(error.message);
    res.status(201).json({
      created: (data || []).length,
      migrationPending: Boolean(migrationPending),
      jobs: (data || []).map(mapDbJobToFrontend)
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/admin/jobs/:id', requireAdmin, async (req, res) => {
  try {
    const jobId = Number(req.params.id);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return res.status(400).json({ error: 'Invalid circular ID.' });
    }
    const payload = buildDbJobPayload(req.body || {}, { forUpdate: true });
    let { data, error } = await supabaseAdmin
      .from('job_circulars')
      .update(payload)
      .eq('id', jobId)
      .select('*')
      .single();

    if (error && isMissingBulkColumnError(error)) {
      ({ data, error } = await supabaseAdmin
        .from('job_circulars')
        .update(withoutBulkOnlyColumns(payload))
        .eq('id', jobId)
        .select('*')
        .single());
    }

    if (error) throw new Error(error.message);
    res.json({ job: mapDbJobToFrontend(data) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/jobs/:id', requireAdmin, async (req, res) => {
  try {
    const jobId = Number(req.params.id);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return res.status(400).json({ error: 'Invalid circular ID.' });
    }
    const { error } = await supabaseAdmin
      .from('job_circulars')
      .delete()
      .eq('id', jobId);

    if (error) throw new Error(error.message);
    res.json({ deleted: true, id: jobId });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/services', requireAdmin, async (req, res) => {
  try {
    const payload = buildDbServicePayload(req.body || {});
    let { data, error } = await supabaseAdmin
      .from('service_packages')
      .insert(payload)
      .select('*')
      .single();

    if (error && /column|schema cache/i.test(error.message)) {
      const retry = await supabaseAdmin
        .from('service_packages')
        .insert(stripExtendedServiceCols(payload))
        .select('*')
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error) throw new Error(error.message);
    await safeInsertActivityLog(req.adminUser, 'create_service', 'service_packages', data.id, { title: data.title });
    res.status(201).json({ service: mapDbServiceToFrontend(data) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/admin/services/:id', requireAdmin, async (req, res) => {
  try {
    const srvId = Number(req.params.id);
    if (!Number.isInteger(srvId) || srvId <= 0) {
      return res.status(400).json({ error: 'Invalid service ID.' });
    }
    const payload = buildDbServicePayload(req.body || {});
    let { data, error } = await supabaseAdmin
      .from('service_packages')
      .update(payload)
      .eq('id', srvId)
      .select('*')
      .single();

    if (error && /column|schema cache/i.test(error.message)) {
      const retry = await supabaseAdmin
        .from('service_packages')
        .update(stripExtendedServiceCols(payload))
        .eq('id', srvId)
        .select('*')
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error) throw new Error(error.message);
    await safeInsertActivityLog(req.adminUser, 'update_service', 'service_packages', srvId, { title: data.title });
    res.json({ service: mapDbServiceToFrontend(data) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/services/:id', requireAdmin, async (req, res) => {
  try {
    const srvId = Number(req.params.id);
    if (!Number.isInteger(srvId) || srvId <= 0) {
      return res.status(400).json({ error: 'Invalid service ID.' });
    }
    const { error } = await supabaseAdmin
      .from('service_packages')
      .delete()
      .eq('id', srvId);

    if (error) throw new Error(error.message);
    await safeInsertActivityLog(req.adminUser, 'delete_service', 'service_packages', srvId);
    res.json({ deleted: true, id: srvId });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/admin/orders/:orderId', requireAdmin, async (req, res) => {
  try {
    const orderId = String(req.params.orderId || '').trim();
    const b = req.body || {};
    const paymentStatus = ['Pending', 'Verified', 'Rejected'].includes(b.payment_status)
      ? b.payment_status
      : 'Pending';
    const workStatus = WORK_STATUS_VALUES.includes(b.work_status)
      ? b.work_status
      : 'Pending';
    const adminNotes = String(b.admin_notes || '').trim().slice(0, 500);

    let sheetUpdated = false;
    let sheetErr = '';
    try {
      sheetUpdated = await updateSheetOrderStatus(orderId, {
        payment_status: paymentStatus,
        work_status: workStatus,
        admin_notes: adminNotes
      });
    } catch (sErr) {
      sheetErr = sErr?.message || 'Google Sheet update failed';
    }

    const updateFields = {
      payment_status: paymentStatus,
      work_status: workStatus,
      admin_notes: adminNotes,
      sheet_sync_status: sheetUpdated ? 'synced' : (sheetErr ? 'failed' : undefined),
      sheet_sync_error: sheetErr ? sheetErr.slice(0, 400) : (sheetUpdated ? '' : undefined)
    };
    Object.keys(updateFields).forEach(k => updateFields[k] === undefined && delete updateFields[k]);

    let { data: updated, error } = await supabaseAdmin
      .from('payment_orders')
      .update(updateFields)
      .eq('order_id', orderId)
      .select('*')
      .single();

    if (error && /sheet_sync_/i.test(error.message)) {
      const retry = await supabaseAdmin
        .from('payment_orders')
        .update({ payment_status: paymentStatus, work_status: workStatus, admin_notes: adminNotes })
        .eq('order_id', orderId)
        .select('*')
        .single();
      updated = retry.data;
      error = retry.error;
    }

    if (error) throw new Error(error.message);

    await safeInsertSheetLog(orderId, 'status_update', sheetUpdated ? 'synced' : 'failed', sheetErr, {
      payment_status: paymentStatus,
      work_status: workStatus
    });

    await safeInsertActivityLog(req.adminUser, 'update_order', 'payment_orders', orderId, {
      payment_status: paymentStatus,
      work_status: workStatus
    });

    if (updated?.user_id) {
      await safeInsertNotification({
        user_id: updated.user_id,
        type: 'order_update',
        title_bn: `অর্ডার ${orderId} আপডেট হয়েছে`,
        title_en: `Order ${orderId} updated`,
        body_bn: `পেমেন্ট: ${paymentStatus} | কাজের অবস্থা: ${workStatus}${adminNotes ? ` — ${adminNotes}` : ''}`,
        body_en: `Payment: ${paymentStatus} | Work Status: ${workStatus}${adminNotes ? ` — ${adminNotes}` : ''}`,
        related_order_id: orderId
      });
    }

    res.json({ order: updated, sheetUpdated, sheetError: sheetErr || null });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/orders/:orderId/retry-sheet-sync', requireAdmin, async (req, res) => {
  try {
    const orderId = String(req.params.orderId || '').trim();
    const { data: ord, error } = await supabaseAdmin
      .from('payment_orders')
      .select('*')
      .eq('order_id', orderId)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!ord) return res.status(404).json({ error: 'Order not found.' });

    let synced = await updateSheetOrderStatus(orderId, {
      payment_status: ord.payment_status || 'Pending',
      work_status: ord.work_status || 'Pending',
      admin_notes: ord.admin_notes || ''
    });
    if (!synced) {
      synced = await appendOrderToSheet({
        order_id: ord.order_id,
        client_code: ord.client_code,
        customer_name: ord.customer_name,
        phone_number: ord.phone_number,
        email: ord.email,
        payment_method: ord.payment_method,
        trx_id: ord.trx_id,
        amount: ord.amount,
        items: ord.items || [],
        payment_status: ord.payment_status || 'Pending',
        work_status: ord.work_status || 'Pending',
        admin_notes: ord.admin_notes || ''
      });
    }

    await supabaseAdmin
      .from('payment_orders')
      .update({ sheet_sync_status: synced ? 'synced' : 'failed', sheet_sync_error: synced ? '' : 'Sheets not configured' })
      .eq('order_id', orderId)
      .then(() => {}, () => {});

    await safeInsertSheetLog(orderId, 'manual_retry', synced ? 'synced' : 'failed', synced ? '' : 'Retry failed');
    res.json({ synced: Boolean(synced) });
  } catch (err) {
    await safeInsertSheetLog(req.params.orderId, 'manual_retry', 'failed', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/orders/:orderId/applications', requireAdmin, async (req, res) => {
  try {
    const orderId = String(req.params.orderId || '').trim();
    const { data: ord, error: ordErr } = await supabaseAdmin
      .from('payment_orders')
      .select('*')
      .eq('order_id', orderId)
      .maybeSingle();

    if (ordErr) throw new Error(ordErr.message);
    if (!ord) return res.status(404).json({ error: 'Order not found.' });

    const b = req.body || {};
    const title = String(b.job_title || '').trim();
    if (!title) return res.status(400).json({ error: 'Application title is required.' });

    const appCode = `${orderId}-A${Math.floor(10 + Math.random() * 89)}`;
    const insertRow = {
      order_id: orderId,
      user_id: ord.user_id,
      client_code: ord.client_code || '',
      app_code: appCode,
      service_category: String(b.service_category || 'govt_jobs').trim(),
      job_title: title,
      job_title_en: String(b.job_title_en || title).trim(),
      organization_name: String(b.organization_name || '').trim(),
      organization_name_en: String(b.organization_name_en || b.organization_name || '').trim(),
      portal_url: String(b.portal_url || '').trim(),
      deadline: String(b.deadline || '').trim(),
      fee: Math.max(0, Math.round(Number(b.fee || 0))),
      status: WORK_STATUS_VALUES.includes(b.status) ? b.status : 'Pending',
      expected_delivery_date: String(b.expected_delivery_date || '').trim()
    };

    const { data: created, error } = await supabaseAdmin
      .from('job_applications')
      .insert(insertRow)
      .select('*')
      .single();

    if (error) throw new Error(error.message);

    await supabaseAdmin.from('application_status_history').insert({
      application_id: created.id,
      order_id: orderId,
      old_status: '',
      new_status: created.status,
      note: 'Added by admin desk',
      changed_by: req.adminUser,
      is_visible_to_customer: true
    });

    await safeInsertActivityLog(req.adminUser, 'add_application', 'job_applications', created.id, { orderId, title });
    res.status(201).json({ application: created });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

async function recalculateParentOrderStatus(orderId, actor) {
  try {
    const { data: siblings } = await supabaseAdmin
      .from('job_applications')
      .select('status')
      .eq('order_id', orderId);
    if (!siblings || siblings.length === 0) return null;

    const statuses = siblings.map(s => s.status);
    const terminalSet = new Set(['Completed', 'Rejected', 'Cancelled', 'Refunded']);
    const allTerminal = statuses.every(st => terminalSet.has(st));
    let newWorkStatus = 'Processing';
    if (statuses.every(st => st === 'Pending' || st === 'Awaiting Payment')) {
      newWorkStatus = 'Pending';
    } else if (allTerminal) {
      newWorkStatus = statuses.some(st => st === 'Completed') ? 'Completed' : statuses[0];
    } else if (statuses.some(st => st === 'In Progress')) {
      newWorkStatus = 'In Progress';
    }

    await supabaseAdmin
      .from('payment_orders')
      .update({ work_status: newWorkStatus })
      .eq('order_id', orderId);

    updateSheetOrderStatus(orderId, { work_status: newWorkStatus }).catch(() => {});
    return newWorkStatus;
  } catch (_) {
    return null;
  }
}

app.patch('/api/admin/applications/:id', requireAdmin, async (req, res) => {
  try {
    const appId = String(req.params.id || '').trim();
    const { data: existing, error: findErr } = await supabaseAdmin
      .from('job_applications')
      .select('*')
      .eq('id', appId)
      .maybeSingle();

    if (findErr) throw new Error(findErr.message);
    if (!existing) return res.status(404).json({ error: 'Application item not found.' });

    const b = req.body || {};
    const nextStatus = WORK_STATUS_VALUES.includes(b.status) ? b.status : existing.status;
    const patch = {
      status: nextStatus,
      admin_note: b.admin_note !== undefined ? String(b.admin_note || '').trim().slice(0, 600) : existing.admin_note,
      customer_note: b.customer_note !== undefined ? String(b.customer_note || '').trim().slice(0, 600) : existing.customer_note,
      expected_delivery_date: b.expected_delivery_date !== undefined
        ? String(b.expected_delivery_date || '').trim().slice(0, 80)
        : existing.expected_delivery_date
    };
    if (nextStatus === 'Completed' && !existing.completed_at) {
      patch.completed_at = new Date().toISOString();
    }

    const { data: updated, error } = await supabaseAdmin
      .from('job_applications')
      .update(patch)
      .eq('id', appId)
      .select('*')
      .single();

    if (error) throw new Error(error.message);

    const timelineNote = String(b.timeline_note || patch.customer_note || '').trim();
    if (nextStatus !== existing.status || timelineNote) {
      await supabaseAdmin.from('application_status_history').insert({
        application_id: appId,
        order_id: existing.order_id,
        old_status: existing.status,
        new_status: nextStatus,
        note: timelineNote,
        changed_by: req.adminUser,
        is_visible_to_customer: b.is_visible_to_customer !== false
      });
    }

    const parentWork = await recalculateParentOrderStatus(existing.order_id, req.adminUser);
    await safeInsertActivityLog(req.adminUser, 'update_application', 'job_applications', appId, {
      orderId: existing.order_id,
      oldStatus: existing.status,
      newStatus: nextStatus
    });

    if (existing.user_id && b.is_visible_to_customer !== false) {
      await safeInsertNotification({
        user_id: existing.user_id,
        type: 'application_update',
        title_bn: `${existing.job_title} — স্ট্যাটাস: ${nextStatus}`,
        title_en: `${existing.job_title_en || existing.job_title} — Status: ${nextStatus}`,
        body_bn: timelineNote || `আপনার আবেদন (${existing.app_code}) এখন "${nextStatus}" অবস্থায় আছে।`,
        body_en: timelineNote || `Your application (${existing.app_code}) status is now "${nextStatus}".`,
        related_order_id: existing.order_id,
        related_application_id: appId
      });
    }

    res.json({ application: updated, orderWorkStatus: parentWork });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post(
  '/api/admin/applications/:id/delivery',
  requireAdmin,
  upload.single('confirmation_file'),
  async (req, res) => {
    try {
      const appId = String(req.params.id || '').trim();
      const { data: appRow, error: appErr } = await supabaseAdmin
        .from('job_applications')
        .select('*')
        .eq('id', appId)
        .maybeSingle();

      if (appErr) throw new Error(appErr.message);
      if (!appRow) return res.status(404).json({ error: 'Application not found.' });

      const b = req.body || {};
      const { data: existingDeliv } = await supabaseAdmin
        .from('application_deliveries')
        .select('*')
        .eq('application_id', appId)
        .maybeSingle();

      const rawPin = String(b.pin || '').trim();
      const rawPass = String(b.password || '').trim();
      if ((rawPin || rawPass) && !isCredentialCryptoConfigured()) {
        return res.status(500).json({ error: 'CREDENTIAL_ENCRYPTION_KEY is missing on Admin Desk server.' });
      }

      let confirmationDocId = b.confirmation_doc_id || existingDeliv?.confirmation_doc_id || null;
      if (req.file) {
        if (!isDriveConfigured()) {
          return res.status(503).json({ error: 'Google Drive credentials are not configured on Admin Desk server.' });
        }
        if (!DELIVERY_MIME_TYPES.has(req.file.mimetype)) {
          return res.status(400).json({ error: 'Confirmation file must be PDF, JPG, PNG, or WEBP.' });
        }
        const { data: profile } = await supabaseAdmin
          .from('profiles')
          .select('*')
          .eq('id', appRow.user_id)
          .maybeSingle();
        if (!profile) throw new Error('Customer profile not found for Drive upload.');

        const folders = await ensureClientFolders(profile, supabaseAdmin);
        const safeName = sanitizeFileName(req.file.originalname || `Confirmation_${appRow.app_code}.pdf`);
        const driveRes = await uploadBufferToDrive({
          parentFolderId: folders.docsFolderId,
          fileName: `${appRow.app_code}_${Date.now()}_${safeName}`,
          mimeType: req.file.mimetype,
          buffer: req.file.buffer
        });

        const docInsert = {
          user_id: appRow.user_id,
          client_code: profile.client_code || appRow.client_code,
          doc_type: 'delivery_confirmation',
          file_name: safeName,
          mime_type: req.file.mimetype,
          file_size: req.file.size,
          drive_file_id: driveRes.id,
          drive_folder_id: folders.docsFolderId,
          order_id: appRow.order_id,
          application_id: appId,
          uploaded_by: 'admin',
          doc_category: 'application_confirmation'
        };
        const { data: docRow, error: docErr } = await supabaseAdmin
          .from('client_documents')
          .insert(docInsert)
          .select('id')
          .single();
        if (docErr) throw new Error(docErr.message);
        confirmationDocId = docRow.id;
      }

      const pinEncrypted = rawPin ? encryptSecret(rawPin) : (existingDeliv?.pin_encrypted || '');
      const passEncrypted = rawPass ? encryptSecret(rawPass) : (existingDeliv?.password_encrypted || '');

      const delivPayload = {
        application_id: appId,
        order_id: appRow.order_id,
        user_id: appRow.user_id,
        portal_url: String(b.portal_url ?? existingDeliv?.portal_url ?? '').trim().slice(0, 400),
        app_user_id: String(b.app_user_id ?? existingDeliv?.app_user_id ?? '').trim().slice(0, 140),
        pin_encrypted: pinEncrypted,
        password_encrypted: passEncrypted,
        tracking_number: String(b.tracking_number ?? existingDeliv?.tracking_number ?? '').trim().slice(0, 140),
        payment_ref: String(b.payment_ref ?? existingDeliv?.payment_ref ?? '').trim().slice(0, 140),
        submitted_date: String(b.submitted_date ?? existingDeliv?.submitted_date ?? new Date().toISOString().slice(0, 10)).trim().slice(0, 40),
        instructions: String(b.instructions ?? existingDeliv?.instructions ?? '').trim().slice(0, 1000),
        confirmation_doc_id: confirmationDocId,
        delivered_at: new Date().toISOString()
      };

      const { data: savedDeliv, error: delivErr } = await supabaseAdmin
        .from('application_deliveries')
        .upsert(delivPayload, { onConflict: 'application_id' })
        .select('*')
        .single();

      if (delivErr) throw new Error(delivErr.message);

      if (String(b.mark_completed) !== 'false' && appRow.status !== 'Completed') {
        await supabaseAdmin
          .from('job_applications')
          .update({
            status: 'Completed',
            submitted_at: appRow.submitted_at || new Date().toISOString(),
            completed_at: new Date().toISOString()
          })
          .eq('id', appId);

        await supabaseAdmin.from('application_status_history').insert({
          application_id: appId,
          order_id: appRow.order_id,
          old_status: appRow.status,
          new_status: 'Completed',
          note: 'Application delivery details uploaded to client vault',
          changed_by: req.adminUser,
          is_visible_to_customer: true
        });
        await recalculateParentOrderStatus(appRow.order_id, req.adminUser);
      }

      if (appRow.user_id) {
        await safeInsertNotification({
          user_id: appRow.user_id,
          type: 'delivery_uploaded',
          title_bn: `${appRow.job_title} — আবেদন সম্পন্ন ও ডেলিভারি রেডি`,
          title_en: `${appRow.job_title_en || appRow.job_title} — Delivery Ready`,
          body_bn: `আপনার ড্যাশবোর্ডের Orders & Tracking সেকশনে ইউজার আইডি ও কনফার্মেশন কপি যুক্ত করা হয়েছে।`,
          body_en: `Your User ID, encrypted credentials, and confirmation copy are now available in Orders & Tracking.`,
          related_order_id: appRow.order_id,
          related_application_id: appId
        });
      }

      await safeInsertActivityLog(req.adminUser, 'upload_delivery', 'application_deliveries', appId, {
        orderId: appRow.order_id,
        hasDoc: Boolean(confirmationDocId),
        hasPin: Boolean(pinEncrypted),
        hasPassword: Boolean(passEncrypted)
      });

      res.json({
        delivery: {
          id: savedDeliv.id,
          application_id: savedDeliv.application_id,
          portal_url: savedDeliv.portal_url,
          app_user_id: savedDeliv.app_user_id,
          has_pin: Boolean(savedDeliv.pin_encrypted),
          has_password: Boolean(savedDeliv.password_encrypted),
          tracking_number: savedDeliv.tracking_number,
          payment_ref: savedDeliv.payment_ref,
          submitted_date: savedDeliv.submitted_date,
          instructions: savedDeliv.instructions,
          confirmation_doc_id: savedDeliv.confirmation_doc_id,
          delivered_at: savedDeliv.delivered_at
        }
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }
);

app.patch('/api/admin/reviews/:id', requireAdmin, async (req, res) => {
  try {
    const revId = String(req.params.id || '').trim();
    const b = req.body || {};
    const patch = {};
    if (b.is_approved !== undefined) patch.is_approved = Boolean(b.is_approved);
    if (b.admin_reply !== undefined) patch.admin_reply = String(b.admin_reply || '').trim().slice(0, 600);

    const { data: updated, error } = await supabaseAdmin
      .from('service_reviews')
      .update(patch)
      .eq('id', revId)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    await safeInsertActivityLog(req.adminUser, 'moderate_review', 'service_reviews', revId, patch);
    res.json({ review: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

function buildPromoPayload(b = {}) {
  const code = String(b.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
  if (!code || code.length < 2) {
    throw new Error('Promo code must be at least 2 alphanumeric characters (e.g. SAVE20).');
  }
  const discountType = b.discount_type === 'percent' ? 'percent' : 'fixed';
  const rawVal = Math.round(Number(b.discount_value || 0));
  if (!Number.isFinite(rawVal) || rawVal <= 0) {
    throw new Error('Discount value must be greater than 0.');
  }
  const discountValue = discountType === 'percent' ? Math.min(100, rawVal) : rawVal;
  const maxDiscount = b.max_discount ? Math.max(1, Math.round(Number(b.max_discount))) : null;
  const minOrder = Math.max(0, Math.round(Number(b.min_order_amount || 0)));
  const usageLimit = b.usage_limit ? Math.max(1, Math.round(Number(b.usage_limit))) : null;
  const expiresAt = b.expires_at ? new Date(b.expires_at).toISOString() : null;

  return {
    code,
    description: String(b.description || '').trim().slice(0, 200),
    discount_type: discountType,
    discount_value: discountValue,
    max_discount: discountType === 'percent' ? maxDiscount : null,
    min_order_amount: minOrder,
    usage_limit: usageLimit,
    expires_at: expiresAt,
    is_active: b.is_active !== false
  };
}

app.post('/api/admin/promos', requireAdmin, async (req, res) => {
  try {
    const payload = buildPromoPayload(req.body || {});
    const { data, error } = await supabaseAdmin
      .from('promo_codes')
      .insert(payload)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    await safeInsertActivityLog(req.adminUser, 'create_promo', 'promo_codes', data.id, { code: data.code });
    res.status(201).json({ promo: data });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/admin/promos/:id', requireAdmin, async (req, res) => {
  try {
    const promoId = Number(req.params.id);
    if (!Number.isInteger(promoId) || promoId <= 0) {
      return res.status(400).json({ error: 'Invalid promo ID.' });
    }
    const payload = buildPromoPayload(req.body || {});
    const { data, error } = await supabaseAdmin
      .from('promo_codes')
      .update(payload)
      .eq('id', promoId)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    await safeInsertActivityLog(req.adminUser, 'update_promo', 'promo_codes', promoId, { code: data.code });
    res.json({ promo: data });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/promos/:id', requireAdmin, async (req, res) => {
  try {
    const promoId = Number(req.params.id);
    if (!Number.isInteger(promoId) || promoId <= 0) {
      return res.status(400).json({ error: 'Invalid promo ID.' });
    }
    const { error } = await supabaseAdmin
      .from('promo_codes')
      .delete()
      .eq('id', promoId);

    if (error) throw new Error(error.message);
    await safeInsertActivityLog(req.adminUser, 'delete_promo', 'promo_codes', promoId);
    res.json({ deleted: true, id: promoId });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/admin/documents/:id/file', requireAdmin, async (req, res) => {
  try {
    const { data: doc, error } = await supabaseAdmin
      .from('client_documents')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });

    const { stream } = await getDriveFileStream(doc.drive_file_id);
    const inline = req.query.inline === '1';
    const safeName = sanitizeFileName(doc.file_name);

    res.setHeader('Content-Type', doc.mime_type);
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`
    );
    res.setHeader('Cache-Control', 'private, no-store');

    stream.on('error', () => {
      if (!res.headersSent) res.status(502).end('Failed to read file from Drive');
    });
    stream.pipe(res);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function buildClientProfilePayload(b = {}) {
  const app = b.application_data && typeof b.application_data === 'object' && !Array.isArray(b.application_data)
    ? b.application_data
    : {};
  const payload = {
    full_name: String(b.full_name ?? app.name ?? '').trim().slice(0, 140),
    mobile_number: String(b.mobile_number ?? app.phone ?? '').trim().slice(0, 32),
    date_of_birth: b.date_of_birth || app.dob ? String(b.date_of_birth || app.dob).slice(0, 10) : null,
    nid_number: String(b.nid_number ?? app.nid ?? '').trim().slice(0, 60),
    gender: String(b.gender ?? app.gender ?? '').trim().slice(0, 24),
    highest_education: String(b.highest_education ?? app.education ?? '').trim().slice(0, 60),
    district: String(b.district ?? app.district ?? '').trim().slice(0, 80),
    ssc_result_board: String(b.ssc_result_board ?? '').trim().slice(0, 140),
    hsc_result_board: String(b.hsc_result_board ?? '').trim().slice(0, 140),
    graduation_details: String(b.graduation_details ?? '').trim().slice(0, 200),
    full_address: String(b.full_address ?? '').trim().slice(0, 400),
    application_data: app
  };
  return payload;
}

app.post('/api/admin/clients', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const email = String(b.email || b.application_data?.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid client email is required.' });
    }

    let { data: existingProf } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .ilike('email', email)
      .maybeSingle();

    let userId = existingProf?.id || null;
    if (!userId) {
      const { data: createdUser, error: uErr } = await supabaseAdmin.auth.admin.createUser({
        email,
        email_confirm: true,
        user_metadata: {
          full_name: String(b.full_name ?? b.application_data?.name ?? '').trim()
        }
      });
      if (uErr) {
        const { data: listed } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
        const matched = (listed?.users || []).find(u => String(u.email || '').toLowerCase() === email);
        if (!matched) throw new Error(uErr.message);
        userId = matched.id;
      } else {
        userId = createdUser.user.id;
      }
    }

    const payload = buildClientProfilePayload(b);
    payload.email = email;
    if (payload.application_data) payload.application_data.email = email;

    const { data: updated, error } = await supabaseAdmin
      .from('profiles')
      .update(payload)
      .eq('id', userId)
      .select('*')
      .single();

    if (error && /application_data/i.test(error.message)) {
      delete payload.application_data;
      const retry = await supabaseAdmin.from('profiles').update(payload).eq('id', userId).select('*').single();
      if (retry.error) throw new Error(retry.error.message);
      return res.status(201).json({ profile: retry.data });
    }

    if (error) throw new Error(error.message);
    res.status(201).json({ profile: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/admin/clients/:userId', requireAdmin, async (req, res) => {
  try {
    const userId = String(req.params.userId || '').trim();
    if (!userId) return res.status(400).json({ error: 'Invalid client ID.' });

    const payload = buildClientProfilePayload(req.body || {});
    const { data: updated, error } = await supabaseAdmin
      .from('profiles')
      .update(payload)
      .eq('id', userId)
      .select('*')
      .single();

    if (error && /application_data/i.test(error.message)) {
      delete payload.application_data;
      const retry = await supabaseAdmin.from('profiles').update(payload).eq('id', userId).select('*').single();
      if (retry.error) throw new Error(retry.error.message);
      return res.json({ profile: retry.data });
    }

    if (error) throw new Error(error.message);
    res.json({ profile: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

function buildSlotPayload(b = {}, includeKey = true) {
  const titleBn = String(b.title_bn || '').trim();
  if (!titleBn) throw new Error('Slot title (Bangla) is required.');
  const titleEn = String(b.title_en || titleBn).trim();
  const acceptedKind = b.accepted_kind === 'image' ? 'image' : 'image_pdf';
  const maxMb = Math.min(5, Math.max(1, Math.round(Number(b.max_mb || 5) || 5)));
  const targetUserId = b.target_user_id ? String(b.target_user_id).trim() : null;

  const payload = {
    title_bn: titleBn,
    title_en: titleEn,
    description_bn: String(b.description_bn || '').trim(),
    description_en: String(b.description_en || b.description_bn || '').trim(),
    accepted_kind: acceptedKind,
    max_mb: maxMb,
    target_user_id: targetUserId || null,
    sort_order: Math.max(0, Math.round(Number(b.sort_order ?? 10) || 0)),
    is_active: b.is_active !== false
  };

  if (includeKey) {
    let rawKey = String(b.slot_key || titleEn || 'custom_doc')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48);
    if (!/^[a-z0-9_]{2,}$/.test(rawKey)) {
      rawKey = `slot_${Date.now()}`;
    } else if (!b.slot_key) {
      rawKey = `${rawKey}_${String(Date.now()).slice(-4)}`;
    }
    payload.slot_key = rawKey.slice(0, 64);
  }
  return payload;
}

app.post('/api/admin/slots', requireAdmin, async (req, res) => {
  try {
    const payload = buildSlotPayload(req.body || {}, true);
    const { data, error } = await supabaseAdmin
      .from('document_slots')
      .insert(payload)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    res.status(201).json({ slot: data });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/admin/slots/:id', requireAdmin, async (req, res) => {
  try {
    const slotId = Number(req.params.id);
    if (!Number.isInteger(slotId) || slotId <= 0) {
      return res.status(400).json({ error: 'Invalid slot ID.' });
    }
    const payload = buildSlotPayload(req.body || {}, false);
    const { data, error } = await supabaseAdmin
      .from('document_slots')
      .update(payload)
      .eq('id', slotId)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    res.json({ slot: data });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/slots/:id', requireAdmin, async (req, res) => {
  try {
    const slotId = Number(req.params.id);
    if (!Number.isInteger(slotId) || slotId <= 0) {
      return res.status(400).json({ error: 'Invalid slot ID.' });
    }
    const { error } = await supabaseAdmin
      .from('document_slots')
      .delete()
      .eq('id', slotId);

    if (error) throw new Error(error.message);
    res.json({ deleted: true, id: slotId });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const reqPath = req.path === '/' ? '/index.html' : req.path;
  if (!PUBLIC_FILES.has(reqPath)) {
    return res.status(404).send('Not found');
  }
  const rel = reqPath === '/favicon.ico' ? 'logo.svg' : reqPath.slice(1);
  const candidates = [
    path.join(__dirname, 'public', rel),
    path.join(process.cwd(), 'public', rel)
  ];
  const found = candidates.find(p => fs.existsSync(p));
  if (!found) {
    return res.status(404).send('Static asset not found');
  }
  if (reqPath === '/favicon.ico') res.type('image/svg+xml');
  return res.sendFile(found);
});

app.use((err, req, res, _next) => {
  res.status(500).json({ error: err?.message || 'Unexpected server error' });
});

if (require.main === module && !process.env.VERCEL) {
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`Private Management Desk running at http://localhost:${PORT}`);
  });
}

module.exports = app;

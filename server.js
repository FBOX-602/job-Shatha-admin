require('dotenv').config();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const { getDriveFileStream } = require('./lib/driveStorage');
const { updateSheetOrderStatus } = require('./lib/sheetsStorage');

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
  return {
    id: Number(row.id),
    org: row.org || '',
    orgEn: row.org_en || row.org || '',
    short: row.short_name || '',
    shortEn: row.short_en || row.short_name || '',
    title: row.title || '',
    titleEn: row.title_en || row.title || '',
    ministry: row.ministry || '',
    ministryEn: row.ministry_en || row.ministry || '',
    category: row.category || 'admin',
    vacancies: row.vacancies || '',
    vacanciesEn: row.vacancies_en || row.vacancies || '',
    grade: row.grade || '',
    gradeEn: row.grade_en || row.grade || '',
    salary: row.salary || '',
    salaryEn: row.salary_en || row.salary || '',
    start: row.start_date || '',
    startEn: row.start_en || row.start_date || '',
    end: row.end_date || '',
    endEn: row.end_en || row.end_date || '',
    deadline: row.deadline || row.end_date || '',
    deadlineEn: row.deadline_en || row.end_en || row.end_date || '',
    status: row.status === 'soon' ? 'soon' : 'open',
    fee: Number(row.fee ?? 99),
    description: row.description || '',
    descriptionEn: row.description_en || row.description || '',
    requirements: Array.isArray(row.requirements) ? row.requirements : [],
    requirementsEn: Array.isArray(row.requirements_en) ? row.requirements_en : [],
    duties: row.duties || '',
    dutiesEn: row.duties_en || row.duties || '',
    official: row.official_url || '#',
    isActive: row.is_active !== false
  };
}

function parseLinesField(val) {
  if (Array.isArray(val)) return val.map(v => String(v).trim()).filter(Boolean);
  return String(val || '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);
}

function buildDbJobPayload(b) {
  const title = String(b.title || '').trim();
  const org = String(b.org || '').trim();
  const shortName = String(b.short || '').trim() || org.slice(0, 12);
  if (!title || !org) {
    throw new Error('Title and Organization are required.');
  }

  const category = ['admin', 'education', 'health', 'finance'].includes(b.category) ? b.category : 'admin';
  const status = b.status === 'soon' ? 'soon' : 'open';
  const fee = Math.max(0, Math.round(Number(b.fee ?? 99) || 0));
  const endDate = String(b.end || b.deadline || '').trim();
  const endEn = String(b.endEn || b.deadlineEn || endDate).trim();
  const reqBn = parseLinesField(b.requirements);
  const reqEn = parseLinesField(b.requirementsEn);

  return {
    org,
    org_en: String(b.orgEn || org).trim(),
    short_name: shortName,
    short_en: String(b.shortEn || shortName).trim(),
    title,
    title_en: String(b.titleEn || title).trim(),
    ministry: String(b.ministry || '').trim(),
    ministry_en: String(b.ministryEn || b.ministry || '').trim(),
    category,
    vacancies: String(b.vacancies || '').trim(),
    vacancies_en: String(b.vacanciesEn || b.vacancies || '').trim(),
    grade: String(b.grade || '').trim(),
    grade_en: String(b.gradeEn || b.grade || '').trim(),
    salary: String(b.salary || '').trim(),
    salary_en: String(b.salaryEn || b.salary || '').trim(),
    start_date: String(b.start || '').trim(),
    start_en: String(b.startEn || b.start || '').trim(),
    end_date: endDate,
    end_en: endEn,
    deadline: String(b.deadline || endDate).trim(),
    deadline_en: String(b.deadlineEn || endEn).trim(),
    status,
    fee,
    description: String(b.description || '').trim(),
    description_en: String(b.descriptionEn || b.description || '').trim(),
    requirements: reqBn,
    requirements_en: reqEn.length > 0 ? reqEn : reqBn,
    duties: String(b.duties || '').trim(),
    duties_en: String(b.dutiesEn || b.duties || '').trim(),
    official_url: String(b.official || '#').trim() || '#',
    is_active: b.isActive !== false
  };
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
    isActive: row.is_active !== false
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
    is_active: b.isActive !== false
  };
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
    const [jobsRes, servicesRes, ordersRes, profilesRes, docsRes] = await Promise.all([
      supabaseAdmin.from('job_circulars').select('*').order('id', { ascending: false }),
      supabaseAdmin
        .from('service_packages')
        .select('*')
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
      supabaseAdmin.from('payment_orders').select('*').order('created_at', { ascending: false }),
      supabaseAdmin
        .from('profiles')
        .select('id, client_code, full_name, mobile_number, email, district, highest_education, created_at')
        .order('created_at', { ascending: false }),
      supabaseAdmin
        .from('client_documents')
        .select('id, user_id, client_code, doc_type, file_name, mime_type, file_size, created_at')
        .order('created_at', { ascending: false })
    ]);

    res.json({
      username: req.adminUser,
      jobs: (jobsRes.data || []).map(mapDbJobToFrontend),
      jobsError: jobsRes.error?.message || null,
      services: (servicesRes.data || []).map(mapDbServiceToFrontend),
      servicesError: servicesRes.error?.message || null,
      orders: ordersRes.data || [],
      profiles: profilesRes.data || [],
      documents: docsRes.data || []
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/jobs', requireAdmin, async (req, res) => {
  try {
    const payload = buildDbJobPayload(req.body || {});
    const { data, error } = await supabaseAdmin
      .from('job_circulars')
      .insert(payload)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    res.status(201).json({ job: mapDbJobToFrontend(data) });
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
    const payload = buildDbJobPayload(req.body || {});
    const { data, error } = await supabaseAdmin
      .from('job_circulars')
      .update(payload)
      .eq('id', jobId)
      .select('*')
      .single();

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
    const { data, error } = await supabaseAdmin
      .from('service_packages')
      .insert(payload)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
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
    const { data, error } = await supabaseAdmin
      .from('service_packages')
      .update(payload)
      .eq('id', srvId)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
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
    const workStatus = ['Pending', 'In Progress', 'Completed', 'Rejected'].includes(b.work_status)
      ? b.work_status
      : 'Pending';
    const adminNotes = String(b.admin_notes || '').trim().slice(0, 500);

    const { data: updated, error } = await supabaseAdmin
      .from('payment_orders')
      .update({
        payment_status: paymentStatus,
        work_status: workStatus,
        admin_notes: adminNotes
      })
      .eq('order_id', orderId)
      .select('*')
      .single();

    if (error) throw new Error(error.message);

    let sheetUpdated = false;
    try {
      sheetUpdated = await updateSheetOrderStatus(orderId, {
        payment_status: paymentStatus,
        work_status: workStatus,
        admin_notes: adminNotes
      });
    } catch (_) {}

    res.json({ order: updated, sheetUpdated });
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

app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const reqPath = req.path === '/' ? '/index.html' : req.path;
  if (!PUBLIC_FILES.has(reqPath)) {
    return res.status(404).send('Not found');
  }
  const rel = reqPath.slice(1);
  const candidates = [
    path.join(__dirname, 'public', rel),
    path.join(process.cwd(), 'public', rel)
  ];
  const found = candidates.find(p => fs.existsSync(p));
  if (!found) {
    return res.status(404).send('Static asset not found');
  }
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

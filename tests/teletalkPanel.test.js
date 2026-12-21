const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// ---- Fake Supabase backend (select chains for /overview, insert, update) --
let activeBackend;

function queryFor(table, backend, mode, payload) {
  const query = {
    select() { return query; },
    order() { return query; },
    limit() { return query; },
    eq() { return query; },
    single() {
      return Promise.resolve().then(() => {
        if (mode === 'insert') {
          backend.state.inserts.push({ table, rows: Array.isArray(payload) ? payload : [payload] });
          const inserted = (Array.isArray(payload) ? payload : [payload]).map(row => ({ ...row, id: 501 }));
          return { data: inserted[0], error: null };
        }
        backend.state.updates.push(payload);
        return { data: { id: 501, job_code: 'GJOB2026001', source: 'teletalk', external_id: 98765, ...payload }, error: null };
      });
    },
    then(resolve, reject) {
      return Promise.resolve().then(() => {
        if (mode === 'insert') {
          backend.state.inserts.push({ table, rows: Array.isArray(payload) ? payload : [payload] });
          const inserted = (Array.isArray(payload) ? payload : [payload]).map(row => ({ ...row, id: 501 }));
          return { data: inserted, error: null };
        }
        if (mode === 'update') {
          backend.state.updates.push(payload);
          return { data: [{ id: 501, ...payload }], error: null };
        }
        return { data: table === 'job_circulars' ? backend.state.jobs : [], error: null };
      }).then(resolve, reject);
    }
  };
  return query;
}

function makeBackend(jobs = []) {
  const backend = {
    state: { jobs, inserts: [], updates: [] },
    from(table) {
      return {
        select: () => queryFor(table, backend, 'select'),
        insert: (rows) => queryFor(table, backend, 'insert', rows),
        update: (payload) => queryFor(table, backend, 'update', payload)
      };
    }
  };
  return backend;
}

const supabaseClient = { from: (...args) => activeBackend.from(...args) };

const supabasePath = require.resolve('@supabase/supabase-js');
const supabaseModule = require(supabasePath);
require.cache[supabasePath].exports = {
  ...supabaseModule,
  createClient: () => supabaseClient
};

const salt = crypto.randomBytes(16);
const passwordHash = crypto.scryptSync('test-password', salt, 64);
process.env.ADMIN_USERNAME = 'admin@example.com';
process.env.ADMIN_PASSWORD_HASH = `scrypt$${salt.toString('hex')}$${passwordHash.toString('hex')}`;
process.env.ADMIN_TOKEN_SECRET = 'a'.repeat(64);
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role';

let server;
let baseUrl;
let token;

before(async () => {
  const app = require('../server');
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const loginResponse = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin@example.com', password: 'test-password' })
  });
  assert.equal(loginResponse.status, 200);
  token = (await loginResponse.json()).token;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

async function request(pathname, { method = 'GET', body } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (body) headers['Content-Type'] = 'application/json';
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
}

const teletalkRow = {
  id: 501,
  org: 'বাংলাদেশ পুলিশ',
  org_en: 'Bangladesh Police',
  short_name: 'পুলিশ',
  short_en: 'Police',
  title: 'কনস্টেবল',
  title_en: 'Constable',
  ministry: '',
  ministry_en: '',
  category: 'admin',
  vacancies: '৫০০০টি',
  vacancies_en: '5000',
  grade: '',
  grade_en: '',
  salary: '',
  salary_en: '',
  start_date: '০১ ডিসেম্বর ২০২৬',
  start_en: '01 Dec 2026',
  end_date: '২০ ডিসেম্বর ২০২০',
  end_en: '20 Dec 2020',
  deadline: '২০ ডিসেম্বর ২০২০',
  deadline_en: '20 Dec 2020',
  status: 'soon',
  fee: 99,
  description: '',
  description_en: '',
  requirements: [],
  requirements_en: [],
  duties: '',
  duties_en: '',
  official_url: 'https://bpsc.teletalk.com.bd',
  is_active: true,
  job_code: 'GJOB2026001',
  source: 'teletalk',
  external_id: 98765,
  source_url: 'https://alljobs.teletalk.com.bd/jobs/government/12?jobId=98765',
  source_label: 'AllJobs by Teletalk',
  imported_at: '2026-12-20T00:00:00.000Z'
};

const manualRow = {
  id: 502,
  org: 'হাতে তৈরি প্রতিষ্ঠান',
  org_en: 'Handmade Org',
  title: 'অফিস সহকারী',
  title_en: 'Office Assistant',
  ministry: 'হাতে তৈরি মন্ত্রণালয়',
  ministry_en: 'Handmade Ministry',
  category: 'admin',
  vacancies: '',
  vacancies_en: '',
  start_date: '০১ ডিসেম্বর ২০২৬',
  start_en: '01 Dec 2026',
  end_date: '৩১ ডিসেম্বর ২০২৬',
  end_en: '31 Dec 2026',
  deadline: '৩১ ডিসেম্বর ২০২৬',
  deadline_en: '31 Dec 2026',
  status: 'open',
  fee: 150,
  description: '',
  description_en: '',
  requirements: [],
  requirements_en: [],
  official_url: '#',
  is_active: true
};

test('teletalk public cards in the shared job_circulars table', async (t) => {
  await t.test('overview passes provenance through and falls back to org when ministry is empty', async () => {
    activeBackend = makeBackend([teletalkRow, manualRow]);
    const response = await request('/api/admin/overview');
    assert.equal(response.status, 200);
    const data = await response.json();
    const teletalk = data.jobs.find(j => j.id === 501);
    assert.equal(teletalk.source, 'teletalk');
    assert.equal(teletalk.externalId, 98765);
    assert.equal(teletalk.sourceLabel, 'AllJobs by Teletalk');
    assert.match(teletalk.sourceUrl, /alljobs\.teletalk\.com\.bd/);
    assert.equal(teletalk.importedAt, '2026-12-20T00:00:00.000Z');
    assert.equal(teletalk.jobCode, 'GJOB2026001');
    assert.equal(teletalk.vacancies, '৫০০০টি');
    assert.equal(teletalk.ministryCompanyName, 'বাংলাদেশ পুলিশ');
    assert.equal(teletalk.lifecycleStatus, 'expired');

    const manual = data.jobs.find(j => j.id === 502);
    assert.equal(manual.source, null);
    assert.equal(manual.externalId, null);
    assert.equal(manual.fee, 150);
  });

  await t.test('a fee-only edit omits every long-form field instead of wiping it', async () => {
    activeBackend = makeBackend([teletalkRow]);
    const response = await request('/api/admin/jobs/501', {
      method: 'PUT',
      body: {
        jobDesignation: 'কনস্টেবল',
        jobDesignationEn: 'Constable',
        ministryCompanyName: 'বাংলাদেশ পুলিশ',
        ministryCompanyNameEn: 'Bangladesh Police',
        fee: 150,
        isActive: true
      }
    });
    assert.equal(response.status, 200);
    const payload = activeBackend.state.updates[0];
    assert.equal(payload.fee, 150);
    for (const column of ['vacancies', 'vacancies_en', 'salary', 'salary_en', 'description', 'description_en', 'requirements', 'requirements_en', 'duties', 'duties_en', 'short_name', 'short_en', 'category', 'status', 'job_code', 'source', 'external_id', 'source_url', 'source_label', 'imported_at']) {
      assert.equal(Object.hasOwn(payload, column), false, `${column} must be omitted`);
    }
  });

  await t.test('hide/publish toggle (full frontend job) preserves vacancies, status and fee change', async () => {
    activeBackend = makeBackend([teletalkRow]);
    const response = await request('/api/admin/jobs/501', {
      method: 'PUT',
      body: {
        jobDesignation: 'কনস্টেবল',
        jobDesignationEn: 'Constable',
        ministryCompanyName: 'বাংলাদেশ পুলিশ',
        ministryCompanyNameEn: 'Bangladesh Police',
        applyStartDate: teletalkRow.start_date,
        applyStartDateEn: teletalkRow.start_en,
        applyEndDate: teletalkRow.end_date,
        applyEndDateEn: teletalkRow.end_en,
        ministryApplicationLink: teletalkRow.official_url,
        fee: 150,
        isActive: false,
        category: 'admin',
        status: 'soon',
        shortName: 'পুলিশ',
        shortEn: 'Police',
        vacancies: '৫০০০টি',
        vacanciesEn: '5000',
        description: '',
        descriptionEn: '',
        requirements: [],
        requirementsEn: [],
        duties: '',
        dutiesEn: '',
        source: 'teletalk',
        externalId: 98765
      }
    });
    assert.equal(response.status, 200);
    const payload = activeBackend.state.updates[0];
    assert.equal(payload.fee, 150);
    assert.equal(payload.vacancies, '৫০০০টি');
    assert.equal(payload.vacancies_en, '5000');
    assert.equal(payload.status, 'soon');
    assert.equal(payload.category, 'admin');
    assert.equal(payload.short_name, 'পুলিশ');
    assert.equal(payload.is_active, false);
    assert.equal(Object.hasOwn(payload, 'job_code'), false);
    assert.equal(Object.hasOwn(payload, 'source'), false);
    assert.equal(Object.hasOwn(payload, 'external_id'), false);
  });

  await t.test('plain single insert keeps the historic empty defaults', async () => {
    activeBackend = makeBackend([]);
    const response = await request('/api/admin/jobs', {
      method: 'POST',
      body: {
        jobDesignation: 'Single',
        ministryCompanyName: 'Ministry',
        fee: 99,
        isActive: true
      }
    });
    assert.equal(response.status, 201);
    const row = activeBackend.state.inserts[0].rows[0];
    assert.equal(row.vacancies, '');
    assert.equal(row.description, '');
    assert.deepEqual(row.requirements, []);
    assert.equal(row.status, 'open');
    assert.equal(row.category, 'admin');
  });

  await t.test('panel UI has the Teletalk badge, source filter and expiry filters', async () => {
    const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const script = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
    const css = fs.readFileSync(path.join(__dirname, '../public/style.css'), 'utf8');
    assert.match(html, /id="jobSourceFilter"/);
    assert.match(html, /value="teletalk">Teletalk \(AllJobs\)</);
    assert.match(html, /value="manual"/);
    assert.match(html, /value="expired">মেয়াদ শেষ</);
    assert.match(script, /badge-teletalk/);
    assert.match(script, /jobSourceFilter/);
    assert.match(script, /sourceFilter === 'teletalk'/);
    assert.match(script, /PRESERVED_JOB_FIELDS/);
    assert.match(script, /'vacancies'/);
    assert.match(css, /\.badge-teletalk/);
  });
});

test('detailed importer stamps teletalk provenance safely', async (t) => {
  const { mapCircularToDb } = require('../importer/mapper');
  const dbImporter = require('../importer/dbImporter');

  const details = {
    id: 98765,
    job_id: 'GJOB2026001',
    job_title: 'Constable',
    job_title_bn: 'কনস্টেবল',
    vacancy: '5000',
    published_date: '2026-12-01',
    deadline_date: '2026-12-31',
    application_site: 'https://bpsc.teletalk.com.bd',
    organization_id: 12,
    job_utilities_govtorganization: {
      id: 12,
      name: 'Bangladesh Police',
      name_bn: 'বাংলাদেশ পুলিশ',
      short_name: 'Police',
      website: ''
    }
  };
  const extractedPdf = {
    positions: [{
      serial: 1,
      titleBn: 'কনস্টেবল',
      titleEn: 'Constable',
      vacanciesBn: '৫০০০টি',
      vacanciesEn: '5000',
      gradeBn: '',
      gradeEn: '',
      salaryBn: '',
      salaryEn: '',
      requirementsBn: ['শিক্ষাগত যোগ্যতা অনুযায়ী'],
      requirementsEn: ['As per qualification'],
      dutiesBn: '',
      dutiesEn: '',
      examFeeBdt: 56
    }],
    memoNo: '',
    applyUrl: '',
    organizationBn: '',
    organizationEn: '',
    ministryBn: '',
    ministryEn: ''
  };
  const mapped = mapCircularToDb({
    details,
    orgInfo: {},
    sourceUrl: 'https://alljobs.teletalk.com.bd/jobs/government/12?jobId=98765',
    pdfUrl: 'https://alljobs.teletalk.com.bd/media/ad.pdf',
    pdfSha256: 'abc123',
    extractedPdf,
    serviceFee: 99
  });

  await t.test('mapper stamps source, external_id, job_code and source_url', async () => {
    assert.equal(mapped.dbPayload.source, 'teletalk');
    assert.equal(mapped.dbPayload.external_id, 98765);
    assert.equal(mapped.dbPayload.job_code, 'GJOB2026001');
    assert.equal(mapped.dbPayload.source_label, 'AllJobs by Teletalk');
    assert.match(mapped.dbPayload.source_url, /jobId=98765/);
    assert.ok(mapped.dbPayload.imported_at);
    assert.equal(mapped.dbPayload.is_active, false);
  });

  await t.test('an existing teletalk public card is a duplicate, never a second row', async () => {
    const existingRows = [{
      id: 9,
      job_code: 'GJOB2026001',
      source: 'teletalk',
      external_id: 98765,
      org: 'বাংলাদেশ পুলিশ',
      org_en: 'Bangladesh Police',
      title: 'কনস্টেবল',
      title_en: 'Constable',
      deadline_en: '31 Dec 2026',
      vacancies_en: '5000',
      description: '',
      description_en: 'Source Ref: GJOB2026001',
      official_url: 'https://bpsc.teletalk.com.bd',
      is_active: true
    }];
    const dup = dbImporter.findDuplicateInDb(existingRows, mapped);
    assert.equal(dup.row.id, 9);
    assert.equal(dup.matchReason, 'external_id');

    const calls = [];
    const fakeSupabase = {
      from() {
        return {
          insert(rows) { calls.push(['insert', rows]); return { select() { return this; }, single: async () => ({ data: { id: 99 }, error: null }) }; },
          update(payload) { calls.push(['update', payload]); return { eq() { return this; }, select() { return this; }, single: async () => ({ data: { id: 9 }, error: null }) }; }
        };
      }
    };
    const result = await dbImporter.saveDraftCircular({
      supabaseAdmin: fakeSupabase,
      existingRows,
      ledger: { records: {} },
      mapped,
      dryRun: false
    });
    assert.equal(result.outcome, 'DUPLICATE');
    assert.equal(result.dbId, 9);
    assert.equal(calls.length, 0);
  });

  await t.test('insert retries without teletalk columns before the migration is applied', async () => {
    const inserted = [];
    const fakeSupabase = {
      from() {
        return {
          insert(rows) {
            inserted.push(rows);
            const firstTry = inserted.length === 1;
            return {
              select() { return this; },
              single: async () => (firstTry
                ? { data: null, error: { code: 'PGRST204', message: 'Could not find the source column in the schema cache' } }
                : { data: { id: 77, is_active: false }, error: null })
            };
          }
        };
      }
    };
    const result = await dbImporter.saveDraftCircular({
      supabaseAdmin: fakeSupabase,
      existingRows: [],
      ledger: { records: {} },
      mapped,
      dryRun: false
    });
    assert.equal(result.outcome, 'SAVED_AS_DRAFT');
    assert.equal(inserted.length, 2);
    assert.equal(inserted[0].source, 'teletalk');
    for (const column of dbImporter.TELETALK_COLUMNS) {
      assert.equal(Object.hasOwn(inserted[1], column), false, `${column} stripped on retry`);
    }
  });

  await t.test('stripTeletalkColumns keeps content fields', async () => {
    const stripped = dbImporter.stripTeletalkColumns({ title: 'x', fee: 99, source: 'teletalk', job_code: 'GJOB1' });
    assert.deepEqual(stripped, { title: 'x', fee: 99 });
  });
});

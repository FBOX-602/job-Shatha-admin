const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

let activeBackend;

function makeBackend(overrides = {}) {
  const state = {
    inserts: [],
    rpcCalls: [],
    rows: [],
    nextId: 1,
    codeSeq: 1
  };

  return {
    state,
    async rpc(name, args) {
      state.rpcCalls.push({ name, args });
      if (overrides.rpc) return overrides.rpc({ state, args, call: state.rpcCalls.length });
      const codes = Array.from({ length: args.p_count }, () => (
        `JOB-2026-${String(state.codeSeq++).padStart(4, '0')}`
      ));
      return { data: codes, error: null };
    },
    from(table) {
      return {
        insert(rows) {
          const payload = Array.isArray(rows) ? rows : [rows];
          let single = false;
          const query = {
            select() {
              return query;
            },
            single() {
              single = true;
              return query;
            },
            then(resolve, reject) {
              return Promise.resolve().then(async () => {
                state.inserts.push({ table, rows: payload });
                let result;
                if (overrides.insert) {
                  result = await overrides.insert({ table, rows: payload, state, single });
                } else {
                  result = {
                    data: payload.map((row) => ({ ...row, id: state.nextId++ })),
                    error: null
                  };
                }
                if (single && Array.isArray(result.data)) {
                  result = { ...result, data: result.data[0] || null };
                }
                if (!result.error) {
                  const inserted = Array.isArray(result.data) ? result.data : [result.data];
                  state.rows.push(...inserted.filter(Boolean));
                }
                return result;
              }).then(resolve, reject);
            }
          };
          return query;
        }
      };
    }
  };
}

const supabaseClient = {
  rpc: (...args) => activeBackend.rpc(...args),
  from: (...args) => activeBackend.from(...args)
};

// Replace only the external clients before loading the real Express app. All
// route, validation, payload and authentication code under test is production code.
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
  server = app.listen(0, '0.0.0.0');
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

function useBackend(overrides = {}) {
  activeBackend = makeBackend(overrides);
  return activeBackend;
}

async function request(pathname, { method = 'GET', body, auth = true, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (auth && token) requestHeaders.Authorization = `Bearer ${token}`;
  let requestBody = body;
  if (body && typeof body !== 'string' && !(typeof FormData !== 'undefined' && body instanceof FormData)) {
    requestHeaders['Content-Type'] = 'application/json';
    requestBody = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers: requestHeaders,
    body: requestBody
  });
}

const common = {
  ministryCompanyName: 'পরীক্ষা মন্ত্রণালয়',
  ministryCompanyNameEn: 'Test Ministry',
  applyStartDate: '2026-12-01',
  applyEndDate: '2026-12-31',
  applicationLink: 'https://example.com/apply'
};

function position(index) {
  return {
    jobDesignation: `পদ ${index}`,
    jobDesignationEn: `Position ${index}`,
    vacancies: String(index),
    grade: `Grade ${index}`,
    salary: `Salary ${index}`,
    salaryEn: `Salary EN ${index}`,
    qualification: 'HSC',
    qualificationEn: 'HSC passed',
    experience: '2 years',
    experienceEn: '2 years experience',
    otherInfo: `Other ${index}`,
    otherInfoEn: `Other EN ${index}`,
    fee: 99
  };
}

test('bulk job circular entry API', async (t) => {
  await t.test('creates 25 positions in one atomic insert with unique server codes', async () => {
    const backend = useBackend();
    const response = await request('/api/admin/jobs/bulk', {
      method: 'POST',
      body: { common, positions: Array.from({ length: 25 }, (_, index) => position(index + 1)) }
    });
    assert.equal(response.status, 201);
    const data = await response.json();
    assert.equal(data.created, 25);
    assert.equal(data.migrationPending, false);
    assert.equal(backend.state.rpcCalls.length, 1);
    assert.deepEqual(backend.state.rpcCalls[0], {
      name: 'next_job_codes',
      args: { p_count: 25 }
    });
    assert.equal(backend.state.inserts.length, 1);
    const rows = backend.state.inserts[0].rows;
    assert.equal(rows.length, 25);
    assert.equal(new Set(rows.map((row) => row.job_code)).size, 25);
    assert.equal(rows[0].start_date, '০১ ডিসেম্বর ২০২৬');
    assert.equal(rows[0].start_en, '01 Dec 2026');
    assert.equal(rows[0].qualification, 'HSC');
    assert.equal(rows[0].qualification_en, 'HSC passed');
    assert.equal(rows[0].experience, '2 years');
    assert.equal(Object.hasOwn(rows[0], 'pdf_url'), false);
    assert.equal(rows[0].official_url, common.applicationLink);
    assert.equal(data.jobs[0].jobCode, rows[0].job_code);
  });

  await t.test('rejects invalid dates, missing designations and unsafe links before reservation', async () => {
    const cases = [
      { common: { ...common, applyStartDate: '2026-02-30' }, positions: [position(1)] },
      { common: { ...common, applyStartDate: '2026-12-31', applyEndDate: '2026-12-01' }, positions: [position(1)] },
      { common, positions: [{ ...position(1), jobDesignation: '' }] },
      { common: { ...common, applicationLink: 'javascript:alert(1)' }, positions: [position(1)] }
    ];
    for (const body of cases) {
      const backend = useBackend();
      const response = await request('/api/admin/jobs/bulk', { method: 'POST', body });
      assert.equal(response.status, 400);
      assert.equal(backend.state.rpcCalls.length, 0);
      assert.equal(backend.state.inserts.length, 0);
    }
    const emptyBackend = useBackend();
    const emptyResponse = await request('/api/admin/jobs/bulk', {
      method: 'POST',
      body: { common, positions: [] }
    });
    assert.equal(emptyResponse.status, 400);
    assert.equal(emptyBackend.state.inserts.length, 0);
  });

  await t.test('reserves a fresh code set after a duplicate-key failure', async () => {
    const backend = useBackend({
      insert: ({ state }) => {
        if (state.inserts.length === 1) {
          return { data: null, error: { message: 'duplicate key value violates unique constraint', code: '23505' } };
        }
        return {
          data: state.inserts[1].rows.map((row) => ({ ...row, id: state.nextId++ })),
          error: null
        };
      }
    });
    const response = await request('/api/admin/jobs/bulk', {
      method: 'POST',
      body: { common, positions: [position(1), position(2)] }
    });
    assert.equal(response.status, 201);
    assert.equal(backend.state.inserts.length, 2);
    assert.equal(backend.state.rpcCalls.length, 2);
    const firstCodes = backend.state.inserts[0].rows.map((row) => row.job_code);
    const secondCodes = backend.state.inserts[1].rows.map((row) => row.job_code);
    assert.notDeepEqual(firstCodes, secondCodes);
    assert.equal(new Set(secondCodes).size, 2);
  });

  await t.test('falls back to legacy columns when the additive migration is pending', async () => {
    const backend = useBackend({
      rpc: async () => ({
        data: null,
        error: { message: 'Could not find the function public.next_job_codes', code: 'PGRST202' }
      }),
      insert: ({ rows, state }) => {
        if (rows.some((row) => Object.hasOwn(row, 'qualification'))) {
          return {
            data: null,
            error: { message: 'Could not find the qualification column in the schema cache', code: 'PGRST204' }
          };
        }
        return {
          data: rows.map((row) => ({ ...row, id: state.nextId++ })),
          error: null
        };
      }
    });
    const response = await request('/api/admin/jobs/bulk', {
      method: 'POST',
      body: { common, positions: [position(1), position(2)] }
    });
    assert.equal(response.status, 201);
    const data = await response.json();
    assert.equal(data.migrationPending, true);
    assert.equal(backend.state.inserts.length, 2);
    const savedRows = backend.state.inserts[1].rows;
    assert.equal(savedRows.length, 2);
    savedRows.forEach((row) => {
      assert.equal(Object.hasOwn(row, 'job_code'), false);
      assert.equal(Object.hasOwn(row, 'qualification'), false);
      assert.equal(Object.hasOwn(row, 'pdf_url'), false);
    });
  });

  await t.test('keeps the existing single-job POST payload unchanged', async () => {
    const backend = useBackend();
    const response = await request('/api/admin/jobs', {
      method: 'POST',
      body: {
        jobDesignation: 'Single position',
        jobDesignationEn: 'Single position EN',
        ministryCompanyName: 'Single ministry',
        ministryCompanyNameEn: 'Single ministry EN',
        applyStartDate: '01 Dec 2026',
        applyStartDateEn: '01 Dec 2026',
        applyEndDate: '31 Dec 2026',
        applyEndDateEn: '31 Dec 2026',
        fee: 99,
        isActive: true
      }
    });
    assert.equal(response.status, 201);
    const row = backend.state.inserts[0].rows[0];
    assert.equal(Object.hasOwn(row, 'job_code'), false);
    assert.equal(Object.hasOwn(row, 'qualification'), false);
    assert.equal(Object.hasOwn(row, 'pdf_url'), false);
    assert.equal(row.title, 'Single position');
  });

  await t.test('does not allow a client-supplied code to be reused on duplicate positions', async () => {
    const backend = useBackend();
    const response = await request('/api/admin/jobs/bulk', {
      method: 'POST',
      body: { common, positions: [{ ...position(1), job_code: 'JOB-2026-9999' }] }
    });
    assert.equal(response.status, 201);
    const row = backend.state.inserts[0].rows[0];
    assert.notEqual(row.job_code, 'JOB-2026-9999');
    assert.match(row.job_code, /^JOB-2026-\d{4}$/);
  });

  await t.test('leaves the permanent code out of an edit update', async () => {
    const backend = useBackend();
    backend.state.updates = [];
    backend.from = () => ({
      update(payload) {
        backend.state.updates.push(payload);
        const query = {
          eq(column, value) {
            assert.equal(column, 'id');
            assert.equal(value, 7);
            return query;
          },
          select() {
            return query;
          },
          single() {
            return Promise.resolve({
              data: { id: 7, job_code: 'JOB-2026-0007', ...payload },
              error: null
            });
          }
        };
        return query;
      }
    });
    const response = await request('/api/admin/jobs/7', {
      method: 'PUT',
      body: {
        jobDesignation: 'Edited position',
        ministryCompanyName: 'Edited ministry',
        fee: 99,
        isActive: true
      }
    });
    assert.equal(response.status, 200);
    assert.equal(Object.hasOwn(backend.state.updates[0], 'job_code'), false);
    assert.equal((await response.json()).job.jobCode, 'JOB-2026-0007');
  });

  await t.test('requires authentication for bulk entry', async () => {
    const response = await request('/api/admin/jobs/bulk', {
      method: 'POST',
      auth: false,
      body: { common, positions: [position(1)] }
    });
    assert.equal(response.status, 401);
  });

  await t.test('contains the new bulk UI without removing the original single form', async () => {
    const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const script = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
    assert.match(html, /id="bulkJobForm"/);
    assert.match(html, /id="jobForm"/);
    assert.match(html, /id="bulkApplyStartDate" type="date"/);
    assert.match(html, /id="bulkApplyEndDate" type="date"/);
    assert.match(script, /api\/admin\/jobs\/bulk/);
    assert.match(script, /job\.jobCode/);
    assert.doesNotMatch(html, /bulkPdf/);
    assert.doesNotMatch(script, /bulkPdf|apiForm|jobs\/bulk\/pdf|pdfUrl/);
  });
});

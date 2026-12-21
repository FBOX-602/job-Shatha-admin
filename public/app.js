const $ = s => document.querySelector(s);
const TOKEN_KEY = 'js_desk_token';

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || '',
  username: '',
  overview: {
    jobs: [],
    jobsError: null,
    services: [],
    servicesError: null,
    orders: [],
    profiles: [],
    documents: [],
    slots: [],
    slotsError: null,
    applications: [],
    histories: [],
    deliveries: [],
    reviews: [],
    sheetSyncLogs: [],
    activityLogs: [],
    promoCodes: []
  },
  editingJobId: null,
  editingServiceId: null,
  editingClientId: null,
  editingSlotId: null,
  editingPromoId: null,
  selectedOrderId: null,
  bulkPositions: [],
  bulkPositionSeq: 0,
  bulkSaving: false
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setToast(message, isError = false) {
  const el = $('#globalToast');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('is-error', Boolean(isError));
}

function setJobFormMsg(message, isError = false) {
  const el = $('#jobFormMsg');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('is-error', Boolean(isError));
}

function setServiceFormMsg(message, isError = false) {
  const el = $('#serviceFormMsg');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('is-error', Boolean(isError));
}

function setToken(token) {
  state.token = token || '';
  if (token) {
    sessionStorage.setItem(TOKEN_KEY, token);
  } else {
    sessionStorage.removeItem(TOKEN_KEY);
  }
}

async function apiJson(url, options = {}) {
  const headers = {
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers || {})
  };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function showLogin(errorMessage = '') {
  $('#loginView').hidden = false;
  $('#workspaceView').hidden = true;
  $('#deskUserBadge').hidden = true;
  $('#liveSiteLink').hidden = true;
  $('#deskLogoutBtn').hidden = true;

  const errEl = $('#loginError');
  if (errorMessage) {
    errEl.hidden = false;
    errEl.textContent = errorMessage;
  } else {
    errEl.hidden = true;
    errEl.textContent = '';
  }
}

function showWorkspace(username) {
  state.username = username || state.username;
  $('#loginView').hidden = true;
  $('#workspaceView').hidden = false;
  $('#deskUserBadge').hidden = false;
  $('#deskUserBadge').textContent = state.username || 'Admin';
  $('#liveSiteLink').hidden = false;
  $('#deskLogoutBtn').hidden = false;
}

function switchTab(tabName) {
  document.querySelectorAll('[data-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  $('#tabCirculars').hidden = tabName !== 'circulars';
  $('#tabServices').hidden = tabName !== 'services';
  $('#tabOrders').hidden = tabName !== 'orders';
  $('#tabClients').hidden = tabName !== 'clients';
  if ($('#tabReviews')) $('#tabReviews').hidden = tabName !== 'reviews';
  if ($('#tabPromos')) $('#tabPromos').hidden = tabName !== 'promos';
}

function categoryLabel(cat) {
  const map = {
    admin: 'প্রশাসন (Admin)',
    education: 'শিক্ষা (Education)',
    health: 'স্বাস্থ্য (Health)',
    finance: 'অর্থ ও ব্যাংক (Finance)'
  };
  return map[cat] || cat || 'admin';
}

function renderSchemaBanner() {
  const banner = $('#schemaBanner');
  if (!banner) return;
  const msgs = [
    state.overview.jobsError,
    state.overview.servicesError,
    state.overview.slotsError
  ].filter(Boolean);
  if (msgs.length) {
    banner.hidden = false;
    banner.textContent = `Database notice: ${msgs.join(' | ')}`;
  } else {
    banner.hidden = true;
    banner.textContent = '';
  }
}

function renderKpis() {
  const jobsList = state.overview.jobs || [];
  const servicesList = state.overview.services || [];
  const ordersList = state.overview.orders || [];
  $('#kpiTotalJobs').textContent = String(jobsList.length);
  $('#kpiOpenJobs').textContent = String(
    jobsList.filter(j => j.isActive !== false && j.status === 'open').length
  );
  $('#kpiSoonJobs').textContent = String(
    jobsList.filter(j => j.isActive !== false && j.status === 'soon').length
  );
  if ($('#kpiTotalServices')) {
    $('#kpiTotalServices').textContent = String(
      servicesList.filter(s => s.isActive !== false).length
    );
  }
  $('#kpiTotalOrders').textContent = String(ordersList.length);
  $('#kpiPendingOrders').textContent = String(
    ordersList.filter(o => (o.payment_status || 'Pending') === 'Pending').length
  );
}

function renderJobsList() {
  const wrap = $('#jobsList');
  if (!wrap) return;

  const query = ($('#jobSearch')?.value || '').trim().toLowerCase();
  const filter = $('#jobFilter')?.value || 'all';
  const sourceFilter = $('#jobSourceFilter')?.value || 'all';

  const filtered = (state.overview.jobs || []).filter(job => {
    if (filter === 'active' && job.isActive === false) return false;
    if (filter === 'inactive' && job.isActive !== false) return false;
    if (filter === 'open' && job.status !== 'open') return false;
    if (filter === 'soon' && job.status !== 'soon') return false;
    // Read-only lifecycle (server-computed expiry) filters
    if (filter === 'expired' && job.lifecycleStatus !== 'expired') return false;
    if (filter === 'upcoming' && job.lifecycleStatus !== 'upcoming') return false;
    // Provenance filter: Teletalk public cards vs everything created by hand
    if (sourceFilter === 'teletalk' && job.source !== 'teletalk') return false;
    if (sourceFilter === 'manual' && job.source === 'teletalk') return false;
    if (!query) return true;
    const matchesJobCode = job.jobCode?.toLowerCase().includes(query) || String(job.id) === query;
    const hay = `${job.jobDesignation} ${job.jobDesignationEn} ${job.ministryCompanyName} ${job.ministryCompanyNameEn} ${job.id} ${job.jobId} ${job.source || ''} ${job.sourceLabel || ''} ${job.externalId ?? ''} ${job.sourceUrl || ''}`.toLowerCase();
    return matchesJobCode || hay.includes(query);
  });

  if (!filtered.length) {
    wrap.innerHTML = `<div class="empty-msg">কোনো চাকরির বিজ্ঞপ্তি পাওয়া যায়নি।</div>`;
    return;
  }

  wrap.innerHTML = filtered
    .map(job => {
      const isEditing = Number(state.editingJobId) === Number(job.id);
      const activeBadge =
        job.isActive === false
          ? `<span class="badge-draft">লুকানো (Hidden)</span>`
          : `<span class="badge-active">প্রকাশিত (Active)</span>`;
      // মেয়াদ স্ট্যাটাস (সার্ভার থেকে হিসাব করা, Asia/Dhaka)
      const lifecycleBadge = job.lifecycleLabel
        ? `<span class="badge badge-${job.lifecycleBadge || 'draft'}">${esc(job.lifecycleLabel)}</span>`
        : '';
      // সূত্র ব্যাজ: Teletalk থেকে অটো-ইম্পোর্ট করা পাবলিক কার্ড চেনা যায়
      const sourceBadge = job.source === 'teletalk'
        ? `<span class="badge badge-teletalk" title="${esc(job.sourceLabel || 'AllJobs by Teletalk')}">Teletalk · AllJobs</span>`
        : (job.source ? `<span class="badge badge-draft">${esc(job.source)}</span>` : '');
      const sourceLink = job.sourceUrl && /^https?:\/\//i.test(job.sourceUrl)
        ? `<span>সূত্র: <a href="${esc(job.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(job.sourceLabel || 'AllJobs by Teletalk')}</a></span>`
        : '';
      const displayJobId = job.jobCode || `#${job.id}`;

      return `
        <article class="job-item ${isEditing ? 'is-editing' : ''}">
          <div class="job-top">
            <div>
              <h3 class="job-title">${esc(job.jobDesignation)}</h3>
              <div class="job-org">${esc(job.ministryCompanyName)}</div>
            </div>
            <div class="job-badges">
              ${activeBadge}
              ${lifecycleBadge}
              ${sourceBadge}
              ${job.jobCode ? `<span class="badge badge-open bulk-code">${esc(job.jobCode)}</span>` : ''}
            </div>
          </div>

          <div class="job-meta">
            <span>Job ID: <strong class="${job.jobCode ? 'bulk-code' : ''}">${esc(displayJobId)}</strong></span>
            <span>সার্ভিস ফি: <strong>৳${Number(job.fee) > 0 ? Number(job.fee) : 99}${Number(job.fee) > 0 ? '' : ' (ডিফল্ট)'}</strong></span>
            <span>আবেদন শুরু: <strong>${esc(job.applyStartDate || '-')}</strong></span>
            <span>আবেদন শেষ: <strong>${esc(job.applyEndDate || '-')}</strong></span>
            ${job.vacancies ? `<span>শূন্য পদ: <strong>${esc(job.vacancies)}</strong></span>` : ''}
            ${sourceLink}
          </div>

          <div class="job-actions">
            <button class="btn btn-primary btn-xs" type="button" data-job-edit="${job.id}">
              এডিট করুন
            </button>
            <button class="btn btn-light btn-xs" type="button" data-job-toggle="${job.id}">
              ${job.isActive === false ? 'পাবলিশ করুন' : 'হাইড করুন'}
            </button>
            <button class="btn btn-danger-ghost btn-xs" type="button" data-job-delete="${job.id}">
              ডিলিট
            </button>
          </div>
        </article>
      `;
    })
    .join('');
}

function populateJobForm(job) {
  state.editingJobId = job ? job.id : null;
  $('#jobEditingId').value = job ? String(job.id) : '';
  $('#jobFormHeading').textContent = job
    ? `বিজ্ঞপ্তি এডিট করছেন (#${job.id})`
    : 'নতুন চাকরির বিজ্ঞপ্তি যোগ করুন';
  $('#jobFormSubmitBtn').textContent = job ? 'পরিবর্তন সেভ করুন' : 'বিজ্ঞপ্তি সেভ করুন';
  $('#jobFormCancelBtn').hidden = !job;

  if (job) {
    $('#fJobDesignation').value = job.jobDesignation || job.title || '';
    $('#fJobDesignationEn').value = job.jobDesignationEn || job.titleEn || '';
    $('#fMinistryCompanyName').value = job.ministryCompanyName || job.ministry || job.org || '';
    $('#fMinistryCompanyNameEn').value = job.ministryCompanyNameEn || job.ministryEn || job.orgEn || '';
    $('#fJobId').value = job.jobCode || `#${job.id}`;
    $('#fFee').value = Number(job.fee) > 0 ? String(Number(job.fee)) : '99';
    $('#fApplyStartDate').value = job.applyStartDate || job.start || '';
    $('#fApplyStartDateEn').value = job.applyStartDateEn || job.startEn || '';
    $('#fApplyEndDate').value = job.applyEndDate || job.end || job.deadline || '';
    $('#fApplyEndDateEn').value = job.applyEndDateEn || job.endEn || job.deadlineEn || '';
    $('#fMinistryApplicationLink').value = job.ministryApplicationLink || job.official || '';
    setSelectValue($('#fGrade'), job.grade || job.gradeEn || '');
    setSelectValue($('#fQualification'), job.qualification || '');
    setSelectValue($('#fQualificationEn'), job.qualificationEn || job.qualification || '');
    $('#fIsActive').checked = job.isActive !== false;
  } else {
    $('#fJobDesignation').value = '';
    $('#fJobDesignationEn').value = '';
    $('#fMinistryCompanyName').value = '';
    $('#fMinistryCompanyNameEn').value = '';
    $('#fJobId').value = '';
    $('#fFee').value = '99';
    $('#fApplyStartDate').value = '';
    $('#fApplyStartDateEn').value = '';
    $('#fApplyEndDate').value = '';
    $('#fApplyEndDateEn').value = '';
    $('#fMinistryApplicationLink').value = '';
    setSelectValue($('#fGrade'), '');
    setSelectValue($('#fQualification'), '');
    setSelectValue($('#fQualificationEn'), '');
    $('#fIsActive').checked = true;
  }

  setJobFormMsg('');
  renderJobsList();
}

// Fields this form cannot render. When editing, they are sent back exactly
// as loaded so saving (e.g. only changing the fee) never wipes the vacancy
// count, long-form text, category or status of an imported circular.
const PRESERVED_JOB_FIELDS = [
  'category',
  'status',
  'shortName',
  'shortEn',
  'vacancies',
  'vacanciesEn',
  'salary',
  'salaryEn',
  'description',
  'descriptionEn',
  'requirements',
  'requirementsEn',
  'duties',
  'dutiesEn',
  'experience',
  'experienceEn'
];

function collectJobFormPayload() {
  const payload = {
    jobDesignation: $('#fJobDesignation').value.trim(),
    jobDesignationEn: $('#fJobDesignationEn').value.trim(),
    ministryCompanyName: $('#fMinistryCompanyName').value.trim(),
    ministryCompanyNameEn: $('#fMinistryCompanyNameEn').value.trim(),
    fee: Math.max(1, Math.round(Number($('#fFee').value || 99))),
    applyStartDate: $('#fApplyStartDate').value.trim(),
    applyStartDateEn: $('#fApplyStartDateEn').value.trim(),
    applyEndDate: $('#fApplyEndDate').value.trim(),
    applyEndDateEn: $('#fApplyEndDateEn').value.trim(),
    ministryApplicationLink: $('#fMinistryApplicationLink').value.trim(),
    grade: $('#fGrade') ? $('#fGrade').value.trim() : '',
    gradeEn: $('#fGrade') ? $('#fGrade').value.trim() : '',
    qualification: $('#fQualification') ? $('#fQualification').value.trim() : '',
    qualificationEn: $('#fQualificationEn') ? $('#fQualificationEn').value.trim() : '',
    isActive: $('#fIsActive').checked
  };

  const editingId = Number($('#jobEditingId')?.value);
  if (editingId > 0) {
    const editingJob = (state.overview.jobs || []).find(job => Number(job.id) === editingId);
    if (editingJob) {
      PRESERVED_JOB_FIELDS.forEach(field => {
        if (editingJob[field] !== undefined) payload[field] = editingJob[field];
      });
    }
  }
  return payload;
}

// Dropdown options shared by the single Add/Edit form and the Bulk Entry form.
const JOB_GRADE_OPTIONS = Array.from({ length: 20 }, (_, i) => `Grade ${i + 1}`);
const QUALIFICATION_OPTIONS = [
  { value: 'এসএসসি পাশ', label: 'এসএসসি পাশ' },
  { value: 'এইচএসসি পাশ', label: 'এইচএসসি পাশ' },
  { value: 'ডিপ্লোমা', label: 'ডিপ্লোমা' },
  { value: 'অনার্স / স্নাতক ডিগ্রি', label: 'অনার্স / স্নাতক ডিগ্রি' },
  { value: 'মাস্টার্স ডিগ্রি', label: 'মাস্টার্স ডিগ্রি' },
  { value: 'পিএইচডি', label: 'পিএইচডি' },
  { value: 'অন্যান্য', label: 'অন্যান্য' }
];
const QUALIFICATION_OPTIONS_EN = [
  { value: 'SSC Pass', label: 'SSC Pass' },
  { value: 'HSC Pass', label: 'HSC Pass' },
  { value: 'Diploma', label: 'Diploma' },
  { value: "Honours / Bachelor's Degree", label: "Honours / Bachelor's Degree" },
  { value: "Master's Degree", label: "Master's Degree" },
  { value: 'PhD', label: 'PhD' },
  { value: 'Other', label: 'Other' }
];

/**
 * Put a stored value into a <select> without ever losing legacy free text:
 * if the database holds something outside the option list (e.g. the old
 * "১১-১৬" grade text), it is added as an extra option and stays selected.
 */
function setSelectValue(select, value) {
  if (!select) return;
  const text = String(value ?? '').trim();
  if (text && !Array.from(select.options).some((option) => option.value === text)) {
    select.appendChild(new Option(text, text));
  }
  select.value = text;
}

const BULK_POSITION_FIELDS = [
  'jobDesignation',
  'jobDesignationEn',
  'vacancies',
  'grade',
  'salary',
  'salaryEn',
  'qualification',
  'qualificationEn',
  'experience',
  'experienceEn',
  'otherInfo',
  'otherInfoEn',
  'fee'
];

function emptyBulkPosition() {
  const position = { uid: ++state.bulkPositionSeq, open: true };
  BULK_POSITION_FIELDS.forEach((field) => {
    position[field] = field === 'fee' ? '99' : '';
  });
  return position;
}

function setBulkFormMsg(message, isError = false) {
  const el = $('#bulkFormMsg');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('is-error', Boolean(isError));
}

function syncBulkPositionsFromDom() {
  document.querySelectorAll('#bulkPositions .bulk-pos').forEach((card) => {
    const position = state.bulkPositions.find((item) => item.uid === Number(card.dataset.uid));
    if (!position) return;
    card.querySelectorAll('[data-bulk-field]').forEach((input) => {
      position[input.dataset.bulkField] = input.value;
    });
    position.open = card.dataset.open !== 'false';
  });
}

function bulkPositionCard(position, index) {
  const inputField = (name, label, options = {}) => {
    const id = `bulk-${position.uid}-${name}`;
    const required = options.required ? ' required' : '';
    const min = options.min !== undefined ? ` min="${esc(options.min)}"` : '';
    const step = options.step !== undefined ? ` step="${esc(options.step)}"` : '';
    return `
      <div class="field${options.full ? ' full' : ''}">
        <label for="${id}">${label}${options.required ? ' *' : ''}</label>
        <input
          id="${id}"
          data-bulk-field="${name}"
          type="${options.type || 'text'}"
          value="${esc(position[name] ?? '')}"
          placeholder="${esc(options.placeholder || '')}"
          ${required}${min}${step}
        />
      </div>`;
  };
  const selectField = (name, label, choices, options = {}) => {
    const id = `bulk-${position.uid}-${name}`;
    const current = String(position[name] ?? '');
    const known = choices.some((choice) => choice.value === current);
    const legacy = current && !known ? `<option value="${esc(current)}" selected>${esc(current)}</option>` : '';
    return `
      <div class="field${options.full ? ' full' : ''}">
        <label for="${id}">${label}</label>
        <select id="${id}" data-bulk-field="${name}">
          <option value="">${esc(options.placeholder || '— নির্বাচন করুন —')}</option>
          ${choices
            .map((choice) => `<option value="${esc(choice.value)}"${choice.value === current ? ' selected' : ''}>${esc(choice.label)}</option>`)
            .join('')}
          ${legacy}
        </select>
      </div>`;
  };
  const textareaField = (name, label, options = {}) => {
    const id = `bulk-${position.uid}-${name}`;
    return `
      <div class="field full">
        <label for="${id}">${label}</label>
        <textarea id="${id}" data-bulk-field="${name}" rows="${options.rows || 3}" placeholder="${esc(options.placeholder || '')}">${esc(position[name] ?? '')}</textarea>
      </div>`;
  };
  const isOpen = position.open !== false;
  const title = position.jobDesignation || 'নতুন পদ';

  return `
    <article class="bulk-pos" data-uid="${position.uid}" data-open="${isOpen}">
      <div class="bulk-pos-head">
        <button class="bulk-pos-toggle" type="button" data-bulk-toggle="${position.uid}" aria-expanded="${isOpen}">
          <span class="bulk-pos-number">পদ #${index + 1}</span>
          <strong data-bulk-title>${esc(title)}</strong>
        </button>
        <div class="bulk-pos-actions">
          <button class="btn btn-light btn-xs" type="button" data-bulk-action="duplicate" data-uid="${position.uid}">Duplicate</button>
          <button class="btn btn-danger-ghost btn-xs" type="button" data-bulk-action="remove" data-uid="${position.uid}" ${state.bulkPositions.length === 1 ? 'disabled' : ''}>Remove</button>
        </div>
      </div>
      <div class="bulk-pos-body">
        <div class="bulk-grid">
          ${inputField('jobDesignation', 'Job Designation (বাংলা)', { required: true, placeholder: 'যেমন: অফিস সহকারী' })}
          ${inputField('jobDesignationEn', 'Job Designation (English)', { placeholder: 'e.g. Office Assistant' })}
          ${inputField('vacancies', 'Vacancies / শূন্য পদ', { placeholder: 'যেমন: 10' })}
          ${selectField('grade', 'Job Grade / চাকরির গ্রেড', JOB_GRADE_OPTIONS.map((g) => ({ value: g, label: g })))}
          ${inputField('salary', 'Salary / বেতন (বাংলা)', { placeholder: 'যেমন: ৯,০০০–২০,০০০ টাকা' })}
          ${inputField('salaryEn', 'Salary (English)', { placeholder: 'e.g. BDT 9,000–20,000' })}
          ${selectField('qualification', 'শিক্ষাগত যোগ্যতা', QUALIFICATION_OPTIONS)}
          ${selectField('qualificationEn', 'Qualification (English)', QUALIFICATION_OPTIONS_EN, { placeholder: '— Select —' })}
          ${inputField('experience', 'অভিজ্ঞতা', { placeholder: 'যেমন: ২ বছরের অভিজ্ঞতা' })}
          ${inputField('experienceEn', 'Experience (English)', { placeholder: 'e.g. 2 years experience' })}
          ${inputField('fee', 'সার্ভিস ফি (টাকা)', { type: 'number', required: true, min: 1, step: 1 })}
          ${textareaField('otherInfo', 'অন্যান্য তথ্য / Other Info (বাংলা)', { placeholder: 'অতিরিক্ত শর্ত বা তথ্য...' })}
          ${textareaField('otherInfoEn', 'Other Info (English)', { placeholder: 'Additional information...' })}
        </div>
      </div>
    </article>`;
}

function renderBulkPositions() {
  const wrap = $('#bulkPositions');
  if (!wrap) return;
  wrap.innerHTML = state.bulkPositions
    .map((position, index) => bulkPositionCard(position, index))
    .join('');
  const count = $('#bulkPositionCount');
  if (count) count.textContent = `পদ সংখ্যা: ${state.bulkPositions.length}`;
}

function focusBulkPosition(uid) {
  requestAnimationFrame(() => {
    const input = document.querySelector(`#bulkPositions .bulk-pos[data-uid="${uid}"] [data-bulk-field="jobDesignation"]`);
    input?.focus();
  });
}

function addBulkPosition() {
  syncBulkPositionsFromDom();
  const position = emptyBulkPosition();
  state.bulkPositions.push(position);
  renderBulkPositions();
  focusBulkPosition(position.uid);
}

function duplicateBulkPosition(uid) {
  syncBulkPositionsFromDom();
  const index = state.bulkPositions.findIndex((position) => position.uid === Number(uid));
  if (index < 0) return;
  const source = state.bulkPositions[index];
  const copy = emptyBulkPosition();
  // Copy position fields only. A permanent job code is never copied.
  BULK_POSITION_FIELDS.forEach((field) => {
    copy[field] = source[field];
  });
  state.bulkPositions.splice(index + 1, 0, copy);
  renderBulkPositions();
  focusBulkPosition(copy.uid);
}

function removeBulkPosition(uid) {
  syncBulkPositionsFromDom();
  if (state.bulkPositions.length <= 1) {
    setBulkFormMsg('অন্তত একটি পদ রাখতে হবে।', true);
    return;
  }
  state.bulkPositions = state.bulkPositions.filter((position) => position.uid !== Number(uid));
  renderBulkPositions();
}

function toggleBulkPosition(uid) {
  const card = document.querySelector(`#bulkPositions .bulk-pos[data-uid="${uid}"]`);
  const position = state.bulkPositions.find((item) => item.uid === Number(uid));
  if (!card || !position) return;
  position.open = card.dataset.open === 'false';
  card.dataset.open = String(position.open);
  const button = card.querySelector('[data-bulk-toggle]');
  if (button) button.setAttribute('aria-expanded', String(position.open));
}

function syncBulkCommonDates() {
  const start = $('#bulkApplyStartDate');
  const end = $('#bulkApplyEndDate');
  if (!start || !end) return;
  end.min = start.value || '';
  if (start.value && end.value && end.value < start.value) end.value = '';
  end.setCustomValidity('');
}

function showBulkResult(data) {
  const result = $('#bulkResult');
  if (!result) return;
  const jobs = Array.isArray(data.jobs) ? data.jobs : [];
  const created = data.created ?? jobs.length;
  result.innerHTML = `
    <strong>${esc(created)}টি পদ সফলভাবে সেভ হয়েছে।</strong>
    ${data.migrationPending ? '<p>মাইগ্রেশন pending: Job Code যুক্ত হয়নি; নতুন columns অনুপস্থিত থাকলে সেগুলোও সংরক্ষিত হয়নি।</p>' : ''}
    <div class="bulk-result-list">
      ${jobs.map((job) => `
        <div class="bulk-result-row">
          <span>${esc(job.jobDesignation || 'পদ')}</span>
          <span class="bulk-code">${esc(job.jobCode || `#${job.id}`)}</span>
        </div>`).join('')}
    </div>`;
  result.hidden = false;
}

function resetBulkEntry({ keepResult = true } = {}) {
  const form = $('#bulkJobForm');
  if (form) form.reset();
  state.bulkPositions = [];
  state.bulkPositionSeq = 0;
  state.bulkPositions.push(emptyBulkPosition());
  ['bulkMinistryCompanyName', 'bulkMinistryCompanyNameEn', 'bulkApplyStartDate', 'bulkApplyEndDate', 'bulkApplicationLink'].forEach((id) => {
    const input = document.getElementById(id);
    if (input) input.value = '';
  });
  renderBulkPositions();
  syncBulkCommonDates();
  setBulkFormMsg('');
  if (!keepResult) {
    const result = $('#bulkResult');
    if (result) {
      result.hidden = true;
      result.innerHTML = '';
    }
  }
}

async function handleBulkJobSubmit(event) {
  event.preventDefault();
  if (state.bulkSaving) return;
  syncBulkPositionsFromDom();
  const form = $('#bulkJobForm');
  if (form && !form.reportValidity()) return;

  const positions = state.bulkPositions.map((position) => {
    const payload = {};
    BULK_POSITION_FIELDS.forEach((field) => {
      payload[field] = position[field];
    });
    return payload;
  });
  const common = {
    ministryCompanyName: $('#bulkMinistryCompanyName').value.trim(),
    ministryCompanyNameEn: $('#bulkMinistryCompanyNameEn').value.trim(),
    applyStartDate: $('#bulkApplyStartDate').value,
    applyEndDate: $('#bulkApplyEndDate').value,
    applicationLink: $('#bulkApplicationLink').value.trim()
  };

  if (!positions.length) {
    setBulkFormMsg('অন্তত একটি পদ যোগ করুন।', true);
    return;
  }
  if (!common.applyStartDate || !common.applyEndDate || common.applyStartDate > common.applyEndDate) {
    setBulkFormMsg('আবেদনের শুরুর ও শেষ তারিখ সঠিক ক্যালেন্ডার থেকে নির্বাচন করুন।', true);
    return;
  }
  const missingDesignation = positions.findIndex((position) => !String(position.jobDesignation || '').trim());
  if (missingDesignation >= 0) {
    setBulkFormMsg(`পদ #${missingDesignation + 1}: Job Designation (বাংলা) দিন।`, true);
    return;
  }

  const submitBtn = $('#bulkSubmitBtn');
  state.bulkSaving = true;
  submitBtn.disabled = true;
  submitBtn.textContent = 'সেভ হচ্ছে...';
  setBulkFormMsg('সেভ হচ্ছে...');

  try {
    const data = await apiJson('/api/admin/jobs/bulk', {
      method: 'POST',
      body: JSON.stringify({ common, positions })
    });
    showBulkResult(data);
    resetBulkEntry({ keepResult: true });
    setBulkFormMsg(data.migrationPending ? 'পদগুলো সেভ হয়েছে; মাইগ্রেশন pending থাকায় কোড যুক্ত হয়নি।' : `${data.created}টি পদ সফলভাবে সেভ হয়েছে।`);
    await loadOverview();
    setToast(data.migrationPending ? 'Bulk entry সেভ হয়েছে (কোড ছাড়া)।' : `${data.created}টি নতুন চাকরির বিজ্ঞপ্তি যোগ হয়েছে।`);
  } catch (err) {
    setBulkFormMsg(err.message, true);
    setToast(err.message, true);
  } finally {
    state.bulkSaving = false;
    submitBtn.disabled = false;
    submitBtn.textContent = 'Save All Positions';
  }
}

function initBulkEntry() {
  if (!state.bulkPositions.length) state.bulkPositions.push(emptyBulkPosition());
  renderBulkPositions();
  syncBulkCommonDates();

  $('#bulkJobForm')?.addEventListener('submit', handleBulkJobSubmit);
  $('#bulkAddPositionBtn')?.addEventListener('click', addBulkPosition);
  $('#bulkPositions')?.addEventListener('input', (event) => {
    const input = event.target.closest('[data-bulk-field]');
    if (!input) return;
    const card = input.closest('.bulk-pos');
    const position = state.bulkPositions.find((item) => item.uid === Number(card?.dataset.uid));
    if (!position) return;
    position[input.dataset.bulkField] = input.value;
    if (input.dataset.bulkField === 'jobDesignation') {
      const title = card.querySelector('[data-bulk-title]');
      if (title) title.textContent = input.value.trim() || 'নতুন পদ';
    }
  });
  $('#bulkPositions')?.addEventListener('click', (event) => {
    const toggle = event.target.closest('[data-bulk-toggle]');
    if (toggle) {
      toggleBulkPosition(toggle.dataset.bulkToggle);
      return;
    }
    const action = event.target.closest('[data-bulk-action]');
    if (!action) return;
    if (action.dataset.bulkAction === 'duplicate') duplicateBulkPosition(action.dataset.uid);
    if (action.dataset.bulkAction === 'remove') removeBulkPosition(action.dataset.uid);
  });
  $('#bulkApplyStartDate')?.addEventListener('input', syncBulkCommonDates);
  $('#bulkApplyStartDate')?.addEventListener('change', syncBulkCommonDates);
  $('#bulkApplyEndDate')?.addEventListener('input', () => $('#bulkApplyEndDate')?.setCustomValidity(''));
}

function openOrderDetailsModal(orderId) {
  const order = (state.overview.orders || []).find(o => o.order_id === orderId);
  const modal = $('#orderDetailsModal');
  const body = $('#orderDetailsBody');
  if (!modal || !body || !order) return;

  const profileByUser = new Map((state.overview.profiles || []).map(p => [p.id, p]));
  const prof = profileByUser.get(order.user_id);
  const items = Array.isArray(order.items) ? order.items : [];
  const apps = (state.overview.applications || []).filter(a => a.order_id === order.order_id);
  const delivByApp = new Map((state.overview.deliveries || []).map(d => [d.application_id, d]));
  const docs = (state.overview.documents || []).filter(d => d.user_id === order.user_id);

  const created = order.created_at
    ? new Date(order.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
    : '-';

  $('#orderDetailsTitle').textContent = `অর্ডার ডিটেইলস — #${order.order_id}`;
  $('#orderDetailsSub').textContent = `${order.customer_name || prof?.full_name || order.client_code || 'ক্লায়েন্ট'} • ${created}`;
  body.dataset.orderId = order.order_id;

  const field = (label, value) => `
    <div class="field">
      <label>${esc(label)}</label>
      <div style="padding:9px 11px;border:1px solid var(--border);border-radius:10px;background:#f8fbf9;font-weight:600;">
        ${value === '' || value === null || value === undefined ? '-' : value}
      </div>
    </div>`;

  const itemRows = items.length
    ? items.map(it => `
        <tr>
          <td>${esc(it.title || it.titleEn || `Item #${it.id}`)}</td>
          <td>${it.id ?? '-'}</td>
          <td>৳${Number(it.fee || 0)}</td>
        </tr>`).join('')
    : `<tr><td colspan="3" style="text-align:center;color:#5a695f;">কোনো আইটেম নেই।</td></tr>`;

  const appRows = apps.length
    ? apps.map(app => {
        const deliv = delivByApp.get(app.id);
        const appStatus = APP_WORK_STATUS_LIST.includes(app.status) ? app.status : 'Pending';
        return `
          <tr>
            <td>
              <strong>${esc(app.app_code || '-')}</strong><br />
              <small>${esc(app.job_title || '-')}</small>
            </td>
            <td>${esc(app.organization_name || '-')}</td>
            <td>${esc(appStatus)}</td>
            <td>৳${Number(app.fee || 0)}</td>
            <td>${deliv ? `✓ ডেলিভারি রেডি` : '—'}</td>
          </tr>`;
      }).join('')
    : `<tr><td colspan="5" style="text-align:center;color:#5a695f;">এই অর্ডারে কোনো আবেদন সারি নেই।</td></tr>`;

  const reqData = order.service_request_data && typeof order.service_request_data === 'object'
    ? Object.entries(order.service_request_data)
    : [];

  body.innerHTML = `
    <div class="form-grid" style="margin-bottom:16px;">
      ${field('অর্ডার আইডি', `<code>${esc(order.order_id)}</code>`)}
      ${field('অর্ডারের তারিখ', esc(created))}
      ${field('অর্ডার টাইপ', esc(order.order_type === 'digital_service' ? 'ডিজিটাল সার্ভিস' : 'জব বান্ডল'))}
      ${field('ক্লায়েন্ট কোড', esc(order.client_code || prof?.client_code || '-'))}
      ${field('কাস্টমারের নাম', esc(order.customer_name || prof?.full_name || '-'))}
      ${field('মোবাইল নম্বর', esc(order.phone_number || prof?.mobile_number || '-'))}
      ${field('ইমেইল', esc(order.email || prof?.email || '-'))}
      ${field('পেমেন্ট মেথড', esc(order.payment_method || '-'))}
      ${field('ট্রানজেকশন আইডি', `<code>${esc(order.trx_id || '-')}</code>`)}
      ${field('পেমেন্ট স্ট্যাটাস', esc(order.payment_status || 'Pending'))}
      ${field('ওয়ার্ক স্ট্যাটাস', esc(order.work_status || 'Pending'))}
      ${field('Sheet সিঙ্ক', esc(order.sheet_sync_status || '—'))}
      ${field('মোট টাকা', `৳${Number(order.amount || 0)}`)}
      ${field('প্রথমগত মোট', `৳${Number(order.original_amount || order.amount || 0)}`)}
      ${field('প্রমো কোড', order.promo_code ? `${esc(order.promo_code)} (-৳${Number(order.discount_amount || 0)})` : '')}
      ${field('অ্যাডমিন নোট', esc(order.admin_notes || ''))}
    </div>

    ${
      reqData.length
        ? `<div class="card" style="margin-bottom:16px;padding:14px 16px;">
             <h3 style="margin:0 0 10px;font-size:15px;">সার্ভিস রিকোয়েস্ট তথ্য</h3>
             <div class="form-grid">
               ${reqData
                 .map(([k, v]) => field(k, esc(typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''))))
                 .join('')}
             </div>
           </div>`
        : ''
    }

    <h3 style="font-size:15px;margin:0 0 8px;">অর্ডারকৃত আবেদন / সার্ভিস</h3>
    <div class="table-wrap" style="margin-bottom:16px;">
      <table>
        <thead>
          <tr><th>আইটেম</th><th>Job ID</th><th>ফি</th></tr>
        </thead>
        <tbody>${itemRows}</tbody>
      </table>
    </div>

    <h3 style="font-size:15px;margin:0 0 8px;">আবেদন ট্র্যাকিং</h3>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>কোড ও পদ</th><th>প্রতিষ্ঠান</th><th>স্ট্যাটাস</th><th>ফি</th><th>ডেলিভারি</th></tr>
        </thead>
        <tbody>${appRows}</tbody>
      </table>
    </div>

    ${
      docs.length
        ? `<h3 style="font-size:15px;margin:18px 0 8px;">ক্লায়েন্টের আপলোড করা ফাইল</h3>
           <div class="table-wrap">
             <table>
               <thead><tr><th>ফাইলের নাম</th><th>ধরন</th><th>আপলোড</th></tr></thead>
               <tbody>
                 ${docs
                   .map(
                     d => `<tr>
                       <td>${esc(d.file_name || '-')}</td>
                       <td>${esc(d.doc_type || '-')}</td>
                       <td>${d.created_at ? esc(new Date(d.created_at).toLocaleString('en-GB')) : '-'}</td>
                     </tr>`
                   )
                   .join('')}
               </tbody>
             </table>
           </div>`
        : ''
    }
  `;

  modal.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeOrderDetailsModal() {
  const modal = $('#orderDetailsModal');
  if (!modal) return;
  modal.hidden = true;
  document.body.style.overflow = '';
}

function renderOrdersTable() {
  const tbody = $('#ordersBody');
  if (!tbody) return;

  const q = ($('#orderSearch')?.value || '').trim().toLowerCase();
  const profileByUser = new Map((state.overview.profiles || []).map(p => [p.id, p]));

  const filtered = (state.overview.orders || []).filter(o => {
    if (!q) return true;
    const p = profileByUser.get(o.user_id);
    const hay = `${o.order_id} ${o.client_code} ${o.customer_name} ${o.email} ${o.phone_number} ${o.trx_id} ${p?.full_name || ''}`.toLowerCase();
    return hay.includes(q);
  });

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="8">কোনো অর্ডার পাওয়া যায়নি।</td></tr>`;
    return;
  }

  const payOptions = ['Pending', 'Verified', 'Rejected'];
  const workOptions = [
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
  const appsByOrder = new Map();
  (state.overview.applications || []).forEach(a => {
    const arr = appsByOrder.get(a.order_id) || [];
    arr.push(a);
    appsByOrder.set(a.order_id, arr);
  });

  tbody.innerHTML = filtered
    .map(order => {
      const prof = profileByUser.get(order.user_id);
      const items = Array.isArray(order.items) ? order.items : [];
      const orderApps = appsByOrder.get(order.order_id) || [];
      const itemNames = items.map(i => i.title || i.titleEn || `Item #${i.id}`).join(', ');
      const created = order.created_at
        ? new Date(order.created_at).toLocaleString('en-GB', {
            dateStyle: 'medium',
            timeStyle: 'short'
          })
        : '-';

      const payVal = payOptions.includes(order.payment_status) ? order.payment_status : 'Pending';
      const workVal = workOptions.includes(order.work_status) ? order.work_status : 'Pending';
      const syncChip = order.sheet_sync_status === 'failed'
        ? `<span class="badge-draft" style="background:#fef3f2;color:#b42318;">Sheet Failed</span>`
        : order.sheet_sync_status === 'synced'
          ? `<span class="badge-active">Sheet Synced</span>`
          : '';

      return `
        <tr data-order-row="${esc(order.order_id)}">
          <td>
            <strong>${esc(order.order_id)}</strong><br />
            <small>${esc(created)}</small><br />
            ${syncChip}
          </td>
          <td>
            <strong>${esc(order.customer_name || prof?.full_name || order.client_code || 'Client')}</strong><br />
            <small>${esc(order.client_code || '-')} • ${esc(order.email || '-')}</small>
          </td>
          <td>
            <div>${esc(itemNames || '-')}</div>
            <small>মোট: <strong>৳${Number(order.amount || 0)}</strong>${order.promo_code ? ` <span class="badge-active">Promo: ${esc(order.promo_code)} (-৳${Number(order.discount_amount || 0)})</span>` : ''}${orderApps.length ? ` • ${orderApps.length} আবেদন` : ''}</small>
          </td>
          <td>
            <strong>${esc(order.payment_method || '-')}</strong><br />
            <small>প্রেরক: ${esc(order.phone_number || '-')}</small><br />
            <small>TrxID: <code>${esc(order.trx_id || '-')}</code></small>
          </td>
          <td>
            <select class="inline-select" data-order-pay="${esc(order.order_id)}">
              ${payOptions
                .map(
                  opt =>
                    `<option value="${esc(opt)}" ${payVal === opt ? 'selected' : ''}>${esc(opt)}</option>`
                )
                .join('')}
            </select>
          </td>
          <td>
            <select class="inline-select" data-order-work="${esc(order.order_id)}">
              ${workOptions
                .map(
                  opt =>
                    `<option value="${esc(opt)}" ${workVal === opt ? 'selected' : ''}>${esc(opt)}</option>`
                )
                .join('')}
            </select>
          </td>
          <td>
            <input
              type="text"
              class="inline-input"
              data-order-note="${esc(order.order_id)}"
              value="${esc(order.admin_notes || '')}"
              placeholder="নোট লিখুন..."
            />
          </td>
          <td>
            <div class="btn-row" style="flex-direction:column;gap:6px;align-items:stretch;">
              <button
                type="button"
                class="btn btn-primary btn-xs"
                data-order-save="${esc(order.order_id)}"
              >
                সেভ করুন
              </button>
              <button
                type="button"
                class="btn btn-light btn-xs"
                data-order-details="${esc(order.order_id)}"
              >
                অর্ডার ডিটেইলস
              </button>
              <button
                type="button"
                class="btn btn-light btn-xs"
                data-order-manage="${esc(order.order_id)}"
              >
                আবেদন ও ডেলিভারি
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  renderOrderDetailCard();
}

function renderClientsTable() {
  const tbody = $('#clientsBody');
  if (!tbody) return;

  const q = ($('#clientSearch')?.value || '').trim().toLowerCase();
  const docsByUser = new Map();
  (state.overview.documents || []).forEach(doc => {
    const arr = docsByUser.get(doc.user_id) || [];
    arr.push(doc);
    docsByUser.set(doc.user_id, arr);
  });

  const filtered = (state.overview.profiles || []).filter(p => {
    if (!q) return true;
    const hay = `${p.client_code} ${p.full_name} ${p.email} ${p.mobile_number} ${p.district} ${p.highest_education}`.toLowerCase();
    return hay.includes(q);
  });

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="6">কোনো ক্লায়েন্ট প্রোফাইল পাওয়া যায়নি।</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map(p => {
      const docs = docsByUser.get(p.id) || [];
      const docsHtml = docs.length
        ? `<div class="doc-chip-list">${docs
            .map(
              d => `
              <div class="doc-chip">
                <span>${esc(d.doc_type)}: ${esc(d.file_name)}</span>
                <button
                  type="button"
                  class="btn btn-light btn-xs"
                  data-doc-view="${esc(d.id)}"
                  data-doc-name="${esc(d.file_name)}"
                >
                  দেখুন
                </button>
              </div>`
            )
            .join('')}</div>`
        : `<small>কোনো ডকুমেন্ট নেই</small>`;

      return `
        <tr>
          <td><strong>${esc(p.client_code || '-')}</strong></td>
          <td>
            <strong>${esc(p.full_name || 'Unnamed')}</strong><br />
            <small>${esc(p.email || '-')}</small>
          </td>
          <td>
            <div>${esc(p.mobile_number || '-')}</div>
            <small>${esc(p.district || '-')}</small>
          </td>
          <td>${esc(p.highest_education || '-')}</td>
          <td>${docsHtml}</td>
          <td>
            <button type="button" class="btn btn-primary btn-xs" data-client-edit="${esc(p.id)}">
              এডিট / সম্পূর্ণ ফর্ম
            </button>
          </td>
        </tr>
      `;
    })
    .join('');
}

function renderSlotTargetOptions() {
  const sel = $('#slTargetUser');
  if (!sel) return;
  const current = sel.value;
  const opts = ['<option value="">সকল ক্লায়েন্ট (All Clients)</option>'].concat(
    (state.overview.profiles || []).map(
      p =>
        `<option value="${esc(p.id)}">${esc(p.client_code || 'CLIENT')} • ${esc(p.full_name || p.email || '-')}</option>`
    )
  );
  sel.innerHTML = opts.join('');
  if (current) sel.value = current;
}

function renderSlotsList() {
  const wrap = $('#slotsList');
  if (!wrap) return;
  const list = state.overview.slots || [];
  if (!list.length) {
    wrap.innerHTML = `<div class="empty-msg">কোনো কাস্টম আপলোড স্লট পাওয়া যায়নি।</div>`;
    return;
  }

  const profMap = new Map((state.overview.profiles || []).map(p => [p.id, p]));
  wrap.innerHTML = list
    .map(slot => {
      const targetProf = slot.target_user_id ? profMap.get(slot.target_user_id) : null;
      const scopeLabel = targetProf
        ? `${targetProf.client_code} (${targetProf.full_name || targetProf.email})`
        : 'সকল ক্লায়েন্ট (All)';
      const kindText = slot.accepted_kind === 'image' ? 'শুধুমাত্র ছবি' : 'ছবি ও PDF';
      const isEditing = Number(state.editingSlotId) === Number(slot.id);

      return `
        <article class="job-item ${isEditing ? 'is-editing' : ''}">
          <div class="job-top">
            <div>
              <h3 class="job-title">${esc(slot.title_bn)}</h3>
              <div class="job-org">${esc(slot.title_en || '')} • Key: <code>${esc(slot.slot_key)}</code></div>
            </div>
            <div class="job-badges">
              <span class="${slot.is_active === false ? 'badge-draft' : 'badge-active'}">
                ${slot.is_active === false ? 'লুকানো' : 'সক্রিয়'}
              </span>
              <span class="badge badge-open">${esc(kindText)}</span>
            </div>
          </div>
          <div class="job-meta">
            <span>প্রযোজ্য: <strong>${esc(scopeLabel)}</strong></span>
            <span>সাইজ সীমা: <strong>${Number(slot.max_mb || 5)} MB</strong></span>
            <span>সিরিয়াল: <strong>#${Number(slot.sort_order ?? 10)}</strong></span>
          </div>
          <div class="job-actions">
            <button class="btn btn-primary btn-xs" type="button" data-slot-edit="${slot.id}">এডিট</button>
            <button class="btn btn-light btn-xs" type="button" data-slot-toggle="${slot.id}">
              ${slot.is_active === false ? 'সক্রিয় করুন' : 'হাইড করুন'}
            </button>
            <button class="btn btn-danger-ghost btn-xs" type="button" data-slot-delete="${slot.id}">ডিলিট</button>
          </div>
        </article>
      `;
    })
    .join('');
}

async function loadOverview() {
  setToast('ডাটা লোড হচ্ছে...');
  try {
    const data = await apiJson('/api/admin/overview');
    state.overview = data;
    showWorkspace(data.username);
    renderSchemaBanner();
    renderKpis();
    renderJobsList();
    renderServicesGrid();
    renderServicePreview();
    renderOrdersTable();
    renderClientsTable();
    renderSlotTargetOptions();
    renderSlotsList();
    renderReviewsAndLogs();
    renderPromoCodesList();
    setToast(`আপডেটেড • ${new Date().toLocaleTimeString('en-GB')}`);
  } catch (err) {
    if (err.status === 401) {
      setToken('');
      showLogin('সেশনের মেয়াদ শেষ হয়েছে। আবার লগইন করুন।');
      return;
    }
    setToast(err.message, true);
  }
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const btn = $('#loginSubmitBtn');
  const errEl = $('#loginError');
  errEl.hidden = true;
  btn.disabled = true;
  btn.textContent = 'যাচাই হচ্ছে...';

  try {
    const data = await apiJson('/api/login', {
      method: 'POST',
      body: JSON.stringify({
        username: $('#loginUser').value.trim(),
        password: $('#loginPass').value
      })
    });
    setToken(data.token);
    $('#loginPass').value = '';
    await loadOverview();
  } catch (err) {
    errEl.hidden = false;
    errEl.textContent = err.message || 'লগইন ব্যর্থ হয়েছে।';
  } finally {
    btn.disabled = false;
    btn.textContent = 'লগইন করুন';
  }
}

async function handleJobFormSubmit(e) {
  e.preventDefault();
  const payload = collectJobFormPayload();
  const editingId = $('#jobEditingId').value;
  const submitBtn = $('#jobFormSubmitBtn');
  submitBtn.disabled = true;
  setJobFormMsg('সেভ হচ্ছে...');

  try {
    if (editingId) {
      await apiJson(`/api/admin/jobs/${editingId}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      setJobFormMsg('বিজ্ঞপ্তি সফলভাবে আপডেট হয়েছে।');
      setToast('বিজ্ঞপ্তি আপডেট করা হয়েছে।');
    } else {
      await apiJson('/api/admin/jobs', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setJobFormMsg('নতুন বিজ্ঞপ্তি সফলভাবে প্রকাশ হয়েছে।');
      setToast('নতুন বিজ্ঞপ্তি যোগ করা হয়েছে।');
    }
    populateJobForm(null);
    await loadOverview();
  } catch (err) {
    setJobFormMsg(err.message, true);
    setToast(err.message, true);
  } finally {
    submitBtn.disabled = false;
  }
}

async function handleToggleJobActive(jobId) {
  const job = (state.overview.jobs || []).find(j => Number(j.id) === Number(jobId));
  if (!job) return;
  try {
    await apiJson(`/api/admin/jobs/${jobId}`, {
      method: 'PUT',
      body: JSON.stringify({
        ...job,
        isActive: job.isActive === false
      })
    });
    setToast(job.isActive === false ? 'বিজ্ঞপ্তি পাবলিশ করা হয়েছে।' : 'বিজ্ঞপ্তি হাইড করা হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  }
}

async function handleDeleteJob(jobId) {
  const job = (state.overview.jobs || []).find(j => Number(j.id) === Number(jobId));
  if (!job) return;
  const label = job.jobDesignation || job.title || `#${job.id}`;
  if (!window.confirm(`আপনি কি "${label}" বিজ্ঞপ্তিটি ডিলিট করতে চান?`)) return;

  try {
    await apiJson(`/api/admin/jobs/${jobId}`, { method: 'DELETE' });
    if (Number(state.editingJobId) === Number(jobId)) {
      populateJobForm(null);
    }
    setToast('বিজ্ঞপ্তি ডিলিট করা হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  }
}

async function handleOrderSave(orderId, btn) {
  const payEl = document.querySelector(`[data-order-pay="${CSS.escape(orderId)}"]`);
  const workEl = document.querySelector(`[data-order-work="${CSS.escape(orderId)}"]`);
  const noteEl = document.querySelector(`[data-order-note="${CSS.escape(orderId)}"]`);
  if (!payEl || !workEl) return;

  btn.disabled = true;
  btn.textContent = 'সেভ হচ্ছে...';
  try {
    const data = await apiJson(`/api/admin/orders/${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        payment_status: payEl.value,
        work_status: workEl.value,
        admin_notes: noteEl ? noteEl.value.trim() : ''
      })
    });
    setToast(
      data.sheetUpdated
        ? `অর্ডার ${orderId} আপডেট হয়েছে (DB + Google Sheet)`
        : `অর্ডার ${orderId} DB-তে আপডেট হয়েছে`
    );
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'সেভ করুন';
  }
}

async function handleViewClientDoc(docId, fileName) {
  try {
    setToast(`${fileName || 'Document'} খোলা হচ্ছে...`);
    const res = await fetch(`/api/admin/documents/${encodeURIComponent(docId)}/file?inline=1`, {
      headers: { Authorization: `Bearer ${state.token}` }
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `Failed to load document (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setToast('');
  } catch (err) {
    setToast(err.message, true);
  }
}

function bindEvents() {
  initBulkEntry();
  $('#loginForm')?.addEventListener('submit', handleLoginSubmit);

  $('#deskLogoutBtn')?.addEventListener('click', () => {
    setToken('');
    state.overview = { jobs: [], jobsError: null, orders: [], profiles: [], documents: [] };
    showLogin('');
  });

  $('#refreshAllBtn')?.addEventListener('click', loadOverview);

  document.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('#jobForm')?.addEventListener('submit', handleJobFormSubmit);
  $('#jobFormResetBtn')?.addEventListener('click', () => populateJobForm(null));
  $('#jobFormCancelBtn')?.addEventListener('click', () => populateJobForm(null));

  $('#jobSearch')?.addEventListener('input', renderJobsList);
  $('#jobFilter')?.addEventListener('change', renderJobsList);
  $('#jobSourceFilter')?.addEventListener('change', renderJobsList);
  $('#orderSearch')?.addEventListener('input', renderOrdersTable);
  $('#clientSearch')?.addEventListener('input', renderClientsTable);

  $('#jobsList')?.addEventListener('click', e => {
    const editBtn = e.target.closest('[data-job-edit]');
    if (editBtn) {
      const job = (state.overview.jobs || []).find(
        j => Number(j.id) === Number(editBtn.dataset.jobEdit)
      );
      if (job) {
        populateJobForm(job);
        window.scrollTo({ top: 150, behavior: 'smooth' });
      }
      return;
    }

    const toggleBtn = e.target.closest('[data-job-toggle]');
    if (toggleBtn) {
      handleToggleJobActive(Number(toggleBtn.dataset.jobToggle));
      return;
    }

    const delBtn = e.target.closest('[data-job-delete]');
    if (delBtn) {
      handleDeleteJob(Number(delBtn.dataset.jobDelete));
    }
  });

  $('#ordersBody')?.addEventListener('click', e => {
    const saveBtn = e.target.closest('[data-order-save]');
    if (saveBtn) {
      handleOrderSave(saveBtn.dataset.orderSave, saveBtn);
      return;
    }
    const detailsBtn = e.target.closest('[data-order-details]');
    if (detailsBtn) {
      openOrderDetailsModal(detailsBtn.dataset.orderDetails);
      return;
    }
    const manageBtn = e.target.closest('[data-order-manage]');
    if (manageBtn) {
      state.selectedOrderId = manageBtn.dataset.orderManage;
      renderOrderDetailCard();
      $('#orderDetailCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  $('#orderDetailsCloseBtn')?.addEventListener('click', closeOrderDetailsModal);
  $('#orderDetailsDoneBtn')?.addEventListener('click', closeOrderDetailsModal);
  $('#orderDetailsModal')?.addEventListener('click', e => {
    if (e.target.id === 'orderDetailsModal') closeOrderDetailsModal();
  });
  $('#orderDetailsManageBtn')?.addEventListener('click', () => {
    const orderId = $('#orderDetailsBody')?.dataset.orderId;
    closeOrderDetailsModal();
    if (!orderId) return;
    state.selectedOrderId = orderId;
    renderOrderDetailCard();
    $('#orderDetailCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  $('#orderDetailCloseBtn')?.addEventListener('click', () => {
    state.selectedOrderId = null;
    if ($('#orderDetailCard')) $('#orderDetailCard').hidden = true;
  });
  $('#orderAddAppBtn')?.addEventListener('click', () => {
    if ($('#orderAddAppWrap')) $('#orderAddAppWrap').hidden = !$('#orderAddAppWrap').hidden;
  });
  $('#orderAddAppForm')?.addEventListener('submit', handleAddOrderApplicationSubmit);
  $('#orderRetrySheetBtn')?.addEventListener('click', handleRetrySelectedOrderSheet);

  $('#orderApplicationsList')?.addEventListener('click', e => {
    const saveAppBtn = e.target.closest('[data-app-save]');
    if (saveAppBtn) {
      handleApplicationSave(saveAppBtn.dataset.appSave, saveAppBtn);
      return;
    }
    const delivBtn = e.target.closest('[data-app-delivery]');
    if (delivBtn) {
      openDeliveryModal(delivBtn.dataset.appDelivery);
    }
  });

  $('#deliveryModalCloseBtn')?.addEventListener('click', closeDeliveryModal);
  $('#deliveryModal')?.addEventListener('click', e => {
    if (e.target === $('#deliveryModal')) closeDeliveryModal();
  });
  $('#deliveryForm')?.addEventListener('submit', handleDeliverySubmit);

  $('#reviewsModerationBody')?.addEventListener('click', e => {
    const saveRevBtn = e.target.closest('[data-rev-save]');
    if (saveRevBtn) handleReviewSave(saveRevBtn.dataset.revSave, saveRevBtn);
  });

  $('#sheetSyncLogsList')?.addEventListener('click', e => {
    const retryBtn = e.target.closest('[data-retry-sheet-order]');
    if (retryBtn) retrySheetForOrder(retryBtn.dataset.retrySheetOrder, retryBtn);
  });

  $('#promoForm')?.addEventListener('submit', handlePromoFormSubmit);
  $('#promoFormResetBtn')?.addEventListener('click', () => populatePromoForm(null));
  $('#promoFormCancelBtn')?.addEventListener('click', () => populatePromoForm(null));
  $('#promoCodesList')?.addEventListener('click', e => {
    const editBtn = e.target.closest('[data-promo-edit]');
    if (editBtn) {
      const p = (state.overview.promoCodes || []).find(x => Number(x.id) === Number(editBtn.dataset.promoEdit));
      if (p) populatePromoForm(p);
      return;
    }
    const togBtn = e.target.closest('[data-promo-toggle]');
    if (togBtn) {
      handleTogglePromoActive(Number(togBtn.dataset.promoToggle));
      return;
    }
    const delBtn = e.target.closest('[data-promo-delete]');
    if (delBtn) handleDeletePromo(Number(delBtn.dataset.promoDelete));
  });

  $('#clientsBody')?.addEventListener('click', e => {
    const editBtn = e.target.closest('[data-client-edit]');
    if (editBtn) {
      const prof = (state.overview.profiles || []).find(p => p.id === editBtn.dataset.clientEdit);
      if (prof) openClientEditor(prof);
      return;
    }

    const viewBtn = e.target.closest('[data-doc-view]');
    if (viewBtn) {
      handleViewClientDoc(viewBtn.dataset.docView, viewBtn.dataset.docName);
    }
  });

  $('#newClientProfileBtn')?.addEventListener('click', () => openClientEditor(null));
  $('#clientEditorCloseBtn')?.addEventListener('click', closeClientEditor);
  $('#clientEditorCancelBtn')?.addEventListener('click', closeClientEditor);
  $('#clientProfileForm')?.addEventListener('input', syncAdminClientFormPanels);
  $('#clientProfileForm')?.addEventListener('change', syncAdminClientFormPanels);
  $('#clientProfileForm')?.addEventListener('submit', handleClientProfileSubmit);

  $('#slotForm')?.addEventListener('submit', handleSlotFormSubmit);
  $('#slotFormResetBtn')?.addEventListener('click', () => populateSlotForm(null));
  $('#slotFormCancelBtn')?.addEventListener('click', () => populateSlotForm(null));
  $('#slotsList')?.addEventListener('click', e => {
    const editBtn = e.target.closest('[data-slot-edit]');
    if (editBtn) {
      const slot = (state.overview.slots || []).find(s => Number(s.id) === Number(editBtn.dataset.slotEdit));
      if (slot) populateSlotForm(slot);
      return;
    }
    const toggleBtn = e.target.closest('[data-slot-toggle]');
    if (toggleBtn) {
      handleToggleSlotActive(Number(toggleBtn.dataset.slotToggle));
      return;
    }
    const delBtn = e.target.closest('[data-slot-delete]');
    if (delBtn) {
      handleDeleteSlot(Number(delBtn.dataset.slotDelete));
    }
  });

  $('#serviceForm')?.addEventListener('submit', handleServiceFormSubmit);
  $('#serviceForm')?.addEventListener('input', renderServicePreview);
  $('#serviceForm')?.addEventListener('change', renderServicePreview);
  $('#serviceFormResetBtn')?.addEventListener('click', () => populateServiceForm(null));
  $('#serviceFormCancelBtn')?.addEventListener('click', () => populateServiceForm(null));

  $('#servicesGrid')?.addEventListener('click', e => {
    const editBtn = e.target.closest('[data-srv-edit]');
    if (editBtn) {
      const srv = (state.overview.services || []).find(
        s => Number(s.id) === Number(editBtn.dataset.srvEdit)
      );
      if (srv) {
        populateServiceForm(srv);
        window.scrollTo({ top: 150, behavior: 'smooth' });
      }
      return;
    }

    const toggleBtn = e.target.closest('[data-srv-toggle]');
    if (toggleBtn) {
      handleToggleServiceActive(Number(toggleBtn.dataset.srvToggle));
      return;
    }

    const delBtn = e.target.closest('[data-srv-delete]');
    if (delBtn) {
      handleDeleteService(Number(delBtn.dataset.srvDelete));
    }
  });
}

function buildServiceCardHtml(s, { isPreview = false, isEditing = false } = {}) {
  const tier = s.tier || 'সার্ভিস প্যাকেজ';
  const badge = s.badge || '';
  const title = s.title || 'সার্ভিসের নাম';
  const desc = s.description || 'সার্ভিসের সংক্ষিপ্ত বিবরণ এখানে দেখাবে।';
  const price = Number(s.price ?? 99);
  const unit = s.unit || '/ প্রতি আবেদন';
  const ctaText = s.ctaText || 'সার্ভিস নিন ↗';
  const feats = Array.isArray(s.features)
    ? s.features
    : String(s.features || '')
        .split(/\r?\n/)
        .map(v => v.trim())
        .filter(Boolean);
  const btnClass =
    s.btnStyle === 'light'
      ? 'btn-light'
      : s.btnStyle === 'primary'
        ? 'btn-primary'
        : s.isFeatured
          ? 'btn-light'
          : 'btn-outline';

  const adminBar = isPreview
    ? ''
    : `
      <div class="service-card-admin-bar">
        <span class="${s.isActive === false ? 'badge-draft' : 'badge-active'}">
          ${s.isActive === false ? 'লুকানো' : 'প্রকাশিত'} • #${Number(s.sortOrder ?? 10)}
        </span>
        <div class="btn-row">
          <button class="btn btn-primary btn-xs" type="button" data-srv-edit="${s.id}">এডিট</button>
          <button class="btn btn-light btn-xs" type="button" data-srv-toggle="${s.id}">
            ${s.isActive === false ? 'পাবলিশ' : 'হাইড'}
          </button>
          <button class="btn btn-danger-ghost btn-xs" type="button" data-srv-delete="${s.id}">ডিলিট</button>
        </div>
      </div>
    `;

  return `
    <article class="pricing-card ${s.isFeatured ? 'featured' : ''} ${isEditing ? 'is-editing' : ''}">
      <div class="pricing-top">
        <span class="pricing-tier">${esc(tier)}</span>
        ${badge ? `<span class="pricing-badge">${esc(badge)}</span>` : ''}
      </div>
      <h3>${esc(title)}</h3>
      <p class="pricing-desc">${esc(desc)}</p>
      <div class="price-row">
        <span class="price-amount">৳${price}</span>
        <span class="price-unit">${esc(unit)}</span>
      </div>
      <ul class="pricing-features">
        ${
          feats.length
            ? feats.map(f => `<li>${esc(f)}</li>`).join('')
            : '<li>সার্ভিস সুবিধাসমূহ এখানে দেখাবে</li>'
        }
      </ul>
      <button type="button" class="btn ${btnClass} pricing-cta">${esc(ctaText)}</button>
      ${adminBar}
    </article>
  `;
}

function collectServiceFormPayload() {
  return {
    tier: $('#sTier')?.value.trim() || '',
    tierEn: $('#sTierEn')?.value.trim() || '',
    badge: $('#sBadge')?.value.trim() || '',
    badgeEn: $('#sBadgeEn')?.value.trim() || '',
    title: $('#sTitle')?.value.trim() || '',
    titleEn: $('#sTitleEn')?.value.trim() || '',
    description: $('#sDescription')?.value.trim() || '',
    descriptionEn: $('#sDescriptionEn')?.value.trim() || '',
    price: Number($('#sPrice')?.value || 0),
    sortOrder: Number($('#sSortOrder')?.value || 10),
    unit: $('#sUnit')?.value.trim() || '',
    unitEn: $('#sUnitEn')?.value.trim() || '',
    ctaText: $('#sCtaText')?.value.trim() || '',
    ctaTextEn: $('#sCtaTextEn')?.value.trim() || '',
    btnStyle: $('#sBtnStyle')?.value || 'outline',
    features: $('#sFeatures')?.value || '',
    featuresEn: $('#sFeaturesEn')?.value || '',
    isFeatured: Boolean($('#sIsFeatured')?.checked),
    isActive: $('#sIsActive') ? $('#sIsActive').checked : true,
    category: $('#sCategory')?.value || 'govt_jobs',
    deliveryTime: $('#sDeliveryTime')?.value.trim() || '',
    deliveryTimeEn: $('#sDeliveryTimeEn')?.value.trim() || '',
    instructionsBn: $('#sInstructionsBn')?.value.trim() || '',
    instructionsEn: $('#sInstructionsEn')?.value.trim() || '',
    requiredFields: $('#sRequiredFields')?.value || '',
    requiredDocs: $('#sRequiredDocs')?.value || '',
    isAvailable: $('#sIsAvailable') ? $('#sIsAvailable').checked : true
  };
}

function renderServicePreview() {
  const wrap = $('#serviceLivePreview');
  if (!wrap) return;
  wrap.innerHTML = buildServiceCardHtml(collectServiceFormPayload(), { isPreview: true });
}

function renderServicesGrid() {
  const wrap = $('#servicesGrid');
  if (!wrap) return;
  const list = state.overview.services || [];
  if (!list.length) {
    wrap.innerHTML = `<div class="empty-msg">কোনো সার্ভিস কার্ড পাওয়া যায়নি।</div>`;
    return;
  }
  wrap.innerHTML = list
    .map(s =>
      buildServiceCardHtml(s, {
        isPreview: false,
        isEditing: Number(state.editingServiceId) === Number(s.id)
      })
    )
    .join('');
}

function populateServiceForm(s) {
  state.editingServiceId = s ? s.id : null;
  $('#serviceEditingId').value = s ? String(s.id) : '';
  $('#serviceFormHeading').textContent = s
    ? `সার্ভিস কার্ড এডিট করছেন (#${s.id})`
    : 'নতুন সার্ভিস কার্ড যোগ করুন';
  $('#serviceFormSubmitBtn').textContent = s ? 'পরিবর্তন সেভ করুন' : 'সার্ভিস কার্ড সেভ করুন';
  $('#serviceFormCancelBtn').hidden = !s;

  $('#sTier').value = s?.tier || '';
  $('#sTierEn').value = s?.tierEn || '';
  $('#sBadge').value = s?.badge || '';
  $('#sBadgeEn').value = s?.badgeEn || '';
  $('#sTitle').value = s?.title || '';
  $('#sTitleEn').value = s?.titleEn || '';
  $('#sDescription').value = s?.description || '';
  $('#sDescriptionEn').value = s?.descriptionEn || '';
  $('#sPrice').value = s?.price !== undefined ? String(s.price) : '';
  $('#sSortOrder').value = s?.sortOrder !== undefined ? String(s.sortOrder) : '10';
  $('#sUnit').value = s?.unit || '';
  $('#sUnitEn').value = s?.unitEn || '';
  $('#sCtaText').value = s?.ctaText || '';
  $('#sCtaTextEn').value = s?.ctaTextEn || '';
  $('#sBtnStyle').value = s?.btnStyle || 'outline';
  $('#sFeatures').value = Array.isArray(s?.features) ? s.features.join('\n') : s?.features || '';
  $('#sFeaturesEn').value = Array.isArray(s?.featuresEn)
    ? s.featuresEn.join('\n')
    : s?.featuresEn || '';
  $('#sIsFeatured').checked = Boolean(s?.isFeatured);
  $('#sIsActive').checked = s ? s.isActive !== false : true;
  if ($('#sCategory')) $('#sCategory').value = s?.category || 'govt_jobs';
  if ($('#sDeliveryTime')) $('#sDeliveryTime').value = s?.deliveryTime || '';
  if ($('#sDeliveryTimeEn')) $('#sDeliveryTimeEn').value = s?.deliveryTimeEn || '';
  if ($('#sInstructionsBn')) $('#sInstructionsBn').value = s?.instructionsBn || '';
  if ($('#sInstructionsEn')) $('#sInstructionsEn').value = s?.instructionsEn || '';
  if ($('#sRequiredFields')) {
    const rf = Array.isArray(s?.requiredFields) ? s.requiredFields : [];
    $('#sRequiredFields').value = rf.map(f => (typeof f === 'string' ? f : (f.labelBn || f.labelEn || f.key || ''))).filter(Boolean).join('\n');
  }
  if ($('#sRequiredDocs')) {
    const rd = Array.isArray(s?.requiredDocs) ? s.requiredDocs : [];
    $('#sRequiredDocs').value = rd.join('\n');
  }
  if ($('#sIsAvailable')) $('#sIsAvailable').checked = s ? s.isAvailable !== false : true;

  setServiceFormMsg('');
  renderServicePreview();
  renderServicesGrid();
}

async function handleServiceFormSubmit(e) {
  e.preventDefault();
  const payload = collectServiceFormPayload();
  const editingId = $('#serviceEditingId').value;
  const submitBtn = $('#serviceFormSubmitBtn');
  submitBtn.disabled = true;
  setServiceFormMsg('সেভ হচ্ছে...');

  try {
    if (editingId) {
      await apiJson(`/api/admin/services/${editingId}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      setServiceFormMsg('সার্ভিস কার্ড সফলভাবে আপডেট হয়েছে।');
      setToast('সার্ভিস কার্ড আপডেট করা হয়েছে।');
    } else {
      await apiJson('/api/admin/services', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setServiceFormMsg('নতুন সার্ভিস কার্ড সফলভাবে যোগ হয়েছে।');
      setToast('নতুন সার্ভিস কার্ড যোগ করা হয়েছে।');
    }
    populateServiceForm(null);
    await loadOverview();
  } catch (err) {
    setServiceFormMsg(err.message, true);
    setToast(err.message, true);
  } finally {
    submitBtn.disabled = false;
  }
}

async function handleToggleServiceActive(srvId) {
  const srv = (state.overview.services || []).find(s => Number(s.id) === Number(srvId));
  if (!srv) return;
  try {
    await apiJson(`/api/admin/services/${srvId}`, {
      method: 'PUT',
      body: JSON.stringify({
        ...srv,
        isActive: srv.isActive === false
      })
    });
    setToast(srv.isActive === false ? 'সার্ভিস কার্ড পাবলিশ করা হয়েছে।' : 'সার্ভিস কার্ড হাইড করা হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  }
}

async function handleDeleteService(srvId) {
  const srv = (state.overview.services || []).find(s => Number(s.id) === Number(srvId));
  if (!srv) return;
  if (!window.confirm(`আপনি কি "${srv.title}" সার্ভিস কার্ডটি ডিলিট করতে চান?`)) return;

  try {
    await apiJson(`/api/admin/services/${srvId}`, { method: 'DELETE' });
    if (Number(state.editingServiceId) === Number(srvId)) {
      populateServiceForm(null);
    }
    setToast('সার্ভিস কার্ড ডিলিট করা হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  }
}

function setClientFormMsg(message, isError = false) {
  const el = $('#clientFormMsg');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('is-error', Boolean(isError));
}

function setSlotFormMsg(message, isError = false) {
  const el = $('#slotFormMsg');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('is-error', Boolean(isError));
}

function syncAdminClientFormPanels() {
  const form = $('#clientProfileForm');
  if (!form) return;
  if ($('#cMastersWrap')) {
    $('#cMastersWrap').hidden = !Boolean($('#cMastersChk')?.checked);
  }
  if ($('#cExpWrap')) {
    $('#cExpWrap').hidden = !Boolean($('#cExpChk')?.checked);
  }
  const same = Boolean($('#cSameAsPresent')?.checked);
  const srcMap = {
    permCareOf: 'presentCareOf',
    permDistrict: 'district',
    permVillage: 'presentVillage',
    permUpazila: 'presentUpazila',
    permPostOffice: 'presentPostOffice',
    permPostCode: 'presentPostCode'
  };
  Object.entries(srcMap).forEach(([dest, src]) => {
    const el = form.elements[dest];
    if (!el) return;
    if (same) {
      el.value = form.elements[src]?.value || '';
      el.readOnly = true;
    } else {
      el.readOnly = false;
    }
  });
}

function openClientEditor(profile) {
  const card = $('#clientEditorCard');
  const form = $('#clientProfileForm');
  if (!card || !form) return;

  form.reset();
  state.editingClientId = profile ? profile.id : null;
  $('#cEditUserId').value = profile ? profile.id : '';
  $('#cEmail').readOnly = Boolean(profile);
  $('#clientEditorHeading').textContent = profile
    ? `প্রোফাইল এডিট: ${profile.client_code || ''} (${profile.full_name || profile.email || ''})`
    : 'নতুন ক্লায়েন্ট প্রোফাইল তৈরি করুন';
  $('#clientFormSubmitBtn').textContent = profile
    ? 'ক্লায়েন্ট প্রোফাইল আপডেট করুন'
    : 'নতুন ক্লায়েন্ট তৈরি ও সেভ করুন';

  if (profile) {
    const app =
      profile.application_data && typeof profile.application_data === 'object'
        ? profile.application_data
        : {};
    const mapped = {
      ...app,
      email: profile.email || app.email || '',
      name: profile.full_name || app.name || '',
      phone: profile.mobile_number || app.phone || '',
      dob: profile.date_of_birth || app.dob || '',
      nid: profile.nid_number || app.nid || '',
      gender: profile.gender || app.gender || '',
      education: profile.highest_education || app.education || '',
      district: profile.district || app.district || '',
      sscResultOnly: app.sscResultOnly || profile.ssc_result_board || '',
      hscResultOnly: app.hscResultOnly || profile.hsc_result_board || '',
      gradSubject: app.gradSubject || profile.graduation_details || '',
      presentVillage: app.presentVillage || profile.full_address || '',
      nationality: app.nationality || 'Bangladeshi'
    };

    Object.entries(mapped).forEach(([k, v]) => {
      const el = form.elements[k];
      if (!el) return;
      if (el.type === 'checkbox') el.checked = Boolean(v);
      else el.value = v ?? '';
    });
  } else {
    form.elements.nationality.value = 'Bangladeshi';
  }

  syncAdminClientFormPanels();
  setClientFormMsg('');
  card.hidden = false;
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function closeClientEditor() {
  state.editingClientId = null;
  if ($('#clientEditorCard')) $('#clientEditorCard').hidden = true;
}

function formatJoin(parts) {
  return parts.map(p => String(p || '').trim()).filter(Boolean).join(', ');
}

async function handleClientProfileSubmit(e) {
  e.preventDefault();
  const form = e.target;
  const appData = {};
  Array.from(form.elements).forEach(el => {
    if (!el.name) return;
    appData[el.name] = el.type === 'checkbox' ? Boolean(el.checked) : el.value.trim();
  });
  if (appData.sameAsPresent) {
    appData.permCareOf = appData.presentCareOf || '';
    appData.permDistrict = appData.district || '';
    appData.permVillage = appData.presentVillage || '';
    appData.permUpazila = appData.presentUpazila || '';
    appData.permPostOffice = appData.presentPostOffice || '';
    appData.permPostCode = appData.presentPostCode || '';
  }

  const payload = {
    email: appData.email || '',
    full_name: appData.name || '',
    mobile_number: appData.phone || '',
    date_of_birth: appData.dob || null,
    nid_number: appData.nid || '',
    gender: appData.gender || '',
    highest_education: appData.education || '',
    district: appData.district || '',
    ssc_result_board: formatJoin([appData.sscExam, appData.sscResultOnly, appData.sscBoard, appData.sscYear]),
    hsc_result_board: formatJoin([appData.hscExam, appData.hscResultOnly, appData.hscBoard, appData.hscYear]),
    graduation_details: formatJoin([appData.gradExam, appData.gradSubject, appData.gradUniversity, appData.gradResult, appData.gradYear]),
    full_address: formatJoin([appData.presentVillage, appData.presentUpazila, appData.presentPostOffice, appData.district, appData.presentPostCode]),
    application_data: appData
  };

  const userId = $('#cEditUserId').value;
  const btn = $('#clientFormSubmitBtn');
  btn.disabled = true;
  setClientFormMsg('সেভ হচ্ছে...');
  try {
    if (userId) {
      await apiJson(`/api/admin/clients/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      setToast('ক্লায়েন্ট প্রোফাইল আপডেট হয়েছে।');
    } else {
      await apiJson('/api/admin/clients', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setToast('নতুন ক্লায়েন্ট প্রোফাইল তৈরি হয়েছে।');
    }
    closeClientEditor();
    await loadOverview();
  } catch (err) {
    setClientFormMsg(err.message, true);
    setToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

function populateSlotForm(slot) {
  state.editingSlotId = slot ? slot.id : null;
  $('#slotEditingId').value = slot ? String(slot.id) : '';
  $('#slotFormHeading').textContent = slot
    ? `আপলোড অপশন এডিট করছেন (#${slot.id})`
    : 'নতুন ছবি / ডকুমেন্ট আপলোড অপশন যোগ করুন';
  $('#slotFormSubmitBtn').textContent = slot ? 'পরিবর্তন সেভ করুন' : 'আপলোড অপশন সেভ করুন';
  $('#slotFormCancelBtn').hidden = !slot;

  $('#slTitleBn').value = slot?.title_bn || '';
  $('#slTitleEn').value = slot?.title_en || '';
  $('#slDescBn').value = slot?.description_bn || '';
  $('#slDescEn').value = slot?.description_en || '';
  $('#slKind').value = slot?.accepted_kind || 'image_pdf';
  $('#slMaxMb').value = String(slot?.max_mb || 5);
  $('#slTargetUser').value = slot?.target_user_id || '';
  $('#slSortOrder').value = slot?.sort_order !== undefined ? String(slot.sort_order) : '10';
  $('#slIsActive').checked = slot ? slot.is_active !== false : true;

  setSlotFormMsg('');
  renderSlotsList();
}

async function handleSlotFormSubmit(e) {
  e.preventDefault();
  const payload = {
    title_bn: $('#slTitleBn').value.trim(),
    title_en: $('#slTitleEn').value.trim(),
    description_bn: $('#slDescBn').value.trim(),
    description_en: $('#slDescEn').value.trim(),
    accepted_kind: $('#slKind').value,
    max_mb: Number($('#slMaxMb').value || 5),
    target_user_id: $('#slTargetUser').value || null,
    sort_order: Number($('#slSortOrder').value || 10),
    is_active: $('#slIsActive').checked
  };
  const editingId = $('#slotEditingId').value;
  const btn = $('#slotFormSubmitBtn');
  btn.disabled = true;
  setSlotFormMsg('সেভ হচ্ছে...');
  try {
    if (editingId) {
      await apiJson(`/api/admin/slots/${editingId}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      setSlotFormMsg('আপলোড অপশন আপডেট হয়েছে।');
      setToast('আপলোড অপশন আপডেট করা হয়েছে।');
    } else {
      await apiJson('/api/admin/slots', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setSlotFormMsg('নতুন আপলোড অপশন যোগ হয়েছে।');
      setToast('নতুন আপলোড অপশন তৈরি করা হয়েছে।');
    }
    populateSlotForm(null);
    await loadOverview();
  } catch (err) {
    setSlotFormMsg(err.message, true);
    setToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function handleToggleSlotActive(slotId) {
  const slot = (state.overview.slots || []).find(s => Number(s.id) === Number(slotId));
  if (!slot) return;
  try {
    await apiJson(`/api/admin/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({
        ...slot,
        is_active: slot.is_active === false
      })
    });
    setToast(slot.is_active === false ? 'অপশন সক্রিয় করা হয়েছে।' : 'অপশন হাইড করা হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  }
}

async function handleDeleteSlot(slotId) {
  const slot = (state.overview.slots || []).find(s => Number(s.id) === Number(slotId));
  if (!slot) return;
  if (!window.confirm(`আপনি কি "${slot.title_bn}" আপলোড অপশনটি ডিলিট করতে চান?`)) return;
  try {
    await apiJson(`/api/admin/slots/${slotId}`, { method: 'DELETE' });
    if (Number(state.editingSlotId) === Number(slotId)) {
      populateSlotForm(null);
    }
    setToast('আপলোড অপশন ডিলিট করা হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  }
}

async function init() {
  bindEvents();
  if (!state.token) {
    showLogin('');
    return;
  }
  try {
    await apiJson('/api/session');
    await loadOverview();
  } catch (_) {
    setToken('');
    showLogin('');
  }
}

const APP_WORK_STATUS_LIST = [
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

function renderOrderDetailCard() {
  const card = $('#orderDetailCard');
  const listEl = $('#orderApplicationsList');
  if (!card || !listEl) return;
  if (!state.selectedOrderId) {
    card.hidden = true;
    return;
  }
  const order = (state.overview.orders || []).find(o => o.order_id === state.selectedOrderId);
  if (!order) {
    card.hidden = true;
    return;
  }

  card.hidden = false;
  $('#orderDetailHeading').textContent = `অর্ডার #${order.order_id} — ইন্ডিপেন্ডেন্ট আবেদন ট্র্যাকিং`;
  const reqData = order.service_request_data && Object.keys(order.service_request_data).length
    ? ' • সার্ভিস তথ্য: ' + Object.entries(order.service_request_data).map(([k, v]) => `${k}: ${v}`).join(' | ')
    : '';
  $('#orderDetailMeta').textContent = `${order.customer_name || order.client_code || ''} (${order.email || ''}) • মোট ৳${order.amount || 0}${reqData}`;

  const apps = (state.overview.applications || []).filter(a => a.order_id === order.order_id);
  const delivByApp = new Map((state.overview.deliveries || []).map(d => [d.application_id, d]));

  if (!apps.length) {
    listEl.innerHTML = `<div class="empty-msg">এই অর্ডারে এখনো কোনো ইন্ডিপেন্ডেন্ট আবেদন সারি নেই। "+ আবেদন যোগ" বাটন দিয়ে যোগ করুন অথবা SQL মাইগ্রেশন রান করুন।</div>`;
    return;
  }

  listEl.innerHTML = apps.map(app => {
    const deliv = delivByApp.get(app.id);
    const curStatus = APP_WORK_STATUS_LIST.includes(app.status) ? app.status : 'Pending';
    return `
      <article class="job-item" style="flex-direction:column;align-items:stretch;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
          <div>
            <strong>${esc(app.app_code || '')} — ${esc(app.job_title)}</strong>
            <div style="font-size:12px;color:#5a695f;">${esc(app.organization_name || '-')} • ফি: ৳${Number(app.fee || 0)} ${deliv ? `• <b style="color:#166534;">✓ Delivery Ready (ID: ${esc(deliv.app_user_id || '-')}${deliv.has_pin ? ', PIN✓' : ''}${deliv.has_password ? ', Pass✓' : ''}${deliv.confirmation_doc_id ? ', PDF✓' : ''})</b>` : ''}</div>
          </div>
          <button type="button" class="btn btn-primary btn-xs" data-app-delivery="${esc(app.id)}">
            ${deliv ? 'ডেলিভারি / PDF আপডেট' : '+ ডেলিভারি ও PDF দিন'}
          </button>
        </div>
        <div class="form-grid three-col">
          <div class="field">
            <label>আবেদন স্ট্যাটাস</label>
            <select class="inline-select" data-app-status="${esc(app.id)}">
              ${APP_WORK_STATUS_LIST.map(st => `<option value="${esc(st)}" ${curStatus === st ? 'selected' : ''}>${esc(st)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>সম্ভাব্য ডেলিভারি (ETA)</label>
            <input class="inline-input" data-app-eta="${esc(app.id)}" value="${esc(app.expected_delivery_date || '')}" placeholder="e.g. Today 8 PM" />
          </div>
          <div class="field">
            <label>অ্যাডমিন অভ্যন্তরীণ নোট</label>
            <input class="inline-input" data-app-admin-note="${esc(app.id)}" value="${esc(app.admin_note || '')}" placeholder="Internal note..." />
          </div>
          <div class="field" style="grid-column:span 2;">
            <label>ক্লায়েন্টকে দেখানোর মেসেজ (Customer Note)</label>
            <input class="inline-input" data-app-cust-note="${esc(app.id)}" value="${esc(app.customer_note || '')}" placeholder="ক্লায়েন্ট ড্যাশবোর্ডে এই আপডেট দেখবে..." />
          </div>
          <div class="field" style="display:flex;align-items:flex-end;">
            <button type="button" class="btn btn-light btn-xs" style="width:100%;" data-app-save="${esc(app.id)}">স্ট্যাটাস ও নোট সেভ</button>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

async function handleApplicationSave(appId, btn) {
  const stEl = document.querySelector(`[data-app-status="${CSS.escape(appId)}"]`);
  const etaEl = document.querySelector(`[data-app-eta="${CSS.escape(appId)}"]`);
  const admEl = document.querySelector(`[data-app-admin-note="${CSS.escape(appId)}"]`);
  const custEl = document.querySelector(`[data-app-cust-note="${CSS.escape(appId)}"]`);
  if (!stEl) return;

  btn.disabled = true;
  try {
    await apiJson(`/api/admin/applications/${encodeURIComponent(appId)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        status: stEl.value,
        expected_delivery_date: etaEl?.value.trim() || '',
        admin_note: admEl?.value.trim() || '',
        customer_note: custEl?.value.trim() || '',
        timeline_note: custEl?.value.trim() || ''
      })
    });
    setToast('আবেদন স্ট্যাটাস ও টাইমলাইন আপডেট হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function handleAddOrderApplicationSubmit(e) {
  e.preventDefault();
  if (!state.selectedOrderId) return;
  try {
    await apiJson(`/api/admin/orders/${encodeURIComponent(state.selectedOrderId)}/applications`, {
      method: 'POST',
      body: JSON.stringify({
        job_title: $('#newAppTitle').value.trim(),
        job_title_en: $('#newAppTitleEn').value.trim(),
        organization_name: $('#newAppOrg').value.trim(),
        fee: Number($('#newAppFee').value || 0),
        service_category: $('#newAppCategory').value
      })
    });
    e.target.reset();
    $('#orderAddAppWrap').hidden = true;
    setToast('অর্ডারে নতুন আবেদন সারি যোগ হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  }
}

async function retrySheetForOrder(orderId, btn) {
  if (!orderId) return;
  if (btn) btn.disabled = true;
  try {
    const res = await apiJson(`/api/admin/orders/${encodeURIComponent(orderId)}/retry-sheet-sync`, { method: 'POST' });
    setToast(res.synced ? `Order ${orderId} Sheet-এ সিঙ্ক হয়েছে।` : 'Sheet sync ব্যর্থ হয়েছে।', !res.synced);
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleRetrySelectedOrderSheet() {
  if (!state.selectedOrderId) return;
  await retrySheetForOrder(state.selectedOrderId, $('#orderRetrySheetBtn'));
}

function openDeliveryModal(appId) {
  const modal = $('#deliveryModal');
  if (!modal) return;
  const app = (state.overview.applications || []).find(a => a.id === appId);
  const deliv = (state.overview.deliveries || []).find(d => d.application_id === appId);
  if (!app) return;

  $('#deliveryForm')?.reset();
  $('#delivAppId').value = appId;
  $('#deliveryModalTitle').textContent = `ডেলিভারি: ${app.app_code || ''} (${app.job_title})`;
  $('#delivPortalUrl').value = deliv?.portal_url || app.portal_url || '';
  $('#delivUserId').value = deliv?.app_user_id || '';
  $('#delivSubmittedDate').value = deliv?.submitted_date || new Date().toISOString().slice(0, 10);
  $('#delivTracking').value = deliv?.tracking_number || '';
  $('#delivPayRef').value = deliv?.payment_ref || '';
  $('#delivInstructions').value = deliv?.instructions || '';
  $('#deliveryFormMsg').textContent = deliv?.has_pin || deliv?.has_password
    ? 'আগে থেকে এনক্রিপ্টেড PIN/Pass সংরক্ষিত আছে (নতুন লিখলে কেবল তখনই পরিবর্তন হবে)।'
    : '';
  modal.hidden = false;
}

function closeDeliveryModal() {
  if ($('#deliveryModal')) $('#deliveryModal').hidden = true;
}

async function handleDeliverySubmit(e) {
  e.preventDefault();
  const appId = $('#delivAppId').value;
  if (!appId) return;
  const btn = $('#deliverySubmitBtn');
  const msg = $('#deliveryFormMsg');
  btn.disabled = true;
  msg.textContent = 'এনক্রিপ্ট ও সেভ হচ্ছে...';

  try {
    const fd = new FormData(e.target);
    fd.set('mark_completed', $('#delivMarkCompleted').checked ? 'true' : 'false');
    const res = await fetch(`/api/admin/applications/${encodeURIComponent(appId)}/delivery`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${state.token}` },
      body: fd
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Delivery failed (${res.status})`);
    setToast('আবেদন ডেলিভারি ও ক্রেডেনশিয়াল ক্লায়েন্ট ভল্টে সংরক্ষিত হয়েছে।');
    closeDeliveryModal();
    await loadOverview();
  } catch (err) {
    msg.textContent = err.message;
    setToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

function renderReviewsAndLogs() {
  const revBody = $('#reviewsModerationBody');
  if (revBody) {
    const reviews = state.overview.reviews || [];
    if (!reviews.length) {
      revBody.innerHTML = `<tr><td colspan="4">এখনো কোনো রিভিউ জমা পড়েনি।</td></tr>`;
    } else {
      revBody.innerHTML = reviews.map(r => `
        <tr>
          <td><strong>${esc(r.order_id)}</strong><br /><small>${esc(r.customer_name || '-')}</small></td>
          <td><b>${'★'.repeat(Math.max(1, Number(r.rating || 5)))}</b><br /><span>${esc(r.comment)}</span></td>
          <td><input class="inline-input" data-rev-reply="${esc(r.id)}" value="${esc(r.admin_reply || '')}" placeholder="ধন্যবাদ / উত্তর লিখুন..." /></td>
          <td>
            <label class="toggle-row" style="margin-bottom:6px;"><input type="checkbox" data-rev-approved="${esc(r.id)}" ${r.is_approved ? 'checked' : ''} /> <span>পাবলিশড</span></label>
            <button type="button" class="btn btn-primary btn-xs" data-rev-save="${esc(r.id)}">সেভ</button>
          </td>
        </tr>
      `).join('');
    }
  }

  const syncList = $('#sheetSyncLogsList');
  if (syncList) {
    const logs = state.overview.sheetSyncLogs || [];
    syncList.innerHTML = logs.length
      ? logs.map(l => `
          <div class="job-item">
            <div>
              <strong>${esc(l.order_id)} • ${esc(l.action)}</strong>
              <span class="${l.status === 'synced' ? 'badge-active' : 'badge-draft'}">${esc(l.status)}</span>
              <div style="font-size:12px;color:#5a695f;">${esc(l.error_message || 'OK')} • ${new Date(l.created_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</div>
            </div>
            ${l.status !== 'synced' && l.order_id ? `<button type="button" class="btn btn-light btn-xs" data-retry-sheet-order="${esc(l.order_id)}">↻ Retry</button>` : ''}
          </div>
        `).join('')
      : `<div class="empty-msg">কোনো Sync Log নেই।</div>`;
  }

  const actList = $('#adminActivityLogsList');
  if (actList) {
    const logs = state.overview.activityLogs || [];
    actList.innerHTML = logs.length
      ? logs.slice(0, 25).map(l => `
          <div class="job-item">
            <div>
              <strong>${esc(l.action)} (${esc(l.entity_type)} #${esc(l.entity_id)})</strong>
              <div style="font-size:12px;color:#5a695f;">By ${esc(l.actor)} • ${new Date(l.created_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</div>
            </div>
          </div>
        `).join('')
      : `<div class="empty-msg">কোনো Activity Log নেই।</div>`;
  }
}

async function handleReviewSave(revId, btn) {
  const appChk = document.querySelector(`[data-rev-approved="${CSS.escape(revId)}"]`);
  const repIn = document.querySelector(`[data-rev-reply="${CSS.escape(revId)}"]`);
  btn.disabled = true;
  try {
    await apiJson(`/api/admin/reviews/${encodeURIComponent(revId)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        is_approved: Boolean(appChk?.checked),
        admin_reply: repIn?.value.trim() || ''
      })
    });
    setToast('রিভিউ আপডেট হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

function renderPromoCodesList() {
  const wrap = $('#promoCodesList');
  if (!wrap) return;
  const list = state.overview.promoCodes || [];
  if (!list.length) {
    wrap.innerHTML = `<div class="empty-msg">কোনো প্রোমো কোড তৈরি করা হয়নি।</div>`;
    return;
  }
  wrap.innerHTML = list.map(p => {
    const discLabel = p.discount_type === 'percent'
      ? `${p.discount_value}% ছাড়${p.max_discount ? ` (সর্বোচ্চ ৳${p.max_discount})` : ''}`
      : `৳${p.discount_value} ছাড়`;
    const usageLabel = p.usage_limit ? `${p.used_count || 0}/${p.usage_limit} ব্যবহৃত` : `${p.used_count || 0} বার ব্যবহৃত`;
    const expLabel = p.expires_at ? ` • মেয়াদ: ${new Date(p.expires_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}` : '';
    return `
      <article class="job-item">
        <div>
          <strong>${esc(p.code)}</strong>
          <span class="${p.is_active === false ? 'badge-draft' : 'badge-active'}">${p.is_active === false ? 'বন্ধ' : 'সক্রিয়'}</span>
          <div style="font-size:12.5px;margin-top:3px;">${esc(discLabel)} • ন্যূনতম অর্ডার ৳${Number(p.min_order_amount || 0)} • ${esc(usageLabel)}${esc(expLabel)}</div>
          ${p.description ? `<div style="font-size:11.5px;color:#5a695f;">${esc(p.description)}</div>` : ''}
        </div>
        <div class="job-actions">
          <button type="button" class="btn btn-primary btn-xs" data-promo-edit="${p.id}">এডিট</button>
          <button type="button" class="btn btn-light btn-xs" data-promo-toggle="${p.id}">${p.is_active === false ? 'চালু করুন' : 'বন্ধ করুন'}</button>
          <button type="button" class="btn btn-danger-ghost btn-xs" data-promo-delete="${p.id}">ডিলিট</button>
        </div>
      </article>
    `;
  }).join('');
}

function populatePromoForm(p) {
  state.editingPromoId = p ? p.id : null;
  $('#promoEditingId').value = p ? String(p.id) : '';
  $('#promoFormHeading').textContent = p ? `প্রোমো কোড এডিট (${p.code})` : 'নতুন ডিসকাউন্ট প্রোমো কোড তৈরি করুন';
  $('#promoFormSubmitBtn').textContent = p ? 'পরিবর্তন সেভ করুন' : 'প্রোমো কোড সেভ করুন';
  $('#promoFormCancelBtn').hidden = !p;
  $('#pCode').value = p?.code || '';
  $('#pType').value = p?.discount_type || 'fixed';
  $('#pValue').value = p?.discount_value ? String(p.discount_value) : '';
  $('#pMaxDiscount').value = p?.max_discount ? String(p.max_discount) : '';
  $('#pMinOrder').value = p?.min_order_amount !== undefined ? String(p.min_order_amount) : '0';
  $('#pUsageLimit').value = p?.usage_limit ? String(p.usage_limit) : '';
  $('#pExpiresAt').value = p?.expires_at ? new Date(p.expires_at).toISOString().slice(0, 16) : '';
  $('#pIsActive').checked = p ? p.is_active !== false : true;
  $('#pDesc').value = p?.description || '';
  if ($('#promoFormMsg')) $('#promoFormMsg').textContent = '';
}

async function handlePromoFormSubmit(e) {
  e.preventDefault();
  const payload = {
    code: $('#pCode').value.trim().toUpperCase(),
    discount_type: $('#pType').value,
    discount_value: Number($('#pValue').value || 0),
    max_discount: $('#pMaxDiscount').value ? Number($('#pMaxDiscount').value) : null,
    min_order_amount: Number($('#pMinOrder').value || 0),
    usage_limit: $('#pUsageLimit').value ? Number($('#pUsageLimit').value) : null,
    expires_at: $('#pExpiresAt').value || null,
    is_active: $('#pIsActive').checked,
    description: $('#pDesc').value.trim()
  };
  const editingId = $('#promoEditingId').value;
  const btn = $('#promoFormSubmitBtn');
  btn.disabled = true;
  try {
    if (editingId) {
      await apiJson(`/api/admin/promos/${editingId}`, { method: 'PUT', body: JSON.stringify(payload) });
      setToast('প্রোমো কোড আপডেট হয়েছে।');
    } else {
      await apiJson('/api/admin/promos', { method: 'POST', body: JSON.stringify(payload) });
      setToast('নতুন প্রোমো কোড তৈরি হয়েছে।');
    }
    populatePromoForm(null);
    await loadOverview();
  } catch (err) {
    if ($('#promoFormMsg')) $('#promoFormMsg').textContent = err.message;
    setToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function handleTogglePromoActive(promoId) {
  const p = (state.overview.promoCodes || []).find(x => Number(x.id) === Number(promoId));
  if (!p) return;
  try {
    await apiJson(`/api/admin/promos/${promoId}`, {
      method: 'PUT',
      body: JSON.stringify({ ...p, is_active: p.is_active === false })
    });
    setToast(p.is_active === false ? 'প্রোমো কোড চালু হয়েছে।' : 'প্রোমো কোড বন্ধ করা হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  }
}

async function handleDeletePromo(promoId) {
  const p = (state.overview.promoCodes || []).find(x => Number(x.id) === Number(promoId));
  if (!p || !window.confirm(`"${p.code}" প্রোমো কোডটি ডিলিট করবেন?`)) return;
  try {
    await apiJson(`/api/admin/promos/${promoId}`, { method: 'DELETE' });
    if (Number(state.editingPromoId) === Number(promoId)) populatePromoForm(null);
    setToast('প্রোমো কোড ডিলিট হয়েছে।');
    await loadOverview();
  } catch (err) {
    setToast(err.message, true);
  }
}

init();

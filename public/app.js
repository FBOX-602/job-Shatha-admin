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
    slotsError: null
  },
  editingJobId: null,
  editingServiceId: null,
  editingClientId: null,
  editingSlotId: null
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

  const filtered = (state.overview.jobs || []).filter(job => {
    if (filter === 'active' && job.isActive === false) return false;
    if (filter === 'inactive' && job.isActive !== false) return false;
    if (filter === 'open' && job.status !== 'open') return false;
    if (filter === 'soon' && job.status !== 'soon') return false;
    if (!query) return true;
    const hay = `${job.title} ${job.titleEn} ${job.org} ${job.orgEn} ${job.short} ${job.shortEn} ${job.ministry}`.toLowerCase();
    return hay.includes(query);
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
      const statusBadge =
        job.status === 'soon'
          ? `<span class="badge badge-soon">শীঘ্রই শেষ</span>`
          : `<span class="badge badge-open">আবেদন চলছে</span>`;

      return `
        <article class="job-item ${isEditing ? 'is-editing' : ''}">
          <div class="job-top">
            <div>
              <h3 class="job-title">${esc(job.title)}</h3>
              <div class="job-org">${esc(job.org)} (${esc(job.short || job.shortEn || '-')})</div>
            </div>
            <div class="job-badges">
              ${activeBadge}
              ${statusBadge}
            </div>
          </div>

          <div class="job-meta">
            <span>ক্যাটাগরি: <strong>${esc(categoryLabel(job.category))}</strong></span>
            <span>পদ: <strong>${esc(job.vacancies || '-')}</strong></span>
            <span>ফি: <strong>৳${Number(job.fee || 0)}</strong></span>
            <span>শেষ তারিখ: <strong>${esc(job.end || job.deadline || '-')}</strong></span>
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
  $('#jobFormSubmitBtn').textContent = job ? 'পরিবর্তন সেভ করুন' : 'বিজ্ঞপ্তি প্রকাশ করুন';
  $('#jobFormCancelBtn').hidden = !job;

  $('#fTitle').value = job?.title || '';
  $('#fTitleEn').value = job?.titleEn || '';
  $('#fOrg').value = job?.org || '';
  $('#fOrgEn').value = job?.orgEn || '';
  $('#fShort').value = job?.short || '';
  $('#fShortEn').value = job?.shortEn || '';
  $('#fMinistry').value = job?.ministry || '';
  $('#fMinistryEn').value = job?.ministryEn || '';
  $('#fCategory').value = job?.category || 'admin';
  $('#fStatus').value = job?.status || 'open';
  $('#fVacancies').value = job?.vacancies || '';
  $('#fVacanciesEn').value = job?.vacanciesEn || '';
  $('#fGrade').value = job?.grade || '';
  $('#fGradeEn').value = job?.gradeEn || '';
  $('#fSalary').value = job?.salary || '';
  $('#fSalaryEn').value = job?.salaryEn || '';
  $('#fStart').value = job?.start || '';
  $('#fStartEn').value = job?.startEn || '';
  $('#fEnd').value = job?.end || '';
  $('#fEndEn').value = job?.endEn || '';
  $('#fDeadline').value = job?.deadline || '';
  $('#fDeadlineEn').value = job?.deadlineEn || '';
  $('#fFee').value = job?.fee !== undefined ? String(job.fee) : '';
  $('#fOfficial').value = job?.official || '';
  $('#fDescription').value = job?.description || '';
  $('#fDescriptionEn').value = job?.descriptionEn || '';
  $('#fDuties').value = job?.duties || '';
  $('#fDutiesEn').value = job?.dutiesEn || '';
  $('#fRequirements').value = Array.isArray(job?.requirements)
    ? job.requirements.join('\n')
    : job?.requirements || '';
  $('#fRequirementsEn').value = Array.isArray(job?.requirementsEn)
    ? job.requirementsEn.join('\n')
    : job?.requirementsEn || '';
  $('#fIsActive').checked = job ? job.isActive !== false : true;

  setJobFormMsg('');
  renderJobsList();
}

function collectJobFormPayload() {
  return {
    title: $('#fTitle').value.trim(),
    titleEn: $('#fTitleEn').value.trim(),
    org: $('#fOrg').value.trim(),
    orgEn: $('#fOrgEn').value.trim(),
    short: $('#fShort').value.trim(),
    shortEn: $('#fShortEn').value.trim(),
    ministry: $('#fMinistry').value.trim(),
    ministryEn: $('#fMinistryEn').value.trim(),
    category: $('#fCategory').value,
    status: $('#fStatus').value,
    vacancies: $('#fVacancies').value.trim(),
    vacanciesEn: $('#fVacanciesEn').value.trim(),
    grade: $('#fGrade').value.trim(),
    gradeEn: $('#fGradeEn').value.trim(),
    salary: $('#fSalary').value.trim(),
    salaryEn: $('#fSalaryEn').value.trim(),
    start: $('#fStart').value.trim(),
    startEn: $('#fStartEn').value.trim(),
    end: $('#fEnd').value.trim(),
    endEn: $('#fEndEn').value.trim(),
    deadline: $('#fDeadline').value.trim() || $('#fEnd').value.trim(),
    deadlineEn: $('#fDeadlineEn').value.trim() || $('#fEndEn').value.trim(),
    fee: Number($('#fFee').value || 0),
    official: $('#fOfficial').value.trim(),
    description: $('#fDescription').value.trim(),
    descriptionEn: $('#fDescriptionEn').value.trim(),
    duties: $('#fDuties').value.trim(),
    dutiesEn: $('#fDutiesEn').value.trim(),
    requirements: $('#fRequirements').value,
    requirementsEn: $('#fRequirementsEn').value,
    isActive: $('#fIsActive').checked
  };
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
  const workOptions = ['Pending', 'In Progress', 'Completed', 'Rejected'];

  tbody.innerHTML = filtered
    .map(order => {
      const prof = profileByUser.get(order.user_id);
      const items = Array.isArray(order.items) ? order.items : [];
      const itemNames = items.map(i => i.title || i.titleEn || `Job #${i.id}`).join(', ');
      const created = order.created_at
        ? new Date(order.created_at).toLocaleString('en-GB', {
            dateStyle: 'medium',
            timeStyle: 'short'
          })
        : '-';

      const payVal = payOptions.includes(order.payment_status) ? order.payment_status : 'Pending';
      const workVal = workOptions.includes(order.work_status) ? order.work_status : 'Pending';

      return `
        <tr data-order-row="${esc(order.order_id)}">
          <td>
            <strong>${esc(order.order_id)}</strong><br />
            <small>${esc(created)}</small>
          </td>
          <td>
            <strong>${esc(order.customer_name || prof?.full_name || order.client_code || 'Client')}</strong><br />
            <small>${esc(order.client_code || '-')} • ${esc(order.email || '-')}</small>
          </td>
          <td>
            <div>${esc(itemNames || '-')}</div>
            <small>মোট: <strong>৳${Number(order.amount || 0)}</strong></small>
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
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-order-save="${esc(order.order_id)}"
            >
              সেভ করুন
            </button>
          </td>
        </tr>
      `;
    })
    .join('');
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
  if (!window.confirm(`আপনি কি "${job.title}" বিজ্ঞপ্তিটি ডিলিট করতে চান?`)) return;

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
    }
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
    isActive: $('#sIsActive') ? $('#sIsActive').checked : true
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

init();

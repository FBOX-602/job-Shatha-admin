const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

function toBnDigits(val) {
  return String(val ?? '').replace(/\d/g, d => BN_DIGITS[Number(d)] || d);
}

function toAsciiDigits(val) {
  return String(val ?? '').replace(/[০-৯]/g, d => {
    const idx = BN_DIGITS.indexOf(d);
    return idx >= 0 ? String(idx) : d;
  });
}

function normalizeTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[-–—/(),.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseIntSafe(val) {
  const ascii = toAsciiDigits(val).replace(/[^\d]/g, '');
  return ascii ? Number(ascii) : null;
}

function formatDateEn(isoOrDate) {
  if (!isoOrDate) return '';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Dhaka' });
}

function formatDateBn(isoOrDate) {
  if (!isoOrDate) return '';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  const months = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d).split('-');
  const day = toBnDigits(parts[2]);
  const month = months[Number(parts[1]) - 1] || parts[1];
  const year = toBnDigits(parts[0]);
  return `${day} ${month} ${year}`;
}

/**
 * Classify into one of existing DB allowed categories: ('admin', 'education', 'health', 'finance').
 */
function classifyCategory(orgName = '', titleEn = '', ministry = '') {
  const hay = `${orgName} ${titleEn} ${ministry}`.toLowerCase();
  if (/(health|medical|hospital|nursing|family planning|স্বাস্থ্য|চিকিৎসা|নার্স)/.test(hay)) return 'health';
  if (/(education|school|college|university|teacher|শিক্ষা|শিক্ষক|বিশ্ববিদ্যালয়|মাদ্রাসা)/.test(hay)) return 'education';
  if (/(finance|tax|vat|customs|bank|audit|account|অর্থ|কর|ভ্যাট|ব্যাংক|অডিট|হিসাব)/.test(hay)) return 'finance';
  return 'admin';
}

function computeStatus(deadlineIso) {
  if (!deadlineIso) return 'open';
  const ms = new Date(deadlineIso).getTime() - Date.now();
  const days = ms / (1000 * 60 * 60 * 24);
  return days >= 0 && days <= 5 ? 'soon' : 'open';
}

/**
 * Find matching position row in extracted PDF positions using title + vacancy matching.
 */
function matchPdfPosition(details, extractedPdf) {
  const positions = Array.isArray(extractedPdf?.positions) ? extractedPdf.positions : [];
  if (positions.length === 1) return positions[0];

  const targetBn = normalizeTitle(details.job_title_bn);
  const targetEn = normalizeTitle(details.job_title);

  // Exact match on English or Bangla normalized title
  let found = positions.find(p =>
    (targetEn && normalizeTitle(p.titleEn) === targetEn) ||
    (targetBn && normalizeTitle(p.titleBn) === targetBn)
  );
  if (found) return found;

  // Fallback fuzzy token overlap + vacancy match
  const vacNum = parseIntSafe(details.vacancy);
  let best = null;
  let bestScore = 0;
  for (const p of positions) {
    let score = 0;
    const pEn = normalizeTitle(p.titleEn);
    const pBn = normalizeTitle(p.titleBn);
    if (targetEn && pEn) {
      const tokens = targetEn.split(' ').filter(w => w.length > 2);
      const hits = tokens.filter(t => pEn.includes(t)).length;
      score += hits * 3;
    }
    if (vacNum !== null && parseIntSafe(p.vacanciesEn || p.vacanciesBn) === vacNum) {
      score += 2;
    }
    if (pBn && targetBn && (pBn.includes(targetBn) || targetBn.includes(pBn))) {
      score += 5;
    }
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return bestScore >= 3 ? best : null;
}

/**
 * Cross-check Alljobs listing metadata vs PDF extracted row and map strictly into existing public.job_circulars schema.
 */
function mapCircularToDb({ details, orgInfo, sourceUrl, pdfUrl, pdfSha256, extractedPdf, serviceFee = 99 }) {
  const pos = matchPdfPosition(details, extractedPdf);
  if (!pos) {
    const err = new Error(`Could not match listing "${details.job_title}" (${details.job_id}) to a position row inside PDF.`);
    err.code = 'NEEDS_MANUAL_REVIEW';
    throw err;
  }

  const conflicts = [];
  const webVac = parseIntSafe(details.vacancy);
  const pdfVac = parseIntSafe(pos.vacanciesEn || pos.vacanciesBn);
  if (webVac !== null && pdfVac !== null && webVac !== pdfVac) {
    conflicts.push(`Vacancy mismatch: Alljobs=${webVac}, PDF=${pdfVac}`);
  }
  const webAd = String(details.advertisement_no || '').trim();
  const pdfAd = String(extractedPdf.memoNo || '').trim();
  if (webAd && webAd !== 'N/A' && pdfAd && !pdfAd.includes(webAd) && !webAd.includes(pdfAd)) {
    conflicts.push(`Memo/Ad No mismatch: Alljobs=${webAd}, PDF=${pdfAd}`);
  }
  const webApply = String(details.application_site || '').trim().replace(/\/+$/, '');
  const pdfApply = String(extractedPdf.applyUrl || '').trim().replace(/\/+$/, '');
  if (webApply && pdfApply && webApply.toLowerCase() !== pdfApply.toLowerCase()) {
    conflicts.push(`Portal URL difference: Alljobs=${webApply}, PDF=${pdfApply}`);
  }

  const orgMeta = details.job_utilities_govtorganization || orgInfo || {};
  const orgEn = String(orgMeta.name || extractedPdf.organizationEn || '').trim();
  const orgBn = String(orgMeta.name_bn || extractedPdf.organizationBn || orgEn).trim();
  const shortEn = String(orgMeta.short_name || orgEn.slice(0, 12)).trim();
  const shortBn = String(orgMeta.short_name || shortEn).trim();
  const ministryBn = String(extractedPdf.ministryBn || orgBn).trim();
  const ministryEn = String(extractedPdf.ministryEn || orgEn).trim();

  const titleBn = String(pos.titleBn || details.job_title_bn || details.job_title).trim();
  const titleEn = String(details.job_title || pos.titleEn || titleBn).trim();

  const vacEnNum = pdfVac ?? webVac;
  const vacanciesEn = pos.vacanciesEn || (vacEnNum !== null ? String(vacEnNum) : String(details.vacancy || ''));
  const vacanciesBn = pos.vacanciesBn || (vacEnNum !== null ? `${toBnDigits(vacEnNum)}টি` : vacanciesEn);

  const startBn = extractedPdf.startDateBn || formatDateBn(details.published_date);
  const startEn = extractedPdf.startDateEn || formatDateEn(details.published_date);
  const endBn = extractedPdf.deadlineDateBn || formatDateBn(details.deadline_date);
  const endEn = extractedPdf.deadlineDateEn || formatDateEn(details.deadline_date);

  const feeTextBn = pos.examFeeTextBn || (pos.examFeeBdt ? `৳${toBnDigits(pos.examFeeBdt)}/-` : 'বিজ্ঞপ্তি অনুযায়ী');
  const feeTextEn = pos.examFeeBdt ? `BDT ${pos.examFeeBdt}` : 'As per circular';
  const ageBn = extractedPdf.ageConditionBn || (details.min_age && details.max_age ? `${toBnDigits(details.min_age)}–${toBnDigits(details.max_age)} বছর` : '');
  const ageEn = extractedPdf.ageConditionEn || (details.min_age && details.max_age ? `${details.min_age}–${details.max_age} years` : '');

  const reqsBn = [
    ...(Array.isArray(pos.requirementsBn) ? pos.requirementsBn : []),
    ...(ageBn ? [`বয়সসীমা: ${ageBn}`] : []),
    `সরকারি পরীক্ষার ফি: ${feeTextBn}`,
    ...(Array.isArray(pos.specialConditionsBn) ? pos.specialConditionsBn : []),
    ...(Array.isArray(extractedPdf.generalConditionsBn) ? extractedPdf.generalConditionsBn : [])
  ].map(s => String(s || '').trim()).filter(Boolean);

  const reqsEn = [
    ...(Array.isArray(pos.requirementsEn) ? pos.requirementsEn : []),
    ...(ageEn ? [`Age Limit: ${ageEn}`] : []),
    `Official Govt Exam Fee: ${feeTextEn}`,
    ...(Array.isArray(extractedPdf.generalConditionsEn) ? extractedPdf.generalConditionsEn : [])
  ].map(s => String(s || '').trim()).filter(Boolean);

  const descriptionBnParts = [
    `${orgBn}-এ "${titleBn}" পদে নিয়োগ বিজ্ঞপ্তি (শূন্য পদ: ${vacanciesBn}, ${pos.gradeBn || ''}, বেতন স্কেল: ${pos.salaryBn || ''})।`,
    ageBn ? `বয়সসীমা: ${ageBn}।` : '',
    `সরকারি আবেদন ফি: ${feeTextBn}। ${extractedPdf.smsInstructionsBn || ''}`,
    `আবেদন শুরু: ${startBn} | শেষ তারিখ: ${endBn}।`,
    conflicts.length ? `যাচাই নোট (Conflict Flag): ${conflicts.join(' ; ')}` : '',
    `সূত্র (Alljobs Job ID): ${details.job_id} | স্মারক/বিজ্ঞপ্তি নং: ${pdfAd || webAd} | মূল PDF: ${pdfUrl} | ওয়েব সূত্র: ${sourceUrl}`
  ].filter(Boolean);

  const descriptionEnParts = [
    `Recruitment circular at ${orgEn} for "${titleEn}" (Vacancies: ${vacanciesEn}, ${pos.gradeEn || ''}, Pay Scale: ${pos.salaryEn || ''}).`,
    ageEn ? `Age Limit: ${ageEn}.` : '',
    `Official Govt Exam Fee: ${feeTextEn}. Apply online via ${webApply || pdfApply || 'official portal'}.`,
    `Start: ${startEn} | Deadline: ${endEn}.`,
    conflicts.length ? `Admin Review Flag: ${conflicts.join(' ; ')}` : '',
    `Source Ref: ${details.job_id} | Memo/Ad No: ${pdfAd || webAd} | Original PDF: ${pdfUrl} | Source URL: ${sourceUrl}`
  ].filter(Boolean);

  const dbPayload = {
    org: orgBn,
    org_en: orgEn,
    short_name: shortBn,
    short_en: shortEn,
    title: titleBn,
    title_en: titleEn,
    ministry: ministryBn,
    ministry_en: ministryEn,
    category: classifyCategory(orgEn, titleEn, ministryEn),
    vacancies: vacanciesBn,
    vacancies_en: vacanciesEn,
    grade: String(pos.gradeBn || '').trim(),
    grade_en: String(pos.gradeEn || pos.gradeBn || '').trim(),
    salary: String(pos.salaryBn || '').trim(),
    salary_en: String(pos.salaryEn || pos.salaryBn || '').trim(),
    start_date: startBn,
    start_en: startEn,
    end_date: endBn,
    end_en: endEn,
    deadline: endBn,
    deadline_en: endEn,
    status: computeStatus(details.deadline_date),
    fee: Math.max(0, Math.round(Number(serviceFee ?? 99))),
    description: descriptionBnParts.join('\n'),
    description_en: descriptionEnParts.join('\n'),
    requirements: reqsBn,
    requirements_en: reqsEn.length ? reqsEn : reqsBn,
    duties: String(pos.dutiesBn || `${titleBn} পদের দাপ্তরিক ও নিয়োগবিধি অনুযায়ী নির্ধারিত দায়িত্ব পালন।`).trim(),
    duties_en: String(pos.dutiesEn || `Perform official duties assigned to ${titleEn} as per government service rules.`).trim(),
    official_url: String(details.application_site || extractedPdf.applyUrl || '#').trim(),
    // Provenance shared with the public site's Teletalk public-card import
    // (additive migration 20261223000001_teletalk_public_cards.sql). The
    // importer retries without these columns when the migration has not
    // been applied yet, so older databases keep working.
    source: 'teletalk',
    external_id: Number.isFinite(Number(details.id)) ? Number(details.id) : String(details.id ?? ''),
    source_url: String(sourceUrl || ''),
    source_label: 'AllJobs by Teletalk',
    imported_at: new Date().toISOString(),
    is_active: false // Always Draft / Pending Review per Phase 6
  };

  const publicJobCode = String(details.job_id || '').trim();
  if (publicJobCode) dbPayload.job_code = publicJobCode;

  return {
    dbPayload,
    conflicts,
    matchedSerial: pos.serial || null,
    meta: {
      jobId: details.job_id,
      numericId: details.id,
      orgId: orgMeta.id || details.organization_id,
      orgWebsite: orgMeta.website || '',
      adNo: pdfAd || webAd,
      sourceUrl,
      pdfUrl,
      pdfSha256,
      officialExamFeeBdt: pos.examFeeBdt || null
    }
  };
}

module.exports = {
  normalizeTitle,
  matchPdfPosition,
  mapCircularToDb
};

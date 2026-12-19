'use strict';

/**
 * Circular expiry status for the admin desk.
 *
 * `job_circulars.start_date` / `end_date` are free text written by this panel
 * (`২০ ডিসেম্বর ২০২৬`, `20 Dec 2026`) or typed by the administrator, so the
 * parser below is deliberately tolerant. Everything is judged in Asia/Dhaka
 * (UTC+6) and the deadline day stays valid until 23:59:59 Dhaka.
 *
 * Read-only: this module never touches the database and never throws.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DHAKA_OFFSET_MS = 6 * HOUR_MS;

const BN_DIGITS = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9' };
const BN_MONTHS = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
const EN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const LABELS = {
  active: { label: 'চলমান (Active)', badge: 'active' },
  expiring_soon: { label: 'শেষ হচ্ছে (২৪ ঘণ্টা)', badge: 'soon' },
  expired: { label: 'মেয়াদ শেষ (Expired)', badge: 'expired' },
  upcoming: { label: 'আসছে (Upcoming)', badge: 'upcoming' },
  unscheduled: { label: 'তারিখ নেই', badge: 'draft' },
  closed: { label: 'বন্ধ (Closed)', badge: 'draft' },
  archived: { label: 'আর্কাইভ', badge: 'draft' }
};

function normalizeBn(value) {
  return String(value || '').normalize('NFC').replace(/\u09DF/g, '\u09AF').replace(/\u09BC/g, '');
}

function monthFromName(name) {
  const raw = String(name || '').trim();
  if (!raw) return null;
  const bn = normalizeBn(raw);
  for (let i = 0; i < BN_MONTHS.length; i += 1) if (normalizeBn(BN_MONTHS[i]) === bn) return i + 1;
  const en = raw.toLowerCase().replace(/[.,]/g, '').trim();
  const exact = EN_MONTHS.indexOf(en);
  if (exact >= 0) return exact + 1;
  const prefix = EN_MONTHS.findIndex((m) => en.length >= 3 && (m.startsWith(en) || en.startsWith(m)));
  return prefix >= 0 ? prefix + 1 : null;
}

function buildDate(y, m, d) {
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return { y: year, m: month, d: day, ymd: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` };
}

function parseDate(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/[০-৯]/g, (d) => BN_DIGITS[d] || d).replace(/\s+/g, ' ').trim();
  if (!text) return null;

  // Keep accepted text formats aligned with the public site's lifecycle parser.
  const cleaned = text
    .replace(/[ই|ি]ং/g, '')
    .replace(/(খ্রিস্টাব্দ|খ্রিষ্টাব্দ|সন)/g, '')
    .replace(/[।|]/g, ' ')
    .trim();

  let match = cleaned.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (match) {
    const iso = buildDate(match[1], match[2], match[3]);
    if (iso) return iso;
  }

  match = cleaned.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b/);
  if (match) {
    const dmy = buildDate(match[3], match[2], match[1]);
    if (dmy) return dmy;
    const mdy = buildDate(match[3], match[1], match[2]);
    if (mdy) return mdy;
  }

  match = cleaned.match(/\b(\d{1,2})\s+([^\s,]+)\s*,?\s*(\d{4})\b/);
  if (match) {
    const month = monthFromName(match[2]);
    if (month) {
      const date = buildDate(match[3], month, match[1]);
      if (date) return date;
    }
  }

  match = cleaned.match(/\b([^\s,]+)\s+(\d{1,2})\s*,?\s*(\d{4})\b/);
  if (match) {
    const month = monthFromName(match[1]);
    if (month) {
      const date = buildDate(match[3], month, match[2]);
      if (date) return date;
    }
  }

  // Match the public site's final fallback for compact YYYYMMDD dates.
  match = cleaned.match(/\b(\d{4})(\d{2})(\d{2})\b/);
  if (match) return buildDate(match[1], match[2], match[3]);

  return null;
}

function dayEndUtc(date) {
  return Date.UTC(date.y, date.m - 1, date.d) - DHAKA_OFFSET_MS + DAY_MS - 1;
}

function dayStartUtc(date) {
  return Date.UTC(date.y, date.m - 1, date.d) - DHAKA_OFFSET_MS;
}

function circularStatus(row, nowMs = Date.now()) {
  const record = row || {};
  try {
    const end = parseDate(record.end_date) || parseDate(record.end_en) || parseDate(record.deadline) || parseDate(record.deadline_en);
    const start = parseDate(record.start_date) || parseDate(record.start_en);
    const endAt = end ? dayEndUtc(end) : null;
    const startAt = start ? dayStartUtc(start) : null;
    const hoursLeft = endAt === null ? null : (endAt - nowMs) / HOUR_MS;

    let status;
    if (record.archived_at) status = 'archived';
    else if (record.closed_at || record.is_active === false) status = 'closed';
    else if (endAt === null) status = 'unscheduled';
    else if (nowMs > endAt) status = 'expired';
    else if (startAt !== null && nowMs < startAt) status = 'upcoming';
    else if (hoursLeft <= 24) status = 'expiring_soon';
    else status = 'active';

    const meta = LABELS[status] || LABELS.unscheduled;
    return {
      status,
      label: meta.label,
      badge: meta.badge,
      endYmd: end ? end.ymd : null,
      startYmd: start ? start.ymd : null,
      hoursLeft: hoursLeft === null ? null : Math.round(hoursLeft * 10) / 10,
      daysLeft: hoursLeft === null ? null : Math.floor(hoursLeft / 24)
    };
  } catch {
    return { status: 'unscheduled', label: LABELS.unscheduled.label, badge: 'draft', endYmd: null, startYmd: null, hoursLeft: null, daysLeft: null };
  }
}

module.exports = { circularStatus, parseDate };

const fs = require('fs');
const path = require('path');

const CACHE_DIR = path.join(__dirname, 'pdf_cache');
const PENDING_DIR = path.join(__dirname, 'pdf_pending');

function ensureDirs() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(PENDING_DIR, { recursive: true });
}

function getCachePath(sha256) {
  return path.join(CACHE_DIR, `${sha256}.json`);
}

function hasCachedExtraction(sha256) {
  return Boolean(sha256 && fs.existsSync(getCachePath(sha256)));
}

function readCachedExtraction(sha256) {
  const p = getCachePath(sha256);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function writeCachedExtraction(sha256, data) {
  ensureDirs();
  fs.writeFileSync(getCachePath(sha256), JSON.stringify(data, null, 2), 'utf8');
}

const EXTRACTION_PROMPT = `You are a high-precision Bangladesh Government Job Circular PDF extractor.
Read ALL pages of the attached PDF advertisement carefully (including scanned Bengali/English tables, headers, footnotes, age limits, fee rules, SMS instructions, quota rules, and deadlines).
Return STRICT valid JSON only (no markdown code fences) with this exact shape:
{
  "memoNo": "string (advertisement memo number from PDF, or empty)",
  "ministryBn": "string",
  "ministryEn": "string",
  "organizationBn": "string",
  "organizationEn": "string",
  "publishedDateText": "string",
  "startDateBn": "string",
  "startDateEn": "string",
  "deadlineDateBn": "string",
  "deadlineDateEn": "string",
  "applyUrl": "string",
  "ageConditionBn": "string",
  "ageConditionEn": "string",
  "smsInstructionsBn": "string",
  "generalConditionsBn": ["string"],
  "generalConditionsEn": ["string"],
  "positions": [
    {
      "serial": 1,
      "titleBn": "string",
      "titleEn": "string",
      "vacanciesBn": "string",
      "vacanciesEn": "string",
      "gradeBn": "string",
      "gradeEn": "string",
      "salaryBn": "string",
      "salaryEn": "string",
      "examFeeBdt": 0,
      "examFeeTextBn": "string",
      "requirementsBn": ["string"],
      "requirementsEn": ["string"],
      "dutiesBn": "string",
      "dutiesEn": "string",
      "specialConditionsBn": ["string"]
    }
  ]
}
Never invent information not written in the PDF. Preserve exact numbers, grades, pay scales, typing speeds, physical measurements, and dates.`;

async function callGeminiPdfExtractor(pdfBuffer, apiKey, model = 'gemini-2.5-flash') {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          { text: EXTRACTION_PROMPT },
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: pdfBuffer.toString('base64')
            }
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json'
    }
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini Vision PDF extraction failed (HTTP ${res.status}): ${errText.slice(0, 240)}`);
  }

  const json = await res.json();
  const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!rawText) {
    throw new Error('Gemini returned empty extraction output for PDF.');
  }
  const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
  const parsed = JSON.parse(cleaned);
  if (!Array.isArray(parsed?.positions) || parsed.positions.length === 0) {
    throw new Error('PDF parsed without any job positions array.');
  }
  return parsed;
}

/**
 * Inspects a PDF buffer: uses SHA-256 extraction cache first, otherwise Gemini Vision PDF API.
 * If unreadable or no OCR engine configured, stages PDF to pdf_pending/ and throws NEEDS_MANUAL_REVIEW.
 */
async function extractPdfContent({ pdfBuffer, sha256, pdfUrl }) {
  ensureDirs();
  const cached = readCachedExtraction(sha256);
  if (cached) {
    return { source: 'cache', sha256, extracted: cached };
  }

  const hasFont = pdfBuffer.toString('latin1').includes('/Font');
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();

  if (!apiKey) {
    const pendingPath = path.join(PENDING_DIR, `${sha256}.pdf`);
    if (!fs.existsSync(pendingPath)) {
      fs.writeFileSync(pendingPath, pdfBuffer);
    }
    const err = new Error(
      `PDF requires visual OCR (${hasFont ? 'embedded fonts present' : 'scanned image PDF'}) and GEMINI_API_KEY is not configured. Saved for manual/vision extraction: ${pendingPath}`
    );
    err.code = 'NEEDS_MANUAL_REVIEW';
    err.pendingPath = pendingPath;
    err.pdfUrl = pdfUrl;
    throw err;
  }

  const extracted = await callGeminiPdfExtractor(pdfBuffer, apiKey, process.env.GEMINI_MODEL || 'gemini-2.5-flash');
  writeCachedExtraction(sha256, {
    sha256,
    pdfUrl,
    extractedAt: new Date().toISOString(),
    ...extracted
  });
  return { source: 'gemini_vision', sha256, extracted };
}

module.exports = {
  CACHE_DIR,
  PENDING_DIR,
  hasCachedExtraction,
  readCachedExtraction,
  writeCachedExtraction,
  extractPdfContent
};

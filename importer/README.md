# Alljobs Government Circular Importer (Isolated Module)

Collects Bangladesh Government job circulars from `https://alljobs.teletalk.com.bd/jobs/government`, reads the original recruitment advertisement PDF (all pages + tables + conditions), maps fields into the existing `public.job_circulars` schema, checks duplicates, and saves records safely as **Draft (`is_active = false`)**.

## CLI Usage

```bash
# Dry-run test on a single organization (e.g. 1185 = Prime Minister's Office)
node importer/run.js --org=1185 --dry-run

# Live draft import for a single organization
node importer/run.js --org=1185

# Live draft import for the first 5 organizations
node importer/run.js --orgs=5

# Full government job circular scan across all organizations
node importer/run.js --all
```

## Scanned PDF Reading / OCR
- Teletalk Alljobs circulars are predominantly scanned raster PDFs without embedded text fonts.
- Already-read PDFs are cached by SHA-256 in `importer/pdf_cache/<sha256>.json`.
- For newly discovered scanned PDFs, set `GEMINI_API_KEY` (and optionally `GEMINI_MODEL=gemini-2.5-flash`) in `job_sathi_desk/.env`. Any PDF that cannot be read automatically is saved to `importer/pdf_pending/<sha256>.pdf` and flagged `NEEDS_MANUAL_REVIEW` without guessing values.

## Output & Reports
- Ledger: `importer/state/import_ledger.json`
- Reports: `importer/reports/import-report-<timestamp>.md` and `.json`
- Imported circulars always enter `public.job_circulars` with `is_active = false` so an admin can review and publish them from the existing Admin Desk.
- Rows are stamped with Teletalk provenance (`source = 'teletalk'`, `external_id`, `source_url`, `source_label`, `imported_at`, `job_code = GJOB…`) from the public site's additive migration `20261223000001_teletalk_public_cards.sql`. The Admin Desk shows these with a **Teletalk · AllJobs** badge and a source filter. If the migration has not been applied yet, the importer automatically retries without the new columns. Duplicate detection matches on `external_id` / `job_code` first, so a detailed draft never duplicates an existing Teletalk public card. The lightweight public cards themselves are synced by the public site (`job-sathi` Vercel cron `/api/cron/teletalk-watch`); this CLI remains the detailed PDF path.

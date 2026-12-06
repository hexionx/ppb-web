# Pattanabhumi Biology LMS — GitHub Pages + Supabase + Direct Google Drive

Static Single-Page Application (SPA) served from **`docs/`** on **GitHub Pages**, backed by **Supabase (PostgreSQL + RLS + Edge Functions)** and **client-side Direct Google Drive REST v3 uploads** authorized through the session-verified `mint-drive-token` Edge Function and decoupled Apps Script token/mailer endpoints (`gas-token-provider/`).

---

## Current Architecture

```text
Browser (GitHub Pages: docs/)
  ├── docs/index.html                -> Generated SPA shell + versioned asset cache-bust hashes
  ├── docs/js/config.js              -> SUPABASE_URL, SUPABASE_ANON_KEY, DRIVE_TOKEN_EDGE_FUNCTION, GOOGLE_DRIVE_FOLDER_ID
  ├── docs/js/api.js                 -> Drop-in RPC shim delegating to PBSupabaseBackend
  ├── docs/js/drive-storage.js       -> HTML5 Canvas image compression + Direct Drive API v3 uploads/downloads via mint-drive-token
  ├── docs/js/supabase-backend.js    -> Auth/Sessions, CMS, Courses, Files, Tuition Invoices/PromptPay, Calendar
  ├── docs/js/supabase-exams.js      -> Question Bank, Exam Builder, Auto/Manual Grading, Results & Proctoring
  ├── docs/js/cma-exam-module.js     -> Official CMA (ศรว.) Split-Screen CBT Runner, PDF.js Booklet Viewer & Synced OMR Sheet
  ├── docs/js/exam-pdf-export.js     -> 3-Template A4 PDF Exporter (A-Level, POSN, CMA) + Printable A-Level OMR Sheet + Student Locked Direct Export
  ├── docs/js/app.js                 -> Generated UI controller (built from local src/ClientCore.html)
  └── Supabase Edge Functions
       ├── mint-drive-token          -> Session-verified proxy minting short-lived Drive OAuth tokens (no GAS secrets in browser)
       └── send-admin-email-otp /    -> Server-to-server Gmail OTP & announcement dispatch
           send-announcement-email
```

---

## Repository Layout

| Path | Description |
|---|---|
| `docs/` | Published GitHub Pages static bundle (`index.html`, `version.json`, `css/`, `js/`, `assets/`, `fonts/`) |
| `supabase/migrations/` | PostgreSQL schema updates, RLS policies, and storage lockdown migrations (review & apply via Supabase SQL Editor) |
| `supabase/functions/` | Supabase Edge Functions (`mint-drive-token`, email OTP/announcement functions) |
| `gas-token-provider/drive-only/` | Decoupled Drive-ONLY Apps Script project (`drive` scope only; zero Gmail scopes) |
| `gas-token-provider/mailer-only/` | Decoupled Gmail-ONLY Apps Script project (`doPost` server-to-server only; `doGet` disabled) |
| `gas-token-provider/Code.gs` | Hardened legacy Apps Script script (rejects fallback secret in both `doGet` and `doPost`) |
| `tools/build-from-apps-script.ps1` | Rebuilds `docs/index.html`, `docs/css/styles.css`, `docs/js/app.js`, and `docs/version.json` from local `src/` |

---

## Build & Deployment

1. Edit source templates inside local `src/` (`src/StatusView.html`, `src/Styles.html`, `src/ClientCore.html`) or standalone modules in `docs/js/` and `docs/css/`.
2. Run `powershell -ExecutionPolicy Bypass -File tools/build-from-apps-script.ps1` to regenerate `docs/` and bump cache-busting hashes in `docs/index.html` and `docs/version.json`.
3. Apply any new SQL migrations under `supabase/migrations/` in **Supabase Dashboard &rarr; SQL Editor** (e.g., `20261206_lockdown_exam_pdf_assets_storage_rls.sql`).
4. See [`gas-token-provider/README.md`](gas-token-provider/README.md) for secret rotation and deploying the decoupled `drive-only/` and `mailer-only/` Apps Script projects.
5. Commit and push `main` to publish via GitHub Pages (`/docs`).

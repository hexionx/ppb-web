# Google Apps Script Security Hardening & Scope Separation Guide

## Mandatory Secret Rotation (Rotate Immediately!)
Commit `adef412` previously exposed a `GAS_SECRET_KEY` and `GAS_TOKEN_WEBAPP_URL` in Git history.

1. Generate **two separate** high-entropy secrets (32+ random characters each):
   - `GAS_SECRET_KEY` (for `drive-only/`)
   - `GAS_EMAIL_SECRET` (for `mailer-only/`)
2. Update Script Properties in Google Apps Script (`Project Settings -> Script Properties`).
3. Update Supabase Edge Function Secrets (`Supabase Dashboard -> Edge Functions -> Secrets`):
   - `GAS_TOKEN_WEBAPP_URL` &rarr; URL of the `drive-only/` Web App
   - `GAS_SECRET_KEY` &rarr; new Drive secret
   - `GAS_EMAIL_WEBAPP_URL` &rarr; URL of the `mailer-only/` Web App
   - `GAS_EMAIL_SECRET` &rarr; new Mailer secret

## Why `drive-only/` and `mailer-only/` Are Separated
`ScriptApp.getOAuthToken()` returns a token containing **all** OAuth scopes declared in that Apps Script project's `appsscript.json`. Bundling `drive` and `mail.google.com` in the same project meant every Drive token minted for browsers also granted Gmail access.

- **`drive-only/`**: Declares ONLY `https://www.googleapis.com/auth/drive`. Used exclusively by `mint-drive-token`.
- **`mailer-only/`**: Declares ONLY `https://mail.google.com/` + `userinfo.email`, blocks `doGet()` completely, and serves server-to-server `doPost()` OTP/announcement emails only.
- **Root `Code.gs`**: Hardened so `doGet()` now rejects `DEFAULT_FALLBACK_SECRET_` (`REPLACE_WITH_YOUR_RANDOM_SECRET_KEY`), preventing accidental unconfigured deployment.

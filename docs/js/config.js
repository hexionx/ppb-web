/**
 * config.js — Frontend Deployment Configuration (GitHub Pages: docs/js/config.js)
 *
 * Security note:
 *   - User credentials (`users` & `sessions`) and private server secrets
 *     (`private_server_secrets`) are locked behind RLS and never exposed to browsers.
 *   - All 31 portal tables enforce strict session-token RLS (`x-pb-session`), and
 *     exam answer keys are masked inside PostgreSQL during active student attempts.
 *   - Google Drive OAuth access tokens are minted exclusively via the session-verified
 *     `mint-drive-token` Supabase Edge Function (no GAS secret in client code).
 */
window.PB_CONFIG = {
  /**
   * 1. SUPABASE_URL
   */
  SUPABASE_URL: 'https://uqkbbevzwpbronolqizv.supabase.co',

  /**
   * 2. SUPABASE_ANON_KEY
   */
  SUPABASE_ANON_KEY: 'sb_publishable_R8Ths6aIYSEwk-qFvTm03w_F7WmJfLI',

  /**
   * 3. DRIVE_TOKEN_EDGE_FUNCTION
   * Session-verified Supabase Edge Function slug that mints short-lived Google Drive
   * OAuth tokens using server-side secrets stored in Supabase.
   */
  DRIVE_TOKEN_EDGE_FUNCTION: 'mint-drive-token',

  /**
   * 4. GOOGLE_DRIVE_FOLDER_ID
   * Destination Google Drive folder ID for uploaded images, PDFs, and receipts.
   */
  GOOGLE_DRIVE_FOLDER_ID: '1vtFBqT_vHTBTscK8KQXNZmCU_tf31PZ6',

  /**
   * Client-side HTML5 Canvas image compression settings (before Drive upload).
   */
  IMAGE_MAX_WIDTH: 1280,
  IMAGE_QUALITY: 0.8,

  /**
   * When true, newly uploaded Drive files receive `anyone` (reader) permission so
   * direct `googleusercontent.com` image URLs render immediately without an OAuth
   * header per <img> tag.
   */
  DRIVE_SET_ANYONE_READER: true,

  /**
   * Request timeout (ms) for token/Drive/Supabase HTTP operations.
   */
  REQUEST_TIMEOUT_MS: 120000
};

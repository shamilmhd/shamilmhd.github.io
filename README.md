# Doc Vault

Doc Vault currently signs in with Supabase Auth and uses Google Drive as the file store. The first Drive screen lists actual Drive files, uploads one file at a time (up to 5 MB), and keeps a user-scoped metadata index in Supabase. Uploaded file bytes are sent to Google Drive, never Supabase Storage.

## Local development
1. Install dependencies with `npm install`.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in your local `.env.local`. These are the Supabase project URL and public client key; do not put service-role keys or Google secrets in this file.
3. Run `npm run dev` and open the local URL Vite prints.

## Required Google and Supabase setup
1. In Google Cloud, enable the Google Drive API and configure the OAuth consent screen. Add the app's local and deployed URLs as authorized domains/redirect destinations as appropriate.
2. In Supabase Auth → Providers → Google, configure the Google OAuth client ID and client secret. In the Google OAuth client, set the Supabase callback URL shown by Supabase.
3. Run `supabase/migrations/003_google_drive.sql` in the Supabase SQL Editor (in addition to the existing auth/profile migration). It creates the RLS-protected Drive metadata index and a service-only encrypted credential table. Drive file bytes are not stored in Supabase.
4. In the Google consent screen, allow both `https://www.googleapis.com/auth/drive.file` (create/upload app files) and `https://www.googleapis.com/auth/drive.metadata.readonly` (list Drive metadata). Google may require consent-screen verification before external users can grant these scopes.
5. Install/use the Supabase CLI, link this project, and deploy the `google-drive` Edge Function. Keep JWT verification enabled.
6. Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REFRESH_TOKEN_ENCRYPTION_KEY` as Supabase Edge Function secrets only. Generate the encryption key as 32 random bytes, encode it as base64, and store it in your secret manager. Never place it in `.env.local`, source code, logs, or screenshots. Supabase provides its URL and service-role credentials to Edge Functions; do not expose the service-role key to the browser.
7. Sign out and sign in again after setup, then approve both Google Drive permissions. Google must return an offline refresh credential; Doc Vault sends it directly to the authenticated Edge Function, encrypts it server-side, and does not keep Google provider tokens in browser storage.

The Edge Function refreshes Google access tokens server-side and calls the Drive API for list/upload operations. Supabase stores only file metadata and encrypted refresh credentials. If Google does not issue a refresh credential, sign-in reports a reconnect/setup state rather than treating Drive as connected.

## Current limit
Uploads are single-request multipart uploads limited to 5 MB, matching Google's documented small-file multipart limit. Larger files need a resumable upload flow. Drive names, MIME types, sizes, dates, links, and IDs are indexed in Supabase under the signed-in user's RLS policy; all file content stays in Google Drive.

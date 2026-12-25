# Doc Vault – File Request & Upload Portal

## What was added
- A **File Requests** item in the Doc Vault sidebar.
- Create a request with a title, description, destination Google Drive folder ID, optional expiry, and per-file size limit (5–100 MB).
- Copy and share the generated public link. Recipients do not need a Doc Vault account.
- Public uploads are written into the selected Google Drive folder; upload records appear in the owner dashboard.
- Requests can be closed and reopened.
- Google refresh tokens remain encrypted in `google_drive_credentials`; public links never contain OAuth credentials or service-role keys.

## Apply the database migration
In the Supabase SQL Editor, run the complete contents of:
`supabase/migrations/004_file_requests.sql`

## Deploy the Edge Function
The project config sets `verify_jwt = false` for `file-request` because recipients upload without signing in. The function independently verifies the owner JWT for all management actions. Public upload requests require a high-entropy link token and are checked against request status, expiry, and file-size/type policy.

From the project folder, run:
```powershell
npx.cmd supabase functions deploy file-request --no-verify-jwt
```

The function uses the existing secrets already required by `google-drive`:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REFRESH_TOKEN_ENCRYPTION_KEY`

Do not put any of these secrets in the frontend or public upload page.

## Create a request
1. Sign in to Doc Vault and open **File Requests**.
2. In Google Drive, open the destination folder and copy the folder ID from the URL after `/folders/`.
3. Enter the title, folder ID, optional display name, file-size limit and expiry.
4. Create the link and copy it to the intended recipients.
5. Use **Uploads** to view upload records. Use the toggle to close/reopen the link.

## Important deployment note
The public link is served at `/request/<opaque-token>`. Configure your hosting provider to rewrite unknown paths to `index.html` (Vite SPA fallback). For a production public-facing portal, add rate limiting / CAPTCHA and review your organization's file-retention and abuse policies. Current upload requests accept one file per submission, up to the configured limit (maximum 100 MB); the browser sends the file in one request rather than a resumable upload.

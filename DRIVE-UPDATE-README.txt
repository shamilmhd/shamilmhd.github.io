DOC VAULT — DRIVE SEARCH & FILE ACTIONS UPDATE

This update builds on the Hybrid Dashboard package.

Includes:
- Google Drive name search (server-side query, across Drive items visible to the connected app).
- List/grid view switch.
- Per-item options: Preview, Open in new tab, Download, Rename, Make a copy, Share with someone (viewer), Move to folder, File information, Move to trash.
- Backend action handlers in the Supabase Edge Function.

INSTALL
1. Back up your current doc-vault folder.
2. Extract this ZIP.
3. Copy the contents of the extracted doc-vault folder over your existing project folder.
4. Keep your existing .env.local file; it is intentionally not included.
5. In the project terminal run: npm.cmd install
6. Run: npm.cmd run build

IMPORTANT BACKEND STEP
The Supabase Edge Function source has changed. Deploy the updated function to the SAME Supabase project used by your .env.local:
  supabase functions deploy google-drive
You need the Supabase CLI installed and authenticated for this command. Do not deploy to a different project.
After deploying, sign out/in or refresh Doc Vault and test actions on a non-important test file first.

PERMISSIONS / LIMITATIONS
- Search uses Google Drive name matching and is limited to files the connected OAuth app is allowed to list.
- Share creates viewer access for the email address you enter; Google may send a notification.
- Move asks for the destination folder ID. You can copy it from the folder's Google Drive URL.
- Preview/Open/Download hand off to Google Drive's own web endpoints.
- Google Drive's own "Open with" app ecosystem and local computer apps cannot be replicated completely in a web app.
- Some Google Workspace files may require export-specific handling for downloads.
- Your current OAuth scopes are retained; if Google rejects a particular action, reconnect and verify Drive API/OAuth permissions.


LARGE FILE UPLOAD UPDATE
- Uploads now use Google Drive resumable upload sessions.
- Supabase authenticates the user and creates the upload session; file chunks are sent by the browser directly to Google Drive.
- The browser sends 8 MiB chunks (Google Drive resumable-upload chunk alignment) and then asks Supabase to sync file metadata.
- This removes the Supabase Edge Function from the file-bytes transfer path. It does not remove Google Drive storage quotas or improve the underlying internet connection speed.
- Browser access to Google's resumable upload endpoint depends on Google's CORS response. If the browser console reports a CORS error, send that exact error; do not revert to the old 5 MB multipart upload.
- Deploy the updated function after replacing files:
    npx.cmd supabase functions deploy google-drive

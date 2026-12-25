# Doc Vault – Improved File Information Modal

This update replaces the raw Google Drive metadata display with a readable file information panel.

## What changed
- Human-readable file type and size
- Owner name and email instead of raw owner JSON
- Localized created and modified date/time
- Parent folder name lookup (with a safe fallback)
- Copy file ID and folder ID actions
- Open in Google Drive action
- Responsive spacing and typography

## Install
1. Back up your current Doc Vault project.
2. Extract this ZIP into your project folder, allowing the included files to replace the matching files.
3. Restart the Vite development server:
   `npm.cmd run dev`
4. Open a file's three-dot menu and choose **File information**.

## Edge Function deployment
The Google Drive Edge Function was also updated to resolve the parent folder name. Deploy it with:
`npx.cmd supabase functions deploy google-drive`

## Notes
- This package intentionally excludes `.env` files, `node_modules`, and `dist`.
- Existing environment variables and Supabase secrets are not changed.
- No database migration is required.

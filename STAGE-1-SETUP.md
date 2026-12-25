# Doc Vault – Stage 1 update

## Included
- Supabase-backed report history (up to 100 entries in the UI).
- Automatic draft saving while editing and draft recovery on page load.
- Open, rename, duplicate, and delete report history entries.
- Existing DOCX/PDF download and Google Drive export flows retained.
- Existing Google Drive upload service and local Ollama/OCR workflow retained.

## Apply the database migration
Run `supabase/migrations/006_report_history.sql` against the same Supabase project used by this Doc Vault installation. You can paste the SQL into Supabase Dashboard → SQL Editor, or run your normal Supabase migration workflow.

The table is protected by Row Level Security. Each authenticated user can only read and manage their own report records.

## Storage behaviour
- Supabase stores report text, title, template, draft status and timestamps.
- Original source documents and exported DOCX/PDF files remain in Google Drive.
- No new npm packages were added.

## Local run
1. Extract this ZIP.
2. Restore your own `.env.local` values (the ZIP intentionally excludes local secrets).
3. Run `npm install` in the project folder.
4. Apply the SQL migration above.
5. Run `npm run dev`.

## Validation
The TypeScript project check (`tsc -b`) passed on the supplied source. A Vite production build could not be completed in the Linux validation environment because the supplied Windows `node_modules` archive does not contain Rollup's Linux optional native package. Run `npm install` on your Windows development machine before testing `npm run build`.

DOC VAULT — FILE REQUEST POSTGREST ERROR DIAGNOSTIC FIX

This patch fixes the error formatter in the file-request Supabase Edge Function.
The previous catch block converted PostgREST plain-object errors to '[object Object]'.
This version extracts message, code, details, and hint, logs structured diagnostics,
and returns those safe diagnostic fields to the browser.

INSTALL:
1. Copy index.ts to your project at:
   supabase/functions/file-request/index.ts
2. From the project root, deploy:
   npx.cmd supabase functions deploy file-request --no-verify-jwt
3. Reload Doc Vault > File Requests.
4. If it still fails, copy the new error text shown in the portal, including code/details/hint.

No database schema or secrets are changed by this patch.

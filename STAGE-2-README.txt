DOC VAULT — STAGE 2 DASHBOARD ANALYTICS UPDATE

Included:
- src/App.tsx
- src/styles.css

Changes:
- Adds file-type distribution analytics based on the complete Drive inventory already loaded by the dashboard.
- Shows total file size based on available Google Drive file metadata.
- Adds a recent activity panel reading the user's own drive_activity records through Supabase RLS.
- Keeps existing dashboard, navigation, Drive listing, upload flows and report features intact.
- Adds responsive styling for the new analytics panels.

Install:
1. Back up your current project.
2. Copy src/App.tsx and src/styles.css from this package into your project's src folder, replacing those two files.
3. Keep your existing .env.local and all other project files unchanged.
4. Run:
   npm.cmd run build
   npm.cmd run dev

Database note:
The Recent Activity panel expects the existing public.drive_activity table and SELECT policy.
If you have not already run activity-history.sql in Supabase SQL Editor, run it once.
If the table is not present, the dashboard will show an unavailable message; other dashboard features continue working.

Privacy:
This package intentionally excludes .env.local, credentials, node_modules and dist.


DOC VAULT — HYBRID DASHBOARD UPDATE

This package contains the updated dashboard source code.
The sidebar remains dark navy; the dashboard content area is now light.

SETUP ON YOUR COMPUTER
1. Back up your existing doc-vault folder first.
2. Extract this ZIP.
3. Copy the updated src/App.tsx and src/styles.css into your existing project's src folder,
   replacing the old files.
4. Keep your existing .env.local file in place. Do not share it publicly.
5. In the VS Code terminal, run:
      npm.cmd run build
   If the build succeeds, run:
      npm.cmd run dev

NOTES
- The dashboard counts describe the currently loaded Drive page, not the entire Drive.
- The recent-items search filters the items currently returned by Google Drive.
- Upload and folder creation remain on the existing My files page.

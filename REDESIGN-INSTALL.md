# Doc Vault — Application-wide visual refresh

This update is based on the latest uploaded `doc-vault.zip`.

## Included files
- `src/styles.css` — application-wide visual system refresh for navigation, dashboard, cards, controls, My Files grid/list, responsive layouts, and dark theme.
- `src/pages/DrivePage.tsx` — adds real Google Drive thumbnail previews to List View, with a file-type icon fallback.

## Install
1. Back up your current project folder.
2. Extract this ZIP.
3. Copy the included `src` folder into your existing Doc Vault project and allow it to replace the matching files.
4. Keep `.env.local`, Supabase settings, migrations, and all other files unchanged.
5. Restart the app:

```powershell
# Stop the current dev server with Ctrl+C
npm.cmd run dev
```

For a production build, run `npm.cmd run build` on your Windows machine.

## Notes
- No database migration is required.
- No Google OAuth, Supabase, upload, sharing, tagging, trash, or report-generation logic was changed.
- List View uses the `thumbnailLink` already returned by Google Drive; if no thumbnail is available, it shows the existing file-type icon.
- Grid View keeps its existing preview behaviour and receives the refreshed card styling.
- The existing light/dark theme mechanism is retained.

## Validation
TypeScript project compilation (`tsc -b`) passed against the uploaded project source. Vite production bundling could not be run in this Linux environment because the uploaded `node_modules` does not contain the Linux Rollup optional binary. Run the production build locally on Windows to complete that check.

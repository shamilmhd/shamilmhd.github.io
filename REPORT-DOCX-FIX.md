# Doc Vault report export fix

## What was fixed
- Corrected the DOCX ZIP central-directory record: the central-directory header was missing the 2-byte internal file attributes field. This shifted subsequent fields and made the DOCX archive unreadable to strict ZIP readers.
- Removed Markdown code-fence markers from exported report content.
- Avoided duplicating the report title when it is already the first report heading.
- Preserved basic Markdown headings, bold text, bullet lists and numbered list text in DOCX output.
- Applied the same Markdown cleanup to PDF export.

## Validation
- TypeScript project compilation (`tsc -b`) completed successfully.
- Vite production build could not be completed in the Linux validation environment because the uploaded `node_modules` archive lacks the platform-specific optional package `@rollup/rollup-linux-x64-gnu`. This is an environment/dependency packaging issue, not a reported TypeScript error.

## Windows installation
From the extracted project folder:
```powershell
npm install
npm run build
npm run dev
```

Generate a **new** DOCX after starting the updated app. Previously uploaded DOCX files remain unchanged and should not be reused.

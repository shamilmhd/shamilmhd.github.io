# Doc Vault – Report Generator DOCX fix

## What was fixed
- Corrected the DOCX document XML: the generated `word/document.xml` was missing the closing `</w:body>` element. Microsoft Word could recover the text, but flagged the file as having unreadable content and Google Docs could not convert it.
- Added report Markdown cleanup before export and after AI generation. It removes outer ```markdown fences and a duplicate leading H1 that matches the report title.
- Added debounced autosave of report edits to browser local storage, in addition to saving generated reports and on-blur persistence.
- Kept the existing Google Drive upload service and PDF export flow unchanged. The uploaded DOCX had already reached Drive; its invalid document XML was the confirmed cause of the Word/Google Docs open failure.

## Install / run
From this project folder in PowerShell:
```powershell
npm install
npm run build
npm run dev
```

## Notes
- Report history is browser-local (up to 50 reports); it survives closing/reopening the browser on the same browser profile, but does not sync across devices.
- PDF export uses jsPDF's built-in Helvetica font. Malayalam text requires embedding a Unicode Malayalam font for reliable PDF glyph rendering.
- Please test the new DOCX in Microsoft Word and Google Docs after generating a fresh report. Previously uploaded corrupted DOCX files are not repaired automatically; regenerate them with this version.

# Doc Vault AI — setup

This first release adds a document assistant that can attach up to five Google Drive PDF, TXT, or Markdown files and ask questions about them. Google Docs are exported by the existing Google Drive Edge Function and passed to the selected provider as PDF content.

## 1. Configure provider secrets

Choose one or both providers. Keys must be stored as Supabase Edge Function secrets, never in `.env` or frontend code.

```bash
supabase secrets set OPENAI_API_KEY=your_openai_key
supabase secrets set GEMINI_API_KEY=your_gemini_key
```

Optional model overrides:

```bash
supabase secrets set OPENAI_MODEL=gpt-4.1-mini GEMINI_MODEL=gemini-2.5-flash
```

## 2. Deploy the Edge Function

```bash
supabase functions deploy doc-vault-ai
```

The function validates the signed-in Supabase user and calls the selected AI provider server-side. Keep JWT verification enabled.

## 3. Run the app

```bash
npm install
npm run dev
```

Open **Doc Vault AI** in the sidebar, select OpenAI or Gemini, attach documents from Google Drive, and ask a question.

## Current first-release limits

- Up to five documents per question.
- 12 MB per document and 18 MB combined encoded request limit.
- PDF, TXT and Markdown; Google Docs are exported as PDF.
- Chat is held in the current page session only; it is not yet persisted to Supabase.
- The AI is instructed not to invent page numbers. Verify important claims against the original file.
- Scanned/image-only PDFs may need OCR (the separately selected Smart OCR module) before text-based questions work reliably.
- Provider API usage is billed by the provider under your API account.

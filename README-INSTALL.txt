# Doc Vault AI — DeepSeek + OCR update

## Replace these files
1. `src/services/docVaultAI.ts`
2. `src/pages/DocVaultAIPage.tsx`

This version uses the local Ollama model `deepseek-r1:1.5b`, keeps PDF text extraction and Tesseract OCR for scanned PDFs/images, supports English/Malayalam/both, and fixes the BlobPart ArrayBuffer typing issue.

## Important about Supabase `index.ts`
The uploaded `index(7).ts` is the old `doc-vault-ai` Supabase Edge Function for OpenAI/Gemini. The local Ollama frontend does not call it, so do not replace your Google Drive function's `supabase/functions/google-drive/index.ts` with it. Leave the old AI Edge Function unused unless you intentionally switch back to cloud AI.

## Install / build
From the project root:
```powershell
npm.cmd install
npm.cmd run build
```
Make sure Ollama is running and the model exists:
```powershell
ollama list
ollama run deepseek-r1:1.5b
```
Then start Vite:
```powershell
npm.cmd run dev
```

If TypeScript reports an error, send the full Problems panel and the first relevant error line.

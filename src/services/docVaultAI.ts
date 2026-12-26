import * as pdfjsLib from 'pdfjs-dist'
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { createWorker } from 'tesseract.js'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker

export type AIProvider = 'ollama'
export type OCRLanguage = 'eng' | 'mal' | 'eng+mal'

export interface AIMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
}

export interface AIDocument {
  name: string
  mimeType: string
  base64: string
}

export interface OCRProgress {
  fileName: string
  current: number
  total: number
  stage: 'starting' | 'page' | 'complete'
}

const OLLAMA_URL = 'http://localhost:11434'
const OLLAMA_MODEL_PREFERENCE = ['qwen2.5:3b', 'qwen2.5:7b', 'aya-expanse:8b', 'deepseek-r1:1.5b']
let resolvedOllamaModel: string | null = null
const MAX_DOCUMENT_CHARS = 24_000
const MAX_OUTPUT_TOKENS = 2048
const MAX_OCR_PDF_PAGES = 30
const MIN_SELECTABLE_TEXT = 25
const extractedTextCache = new Map<string, string>()

function decodeBase64Bytes(base64: string): Uint8Array {
  const normalized = base64.includes(',') ? base64.split(',').pop() ?? '' : base64
  const binary = atob(normalized.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function decodeBase64Text(base64: string): string {
  return new TextDecoder('utf-8').decode(decodeBase64Bytes(base64))
}

function bytesToBlob(bytes: Uint8Array, mimeType: string): Blob {
  // Copy into a standalone ArrayBuffer to satisfy newer TypeScript DOM BlobPart types.
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return new Blob([buffer], { type: mimeType })
}

async function recognizeImage(image: Blob | HTMLCanvasElement, language: OCRLanguage): Promise<string> {
  const worker = await createWorker(language)
  try {
    const result = await worker.recognize(image)
    return result.data.text.trim()
  } finally {
    await worker.terminate()
  }
}

async function extractPdfText(
  base64: string,
  name: string,
  language: OCRLanguage,
  onOCRProgress?: (progress: OCRProgress) => void,
): Promise<string> {
  const bytes = decodeBase64Bytes(base64)
  // PDF.js accepts a Uint8Array; use a copy so it cannot detach the original view.
  const pdfData = new Uint8Array(bytes)
  const loadingTask = pdfjsLib.getDocument({ data: pdfData })
  const pdf = await loadingTask.promise
  const pages: string[] = []
  let ocrWorker: Awaited<ReturnType<typeof createWorker>> | undefined
  const totalPages = Math.min(pdf.numPages, MAX_OCR_PDF_PAGES)

  try {
    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const content = await page.getTextContent()
      const pageText = content.items.map(item => ('str' in item ? item.str : '')).join(' ').trim()

      if (pageText.length >= MIN_SELECTABLE_TEXT) {
        pages.push(`[Page ${pageNumber}]\n${pageText}`)
      } else {
        onOCRProgress?.({ fileName: name, current: pageNumber, total: totalPages, stage: 'starting' })
        const viewport = page.getViewport({ scale: 1.5 })
        const canvas = document.createElement('canvas')
        const context = canvas.getContext('2d')
        if (!context) throw new Error('Could not create a canvas for PDF OCR.')

        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)

        // PDF.js 6.x requires both canvas and canvasContext.
        await page.render({ canvas, canvasContext: context, viewport }).promise

        if (!ocrWorker) ocrWorker = await createWorker(language)
        const result = await ocrWorker.recognize(canvas)
        const recognizedText = result.data.text.trim()
        pages.push(recognizedText
          ? `[Page ${pageNumber} — OCR]\n${recognizedText}`
          : `[Page ${pageNumber}] No readable text detected.`)

        onOCRProgress?.({ fileName: name, current: pageNumber, total: totalPages, stage: 'page' })
        canvas.width = 0
        canvas.height = 0
      }

      page.cleanup()
      if (pages.join('\n').length >= MAX_DOCUMENT_CHARS) break
    }
  } finally {
    if (ocrWorker) await ocrWorker.terminate()
    // Destroy the loading task (PDFDocumentProxy has no destroy() in PDF.js 6.x).
    await loadingTask.destroy()
  }

  let text = pages.join('\n\n').slice(0, MAX_DOCUMENT_CHARS).trim()
  if (pdf.numPages > MAX_OCR_PDF_PAGES) {
    text += `\n\n[Processing was limited to the first ${MAX_OCR_PDF_PAGES} pages.]`
  }
  if (!text) throw new Error(`No readable text could be extracted from "${name}".`)

  onOCRProgress?.({ fileName: name, current: totalPages, total: totalPages, stage: 'complete' })
  return text
}

async function extractDocumentText(
  file: AIDocument,
  language: OCRLanguage,
  onOCRProgress?: (progress: OCRProgress) => void,
): Promise<string> {
  const cacheKey = `${language}:${file.name}:${file.mimeType}:${file.base64.length}:${file.base64.slice(0, 80)}`
  const cached = extractedTextCache.get(cacheKey)
  if (cached) return cached

  let extracted = ''
  if (file.mimeType === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    extracted = await extractPdfText(file.base64, file.name, language, onOCRProgress)
  } else if (
    file.mimeType === 'text/plain' ||
    file.mimeType === 'text/markdown' ||
    /\.(txt|md)$/i.test(file.name)
  ) {
    extracted = decodeBase64Text(file.base64).slice(0, MAX_DOCUMENT_CHARS)
  } else if (file.mimeType.startsWith('image/')) {
    onOCRProgress?.({ fileName: file.name, current: 0, total: 1, stage: 'starting' })
    const blob = bytesToBlob(decodeBase64Bytes(file.base64), file.mimeType)
    extracted = await recognizeImage(blob, language)
    onOCRProgress?.({ fileName: file.name, current: 1, total: 1, stage: 'complete' })
  } else {
    throw new Error(`"${file.name}" is not a supported PDF, image, or text document.`)
  }

  if (!extracted.trim()) throw new Error(`No readable text was detected in "${file.name}".`)
  extracted = extracted.slice(0, MAX_DOCUMENT_CHARS)
  extractedTextCache.set(cacheKey, extracted)

  if (extractedTextCache.size > 8) {
    const oldestKey = extractedTextCache.keys().next().value
    if (oldestKey) extractedTextCache.delete(oldestKey)
  }
  return extracted
}

async function resolveOllamaModel(): Promise<string> {
  if (resolvedOllamaModel) return resolvedOllamaModel
  try {
    const response = await fetch(`${OLLAMA_URL}/api/tags`)
    if (!response.ok) throw new Error('Could not list local Ollama models.')
    const data = await response.json()
    const installed = (Array.isArray(data?.models) ? data.models : [])
      .map((item: { name?: string }) => String(item?.name || ''))
    const match: string | undefined = OLLAMA_MODEL_PREFERENCE.find((preferred: string) =>
      installed.some((name: string) => name === preferred || name.startsWith(`${preferred.split(':')[0]}:`)),
    )
    if (match) {
      const selected: string = installed.find((name: string) => name === match || name.startsWith(`${match.split(':')[0]}:`)) || match
      resolvedOllamaModel = selected
      return selected
    }
    throw new Error('No recommended multilingual model is installed.')
  } catch (error) {
    if (error instanceof Error && error.message === 'No recommended multilingual model is installed.') throw error
    throw new Error('Cannot connect to Ollama. Start Ollama and ensure browser access is configured for http://localhost:11434.')
  }
}

export async function askDocVaultAI(args: {
  provider?: AIProvider
  prompt: string
  files: AIDocument[]
  history: Array<{ role: string; content: string }>
  ocrLanguage?: OCRLanguage
  onOCRProgress?: (progress: OCRProgress) => void
}): Promise<{ answer: string; provider: AIProvider; model: string }> {
  const language = args.ocrLanguage ?? 'eng+mal'
  const documentSections: string[] = []

  for (const file of args.files) {
    const extractedText = await extractDocumentText(file, language, args.onOCRProgress)
    documentSections.push(`DOCUMENT: ${file.name}\n${extractedText}`)
  }

  const documentContext = documentSections.length
    ? `\n\nUse the attached document text as the source. If information is absent, say so. Do not invent facts.\n\n${documentSections.join('\n\n---\n\n')}\n`
    : '\n\nNo documents are attached. Answer the user’s general question.\n'

  const messages = [
    {
      role: 'system',
      content:
        'You are Doc Vault AI, a careful document assistant. Answer clearly and accurately. ' +
        'When documents are provided, ground your answer in their contents, mention page numbers ' +
        'when available, and never invent facts.' +
        documentContext.slice(0, MAX_DOCUMENT_CHARS),
    },
    ...args.history
      .filter(item => item.role === 'user' || item.role === 'assistant')
      .slice(-4)
      .map(item => ({ role: item.role, content: item.content })),
    { role: 'user', content: args.prompt },
  ]

  let model: string
  try {
    model = await resolveOllamaModel()
  } catch {
    throw new Error('A stronger Malayalam-capable model is required. In PowerShell, run: ollama pull qwen2.5:7b. Then retry the report. Doc Vault will automatically select it.')
  }
  let response: Response
  try {
    response = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        think: false,
        keep_alive: '10m',
        options: {
          temperature: 0.2,
          num_ctx: 8192,
          num_predict: MAX_OUTPUT_TOKENS,
        },
      }),
    })
  } catch {
    throw new Error(
      'Cannot connect to Ollama. Start Ollama and ensure browser access is configured for http://localhost:11434.',
    )
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`Ollama returned ${response.status}: ${detail || response.statusText}`)
  }

  const data = await response.json()
  const answer = typeof data?.message?.content === 'string' ? data.message.content.trim() : ''
  if (!answer) {
    const doneReason = data?.done_reason ? ` (reason: ${data.done_reason})` : ''
    throw new Error(
      `Ollama returned an empty response${doneReason}. Confirm that ${model} is installed and try again.`,
    )
  }

  return { answer, provider: 'ollama', model }
}

import '../doc-vault-ai.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Bot, BrainCircuit, FileText, Paperclip, Send, Sparkles, Trash2, LoaderCircle, X, ShieldCheck, Plus, MessageSquareText, History, Download, CloudUpload, FileDown, RotateCcw, Copy, Pencil, Bold, Italic, Underline, List, ListOrdered, Heading1, Heading2, Undo2, Redo2, AlignLeft, AlignCenter, AlignRight } from 'lucide-react'
import { jsPDF } from 'jspdf'
import { listDriveFiles, downloadDriveFile, uploadDriveFile } from '../services/googleDrive'
import type { DriveFile } from '../services/googleDrive'
import { askDocVaultAI, type AIMessage, type AIDocument, type OCRLanguage, type OCRProgress } from '../services/docVaultAI'
import { createReportDocx } from '../services/reportExport'
import { deleteReportHistory, listReportHistory, saveReportHistory, type ReportHistoryEntry } from '../services/reportHistory'

const supported = (file: DriveFile) =>
  ['application/pdf', 'text/plain', 'text/markdown', 'application/vnd.google-apps.document'].includes(file.mimeType) ||
  /\.(pdf|txt|md)$/i.test(file.name)

const toBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
  reader.onerror = () => reject(new Error('Could not read the selected document.'))
  reader.readAsDataURL(blob)
})

const reportTemplates = [
  { id: 'executive', label: 'Executive Summary', instruction: 'Create an executive summary with purpose, background, key findings, implications, recommendations and conclusion.' },
  { id: 'project', label: 'Detailed Project Report', instruction: 'Create a detailed project report with title, background, problem statement, objectives, scope, methodology, findings, implementation plan, risks, recommendations and conclusion.' },
  { id: 'research', label: 'Research Report', instruction: 'Create a research report with abstract, introduction, objectives, methodology, analysis, findings, discussion, limitations, conclusion and references to source documents.' },
  { id: 'disaster', label: 'Disaster Management Assessment', instruction: 'Create a disaster management assessment covering context, hazard profile, exposure, vulnerabilities, capacities, risk analysis, preparedness, response gaps, mitigation priorities and recommendations.' },
  { id: 'incident', label: 'Incident Report', instruction: 'Create a formal incident report with incident overview, date/time/location (only if evidenced), situation, impact, response actions, agencies involved, current status, pending actions and recommendations.' },
  { id: 'minutes', label: 'Meeting Minutes', instruction: 'Create formal meeting minutes with meeting details, participants (only if evidenced), agenda, discussion points, decisions, action items with responsible parties and deadlines (only if evidenced), and next steps.' },
]
const safeFileName = (value: string) => value.trim().replace(/[^a-z0-9-_]+/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'doc-vault-report'

const hasMalayalamScript = (value: string) => (value.match(/[\u0D00-\u0D7F]/g) || []).length >= 12

function reportQualityIssue(value: string, language: 'en' | 'ml' | 'en-ml'): string {
  const lines = value.split(/\r?\n/).map(line => line.replace(/^\s*[-*#\d.)]+\s*/, '').trim()).filter(line => line.length >= 18)
  const normalized = lines.map(line => line.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim())
  const counts = new Map<string, number>()
  for (const line of normalized) counts.set(line, (counts.get(line) || 0) + 1)
  if ([...counts.values()].some(count => count >= 3)) return 'The report repeats the same sentence or heading too many times.'
  if ((value.match(/\[Not specified in source documents\]/gi) || []).length > 3) return 'The report contains too many empty placeholders instead of useful source-based findings.'
  if (lines.length < 5) return 'The report is too short to be a complete report.'
  if (language !== 'en' && !hasMalayalamScript(value)) return 'The report is not written in Malayalam script.'
  return ''
}

const formatSize = (size?: string) => {
  const n = Number(size || 0)
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n > 0 ? `${Math.round(n / 1024)} KB` : 'Size unavailable'
}

export default function DocVaultAIPage() {
  const [driveFiles, setDriveFiles] = useState<DriveFile[]>([])
  const [selected, setSelected] = useState<DriveFile[]>([])
  const [messages, setMessages] = useState<AIMessage[]>([])
  const [prompt, setPrompt] = useState('')
  const [loadingFiles, setLoadingFiles] = useState(true)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [showPicker, setShowPicker] = useState(false)
  const [search, setSearch] = useState('')
  const [ocrLanguage, setOcrLanguage] = useState<OCRLanguage>('eng+mal')
  const [ocrProgress, setOcrProgress] = useState<OCRProgress | null>(null)
  const [mode, setMode] = useState<'chat' | 'report'>('chat')
  const [template, setTemplate] = useState('executive')
  const [reportTitle, setReportTitle] = useState('Untitled Report')
  const [reportInstructions, setReportInstructions] = useState('')
  const [reportLanguage, setReportLanguage] = useState<'en' | 'ml' | 'en-ml'>('en')
  const [reportContent, setReportContent] = useState('')
  const [generatingReport, setGeneratingReport] = useState(false)
  const [reportStatus, setReportStatus] = useState('')
  const [reportError, setReportError] = useState('')
  const [reportHistory, setReportHistory] = useState<ReportHistoryEntry[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyBusyId, setHistoryBusyId] = useState<string | null>(null)
  const [showReportHistory, setShowReportHistory] = useState(false)
  const [activeReportId, setActiveReportId] = useState<string | null>(null)
  const [savingReport, setSavingReport] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  const reportEditorRef = useRef<HTMLTextAreaElement>(null)
  const filesRequestRef = useRef(0)
  const historyRequestRef = useRef(0)
  const reportSaveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const filtered = useMemo(
    () => driveFiles.filter(file => file.name.toLowerCase().includes(search.toLowerCase())),
    [driveFiles, search],
  )

  async function refreshReportHistory(recoverDraft = false) {
    const requestId = ++historyRequestRef.current
    setHistoryLoading(true)
    try {
      const entries = await listReportHistory()
      if (requestId !== historyRequestRef.current) return
      setReportHistory(entries)
      if (recoverDraft && !reportContent.trim() && !activeReportId) {
        const latestDraft = entries.find(entry => entry.isDraft && entry.content.trim())
        if (latestDraft) {
          setActiveReportId(latestDraft.id)
          setReportTitle(latestDraft.title)
          setTemplate(latestDraft.template || 'executive')
          setReportContent(latestDraft.content)
          setReportStatus(`Recovered draft · ${new Date(latestDraft.updatedAt).toLocaleString()}`)
        }
      }
    } catch (caught) {
      if (requestId === historyRequestRef.current) setReportError(caught instanceof Error ? caught.message : 'Could not load report history.')
    } finally {
      if (requestId === historyRequestRef.current) setHistoryLoading(false)
    }
  }

  useEffect(() => {
    void refreshReportHistory(true)
    return () => { historyRequestRef.current += 1 }
  }, [])

  function saveReportHistoryInOrder(entry: Pick<ReportHistoryEntry, 'id' | 'title' | 'template' | 'content' | 'isDraft'>) {
    const saveTask = reportSaveQueueRef.current.then(() => saveReportHistory(entry))
    reportSaveQueueRef.current = saveTask.then(() => undefined, () => undefined)
    return saveTask
  }

  async function persistCurrentReport(content = reportContent, title = reportTitle, isDraft = true) {
    if (!content.trim()) return
    const id = activeReportId || crypto.randomUUID()
    setActiveReportId(id)
    const entry = {
      id,
      title: title.trim() || 'Untitled Report',
      template,
      content,
      isDraft,
    }
    try {
      const saved = await saveReportHistoryInOrder(entry)
      setReportHistory(current => [saved, ...current.filter(item => item.id !== saved.id)].slice(0, 100))
      setReportStatus(isDraft ? 'Draft saved to Supabase.' : 'Report saved to Supabase history.')
      setReportError('')
    } catch (caught) {
      setReportError(caught instanceof Error ? caught.message : 'Could not save this report to Supabase.')
    }
  }

  function openHistoricalReport(entry: ReportHistoryEntry) {
    setActiveReportId(entry.id)
    setReportTitle(entry.title)
    setTemplate(entry.template || 'executive')
    setReportContent(entry.content)
    setShowReportHistory(false)
    setReportStatus(`${entry.isDraft ? 'Recovered draft' : 'Opened report'} · ${new Date(entry.updatedAt).toLocaleString()}`)
    setReportError('')
  }

  async function renameHistoricalReport(entry: ReportHistoryEntry) {
    const nextTitle = window.prompt('Rename report', entry.title)
    if (nextTitle === null || !nextTitle.trim()) return
    setHistoryBusyId(entry.id)
    try {
      const saved = await saveReportHistoryInOrder({ ...entry, title: nextTitle.trim() })
      setReportHistory(current => [saved, ...current.filter(item => item.id !== saved.id)])
      if (activeReportId === entry.id) setReportTitle(saved.title)
    } catch (caught) {
      setReportError(caught instanceof Error ? caught.message : 'Could not rename report.')
    } finally { setHistoryBusyId(null) }
  }

  async function duplicateHistoricalReport(entry: ReportHistoryEntry) {
    const duplicate = { ...entry, id: crypto.randomUUID(), title: `${entry.title} (Copy)`, isDraft: true }
    setHistoryBusyId(entry.id)
    try {
      const saved = await saveReportHistoryInOrder(duplicate)
      setReportHistory(current => [saved, ...current.filter(item => item.id !== saved.id)])
      openHistoricalReport(saved)
    } catch (caught) {
      setReportError(caught instanceof Error ? caught.message : 'Could not duplicate report.')
    } finally { setHistoryBusyId(null) }
  }

  async function removeHistoricalReport(entry: ReportHistoryEntry) {
    if (!window.confirm(`Delete “${entry.title}” from report history?`)) return
    setHistoryBusyId(entry.id)
    try {
      await deleteReportHistory(entry.id)
      setReportHistory(current => current.filter(item => item.id !== entry.id))
      if (activeReportId === entry.id) {
        setActiveReportId(null)
        setReportTitle('Untitled Report')
        setReportContent('')
      }
    } catch (caught) {
      setReportError(caught instanceof Error ? caught.message : 'Could not delete report.')
    } finally { setHistoryBusyId(null) }
  }

  async function loadFiles() {
    const requestId = ++filesRequestRef.current
    setLoadingFiles(true)
    setError('')
    try {
      const result = await listDriveFiles(undefined, undefined, undefined, true)
      if (requestId !== filesRequestRef.current) return
      setDriveFiles(result.files.filter(file => supported(file) && !file.trashed).slice(0, 100))
    } catch (caught) {
      if (requestId === filesRequestRef.current) setError(caught instanceof Error ? caught.message : 'Could not load Drive documents.')
    } finally {
      if (requestId === filesRequestRef.current) setLoadingFiles(false)
    }
  }

  useEffect(() => {
    void loadFiles()
    return () => { filesRequestRef.current += 1 }
  }, [])
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, sending, ocrProgress])
  useEffect(() => {
    if (!reportContent.trim()) return
    const timeout = window.setTimeout(() => { void persistCurrentReport(reportContent, reportTitle, true) }, 900)
    return () => window.clearTimeout(timeout)
  }, [reportContent, reportTitle, template])

  function toggleFile(file: DriveFile) {
    setSelected(current =>
      current.some(item => item.id === file.id)
        ? current.filter(item => item.id !== file.id)
        : current.length >= 5 ? current : [...current, file],
    )
  }

  function addMessage(role: AIMessage['role'], content: string) {
    setMessages(current => [...current, { id: crypto.randomUUID(), role, content, createdAt: new Date().toISOString() }])
  }

  async function getSelectedDocuments(): Promise<AIDocument[]> {
    const documents: AIDocument[] = []
    for (const file of selected) {
      const blob = await downloadDriveFile(file.id)
      if (blob.size > 12 * 1024 * 1024) throw new Error(`${file.name} is larger than the 12 MB per-document limit.`)
      const mimeType = file.mimeType === 'application/vnd.google-apps.document' ? 'application/pdf' : (blob.type || file.mimeType)
      const acceptedMime = ['application/pdf', 'text/plain', 'text/markdown'].includes(mimeType)
        ? mimeType
        : (/\.pdf$/i.test(file.name) ? 'application/pdf' : 'text/plain')
      documents.push({ name: file.name, mimeType: acceptedMime, base64: await toBase64(blob) })
    }
    return documents
  }

  async function generateReport() {
    if (generatingReport) return
    if (!selected.length) { setReportError('Select at least one Google Drive source document first.'); return }
    setGeneratingReport(true)
    setReportError('')
    setReportStatus('Downloading source documents…')
    setOcrProgress(null)
    try {
      const documents = await getSelectedDocuments()
      const chosen = reportTemplates.find(item => item.id === template) ?? reportTemplates[0]
      const promptText = [
        'Generate a concise, accurate, source-grounded report in Markdown. Read and understand the supplied document before writing. Prefer clear, useful sections over unnecessary length.',
        `REPORT TITLE: ${reportTitle || 'Untitled Report'}`,
        `REPORT TYPE: ${chosen.label}`,
        'SOURCE-ADAPTIVE STRUCTURE: First identify what each source document actually is (for example CV/resume, incident record, meeting minutes, research paper, policy or dataset). Tailor the report to that document type and the requested title. Do not force generic sections such as purpose, background or recommendations when the source does not support them. For a CV, summarise the candidate profile, education, experience, skills and evidenced achievements. For an incident report, report the incident facts and response. Never treat a CV as a disaster/incident report.',
        'GROUNDING RULES: Every substantive paragraph and bullet must contain a specific fact traceable to the source documents. Do not invent a subject, event, person, qualification or conclusion. Do not repeat headings or sentences. If a section has no evidence, omit it instead of filling the report with repeated placeholders. Include source document names only when useful.',
        `OUTPUT LANGUAGE: ${reportLanguage === 'ml' ? 'MALAYALAM ONLY. The complete report must be written in Malayalam script. Translate all explanatory prose, headings, labels, findings, implications, recommendations, conclusion and source-section descriptions into Malayalam. Do not write the report in English. Keep only proper nouns, official department names, abbreviations, dates and numeric values in their original form when translation would reduce accuracy.' : reportLanguage === 'en-ml' ? 'BILINGUAL ENGLISH + MALAYALAM. For every heading and paragraph, provide the English text followed immediately by its Malayalam translation. Include both languages throughout the entire report.' : 'ENGLISH ONLY. Write the complete report in English.'}`,
        chosen.instruction,
        'Use only facts supported by the supplied source documents. Do not invent dates, statistics, names, quotations, citations, decisions or action owners.',
        'Clearly mark missing information as [Not specified in source documents]. Preserve important figures and units. Include a concise source documents section at the end.',
        'Use 4–7 relevant headings and concise bullet points. Avoid repetition, filler, and mentioning that you are an AI. Do not force a fixed section count.',
        reportInstructions ? `ADDITIONAL INSTRUCTIONS: ${reportInstructions}` : '',
        reportLanguage === 'ml'
          ? 'FINAL LANGUAGE CHECK: Before responding, verify that every section is in Malayalam. Rewrite any English explanatory sentence in Malayalam. Do not return an English report.'
          : reportLanguage === 'en-ml'
            ? 'FINAL LANGUAGE CHECK: Verify that every major section contains both English and Malayalam.'
            : 'FINAL LANGUAGE CHECK: Verify that the report is entirely in English.',
      ].filter(Boolean).join('\n\n')
      setReportStatus('Extracting text with the existing OCR workflow and generating with local DeepSeek…')
      const result = await askDocVaultAI({
        provider: 'ollama',
        prompt: promptText,
        files: documents,
        history: [],
        ocrLanguage,
        onOCRProgress: progress => {
          setOcrProgress(progress)
          setReportStatus(`Reading ${progress.fileName} · ${progress.current}/${progress.total}`)
        },
      })
      let finalAnswer = result.answer
      let qualityIssue = reportQualityIssue(finalAnswer, reportLanguage)
      if (qualityIssue) {
        setReportStatus('Checking source relevance and regenerating the report with stricter grounding instructions…')
        const retry = await askDocVaultAI({
          provider: 'ollama',
          prompt: [
            'Regenerate the report from the attached source documents. The previous attempt was rejected because: ' + qualityIssue,
            'Do not translate or paraphrase the rejected attempt. Re-read the source documents and write a concise replacement containing only verifiable information from them.',
            'Identify the source document type and tailor the report structure to it. Never invent details, repeat lines or fill space with generic headings.',
            `REPORT TITLE: ${reportTitle || 'Untitled Report'}`,
            `REPORT TYPE: ${chosen.label}`,
            reportLanguage === 'ml' ? 'Write all explanatory content in natural Malayalam script.' : reportLanguage === 'en-ml' ? 'Write each section in English followed by its Malayalam translation.' : 'Write in English.',
            chosen.instruction,
          ].join('\\n\\n'),
          files: documents,
          history: [],
          ocrLanguage,
        })
        finalAnswer = retry.answer
        qualityIssue = reportQualityIssue(finalAnswer, reportLanguage)
      }
      if (qualityIssue) throw new Error(`The report was rejected by the quality check: ${qualityIssue} Please check the selected source documents and try again.`)
      if (reportLanguage !== 'en' && !hasMalayalamScript(finalAnswer)) {
        setReportStatus('The local model did not produce Malayalam script. Attempting a dedicated Malayalam translation pass…')
        const translation = await askDocVaultAI({
          provider: 'ollama',
          prompt: [
            'Translate the complete report below into fluent, professional Malayalam.',
            'OUTPUT SCRIPT: Malayalam script (Unicode U+0D00–U+0D7F) is mandatory for all explanatory prose and headings.',
            'Do not translate into Chinese, Hindi, Tamil or any other language.',
            'Preserve every factual detail, name, number, date, unit and section. Do not add or remove facts.',
            'Return only the translated report in Markdown. Do not explain the translation.',
            reportLanguage === 'en-ml'
              ? 'For each section, show the original English heading or paragraph followed immediately by its Malayalam translation.'
              : 'Return Malayalam only, except proper nouns, official abbreviations and numeric values.',
            'REPORT TO TRANSLATE:',
            finalAnswer,
          ].join('\n\n'),
          files: [],
          history: [],
          ocrLanguage,
        })
        if (!hasMalayalamScript(translation.answer)) {
          throw new Error('DeepSeek could not produce readable Malayalam script, even after a translation retry. Your previous report has not been saved as a new result. Please try a larger multilingual Ollama model.')
        }
        finalAnswer = translation.answer
      }
      setReportContent(finalAnswer)
      const historyId = activeReportId || crypto.randomUUID()
      setActiveReportId(historyId)
      const saved = await saveReportHistoryInOrder({ id: historyId, title: reportTitle.trim() || 'Untitled Report', template, content: finalAnswer, isDraft: true })
      setReportHistory(current => [saved, ...current.filter(item => item.id !== saved.id)].slice(0, 100))
      setReportStatus(`Generated locally with ${result.model}${finalAnswer !== result.answer ? ' and corrected with a Malayalam translation pass' : ''}. Draft saved to Supabase; review before exporting.`)
    } catch (caught) {
      setReportError(caught instanceof Error ? caught.message : 'Could not generate the report.')
      setReportStatus('')
    } finally {
      setGeneratingReport(false)
      setOcrProgress(null)
    }
  }

  function applyEditorFormat(kind: 'bold' | 'italic' | 'underline' | 'h1' | 'h2' | 'bullet' | 'numbered' | 'left' | 'center' | 'right' | 'undo' | 'redo') {
    const editor = reportEditorRef.current
    if (!editor) return
    if (kind === 'undo' || kind === 'redo') {
      document.execCommand(kind)
      editor.focus()
      return
    }
    const start = editor.selectionStart
    const end = editor.selectionEnd
    const selectedText = reportContent.slice(start, end)
    const lineStart = reportContent.lastIndexOf('\\n', Math.max(0, start - 1)) + 1
    const lineEndIndex = reportContent.indexOf('\\n', end)
    const lineEnd = lineEndIndex === -1 ? reportContent.length : lineEndIndex
    const line = reportContent.slice(lineStart, lineEnd)
    let before = ''
    let after = ''
    let replacement = selectedText || 'your text'
    if (kind === 'bold') { before = '**'; after = '**' }
    if (kind === 'italic') { before = '*'; after = '*' }
    if (kind === 'underline') { before = '<u>'; after = '</u>' }
    if (kind === 'h1' || kind === 'h2') {
      const prefix = kind === 'h1' ? '# ' : '## '
      const nextLine = line.replace(/^#{1,3}\\s+/, '')
      const next = prefix + (selectedText || nextLine || 'Heading')
      const updated = reportContent.slice(0, lineStart) + next + reportContent.slice(lineEnd)
      setReportContent(updated)
      requestAnimationFrame(() => { editor.focus(); editor.setSelectionRange(lineStart, lineStart + next.length) })
      return
    }
    if (kind === 'bullet' || kind === 'numbered') {
      const prefix = kind === 'bullet' ? '- ' : '1. '
      const next = line.split('\\n').map(item => item.trim() ? prefix + item.replace(/^([-*+]\\s+|\\d+[.)]\\s+)/, '') : item).join('\\n')
      const updated = reportContent.slice(0, lineStart) + next + reportContent.slice(lineEnd)
      setReportContent(updated)
      requestAnimationFrame(() => { editor.focus(); editor.setSelectionRange(lineStart, lineStart + next.length) })
      return
    }
    if (kind === 'left' || kind === 'center' || kind === 'right') {
      setReportStatus('Text alignment is available in the Word-compatible DOCX export in a future editor upgrade. Use headings and lists for now.')
      editor.focus()
      return
    }
    const updated = reportContent.slice(0, start) + before + replacement + after + reportContent.slice(end)
    setReportContent(updated)
    requestAnimationFrame(() => {
      editor.focus()
      const cursor = start + before.length
      editor.setSelectionRange(cursor, cursor + replacement.length)
    })
  }

  function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  function exportDocx() {
    if (!reportContent.trim()) return
    downloadBlob(createReportDocx(reportTitle, reportContent), `${safeFileName(reportTitle)}.docx`)
  }

  async function createReportPdf(): Promise<Blob> {
    // Load a Unicode Malayalam font before drawing text. Canvas uses the browser's
    // shaping engine, which handles Malayalam conjuncts and vowel signs correctly.
    const fontHref = 'https://fonts.googleapis.com/css2?family=Noto+Sans+Malayalam:wght@400;700&display=swap'
    if (!document.querySelector('link[data-docvault-malayalam-font]')) {
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = fontHref
      link.dataset.docvaultMalayalamFont = 'true'
      document.head.appendChild(link)
    }
    await Promise.race([
      document.fonts.load('16px "Noto Sans Malayalam"'),
      new Promise(resolve => window.setTimeout(resolve, 8000)),
    ])
    await document.fonts.ready

    const pageWidth = 1240
    const pageHeight = 1754
    const margin = 112
    const contentWidth = pageWidth - margin * 2
    const pages: HTMLCanvasElement[] = []
    let canvas = document.createElement('canvas')
    canvas.width = pageWidth
    canvas.height = pageHeight
    let ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Could not initialise the PDF page renderer.')
    // JPEG does not preserve transparency; paint every page white before text.
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, pageWidth, pageHeight)
    let y = margin
    const newPage = () => {
      pages.push(canvas)
      canvas = document.createElement('canvas')
      canvas.width = pageWidth
      canvas.height = pageHeight
      ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Could not initialise the PDF page renderer.')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, pageWidth, pageHeight)
      y = margin
    }
    const cleanInline = (value: string) => value
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/__(.*?)__/g, '$1')
      .replace(/\*(.*?)\*/g, '$1')
      .replace(/_(.*?)_/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/<u>(.*?)<\/u>/gi, '$1')
      .replace(/\\\\/g, '\\')
    const drawParagraph = (value: string, size: number, weight: number, indent = 0, gap = 22) => {
      if (!ctx) return
      ctx.font = `${weight} ${size}px "Noto Sans Malayalam", "Noto Sans", sans-serif`
      ctx.fillStyle = '#172033'
      const words = value.split(/\s+/)
      const lines: string[] = []
      let line = ''
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word
        if (line && ctx.measureText(candidate).width > contentWidth - indent) {
          lines.push(line)
          line = word
        } else line = candidate
      }
      if (line) lines.push(line)
      const lineHeight = Math.ceil(size * 1.65)
      for (const item of lines) {
        if (y + lineHeight > pageHeight - margin) newPage()
        if (!ctx) return
        ctx.font = `${weight} ${size}px "Noto Sans Malayalam", "Noto Sans", sans-serif`
        ctx.fillText(item, margin + indent, y)
        y += lineHeight
      }
      y += gap
    }

    drawParagraph(reportTitle || 'Untitled Report', 38, 700, 0, 48)
    const lines = reportContent.replace(/\r/g, '').split('\n')
    let inFence = false
    for (const raw of lines) {
      const line = raw.trim()
      if (/^```/.test(line)) { inFence = !inFence; continue }
      if (!line || line === '---' || line === '***') { y += 12; continue }
      if (inFence) { drawParagraph(cleanInline(line), 21, 400, 18, 10); continue }
      const heading = /^(#{1,3})\s+(.+)$/.exec(line)
      const bullet = /^[-*+]\s+(.+)$/.exec(line)
      const numbered = /^(\d+)[.)]\s+(.+)$/.exec(line)
      const value = cleanInline(heading?.[2] || bullet?.[1] || numbered?.[2] || line)
      if (heading) drawParagraph(value, heading[1].length === 1 ? 31 : heading[1].length === 2 ? 27 : 24, 700, 0, 24)
      else if (bullet) drawParagraph(`•  ${value}`, 21, 400, 18, 10)
      else if (numbered) drawParagraph(`${numbered[1]}.  ${value}`, 21, 400, 18, 10)
      else drawParagraph(value, 21, 400, 0, 12)
    }
    pages.push(canvas)

    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true })
    pages.forEach((page, index) => {
      if (index) pdf.addPage()
      pdf.addImage(page.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 297, undefined, 'FAST')
    })
    return pdf.output('blob')
  }

  function exportPdf() {
    if (!reportContent.trim()) return
    void createReportPdf().then(blob => { downloadBlob(blob, `${safeFileName(reportTitle)}.pdf`); setReportStatus('PDF generated and downloaded with Malayalam font support.') }).catch(caught => setReportError(caught instanceof Error ? caught.message : 'Could not generate the PDF.'))
  }

  async function saveReportToDrive(format: 'docx' | 'pdf') {
    if (!reportContent.trim() || savingReport) return
    setSavingReport(true)
    setReportError('')
    setReportStatus(`Preparing ${format.toUpperCase()} for Google Drive…`)
    try {
      const mimeType = format === 'docx'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'application/pdf'
      const blob = format === 'docx' ? createReportDocx(reportTitle, reportContent) : await createReportPdf()
      const file = new File([blob], `${safeFileName(reportTitle)}.${format}`, { type: mimeType })
      const result = await uploadDriveFile(file)
      if (!result?.file?.id) throw new Error('Google Drive did not confirm that the file was saved.')
      setReportStatus(`${result.file.name} saved to Google Drive successfully.`)
      await persistCurrentReport(reportContent, reportTitle, false)
    } catch (caught) {
      setReportError(caught instanceof Error ? caught.message : `Could not save ${format.toUpperCase()} to Google Drive.`)
      setReportStatus('')
    } finally { setSavingReport(false) }
  }

  async function sendMessage(text = prompt) {
    const question = text.trim()
    if (!question || sending) return
    setError('')
    setOcrProgress(null)
    setPrompt('')
    addMessage('user', question)
    setSending(true)

    try {
      const documents = await getSelectedDocuments()

      const history = messages.slice(-8).map(message => ({ role: message.role, content: message.content }))
      const result = await askDocVaultAI({
        provider: 'ollama',
        prompt: question,
        files: documents,
        history,
        ocrLanguage,
        onOCRProgress: setOcrProgress,
      })
      addMessage('assistant', result.answer)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Something went wrong.')
    } finally {
      setSending(false)
      setOcrProgress(null)
    }
  }

  return <div className="dva-page">
    <div className="dva-heading">
      <div>
        <div className="dva-eyebrow"><Sparkles size={14}/> INTELLIGENT DOCUMENT WORKSPACE</div>
        <h1>Doc Vault AI</h1>
        <p>Ask questions, understand documents and uncover information in your Google Drive.</p>
      </div>
      <div className="dva-provider dva-local-provider">
        <span className="dva-local-dot" />
        <div><strong>Ollama</strong><small>Local · deepseek-r1:1.5b</small></div>
      </div>
    </div>

    <div className="dva-mode-tabs">
      <button className={mode === 'chat' ? 'active' : ''} onClick={() => setMode('chat')}><MessageSquareText size={15}/> Document Chat</button>
      <button className={mode === 'report' ? 'active' : ''} onClick={() => setMode('report')}><FileText size={15}/> Report Generator</button>
    </div>

    {mode === 'report' ? <section className="dva-report-workspace">
      <div className="dva-report-config">
        <div className="dva-report-toolbar">
          <div><span className="dva-toolbar-kicker">WORKSPACE</span><strong>Report studio</strong></div>
          <button type="button" className="dva-history-button" onClick={() => setShowReportHistory(true)}><History size={16}/> Report history <span>{reportHistory.length}</span></button>
        </div>
        <div className="dva-report-panel">
          <div className="dva-panel-title"><div><FileText size={17}/><strong>Report setup</strong></div><span>{selected.length} sources selected</span></div>
          <label>Report title<input value={reportTitle} onChange={event => setReportTitle(event.target.value)} placeholder="Enter report title"/></label>
          <label>Report template<select value={template} onChange={event => setTemplate(event.target.value)}>{reportTemplates.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}</select></label>
          <label>Additional instructions<textarea rows={4} value={reportInstructions} onChange={event => setReportInstructions(event.target.value)} placeholder="Add scope, audience, preferred structure or specific requirements…"/></label>
          <div className="dva-report-source"><strong>Source documents</strong><p>{selected.length ? selected.map(file => file.name).join(' · ') : 'No source documents selected. Add documents using the picker below.'}</p><button type="button" onClick={() => setShowPicker(true)}><Plus size={14}/> Choose Drive documents</button><label htmlFor="dva-report-language">Report language</label><select id="dva-report-language" value={reportLanguage} onChange={event => setReportLanguage(event.target.value as 'en' | 'ml' | 'en-ml')}><option value="en">English</option><option value="ml">Malayalam</option><option value="en-ml">English + Malayalam</option></select></div>
          <button className="dva-generate-button" disabled={generatingReport || !selected.length} onClick={() => void generateReport()}>{generatingReport ? <LoaderCircle size={16} className="spin"/> : <Sparkles size={16}/>} {generatingReport ? 'Generating report…' : 'Generate report with DeepSeek'}</button>
          {reportStatus && <p className="dva-report-status">{reportStatus}</p>}
          {reportError && <p className="dva-error">{reportError}</p>}
          {ocrProgress && <p className="dva-report-status">OCR: {ocrProgress.fileName} ({ocrProgress.current}/{ocrProgress.total})</p>}
        </div>
      </div>
      <div className="dva-report-editor">
        <div className="dva-report-editor-head"><div><strong>Report editor</strong><small>Edit the generated content before exporting.</small></div>
          <div className="dva-report-actions">
            <button className="dva-action-secondary" disabled={!reportContent.trim()} onClick={exportDocx}><Download size={14}/> DOCX</button>
            <button className="dva-action-secondary" disabled={!reportContent.trim()} onClick={exportPdf}><FileDown size={14}/> PDF</button>
            <button className="dva-action-primary" disabled={!reportContent.trim() || savingReport} onClick={() => void saveReportToDrive('docx')}><CloudUpload size={14}/> {savingReport ? 'Saving…' : 'Save DOCX to Drive'}</button>
            <button className="dva-action-secondary" disabled={!reportContent.trim() || savingReport} onClick={() => void saveReportToDrive('pdf')}><CloudUpload size={14}/> Save PDF to Drive</button>
          </div>
        </div>
        <div className="dva-word-ribbon" role="toolbar" aria-label="Report formatting toolbar">
          <div className="dva-word-group"><button type="button" title="Undo" aria-label="Undo" onClick={() => applyEditorFormat('undo')}><Undo2 size={16}/></button><button type="button" title="Redo" aria-label="Redo" onClick={() => applyEditorFormat('redo')}><Redo2 size={16}/></button></div>
          <div className="dva-word-group"><button type="button" title="Heading 1" aria-label="Heading 1" onClick={() => applyEditorFormat('h1')}><Heading1 size={16}/></button><button type="button" title="Heading 2" aria-label="Heading 2" onClick={() => applyEditorFormat('h2')}><Heading2 size={16}/></button></div>
          <div className="dva-word-group"><button type="button" title="Bold" aria-label="Bold" onClick={() => applyEditorFormat('bold')}><Bold size={16}/></button><button type="button" title="Italic" aria-label="Italic" onClick={() => applyEditorFormat('italic')}><Italic size={16}/></button><button type="button" title="Underline" aria-label="Underline" onClick={() => applyEditorFormat('underline')}><Underline size={16}/></button></div>
          <div className="dva-word-group"><button type="button" title="Bulleted list" aria-label="Bulleted list" onClick={() => applyEditorFormat('bullet')}><List size={16}/></button><button type="button" title="Numbered list" aria-label="Numbered list" onClick={() => applyEditorFormat('numbered')}><ListOrdered size={16}/></button></div>
          <div className="dva-word-group"><button type="button" title="Align left" aria-label="Align left" onClick={() => applyEditorFormat('left')}><AlignLeft size={16}/></button><button type="button" title="Center" aria-label="Center" onClick={() => applyEditorFormat('center')}><AlignCenter size={16}/></button><button type="button" title="Align right" aria-label="Align right" onClick={() => applyEditorFormat('right')}><AlignRight size={16}/></button></div>
        </div>
        <textarea ref={reportEditorRef} className="dva-report-textarea" value={reportContent} onChange={event => setReportContent(event.target.value)} onBlur={() => persistCurrentReport()} placeholder="Your generated report will appear here. Select text and use the formatting toolbar above."/>
        <div className="dva-report-footer"><span>{reportContent.trim() ? `${reportContent.trim().split(/\s+/).length.toLocaleString()} words` : 'No report generated yet'}</span><span>DOCX · PDF · Google Drive · Supabase report history</span></div>
      </div>
    </section> : <div className="dva-layout">
      <aside className="dva-sources">
        <div className="dva-panel-title">
          <div><FileText size={17}/><strong>Source documents</strong></div>
          <button type="button" onClick={() => setShowPicker(true)}><Plus size={15}/> Add</button>
        </div>
        <p className="dva-muted">Attach up to 5 PDF, image or text documents from your Drive.</p>

        <label className="dva-ocr-label" htmlFor="dva-ocr-language">OCR language</label>
        <select id="dva-ocr-language" value={ocrLanguage} onChange={event => setOcrLanguage(event.target.value as OCRLanguage)}>
          <option value="eng">English</option>
          <option value="mal">Malayalam</option>
          <option value="eng+mal">English + Malayalam</option>
        </select>

        {selected.length
          ? selected.map(file => <div className="dva-source-chip" key={file.id}>
              <FileText size={16}/>
              <span><b>{file.name}</b><small>{formatSize(file.size)}</small></span>
              <button onClick={() => toggleFile(file)} aria-label={`Remove ${file.name}`}><X size={15}/></button>
            </div>)
          : <div className="dva-empty-source">
              <Paperclip size={22}/><span>No documents attached</span>
              <button onClick={() => setShowPicker(true)}>Choose from Google Drive</button>
            </div>}
        <div className="dva-privacy-note">
          <ShieldCheck size={17}/>
          <span>Original files remain in Google Drive. OCR runs in this browser; answers are generated by DeepSeek through Ollama on this computer.</span>
        </div>
      </aside>

      <section className="dva-chat">
        <div className="dva-chat-top">
          <div className="dva-ai-avatar"><BrainCircuit size={19}/></div>
          <div><strong>Document Assistant</strong><span><i/> Local AI · DeepSeek R1 1.5B</span></div>
          <button title="Clear conversation" onClick={() => { setMessages([]); setError('') }}><Trash2 size={16}/></button>
        </div>

        <div className="dva-messages">
          {messages.length === 0
            ? <div className="dva-welcome">
                <div className="dva-welcome-icon"><Bot size={29}/></div>
                <h2>Your documents, understood.</h2>
                <p>Attach documents from Google Drive or ask a general question to get started.</p>
                <div className="dva-suggestions">
                  {['Summarise the attached document', 'What are the key findings?', 'Extract important dates and names', 'Explain this document in simple terms'].map(item =>
                    <button key={item} onClick={() => void sendMessage(item)}>{item}<Send size={13}/></button>,
                  )}
                </div>
              </div>
            : messages.map(message =>
                <article className={`dva-message ${message.role}`} key={message.id}>
                  <div className="dva-message-avatar">{message.role === 'assistant' ? <Sparkles size={15}/> : <MessageSquareText size={15}/>}</div>
                  <div className="dva-message-body"><small>{message.role === 'assistant' ? 'DOC VAULT AI' : 'YOU'}</small><p>{message.content}</p></div>
                </article>,
              )}
          {sending && <div className="dva-thinking"><LoaderCircle size={17} className="spin"/>
            {ocrProgress
              ? `OCR: ${ocrProgress.fileName} · ${ocrProgress.current}/${ocrProgress.total}`
              : 'Reading your documents and preparing an answer…'}
          </div>}
          <div ref={bottomRef}/>
        </div>

        {error && <div className="dva-error">{error}</div>}
        <form className="dva-composer" onSubmit={event => { event.preventDefault(); void sendMessage() }}>
          <textarea value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="Ask anything about your documents…" rows={2}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void sendMessage() } }}/>
          <div>
            <span>{selected.length ? `${selected.length} document${selected.length > 1 ? 's' : ''} attached` : 'Shift + Enter for a new line'}</span>
            <button type="button" className="dva-attach" onClick={() => setShowPicker(true)}><Paperclip size={16}/></button>
            <button type="submit" disabled={!prompt.trim() || sending}><Send size={16}/> Send</button>
          </div>
        </form>
        <div className="dva-disclaimer">AI can make mistakes. Verify important information against the original document.</div>
      </section>
    </div>

    }

    {showReportHistory && <div className="dva-modal-backdrop" onClick={() => setShowReportHistory(false)}>
      <section className="dva-history-modal" onClick={event => event.stopPropagation()}>
        <header><div><span className="dva-toolbar-kicker">YOUR WORKSPACE</span><h2><History size={19}/> Report history</h2><p>Reports and recoverable drafts are securely stored in your Supabase account.</p></div><button type="button" onClick={() => setShowReportHistory(false)} aria-label="Close history"><X size={19}/></button></header>
        {historyLoading ? <div className="dva-history-empty"><LoaderCircle className="spin" size={24}/><span>Loading your saved reports…</span></div> : reportHistory.length ? <div className="dva-history-list">{reportHistory.map(entry =>
          <article key={entry.id}>
            <div className="dva-history-file"><FileText size={18}/></div>
            <div className="dva-history-details"><strong>{entry.title}</strong><span>{reportTemplates.find(item => item.id === entry.template)?.label || 'Report'} · {entry.isDraft ? 'Draft' : 'Saved'} · {new Date(entry.updatedAt).toLocaleString()}</span><small>{entry.content.trim().split(/\s+/).length.toLocaleString()} words</small></div>
            <button type="button" className="dva-history-open" disabled={historyBusyId === entry.id} onClick={() => openHistoricalReport(entry)}><RotateCcw size={14}/> Open</button>
            <button type="button" className="dva-history-icon" disabled={historyBusyId === entry.id} onClick={() => void renameHistoricalReport(entry)} title="Rename report" aria-label={`Rename ${entry.title}`}><Pencil size={14}/></button>
            <button type="button" className="dva-history-icon" disabled={historyBusyId === entry.id} onClick={() => void duplicateHistoricalReport(entry)} title="Duplicate report" aria-label={`Duplicate ${entry.title}`}><Copy size={14}/></button>
            <button type="button" className="dva-history-delete" disabled={historyBusyId === entry.id} onClick={() => void removeHistoricalReport(entry)} aria-label={`Delete ${entry.title}`}><Trash2 size={15}/></button>
          </article>
        )}</div> : <div className="dva-history-empty"><History size={28}/><strong>No saved reports yet</strong><span>Generate a report and it will appear here automatically.</span></div>}
        <footer><span>{reportHistory.length} of 100 reports · Supabase</span><button type="button" onClick={() => setShowReportHistory(false)}>Close</button></footer>
      </section>
    </div>}

    {showPicker && <div className="dva-modal-backdrop" onClick={() => setShowPicker(false)}>
      <div className="dva-picker" onClick={event => event.stopPropagation()}>
        <header><div><h2>Choose Drive documents</h2><p>Select up to five supported documents.</p></div><button onClick={() => setShowPicker(false)}><X size={19}/></button></header>
        <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search your documents…"/>
        {loadingFiles
          ? <div className="dva-picker-state"><LoaderCircle className="spin"/> Loading Google Drive…</div>
          : <div className="dva-picker-list">
              {filtered.map(file =>
                <button className={selected.some(item => item.id === file.id) ? 'selected' : ''} key={file.id} onClick={() => toggleFile(file)}>
                  <FileText size={18}/><span><b>{file.name}</b><small>{formatSize(file.size)}</small></span>
                  <i>{selected.some(item => item.id === file.id) ? 'Selected' : 'Select'}</i>
                </button>,
              )}
              {filtered.length === 0 && <p className="dva-muted">No supported documents found.</p>}
            </div>}
        <footer><span>{selected.length}/5 selected</span><button onClick={() => setShowPicker(false)}>Done</button></footer>
      </div>
    </div>}
  </div>
}

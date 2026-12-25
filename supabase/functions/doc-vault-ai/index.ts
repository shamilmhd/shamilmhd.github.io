import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.0'

const corsHeaders = {
  'Access-Control-Allow-Origin': Deno.env.get('APP_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

type InputFile = { name: string; mimeType: string; base64: string }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405)

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Sign in to use Doc Vault AI.' }, 401)
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
    const authClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } })
    const { data: { user }, error: authError } = await authClient.auth.getUser()
    if (authError || !user) return json({ error: 'Your session is invalid. Please sign in again.' }, 401)

    const body = await req.json()
    const provider = body.provider === 'gemini' ? 'gemini' : 'openai'
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    const files = Array.isArray(body.files) ? body.files as InputFile[] : []
    const history = Array.isArray(body.history) ? body.history.slice(-8) : []
    if (!prompt) return json({ error: 'Enter a question or instruction.' }, 400)
    if (prompt.length > 12000) return json({ error: 'Your prompt is too long.' }, 400)
    if (files.length > 5) return json({ error: 'Choose up to five documents at a time.' }, 400)
    const totalBytes = files.reduce((sum, file) => sum + (typeof file.base64 === 'string' ? file.base64.length * 0.75 : 0), 0)
    if (totalBytes > 18 * 1024 * 1024) return json({ error: 'Selected documents exceed the 18 MB combined limit. Choose fewer or smaller files.' }, 413)
    for (const file of files) {
      if (!file.name || !['application/pdf', 'text/plain', 'text/markdown'].includes(file.mimeType) || !file.base64) {
        return json({ error: 'For this first release, attach PDF, TXT or Markdown documents only.' }, 400)
      }
    }

    const instructions = `You are Doc Vault AI, a careful document assistant. Answer using the attached documents when provided. If the documents do not contain the answer, say so clearly. Never invent facts, quotes, dates, or page numbers. Cite the source filename and page number when the model can identify it; otherwise cite only the filename and explicitly say the page could not be verified. Distinguish document facts from your own general explanation. Be concise but useful.`

    if (provider === 'openai') {
      const key = Deno.env.get('OPENAI_API_KEY')
      if (!key) return json({ error: 'OpenAI is not configured. Add OPENAI_API_KEY to Supabase Edge Function secrets.' }, 503)
      const content: Record<string, unknown>[] = [{ type: 'input_text', text: prompt }]
      for (const file of files) content.push({ type: 'input_file', filename: file.name, file_data: `data:${file.mimeType};base64,${file.base64}` })
      const input = [
        ...history.map((item: { role: string; content: string }) => ({ role: item.role === 'assistant' ? 'assistant' : 'user', content: item.content })),
        { role: 'user', content },
      ]
      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: Deno.env.get('OPENAI_MODEL') ?? 'gpt-4.1-mini', instructions, input, max_output_tokens: 1800 }),
      })
      const result = await response.json()
      if (!response.ok) return json({ error: result.error?.message ?? 'OpenAI could not process this request.' }, response.status)
      const answer = (result.output ?? []).flatMap((item: any) => item.content ?? []).filter((item: any) => item.type === 'output_text').map((item: any) => item.text).join('\n')
      return json({ answer: answer || 'The AI provider returned no text. Please try again.', provider, model: Deno.env.get('OPENAI_MODEL') ?? 'gpt-4.1-mini' })
    }

    const key = Deno.env.get('GEMINI_API_KEY')
    if (!key) return json({ error: 'Gemini is not configured. Add GEMINI_API_KEY to Supabase Edge Function secrets.' }, 503)
    const parts: Record<string, unknown>[] = [{ text: `${instructions}\n\nConversation context:\n${history.map((item: any) => `${item.role}: ${item.content}`).join('\n')}\n\nUser request: ${prompt}` }]
    for (const file of files) parts.push({ inline_data: { mime_type: file.mimeType, data: file.base64 } })
    const model = Deno.env.get('GEMINI_MODEL') ?? 'gemini-2.5-flash'
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0.2, maxOutputTokens: 1800 } }),
    })
    const result = await response.json()
    if (!response.ok) return json({ error: result.error?.message ?? 'Gemini could not process this request.' }, response.status)
    const answer = result.candidates?.[0]?.content?.parts?.map((part: any) => part.text ?? '').join('\n') ?? ''
    return json({ answer: answer || 'The AI provider returned no text. Please try again.', provider, model })
  } catch (error) {
    console.error('[doc-vault-ai] Request failed:', error instanceof Error ? error.message : String(error))
    return json({ error: 'Doc Vault AI could not complete the request. Please try again.' }, 500)
  }
})

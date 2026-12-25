import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

type AnyRecord = Record<string, unknown>
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { ...cors, 'Content-Type': 'application/json' },
})
const asRecord = (value: unknown): AnyRecord =>
  value && typeof value === 'object' ? value as AnyRecord : { value: String(value) }
const errorInfo = (value: unknown) => {
  const e = asRecord(value)
  return {
    name: typeof e.name === 'string' ? e.name : undefined,
    message: typeof e.message === 'string' ? e.message : typeof value === 'string' ? value : JSON.stringify(value),
    code: e.code,
    details: e.details,
    hint: e.hint,
    status: e.status,
  }
}
const env = (key: string) => {
  const value = Deno.env.get(key)
  if (!value) throw new Error(`Missing server configuration: ${key}`)
  return value
}
const b64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0))
const hashToken = async (token: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('')
}

async function accessToken(admin: ReturnType<typeof createClient>, ownerId: string) {
  const { data, error } = await admin.from('google_drive_credentials')
    .select('refresh_token_ciphertext,encryption_iv').eq('user_id', ownerId).maybeSingle()
  if (error) throw error
  if (!data) throw new Error('The owner has not connected Google Drive.')
  const key = await crypto.subtle.importKey('raw', b64(env('GOOGLE_REFRESH_TOKEN_ENCRYPTION_KEY')), 'AES-GCM', false, ['decrypt'])
  const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(data.encryption_iv) }, key, b64(data.refresh_token_ciphertext))
  const refresh = new TextDecoder().decode(clear)
  const form = new URLSearchParams({
    client_id: env('GOOGLE_CLIENT_ID'),
    client_secret: env('GOOGLE_CLIENT_SECRET'),
    refresh_token: refresh,
    grant_type: 'refresh_token',
  })
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form,
  })
  if (!response.ok) throw new Error(`Google token refresh failed (HTTP ${response.status}).`)
  const payload = await response.json()
  if (!payload.access_token) throw new Error('Google token response did not contain an access token.')
  return payload.access_token as string
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return reply({ error: 'Method not allowed' }, 405)

  const requestId = crypto.randomUUID()
  let stage = 'initializing'
  try {
    stage = 'reading_supabase_configuration'
    const url = env('SUPABASE_URL')
    const anon = env('SUPABASE_ANON_KEY')
    const service = env('SUPABASE_SERVICE_ROLE_KEY')
    const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })

    const contentType = req.headers.get('content-type') || ''
    if (contentType.includes('multipart/form-data')) {
      stage = 'parsing_public_upload_form'
      const form = await req.formData()
      const token = String(form.get('token') || '')
      const file = form.get('file')
      if (!token || !(file instanceof File)) return reply({ error: 'Missing upload token or file.', requestId }, 400)

      stage = 'looking_up_upload_request'
      const { data: request, error } = await admin.from('file_requests').select('*')
        .eq('token_hash', await hashToken(token)).maybeSingle()
      if (error) throw error
      if (!request) return reply({ error: 'This upload link is invalid.', requestId }, 404)
      if (!request.is_open || (request.expires_at && new Date(request.expires_at).getTime() < Date.now()))
        return reply({ error: 'This upload request is closed or expired.', requestId }, 410)
      if (file.size < 1 || file.size > Number(request.max_file_size_bytes))
        return reply({ error: `File exceeds the ${Math.round(Number(request.max_file_size_bytes) / 1048576)} MB limit.`, requestId }, 413)
      const allowed = (request.allowed_mime_types || []) as string[]
      if (allowed.length && !allowed.some((m: string) => m === '*/*' || (m.endsWith('/*') ? file.type.startsWith(m.slice(0, -1)) : m === file.type)))
        return reply({ error: 'This file type is not allowed.', requestId }, 415)

      stage = 'refreshing_owner_google_token'
      const bearer = await accessToken(admin, request.owner_id)
      stage = 'uploading_file_to_google_drive'
      const metadata = { name: file.name, mimeType: file.type || 'application/octet-stream', parents: [request.destination_folder_id] }
      const boundary = `dv_${crypto.randomUUID().replaceAll('-', '')}`
      const bytes = new Uint8Array(await file.arrayBuffer())
      const head = new TextEncoder().encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${metadata.mimeType}\r\n\r\n`)
      const tail = new TextEncoder().encode(`\r\n--${boundary}--`)
      const body = new Uint8Array(head.length + bytes.length + tail.length)
      body.set(head); body.set(bytes, head.length); body.set(tail, head.length + bytes.length)
      const uploaded = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink', {
        method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
      })
      if (!uploaded.ok) {
        const googleError = await uploaded.text()
        console.error('[file-request]', JSON.stringify({ requestId, stage, googleStatus: uploaded.status, googleError: googleError.slice(0, 1500) }))
        return reply({ error: `Google Drive upload failed (HTTP ${uploaded.status}).`, requestId }, 502)
      }
      const driveFile = await uploaded.json()
      stage = 'saving_upload_record'
      const { error: saveError } = await admin.from('file_request_uploads').insert({
        request_id: request.id, file_name: file.name, mime_type: metadata.mimeType,
        size_bytes: file.size, drive_file_id: driveFile.id,
      })
      if (saveError) throw saveError
      try {
        const { error: notificationError } = await admin.from('document_notifications').insert({
          user_id: request.owner_id,
          type: 'file_request_upload',
          title: 'New file request upload',
          message: `“${file.name}” was uploaded to your “${request.title}” file request.`,
          document_id: driveFile.id,
          document_name: file.name,
        })
        if (notificationError) console.error('[file-request] notification insert failed', JSON.stringify({ requestId, message: notificationError.message, code: notificationError.code }))
      } catch (notificationError) {
        console.error('[file-request] notification insert failed', JSON.stringify({ requestId, error: errorInfo(notificationError) }))
      }
      return reply({ success: true, fileName: file.name }, 200)
    }

    stage = 'validating_owner_session'
    const authorization = req.headers.get('Authorization') || ''
    if (!authorization.startsWith('Bearer ')) return reply({ error: 'Sign in required.', requestId }, 401)
    const userClient = createClient(url, anon, { global: { headers: { Authorization: authorization } } })
    const { data: { user }, error: authError } = await userClient.auth.getUser(authorization.slice(7))
    if (authError || !user) return reply({ error: 'Sign in required.', requestId }, 401)

    stage = 'parsing_management_action'
    const body = await req.json()
    if (body.action === 'list') {
      stage = 'listing_file_requests'
      const { data, error } = await admin.from('file_requests')
        .select('id,title,description,destination_folder_name,max_file_size_bytes,allowed_mime_types,expires_at,is_open,created_at,token_hash')
        .eq('owner_id', user.id).order('created_at', { ascending: false })
      if (error) throw error
      stage = 'counting_request_uploads'
      const rows = []
      for (const row of data || []) {
        const { count, error: countError } = await admin.from('file_request_uploads')
          .select('*', { count: 'exact', head: true }).eq('request_id', row.id)
        if (countError) throw countError
        rows.push({ ...row, upload_count: count || 0 })
      }
      return reply({ requests: rows }, 200)
    }

    if (body.action === 'create') {
      stage = 'creating_file_request'
      const title = String(body.title || '').trim()
      const folder = String(body.destinationFolderId || '').trim()
      if (!title || !folder) return reply({ error: 'A title and destination folder ID are required.', requestId }, 400)
      const token = crypto.randomUUID() + crypto.randomUUID()
      const { data, error } = await admin.from('file_requests').insert({
        owner_id: user.id, token_hash: await hashToken(token), title,
        description: String(body.description || '').slice(0, 2000), destination_folder_id: folder,
        destination_folder_name: String(body.destinationFolderName || 'Google Drive folder').slice(0, 200),
        max_file_size_bytes: Math.min(Math.max(Number(body.maxFileSizeBytes) || 10485760, 1), 104857600),
        allowed_mime_types: Array.isArray(body.allowedMimeTypes) ? body.allowedMimeTypes.slice(0, 30) : [],
        expires_at: body.expiresAt || null,
      }).select('id,title').single()
      if (error) throw error
      return reply({ request: data, token }, 200)
    }

    if (body.action === 'toggle') {
      stage = 'updating_file_request'
      const { error } = await admin.from('file_requests').update({ is_open: Boolean(body.isOpen) })
        .eq('id', body.id).eq('owner_id', user.id)
      if (error) throw error
      return reply({ success: true }, 200)
    }

    if (body.action === 'uploads') {
      stage = 'listing_upload_records'
      const { data, error } = await admin.from('file_request_uploads')
        .select('id,file_name,mime_type,size_bytes,drive_file_id,uploaded_at,file_requests!inner(owner_id)')
        .eq('request_id', body.id).eq('file_requests.owner_id', user.id).order('uploaded_at', { ascending: false })
      if (error) throw error
      return reply({ uploads: data || [] }, 200)
    }
    return reply({ error: 'Unsupported action.', requestId }, 400)
  } catch (error) {
    const info = errorInfo(error)
    console.error('[file-request] unhandled', JSON.stringify({ requestId, stage, ...info }))
    return reply({ error: info.message || 'Request failed.', code: info.code, details: info.details, hint: info.hint, stage, requestId }, 500)
  }
})

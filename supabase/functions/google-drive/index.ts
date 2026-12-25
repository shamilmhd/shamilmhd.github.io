import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

type DriveFile = {
  id: string
  name: string
  mimeType: string
  size?: string
  modifiedTime?: string
  webViewLink?: string
  thumbnailLink?: string
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-drive-action, x-drive-file-name, x-drive-file-type, x-drive-parent-id, x-drive-upload-url, x-drive-content-range, x-drive-content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function env(name: string): string {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`Missing server configuration: ${name}`)
  return value
}

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0))
}

function encodeBase64(value: Uint8Array): string {
  let binary = ''
  for (const byte of value) binary += String.fromCharCode(byte)
  return btoa(binary)
}

async function encryptionKey(): Promise<CryptoKey> {
  const raw = decodeBase64(env('GOOGLE_REFRESH_TOKEN_ENCRYPTION_KEY'))
  if (raw.byteLength !== 32) {
    throw new Error('Google refresh-token encryption key must decode to 32 bytes.')
  }
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function encryptToken(refreshToken: string): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await encryptionKey(),
    new TextEncoder().encode(refreshToken),
  )
  return { ciphertext: encodeBase64(new Uint8Array(encrypted)), iv: encodeBase64(iv) }
}

async function decryptToken(ciphertext: string, iv: string): Promise<string> {
  const cleartext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decodeBase64(iv) },
    await encryptionKey(),
    decodeBase64(ciphertext),
  )
  return new TextDecoder().decode(cleartext)
}

function clients(authorization: string) {
  const url = env('SUPABASE_URL')
  const anonKey = env('SUPABASE_ANON_KEY')
  const serviceRoleKey = env('SUPABASE_SERVICE_ROLE_KEY')
  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
  })
  const adminClient = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  return { userClient, adminClient }
}

async function refreshGoogleToken(refreshToken: string): Promise<string> {
  const body = new URLSearchParams({
    client_id: env('GOOGLE_CLIENT_ID'),
    client_secret: env('GOOGLE_CLIENT_SECRET'),
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  })

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })

  if (!response.ok) {
    if (response.status === 400 || response.status === 401) {
      let reason = 'unknown'
      try {
        const payload = await response.clone().json() as {
          error?: string
          error_description?: string
        }
        if (payload.error === 'invalid_grant') reason = 'invalid_grant'
        else if (payload.error === 'invalid_client') reason = 'invalid_client'
        else if (payload.error === 'unauthorized_client') reason = 'unauthorized_client'
      } catch {
        // Do not expose raw provider response.
      }

      const message = reason === 'invalid_client'
        ? 'Google rejected the OAuth client credentials. Recheck the client ID and secret saved in Supabase Edge Function secrets.'
        : reason === 'unauthorized_client'
          ? 'Google rejected this OAuth client for offline Drive access. Check the Google OAuth client and consent configuration.'
          : reason === 'invalid_grant'
            ? 'Google rejected the saved refresh authorization. Sign in again and grant Drive access; if it repeats, check the OAuth consent screen status and test-user list.'
            : 'Google rejected the saved Drive authorization. Sign in again and grant Drive access, then check the OAuth configuration if it repeats.'

      throw new DriveError(reason, message)
    }

    throw new DriveError('google_error', 'Google could not refresh Drive access right now.')
  }

  const payload = await response.json() as { access_token?: string }
  if (!payload.access_token) {
    throw new DriveError('reauthorize', 'Google did not provide a Drive access token.')
  }
  return payload.access_token
}

class DriveError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message)
  }
}

async function driveAccessToken(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
): Promise<string> {
  const { data, error } = await admin.from('google_drive_credentials')
    .select('refresh_token_ciphertext, encryption_iv')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    throw new DriveError('service_error', 'Could not load secure Drive authorization.', 500)
  }
  if (!data) {
    throw new DriveError(
      'reauthorize',
      'Google Drive authorization is not saved. Sign in with Google again and approve Drive access.',
    )
  }

  try {
    return await refreshGoogleToken(
      await decryptToken(data.refresh_token_ciphertext, data.encryption_iv),
    )
  } catch (error) {
    if (error instanceof DriveError) throw error
    throw new DriveError('service_error', 'Could not decrypt saved Drive authorization.', 500)
  }
}

async function syncFileMetadata(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  accessToken: string,
  fileId: string,
): Promise<void> {
  const response = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  )
  if (!response.ok) {
    console.warn('[google-drive] Could not refresh metadata after file action:', { status: response.status })
    return
  }
  const file = await response.json() as DriveFile
  const synced = await syncMetadata(admin, userId, [file])
  if (!synced) console.warn('[google-drive] Drive file metadata refresh failed after file action.')
}

async function removeFileMetadata(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  fileId: string,
): Promise<void> {
  const { error } = await admin.from('drive_file_metadata')
    .delete()
    .eq('user_id', userId)
    .eq('drive_file_id', fileId)
  if (error) console.warn('[google-drive] Could not remove deleted file metadata:', { code: error.code })
}

async function syncMetadata(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  files: DriveFile[],
): Promise<boolean> {
  if (files.length === 0) return true

  const rows = files.map((file) => ({
    user_id: userId,
    drive_file_id: file.id,
    name: file.name,
    mime_type: file.mimeType,
    size_bytes: file.size ?? null,
    modified_at: file.modifiedTime ?? null,
    web_view_link: file.webViewLink ?? null,
    thumbnail_link: file.thumbnailLink ?? null,
    synced_at: new Date().toISOString(),
  }))

  const { error } = await admin.from('drive_file_metadata').upsert(
    rows,
    { onConflict: 'user_id,drive_file_id' },
  )
  return !error
}

type ActivityAction = 'upload' | 'create_folder' | 'rename' | 'copy' | 'trash' | 'restore' | 'delete' | 'move' | 'share'

async function logActivity(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  action: ActivityAction,
  fileId: string | null,
  fileName: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await admin.from('drive_activity').insert({
    user_id: userId, action, file_id: fileId, file_name: fileName, details,
  })
  if (error) console.error('[google-drive] Activity log insert failed:', { code: error.code, message: error.message })
}

async function scanDriveDuplicates(accessToken: string): Promise<Response> {
  const files: Array<Record<string, unknown>> = []
  let pageToken: string | undefined
  const maxFiles = 10000
  do {
    const url = new URL('https://www.googleapis.com/drive/v3/files')
    url.searchParams.set('q', "trashed = false and mimeType != 'application/vnd.google-apps.folder'")
    url.searchParams.set('pageSize', '1000')
    url.searchParams.set('orderBy', 'name')
    url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum,parents,webViewLink)')
    if (pageToken) url.searchParams.set('pageToken', pageToken)
    const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } })
    if (response.status === 401) throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
    if (response.status === 403) throw new DriveError('google_forbidden', 'Google Drive denied the duplicate scan. Check the approved Drive permissions.', 403)
    if (!response.ok) throw new DriveError('google_error', 'Google Drive could not scan files for duplicates.', response.status)
    const page = await response.json() as { files?: Array<Record<string, unknown>>; nextPageToken?: string }
    files.push(...(page.files ?? []))
    pageToken = page.nextPageToken
  } while (pageToken && files.length < maxFiles)
  return json({ files, scanned: files.length, truncated: Boolean(pageToken) })
}

async function listActivity(admin: ReturnType<typeof clients>['adminClient'], userId: string): Promise<Response> {
  const { data, error } = await admin.from('drive_activity')
    .select('id,action,file_id,file_name,details,created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(300)
  if (error) {
    console.error('[google-drive] Activity history query failed:', { code: error.code, message: error.message })
    throw new DriveError('activity_unavailable', 'Could not load Activity History. Check that the activity table SQL has been run.', 500)
  }
  return json({ activities: data ?? [] })
}


async function findUserByEmail(admin: ReturnType<typeof clients>['adminClient'], email: string) {
  const target = email.trim().toLowerCase()
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new DriveError('service_error', 'Could not verify the approver account.', 500)
    const found = data.users.find((candidate) => candidate.email?.toLowerCase() === target)
    if (found) return found
    if (data.users.length < 1000) break
  }
  return null
}

async function createApprovalRequest(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  accessToken: string,
  fileId: string,
  approverEmail: string,
  requestMessage: string,
): Promise<Response> {
  const email = approverEmail.trim().toLowerCase()
  if (!fileId || fileId.length > 1024 || !email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new DriveError('bad_request', 'Choose a document and enter a valid approver email.')
  }
  const approver = await findUserByEmail(admin, email)
  if (!approver) throw new DriveError('approver_not_found', 'No Doc Vault account was found for that email address.')
  if (approver.id === userId) throw new DriveError('invalid_approver', 'You cannot send an approval request to yourself.')
  const metaResponse = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,trashed`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (metaResponse.status === 401) throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
  if (!metaResponse.ok) throw new DriveError('file_unavailable', 'The selected document could not be verified in Google Drive.', 404)
  const file = await metaResponse.json() as { id?: string; name?: string; mimeType?: string; trashed?: boolean }
  if (file.trashed || !file.id) throw new DriveError('file_unavailable', 'Files in the trash cannot be sent for approval.')
  if (file.mimeType === 'application/vnd.google-apps.folder') throw new DriveError('invalid_file', 'Folders cannot be sent for document approval. Choose a file instead.')
  const { data: request, error } = await admin.from('docvault_approval_requests').insert({
    owner_id: userId,
    approver_id: approver.id,
    approver_email: email,
    drive_file_id: fileId,
    file_name: file.name || 'Untitled document',
    request_message: requestMessage.trim().slice(0, 2000),
  }).select('id,owner_id,approver_id,approver_email,drive_file_id,file_name,request_message,status,created_at').single()
  if (error || !request) {
    console.error('[google-drive] Approval request insert failed:', { code: error?.code, message: error?.message })
    throw new DriveError('service_error', 'Could not create the approval request.', 500)
  }
  const { error: notificationError } = await admin.from('document_notifications').insert({
    user_id: approver.id,
    type: 'approval_requested',
    title: 'Document approval requested',
    message: `You have been asked to review “${request.file_name}”.`,
    document_id: fileId,
    document_name: request.file_name,
  })
  if (notificationError) console.error('[google-drive] Approval notification failed:', { code: notificationError.code, message: notificationError.message })
  return json({ request }, 201)
}

async function listApprovalRequests(admin: ReturnType<typeof clients>['adminClient'], userId: string): Promise<Response> {
  const [incoming, outgoing] = await Promise.all([
    admin.from('docvault_approval_requests').select('id,owner_id,approver_id,approver_email,drive_file_id,file_name,request_message,status,reviewer_comment,created_at,decided_at').eq('approver_id', userId).order('created_at', { ascending: false }).limit(100),
    admin.from('docvault_approval_requests').select('id,owner_id,approver_id,approver_email,drive_file_id,file_name,request_message,status,reviewer_comment,created_at,decided_at').eq('owner_id', userId).order('created_at', { ascending: false }).limit(100),
  ])
  if (incoming.error || outgoing.error) {
    console.error('[google-drive] Approval list failed:', { incoming: incoming.error?.message, outgoing: outgoing.error?.message })
    throw new DriveError('service_error', 'Could not load document approval requests.', 500)
  }
  return json({ incoming: incoming.data ?? [], outgoing: outgoing.data ?? [] })
}

async function decideApproval(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  approvalId: string,
  decision: string,
  reviewerComment: string,
): Promise<Response> {
  if (!approvalId || !['approved', 'rejected'].includes(decision)) throw new DriveError('bad_request', 'Choose approve or reject for a valid request.')
  const { data: request, error: readError } = await admin.from('docvault_approval_requests')
    .select('id,owner_id,approver_id,drive_file_id,file_name,status').eq('id', approvalId).eq('approver_id', userId).maybeSingle()
  if (readError || !request) throw new DriveError('not_found', 'Approval request was not found or you are not its approver.', 404)
  if (request.status !== 'pending') throw new DriveError('already_decided', 'This approval request is no longer pending.')
  const { data: updated, error } = await admin.from('docvault_approval_requests')
    .update({ status: decision, reviewer_comment: reviewerComment.trim().slice(0, 2000), decided_at: new Date().toISOString() })
    .eq('id', approvalId).eq('approver_id', userId).eq('status', 'pending')
    .select('id,status,reviewer_comment,decided_at').maybeSingle()
  if (error || !updated) throw new DriveError('already_decided', 'This request was already updated. Refresh the approval list.')
  const approved = decision === 'approved'
  const { error: notificationError } = await admin.from('document_notifications').insert({
    user_id: request.owner_id,
    type: approved ? 'approval_approved' : 'approval_rejected',
    title: approved ? 'Document approved' : 'Document rejected',
    message: approved ? `Your document “${request.file_name}” was approved.` : `Your document “${request.file_name}” was rejected.${reviewerComment.trim() ? ` Comment: ${reviewerComment.trim().slice(0, 500)}` : ''}`,
    document_id: request.drive_file_id,
    document_name: request.file_name,
  })
  if (notificationError) console.error('[google-drive] Approval decision notification failed:', { code: notificationError.code, message: notificationError.message })
  return json({ request: updated })
}

async function cancelApproval(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  approvalId: string,
): Promise<Response> {
  if (!approvalId) throw new DriveError('bad_request', 'An approval request ID is required.')
  const { data, error } = await admin.from('docvault_approval_requests')
    .update({ status: 'cancelled', decided_at: new Date().toISOString() })
    .eq('id', approvalId).eq('owner_id', userId).eq('status', 'pending')
    .select('id,status').maybeSingle()
  if (error || !data) throw new DriveError('not_found', 'Pending approval request was not found.')
  return json({ request: data })
}

async function storeCredentials(
  request: Request,
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
): Promise<Response> {
  let body: { refreshToken?: string }
  try {
    body = await request.json()
  } catch {
    return json({ code: 'bad_request' }, 400)
  }

  if (!body.refreshToken || body.refreshToken.length > 4096) {
    return json({ code: 'missing_credentials' }, 400)
  }

  try {
    await refreshGoogleToken(body.refreshToken)
    const { ciphertext, iv } = await encryptToken(body.refreshToken)
    const { error } = await admin.from('google_drive_credentials').upsert({
      user_id: userId,
      refresh_token_ciphertext: ciphertext,
      encryption_iv: iv,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' })

    if (error) {
      console.error('[google-drive] Could not save Drive credentials:', { message: error.message, code: error.code })
      return json({ code: 'service_error', message: 'Could not save Drive authorization securely.' }, 500)
    }
    return json({ saved: true })
  } catch (error) {
    console.error('[google-drive] Credential save failed:', {
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })
    if (error instanceof DriveError) {
      return json({ code: error.code, message: error.message }, error.status)
    }
    return json({ code: 'not_configured', message: 'Secure Drive authorization is not configured.' }, 500)
  }
}

async function listFiles(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  accessToken: string,
  pageToken?: string,
  parentId?: string,
  query?: string,
  allDrive = false,
  mode = 'files',
): Promise<Response> {
  const url = new URL('https://www.googleapis.com/drive/v3/files')
  const escapeQ = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  const clauses: string[] = []
  if (mode === 'trash') clauses.push('trashed = true')
  else clauses.push('trashed = false')
  if (mode === 'shared') clauses.push('sharedWithMe = true')
  if (query?.trim()) clauses.push(`name contains '${escapeQ(query.trim())}'`)
  else if (!allDrive && mode === 'files') clauses.push(parentId ? `'${escapeQ(parentId)}' in parents` : "'root' in parents")

  url.searchParams.set('q', clauses.join(' and '))
  url.searchParams.set('orderBy', 'modifiedTime desc')
  url.searchParams.set('pageSize', '100')
  url.searchParams.set(
    'fields',
    'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink,parents,owners(me,emailAddress,displayName),permissions(id,type,role,emailAddress,displayName),sharedWithMeTime,sharingUser(displayName,emailAddress))',
  )
  if (pageToken) url.searchParams.set('pageToken', pageToken)

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (response.status === 401) {
    throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
  }
  if (response.status === 403) {
    throw new DriveError(
      'google_forbidden',
      'Google Drive denied the listing request. Confirm the API is enabled and required permissions were approved.',
      403,
    )
  }
  if (!response.ok) {
    throw new DriveError('google_error', 'Google Drive could not return your files. Try again.', response.status)
  }

  const result = await response.json() as { files?: DriveFile[]; nextPageToken?: string }
  const files = result.files ?? []
  return json({
    files,
    nextPageToken: result.nextPageToken,
    metadataSynced: await syncMetadata(admin, userId, files),
  })
}

async function createFolder(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  accessToken: string,
  name: string,
  parentId?: string,
): Promise<Response> {
  const cleanName = name.trim()
  if (!cleanName || cleanName.length > 255) {
    throw new DriveError('invalid_file', 'Folder names must be between 1 and 255 characters.')
  }

  const response = await fetch(
    'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,modifiedTime,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: cleanName,
        mimeType: 'application/vnd.google-apps.folder',
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    },
  )

  if (response.status === 401) {
    throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
  }
  if (response.status === 403) {
    throw new DriveError(
      'google_forbidden',
      'Google Drive denied folder creation. Check the Drive API and approved permissions.',
      403,
    )
  }
  if (!response.ok) {
    throw new DriveError('google_error', 'Google Drive could not create this folder.', response.status)
  }

  const folder = await response.json() as DriveFile
  const metadataSynced = await syncMetadata(admin, userId, [folder])
  await logActivity(admin, userId, 'create_folder', folder.id, folder.name, { parentId: parentId ?? null })
  return json({ folder, metadataSynced }, 201)
}

async function downloadFile(
  accessToken: string,
  fileId: string,
): Promise<Response> {
  if (!fileId || fileId.length > 1024) {
    throw new DriveError('bad_request', 'A valid Google Drive file ID is required.')
  }

  const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
  const metadataResponse = await fetch(`${base}?fields=id,name,mimeType`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (metadataResponse.status === 401) {
    throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
  }
  if (!metadataResponse.ok) {
    throw new DriveError('google_error', 'Could not retrieve the file from Google Drive.', metadataResponse.status)
  }

  const metadata = await metadataResponse.json() as { name?: string; mimeType?: string }
  const mimeType = metadata.mimeType || 'application/octet-stream'
  const isGoogleWorkspaceFile = mimeType.startsWith('application/vnd.google-apps.')

  // Google Workspace documents must be exported; ordinary files use alt=media.
  const exportMimeTypes: Record<string, { mimeType: string; extension: string }> = {
    'application/vnd.google-apps.document': {
      mimeType: 'application/pdf',
      extension: '.pdf',
    },
    'application/vnd.google-apps.spreadsheet': {
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      extension: '.xlsx',
    },
    'application/vnd.google-apps.presentation': {
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      extension: '.pptx',
    },
    'application/vnd.google-apps.drawing': {
      mimeType: 'application/pdf',
      extension: '.pdf',
    },
  }

  let downloadUrl = `${base}?alt=media`
  let outputType = mimeType
  let outputName = metadata.name || 'download'

  if (isGoogleWorkspaceFile) {
    const exportFormat = exportMimeTypes[mimeType]
    if (!exportFormat) {
      throw new DriveError(
        'unsupported_export',
        'This Google Workspace file type cannot currently be exported by Doc Vault.',
      )
    }
    downloadUrl = `${base}/export?mimeType=${encodeURIComponent(exportFormat.mimeType)}`
    outputType = exportFormat.mimeType
    if (!outputName.toLowerCase().endsWith(exportFormat.extension)) {
      outputName += exportFormat.extension
    }
  }

  const response = await fetch(downloadUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (response.status === 401) {
    throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
  }
  if (response.status === 403) {
    throw new DriveError('google_forbidden', 'Google Drive denied the file download. Check the approved Drive permissions.', 403)
  }
  if (!response.ok || !response.body) {
    throw new DriveError('google_error', 'Google Drive could not download this file. Try again.', response.status)
  }

  const safeName = outputName.replace(/[\r\n"]/g, '_')
  return new Response(response.body, {
    status: 200,
    headers: {
      ...corsHeaders,
      // Supabase Functions JS parses application/octet-stream as Blob.
      // Vendor MIME types (DOCX/XLSX/PPTX) otherwise fall through to text parsing.
      'Content-Type': 'application/octet-stream',
      'X-Download-Content-Type': outputType,
      'Access-Control-Expose-Headers': 'Content-Disposition, X-Download-Content-Type',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`, 
      'Cache-Control': 'private, no-store',
    },
  })
}


async function previewImage(accessToken: string, fileId: string): Promise<Response> {
  if (!fileId || fileId.length > 1024) {
    throw new DriveError('bad_request', 'A valid Google Drive file ID is required.')
  }

  const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
  const response = await fetch(`${base}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (response.status === 401) {
    throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
  }
  if (response.status === 403) {
    throw new DriveError('google_forbidden', 'Google Drive denied access to this image. Check its permissions.', 403)
  }
  if (!response.ok) {
    throw new DriveError('google_error', 'Could not load this image from Google Drive.', response.status)
  }

  const contentType = response.headers.get('Content-Type') || 'application/octet-stream'
  if (!contentType.toLowerCase().startsWith('image/')) {
    throw new DriveError('invalid_file', 'This file is not a supported image.')
  }

  const bytes = new Uint8Array(await response.arrayBuffer())
  // Keep the JSON response bounded; large images can still be opened in Google Drive.
  if (bytes.byteLength > 20_000_000) {
    throw new DriveError('file_too_large', 'This image is too large for in-app preview. Open it in Google Drive instead.')
  }

  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }

  return json({ mimeType: contentType, base64: btoa(binary) })
}

async function getStorageQuota(accessToken: string): Promise<Response> {
  const url = new URL('https://www.googleapis.com/drive/v3/about')
  url.searchParams.set('fields', 'user(displayName,emailAddress),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)')
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (!response.ok) throw new DriveError('google_error', 'Could not retrieve Google Drive storage quota. Reconnect Google Drive and try again.', response.status)
  const data = await response.json() as { user?: unknown; storageQuota?: { limit?: string; usage?: string; usageInDrive?: string; usageInDriveTrash?: string } }
  return json({ user: data.user ?? null, storageQuota: data.storageQuota ?? null })
}

async function listRevisions(accessToken: string, fileId: string): Promise<Response> {
  if (!fileId || fileId.length > 1024) throw new DriveError('bad_request', 'A valid Google Drive file ID is required.')
  const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/revisions`)
  url.searchParams.set('pageSize', '100')
  url.searchParams.set('fields', 'revisions(id,modifiedTime,keepForever,size,mimeType,modifiedByMeTime,lastModifyingUser(displayName,emailAddress),originalFilename)')
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (!response.ok) throw new DriveError('google_error', 'Could not load file version history. Check Google Drive permissions.', response.status)
  const data = await response.json() as { revisions?: unknown[] }
  return json({ revisions: data.revisions ?? [] })
}

async function downloadRevision(accessToken: string, fileId: string, revisionId: string): Promise<Response> {
  if (!fileId || !revisionId) throw new DriveError('bad_request', 'A file and version ID are required.')
  const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
  const metaResponse = await fetch(`${base}?fields=id,name,mimeType`, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (!metaResponse.ok) throw new DriveError('google_error', 'Could not retrieve file information.', metaResponse.status)
  const meta = await metaResponse.json() as { mimeType?: string }
  if ((meta.mimeType ?? '').startsWith('application/vnd.google-apps.')) {
    throw new DriveError('workspace_revision', 'Google Docs, Sheets, and Slides versions must be opened in Google Drive. Use File → Version history there.')
  }
  const response = await fetch(`${base}/revisions/${encodeURIComponent(revisionId)}?alt=media`, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (!response.ok) throw new DriveError('google_error', 'Could not download this file version.', response.status)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > 18_000_000) throw new DriveError('file_too_large', 'This version is too large to transfer through the in-app version viewer. Open Google Drive to download it.')
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  return json({ mimeType: response.headers.get('Content-Type') || 'application/octet-stream', base64: btoa(binary) })
}

async function restoreRevision(accessToken: string, admin: ReturnType<typeof clients>['adminClient'], userId: string, fileId: string, revisionId: string): Promise<Response> {
  if (!fileId || !revisionId) throw new DriveError('bad_request', 'A file and version ID are required.')
  const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
  const metaResponse = await fetch(`${base}?fields=id,name,mimeType`, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (!metaResponse.ok) throw new DriveError('google_error', 'Could not retrieve file information.', metaResponse.status)
  const meta = await metaResponse.json() as { name?: string; mimeType?: string }
  if ((meta.mimeType ?? '').startsWith('application/vnd.google-apps.')) {
    throw new DriveError('workspace_revision', 'Google Workspace files must be restored in Google Drive using File → Version history.')
  }
  const revisionResponse = await fetch(`${base}/revisions/${encodeURIComponent(revisionId)}?alt=media`, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (!revisionResponse.ok) throw new DriveError('google_error', 'Could not retrieve the selected version.', revisionResponse.status)
  const contentType = revisionResponse.headers.get('Content-Type') || meta.mimeType || 'application/octet-stream'
  const uploadUrl = `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`
  const updateResponse = await fetch(uploadUrl, { method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': contentType }, body: await revisionResponse.arrayBuffer() })
  if (!updateResponse.ok) throw new DriveError('google_error', 'Could not restore this version as the current file.', updateResponse.status)
  const fileName = meta.name ?? 'File'
  const { error: notificationError } = await admin.from('document_notifications').insert({
    user_id: userId,
    type: 'document_modified',
    title: 'Document modified',
    message: `A previous version of “${fileName}” was restored.`,
    document_id: fileId,
    document_name: fileName,
  })
  if (notificationError) console.error('[google-drive] Restore notification insert failed:', { code: notificationError.code, message: notificationError.message })
  return json({ success: true, name: fileName })
}

async function performFileAction(
  accessToken: string,
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  action: string,
  body: {
    fileId?: string
    name?: string
    destinationFolderId?: string
    email?: string
    role?: string
  },
): Promise<Response> {
  const fileId = body.fileId
  if (!fileId) {
    throw new DriveError('bad_request', 'A Google Drive file ID is required.')
  }

  const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  }

  if (action === 'details') {
    const response = await fetch(
      `${base}?fields=id,name,mimeType,size,modifiedTime,webViewLink,createdTime,owners,parents,shared,description`,
      { headers },
    )
    if (!response.ok) {
      throw new DriveError('google_error', 'Could not retrieve file information.', response.status)
    }
    const details = await response.json() as { parents?: string[]; [key: string]: unknown }
    const parentId = details.parents?.[0]
    if (parentId) {
      try {
        const parentResponse = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(parentId)}?fields=id,name,mimeType`,
          { headers },
        )
        if (parentResponse.ok) {
          const parent = await parentResponse.json() as { name?: string }
          details.parentFolderName = parent.name ?? 'Google Drive folder'
        }
      } catch (error) {
        console.warn('Could not resolve parent folder name', error)
      }
    } else {
      details.parentFolderName = 'My Drive'
    }
    return json({ success: true, details })
  }

  if (action === 'rename') {
    const oldResponse = await fetch(`${base}?fields=name`, { headers })
    const oldInfo = oldResponse.ok ? await oldResponse.json() as { name?: string } : {}
    const name = body.name?.trim()
    if (!name || name.length > 255) {
      throw new DriveError('invalid_file', 'File names must be between 1 and 255 characters.')
    }
    const response = await fetch(`${base}?fields=id,name,mimeType,modifiedTime,webViewLink`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name }),
    })
    if (!response.ok) {
      throw new DriveError('google_error', 'Could not rename this Drive item.', response.status)
    }
    const details = await response.json() as { name?: string }
    await syncFileMetadata(admin, userId, accessToken, fileId)
    await logActivity(admin, userId, 'rename', fileId, details.name ?? name, { previousName: oldInfo.name ?? null })
    return json({ success: true, details })
  }

  if (action === 'copy') {
    const response = await fetch(
      `${base}/copy?fields=id,name,mimeType,modifiedTime,webViewLink`,
      { method: 'POST', headers, body: '{}' },
    )
    if (!response.ok) {
      throw new DriveError('google_error', 'Could not make a copy of this Drive item.', response.status)
    }
    const details = await response.json() as { id?: string; name?: string }
    if (details.id) await syncFileMetadata(admin, userId, accessToken, details.id)
    await logActivity(admin, userId, 'copy', details.id ?? fileId, details.name ?? 'Copy', { sourceFileId: fileId })
    return json({ success: true, details }, 201)
  }

  if (action === 'restore') {
    const response = await fetch(`${base}?fields=id,name,trashed`, { method: 'PATCH', headers, body: JSON.stringify({ trashed: false }) })
    if (!response.ok) throw new DriveError('google_error', 'Could not restore this item from trash.', response.status)
    const details = await response.json() as { name?: string }
    await syncFileMetadata(admin, userId, accessToken, fileId)
    await logActivity(admin, userId, 'restore', fileId, details.name ?? fileId)
    return json({ success: true, details })
  }

  if (action === 'delete') {
    const infoResponse = await fetch(`${base}?fields=name`, { headers })
    const info = infoResponse.ok ? await infoResponse.json() as { name?: string } : {}
    const response = await fetch(base, { method: 'DELETE', headers })
    if (!response.ok) throw new DriveError('google_error', 'Could not permanently delete this item.', response.status)
    await removeFileMetadata(admin, userId, fileId)
    await logActivity(admin, userId, 'delete', fileId, info.name ?? fileId)
    return json({ success: true })
  }

  if (action === 'trash') {
    const response = await fetch(`${base}?fields=id,name,trashed`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ trashed: true }),
    })
    if (!response.ok) {
      throw new DriveError('google_error', 'Could not move this item to Google Drive trash.', response.status)
    }
    const details = await response.json() as { name?: string }
    await syncFileMetadata(admin, userId, accessToken, fileId)
    await logActivity(admin, userId, 'trash', fileId, details.name ?? fileId)
    return json({ success: true, details })
  }

  if (action === 'move') {
    // An empty destination means the root of My Drive. In that case remove
    // the current parent without adding a new parent.
    const destinationFolderId = typeof body.destinationFolderId === 'string' ? body.destinationFolderId.trim() : ''

    const current = await fetch(`${base}?fields=parents`, { headers })
    if (!current.ok) {
      throw new DriveError('google_error', 'Could not determine the current folder.', current.status)
    }

    const currentInfo = await current.json() as { parents?: string[] }
    const params = new URLSearchParams({ fields: 'id,name,mimeType,parents' })
    if (destinationFolderId) params.set('addParents', destinationFolderId)
    if (currentInfo.parents?.length) params.set('removeParents', currentInfo.parents.join(','))

    const response = await fetch(`${base}?${params.toString()}`, {
      method: 'PATCH',
      headers,
      body: '{}',
    })
    if (!response.ok) {
      throw new DriveError('google_error', 'Could not move this item to the selected folder.', response.status)
    }
    const details = await response.json() as { name?: string }
    await syncFileMetadata(admin, userId, accessToken, fileId)
    await logActivity(admin, userId, 'move', fileId, details.name ?? fileId, { destinationFolderId })
    return json({ success: true, details })
  }

  if (action === 'share') {
    const nameResponse = await fetch(`${base}?fields=name`, { headers })
    const nameInfo = nameResponse.ok ? await nameResponse.json() as { name?: string } : {}
    const email = body.email?.trim()
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new DriveError('bad_request', 'Enter a valid email address.')
    }

    const role = body.role ?? 'reader'
    if (role !== 'reader' && role !== 'writer') {
      throw new DriveError('bad_request', 'Choose Viewer or Editor access.')
    }
    const response = await fetch(
      `${base}/permissions?sendNotificationEmail=true&fields=id,type,role,emailAddress`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ type: 'user', role, emailAddress: email }),
      },
    )
    if (!response.ok) {
      throw new DriveError('google_error', 'Could not share this item. Check the Google Drive sharing permissions.', response.status)
    }
    const details = await response.json() as Record<string, unknown>
    await logActivity(admin, userId, 'share', fileId, nameInfo.name ?? fileId, { email, role })
    return json({ success: true, details }, 201)
  }

  throw new DriveError('bad_request', 'Unsupported Google Drive action.')
}


async function startResumableUpload(
  body: {
    name?: string
    mimeType?: string
    size?: number
    parentId?: string
  },
  accessToken: string,
): Promise<Response> {
  const name = body.name?.trim()
  const mimeType = body.mimeType?.trim() || 'application/octet-stream'
  const size = Number(body.size)

  if (!name || name.length > 255) {
    throw new DriveError('invalid_file', 'File names must be between 1 and 255 characters.')
  }
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new DriveError('invalid_file', 'Choose a non-empty file to upload.')
  }
  if (body.parentId && body.parentId.length > 1024) {
    throw new DriveError('bad_request', 'The destination folder ID is invalid.')
  }

  const metadata = {
    name,
    mimeType,
    ...(body.parentId ? { parents: [body.parentId] } : {}),
  }

  const url = new URL('https://www.googleapis.com/upload/drive/v3/files')
  url.searchParams.set('uploadType', 'resumable')
  url.searchParams.set(
    'fields',
    'id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink',
  )

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType,
      'X-Upload-Content-Length': String(size),
    },
    body: JSON.stringify(metadata),
  })

  if (response.status === 401) {
    throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
  }
  if (response.status === 403) {
    throw new DriveError(
      'google_forbidden',
      'Google Drive denied this upload. Check Drive API access, storage quota and approved permissions.',
      403,
    )
  }
  if (!response.ok) {
    // Do not return raw Google response bodies because they may contain
    // provider details that should not be exposed to the browser.
    console.error('[google-drive] Could not create resumable upload session:', {
      status: response.status,
    })
    throw new DriveError('google_error', 'Google Drive could not start this upload. Try again.', response.status)
  }

  const uploadUrl = response.headers.get('Location')
  if (!uploadUrl || !uploadUrl.startsWith('https://')) {
    throw new DriveError('google_error', 'Google Drive did not return a valid upload session.', 502)
  }

  return json({ uploadUrl })
}

async function completeResumableUpload(
  body: { fileId?: string },
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  accessToken: string,
): Promise<Response> {
  const fileId = body.fileId?.trim()
  if (!fileId || fileId.length > 1024) {
    throw new DriveError(
      'bad_request',
      'Google Drive did not confirm the uploaded file. Please retry the upload.',
    )
  }

  const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`)
  url.searchParams.set(
    'fields',
    'id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink',
  )

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (response.status === 401) {
    throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
  }
  if (response.status === 403) {
    throw new DriveError('google_forbidden', 'Google Drive denied access to the uploaded file.', 403)
  }
  if (response.status === 404) {
    throw new DriveError('upload_not_found', 'The uploaded file could not be found in Google Drive.', 404)
  }
  if (!response.ok) {
    console.error('[google-drive] Could not confirm uploaded file:', { status: response.status })
    throw new DriveError('google_error', 'Could not confirm the uploaded file with Google Drive.', response.status)
  }

  const file = await response.json() as DriveFile
  const metadataSynced = await syncMetadata(admin, userId, [file])
  await logActivity(admin, userId, 'upload', file.id, file.name, { size: file.size ?? null, mimeType: file.mimeType })
  return json({ file, metadataSynced }, 201)
}


function toHex(bytes: Uint8Array): string { return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('') }
async function sha256Hex(value: string): Promise<string> { return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))) }
function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return difference === 0
}
async function passwordDigest(password: string, saltHex: string): Promise<string> {
  const salt = Uint8Array.from(saltHex.match(/.{2}/g) ?? [], x => parseInt(x, 16))
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' }, material, 256)
  return toHex(new Uint8Array(bits))
}
function randomHex(bytes = 32): string { return toHex(crypto.getRandomValues(new Uint8Array(bytes))) }
function publicAdmin() { return createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } }) }
async function handlePublicShare(body: Record<string, unknown>): Promise<Response> {
  const admin = publicAdmin()
  const token = typeof body.token === 'string' ? body.token : ''
  if (!/^[a-f0-9]{64}$/.test(token)) return json({ code: 'share_unavailable' }, 404)
  const tokenHash = await sha256Hex(token)
  const { data: share, error } = await admin.from('docvault_shared_links').select('*').eq('token_hash', tokenHash).maybeSingle()
  if (error || !share || share.revoked_at || (share.expires_at && new Date(share.expires_at).getTime() <= Date.now())) return json({ code: 'share_unavailable', message: 'This sharing link is unavailable or has expired.' }, 404)
  if (share.locked_until && new Date(share.locked_until).getTime() > Date.now()) return json({ code: 'share_locked', message: 'Too many incorrect password attempts. Try again later.' }, 429)
  if (share.password_hash) {
    const password = typeof body.password === 'string' ? body.password : ''
    if (!password) return json({ needsPassword: true, fileName: share.file_name, allowDownload: share.allow_download })
    const digest = await passwordDigest(password, share.password_salt)
    if (!constantTimeEqual(digest, share.password_hash)) {
      const { error: attemptError } = await admin.rpc('record_docvault_share_password_failure', { p_share_id: share.id })
      if (attemptError) {
        console.error('[google-drive] Could not record failed share password attempt:', attemptError.message)
        return json({ code: 'share_unavailable', message: 'Sharing security checks are temporarily unavailable.' }, 503)
      }
      await admin.from('docvault_share_events').insert({ share_id: share.id, event_type: 'failed_password' })
      return json({ code: 'invalid_password', message: 'The password is incorrect.' }, 401)
    }
    await admin.from('docvault_shared_links').update({ failed_attempts: 0, locked_until: null }).eq('id', share.id)
  }
  if (body.action === 'public_share_info') {
    await admin.from('docvault_share_events').insert({ share_id: share.id, event_type: 'view' })
    return json({ fileName: share.file_name, mimeType: share.mime_type, allowDownload: share.allow_download, expiresAt: share.expires_at })
  }
  if (body.action === 'public_share_file') {
    const wantsDownload = body.download === true
    if (wantsDownload && !share.allow_download) return json({ code: 'download_disabled', message: 'The owner has disabled downloads for this link.' }, 403)
    if (wantsDownload && share.max_downloads !== null && Number(share.download_count) >= Number(share.max_downloads)) return json({ code: 'download_limit', message: 'The download limit for this link has been reached.' }, 403)
    const { data: owner } = await admin.auth.admin.getUserById(share.owner_id)
    if (!owner?.user) return json({ code: 'share_unavailable' }, 404)
    const tokenForDrive = await driveAccessToken(admin, share.owner_id)
    const response = await downloadFile(tokenForDrive, share.drive_file_id)
    if (!response.ok || !response.body) return json({ code: 'file_unavailable', message: 'The shared file could not be retrieved.' }, 502)
    if (wantsDownload) {
      const { data: consumed, error: countError } = await admin.rpc('consume_docvault_share_download', { p_share_id: share.id })
      if (countError) {
        console.error('[google-drive] Could not consume share download allowance:', countError.message)
        return json({ code: 'share_unavailable', message: 'Sharing security checks are temporarily unavailable.' }, 503)
      }
      if (consumed !== true) return json({ code: 'download_limit', message: 'The download limit for this link has been reached.' }, 403)
      await admin.from('docvault_share_events').insert({ share_id: share.id, event_type: 'download' })
    }
    const headers = new Headers(response.headers)
    headers.set('Content-Type', response.headers.get('X-Download-Content-Type') || share.mime_type || 'application/octet-stream')
    headers.set('Content-Disposition', `${wantsDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(share.file_name || 'shared-file')}`)
    headers.set('Cache-Control', 'private, no-store')
    headers.set('X-Content-Type-Options', 'nosniff')
    return new Response(response.body, { status: 200, headers })
  }
  return json({ code: 'bad_request' }, 400)
}


async function importMobiTemplate(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  accessToken: string,
  downloadUrl: string,
  parentId?: string,
): Promise<Response> {
  let source: URL
  try { source = new URL(downloadUrl) } catch { throw new DriveError('invalid_file', 'Paste a MobiTemplates template page link or its direct download link.') }
  const validHost = source.protocol === 'https:' && source.hostname === 'mobitemplates.com' && !source.port && !source.username && !source.password
  if (!validHost || source.search || source.hash) {
    throw new DriveError('invalid_file', 'Only HTTPS links from mobitemplates.com are accepted.')
  }

  // Users normally copy the public template page URL. Resolve its actual file endpoint
  // on the server so the browser never opens a Save As dialog.
  if (/^\/templates\/documents\/[a-z0-9-]+\/?$/.test(source.pathname)) {
    const pageResponse = await fetch(source.toString(), {
      redirect: 'error',
      headers: { Accept: 'text/html,application/xhtml+xml' },
    })
    if (!pageResponse.ok) throw new DriveError('google_error', `MobiTemplates page returned HTTP ${pageResponse.status}.`, 502)
    const pageLength = Number(pageResponse.headers.get('content-length') ?? 0)
    if (pageLength > 5 * 1024 * 1024) throw new DriveError('invalid_file', 'The MobiTemplates page is unexpectedly large.')
    const html = await pageResponse.text()
    if (html.length > 5 * 1024 * 1024) throw new DriveError('invalid_file', 'The MobiTemplates page is unexpectedly large.')
    const candidates = new Set<string>()
    const endpointPattern = /(?:https?:\/\/mobitemplates\.com)?\/api\/designs\/[a-z0-9-]+\/[a-z0-9-]+\/download/gi
    for (const match of html.matchAll(endpointPattern)) candidates.add(match[0].startsWith('http') ? match[0] : `https://mobitemplates.com${match[0]}`)
    // Some page builds serialize endpoint URLs with escaped slashes in hydration data.
    const unescaped = html.replaceAll('\\/', '/')
    for (const match of unescaped.matchAll(endpointPattern)) candidates.add(match[0].startsWith('http') ? match[0] : `https://mobitemplates.com${match[0]}`)
    const candidate = [...candidates][0]
    if (!candidate) throw new DriveError('invalid_file', 'Could not find a downloadable file on this MobiTemplates page. Open the template page and confirm that a download option is available.')
    source = new URL(candidate)
  } else if (!/^\/api\/designs\/[a-z0-9-]+\/[a-z0-9-]+\/download$/.test(source.pathname)) {
    throw new DriveError('invalid_file', 'Paste a MobiTemplates template page link, such as https://mobitemplates.com/templates/documents/one-month-notice-resignation-letter.')
  }

  const sourceResponse = await fetch(source.toString(), { redirect: 'error', headers: { Accept: 'application/octet-stream' } })
  if (!sourceResponse.ok) throw new DriveError('google_error', `MobiTemplates returned HTTP ${sourceResponse.status}. Check the download link and try again.`, 502)
  const maxImportBytes = 25 * 1024 * 1024
  const contentLength = Number(sourceResponse.headers.get('content-length') ?? 0)
  if (contentLength > maxImportBytes) {
    await sourceResponse.body?.cancel()
    throw new DriveError('file_too_large', 'The template is larger than the 25 MB import limit.')
  }
  // Enforce the limit while streaming: Content-Length may be absent or inaccurate.
  const reader = sourceResponse.body?.getReader()
  if (!reader) throw new DriveError('invalid_file', 'MobiTemplates returned an empty file.')
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxImportBytes) {
        await reader.cancel()
        throw new DriveError('file_too_large', 'The template is larger than the 25 MB import limit.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (!totalBytes) throw new DriveError('invalid_file', 'MobiTemplates returned an empty file.')
  const bytes = new Uint8Array(totalBytes)
  let byteOffset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, byteOffset)
    byteOffset += chunk.byteLength
  }
  const disposition = sourceResponse.headers.get('content-disposition') ?? ''
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  const quoted = disposition.match(/filename="([^"]+)"/i)?.[1]
  let fileName = 'MobiTemplates-Document.docx'
  try { if (encoded) fileName = decodeURIComponent(encoded); else if (quoted) fileName = quoted } catch { /* retain safe fallback */ }
  fileName = fileName.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 180) || 'MobiTemplates-Document.docx'
  const mimeType = sourceResponse.headers.get('content-type')?.split(';')[0] || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const metadata: Record<string, unknown> = { name: fileName, mimeType }
  if (parentId) metadata.parents = [parentId]
  const boundary = `docvault_import_${crypto.randomUUID().replace(/-/g, '')}`
  const prefix = new TextEncoder().encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`)
  const suffix = new TextEncoder().encode(`\r\n--${boundary}--`)
  const multipart = new Uint8Array(prefix.byteLength + bytes.byteLength + suffix.byteLength)
  multipart.set(prefix); multipart.set(bytes, prefix.byteLength); multipart.set(suffix, prefix.byteLength + bytes.byteLength)
  const uploaded = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink', {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart,
  })
  if (uploaded.status === 401) throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
  if (uploaded.status === 403) throw new DriveError('google_forbidden', 'Google Drive denied this template upload. Check Drive permissions and storage quota.', 403)
  if (!uploaded.ok) throw new DriveError('google_error', 'Google Drive could not save the downloaded template.', uploaded.status)
  const file = await uploaded.json() as DriveFile
  if (!file.id) throw new DriveError('google_error', 'Google Drive did not confirm the imported template.', 502)
  const metadataSynced = await syncMetadata(admin, userId, [file])
  await logActivity(admin, userId, 'upload', file.id, file.name, { source: 'mobitemplates_direct_import', size: bytes.byteLength, mimeType })
  return json({ file, metadataSynced }, 201)
}

async function createGoogleDoc(
  admin: ReturnType<typeof clients>['adminClient'],
  userId: string,
  accessToken: string,
  name: string,
  html: string,
): Promise<Response> {
  const cleanName = name.trim()
  if (!cleanName || cleanName.length > 180) throw new DriveError('invalid_file', 'Document names must be between 1 and 180 characters.')
  if (!html || html.length > 1_500_000) throw new DriveError('invalid_file', 'Document content is empty or too large.')
  if (!html.toLowerCase().includes('<html') || !html.toLowerCase().includes('<body')) {
    throw new DriveError('invalid_file', 'The document content format is invalid.')
  }
  const boundary = `docvault_${crypto.randomUUID().replace(/-/g, '')}`
  const metadata = JSON.stringify({ name: cleanName, mimeType: 'application/vnd.google-apps.document' })
  const multipart = [
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
    `--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${html}\r\n`,
    `--${boundary}--`,
  ].join('')
  const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,webViewLink', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipart,
  })
  if (response.status === 401) throw new DriveError('reauthorize', 'Google Drive authorization expired. Sign in again.', 401)
  if (response.status === 403) throw new DriveError('google_forbidden', 'Google Drive denied document creation. Confirm Drive permissions were approved.', 403)
  if (!response.ok) throw new DriveError('google_error', 'Google Drive could not create this Google Docs document.', response.status)
  const file = await response.json() as DriveFile
  if (!file.id) throw new DriveError('google_error', 'Google Drive did not confirm document creation.', 502)
  const metadataSynced = await syncMetadata(admin, userId, [file])
  await logActivity(admin, userId, 'upload', file.id, file.name, { source: 'document_templates', format: 'google_docs' })
  return json({ file, metadataSynced }, 201)
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  if (request.method !== 'POST') {
    return json({ code: 'method_not_allowed' }, 405)
  }

  // Public recipient requests are handled before user authentication. All owner actions below still require a valid Supabase user JWT.
  let publicBody: Record<string, unknown> | null = null
  try {
    const cloned = request.clone()
    const candidate = await cloned.json()
    if (candidate && typeof candidate === 'object' && ['public_share_info', 'public_share_file'].includes(candidate.action)) publicBody = candidate
  } catch { /* authenticated request parsing below returns the normal validation error */ }
  if (publicBody) {
    try { return await handlePublicShare(publicBody) }
    catch (error) { console.error('[google-drive] Public share request failed:', error instanceof Error ? error.message : String(error)); return json({ code: 'share_unavailable', message: 'This sharing link is temporarily unavailable.' }, 500) }
  }

  const authorization = request.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) return json({ code: 'unauthorized' }, 401)

  let actionForLog = 'unparsed_request'

  try {
    const { userClient, adminClient } = clients(authorization)
    const userJwt = authorization.slice('Bearer '.length)
    const { data: { user }, error } = await userClient.auth.getUser(userJwt)
    if (error || !user) {
      return json({ code: 'unauthorized' }, 401)
    }


    // Resumable upload chunks are forwarded as raw bytes. They must be handled
    // before request.json(), otherwise the browser's Blob upload is rejected.
    if (request.headers.get('x-drive-action') === 'upload_chunk') {
      const uploadUrl = request.headers.get('x-drive-upload-url') ?? ''
      const contentRange = request.headers.get('x-drive-content-range') ?? ''
      const contentType = request.headers.get('x-drive-content-type') ?? 'application/octet-stream'
      let parsedUploadUrl: URL
      try { parsedUploadUrl = new URL(uploadUrl) } catch {
        return json({ code: 'bad_request', message: 'The Google Drive upload session URL is invalid.' }, 400)
      }
      if (parsedUploadUrl.protocol !== 'https:' || !['www.googleapis.com', 'upload.googleapis.com'].includes(parsedUploadUrl.hostname) || !parsedUploadUrl.pathname.startsWith('/upload/drive/v3/files')) {
        return json({ code: 'bad_request', message: 'The Google Drive upload session URL is not trusted.' }, 400)
      }
      if (!/^bytes \d+-\d+\/\d+$/.test(contentRange)) {
        return json({ code: 'bad_request', message: 'The upload content range is invalid.' }, 400)
      }
      const bytes = await request.arrayBuffer()
      if (!bytes.byteLength) return json({ code: 'invalid_file', message: 'The upload chunk is empty.' }, 400)
      const chunkResponse = await fetch(parsedUploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': contentType, 'Content-Range': contentRange, 'Content-Length': String(bytes.byteLength) },
        body: bytes,
      })
      if (chunkResponse.status === 308) return json({ uploadState: 'incomplete' })
      if (chunkResponse.status === 200 || chunkResponse.status === 201) {
        const uploaded = await chunkResponse.json() as DriveFile
        if (!uploaded?.id) return json({ code: 'google_error', message: 'Google Drive did not confirm the uploaded file.' }, 502)
        return json({ uploadState: 'complete', file: uploaded })
      }
      console.warn('[google-drive] Resumable chunk upload failed:', { status: chunkResponse.status })
      return json({ code: 'google_error', message: 'Google Drive could not accept this upload chunk.' }, chunkResponse.status >= 400 && chunkResponse.status < 600 ? chunkResponse.status : 502)
    }

    let body: {
      action?: string
      pageToken?: string
      parentId?: string
      query?: string
      name?: string
      refreshToken?: string
      fileId?: string
      revisionId?: string
      destinationFolderId?: string
      email?: string
      mimeType?: string
      size?: number
      allDrive?: boolean
      mode?: string
      password?: string
      expiresInDays?: number
      allowDownload?: boolean
      maxDownloads?: number | null
      shareId?: string
      html?: string
      downloadUrl?: string
      approverEmail?: string
      requestMessage?: string
      approvalId?: string
      decision?: string
      reviewerComment?: string
    }

    try {
      body = await request.json()
      actionForLog = body.action ?? 'missing_action'
    } catch {
      return json({ code: 'bad_request', message: 'Invalid JSON request.' }, 400)
    }

    if (body.action === 'credentials') {
      return await storeCredentials(
        new Request(request.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: body.refreshToken }),
        }),
        adminClient,
        user.id,
      )
    }

    if (body.action === 'activity_list') return await listActivity(adminClient, user.id)
    if (body.action === 'approval_create') return await createApprovalRequest(adminClient, user.id, await driveAccessToken(adminClient, user.id), body.fileId ?? '', body.approverEmail ?? '', body.requestMessage ?? '')
    if (body.action === 'approval_list') return await listApprovalRequests(adminClient, user.id)
    if (body.action === 'approval_decide') return await decideApproval(adminClient, user.id, body.approvalId ?? '', body.decision ?? '', body.reviewerComment ?? '')
    if (body.action === 'approval_cancel') return await cancelApproval(adminClient, user.id, body.approvalId ?? '')

    const token = await driveAccessToken(adminClient, user.id)
    if (body.action === 'secure_share_create') {
      if (!body.fileId) return json({ code: 'bad_request', message: 'A file is required.' }, 400)
      const meta = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(body.fileId)}?fields=id,name,mimeType,trashed`, { headers: { Authorization: `Bearer ${token}` } })
      if (!meta.ok) return json({ code: 'file_unavailable', message: 'Could not verify this Google Drive file.' }, 404)
      const file = await meta.json() as { name?: string; mimeType?: string; trashed?: boolean }
      if (file.trashed) return json({ code: 'file_unavailable', message: 'Files in the trash cannot be shared.' }, 400)
      const rawToken = randomHex(32)
      const expiresDays = Number(body.expiresInDays || 0)
      const expiresAt = expiresDays > 0 ? new Date(Date.now() + Math.min(expiresDays, 365) * 86400000).toISOString() : null
      const password = typeof body.password === 'string' ? body.password : ''
      if (password && password.length < 8) return json({ code: 'bad_request', message: 'Share passwords must contain at least 8 characters.' }, 400)
      const salt = password ? randomHex(16) : null
      const passwordHash = password && salt ? await passwordDigest(password, salt) : null
      const maxDownloads = Number.isInteger(body.maxDownloads) && Number(body.maxDownloads) > 0 ? Math.min(Number(body.maxDownloads), 10000) : null
      const { error: insertError } = await adminClient.from('docvault_shared_links').insert({ owner_id: user.id, drive_file_id: body.fileId, file_name: file.name || 'Shared file', mime_type: file.mimeType || 'application/octet-stream', token_hash: await sha256Hex(rawToken), password_salt: salt, password_hash: passwordHash, expires_at: expiresAt, allow_download: body.allowDownload === true, max_downloads: maxDownloads })
      if (insertError) throw new DriveError('service_error', 'Could not create the secure sharing link. Apply migration 009 first.', 500)
      return json({ success: true, token: rawToken, expiresAt, allowDownload: body.allowDownload === true, passwordProtected: Boolean(password) })
    }
    if (body.action === 'secure_share_list') {
      const { data, error: listError } = await adminClient.from('docvault_shared_links').select('id,file_name,created_at,expires_at,allow_download,max_downloads,download_count,revoked_at,password_hash').eq('owner_id', user.id).eq('drive_file_id', body.fileId ?? '').order('created_at', { ascending: false })
      if (listError) throw new DriveError('service_error', 'Could not load secure sharing links.', 500)
      const now = Date.now()
      for (const item of (data || []) as Array<Record<string, unknown>>) {
        if (item.revoked_at || !item.expires_at) continue
        const expiry = new Date(String(item.expires_at)).getTime()
        const remaining = expiry - now
        if (!Number.isFinite(expiry) || remaining <= 0 || remaining > 7 * 86400000) continue
        const within24Hours = remaining <= 86400000
        const type = within24Hours ? 'shared_link_expiry_24h' : 'shared_link_expiry_7d'
        const fileName = String(item.file_name || 'Shared document')
        const expiresAt = String(item.expires_at)
        const message = within24Hours
          ? `The secure link for “${fileName}” expires within 24 hours (${new Date(expiry).toLocaleString('en-IN')}).`
          : `The secure link for “${fileName}” expires within 7 days (${new Date(expiry).toLocaleString('en-IN')}).`
        const { data: existing, error: checkError } = await adminClient.from('document_notifications')
          .select('id').eq('user_id', user.id).eq('type', type)
          .eq('document_id', String(item.drive_file_id)).eq('message', message).limit(1)
        if (checkError) {
          console.error('[google-drive] Could not check shared-link expiry notification:', { code: checkError.code, message: checkError.message })
          continue
        }
        if (!existing?.length) {
          const { error: notificationError } = await adminClient.from('document_notifications').insert({
            user_id: user.id,
            type,
            title: within24Hours ? 'Shared link expires soon' : 'Shared link expiring in 7 days',
            message,
            document_id: String(item.drive_file_id),
            document_name: fileName,
          })
          if (notificationError) console.error('[google-drive] Shared-link expiry notification failed:', { code: notificationError.code, message: notificationError.message })
        }
      }
      return json({ links: (data || []).map((item: Record<string, unknown>) => ({ id: item.id, fileName: item.file_name, createdAt: item.created_at, expiresAt: item.expires_at, allowDownload: item.allow_download, maxDownloads: item.max_downloads, downloadCount: item.download_count, revoked: Boolean(item.revoked_at), passwordProtected: Boolean(item.password_hash) })) })
    }
    if (body.action === 'secure_share_revoke') {
      const { error: revokeError } = await adminClient.from('docvault_shared_links').update({ revoked_at: new Date().toISOString() }).eq('id', body.shareId ?? '').eq('owner_id', user.id).is('revoked_at', null)
      if (revokeError) throw new DriveError('service_error', 'Could not revoke this sharing link.', 500)
      return json({ success: true })
    }
    if (body.action === 'create_google_doc') return await createGoogleDoc(adminClient, user.id, token, body.name ?? '', body.html ?? '')
    if (body.action === 'import_mobitemplates') return await importMobiTemplate(adminClient, user.id, token, body.downloadUrl ?? '', body.parentId)

    if (body.action === 'duplicate_scan') return await scanDriveDuplicates(token)

    if (body.action === 'storage_quota') return await getStorageQuota(token)
    if (body.action === 'revisions_list') return await listRevisions(token, body.fileId ?? '')
    if (body.action === 'revision_download') return await downloadRevision(token, body.fileId ?? '', body.revisionId ?? '')
    if (body.action === 'revision_restore') return await restoreRevision(token, adminClient, user.id, body.fileId ?? '', body.revisionId ?? '')

    if (body.action === 'start_upload') {
      return await startResumableUpload(body, token)
    }

    if (body.action === 'complete_upload') {
      return await completeResumableUpload(body, adminClient, user.id, token)
    }

    if (body.action === 'download') {
      return await downloadFile(token, body.fileId ?? '')
    }

    if (body.action === 'preview_image') {
      return await previewImage(token, body.fileId ?? '')
    }

    if (body.action === 'create_folder') {
      return await createFolder(adminClient, user.id, token, body.name ?? '', body.parentId)
    }

    if (body.action === 'list') {
      return await listFiles(
        adminClient,
        user.id,
        token,
        body.pageToken,
        body.parentId,
        body.query,
        body.allDrive === true || body.mode !== 'files',
        body.mode ?? 'files',
      )
    }

    const supportedActions = ['rename', 'copy', 'trash', 'restore', 'delete', 'move', 'share', 'details']
    if (supportedActions.includes(body.action ?? '')) {
      return await performFileAction(token, adminClient, user.id, body.action!, body)
    }

    return json({
      code: 'bad_request',
      message: 'Unsupported Google Drive action.',
    }, 400)
  } catch (error) {
    if (error instanceof DriveError) {
      console.warn('[google-drive] Request failed:', {
        action: actionForLog,
        code: error.code,
        status: error.status,
        message: error.message,
      })
      return json({ code: error.code, message: error.message }, error.status)
    }

    // Never log request headers, OAuth tokens, refresh tokens, or request bodies.
    console.error('[google-drive] Unexpected request failure:', {
      action: actionForLog,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })

    return json({
      code: 'internal_error',
      message: 'Google Drive request failed. Check the google-drive Edge Function logs for details.',
    }, 500)
  }
})

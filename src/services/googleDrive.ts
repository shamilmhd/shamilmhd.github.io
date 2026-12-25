import { supabase, supabaseFunctionUrl, supabasePublicAnonKey } from './supabase'

export interface DriveFile {
  id: string
  name: string
  mimeType: string
  size?: string
  modifiedTime?: string
  webViewLink?: string
  thumbnailLink?: string
  parents?: string[]
  trashed?: boolean
  owners?: Array<{ me?: boolean; emailAddress?: string; displayName?: string }>
  permissions?: Array<{ role?: string; type?: string; emailAddress?: string }>
  sharedWithMeTime?: string
  sharingUser?: { emailAddress?: string; displayName?: string }
}

export interface DriveFilePage {
  files: DriveFile[]
  nextPageToken?: string
  metadataSynced: boolean
}

export interface DriveFolderResult { folder: DriveFile; metadataSynced: boolean }

export interface DriveUploadResult {
  file: DriveFile
  metadataSynced: boolean
}

interface DriveFunctionError {
  code?: string
  error?: string
  message?: string
}

function explainDriveError(error: DriveFunctionError | null, fallback: string): string {
  switch (error?.code ?? error?.error) {
    case 'reauthorize':
    case 'missing_credentials':
      return 'Google Drive needs renewed permission. Sign in with Google again and approve Drive access.'
    case 'google_forbidden':
      return error?.message ?? 'Google Drive denied the request. Confirm the API is enabled and permissions were approved.'
    case 'invalid_file':
      return error?.message ?? 'Choose a supported file and try again.'
    case 'file_too_large':
    case 'workspace_revision':
      return error?.message ?? 'Google Drive could not complete this version-history action.'
    case 'not_configured':
      return 'The secure Google Drive service is not configured yet. Follow the setup steps in README.'
    default:
      return fallback
  }
}

async function invokeDrive<T>(body: Record<string, unknown> | null, options?: { raw?: Blob; headers?: Record<string, string> }): Promise<T> {
  if (!supabase) throw new Error('Supabase is not configured.')

  const { data, error } = await supabase.functions.invoke<T>('google-drive', {
    body: options?.raw ?? body ?? undefined,
    headers: options?.headers,
  })

  if (error) {
    let detail: DriveFunctionError | null = null
    if ('context' in error && error.context instanceof Response) {
      try {
        detail = await error.context.clone().json() as DriveFunctionError
      } catch {
        detail = null
      }
    }
    throw new Error(explainDriveError(detail, 'Google Drive request failed. Check your connection and try again.'))
  }

  if (data === null) throw new Error('Google Drive returned an empty response. Try again.')
  return data
}

export async function saveGoogleRefreshToken(refreshToken: string): Promise<void> {
  if (!supabase) throw new Error('Supabase is not configured.')

  const { data, error } = await supabase.functions.invoke<{ saved: boolean }>('google-drive', {
    body: { action: 'credentials', refreshToken },
  })

  if (error || !data?.saved) {
    let detail: DriveFunctionError | null = null
    if (error && 'context' in error && error.context instanceof Response) {
      try { detail = await error.context.clone().json() as DriveFunctionError } catch { detail = null }
    }
    const code = detail?.code ?? detail?.error
    const safeMessage = detail?.message
    if (safeMessage && ['invalid_grant', 'invalid_client', 'unauthorized_client', 'not_configured', 'service_error'].includes(code ?? '')) {
      throw new Error(safeMessage)
    }
    throw new Error('Could not save Google Drive authorization. Check the Edge Function secrets and database setup, then reconnect Google.')
  }
}

export type DriveListMode = 'files' | 'recent' | 'shared' | 'trash'
export function listDriveFiles(pageToken?: string, parentId?: string, query?: string, allDrive = false, mode: DriveListMode = 'files'): Promise<DriveFilePage> {
  return invokeDrive<DriveFilePage>({ action: 'list', pageToken, parentId, query, allDrive, mode })
}

export type DriveAction = 'rename' | 'copy' | 'trash' | 'restore' | 'delete' | 'move' | 'share' | 'details'
export interface DriveActionResult { success: boolean; details?: Record<string, unknown> }

export function performDriveAction(
  action: DriveAction,
  fileId: string,
  params: { name?: string; destinationFolderId?: string; email?: string; role?: 'reader' | 'writer' } = {},
): Promise<DriveActionResult> {
  return invokeDrive<DriveActionResult>({ action, fileId, ...params })
}

export function createDriveFolder(name: string, parentId?: string): Promise<DriveFolderResult> {
  return invokeDrive<DriveFolderResult>({ action: 'create_folder', name, parentId })
}

export interface UploadProgressUpdate {
  percent: number
  uploadedBytes: number
  totalBytes: number
  speedBytesPerSecond: number
}

export interface UploadControl {
  isPaused: () => boolean
  isCancelled?: () => boolean
  waitUntilResumed: () => Promise<void>
  onProgress?: (progress: UploadProgressUpdate) => void
}

export async function uploadDriveFile(
  file: File,
  parentId?: string,
  control?: UploadControl,
): Promise<DriveUploadResult> {
  if (file.size === 0) throw new Error('Choose a non-empty file to upload.')

  const session = await invokeDrive<{ uploadUrl: string }>({
    action: 'start_upload',
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
    size: file.size,
    parentId,
  })

  if (!session.uploadUrl || !session.uploadUrl.startsWith('https://')) {
    throw new Error('Google Drive did not return a valid upload session.')
  }

  const chunkSize = 4 * 1024 * 1024
  let offset = 0
  let uploadedFile: DriveFile | null = null
  let lastSampleAt = performance.now()
  let lastSampleBytes = 0

  while (offset < file.size) {
    if (control?.isCancelled?.()) throw new Error('Upload cancelled.')
    if (control?.isPaused()) await control.waitUntilResumed()
    if (control?.isCancelled?.()) throw new Error('Upload cancelled.')

    const end = Math.min(offset + chunkSize, file.size)
    const chunk = file.slice(offset, end)
    const startedAt = performance.now()
    if (!supabase) throw new Error('Supabase is not configured.')
    const { data, error } = await supabase.functions.invoke<{
      uploadState: 'incomplete' | 'complete'
      file?: DriveFile
    }>('google-drive', {
      body: chunk,
      headers: {
        'x-drive-action': 'upload_chunk',
        'x-drive-upload-url': session.uploadUrl,
        'x-drive-content-range': `bytes ${offset}-${end - 1}/${file.size}`,
        'x-drive-content-type': file.type || 'application/octet-stream',
        'Content-Type': 'application/octet-stream',
      },
    })

    if (control?.isCancelled?.()) throw new Error('Upload cancelled.')
    if (error) {
      let detail: DriveFunctionError | null = null
      if ('context' in error && error.context instanceof Response) {
        try { detail = await error.context.clone().json() as DriveFunctionError } catch { detail = null }
      }
      throw new Error(explainDriveError(detail, 'The upload connection was interrupted. Please retry.'))
    }
    if (!data) throw new Error('The upload service returned an empty response. Please retry.')

    offset = end
    const now = performance.now()
    const elapsed = Math.max((now - startedAt) / 1000, 0.001)
    const instantaneousSpeed = chunk.size / elapsed
    const sampleElapsed = Math.max((now - lastSampleAt) / 1000, 0.001)
    const sampledSpeed = (offset - lastSampleBytes) / sampleElapsed
    const speed = Number.isFinite(sampledSpeed) && sampledSpeed > 0 ? sampledSpeed : instantaneousSpeed
    control?.onProgress?.({
      percent: Math.round((offset / file.size) * 100),
      uploadedBytes: offset,
      totalBytes: file.size,
      speedBytesPerSecond: speed,
    })
    lastSampleAt = now
    lastSampleBytes = offset

    if (data.uploadState === 'complete') {
      uploadedFile = data.file ?? null
      break
    }
  }

  if (!uploadedFile?.id) {
    throw new Error('Google Drive did not confirm the completed upload. Please retry.')
  }

  const result = await invokeDrive<DriveUploadResult>({
    action: 'complete_upload',
    fileId: uploadedFile.id,
  })
  control?.onProgress?.({ percent: 100, uploadedBytes: file.size, totalBytes: file.size, speedBytesPerSecond: 0 })
  return result
}

export interface DriveActivity {
  id: string
  action: string
  file_id: string | null
  file_name: string
  details: Record<string, unknown> | null
  created_at: string
}

export async function listDriveActivity(): Promise<DriveActivity[]> {
  const result = await invokeDrive<{ activities: DriveActivity[] }>({ action: 'activity_list' })
  return result.activities ?? []
}

export interface DriveImagePreview {
  mimeType: string
  base64: string
}

export async function getDriveImagePreview(fileId: string): Promise<Blob> {
  const result = await invokeDrive<DriveImagePreview>({ action: 'preview_image', fileId })
  if (!result.mimeType?.startsWith('image/') || !result.base64) {
    throw new Error('Google Drive did not return a valid image preview.')
  }

  const binary = atob(result.base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return new Blob([bytes], { type: result.mimeType })
}


export interface DriveRevision {
  id: string
  modifiedTime?: string
  keepForever?: boolean
  size?: string
  mimeType?: string
  modifiedByMeTime?: string
  lastModifyingUser?: { displayName?: string; emailAddress?: string }
  originalFilename?: string
}

export async function listDriveRevisions(fileId: string): Promise<DriveRevision[]> {
  const result = await invokeDrive<{ revisions: DriveRevision[] }>({ action: 'revisions_list', fileId })
  return result.revisions ?? []
}

export async function downloadDriveRevision(fileId: string, revisionId: string): Promise<Blob> {
  const result = await invokeDrive<{ mimeType: string; base64: string }>({ action: 'revision_download', fileId, revisionId })
  if (!result.base64) throw new Error('Google Drive returned an empty revision.')
  const binary = atob(result.base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: result.mimeType || 'application/octet-stream' })
}

export async function restoreDriveRevision(fileId: string, revisionId: string): Promise<void> {
  await invokeDrive<{ success: boolean }>({ action: 'revision_restore', fileId, revisionId })
}

export interface DriveStorageQuota {
  user?: { displayName?: string; emailAddress?: string } | null
  storageQuota: { limit?: string; usage?: string; usageInDrive?: string; usageInDriveTrash?: string } | null
}

export function getDriveStorageQuota(): Promise<DriveStorageQuota> {
  return invokeDrive<DriveStorageQuota>({ action: 'storage_quota' })
}

// Duplicate Finder compatibility exports retained alongside Smart Organizer support.
export interface DriveDuplicateFile {
  id: string
  name: string
  mimeType: string
  size?: string
  modifiedTime?: string
  md5Checksum?: string
  parents?: string[]
  webViewLink?: string
}

export interface DriveDuplicateScan {
  files: DriveDuplicateFile[]
  scanned: number
  truncated: boolean
}

export function scanDriveDuplicates(): Promise<DriveDuplicateScan> {
  return invokeDrive<DriveDuplicateScan>({ action: 'duplicate_scan' })
}

export class DriveDownloadError extends Error {
  readonly code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.name = 'DriveDownloadError'
    this.code = code
  }
}

/** Downloads a Drive file through the authenticated Edge Function without exposing Google tokens. */
async function invokeDriveBlob(body: Record<string, unknown>): Promise<Blob> {
  if (!supabase) throw new Error('Supabase is not configured.')
  const { data: sessionData } = await supabase.auth.getSession()
  const response = await fetch(supabaseFunctionUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: supabasePublicAnonKey, Authorization: `Bearer ${sessionData.session?.access_token || supabasePublicAnonKey}` },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    let detail: DriveFunctionError | null = null
    try { detail = await response.clone().json() as DriveFunctionError } catch { detail = null }
    throw new DriveDownloadError(detail?.message || 'The shared file could not be retrieved.', detail?.code ?? detail?.error)
  }
  const blob = await response.blob()
  if (!blob.size) throw new DriveDownloadError('Google Drive returned an empty document.')
  return blob
}

export async function downloadDriveFile(fileId: string): Promise<Blob> {
  try { return await invokeDriveBlob({ action: 'download', fileId }) }
  catch (error) { if (error instanceof DriveDownloadError) throw error; throw new DriveDownloadError('Could not download this document from Google Drive.') }
}

export interface SecureShareLink {
  id: string
  fileName: string
  createdAt: string
  expiresAt: string | null
  allowDownload: boolean
  maxDownloads: number | null
  downloadCount: number
  revoked: boolean
  passwordProtected: boolean
}

export async function createSecureShareLink(fileId: string, options: { password?: string; expiresInDays?: number; allowDownload: boolean; maxDownloads?: number | null }) {
  return invokeDrive<{ success: boolean; token: string; expiresAt: string | null; allowDownload: boolean; passwordProtected: boolean }>({ action: 'secure_share_create', fileId, ...options })
}
export async function listSecureShareLinks(fileId: string) {
  return invokeDrive<{ links: SecureShareLink[] }>({ action: 'secure_share_list', fileId })
}
export async function revokeSecureShareLink(shareId: string) {
  return invokeDrive<{ success: boolean }>({ action: 'secure_share_revoke', shareId })
}
export async function getPublicShareInfo(token: string, password?: string) {
  return invokeDrive<{ needsPassword?: boolean; fileName?: string; mimeType?: string; allowDownload?: boolean; expiresAt?: string | null }>({ action: 'public_share_info', token, password })
}
export async function getPublicShareFile(token: string, password: string | undefined, download: boolean): Promise<Blob> {
  return invokeDriveBlob({ action: 'public_share_file', token, password, download })
}


/** Creates a native, editable Google Docs file from sanitized HTML content. */
export async function createGoogleDoc(name: string, html: string): Promise<DriveUploadResult> {
  return invokeDrive<DriveUploadResult>({ action: 'create_google_doc', name, html })
}

export function importMobiTemplate(downloadUrl: string, parentId?: string): Promise<DriveUploadResult> {
  return invokeDrive<DriveUploadResult>({ action: 'import_mobitemplates', downloadUrl, parentId })
}

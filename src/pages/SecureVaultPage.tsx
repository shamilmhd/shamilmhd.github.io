import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, Download, Folder, FolderLock, LockKeyhole, Plus, RefreshCw, ShieldCheck, ShieldAlert, UnlockKeyhole, X } from 'lucide-react'
import { downloadDriveFile, listDriveFiles } from '../services/googleDrive'
import type { DriveFile } from '../services/googleDrive'
import '../secure-vault.css'

type ProtectedFolder = { id: string; name: string; addedAt: string }
const folderMime = 'application/vnd.google-apps.folder'
const storageKey = (email: string) => `docvault:secure-vault:${email}`
const pinKey = (email: string) => `docvault:secure-vault-pin:${email}`
const lockKey = (email: string) => `docvault:secure-vault-autolock:${email}`
async function hashPin(value: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(value), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' }, key, 256)
  const hex = (bytes: Uint8Array) => Array.from(bytes).map(v => v.toString(16).padStart(2, '0')).join('')
  return `${hex(salt)}:${hex(new Uint8Array(bits))}`
}
async function checkPinHash(value: string, stored: string) {
  const [saltHex, expected] = stored.split(':')
  if (!saltHex || !expected) return false
  const salt = new Uint8Array(saltHex.match(/.{2}/g)?.map(byte => parseInt(byte, 16)) || [])
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(value), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' }, key, 256)
  const actual = Array.from(new Uint8Array(bits)).map(v => v.toString(16).padStart(2, '0')).join('')
  return actual === expected
}
function readFolders(email: string): ProtectedFolder[] {
  try { return JSON.parse(localStorage.getItem(storageKey(email)) || '[]') } catch { return [] }
}
function formatSize(value?: string) {
  if (!value) return '—'
  const bytes = Number(value)
  if (!Number.isFinite(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']; let n = bytes / 1024, i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`
}

export default function SecureVaultPage({ userEmail, onReconnect }: { userEmail: string; onReconnect: () => void }) {
  const [folders, setFolders] = useState<ProtectedFolder[]>(() => readFolders(userEmail))
  const [pinConfigured, setPinConfigured] = useState(() => Boolean(localStorage.getItem(pinKey(userEmail))))
  const [unlocked, setUnlocked] = useState(false)
  const [pin, setPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [pinError, setPinError] = useState('')
  const [files, setFiles] = useState<DriveFile[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [currentFolder, setCurrentFolder] = useState<ProtectedFolder | null>(null)
  const [rootFiles, setRootFiles] = useState<DriveFile[]>([])
  const [showPicker, setShowPicker] = useState(false)
  const [verifyFile, setVerifyFile] = useState<DriveFile | null>(null)
  const [verifyPin, setVerifyPin] = useState('')
  const [verifyError, setVerifyError] = useState('')
  const [busyDownload, setBusyDownload] = useState(false)
  const [autoLockMinutes, setAutoLockMinutes] = useState(() => localStorage.getItem(lockKey(userEmail)) || '5')
  const timerRef = useRef<number | null>(null)

  const persistFolders = (next: ProtectedFolder[]) => {
    setFolders(next)
    localStorage.setItem(storageKey(userEmail), JSON.stringify(next))
  }
  const lock = useCallback(() => {
    setUnlocked(false); setPin(''); setConfirmPin(''); setVerifyPin('')
    setVerifyFile(null); setCurrentFolder(null); setFiles([])
  }, [])

  const armLockTimer = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    const minutes = Number(localStorage.getItem(lockKey(userEmail)) || '5')
    if (minutes > 0) timerRef.current = window.setTimeout(lock, minutes * 60 * 1000)
  }, [lock, userEmail])

  useEffect(() => {
    if (!unlocked) return
    const activity = () => armLockTimer()
    const events = ['pointerdown', 'keydown', 'touchstart', 'mousemove']
    events.forEach(name => window.addEventListener(name, activity, { passive: true }))
    const onVisibility = () => { if (document.hidden) lock() }
    document.addEventListener('visibilitychange', onVisibility)
    armLockTimer()
    return () => {
      events.forEach(name => window.removeEventListener(name, activity))
      document.removeEventListener('visibilitychange', onVisibility)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [unlocked, armLockTimer, lock])

  const loadRoot = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const result = await listDriveFiles(undefined, undefined, undefined)
      setRootFiles(result.files.filter(file => file.mimeType === folderMime && !file.trashed))
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load Google Drive folders.') }
    finally { setLoading(false) }
  }, [])

  const loadFolder = useCallback(async (folder: ProtectedFolder) => {
    setLoading(true); setError(''); setNotice('')
    try {
      const result = await listDriveFiles(undefined, folder.id)
      setFiles(result.files.filter(file => !file.trashed))
      setCurrentFolder(folder)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not open this protected folder.') }
    finally { setLoading(false) }
  }, [])

  useEffect(() => {
    if (unlocked) {
      setFolders(readFolders(userEmail))
      void loadRoot()
    }
  }, [unlocked, userEmail, loadRoot])

  async function submitPin() {
    setPinError('')
    if (!/^\d{6}$/.test(pin)) { setPinError('Enter a six-digit PIN.'); return }
    try {
      const saved = localStorage.getItem(pinKey(userEmail))
      if (!saved) {
        if (pin !== confirmPin) { setPinError('The PINs do not match.'); return }
        localStorage.setItem(pinKey(userEmail), await hashPin(pin))
        setPinConfigured(true); setUnlocked(true); setPin(''); setConfirmPin('')
      } else if (await checkPinHash(pin, saved)) {
        setUnlocked(true); setPin('')
      } else setPinError('Incorrect PIN. Try again.')
    } catch { setPinError('PIN verification is unavailable in this browser.') }
  }

  async function addFolder(folder: DriveFile) {
    if (folders.some(item => item.id === folder.id)) return
    const next = [...folders, { id: folder.id, name: folder.name, addedAt: new Date().toISOString() }]
    persistFolders(next); setShowPicker(false)
    setNotice(`“${folder.name}” is now listed in Secure Vault. Google Drive permissions have not been changed.`)
  }
  function removeFolder(folder: ProtectedFolder) {
    if (!window.confirm(`Remove “${folder.name}” from Secure Vault? The original Google Drive folder will not be deleted.`)) return
    persistFolders(folders.filter(item => item.id !== folder.id))
    if (currentFolder?.id === folder.id) { setCurrentFolder(null); setFiles([]) }
  }

  async function confirmDownload() {
    if (!verifyFile) return
    setVerifyError('')
    const saved = localStorage.getItem(pinKey(userEmail))
    try {
      if (!saved || !(await checkPinHash(verifyPin, saved))) { setVerifyError('Incorrect PIN. Download cancelled.'); return }
      setBusyDownload(true)
      const blob = await downloadDriveFile(verifyFile.id)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url; anchor.download = verifyFile.name
      document.body.appendChild(anchor); anchor.click(); anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
      setNotice(`“${verifyFile.name}” download started.`)
      setVerifyFile(null); setVerifyPin('')
    } catch (e) { setVerifyError(e instanceof Error ? e.message : 'Download failed.') }
    finally { setBusyDownload(false) }
  }

  const protectedIds = useMemo(() => new Set(folders.map(folder => folder.id)), [folders])

  if (!unlocked) return <section className="secure-vault-page">
    <div className="secure-vault-lock-card">
      <div className="secure-vault-mark"><LockKeyhole size={27}/></div>
      <span className="secure-vault-eyebrow">PRIVATE WORKSPACE</span>
      <h1>{pinConfigured ? 'Unlock Secure Vault' : 'Set up Secure Vault'}</h1>
      <p>{pinConfigured ? 'Enter your six-digit PIN to access protected folders.' : 'Create a six-digit PIN to start organizing folders in Secure Vault.'}</p>
      <form onSubmit={e => { e.preventDefault(); void submitPin() }}>
        <label htmlFor="secure-vault-pin">Six-digit PIN</label>
        <input id="secure-vault-pin" inputMode="numeric" autoComplete="off" maxLength={6} type="password" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="••••••" />
        {!pinConfigured && <><label htmlFor="secure-vault-confirm">Confirm PIN</label><input id="secure-vault-confirm" inputMode="numeric" autoComplete="off" maxLength={6} type="password" value={confirmPin} onChange={e => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="Re-enter PIN"/></>}
        {pinError && <div className="secure-vault-error"><AlertCircle size={15}/>{pinError}</div>}
        <button className="secure-vault-primary" type="submit"><UnlockKeyhole size={16}/>{pinConfigured ? 'Unlock vault' : 'Create secure PIN'}</button>
      </form>
      <div className="secure-vault-security-note"><ShieldAlert size={16}/><span>Initial version: the PIN gate and protected-folder list are stored in this browser. This is not yet server-enforced encryption or access control. Google Drive permissions still apply.</span></div>
    </div>
  </section>

  return <section className="secure-vault-page">
    <div className="secure-vault-heading">
      <div><span className="secure-vault-eyebrow">PRIVATE WORKSPACE</span><h1><ShieldCheck size={27}/> Secure Vault</h1><p>Keep selected Google Drive folders behind an additional Doc Vault PIN check.</p></div>
      <div className="secure-vault-heading-actions"><span className="secure-vault-status"><i/> Unlocked</span><button className="secure-vault-secondary" onClick={lock}><LockKeyhole size={15}/> Lock now</button></div>
    </div>
    <div className="secure-vault-settings-row">
      <div><strong>Automatic lock</strong><small>Lock Secure Vault after inactivity or when this tab is hidden.</small></div>
      <select value={autoLockMinutes} onChange={e => { setAutoLockMinutes(e.target.value); localStorage.setItem(lockKey(userEmail), e.target.value); armLockTimer() }} aria-label="Automatic lock timeout">
        <option value="1">1 minute</option><option value="2">2 minutes</option><option value="5">5 minutes</option><option value="10">10 minutes</option><option value="0">Disabled</option>
      </select>
    </div>
    {!currentFolder ? <>
      <div className="secure-vault-summary">
        <div><span>Protected folders</span><strong>{folders.length.toString().padStart(2, '0')}</strong></div>
        <div><span>Protection status</span><strong className="secure-vault-summary-state"><ShieldCheck size={17}/> PIN enabled</strong></div>
      </div>
      <div className="secure-vault-section-heading"><div><h2>Your protected folders</h2><p>Choose a folder to browse its contents. Downloads require your PIN again.</p></div><button className="secure-vault-primary small" onClick={() => { setShowPicker(true); void loadRoot() }}><Plus size={16}/> Protect a folder</button></div>
      {notice && <div className="secure-vault-notice"><ShieldCheck size={16}/>{notice}</div>}
      {error && <div className="secure-vault-error"><AlertCircle size={16}/>{error}<button onClick={onReconnect}>Reconnect</button></div>}
      {loading ? <div className="secure-vault-empty"><RefreshCw className="spin" size={20}/>Loading folders…</div> : folders.length === 0 ? <div className="secure-vault-empty"><FolderLock size={30}/><strong>No protected folders yet</strong><span>Add an existing Google Drive folder to start using Secure Vault.</span></div> :
        <div className="secure-vault-folder-grid">{folders.map(folder => <article className="secure-vault-folder-card" key={folder.id}><button className="secure-vault-folder-open" onClick={() => void loadFolder(folder)}><span className="secure-vault-folder-icon"><FolderLock size={24}/></span><strong title={folder.name}>{folder.name}</strong><small>PIN protected in Doc Vault</small></button><button className="secure-vault-remove" title="Remove from Secure Vault" onClick={() => removeFolder(folder)}><X size={16}/></button></article>)}</div>}
    </> : <>
      <div className="secure-vault-breadcrumb"><button onClick={() => { setCurrentFolder(null); setFiles([]); setNotice('') }}><ArrowLeft size={15}/> Secure Vault</button><span>/</span><strong>{currentFolder.name}</strong></div>
      {notice && <div className="secure-vault-notice"><ShieldCheck size={16}/>{notice}</div>}
      {error && <div className="secure-vault-error"><AlertCircle size={16}/>{error}</div>}
      {loading ? <div className="secure-vault-empty"><RefreshCw className="spin" size={20}/>Loading folder…</div> : files.length === 0 ? <div className="secure-vault-empty"><Folder size={28}/><strong>This folder is empty</strong><span>Add documents to this folder in Google Drive.</span></div> :
        <div className="secure-vault-file-list">{files.map(file => <div className="secure-vault-file-row" key={file.id}><span className="secure-vault-file-icon">{file.mimeType === folderMime ? <Folder size={20}/> : <LockKeyhole size={19}/>}</span><div className="secure-vault-file-info"><strong>{file.name}</strong><small>{file.mimeType === folderMime ? 'Folder' : file.mimeType} · {formatSize(file.size)}</small></div>{file.mimeType === folderMime ? <button className="secure-vault-secondary" onClick={() => void loadFolder({ id: file.id, name: file.name, addedAt: new Date().toISOString() })}>Open</button> : <button className="secure-vault-primary small" onClick={() => { setVerifyFile(file); setVerifyPin(''); setVerifyError('') }}><Download size={15}/> Download</button>}</div>)}</div>}
    </>}
    <div className="secure-vault-footnote"><ShieldAlert size={15}/><span>PIN verification protects actions inside this Doc Vault page only. Direct Google Drive links, Drive sharing permissions, and other apps are not blocked by this browser-only layer.</span></div>

    {showPicker && <div className="secure-vault-modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setShowPicker(false) }}><section className="secure-vault-modal" role="dialog" aria-modal="true" aria-labelledby="secure-vault-picker-title"><button className="secure-vault-modal-close" onClick={() => setShowPicker(false)} aria-label="Close"><X size={18}/></button><span className="secure-vault-eyebrow">FOLDER PROTECTION</span><h2 id="secure-vault-picker-title">Choose a Google Drive folder</h2><p>Select an existing folder to add it to your Secure Vault list.</p>{loading ? <div className="secure-vault-empty"><RefreshCw className="spin" size={18}/>Loading folders…</div> : rootFiles.length === 0 ? <div className="secure-vault-empty">No folders found in your Drive root.</div> : <div className="secure-vault-picker-list">{rootFiles.map(folder => <div key={folder.id}><span><Folder size={18}/>{folder.name}</span>{protectedIds.has(folder.id) ? <small>Already protected</small> : <button onClick={() => void addFolder(folder)}>Protect</button>}</div>)}</div>}</section></div>}

    {verifyFile && <div className="secure-vault-modal-backdrop"><section className="secure-vault-modal" role="dialog" aria-modal="true" aria-labelledby="secure-vault-download-title"><button className="secure-vault-modal-close" onClick={() => setVerifyFile(null)} aria-label="Close"><X size={18}/></button><span className="secure-vault-eyebrow">DOWNLOAD VERIFICATION</span><h2 id="secure-vault-download-title">Verify your identity</h2><p>Enter your Secure Vault PIN to download <strong>{verifyFile.name}</strong>.</p><form onSubmit={e => { e.preventDefault(); void confirmDownload() }}><label htmlFor="secure-vault-verify-pin">Six-digit PIN</label><input id="secure-vault-verify-pin" type="password" inputMode="numeric" maxLength={6} autoComplete="off" autoFocus value={verifyPin} onChange={e => setVerifyPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="••••••"/>{verifyError && <div className="secure-vault-error"><AlertCircle size={15}/>{verifyError}</div>}<button className="secure-vault-primary" type="submit" disabled={busyDownload || verifyPin.length !== 6}>{busyDownload ? 'Verifying…' : 'Verify & download'}</button></form></section></div>}
  </section>
}

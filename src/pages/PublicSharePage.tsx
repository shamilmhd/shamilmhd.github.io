import { useEffect, useRef, useState } from 'react'
import { AlertCircle, Download, FileText, LoaderCircle, LockKeyhole, ShieldCheck } from 'lucide-react'
import { getPublicShareFile, getPublicShareInfo } from '../services/googleDrive'

export default function PublicSharePage({ token }: { token: string }) {
  const [password, setPassword] = useState('')
  const [needsPassword, setNeedsPassword] = useState(false)
  const [info, setInfo] = useState<{ fileName: string; mimeType: string; allowDownload: boolean; expiresAt?: string | null } | null>(null)
  const [previewUrl, setPreviewUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const requestRef = useRef(0)
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }, [previewUrl])

  async function unlock() {
    const requestId = ++requestRef.current
    setBusy(true); setError('')
    try {
      const result = await getPublicShareInfo(token, password || undefined)
      if (requestId !== requestRef.current) return
      if (result.needsPassword) { setNeedsPassword(true); setInfo(null); return }
      setInfo({ fileName: result.fileName || 'Shared file', mimeType: result.mimeType || 'application/octet-stream', allowDownload: result.allowDownload === true, expiresAt: result.expiresAt })
      setNeedsPassword(false)
    } catch (reason) { if (requestId === requestRef.current) setError(reason instanceof Error ? reason.message : 'This sharing link is unavailable.') }
    finally { if (requestId === requestRef.current) setBusy(false) }
  }
  async function openFile(download: boolean) {
    if (!info) return
    const requestId = ++requestRef.current
    setBusy(true); setError('')
    try {
      const blob = await getPublicShareFile(token, password || undefined, download)
      if (requestId !== requestRef.current) return
      const url = URL.createObjectURL(blob)
      if (download) { const a = document.createElement('a'); a.href = url; a.download = info.fileName; document.body.appendChild(a); a.click(); a.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 60000) }
      else { if (previewUrl) URL.revokeObjectURL(previewUrl); setPreviewUrl(url) }
    } catch (reason) { if (requestId === requestRef.current) setError(reason instanceof Error ? reason.message : 'Could not retrieve the shared file.') }
    finally { if (requestId === requestRef.current) setBusy(false) }
  }
  useEffect(() => {
    requestRef.current += 1
    setPassword(''); setNeedsPassword(false); setInfo(null); setPreviewUrl(''); setError(''); setBusy(false)
    void unlock()
    return () => { requestRef.current += 1 }
  }, [token])
  return <main className="auth-page"><section className="auth-card" style={{ width: 'min(680px, calc(100vw - 32px))', textAlign: 'left' }}>
    <div className="brand-mark"><ShieldCheck size={21}/></div><h1>Shared with you</h1>
    <p>This file was shared securely through Doc Vault. You do not need a Doc Vault account.</p>
    {error && <div className="auth-message"><AlertCircle size={16}/>{error}</div>}
    {needsPassword && !info && <form onSubmit={e => { e.preventDefault(); void unlock() }} style={{ display: 'grid', gap: 12 }}><label style={{ fontWeight: 600, fontSize: 13 }}>This link is password protected</label><div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><LockKeyhole size={17}/><input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Enter sharing password" autoComplete="current-password" style={{ flex: 1, minWidth: 0, padding: 12, border: '1px solid #cbd5e1', borderRadius: 8 }}/></div><button className="auth-submit" type="submit" disabled={busy || !password}>{busy ? <LoaderCircle className="spin" size={17}/> : 'Unlock file'}</button></form>}
    {!needsPassword && !info && <button className="auth-submit" disabled={busy} onClick={() => void unlock()}>{busy ? <LoaderCircle className="spin" size={17}/> : 'Open shared file'}</button>}
    {info && <div style={{ display: 'grid', gap: 14 }}><div style={{ display: 'flex', gap: 12, alignItems: 'center', padding: 14, border: '1px solid #e2e8f0', borderRadius: 10 }}><FileText size={24}/><div style={{ minWidth: 0 }}><strong style={{ overflowWrap: 'anywhere' }}>{info.fileName}</strong><div style={{ color: '#64748b', fontSize: 12, marginTop: 4 }}>{info.allowDownload ? 'Viewing and download permitted' : 'View-only link · downloads disabled'}</div></div></div><div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}><button className="auth-submit" disabled={busy} onClick={() => void openFile(false)}>{busy ? <LoaderCircle className="spin" size={17}/> : 'View file'}</button>{info.allowDownload && <button className="auth-submit" disabled={busy} onClick={() => void openFile(true)}><Download size={16}/> Download</button>}</div>{previewUrl && <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', minHeight: 320 }}><iframe title="Shared file preview" src={previewUrl} style={{ width: '100%', height: 'min(70vh, 720px)', border: 0 }}/></div>}</div>}
    <small className="auth-note">Access may be removed by the owner at any time. View-only access cannot prevent screenshots or other forms of copying.</small>
  </section></main>
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Clock3, ExternalLink, FileCheck2, LoaderCircle, RefreshCw, Send, X } from 'lucide-react'
import { supabase } from '../services/supabase'
import { listDriveFiles, type DriveFile } from '../services/googleDrive'

type Approval = {
  id: string
  owner_id: string
  approver_id: string
  approver_email: string
  drive_file_id: string
  file_name: string
  request_message: string
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  reviewer_comment?: string
  created_at: string
  decided_at?: string | null
}

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error('Supabase is not configured.')
  const { data, error } = await supabase.functions.invoke<T>('google-drive', { body })
  if (error) {
    let message = error.message
    if ('context' in error && error.context instanceof Response) {
      try { message = (await error.context.clone().json()).message || message } catch { /* use SDK message */ }
    }
    throw new Error(message || 'Approval request failed.')
  }
  if (!data) throw new Error('The approval service returned an empty response.')
  return data
}

const statusStyle: Record<Approval['status'], { color: string; bg: string }> = {
  pending: { color: '#b7791f', bg: '#fff7e6' },
  approved: { color: '#16845b', bg: '#eaf8f1' },
  rejected: { color: '#c2414b', bg: '#fff0f1' },
  cancelled: { color: '#64748b', bg: '#f1f5f9' },
}

export default function ApprovalsPage({ userId }: { userId: string }) {
  const [incoming, setIncoming] = useState<Approval[]>([])
  const [outgoing, setOutgoing] = useState<Approval[]>([])
  const [files, setFiles] = useState<DriveFile[]>([])
  const [fileId, setFileId] = useState('')
  const [approverEmail, setApproverEmail] = useState('')
  const [requestMessage, setRequestMessage] = useState('')
  const [comment, setComment] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [tab, setTab] = useState<'incoming' | 'outgoing'>('incoming')
  const loadRequestRef = useRef(0)

  const load = useCallback(async () => {
    const requestId = ++loadRequestRef.current
    setLoading(true)
    try {
      const [result, drive] = await Promise.all([
        invoke<{ incoming: Approval[]; outgoing: Approval[] }>({ action: 'approval_list' }),
        listDriveFiles(undefined, undefined, undefined, true),
      ])
      if (requestId !== loadRequestRef.current) return
      setIncoming(result.incoming || [])
      setOutgoing(result.outgoing || [])
      setFiles((drive.files || []).filter(file => file.mimeType !== 'application/vnd.google-apps.folder' && !file.trashed))
      setError('')
    } catch (reason) {
      if (requestId === loadRequestRef.current) setError(reason instanceof Error ? reason.message : 'Could not load approvals.')
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false)
    }
  }, [userId])

  useEffect(() => {
    void load()
    return () => { loadRequestRef.current += 1 }
  }, [load])

  async function createRequest() {
    setBusy('create'); setError(''); setNotice('')
    try {
      await invoke({ action: 'approval_create', fileId, approverEmail, requestMessage })
      setApproverEmail(''); setRequestMessage(''); setFileId('')
      setNotice('Approval request sent.')
      await load()
      setTab('outgoing')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not send approval request.')
    } finally { setBusy('') }
  }

  async function decide(item: Approval, decision: 'approved' | 'rejected') {
    setBusy(item.id); setError(''); setNotice('')
    try {
      await invoke({ action: 'approval_decide', approvalId: item.id, decision, reviewerComment: comment[item.id] || '' })
      setNotice(decision === 'approved' ? 'Document approved.' : 'Document rejected.')
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update approval.')
    } finally { setBusy('') }
  }

  async function cancel(item: Approval) {
    setBusy(item.id); setError(''); setNotice('')
    try {
      await invoke({ action: 'approval_cancel', approvalId: item.id })
      setNotice('Approval request cancelled.')
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not cancel approval.')
    } finally { setBusy('') }
  }

  const card = (item: Approval, isIncoming: boolean) => <article key={item.id} style={{ padding: 17, border: '1px solid var(--border-color, #e2e8f0)', borderRadius: 13, background: 'var(--panel-bg, #fff)', display: 'grid', gap: 11 }}>
    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
        <span style={{ width: 38, height: 38, borderRadius: 11, display: 'grid', placeItems: 'center', background: '#eef2ff', color: '#6254c7', flexShrink: 0 }}><FileCheck2 size={19}/></span>
        <div style={{ minWidth: 0 }}><strong style={{ display: 'block', fontSize: 13, overflowWrap: 'anywhere' }}>{item.file_name}</strong><small style={{ display: 'block', marginTop: 4, opacity: .65, fontSize: 11 }}>{isIncoming ? 'Approval requested from you' : `Sent to ${item.approver_email}`} · {new Date(item.created_at).toLocaleString()}</small></div>
      </div>
      <span style={{ padding: '5px 9px', borderRadius: 20, fontSize: 10, fontWeight: 700, textTransform: 'capitalize', color: statusStyle[item.status].color, background: statusStyle[item.status].bg }}>{item.status}</span>
    </div>
    {item.request_message && <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, opacity: .75 }}>{item.request_message}</p>}
    {item.reviewer_comment && <p style={{ margin: 0, padding: 10, borderRadius: 8, background: 'rgba(148,163,184,.10)', fontSize: 12 }}>Reviewer comment: {item.reviewer_comment}</p>}
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      <a href={`https://drive.google.com/open?id=${encodeURIComponent(item.drive_file_id)}`} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color, #dbe2ea)', color: 'inherit', textDecoration: 'none', fontSize: 11 }}><ExternalLink size={13}/> Open in Drive</a>
      {isIncoming && item.status === 'pending' && <div style={{ display: 'flex', flex: '1 1 100%', gap: 8, flexWrap: 'wrap' }}>
        <input value={comment[item.id] || ''} onChange={event => setComment(current => ({ ...current, [item.id]: event.target.value }))} placeholder="Optional reviewer comment" style={{ flex: '1 1 220px', minWidth: 0, padding: '9px 10px', border: '1px solid var(--border-color, #cbd5e1)', borderRadius: 8, background: 'var(--panel-bg, #fff)', color: 'inherit', fontSize: 12 }}/>
        <button disabled={!!busy} onClick={() => void decide(item, 'approved')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: 0, borderRadius: 8, padding: '9px 12px', background: '#16845b', color: '#fff', cursor: 'pointer', fontSize: 11 }}><Check size={14}/> Approve</button>
        <button disabled={!!busy} onClick={() => void decide(item, 'rejected')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: 0, borderRadius: 8, padding: '9px 12px', background: '#fff0f1', color: '#c2414b', cursor: 'pointer', fontSize: 11 }}><X size={14}/> Reject</button>
      </div>}
      {!isIncoming && item.status === 'pending' && <button disabled={!!busy} onClick={() => void cancel(item)} style={{ border: 0, borderRadius: 8, padding: '8px 10px', background: '#fff0f1', color: '#c2414b', cursor: 'pointer', fontSize: 11 }}>Cancel request</button>}
    </div>
  </article>

  const shown = tab === 'incoming' ? incoming : outgoing
  return <section style={{ maxWidth: 1120, margin: '0 auto', padding: '26px 30px', color: 'var(--text-primary, #172033)' }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 20 }}>
      <div><h1 style={{ margin: 0, fontSize: 22 }}>Document Approvals</h1><p style={{ margin: '6px 0 0', fontSize: 13, opacity: .65 }}>Request reviews and track approval decisions securely.</p></div>
      <button onClick={() => void load()} disabled={loading} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '9px 12px', border: '1px solid var(--border-color, #dbe2ea)', borderRadius: 9, background: 'var(--panel-bg, #fff)', color: 'inherit', cursor: 'pointer', fontSize: 11 }}><RefreshCw size={14}/> Refresh</button>
    </div>
    <div style={{ padding: 18, marginBottom: 18, border: '1px solid var(--border-color, #e2e8f0)', borderRadius: 14, background: 'var(--panel-bg, #fff)' }}>
      <h2 style={{ margin: '0 0 5px', fontSize: 15 }}>Request a document approval</h2>
      <p style={{ margin: '0 0 14px', fontSize: 11, opacity: .65 }}>Choose a file from your Google Drive and enter the approver's registered Doc Vault email.</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1.3fr) minmax(220px, 1fr)', gap: 12 }}>
        <label style={{ display: 'grid', gap: 6, fontSize: 11, fontWeight: 650 }}>Google Drive document
          <select value={fileId} onChange={event => setFileId(event.target.value)} style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', padding: 10, border: '1px solid var(--border-color, #cbd5e1)', borderRadius: 8, background: 'var(--panel-bg, #fff)', color: 'inherit' }}>
            <option value="">Select a document…</option>{files.map(file => <option key={file.id} value={file.id}>{file.name}</option>)}
          </select>
        </label>
        <label style={{ display: 'grid', gap: 6, fontSize: 11, fontWeight: 650 }}>Approver's Doc Vault email
          <input type="email" value={approverEmail} onChange={event => setApproverEmail(event.target.value)} placeholder="approver@example.com" style={{ width: '100%', boxSizing: 'border-box', padding: 10, border: '1px solid var(--border-color, #cbd5e1)', borderRadius: 8, background: 'var(--panel-bg, #fff)', color: 'inherit' }}/>
        </label>
      </div>
      <label style={{ display: 'grid', gap: 6, marginTop: 12, fontSize: 11, fontWeight: 650 }}>Message (optional)
        <textarea value={requestMessage} onChange={event => setRequestMessage(event.target.value)} rows={2} maxLength={2000} placeholder="Add context for the reviewer…" style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', padding: 10, border: '1px solid var(--border-color, #cbd5e1)', borderRadius: 8, background: 'var(--panel-bg, #fff)', color: 'inherit' }}/>
      </label>
      <button disabled={!fileId || !approverEmail.trim() || !!busy} onClick={() => void createRequest()} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, marginTop: 13, border: 0, borderRadius: 9, padding: '10px 14px', background: '#6556c8', color: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 650, opacity: !fileId || !approverEmail.trim() || !!busy ? .55 : 1 }}>{busy === 'create' ? <LoaderCircle size={15} className="spin"/> : <Send size={15}/>} Send approval request</button>
    </div>
    {error && <div role="alert" style={{ padding: 11, marginBottom: 12, borderRadius: 9, background: '#fff0f1', color: '#b42332', fontSize: 12 }}>{error}</div>}
    {notice && <div role="status" style={{ padding: 11, marginBottom: 12, borderRadius: 9, background: '#eaf8f1', color: '#16845b', fontSize: 12 }}>{notice}</div>}
    <div style={{ display: 'flex', gap: 8, marginBottom: 13, borderBottom: '1px solid var(--border-color, #e2e8f0)' }}>
      <button onClick={() => setTab('incoming')} style={{ padding: '10px 13px', border: 0, borderBottom: tab === 'incoming' ? '2px solid #6556c8' : '2px solid transparent', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 12, fontWeight: tab === 'incoming' ? 700 : 500 }}>Incoming ({incoming.length})</button>
      <button onClick={() => setTab('outgoing')} style={{ padding: '10px 13px', border: 0, borderBottom: tab === 'outgoing' ? '2px solid #6556c8' : '2px solid transparent', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 12, fontWeight: tab === 'outgoing' ? 700 : 500 }}>Sent by me ({outgoing.length})</button>
    </div>
    {loading ? <div style={{ padding: 35, textAlign: 'center', opacity: .65, fontSize: 12 }}><LoaderCircle className="spin" size={18}/> Loading approval requests…</div> : shown.length ? <div style={{ display: 'grid', gap: 10 }}>{shown.map(item => card(item, tab === 'incoming'))}</div> : <div style={{ padding: 35, textAlign: 'center', border: '1px dashed var(--border-color, #cbd5e1)', borderRadius: 12, opacity: .65, fontSize: 12 }}><Clock3 size={23}/><p>{tab === 'incoming' ? 'No approval requests are waiting for you.' : 'You have not sent any approval requests yet.'}</p></div>}
  </section>
}

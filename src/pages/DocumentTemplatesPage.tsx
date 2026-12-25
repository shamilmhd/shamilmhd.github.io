import { useState } from 'react'
import { RefreshCw, ShieldCheck, Globe2, CloudUpload, CheckCircle2, AlertCircle } from 'lucide-react'
import { createDriveFolder, importMobiTemplate } from '../services/googleDrive'
import './document-templates.css'

const LIBRARY_URL = 'https://mobitemplates.com/'

export default function DocumentTemplatesPage({ userEmail }: { userEmail: string }) {
  const [frameKey, setFrameKey] = useState(0)
  const [downloadUrl, setDownloadUrl] = useState('https://mobitemplates.com/templates/documents/one-month-notice-resignation-letter')
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [folderId, setFolderId] = useState<string | null>(null)

  const importFromLibrary = async () => {
    setSaving(true); setStatus(''); setError('')
    try {
      let destination = folderId
      if (!destination) { const created = await createDriveFolder('Templates'); destination = created.folder.id; setFolderId(destination) }
      const result = await importMobiTemplate(downloadUrl.trim(), destination)
      setStatus(`${result.file.name} imported directly from MobiTemplates to Google Drive → Templates.`)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not import this MobiTemplates file.') }
    finally { setSaving(false) }
  }


  return (
    <main className="online-library-page">

      <section className="online-library-direct-import">
        <div className="online-library-save-icon"><CloudUpload size={21}/></div>
        <div className="online-library-direct-copy">
          <strong>Import directly from MobiTemplates</strong>
          <p>Paste the template page link copied from MobiTemplates. Doc Vault finds the downloadable file and saves it directly to Google Drive—no browser Save As dialog.</p>
          <input value={downloadUrl} onChange={event => setDownloadUrl(event.target.value)} aria-label="MobiTemplates template page URL" placeholder="https://mobitemplates.com/templates/documents/your-template-name" />
        </div>
        <button type="button" className="online-library-primary" disabled={saving || !downloadUrl.trim()} onClick={() => void importFromLibrary()}>
          {saving ? <RefreshCw size={15} className="online-library-spin"/> : <CloudUpload size={15}/>}
          {saving ? 'Importing…' : 'Import to Drive'}
        </button>
      </section>
      {status && <div className="online-library-message success"><CheckCircle2 size={16}/>{status}</div>}
      {error && <div className="online-library-message error"><AlertCircle size={16}/>{error}</div>}

      <section className="online-library-frame-card">
        <div className="online-library-frame-topline">
          <div><Globe2 size={16} /><span>Template catalogue</span><span className="online-library-domain">mobitemplates.com</span></div>
          <span className="online-library-live"><i /> Browse source library</span>
        </div>
        <div className="online-library-frame-wrap">
          <iframe key={frameKey} title="MobiTemplates free document template library" src={LIBRARY_URL}
            loading="eager" referrerPolicy="strict-origin-when-cross-origin" allow="clipboard-read; clipboard-write" />
        </div>
      </section>

      <footer className="online-library-footer">
        <ShieldCheck size={15} />
        <span>Supported MobiTemplates download links are imported securely by Doc Vault and saved directly to your connected Google Drive Templates folder.</span>
      </footer>
    </main>
  )
}

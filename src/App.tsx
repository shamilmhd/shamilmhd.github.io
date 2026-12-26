import { useCallback, useEffect, useState } from 'react'
import { Activity, AlertCircle, BarChart3, Clock3, Cloud, WandSparkles, FileText, Files, Folder, HardDrive, Heart, LoaderCircle, Pin, Settings, Share2, Trash2, UploadCloud, RefreshCw, Search, ArrowUpRight, MoreHorizontal, X, ChevronRight } from 'lucide-react'
import type { Session } from '@supabase/supabase-js'
import { consumeGoogleRefreshToken, isSupabaseConfigured, supabase } from './services/supabase'
import { saveGoogleRefreshToken, getDriveStorageQuota, type DriveStorageQuota } from './services/googleDrive'
import DrivePage from './pages/DrivePage'
import { listDriveFiles } from './services/googleDrive'
import LibraryPage from './pages/LibraryPage'
import SmartOrganizerPage from './pages/SmartOrganizerPage'
import FileRequestsPage, { PublicFileUpload } from './pages/FileRequestsPage'
import DocVaultAIPage from './pages/DocVaultAIPage'
import SecureVaultPage from './pages/SecureVaultPage'
import DocumentTemplatesPage from './pages/DocumentTemplatesPage'
import PublicSharePage from './pages/PublicSharePage'
import type { DriveFile } from './services/googleDrive'
import { applyAppearance, readAppearance } from './theme'
import NotificationCenter from './components/NotificationCenter'
import ApprovalsPage from './pages/ApprovalsPage'
import PWAInstallPrompt from './components/PWAInstallPrompt'

function Auth() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function signInWithGoogle() {
    if (!supabase) {
      setMessage('Authentication is not configured. Please contact the administrator.')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
          scopes: 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/drive.metadata.readonly',
          queryParams: { access_type: 'offline', prompt: 'consent' },
        },
      })
      if (error) setMessage(error.message)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not start Google sign-in. Please try again.')
    } finally {
      setBusy(false)
    }
  }
  return <main className="auth-page"><div className="auth-card"><img className="auth-brand-logo" src="/brand/doc-vault-logo.svg" alt="Doc Vault — Secure, Organize, Collaborate" /><h1>Welcome to Doc Vault</h1><p>Sign in with Google to continue. Doc Vault requests Drive file access for uploads and metadata access to list your files.</p>{message&&<div className="auth-message"><AlertCircle size={16}/>{message}</div>}<button className="auth-submit" disabled={busy} onClick={()=>void signInWithGoogle()}>{busy?<LoaderCircle className="spin" size={17}/>:null}Continue with Google</button><small className="auth-note">Drive integration requires the secure Supabase Edge Function setup described in README.</small></div></main>
}
function Vault({ session, onSignOut, onReconnect, credentialSaving, credentialError, reconnectError, onRetryReconnect }: {
 session:Session
 onSignOut:()=>void
 onReconnect:()=>void
 credentialSaving:boolean
 credentialError:string
 reconnectError:string
 onRetryReconnect:()=>void
}) {
 const [page,setPage]=useState<'dashboard'|'files'|'recent'|'favorites'|'pinned'|'shared'|'trash'|'hidden'|'settings'|'storage'|'organizer'|'requests'|'approvals'|'ai'|'secure'|'templates'>('dashboard')
 const [mobileMenuOpen,setMobileMenuOpen]=useState(false)
 useEffect(()=>{const current=readAppearance();const accountKey=(key:string)=>localStorage.getItem(`docvault:appearance-${key}:${session.user.email??''}`);const legacy=(key:string)=>localStorage.getItem(`docvault:${key}:${session.user.email??''}`);applyAppearance({...current,theme:(accountKey('theme')||legacy('theme')||current.theme) as any,accent:(accountKey('accent')||legacy('accent')||current.accent) as any,customAccent:accountKey('customAccent')||current.customAccent,density:(accountKey('density')||legacy('density')||current.density) as any,fontSize:(accountKey('fontSize')||current.fontSize) as any,corners:(accountKey('corners')||current.corners) as any,sidebar:(accountKey('sidebar')||current.sidebar) as any})},[session.user.email])
 const [driveQuota,setDriveQuota]=useState<DriveStorageQuota|null>(()=>{try{return JSON.parse(localStorage.getItem(`docvault:drive-quota:${session.user.email??''}`)||'null')}catch{return null}})
 const [quotaLoading,setQuotaLoading]=useState(false)
 const [storageSummary,setStorageSummary]=useState<{bytes:number;count:number;scannedAt?:string}|null>(()=>{try{return JSON.parse(localStorage.getItem(`docvault:storage-summary:${session.user.email??''}`)||'null')}catch{return null}})
 useEffect(()=>{const refresh=()=>{try{setStorageSummary(JSON.parse(localStorage.getItem(`docvault:storage-summary:${session.user.email??''}`)||'null'))}catch{setStorageSummary(null)}};window.addEventListener('docvault:storage-updated',refresh);window.addEventListener('storage',refresh);return()=>{window.removeEventListener('docvault:storage-updated',refresh);window.removeEventListener('storage',refresh)}},[session.user.email])
 const refreshQuota=useCallback(async()=>{setQuotaLoading(true);try{const result=await getDriveStorageQuota();setDriveQuota(result);localStorage.setItem(`docvault:drive-quota:${session.user.email??''}`,JSON.stringify(result))}catch(error){console.warn('Could not load Google Drive storage quota',error)}finally{setQuotaLoading(false)}},[session.user.email])
 useEffect(()=>{void refreshQuota()},[refreshQuota])
 const quotaPercent=driveQuota?.storageQuota?.limit&&Number(driveQuota.storageQuota.limit)>0?`${Math.min(100,Number(driveQuota.storageQuota.usage||0)/Number(driveQuota.storageQuota.limit)*100)}%`:'0%'
 const formatStorage=(bytes:number)=>{if(!bytes)return '0 B';const units=['B','KB','MB','GB','TB'];let value=bytes,index=0;while(value>=1024&&index<units.length-1){value/=1024;index++}return `${value.toFixed(index>=3?1:0)} ${units[index]}`} 
 const nav=(key:typeof page,label:string,icon:string)=> <button className={`workspace-nav ${page===key?'selected':''}`} onClick={()=>setPage(key)}><img className="workspace-nav-icon" src={`/sidebar-icons/${icon}.svg`} alt="" aria-hidden="true"/>{label}</button>
 const mobileMenuItems:{key:typeof page;label:string;icon:string}[]=[{key:'pinned',label:'Pinned',icon:'pinned'},{key:'shared',label:'Shared with me',icon:'shared'},{key:'trash',label:'Trash',icon:'trash'},{key:'hidden',label:'Hidden vault',icon:'hidden'},{key:'secure',label:'Secure Vault',icon:'secure-vault'},{key:'storage',label:'Storage Analyzer',icon:'storage'},{key:'organizer',label:'Smart Organizer',icon:'organizer'},{key:'requests',label:'File Requests',icon:'requests'},{key:'approvals',label:'Document Approvals',icon:'requests'},{key:'ai',label:'Doc Vault AI',icon:'ai'},{key:'templates',label:'Online Templates',icon:'templates'},{key:'settings',label:'Settings',icon:'settings'}]
 const pageTitle=page==='dashboard'?'Dashboard':page==='files'?'My files':page==='shared'?'Shared with me':page==='hidden'?'Hidden vault':page==='storage'?'Storage Analyzer':page==='organizer'?'Smart File Organizer':page==='requests'?'File Requests':page==='approvals'?'Document Approvals':page==='ai'?'Doc Vault AI':page==='secure'?'Secure Vault':page==='templates'?'Online Templates':page.charAt(0).toUpperCase()+page.slice(1)
 return <div className="workspace"><aside className="workspace-sidebar"><div className="brand"><img className="workspace-brand-icon" src="/brand/doc-vault-mark.svg" alt="" aria-hidden="true"/><span>Doc<span className="brand-accent">Vault</span></span></div>{nav('dashboard','Dashboard','dashboard')}<p className="workspace-label">YOUR DRIVE</p>{nav('files','My files','files')}{nav('recent','Recent','recent')}{nav('favorites','Favorites','favorites')}{nav('pinned','Pinned','pinned')}<p className="workspace-label">ORGANIZE</p>{nav('shared','Shared with me','shared')}{nav('trash','Trash','trash')}{nav('hidden','Hidden vault','hidden')}{nav('secure','Secure Vault','secure-vault')}{nav('storage','Storage','storage')}{nav('organizer','Smart Organizer','organizer')}{nav('requests','File Requests','requests')}{nav('approvals','Approvals','requests')}{nav('ai','Doc Vault AI','ai')}{nav('templates','Online Templates','templates')}<div className="workspace-storage-card" style={{margin:"14px 12px",padding:13,border:"1px solid rgba(148,163,184,.22)",borderRadius:12,background:"rgba(255,255,255,.04)"}}><div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,fontSize:12}}><span style={{display:"flex",alignItems:"center",gap:7}}><img src="/sidebar-icons/storage.svg" width="17" height="17" alt="" aria-hidden="true"/> Google storage</span><button type="button" onClick={()=>void refreshQuota()} title="Refresh Google storage" style={{border:0,background:"transparent",color:"inherit",cursor:"pointer",padding:3}}><RefreshCw size={12} className={quotaLoading?'spin':''}/></button></div><strong style={{display:"block",fontSize:15,marginTop:9}}>{driveQuota?.storageQuota?.usage?formatStorage(Number(driveQuota.storageQuota.usage)):'—'} <span style={{fontSize:11,fontWeight:400,opacity:.7}}>used</span></strong><div style={{height:7,marginTop:9,borderRadius:99,background:"rgba(148,163,184,.2)",overflow:"hidden"}}><span style={{display:"block",height:"100%",borderRadius:99,background:"#8b5cf6",width:quotaPercent}}/></div><small style={{display:"block",marginTop:8,fontSize:10,opacity:.76}}>{driveQuota?.storageQuota?.limit?`${formatStorage(Number(driveQuota.storageQuota.limit))} total · ${Math.max(0,100-Number(driveQuota.storageQuota.usage||0)/Number(driveQuota.storageQuota.limit)*100).toFixed(1)}% free`:quotaLoading?'Loading Google quota…':'Storage quota unavailable'}</small><button type="button" onClick={()=>setPage('storage')} style={{marginTop:9,padding:0,border:0,background:'transparent',color:'#c4b5fd',fontSize:11,cursor:'pointer'}}>View storage details →</button></div>{nav('settings','Settings','settings')}<div className="workspace-bottom"><div className="profile-card"><div className="profile-avatar">{(session.user.email?.[0]??'D').toUpperCase()}</div><div className="profile-info"><strong>{session.user.email?.split('@')[0]??'Account'}</strong><span>{session.user.email}</span></div><button className="signout-small" onClick={onSignOut} title="Sign out">↗</button></div></div></aside><main className="workspace-main">{page!=='templates'&&<header className="workspace-header"><div className="crumb">Workspace <span>/</span> {pageTitle}</div><div className="workspace-header-right"><NotificationCenter userId={session.user.id}/><span className="drive-connected"><i/>Drive connected</span></div></header>}{credentialSaving?<section className="drive-state credential-state"><LoaderCircle className="spin" size={22}/><span>Securing Google Drive authorization…</span></section>:credentialError?<section className="drive-state credential-state"><div className="drive-feedback error"><AlertCircle size={17}/><span>{credentialError}</span></div>{reconnectError&&<div className="drive-feedback error" role="alert">{reconnectError}</div>}<button className="auth-submit" onClick={onRetryReconnect}>Reconnect Google Drive</button></section>:page==='files'?<DrivePage onReconnect={onRetryReconnect} userId={session.user.id} userEmail={session.user.email??''}/>:page==='storage'?<DrivePage onReconnect={onRetryReconnect} userId={session.user.id} userEmail={session.user.email??''} openStorageOnMount/>:page==='dashboard'?<Dashboard userEmail={session.user.email} onOpenFiles={()=>setPage('files')} onReconnect={onRetryReconnect}/>:page==='organizer'?<SmartOrganizerPage/>:page==='requests'?<FileRequestsPage/>:page==='approvals'?<ApprovalsPage userId={session.user.id}/>:page==='ai'?<DocVaultAIPage/>:page==='secure'?<SecureVaultPage userEmail={session.user.email??''} onReconnect={onRetryReconnect}/>:page==='templates'?<DocumentTemplatesPage userEmail={session.user.email??''}/>:<LibraryPage page={page} userEmail={session.user.email??''} onReconnect={onRetryReconnect}/>}</main>
  <nav className="workspace-mobile-nav" aria-label="Mobile navigation">
   <button type="button" className={page==='dashboard'?'active':''} onClick={()=>setPage('dashboard')} aria-current={page==='dashboard'?'page':undefined}><Activity size={20}/><span>Home</span></button>
   <button type="button" className={page==='files'?'active':''} onClick={()=>setPage('files')} aria-current={page==='files'?'page':undefined}><Folder size={20}/><span>Files</span></button>
   <button type="button" className={page==='recent'?'active':''} onClick={()=>setPage('recent')} aria-current={page==='recent'?'page':undefined}><Clock3 size={20}/><span>Recent</span></button>
   <button type="button" className={page==='favorites'?'active':''} onClick={()=>setPage('favorites')} aria-current={page==='favorites'?'page':undefined}><Heart size={20}/><span>Saved</span></button>
   <button type="button" className={mobileMenuOpen?'active':''} onClick={()=>setMobileMenuOpen(true)} aria-expanded={mobileMenuOpen} aria-controls="workspace-mobile-more"><MoreHorizontal size={20}/><span>More</span></button>
  </nav>
  {mobileMenuOpen&&<div className="workspace-mobile-menu-backdrop" onClick={()=>setMobileMenuOpen(false)}>
   <section id="workspace-mobile-more" className="workspace-mobile-menu" role="dialog" aria-modal="true" aria-label="All workspace options" onClick={event=>event.stopPropagation()}>
    <div className="workspace-mobile-menu-heading"><div><strong>All options</strong><small>Explore your Doc Vault workspace</small></div><button type="button" onClick={()=>setMobileMenuOpen(false)} aria-label="Close menu"><X size={20}/></button></div>
    <div className="workspace-mobile-menu-grid">
     {mobileMenuItems.map(item=><button type="button" key={item.key} className={page===item.key?'selected':''} onClick={()=>{setPage(item.key);setMobileMenuOpen(false)}}><img src={`/sidebar-icons/${item.icon}.svg`} alt="" aria-hidden="true"/><span>{item.label}</span><ChevronRight size={16}/></button>)}
    </div>
    <div className="workspace-mobile-account"><span className="profile-avatar">{(session.user.email?.[0]??'D').toUpperCase()}</span><span><strong>{session.user.email?.split('@')[0]??'Account'}</strong><small>{session.user.email}</small></span><button type="button" onClick={()=>{setMobileMenuOpen(false);onSignOut()}}>Sign out</button></div>
   </section>
  </div>}
 </div>
}
 
function DashboardIcon({name,alt='',className=''}:{name:string;alt?:string;className?:string}){return <img className={`dashboard-asset-icon ${className}`} src={`/dashboard-icons/${name}.svg`} alt={alt} aria-hidden={alt?undefined:true}/>}
function dashboardFileAsset(file:DriveFile){
 const mime=(file.mimeType||'').toLowerCase(),name=(file.name||'').toLowerCase()
 if(mime==='application/pdf'||name.endsWith('.pdf'))return '/file-icons/pdf.png'
 if(mime.includes('word')||mime.includes('document')||/\.(doc|docx|txt|rtf|odt)$/.test(name))return '/file-icons/word.png'
 if(mime.includes('spreadsheet')||/\.(xls|xlsx|csv|ods)$/.test(name))return '/file-icons/excel.png'
 if(mime.includes('presentation')||/\.(ppt|pptx|odp)$/.test(name))return '/file-icons/powerpoint.png'
 if(mime.startsWith('image/'))return '/file-image.png'
 if(mime.startsWith('video/'))return '/file-icons/google-vids.webp'
 if(mime==='application/vnd.google-apps.folder')return '/folder-color.webp'
 if(/\.(zip|rar|7z|tar|gz)$/.test(name))return '/file-icons/zip.webp'
 return '/file-icons/database.webp'
}

function Dashboard({onOpenFiles,onReconnect,userEmail}:{onOpenFiles:()=>void;onReconnect:()=>void;userEmail?:string}){
 const [items,setItems]=useState<DriveFile[]>([])
 const [loading,setLoading]=useState(true)
 const [error,setError]=useState('')
 const [query,setQuery]=useState('')
 const [lastSynced,setLastSynced]=useState<Date|null>(null)

 const load=useCallback(async()=>{
  setLoading(true)
  setError('')
  try{
   const all:DriveFile[]=[]
   const seen=new Set<string>()
   let pageToken:string|undefined
   do{
    const result=await listDriveFiles(pageToken,undefined,undefined,true)
    for(const file of result.files){
     if(file.id&&!seen.has(file.id)){
      seen.add(file.id)
      all.push(file)
     }
    }
    pageToken=result.nextPageToken
   }while(pageToken)
   all.sort((a,b)=>new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime())
   setItems(all)
   setLastSynced(new Date())
  }catch(reason){
   setError(reason instanceof Error?reason.message:'Could not synchronize your complete Google Drive inventory.')
  }finally{
   setLoading(false)
  }
 },[])

 useEffect(()=>{void load()},[load])
 useEffect(()=>{
  const onFocus=()=>{void load()}
  window.addEventListener('focus',onFocus)
  return()=>window.removeEventListener('focus',onFocus)
 },[load])

 const folders=items.filter(item=>item.mimeType==='application/vnd.google-apps.folder')
 const documents=items.filter(item=>item.mimeType!=='application/vnd.google-apps.folder')
 const latestItem=items.find(item=>item.modifiedTime)
 const latest=latestItem?.modifiedTime?new Intl.DateTimeFormat(undefined,{dateStyle:'medium'}).format(new Date(latestItem.modifiedTime)):'—'
 const filtered=documents.filter(item=>item.name.toLowerCase().includes(query.toLowerCase())).slice(0,6)
 const firstName=userEmail?.split('@')[0]?.split(/[._-]/)[0]||'there'
 const fileGroups=[
  {label:'Images',count:documents.filter(f=>f.mimeType.startsWith('image/')).length,color:'#4d8de8'},
  {label:'PDFs',count:documents.filter(f=>f.mimeType==='application/pdf'||f.name.toLowerCase().endsWith('.pdf')).length,color:'#e35b67'},
  {label:'Documents',count:documents.filter(f=>f.mimeType.includes('document')||f.mimeType.includes('word')||/\.(doc|docx|txt|rtf)$/i.test(f.name)).length,color:'#477bd7'},
  {label:'Spreadsheets',count:documents.filter(f=>f.mimeType.includes('spreadsheet')||/\.(xls|xlsx|csv)$/i.test(f.name)).length,color:'#2caa78'},
  {label:'Other',count:documents.filter(f=>!f.mimeType.startsWith('image/')&&f.mimeType!=='application/pdf'&&!f.mimeType.includes('document')&&!f.mimeType.includes('word')&&!f.mimeType.includes('spreadsheet')&&!/\.(pdf|doc|docx|txt|rtf|xls|xlsx|csv)$/i.test(f.name)).length,color:'#9b83e8'},
 ]
 const totalBytes=documents.reduce((sum,file)=>sum+Number(file.size||0),0)
 const formatDashboardBytes=(bytes:number)=>{if(!bytes)return '0 B';const units=['B','KB','MB','GB','TB'];let n=bytes,i=0;while(n>=1024&&i<units.length-1){n/=1024;i++}return `${n.toFixed(i>1?1:0)} ${units[i]}`}
 const groupTotal=fileGroups.reduce((sum,item)=>sum+item.count,0)||1
 const donutStops=fileGroups.reduce((state,item)=>{const start=state.offset;const end=start+item.count/groupTotal*100;state.parts.push(`${item.color} ${start}% ${end}%`);state.offset=end;return state},{offset:0,parts:[] as string[]})
 return <section className="dashboard dashboard-mockup">
  <div className="mockup-hero">
   <img className="mockup-brand-logo" src="/brand/doc-vault-logo.svg" alt="Doc Vault — Secure, Organize, Collaborate" />
   <div className="mockup-hero-copy">
    <span className="mockup-kicker">YOUR PERSONAL WORKSPACE</span>
    <h1>Welcome back, <em>{firstName}</em> 👋</h1>
    <p>Your personal Google Drive workspace. Manage, organize<br className="desktop-break"/> and access your files securely with Doc Vault.</p>
    <span className="mockup-drive-status"><span className="mockup-drive-mark"><DashboardIcon name="google-drive"/></span>Google Drive Connected <i/></span>
   </div>
  </div>
  {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span><button className="text-action" onClick={onReconnect}>Reconnect Google</button></div>}
  <div className="mockup-stat-grid">
   <div className="mockup-stat-card"><span className="mockup-stat-icon purple"><DashboardIcon name="total-files"/></span><div><small>Total Files</small><strong>{loading?'—':documents.length.toLocaleString()}</strong><span className="mockup-stat-note">All non-trashed Drive files</span></div></div>
   <div className="mockup-stat-card"><span className="mockup-stat-icon blue"><DashboardIcon name="total-folders"/></span><div><small>Total Folders</small><strong>{loading?'—':folders.length.toLocaleString()}</strong><span className="mockup-stat-note">All non-trashed Drive folders</span></div></div>
   <div className="mockup-stat-card"><span className="mockup-stat-icon violet"><DashboardIcon name="drive-items"/></span><div><small>Drive Items</small><strong>{loading?'—':items.length.toLocaleString()}</strong><span className="mockup-stat-note">Complete Drive inventory</span></div></div>
   <div className="mockup-stat-card"><span className="mockup-stat-icon green"><DashboardIcon name="last-modified"/></span><div><small>Last Modified</small><strong className="mockup-date">{loading?'—':latest}</strong><span className="mockup-stat-note">Latest item modification</span></div></div>
  </div>
  <div className="mockup-quick-row">
   <h2>Quick Actions</h2>
   <button className="mockup-action-primary" onClick={onOpenFiles}><DashboardIcon name="upload"/>Upload Files</button>
   <button className="mockup-action" onClick={onOpenFiles}><DashboardIcon name="browse-files"/>Browse My Files</button>
   <button className="mockup-action" onClick={()=>void load()} disabled={loading}><DashboardIcon name="sync" className={loading?'dashboard-icon-spinning':''}/>{loading?'Syncing Drive…':'Sync Full Drive'}</button>
   <button className="mockup-action" onClick={onReconnect}><DashboardIcon name="reconnect"/>Reconnect Drive</button>
  </div>
  <div className="dashboard-insight-grid">
   <section className="mockup-panel dashboard-distribution">
    <div className="mockup-panel-heading"><div><h2>File type distribution</h2><p>Understand how your Drive is organised</p></div><span className="dashboard-panel-icon"><DashboardIcon name="distribution"/></span></div>
    <div className="dashboard-distribution-body">
     <div className="dashboard-donut" style={{background:`conic-gradient(${donutStops.parts.join(',')})`}}><div><strong>{loading?'—':documents.length.toLocaleString()}</strong><small>Files</small></div></div>
     <div className="dashboard-legend">{fileGroups.map(group=><div className="dashboard-legend-row" key={group.label}><span><i style={{background:group.color}}/>{group.label}</span><strong>{loading?'—':group.count.toLocaleString()}</strong><small>{loading?'—':`${Math.round(group.count/groupTotal*100)}%`}</small></div>)}</div>
    </div>
   </section>
   <section className="mockup-panel dashboard-storage-summary">
    <div className="mockup-panel-heading"><div><h2>Drive overview</h2><p>Snapshot of your current inventory</p></div><span className="dashboard-panel-icon"><DashboardIcon name="overview"/></span></div>
    <div className="dashboard-overview-number"><strong>{loading?'—':formatDashboardBytes(totalBytes)}</strong><span>Known file sizes</span></div>
    <div className="dashboard-overview-stats"><div><span className="overview-stat-dot purple"/><strong>{loading?'—':documents.length}</strong><small>Files</small></div><div><span className="overview-stat-dot blue"/><strong>{loading?'—':folders.length}</strong><small>Folders</small></div><div><span className="overview-stat-dot green"/><strong>{loading?'—':items.length}</strong><small>Total items</small></div></div>
    <div className="dashboard-sync-note"><span className="dashboard-live-dot"/>{loading?'Synchronizing Drive inventory':lastSynced?`Last synchronized ${lastSynced.toLocaleTimeString()}`:'Waiting for Drive sync'}</div>
   </section>
  </div>
  <div className="mockup-main-grid">
   <div className="mockup-panel mockup-recent">
    <div className="mockup-panel-heading"><div><h2>Recent Files</h2><p>Latest modified files across your entire Drive</p></div><button className="mockup-view-all" onClick={onOpenFiles}>View All <ArrowUpRight size={16}/></button></div>
    <label className="mockup-search"><Search size={16}/><input value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search recent files…"/></label>
    <div className="mockup-table-head"><span>Name</span><span>Type</span><span>Modified</span><span/></div>
    {loading?<div className="mockup-empty">Synchronizing all Google Drive pages…</div>:filtered.length===0?<div className="mockup-empty">{query?'No matching files found.':'No files found in your Google Drive.'}</div>:filtered.map(item=><div className="mockup-file-row" key={item.id}>
     <span className="mockup-file-icon"><img src={dashboardFileAsset(item)} alt=""/></span>
     <strong title={item.name}>{item.name}</strong>
     <small>{item.mimeType?.includes('pdf')?'PDF':item.mimeType?.includes('spreadsheet')?'Spreadsheet':item.mimeType?.includes('presentation')?'Presentation':'File'}</small>
     <span className="mockup-modified">{item.modifiedTime?new Intl.DateTimeFormat(undefined,{day:'numeric',month:'short',year:'numeric'}).format(new Date(item.modifiedTime)):'—'}</span>
     {item.webViewLink?<a className="mockup-open-link" href={item.webViewLink} target="_blank" rel="noreferrer" aria-label={`Open ${item.name} in Google Drive`}><ArrowUpRight size={16}/></a>:<span/>}
    </div>)}
   </div>
   <div className="mockup-panel mockup-folders">
    <div className="mockup-panel-heading"><div><h2>Your Folders</h2><p>Folders across your entire Drive</p></div><button className="mockup-view-all" onClick={onOpenFiles}>View All <ArrowUpRight size={16}/></button></div>
    {loading?<div className="mockup-empty">Loading all folders…</div>:folders.length===0?<div className="mockup-empty">No folders found in your Google Drive.</div>:<div className="mockup-folder-grid">{folders.slice(0,4).map(folder=><button className="mockup-folder-card" key={folder.id} onClick={onOpenFiles}><img className="dashboard-folder-asset" src="/folder-color.webp" alt=""/><strong>{folder.name}</strong><small>Open in My Files</small><span className="mockup-folder-dots">···</span></button>)}</div>}
   </div>
  </div>
  <div className="mockup-footer"><DashboardIcon name="google-drive"/><span>{loading?'Synchronizing your complete Google Drive inventory…':`All ${items.length.toLocaleString()} Drive items synchronized.`} {lastSynced?`Last sync: ${lastSynced.toLocaleTimeString()}`:''}</span><button onClick={()=>void load()} disabled={loading}><RefreshCw size={14} className={loading?'spin':''}/> Sync</button></div>
 </section>
}
export default function App(){
 const shareMatch=window.location.pathname.match(/^\/share\/([a-f0-9]{64})$/i)
 if(shareMatch)return <PublicSharePage token={shareMatch[1]}/>
 const requestMatch=window.location.pathname.match(/^\/request\/([a-f0-9-]+)$/i)
 if(requestMatch)return <PublicFileUpload token={requestMatch[1]}/>
 const [session,setSession]=useState<Session|null>(null); const [ready,setReady]=useState(false)
 const [startupError,setStartupError]=useState('')
 const [credentialSaving,setCredentialSaving]=useState(false); const [credentialError,setCredentialError]=useState('')
 const [reconnectError,setReconnectError]=useState('')
 useEffect(()=>{
  if(!supabase){setReady(true);return}
  let active=true
  let authEventReceived=false
  const {data}=supabase.auth.onAuthStateChange((_event,next)=>{
   authEventReceived=true
   if(active)setSession(next)
   const refreshToken=consumeGoogleRefreshToken()
   if(refreshToken&&active){
    setCredentialSaving(true)
    setCredentialError('')
    window.setTimeout(()=>{
     if(!active)return
     void saveGoogleRefreshToken(refreshToken)
      .then(()=>{if(active)setCredentialError('')})
      .catch((error:unknown)=>{if(active)setCredentialError(error instanceof Error?error.message:'Could not save Google Drive authorization.')})
      .finally(()=>{if(active)setCredentialSaving(false)})
    },0)
   }
  })
  void supabase.auth.getSession()
   .then(({data:sessionData,error})=>{
    if(!active)return
    if(error)setStartupError(error.message)
    if(!authEventReceived)setSession(sessionData.session)
   })
   .catch((error:unknown)=>{
    if(active)setStartupError(error instanceof Error?error.message:'Could not restore your sign-in session.')
   })
   .finally(()=>{if(active)setReady(true)})
  return()=>{active=false;data.subscription.unsubscribe()}
 },[])
 if(!ready)return <main className="auth-page" role="status" aria-live="polite"><LoaderCircle className="spin"/><span>Restoring your secure session…</span></main>
 if(!isSupabaseConfigured||!supabase)return <main className="auth-page"><div className="auth-card"><h1>Supabase setup needed</h1><p>Check the project URL and public key in your deployment environment variables.</p></div></main>
 if(startupError&&!session)return <main className="auth-page"><div className="auth-card"><div className="auth-message" role="alert"><AlertCircle size={16}/>{startupError}</div><button className="auth-submit" onClick={()=>window.location.reload()}>Retry session check</button></div></main>
 const reconnect=async()=>{setReconnectError('');const {error}=await supabase!.auth.signInWithOAuth({provider:'google',options:{redirectTo:window.location.origin,scopes:'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/drive.metadata.readonly',queryParams:{access_type:'offline',prompt:'consent'}}});if(error){setReconnectError('Could not start Google sign-in. Check your connection and try again.');throw error}}
 return session?<><Vault session={session} onSignOut={()=>void supabase!.auth.signOut()} onReconnect={reconnect} credentialSaving={credentialSaving} credentialError={credentialError} reconnectError={reconnectError} onRetryReconnect={()=>void reconnect().catch(()=>undefined)}/><PWAInstallPrompt/></>:<Auth/>
}

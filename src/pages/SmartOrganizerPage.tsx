import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, Check, CheckCircle2, FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, Folder, FolderPlus, LoaderCircle, RefreshCw, Sparkles, WandSparkles, X } from 'lucide-react'
import { createDriveFolder, listDriveFiles, performDriveAction } from '../services/googleDrive'
import type { DriveFile } from '../services/googleDrive'

type Category = { key: string; label: string; folder: string; description: string; files: DriveFile[]; icon: typeof FileText }
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const rules: Array<{ key: string; label: string; folder: string; description: string; icon: typeof FileText; test: (f: DriveFile) => boolean }> = [
  { key: 'pdf-docs', label: 'PDFs & documents', folder: 'Documents', description: 'PDFs, Word files and text documents', icon: FileText, test: f => f.mimeType === 'application/pdf' || f.mimeType.includes('word') || f.mimeType.includes('document') || /\.(pdf|doc|docx|txt|rtf|odt)$/i.test(f.name) },
  { key: 'sheets', label: 'Spreadsheets', folder: 'Spreadsheets', description: 'Excel, CSV and Google Sheets files', icon: FileSpreadsheet, test: f => f.mimeType.includes('spreadsheet') || /\.(xls|xlsx|csv|ods)$/i.test(f.name) },
  { key: 'presentations', label: 'Presentations', folder: 'Presentations', description: 'PowerPoint and Google Slides files', icon: FileText, test: f => f.mimeType.includes('presentation') || /\.(ppt|pptx|odp)$/i.test(f.name) },
  { key: 'images', label: 'Images', folder: 'Images', description: 'Photos, screenshots and graphics', icon: FileImage, test: f => f.mimeType.startsWith('image/') || /\.(jpg|jpeg|png|gif|webp|svg|bmp|tif|tiff|heic)$/i.test(f.name) },
  { key: 'videos', label: 'Videos', folder: 'Videos', description: 'Video and movie files', icon: FileVideo, test: f => f.mimeType.startsWith('video/') || /\.(mp4|mov|avi|mkv|webm|m4v)$/i.test(f.name) },
  { key: 'audio', label: 'Audio', folder: 'Audio', description: 'Music, voice recordings and sound files', icon: FileAudio, test: f => f.mimeType.startsWith('audio/') || /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(f.name) },
  { key: 'archives', label: 'Archives', folder: 'Archives', description: 'ZIP, RAR, 7z and compressed files', icon: Archive, test: f => /\.(zip|rar|7z|tar|gz)$/i.test(f.name) },
]
function bytes(value?: string) { const n = Number(value || 0); if (!n) return '—'; const units = ['B','KB','MB','GB','TB']; let v=n,i=0; while(v>=1024&&i<units.length-1){v/=1024;i++} return `${v.toFixed(i>=2?1:0)} ${units[i]}` }
function date(value?: string) { if (!value) return '—'; const d=new Date(value); return Number.isNaN(d.getTime())?'—':d.toLocaleDateString() }
function classify(file: DriveFile) { return rules.find(rule => rule.test(file)) }

export default function SmartOrganizerPage() {
  const [files,setFiles]=useState<DriveFile[]>([])
  const [rootFolders,setRootFolders]=useState<DriveFile[]>([])
  const [selected,setSelected]=useState<string[]>([])
  const [loading,setLoading]=useState(true)
  const [scanning,setScanning]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [query,setQuery]=useState('')
  const [filter,setFilter]=useState('all')
  const [createdFolders,setCreatedFolders]=useState<Record<string,string>>({})
  const [expandedGroups,setExpandedGroups]=useState<string[]>([])
  const scanRequestRef=useRef(0)

  const scan=useCallback(async()=>{
    const requestId=++scanRequestRef.current
    setLoading(true);setScanning(true);setError('');setNotice('');setSelected([])
    try {
      const all:DriveFile[]=[]; const seen=new Set<string>(); let token:string|undefined; let pages=0
      do {
        const result=await listDriveFiles(token,undefined,undefined,true)
        if(requestId!==scanRequestRef.current)return
        for(const file of result.files){if(file.id&&!seen.has(file.id)&&file.mimeType!==FOLDER_MIME&&!file.trashed&&file.owners?.some(owner=>owner.me===true)){seen.add(file.id);all.push(file)}}
        token=result.nextPageToken; pages++
        if(pages>=100) break
      } while(token)
      const root=await listDriveFiles(undefined,undefined,undefined,false)
      if(requestId!==scanRequestRef.current)return
      setFiles(all);setRootFolders(root.files.filter(f=>f.mimeType===FOLDER_MIME))
      if(token) setNotice(`Scan reached the 100-page safety limit. ${all.length.toLocaleString()} files analyzed; run another scan after narrowing your Drive.`)
      else setNotice(`Scan complete · ${all.length.toLocaleString()} files analyzed.`)
    } catch(e) { if(requestId===scanRequestRef.current)setError(e instanceof Error?e.message:'Could not scan Google Drive. Please try again.') }
    finally {if(requestId===scanRequestRef.current){setLoading(false);setScanning(false)}}
  },[])
  useEffect(()=>{
    void scan()
    return ()=>{scanRequestRef.current+=1}
  },[scan])

  const categories:Category[]=useMemo(()=>rules.map(rule=>({key:rule.key,label:rule.label,folder:rule.folder,description:rule.description,icon:rule.icon,files:files.filter(f=>classify(f)?.key===rule.key)})).filter(group=>group.files.length>0),[files])
  const suggestions=useMemo(()=>categories.flatMap(group=>group.files.map(file=>({file,group}))).filter(item=>{
    const q=query.trim().toLowerCase(); const matches=!q||item.file.name.toLowerCase().includes(q)||item.group.label.toLowerCase().includes(q)
    const matchesFilter=filter==='all'||item.group.key===filter
    return matches&&matchesFilter
  }),[categories,query,filter])
  const selectedCount=selected.length
  const selectedSize=files.filter(f=>selected.includes(f.id)).reduce((sum,f)=>sum+Number(f.size||0),0)
  const toggle=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
  const selectGroup=(group:Category)=>{const ids=group.files.map(f=>f.id);setSelected(current=>ids.every(id=>current.includes(id))?current.filter(id=>!ids.includes(id)):[...new Set([...current,...ids])])}

  async function organizeSelected(){
    if(!selected.length)return
    setBusy(true);setError('');setNotice('')
    let moved=0;let failed=0
    const selectedFiles=files.filter(f=>selected.includes(f.id))
    try {
      const folderIds={...createdFolders}
      for(const file of selectedFiles){
        const group=classify(file);if(!group){failed++;continue}
        let folderId=folderIds[group.key]
        if(!folderId){
          const existing=rootFolders.find(folder=>folder.name.toLowerCase()===group.folder.toLowerCase())
          if(existing) folderId=existing.id
          else {const created=await createDriveFolder(group.folder);folderId=created.folder.id}
          folderIds[group.key]=folderId
        }
        if(file.parents?.includes(folderId)){continue}
        await performDriveAction('move',file.id,{destinationFolderId:folderId})
        moved++
      }
      setCreatedFolders(folderIds);setSelected([])
      setNotice(`${moved} file${moved===1?'':'s'} organized${failed?`; ${failed} could not be categorized`:''}. Refreshing your Drive inventory…`)
      await scan()
    } catch(e) { setError(e instanceof Error?e.message:'Some files could not be moved. Check Drive permissions and try again.'); if(moved) setNotice(`${moved} file${moved===1?'':'s'} moved before the error. You can safely rescan.`) }
    finally {setBusy(false)}
  }

  return <div style={{height:'100%',minHeight:0,overflowY:'auto',padding:'24px 28px',color:'var(--text-primary,#1e293b)'}}>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:16,flexWrap:'wrap',marginBottom:22}}>
      <div style={{display:'flex',alignItems:'center',gap:12}}><div style={{width:42,height:42,borderRadius:13,display:'grid',placeItems:'center',background:'linear-gradient(135deg,#7c3aed,#a78bfa)',color:'#fff'}}><WandSparkles size={21}/></div><div><h1 style={{fontSize:21,margin:0,fontWeight:750}}>Smart File Organizer</h1><p style={{fontSize:12,margin:'5px 0 0',color:'#64748b'}}>Review intelligent folder suggestions before moving anything.</p></div></div>
      <button type="button" onClick={()=>void scan()} disabled={scanning||busy} style={{height:40,padding:'0 15px',borderRadius:10,border:'1px solid #ddd6fe',background:'#fff',color:'#6d28d9',fontWeight:650,display:'inline-flex',alignItems:'center',gap:8,cursor:'pointer'}}>{scanning?<LoaderCircle className="spin" size={16}/>:<RefreshCw size={16}/>} {scanning?'Scanning…':'Rescan Drive'}</button>
    </div>

    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:13,marginBottom:20}}>
      {[{label:'Files analyzed',value:files.length.toLocaleString()},{label:'Suggested categories',value:categories.length.toString()},{label:'Ready to organize',value:suggestions.length.toLocaleString()},{label:'Selected size',value:bytes(String(selectedSize))}].map(card=><div key={card.label} style={{padding:'17px 18px',border:'1px solid #e2e8f0',borderRadius:13,background:'#fff'}}><div style={{fontSize:12,color:'#64748b'}}>{card.label}</div><strong style={{display:'block',fontSize:24,marginTop:7}}>{loading?'—':card.value}</strong></div>)}
    </div>

    <div style={{padding:16,border:'1px solid #ddd6fe',background:'#faf8ff',borderRadius:13,marginBottom:18,display:'flex',gap:12,alignItems:'flex-start'}}><Sparkles size={19} color="#7c3aed"/><div><strong style={{fontSize:13}}>How suggestions work</strong><p style={{fontSize:12,color:'#64748b',margin:'5px 0 0',lineHeight:1.55}}>Files are categorized using their file type, extension and name metadata. Nothing moves automatically. Select the files you want, review the destination folder, then choose Organize selected.</p></div></div>

    {error&&<div role="alert" style={{padding:12,background:'#fff1f2',color:'#be123c',borderRadius:10,marginBottom:14,fontSize:13}}>{error}</div>}
    {notice&&<div role="status" style={{padding:12,background:'#f0fdf4',color:'#166534',borderRadius:10,marginBottom:14,fontSize:13}}>{notice}</div>}

    <div style={{display:'flex',gap:10,alignItems:'center',flexWrap:'wrap',marginBottom:14}}>
      <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search suggested files…" style={{height:40,minWidth:220,flex:'1 1 260px',padding:'0 13px',border:'1px solid #e2e8f0',borderRadius:10,outlineColor:'#8b5cf6',background:'#fff'}}/>
      <select value={filter} onChange={e=>setFilter(e.target.value)} style={{height:40,padding:'0 12px',border:'1px solid #e2e8f0',borderRadius:10,background:'#fff',color:'#334155'}}><option value="all">All categories</option>{categories.map(g=><option key={g.key} value={g.key}>{g.label}</option>)}</select>
      <button type="button" onClick={()=>setSelected(suggestions.map(x=>x.file.id))} disabled={!suggestions.length||loading} style={{height:40,padding:'0 12px',border:'1px solid #e2e8f0',borderRadius:10,background:'#fff',cursor:'pointer'}}>Select visible</button>
      <button type="button" onClick={()=>setSelected([])} disabled={!selected.length} style={{height:40,padding:'0 12px',border:'1px solid #e2e8f0',borderRadius:10,background:'#fff',cursor:'pointer'}}>Clear</button>
    </div>

    {selectedCount>0&&<div style={{position:'sticky',top:0,zIndex:3,display:'flex',alignItems:'center',justifyContent:'space-between',gap:12,flexWrap:'wrap',padding:12,marginBottom:14,borderRadius:12,background:'#1e1b4b',color:'#fff',boxShadow:'0 8px 24px rgba(30,27,75,.16)'}}><span style={{fontSize:13,fontWeight:600}}>{selectedCount} selected · {bytes(String(selectedSize))}</span><button type="button" onClick={()=>void organizeSelected()} disabled={busy} style={{height:38,padding:'0 15px',border:0,borderRadius:9,background:'#8b5cf6',color:'#fff',fontWeight:700,display:'inline-flex',alignItems:'center',gap:8,cursor:'pointer'}}>{busy?<LoaderCircle className="spin" size={16}/>:<FolderPlus size={16}/>} {busy?'Organizing…':'Organize selected'}</button></div>}

    {loading?<div style={{padding:50,textAlign:'center',color:'#64748b'}}><LoaderCircle className="spin" size={25}/><p>Scanning your Google Drive…</p></div>:!suggestions.length?<div style={{padding:48,textAlign:'center',border:'1px dashed #cbd5e1',borderRadius:14,color:'#64748b',background:'#fff'}}><Folder size={30}/><h3 style={{color:'#334155'}}>No suggestions found</h3><p style={{fontSize:13}}>Try another filter or rescan your Drive.</p></div>:<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(320px,1fr))',gap:14}}>
      {categories.filter(group=>filter==='all'||group.key===filter).map(group=>{
        const visible=group.files.filter(file=>!query||file.name.toLowerCase().includes(query.toLowerCase())||group.label.toLowerCase().includes(query.toLowerCase()))
        if(!visible.length)return null
        const Icon=group.icon;const allSelected=group.files.every(file=>selected.includes(file.id))
        return <section key={group.key} style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:14,overflow:'hidden'}}><header style={{padding:'14px 15px',borderBottom:'1px solid #f1f5f9',display:'flex',alignItems:'center',justifyContent:'space-between',gap:10}}><div style={{display:'flex',alignItems:'center',gap:10}}><div style={{width:36,height:36,borderRadius:10,background:'#f5f3ff',color:'#7c3aed',display:'grid',placeItems:'center'}}><Icon size={18}/></div><div><strong style={{fontSize:13}}>{group.label}</strong><div style={{fontSize:11,color:'#64748b',marginTop:3}}>Move to <b>{group.folder}</b> · {group.files.length} files</div></div></div><button type="button" onClick={()=>selectGroup(group)} style={{border:'1px solid #ddd6fe',background:'#faf5ff',color:'#6d28d9',borderRadius:8,padding:'6px 9px',fontSize:11,cursor:'pointer'}}>{allSelected?'Deselect':'Select group'}</button></header><div style={{maxHeight:expandedGroups.includes(group.key)?360:260,overflowY:'auto'}}>{visible.slice(0,expandedGroups.includes(group.key)?visible.length:5).map(file=><label key={file.id} style={{display:'flex',alignItems:'center',gap:10,padding:'10px 14px',borderBottom:'1px solid #f8fafc',cursor:'pointer'}}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggle(file.id)}/><div style={{color:'#64748b',flexShrink:0}}><Icon size={17}/></div><div style={{minWidth:0,flex:1}}><div title={file.name} style={{fontSize:12,fontWeight:600,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{file.name}</div><div style={{fontSize:10,color:'#94a3b8',marginTop:3}}>{bytes(file.size)} · Modified {date(file.modifiedTime)}</div></div>{rootFolders.some(f=>f.name.toLowerCase()===group.folder.toLowerCase())?<span title="Destination folder already exists" style={{fontSize:9,color:'#059669'}}>Folder exists</span>:null}</label>)}{visible.length>5&&<div style={{padding:'9px 12px',borderTop:'1px solid #f1f5f9',display:'flex',justifyContent:'center',background:'#fafafa'}}><button type="button" onClick={()=>setExpandedGroups(current=>current.includes(group.key)?current.filter(key=>key!==group.key):[...current,group.key])} style={{border:0,background:'transparent',color:'#6d28d9',fontSize:11,fontWeight:700,cursor:'pointer',padding:'4px 8px'}}>{expandedGroups.includes(group.key)?'Show less':`Show all ${visible.length} files`}</button></div>}</div></section>
      })}
    </div>}
    <p style={{fontSize:11,color:'#94a3b8',marginTop:18,lineHeight:1.5}}>Safety: this tool only suggests categories. Moving a file changes its Google Drive parent folder; it does not delete the file. Shared files may not be movable if you do not have sufficient permissions. You can use Activity History to review successful moves.</p>
  </div>
}

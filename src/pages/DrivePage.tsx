import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, MouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, CheckCircle2, ChevronRight, ExternalLink, File as FileIcon, Folder, FolderPlus, LoaderCircle, RefreshCw, UploadCloud, Search, MoreVertical, Eye, Download, Pencil, Copy, Share2, FolderInput, Info, Trash2, Activity, Clock3, Grid2X2, List, FileImage, FileVideo, FileSpreadsheet, FileText, FileAudio, FileArchive, Presentation, X, Pause, Play, Heart, Pin, EyeOff, Download as DownloadIcon, Trash as TrashIcon, HardDrive, PieChart, BarChart3, CopyCheck, ShieldCheck, Tags } from 'lucide-react'
import { createDriveFolder, listDriveFiles, listDriveActivity, uploadDriveFile, performDriveAction, getDriveImagePreview, listDriveRevisions, downloadDriveRevision, restoreDriveRevision, getDriveStorageQuota, scanDriveDuplicates, downloadDriveFile, createSecureShareLink, listSecureShareLinks, revokeSecureShareLink } from '../services/googleDrive'
import type { DriveFile, DriveActivity, DriveRevision, DriveDuplicateFile } from '../services/googleDrive'
import { DriveDownloadError } from '../services/googleDrive'
import { supabase } from '../services/supabase'
import { createFileTag, deleteFileTag, listFileTags, listFileTagAssignments, setFilesForTag, updateFileTag } from '../services/fileTags'
import type { FileTag, FileTagMap } from '../services/fileTags'

import '../files-page.css'

interface DrivePageProps { onReconnect: () => void; userId: string; userEmail?: string; openStorageOnMount?: boolean }
type UploadJob = { id: string; name: string; size: number; percent: number; uploadedBytes: number; speed: number; status: 'queued'|'uploading'|'paused'|'done'|'cancelled'|'error'; message?: string }
type SecureShareDialogState = { file: DriveFile; mode: 'create'|'manage'; password: string; expiresInDays: number; allowDownload: boolean; maxDownloads: number; links: Awaited<ReturnType<typeof listSecureShareLinks>>['links']; loading: boolean; busy: boolean; createdUrl?: string }
const FOLDER_MIME='application/vnd.google-apps.folder'
const secureVaultFoldersKey=(email:string)=>`docvault:secure-vault:${email}`
const secureVaultPinKey=(email:string)=>`docvault:secure-vault-pin:${email}`
async function verifySecureVaultPin(value:string,stored:string):Promise<boolean>{const [saltHex,expected]=stored.split(':');if(!saltHex||!expected)return false;const salt=new Uint8Array(saltHex.match(/.{2}/g)?.map(byte=>parseInt(byte,16))||[]);const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(value),'PBKDF2',false,['deriveBits']);const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:210000,hash:'SHA-256'},key,256);return Array.from(new Uint8Array(bits)).map(v=>v.toString(16).padStart(2,'0')).join('')===expected}
function formatBytes(size?: string): string { if(!size)return '—';const value=Number(size);if(!Number.isFinite(value))return '—';if(value<1024)return `${value} B`;const units=['KB','MB','GB','TB'];let amount=value/1024;let unit=0;while(amount>=1024&&unit<units.length-1){amount/=1024;unit++}return `${amount.toFixed(amount<10?1:0)} ${units[unit]}` }
function formatDate(value?:string):string{if(!value)return '—';const date=new Date(value);return Number.isNaN(date.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium'}).format(date)}
function formatDateTime(value?:string):string{if(!value)return '—';const date=new Date(value);return Number.isNaN(date.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(date)}
function readableMimeType(mime?:string,name=''):string{
 if(!mime)return name.split('.').pop()?.toUpperCase()||'Unknown file'
 const known:Record<string,string>={'application/pdf':'PDF document','application/zip':'ZIP archive','application/vnd.google-apps.folder':'Google Drive folder','application/vnd.google-apps.document':'Google Docs document','application/vnd.google-apps.spreadsheet':'Google Sheets spreadsheet','application/vnd.google-apps.presentation':'Google Slides presentation','text/plain':'Text document','text/csv':'CSV spreadsheet'}
 if(known[mime])return known[mime]
 if(mime.startsWith('image/'))return `${mime.slice(6).toUpperCase()} image`
 if(mime.startsWith('video/'))return `${mime.slice(6).toUpperCase()} video`
 if(mime.startsWith('audio/'))return `${mime.slice(6).toUpperCase()} audio`
 return mime.split('/').pop()?.replace(/[.+_-]/g,' ').toUpperCase()||'File'
}
function ownerLabel(value:unknown):string{
 if(Array.isArray(value)){const first=value[0] as {displayName?:string;emailAddress?:string}|undefined;if(!first)return 'You';return [first.displayName,first.emailAddress].filter(Boolean).join(' · ')||'Drive owner'}
 if(value&&typeof value==='object'){const item=value as {displayName?:string;emailAddress?:string};return [item.displayName,item.emailAddress].filter(Boolean).join(' · ')||'Drive owner'}
 return typeof value==='string'?value:'—'
}

function readableError(error:unknown):string{return error instanceof Error?error.message:'Something went wrong while contacting Google Drive.'}

/** Shared, content-sized header for Drive action dialogs. Inline layout rules
 * deliberately protect wrapped descriptions from fixed-height/global header styles. */
function DriveModalHeader({icon,title,description,titleId,onClose}:{icon:ReactNode;title:string;description?:string;titleId:string;onClose:()=>void}){
 return <header className="dv-modal-header dv-modal-header-v2" style={{display:'flex',alignItems:'flex-start',height:'auto',minHeight:0,flex:'0 0 auto',boxSizing:'border-box',gap:13,padding:'22px 23px 17px'}}>
  <div className="dv-modal-symbol dv-modal-symbol-v2" style={{flex:'0 0 42px'}}>{icon}</div>
  <div style={{display:'flex',flex:'1 1 0%',flexDirection:'column',gap:0,minWidth:0,width:0,overflow:'visible'}}>
   <h2 id={titleId} style={{margin:'2px 0 5px',lineHeight:1.3,whiteSpace:'normal',overflowWrap:'anywhere'}}>{title}</h2>
   {description&&<p style={{margin:0,lineHeight:1.55,whiteSpace:'normal',overflowWrap:'anywhere'}}>{description}</p>}
  </div>
  <button type="button" className="dv-modal-close" onClick={onClose} aria-label="Close" style={{flex:'0 0 32px',alignSelf:'flex-start',marginLeft:'auto'}}><X size={18}/></button>
 </header>
}
function fileKind(file:DriveFile):'image'|'pdf'|'video'|'sheet'|'doc'|'slides'|'audio'|'archive'|'folder'|'other'{
 const mime=(file.mimeType||'').toLowerCase(),name=(file.name||'').toLowerCase(),ext=name.includes('.')?name.split('.').pop()||'':''
 if(mime===FOLDER_MIME)return 'folder'
 if(mime==='application/vnd.google-apps.spreadsheet'||mime.includes('spreadsheet')||['xls','xlsx','csv','ods'].includes(ext))return 'sheet'
 if(mime==='application/vnd.google-apps.presentation'||mime.includes('presentation')||['ppt','pptx','odp'].includes(ext))return 'slides'
 if(mime==='application/vnd.google-apps.document'||mime.includes('word')||mime.includes('document')||['doc','docx','odt','txt','rtf','md'].includes(ext))return 'doc'
 if(mime==='application/pdf'||['pdf','oxps','xps'].includes(ext)||mime.includes('oxps')||mime.includes('xps'))return 'pdf'
 if(mime.startsWith('image/')||['png','jpg','jpeg','webp','gif','svg','bmp','tif','tiff','heic','avif'].includes(ext))return 'image'
 if(mime.startsWith('video/')||['mp4','mov','avi','mkv','webm','m4v','mpeg','mpg'].includes(ext))return 'video'
 if(mime.startsWith('audio/')||['mp3','wav','aac','flac','ogg','m4a','wma'].includes(ext))return 'audio'
 if(['zip','rar','7z','tar','gz','bz2','xz'].includes(ext)||mime.includes('zip')||mime.includes('compressed'))return 'archive'
 return 'other'
}
function fileIconAsset(file:DriveFile):string|undefined{
 const mime=(file.mimeType||'').toLowerCase(),name=(file.name||'').toLowerCase(),ext=name.includes('.')?name.split('.').pop()||'':''
 // Google Workspace MIME types are authoritative: native files commonly have no extension.
 if(mime===FOLDER_MIME)return '/folder-color.webp'
 if(mime==='application/vnd.google-apps.form'||mime.includes('google-apps.form'))return '/file-icons/google-forms.webp'
 if(mime==='application/vnd.google-apps.vid'||mime.includes('google-apps.vid'))return '/file-icons/google-vids.webp'
 if(['oxps','xps'].includes(ext)||mime.includes('oxps')||mime.includes('xps'))return '/file-icons/oxps.webp'
 if(mime==='application/pdf'||ext==='pdf')return '/file-icons/pdf.png'
 if(mime==='application/vnd.google-apps.document')return undefined
 if(mime==='application/vnd.google-apps.spreadsheet')return undefined
 if(mime==='application/vnd.google-apps.presentation')return undefined
 if(['doc','docx'].includes(ext)||mime.includes('wordprocessingml')||mime.includes('msword'))return '/file-icons/word.png'
 if(['xls','xlsx'].includes(ext)||mime.includes('spreadsheetml')||mime.includes('ms-excel'))return '/file-icons/excel.png'
 if(['ppt','pptx'].includes(ext)||mime.includes('presentationml')||mime.includes('powerpoint'))return '/file-icons/powerpoint.png'
 if(['zip'].includes(ext)||mime==='application/zip'||mime==='application/x-zip-compressed')return '/file-icons/zip.webp'
 if(['html','htm'].includes(ext)||mime==='text/html')return '/file-icons/html.webp'
 if(ext==='css'||mime==='text/css')return '/file-icons/css.webp'
 if(['db','sqlite','sqlite3'].includes(ext))return '/file-icons/database.webp'
 if(['svg','ai','eps'].includes(ext))return ext==='ai'?'/file-icons/inkscape.png':undefined
 return undefined
}
function FileTypeIcon({file,size=20}:{file:DriveFile;size?:number}){
 const kind=fileKind(file),asset=fileIconAsset(file),style={width:size,height:size,objectFit:'contain' as const,display:'block' as const,flexShrink:0}
 if(asset)return <span style={{width:size,height:size,display:'inline-flex',alignItems:'center',justifyContent:'center',flexShrink:0,position:'relative'}}><img src={asset} alt="" aria-hidden="true" style={{...style,position:'absolute',inset:0}} onError={e=>{e.currentTarget.style.display='none';const fallback=e.currentTarget.nextElementSibling as HTMLElement|null;if(fallback)fallback.style.display='inline-flex'}}/><span aria-hidden="true" style={{display:'none',alignItems:'center',justifyContent:'center'}}><FileText size={size} strokeWidth={1.8}/></span></span>
 const iconProps={size,strokeWidth:1.8}
 if(kind==='folder')return <img src="/folder-color.webp" alt="" aria-hidden="true" style={style} onError={e=>{e.currentTarget.style.display='none'}}/>
 if(kind==='image')return <FileImage {...iconProps}/>
 if(kind==='pdf')return <FileText {...iconProps}/>
 if(kind==='video')return <FileVideo {...iconProps}/>
 if(kind==='sheet')return <FileSpreadsheet {...iconProps}/>
 if(kind==='slides')return <Presentation {...iconProps}/>
 if(kind==='audio')return <FileAudio {...iconProps}/>
 if(kind==='archive')return <FileArchive {...iconProps}/>
 if(kind==='doc')return <FileText {...iconProps}/>
 if(/\.(ts|tsx|js|jsx|mjs|cjs|py|json|xml|yaml|yml|html|htm|css)$/i.test(file.name))return <FileCodeIcon size={size}/>
 return <FileIcon {...iconProps}/>
}
function FileCodeIcon({size=20}:{size?:number}){return <FileText size={size} strokeWidth={1.8}/>}
function FileInformation({details}:{details:unknown}){
 const data=(details&&typeof details==='object'?details:{}) as Record<string,unknown>
 const name=String(data.name??'Unnamed file')
 const mime=String(data.mimeType??'')
 const owner=ownerLabel(data.owners)
 const parentValue=Array.isArray(data.parents)?data.parents.filter(Boolean).join(', '):''
 const location=typeof data.parentFolderName==='string'?data.parentFolderName:(parentValue?'Google Drive folder':'My Drive')
 const url=typeof data.webViewLink==='string'?data.webViewLink:''
 const fileId=typeof data.id==='string'?data.id:''
 const description=typeof data.description==='string'?data.description.trim():''
 const [copied,setCopied]=useState<'file'|'folder'|'link'|null>(null)
 const copy=async(value:string,kind:'file'|'folder'|'link')=>{
  try{await navigator.clipboard.writeText(value)}catch{const input=document.createElement('textarea');input.value=value;document.body.appendChild(input);input.select();document.execCommand('copy');input.remove()}
  setCopied(kind)
 }
 const metadata:[string,string][]=[
  ['Type',readableMimeType(mime,name)],
  ['Size',formatBytes(data.size===undefined?undefined:String(data.size))],
  ['Owner',owner],
  ['Created',formatDateTime(typeof data.createdTime==='string'?data.createdTime:undefined)],
  ['Modified',formatDateTime(typeof data.modifiedTime==='string'?data.modifiedTime:undefined)],
  ['Location',location],
  ['Access',data.shared===true?'Shared':'Restricted'],
 ]
 const fileForIcon={id:fileId||'details',name,mimeType:mime} as DriveFile
 return <div className="dv-file-info-pro">
  <div className="dv-file-info-hero">
   <div className="dv-file-info-preview"><FileTypeIcon file={fileForIcon} size={42}/></div>
   <div className="dv-file-info-heading">
    <div className="dv-file-info-eyebrow">FILE DETAILS</div>
    <h3 title={name}>{name}</h3>
    <div className="dv-file-info-subtitle">{readableMimeType(mime,name)}{data.shared===true&&<span className="dv-file-info-shared"><Share2 size={12}/> Shared</span>}</div>
   </div>
  </div>
  <div className="dv-file-info-section">
   <div className="dv-file-info-section-title">General information</div>
   <div className="dv-file-info-metadata">
    {metadata.map(([label,value])=><div className="dv-file-info-meta-row" key={label}><span>{label}</span><strong title={value}>{value||'—'}</strong></div>)}
   </div>
  </div>
  {description&&<div className="dv-file-info-section dv-file-info-description"><div className="dv-file-info-section-title">Description</div><p>{description}</p></div>}
  <div className="dv-file-info-section dv-file-info-identifiers">
   <div className="dv-file-info-section-title">File identifiers</div>
   {fileId&&<div className="dv-file-info-id-row"><span>File ID</span><code title={fileId}>{fileId}</code><button type="button" onClick={()=>void copy(fileId,'file')} aria-label="Copy file ID"><CopyCheck size={15}/>{copied==='file'?'Copied':'Copy'}</button></div>}
   {parentValue&&<div className="dv-file-info-id-row"><span>Folder ID</span><code title={parentValue}>{parentValue}</code><button type="button" onClick={()=>void copy(parentValue,'folder')} aria-label="Copy folder ID"><CopyCheck size={15}/>{copied==='folder'?'Copied':'Copy'}</button></div>}
  </div>
  <div className="dv-file-info-bottom-actions">
   {url&&<button type="button" className="dv-file-info-open" onClick={()=>window.open(url,'_blank','noopener,noreferrer')}>Open in Google Drive <ExternalLink size={15}/></button>}
   {url&&<button type="button" className="dv-file-info-copy-link" onClick={()=>void copy(url,'link')}><Copy size={15}/>{copied==='link'?'Link copied':'Copy link'}</button>}
  </div>
 </div>
}

export default function DrivePage({onReconnect,userId,userEmail='',openStorageOnMount=false}:DrivePageProps){
 const labelKey=(kind:'favorites'|'pinned'|'hidden')=>`docvault:${kind}:${userEmail}`
 const readLabelIds=(kind:'favorites'|'pinned'|'hidden'):string[]=>{try{return JSON.parse(localStorage.getItem(labelKey(kind))||'[]')}catch{return []}}
 const [favoriteIds,setFavoriteIds]=useState<string[]>(()=>readLabelIds('favorites'))
 const [pinnedIds,setPinnedIds]=useState<string[]>(()=>readLabelIds('pinned'))
 const [hiddenIds,setHiddenIds]=useState<string[]>(()=>readLabelIds('hidden'))
 const toggleLabel=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{
  const current=kind==='favorites'?favoriteIds:kind==='pinned'?pinnedIds:hiddenIds
  const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id]
  localStorage.setItem(labelKey(kind),JSON.stringify(next))
  if(kind==='favorites')setFavoriteIds(next);else if(kind==='pinned')setPinnedIds(next);else setHiddenIds(next)
  if(kind==='hidden'&&!current.includes(file.id))setFiles(items=>items.filter(item=>item.id!==file.id))
  if(kind==='hidden'&&current.includes(file.id))void loadFiles()
  setNotice(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)
 }
 const [files,setFiles]=useState<DriveFile[]>([]),[nextPageToken,setNextPageToken]=useState<string>(),[loading,setLoading]=useState(true),[loadingMore,setLoadingMore]=useState(false),[uploading,setUploading]=useState(false),[uploadPaused,setUploadPaused]=useState(false),[uploadProgress,setUploadProgress]=useState(0),[uploadSpeed,setUploadSpeed]=useState(0),[uploadFileName,setUploadFileName]=useState(''),[uploadFileSize,setUploadFileSize]=useState(0),[networkSpeed,setNetworkSpeed]=useState<number|null>(null),[uploadJobs,setUploadJobs]=useState<UploadJob[]>([]),[soundEnabled,setSoundEnabled]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[needsReconnect,setNeedsReconnect]=useState(false),[folderPath,setFolderPath]=useState<Array<{id:string;name:string}>>([]),[creatingFolder,setCreatingFolder]=useState(false),[query,setQuery]=useState(''),[filtersOpen,setFiltersOpen]=useState(false),[typeFilter,setTypeFilter]=useState('all'),[dateFilter,setDateFilter]=useState('any'),[sizeFilter,setSizeFilter]=useState('any'),[minSize,setMinSize]=useState(''),[maxSize,setMaxSize]=useState(''),[dateFrom,setDateFrom]=useState(''),[dateTo,setDateTo]=useState(''),[sortBy,setSortBy]=useState('modified-desc'),[activeMenu,setActiveMenu]=useState<string|null>(null),[busyFile,setBusyFile]=useState<string|null>(null),[view,setView]=useState<'list'|'grid'>('grid'),[previewFile,setPreviewFile]=useState<DriveFile|null>(null),[previewImageUrl,setPreviewImageUrl]=useState(''),[previewLoading,setPreviewLoading]=useState(false),[previewError,setPreviewError]=useState(''),[selectedIds,setSelectedIds]=useState<string[]>([]),[bulkBusy,setBulkBusy]=useState(false)
 const inputRef=useRef<HTMLInputElement>(null),searchInputRef=useRef<HTMLInputElement>(null),searchTimer=useRef<number|undefined>(undefined),pauseRef=useRef(false),cancelRef=useRef(false),resumeWaiters=useRef<Array<()=>void>>([]),soundRef=useRef(true),loadRequestRef=useRef(0),movePickerRequestRef=useRef(0),storageScanRequestRef=useRef(0),duplicateScanRequestRef=useRef(0)
 const [activityOpen,setActivityOpen]=useState(false),[activities,setActivities]=useState<DriveActivity[]>([]),[activityLoading,setActivityLoading]=useState(false),[activityError,setActivityError]=useState(''),[activityQuery,setActivityQuery]=useState(''),[activityFilter,setActivityFilter]=useState('all')
 const [menuPosition,setMenuPosition]=useState<{top:number;left:number}|null>(null)
 const [storageOpen,setStorageOpen]=useState(false),[storageScanning,setStorageScanning]=useState(false),[storageProgress,setStorageProgress]=useState(''),[storageFiles,setStorageFiles]=useState<DriveFile[]>([]),[storageError,setStorageError]=useState(''),[driveQuota,setDriveQuota]=useState<{storageQuota:{limit?:string;usage?:string;usageInDrive?:string;usageInDriveTrash?:string}|null}|null>(null)
 const [duplicatesOpen,setDuplicatesOpen]=useState(false),[duplicateScanning,setDuplicateScanning]=useState(false),[duplicateError,setDuplicateError]=useState(''),[duplicateFiles,setDuplicateFiles]=useState<DriveDuplicateFile[]>([]),[duplicateTruncated,setDuplicateTruncated]=useState(false),[duplicateFilter,setDuplicateFilter]=useState<'all'|'exact'|'potential'>('all'),[duplicateSelected,setDuplicateSelected]=useState<string[]>([]),[duplicateBusy,setDuplicateBusy]=useState(false)
 const [actionDialog,setActionDialog]=useState<{kind:'prompt'|'confirm'|'details';title:string;description?:string;value?:string;placeholder?:string;details?:unknown;confirmLabel?:string;onConfirm?:(value:string)=>void|Promise<void>;onSecondary?:()=>void|Promise<void>;secondaryLabel?:string}|null>(null)
 const [secureShareDialog,setSecureShareDialog]=useState<SecureShareDialogState|null>(null)
  const [shareRole,setShareRole]=useState<'reader'|'writer'>('reader')
 const [cutFiles,setCutFiles]=useState<DriveFile[]>([])
 const [vaultPinPrompt,setVaultPinPrompt]=useState(false),[vaultPinDraft,setVaultPinDraft]=useState(''),[vaultPinError,setVaultPinError]=useState(''),[vaultPinBusy,setVaultPinBusy]=useState(false),[vaultSessionUnlocked,setVaultSessionUnlocked]=useState(false)
 const pendingVaultAction=useRef<(()=>void)|null>(null)
 const [movePicker,setMovePicker]=useState<{itemIds:string[];itemNames:string[];path:Array<{id:string;name:string}>;folders:DriveFile[];loading:boolean;search:string;destinationId:string|null;busy:boolean;error:string}>()
 const [fileTags,setFileTags]=useState<FileTag[]>([]),[fileTagMap,setFileTagMap]=useState<FileTagMap>({}),[tagsOpen,setTagsOpen]=useState(false),[labelManagerOpen,setLabelManagerOpen]=useState(false),[tagTargetIds,setTagTargetIds]=useState<string[]>([]),[tagNameDraft,setTagNameDraft]=useState(''),[tagColorDraft,setTagColorDraft]=useState('#7650e8'),[tagBusy,setTagBusy]=useState(false),[tagError,setTagError]=useState(''),[tagFilter,setTagFilter]=useState('all'),[editingTagId,setEditingTagId]=useState<string|null>(null)
 const [density,setDensity]=useState(()=>localStorage.getItem('docvault:files-density')||'comfortable')
 useEffect(()=>{localStorage.setItem('docvault:files-density',density)},[density])
 useEffect(()=>{setSelectedIds([])},[typeFilter,tagFilter,dateFilter,sizeFilter,minSize,maxSize,dateFrom,dateTo])
 useEffect(()=>{setFavoriteIds(readLabelIds('favorites'));setPinnedIds(readLabelIds('pinned'));setHiddenIds(readLabelIds('hidden'))},[userEmail])
 useEffect(()=>{let cancelled=false;Promise.all([listFileTags(),listFileTagAssignments(files.map(file=>file.id))]).then(([tags,assignments])=>{if(!cancelled){setFileTags(tags);setFileTagMap(assignments)}}).catch(error=>{if(!cancelled)setTagError(readableError(error))});return()=>{cancelled=true}},[files,userEmail])
 useEffect(()=>{if(openStorageOnMount)void scanStorage()},[openStorageOnMount])
 const openFileMenu=(event:MouseEvent<HTMLButtonElement>,fileId:string)=>{
  event.stopPropagation()
  if(activeMenu===fileId){setActiveMenu(null);setMenuPosition(null);return}
  const rect=event.currentTarget.getBoundingClientRect()
  const menuWidth=240,menuHeight=Math.min(380,window.innerHeight-24),gap=6
  // Anchor the menu to the card's top-left action button; clamp it inside the viewport.
  const left=Math.max(8,Math.min(rect.left,window.innerWidth-menuWidth-8))
  const below=window.innerHeight-rect.bottom
  const top=below>=Math.min(menuHeight,260)+gap
   ? Math.min(rect.bottom+gap,window.innerHeight-menuHeight-8)
   : Math.max(8,rect.top-menuHeight-gap)
  setMenuPosition({top,left});setActiveMenu(fileId)
 }
 useEffect(()=>{
  if(!activeMenu)return
  const closeOnOutside=(event:PointerEvent)=>{const target=event.target as HTMLElement;if(!target.closest('.drive-floating-menu')&&!target.closest('.drive-menu-trigger')){setActiveMenu(null);setMenuPosition(null)}}
  const closeOnEscape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setActiveMenu(null);setMenuPosition(null)}}
  const closeOnScroll=(event:Event)=>{
   const target=event.target
   const menu=document.querySelector('.drive-floating-menu')
   // Keep the menu open while its own scrollbar/content is being scrolled.
   if(menu && target instanceof Node && menu.contains(target)) return
   setActiveMenu(null);setMenuPosition(null)
  }
  document.addEventListener('pointerdown',closeOnOutside)
  document.addEventListener('keydown',closeOnEscape)
  window.addEventListener('scroll',closeOnScroll,true)
  window.addEventListener('resize',closeOnScroll)
  return()=>{document.removeEventListener('pointerdown',closeOnOutside);document.removeEventListener('keydown',closeOnEscape);window.removeEventListener('scroll',closeOnScroll,true);window.removeEventListener('resize',closeOnScroll)}
 },[activeMenu])
 const currentFolderId=folderPath[folderPath.length-1]?.id
 const getProtectedFolderIds=()=>{try{return (JSON.parse(localStorage.getItem(secureVaultFoldersKey(userEmail))||'[]') as Array<{id:string}>).map(item=>item.id)}catch{return []}}
 const isVaultProtected=(file?:DriveFile)=>{const ids=getProtectedFolderIds();return folderPath.some(part=>ids.includes(part.id))||Boolean(file&&ids.includes(file.id))}
 const requestVaultAccess=(action:()=>void,file?:DriveFile)=>{if(!isVaultProtected(file)||vaultSessionUnlocked){action();return true}if(!localStorage.getItem(secureVaultPinKey(userEmail))){setError('This folder is listed in Secure Vault, but no PIN is configured for this account. Open Secure Vault and set up its PIN first.');return false}pendingVaultAction.current=action;setVaultPinDraft('');setVaultPinError('');setVaultPinPrompt(true);return false}
 const openDriveFolder=(file:DriveFile)=>{const next=[...folderPath,{id:file.id,name:file.name}];requestVaultAccess(()=>{setFolderPath(next);setQuery('')},file)}
 const submitDriveVaultPin=async()=>{if(!/^\d{6}$/.test(vaultPinDraft)){setVaultPinError('Enter your six-digit Secure Vault PIN.');return}setVaultPinBusy(true);setVaultPinError('');try{const stored=localStorage.getItem(secureVaultPinKey(userEmail));if(!stored||!(await verifySecureVaultPin(vaultPinDraft,stored))){setVaultPinError('Incorrect PIN. Access denied.');return}setVaultSessionUnlocked(true);setVaultPinPrompt(false);setVaultPinDraft('');const action=pendingVaultAction.current;pendingVaultAction.current=null;action?.()}catch{setVaultPinError('PIN verification is unavailable in this browser.')}finally{setVaultPinBusy(false)}}
 const clearFilters=()=>{
  setTypeFilter('all');setTagFilter('all');setDateFilter('any');setSizeFilter('any');setMinSize('');setMaxSize('');setDateFrom('');setDateTo('');setSortBy('modified-desc')
 }
 const displayFiles=files.filter((file:DriveFile)=>{
  const kind=fileKind(file)
  const sizeBytes=Number(file.size||0)
  const modified=file.modifiedTime?new Date(file.modifiedTime):null
  if(typeFilter!=='all'&&kind!==typeFilter)return false
  if(tagFilter!=='all'&&!(fileTagMap[file.id]||[]).some(tag=>tag.id===tagFilter))return false
  if(sizeFilter==='small'&&sizeBytes>=1024*1024)return false
  if(sizeFilter==='medium'&&(sizeBytes<1024*1024||sizeBytes>=100*1024*1024))return false
  if(sizeFilter==='large'&&sizeBytes<100*1024*1024)return false
  if(minSize!==''&&sizeBytes<Number(minSize)*1024*1024)return false
  if(maxSize!==''&&sizeBytes>Number(maxSize)*1024*1024)return false
  if((dateFilter!=='any'||dateFrom||dateTo)&&(!modified||Number.isNaN(modified.getTime())))return false
  if(dateFilter!=='any'&&modified){
   const now=new Date();const start=new Date(now.getFullYear(),now.getMonth(),now.getDate())
   if(dateFilter==='today'&&modified<start)return false
   if(dateFilter==='7days'&&modified<new Date(Date.now()-7*24*60*60*1000))return false
   if(dateFilter==='30days'&&modified<new Date(Date.now()-30*24*60*60*1000))return false
  }
  if(dateFrom&&modified&&modified<new Date(`${dateFrom}T00:00:00`))return false
  if(dateTo&&modified&&modified>new Date(`${dateTo}T23:59:59.999`))return false
  return true
 }).sort((a:DriveFile,b:DriveFile)=>{
  const aSize=Number(a.size||0),bSize=Number(b.size||0)
  const aDate=new Date(a.modifiedTime||0).getTime(),bDate=new Date(b.modifiedTime||0).getTime()
  // Keep explicitly organized items at the top of My files, while retaining
  // the user's chosen sort order within each priority group.
  const labelRank=(file:DriveFile)=>pinnedIds.includes(file.id)?0:favoriteIds.includes(file.id)?1:2
  const priorityOrder=labelRank(a)-labelRank(b)
  if(priorityOrder)return priorityOrder
  const folderOrder=Number(b.mimeType===FOLDER_MIME)-Number(a.mimeType===FOLDER_MIME)
  if(folderOrder)return folderOrder
  switch(sortBy){
   case 'modified-asc':return aDate-bDate
   case 'name-asc':return a.name.localeCompare(b.name)
   case 'name-desc':return b.name.localeCompare(a.name)
   case 'size-desc':return bSize-aSize
   case 'size-asc':return aSize-bSize
   default:return bDate-aDate
  }
 })
 const loadFiles=useCallback(async(pageToken?:string,preserveNotice=false,searchText=query)=>{
  const requestId=++loadRequestRef.current
  if(pageToken)setLoadingMore(true);else setLoading(true);setError('');if(!preserveNotice)setNotice('');setNeedsReconnect(false)
  try{
   const page=await listDriveFiles(pageToken,currentFolderId,searchText.trim()||undefined)
   if(requestId!==loadRequestRef.current)return
   const hiddenIds:string[] = (()=>{try{return JSON.parse(localStorage.getItem(`docvault:hidden:${userEmail}`)||'[]')}catch{return []}})()
   const visiblePage=page.files.filter(file=>!hiddenIds.includes(file.id))
   setFiles(current=>{if(!pageToken)return visiblePage;const seen=new Set(current.map(file=>file.id));const additions=visiblePage.filter(file=>{if(seen.has(file.id))return false;seen.add(file.id);return true});return [...current,...additions]})
   setNextPageToken(page.nextPageToken)
   if(!page.metadataSynced)setNotice('Drive items loaded, but the Doc Vault metadata index could not be updated.')
  }catch(e){
   if(requestId!==loadRequestRef.current)return
   const message=readableError(e);setError(message);const lower=message.toLowerCase();setNeedsReconnect(lower.includes('sign in again')||lower.includes('reauthorize')||lower.includes('denied'))
  }finally{
   if(requestId===loadRequestRef.current){setLoading(false);setLoadingMore(false)}
  }
 },[currentFolderId,query,userEmail])
 useEffect(()=>{setSelectedIds([]);void loadFiles(undefined,false,'')},[currentFolderId])
 useEffect(()=>{setSelectedIds([]);window.clearTimeout(searchTimer.current);searchTimer.current=window.setTimeout(()=>{void loadFiles(undefined,false,query)},350);return()=>window.clearTimeout(searchTimer.current)},[query,loadFiles])
useEffect(()=>{
   let cancelled=false
   let objectUrl=''
   setPreviewImageUrl('')
   setPreviewError('')
   if(!previewFile||fileKind(previewFile)!=='image'){
    setPreviewLoading(false)
    return
   }
   setPreviewLoading(true)
   getDriveImagePreview(previewFile.id)
    .then(blob=>{
     if(cancelled)return
     objectUrl=URL.createObjectURL(blob)
     setPreviewImageUrl(objectUrl)
    })
    .catch(error=>{
     if(!cancelled)setPreviewError(readableError(error))
    })
    .finally(()=>{
     if(!cancelled)setPreviewLoading(false)
    })
   return()=>{
    cancelled=true
    if(objectUrl)URL.revokeObjectURL(objectUrl)
   }
  },[previewFile])
  function playUploadSound(kind:'start'|'pause'|'resume'|'done'|'cancel'|'error') {
    if (!soundRef.current) return
    try {
      const AudioCtx = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioCtx) return
      const ctx = new AudioCtx()
      const notes: Record<typeof kind, number[]> = { start:[520], pause:[360], resume:[520,660], done:[523,659,784], cancel:[420,300], error:[220] }
      let at = ctx.currentTime
      notes[kind].forEach(frequency=>{ const oscillator=ctx.createOscillator(),gain=ctx.createGain(); oscillator.type='sine';oscillator.frequency.value=frequency;gain.gain.setValueAtTime(0.0001,at);gain.gain.exponentialRampToValueAtTime(0.07,at+0.015);gain.gain.exponentialRampToValueAtTime(0.0001,at+0.13);oscillator.connect(gain);gain.connect(ctx.destination);oscillator.start(at);oscillator.stop(at+0.14);at+=0.11 })
      window.setTimeout(()=>void ctx.close(),700)
    } catch { /* Optional sound; never block uploads. */ }
  }
  async function handleUpload(event:ChangeEvent<HTMLInputElement>){
    const selected=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';if(!selected.length)return
    const valid=selected.filter(file=>file.size>0);if(!valid.length){setError('Choose at least one non-empty file.');return}
    const jobs:UploadJob[]=valid.map((file,index)=>({id:`${Date.now()}-${index}-${Math.random().toString(36).slice(2,7)}`,name:file.name,size:file.size,percent:0,uploadedBytes:0,speed:0,status:'queued'}))
    setUploadJobs(jobs);setUploading(true);setError('');setNotice('');cancelRef.current=false;pauseRef.current=false;setUploadPaused(false);playUploadSound('start')
    for(let index=0;index<valid.length;index++){
      const file=valid[index],job=jobs[index];if(cancelRef.current)break
      setUploadFileName(file.name);setUploadFileSize(file.size);setUploadProgress(0);setUploadSpeed(0);setUploadJobs(current=>current.map(item=>item.id===job.id?{...item,status:'uploading'}:item))
      try{
        const result=await uploadDriveFile(file,currentFolderId,{isPaused:()=>pauseRef.current,isCancelled:()=>cancelRef.current,waitUntilResumed:()=>new Promise<void>(resolve=>{resumeWaiters.current.push(resolve)}),onProgress:p=>{setUploadProgress(p.percent);setUploadSpeed(p.speedBytesPerSecond);setUploadJobs(current=>current.map(item=>item.id===job.id?{...item,percent:p.percent,uploadedBytes:p.uploadedBytes,speed:p.speedBytesPerSecond}:item))}})
        setUploadJobs(current=>current.map(item=>item.id===job.id?{...item,status:'done',percent:100,uploadedBytes:file.size,speed:0}:item));void (async()=>{try{if(!supabase)throw new Error('Supabase is not configured');const {error}=await supabase.from('document_notifications').insert({user_id:userId,type:'upload',title:'File uploaded',message:`You uploaded “${result.file.name}” to Google Drive.`,document_id:result.file.id,document_name:result.file.name});if(error)throw error}catch(error){console.error('Upload notification could not be created:',error)}})();setNotice(result.metadataSynced?`“${result.file.name}” was uploaded to Google Drive.`:`“${result.file.name}” was uploaded, but the metadata index could not be updated.`);playUploadSound('done')
      }catch(e){const message=readableError(e),cancelled=message.toLowerCase().includes('cancelled')||cancelRef.current;setUploadJobs(current=>current.map(item=>item.id===job.id?{...item,status:cancelled?'cancelled':'error',message}:item));if(!cancelled){setError(message);setNeedsReconnect(message.toLowerCase().includes('sign in again')||message.toLowerCase().includes('denied'));playUploadSound('error')}if(cancelled)break}
    }
    if(cancelRef.current){setUploadJobs(current=>current.map(item=>item.status==='queued'?{...item,status:'cancelled',message:'Cancelled'}:item));playUploadSound('cancel')}
    pauseRef.current=false;setUploadPaused(false);setUploading(false);setUploadSpeed(0);resumeWaiters.current.splice(0).forEach(resolve=>resolve());await loadFiles(undefined,true)
  }
  function toggleUploadPause(){if(!uploading)return;if(pauseRef.current){pauseRef.current=false;setUploadPaused(false);setUploadJobs(current=>current.map(item=>item.status==='paused'?{...item,status:'uploading'}:item));resumeWaiters.current.splice(0).forEach(resolve=>resolve());playUploadSound('resume')}else{pauseRef.current=true;setUploadPaused(true);setUploadJobs(current=>current.map(item=>item.status==='uploading'?{...item,status:'paused'}:item));playUploadSound('pause')}}
  function cancelUploads(){if(!uploading)return;cancelRef.current=true;pauseRef.current=false;resumeWaiters.current.splice(0).forEach(resolve=>resolve());setUploadPaused(false)}
  useEffect(()=>{soundRef.current=soundEnabled},[soundEnabled])
  useEffect(()=>{const connection=(navigator as Navigator&{connection?:{downlink?:number;addEventListener?:(type:string,listener:()=>void)=>void;removeEventListener?:(type:string,listener:()=>void)=>void}}).connection;const update=()=>setNetworkSpeed(typeof connection?.downlink==='number'?connection.downlink:null);update();connection?.addEventListener?.('change',update);return()=>connection?.removeEventListener?.('change',update)},[])
 async function createFolderWithName(name:string){if(!name.trim())return;setCreatingFolder(true);setError('');setNotice('');try{const result=await createDriveFolder(name.trim(),currentFolderId);setNotice(`Folder “${result.folder.name}” created in Google Drive.`);await loadFiles(undefined,true)}catch(e){setError(readableError(e))}finally{setCreatingFolder(false)}}
 function handleCreateFolder(){setActionDialog({kind:'prompt',title:'Create new folder',description:'Choose a name for your Google Drive folder.',value:'',placeholder:'Folder name',confirmLabel:'Create folder',onConfirm:createFolderWithName})}
 async function loadMovePickerFolder(path:Array<{id:string;name:string}>, search=''){
  const requestId=++movePickerRequestRef.current
  setMovePicker(current=>current?{...current,path,loading:true,error:'',search}:current)
  try{
   const parentId=path[path.length-1]?.id
   let pageToken:string|undefined
   const all:DriveFile[]=[]
   do{
    const page=await listDriveFiles(pageToken,parentId,undefined)
    if(requestId!==movePickerRequestRef.current)return
    all.push(...page.files.filter(item=>item.mimeType===FOLDER_MIME))
    pageToken=page.nextPageToken
   }while(pageToken)
   if(requestId!==movePickerRequestRef.current)return
   setMovePicker(current=>current?{...current,path,folders:all,loading:false,search,destinationId:current.destinationId}:current)
  }catch(e){
   if(requestId!==movePickerRequestRef.current)return
   setMovePicker(current=>current?{...current,path,loading:false,error:readableError(e),search}:current)
  }
 }
 function openMovePicker(items:DriveFile[]){
  const picker={itemIds:items.map(item=>item.id),itemNames:items.map(item=>item.name),path:[] as Array<{id:string;name:string}>,folders:[] as DriveFile[],loading:true,search:'',destinationId:null as string|null,busy:false,error:''}
  setMovePicker(picker)
  void loadMovePickerFolder([])
 }
 async function confirmMovePicker(){
  if(!movePicker||movePicker.busy)return
  const destinationId=movePicker.destinationId
  const destination=movePicker.path.find(item=>item.id===destinationId)??movePicker.folders.find(item=>item.id===destinationId)
  if(destinationId&&movePicker.itemIds.includes(destinationId)){
    setMovePicker(current=>current?{...current,error:'An item cannot be moved into itself.'}:current);return
   }
   if(movePicker.path.some(part=>movePicker.itemIds.includes(part.id))){
    setMovePicker(current=>current?{...current,error:'A folder cannot be moved into one of its own subfolders.'}:current);return
   }
   setMovePicker(current=>current?{...current,busy:true,error:''}:current)
  try{
   for(const id of movePicker.itemIds)await performDriveAction('move',id,{destinationFolderId:destinationId??''})
   const count=movePicker.itemIds.length
   setMovePicker(undefined)
   setSelectedIds([])
   setNotice(`${count} item${count===1?'':'s'} moved to ${destination?.name??'My Drive'}.`)
   await loadFiles(undefined,true)
  }catch(e){setMovePicker(current=>current?{...current,busy:false,error:readableError(e)}:current)}
 }
 function openOriginalInDrive(file:DriveFile){
  const url=file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`
  window.open(url,'_blank','noopener,noreferrer')
 }
 function downloadedFilename(file:DriveFile){
  const extensions:Record<string,string>={
   'application/vnd.google-apps.document':'.pdf',
   'application/vnd.google-apps.spreadsheet':'.xlsx',
   'application/vnd.google-apps.presentation':'.pptx',
   'application/vnd.google-apps.drawing':'.pdf',
  }
  const extension=extensions[file.mimeType]
  return extension&&!file.name.toLowerCase().endsWith(extension)?`${file.name}${extension}`:file.name
 }
 async function runAction(file:DriveFile,action:'preview'|'open'|'download'|'rename'|'copy'|'trash'|'move'|'share'|'details'|'favorite'|'pin'|'hide'|'versions'|'tags'){
  if(isVaultProtected(file)&&!vaultSessionUnlocked){requestVaultAccess(()=>{void runAction(file,action)},file);return}
  setActiveMenu(null);setMenuPosition(null);setBusyFile(file.id);setError('');setNotice('')
  try{
   if(action==='preview'){setPreviewFile(file);return}
   if(action==='favorite'){toggleLabel('favorites',file);return}
   if(action==='pin'){toggleLabel('pinned',file);return}
   if(action==='hide'){toggleLabel('hidden',file);return}
   if(action==='tags'){setTagTargetIds([file.id]);setTagError('');setTagsOpen(true);return}
   if(action==='open'){const url=file.webViewLink||`https://drive.google.com/file/d/${file.id}/view`;window.open(url,'_blank','noopener,noreferrer');return}
   if(action==='download'){if(file.mimeType===FOLDER_MIME){window.open(`https://drive.google.com/drive/folders/${encodeURIComponent(file.id)}`,'_blank','noopener,noreferrer');return}try{const blob=await downloadDriveFile(file.id);const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download=downloadedFilename(file);document.body.appendChild(anchor);anchor.click();anchor.remove();window.setTimeout(()=>URL.revokeObjectURL(url),60000)}catch(downloadError){if(downloadError instanceof DriveDownloadError&&downloadError.code==='unsupported_export'){openOriginalInDrive(file);setNotice(`“${file.name}” cannot be exported as a local file by Google Drive. Opened it in Google Drive instead.`);return}throw downloadError}return}
   if(action==='rename'){setActionDialog({kind:'prompt',title:'Rename item',description:'Enter a new name for this Drive item.',value:file.name,placeholder:'File or folder name',confirmLabel:'Save changes',onConfirm:async name=>{if(!name.trim())return;await performDriveAction('rename',file.id,{name:name.trim()});setNotice(`Renamed to “${name.trim()}”.`);await loadFiles(undefined,true)}});return}
   if(action==='copy'){await performDriveAction('copy',file.id);setNotice(`Created a copy of “${file.name}”.`)}
   if(action==='trash'){setActionDialog({kind:'confirm',title:'Move to trash?',description:`“${file.name}” will be moved to your Google Drive trash. You can restore it later.`,confirmLabel:'Move to trash',onConfirm:async()=>{await performDriveAction('trash',file.id);setNotice(`Moved “${file.name}” to Google Drive trash.`);await loadFiles(undefined,true)}});return}
   if(action==='move'){openMovePicker([file]);return}
   if(action==='share'){
    setShareRole('reader')
    setActionDialog({kind:'prompt',title:`Share “${file.name}”`,description:'Invite someone to access this item in Google Drive.',value:'',placeholder:'Add people, groups, or email addresses',confirmLabel:'Send invitation',secondaryLabel:'Secure link options',onConfirm:async email=>{if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())){setError('Enter a valid email address.');return}await performDriveAction('share',file.id,{email:email.trim(),role:shareRole});setNotice(`Shared “${file.name}” with ${email.trim()} as ${shareRole==='writer'?'an editor':'a viewer'}.`)},onSecondary:async()=>{
     setSecureShareDialog({file,mode:'create',password:'',expiresInDays:7,allowDownload:false,maxDownloads:0,links:[],loading:false,busy:false})
    }});return
   }
   if(action==='details'){const result=await performDriveAction('details',file.id);setActionDialog({kind:'details',title:'File information',details:result.details});return}
   await loadFiles(undefined,true)
  }catch(e){setError(readableError(e))}
  finally{setBusyFile(null)}
 }
 function toggleSelected(fileId:string){
  setSelectedIds(current=>current.includes(fileId)?current.filter(id=>id!==fileId):[...current,fileId])
 }
 function toggleSelectAll(){
  const allVisible=displayFiles.map(file=>file.id)
  const allSelected=allVisible.length>0&&allVisible.every(id=>selectedIds.includes(id))
  setSelectedIds(current=>allSelected?current.filter(id=>!allVisible.includes(id)):Array.from(new Set([...current,...allVisible])))
 }
 async function bulkDownload(){
  if((isVaultProtected()||displayFiles.some(file=>selectedIds.includes(file.id)&&getProtectedFolderIds().includes(file.id)))&&!vaultSessionUnlocked){requestVaultAccess(()=>{void bulkDownload()},displayFiles.find(file=>selectedIds.includes(file.id)&&getProtectedFolderIds().includes(file.id)));return}
  const chosen=displayFiles.filter(file=>selectedIds.includes(file.id));setBulkBusy(true);setError('')
  try{
   for(const file of chosen){
    if(file.mimeType===FOLDER_MIME){window.open(`https://drive.google.com/drive/folders/${encodeURIComponent(file.id)}`,'_blank','noopener,noreferrer');continue}
    try{const blob=await downloadDriveFile(file.id);const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download=downloadedFilename(file);document.body.appendChild(anchor);anchor.click();anchor.remove();window.setTimeout(()=>URL.revokeObjectURL(url),60000)}catch(downloadError){if(downloadError instanceof DriveDownloadError&&downloadError.code==='unsupported_export'){openOriginalInDrive(file);continue}throw downloadError}
   }
   setNotice(`Started downloading ${chosen.length} selected item${chosen.length===1?'':'s'}. Non-exportable Google Workspace items were opened in Google Drive.`)
  }catch(e){setError(readableError(e))}finally{setBulkBusy(false)}
 }
 function confirmBulkTrash(){
  setActionDialog({kind:'confirm',title:'Move to trash?',description:`${selectedIds.length} selected item(s) will be moved to your Google Drive trash.`,confirmLabel:'Move to trash',onConfirm:bulkTrash})
 }
 async function bulkTrash(){
  const chosen=displayFiles.filter(file=>selectedIds.includes(file.id))
  if(!chosen.length)return
  setBulkBusy(true);setError('');setNotice('')
  try{
   for(const file of chosen) await performDriveAction('trash',file.id)
   setSelectedIds([])
   setNotice(`${chosen.length} item${chosen.length===1?'':'s'} moved to Google Drive trash.`)
   await loadFiles(undefined,true)
  }catch(e){setError(readableError(e))}
  finally{setBulkBusy(false)}
 }
 function bulkSetLabel(kind:'favorites'|'pinned'|'hidden'){
  const chosen=displayFiles.filter(file=>selectedIds.includes(file.id))
  if(!chosen.length)return
  const current=kind==='favorites'?favoriteIds:kind==='pinned'?pinnedIds:hiddenIds
  const next=Array.from(new Set([...current,...chosen.map(file=>file.id)]))
  localStorage.setItem(labelKey(kind),JSON.stringify(next))
  if(kind==='favorites')setFavoriteIds(next)
  else if(kind==='pinned')setPinnedIds(next)
  else {setHiddenIds(next);setFiles(items=>items.filter(file=>!selectedIds.includes(file.id)))}
  setSelectedIds([])
  setNotice(`${chosen.length} selected item${chosen.length===1?'':'s'} added to ${kind==='favorites'?'Favorites':kind==='pinned'?'Pinned':'Hidden Vault'}.`)
 }

 // Keyboard shortcuts are scoped to the Drive workspace and ignored while typing in controls.
 useEffect(()=>{
  const onWorkspaceKeyDown=(event:KeyboardEvent)=>{
   const target=event.target as HTMLElement|null
   const tag=target?.tagName?.toLowerCase()
   const typing=!!target&&(tag==='input'||tag==='textarea'||tag==='select'||target.isContentEditable)
   const modifier=event.ctrlKey||event.metaKey
   const key=event.key.toLowerCase()
   const selected=displayFiles.filter(file=>selectedIds.includes(file.id))
   const single=selected.length===1?selected[0]:undefined

   if(event.key==='Escape'){
    if(actionDialog){setActionDialog(null);event.preventDefault();return}
    if(previewFile){setPreviewFile(null);event.preventDefault();return}
    if(selectedIds.length){setSelectedIds([]);event.preventDefault()}
    return
   }
   const focusedItem=target?.closest<HTMLElement>('[data-drive-file-id]')
   const focusedFile=focusedItem?displayFiles.find(file=>file.id===focusedItem.dataset.driveFileId):undefined
   const checkboxFocused=tag==='input'&&(target as HTMLInputElement|null)?.type==='checkbox'
   if(event.key==='Delete'&&(!typing||checkboxFocused)&&!actionDialog&&!previewFile&&!activityOpen&&!storageOpen&&!duplicatesOpen&&!movePicker&&!tagsOpen&&!labelManagerOpen){
    const targets=selected.length?selected:(focusedFile?[focusedFile]:[])
    if(targets.length){
     event.preventDefault()
     setSelectedIds(targets.map(file=>file.id))
     setActionDialog({kind:'confirm',title:'Move to trash?',description:`${targets.length} selected item(s) will be moved to your Google Drive trash.`,confirmLabel:'Move to trash',onConfirm:async()=>{setBulkBusy(true);setError('');setNotice('');try{for(const file of targets)await performDriveAction('trash',file.id);setSelectedIds([]);setNotice(`${targets.length} item${targets.length===1?'':'s'} moved to Google Drive trash.`);await loadFiles(undefined,true)}catch(e){setError(readableError(e))}finally{setBulkBusy(false)}}})
     return
    }
   }
   if(typing||actionDialog||previewFile||activityOpen||storageOpen||duplicatesOpen||movePicker||tagsOpen||labelManagerOpen)return

   if(modifier&&key==='a'){event.preventDefault();toggleSelectAll();return}
   if(modifier&&event.altKey&&key==='n'){event.preventDefault();handleCreateFolder();return}
   if(event.key==='F2'&&single){event.preventDefault();void runAction(single,'rename');return}
   if(modifier&&event.altKey&&(key==='p'||key==='f')&&selected.length){
    event.preventDefault();const kind=key==='p'?'pinned':'favorites'
    if(single)toggleLabel(kind,single);else bulkSetLabel(kind);return
   }
   if(event.key==='Enter'&&(single||focusedFile)){
    const file=single||focusedFile!
    event.preventDefault()
    if(file.mimeType===FOLDER_MIME){setFolderPath(current=>[...current,{id:file.id,name:file.name}]);setQuery('');setSelectedIds([]);if(getProtectedFolderIds().includes(file.id))setVaultSessionUnlocked(false)}
    else void runAction(file,'preview')
    return
   }
   if(event.key==='Backspace'){
    if(folderPath.length){event.preventDefault();const next=folderPath.slice(0,-1);setFolderPath(next);if(!next.some(part=>getProtectedFolderIds().includes(part.id)))setVaultSessionUnlocked(false);setQuery('')}
    return
   }
   if(modifier&&key==='f'){event.preventDefault();searchInputRef.current?.focus();searchInputRef.current?.select();return}
   if(modifier&&key==='r'){event.preventDefault();void loadFiles(undefined,true);return}
   if(modifier&&key==='d'&&single){event.preventDefault();void runAction(single,'download');return}
   if(event.key===' '&&(focusedFile||single)){
    event.preventDefault()
    const file=focusedFile||single!
    toggleSelected(file.id)
    return
   }
   if(event.altKey&&event.key==='Enter'&&single){event.preventDefault();void runAction(single,'details');return}
   if(modifier&&event.shiftKey&&key==='m'&&selected.length){event.preventDefault();openMovePicker(selected);return}
   if(modifier&&event.shiftKey&&key==='s'&&single){event.preventDefault();void runAction(single,'share');return}
   if(modifier&&key==='c'&&selected.length){
    event.preventDefault();const links=selected.map(file=>file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`).join('\n')
    void navigator.clipboard.writeText(links).then(()=>setNotice(`Copied ${selected.length} file link${selected.length===1?'':'s'}.`)).catch(()=>setError('Could not access the clipboard.'));return
   }
   if(modifier&&key==='x'&&selected.length){event.preventDefault();setCutFiles(selected);setNotice(`${selected.length} item${selected.length===1?'':'s'} ready to move. Navigate to a destination folder and press Ctrl + V.`);return}
   if(modifier&&key==='v'&&cutFiles.length){
    event.preventDefault();openMovePicker(cutFiles);setNotice('Choose the destination folder to complete the move.');setCutFiles([]);return
   }
   if(event.key==='Home'||event.key==='End'||event.key.startsWith('Arrow')){
    if(!displayFiles.length)return
    event.preventDefault();const currentIndex=displayFiles.findIndex(file=>selectedIds.includes(file.id))
    let nextIndex=currentIndex<0?0:currentIndex
    if(event.key==='Home')nextIndex=0
    else if(event.key==='End')nextIndex=displayFiles.length-1
    else if(event.key==='ArrowRight')nextIndex=Math.min(displayFiles.length-1,nextIndex+1)
    else if(event.key==='ArrowLeft')nextIndex=Math.max(0,nextIndex-1)
    else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
     const grid=document.querySelector('.drive-grid')
     const columns=view==='grid'&&grid?Math.max(1,getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length):1
     nextIndex=event.key==='ArrowDown'?Math.min(displayFiles.length-1,nextIndex+columns):Math.max(0,nextIndex-columns)
    }
    const nextFile=displayFiles[nextIndex]
    setSelectedIds([nextFile.id])
    requestAnimationFrame(()=>{
     const item=document.querySelector<HTMLElement>(`[data-drive-file-id="${CSS.escape(nextFile.id)}"]`)
     item?.scrollIntoView({block:'nearest',inline:'nearest',behavior:'smooth'})
    })
    return
   }
  }
  window.addEventListener('keydown',onWorkspaceKeyDown)
  return()=>window.removeEventListener('keydown',onWorkspaceKeyDown)
 },[actionDialog,activityOpen,bulkSetLabel,confirmBulkTrash,cutFiles,displayFiles,duplicatesOpen,folderPath, labelManagerOpen,loadFiles,movePicker,previewFile,runAction,selectedIds,storageOpen,tagsOpen,toggleLabel,toggleSelectAll,view])
 async function bulkMove(){
  const chosen=displayFiles.filter(file=>selectedIds.includes(file.id))
  if(!chosen.length)return
  openMovePicker(chosen)
 }
 async function refreshActivity(){
  setActivityLoading(true);setActivityError('')
  try{setActivities(await listDriveActivity())}catch(e){setActivityError(readableError(e))}
  finally{setActivityLoading(false)}
 }
 useEffect(()=>{if(activityOpen)void refreshActivity()},[activityOpen])
 const filteredActivities=activities.filter(item=>{
  const matchesQuery=!activityQuery.trim()||item.file_name.toLowerCase().includes(activityQuery.trim().toLowerCase())
  const matchesAction=activityFilter==='all'||item.action===activityFilter
  return matchesQuery&&matchesAction
 })
 function activityLabel(action:string){const labels:Record<string,string>={upload:'Uploaded',create_folder:'Created folder',rename:'Renamed',copy:'Copied',trash:'Moved to trash',restore:'Restored',delete:'Permanently deleted',move:'Moved',share:'Shared'};return labels[action]??action}
 function activityGroup(date:string){const d=new Date(date),now=new Date(),today=new Date(now.getFullYear(),now.getMonth(),now.getDate()),day=new Date(d.getFullYear(),d.getMonth(),d.getDate()),diff=Math.floor((today.getTime()-day.getTime())/86400000);return diff===0?'Today':diff===1?'Yesterday':diff<7?'Last 7 days':'Older'}
 const duplicateGroups=(()=>{
  const exact=new Map<string,DriveDuplicateFile[]>(),potential=new Map<string,DriveDuplicateFile[]>();
  for(const file of duplicateFiles){const size=Number(file.size||0);if(size<=0)continue;
   if(file.md5Checksum){const key=`${file.md5Checksum}:${size}`;exact.set(key,[...(exact.get(key)||[]),file])}
   const name=file.name.trim().toLowerCase();if(name){const key=`${name}:${size}`;potential.set(key,[...(potential.get(key)||[]),file])}
  }
  const exactGroups=[...exact.values()].filter(group=>group.length>1).map(files=>({kind:'exact' as const,files,bytes:Math.max(0,...files.map(f=>Number(f.size)||0))*(files.length-1)}));
  const exactIds=new Set(exactGroups.flatMap(g=>g.files.map(f=>f.id)));
  const potentialGroups=[...potential.values()].filter(group=>group.length>1).map(files=>files.filter(f=>!exactIds.has(f.id))).filter(files=>files.length>1).map(files=>({kind:'potential' as const,files,bytes:Math.max(0,...files.map(f=>Number(f.size)||0))*(files.length-1)}));
  return [...exactGroups,...potentialGroups].filter(g=>duplicateFilter==='all'||g.kind===duplicateFilter).sort((a,b)=>b.bytes-a.bytes)
 })()
 const duplicateFileCount=duplicateGroups.reduce((sum,g)=>sum+g.files.length,0)
 const duplicateRecoverable=duplicateGroups.reduce((sum,g)=>sum+g.bytes,0)
 async function scanDuplicates(){
  const requestId=++duplicateScanRequestRef.current
  setDuplicatesOpen(true);setDuplicateScanning(true);setDuplicateError('');setDuplicateSelected([])
  try{
   const result=await scanDriveDuplicates()
   if(requestId!==duplicateScanRequestRef.current)return
   setDuplicateFiles(result.files);setDuplicateTruncated(result.truncated)
  }catch(error){
   if(requestId===duplicateScanRequestRef.current)setDuplicateError(readableError(error))
  }finally{
   if(requestId===duplicateScanRequestRef.current)setDuplicateScanning(false)
  }
 }
 async function trashDuplicateSelection(){
  if(!duplicateSelected.length)return
  setDuplicateBusy(true);setDuplicateError('')
  try{for(const id of duplicateSelected)await performDriveAction('trash',id);setDuplicateFiles(current=>current.filter(file=>!duplicateSelected.includes(file.id)));setDuplicateSelected([]);setNotice(`${duplicateSelected.length} selected duplicate file(s) moved to Google Drive Trash.`)}catch(error){setDuplicateError(readableError(error))}finally{setDuplicateBusy(false)}
 }
 async function scanStorage(){
  const requestId=++storageScanRequestRef.current
  setStorageOpen(true);setStorageScanning(true);setStorageError('');setStorageFiles([]);setStorageProgress('Scanning My Drive…')
  try{
   try{const quota=await getDriveStorageQuota();if(requestId!==storageScanRequestRef.current)return;setDriveQuota(quota);localStorage.setItem(`docvault:drive-quota:${userEmail}`,JSON.stringify(quota))}catch(quotaError){console.warn('Google storage quota unavailable',quotaError)}
   const queue:Array<{id?:string;name:string}>=[{name:'My Drive'}],seenFolders=new Set<string>(),seenFiles=new Set<string>(),found:DriveFile[]=[]
   while(queue.length&&seenFolders.size<1000&&found.length<5000){
    const folder=queue.shift()!
    if(folder.id){if(seenFolders.has(folder.id))continue;seenFolders.add(folder.id)}
    let token:string|undefined
    do{
     const page=await listDriveFiles(token,folder.id,undefined)
     if(requestId!==storageScanRequestRef.current)return
     for(const file of page.files){
      if(file.mimeType===FOLDER_MIME){if(!seenFolders.has(file.id))queue.push({id:file.id,name:file.name})}
      else if(!seenFiles.has(file.id)){seenFiles.add(file.id);found.push(file)}
     }
     if(requestId===storageScanRequestRef.current)setStorageProgress(`Scanned ${seenFolders.size+1} folders · found ${found.length} files`)
     token=page.nextPageToken
    }while(token&&found.length<5000)
   }
   if(requestId!==storageScanRequestRef.current)return
   setStorageFiles(found)
   const summary={bytes:found.reduce((sum,file)=>sum+Math.max(0,Number(file.size)||0),0),count:found.length,scannedAt:new Date().toISOString()}
   localStorage.setItem(`docvault:storage-summary:${userEmail}`,JSON.stringify(summary))
   window.dispatchEvent(new CustomEvent('docvault:storage-updated',{detail:summary}))
   if(queue.length||found.length>=5000)setStorageProgress(`Scan limit reached · ${found.length} files found`)
   else setStorageProgress(`Scan complete · ${found.length} files across ${seenFolders.size+1} folders`)
  }catch(e){if(requestId===storageScanRequestRef.current)setStorageError(readableError(e))}
  finally{if(requestId===storageScanRequestRef.current)setStorageScanning(false)}
 }
 const storageBytes=storageFiles.reduce((sum,file)=>sum+Math.max(0,Number(file.size)||0),0)
 const storageCategories=(()=>{const groups=new Map<string,{bytes:number;count:number}>();for(const file of storageFiles){const kind=fileKind(file),label=kind==='image'?'Images':kind==='video'?'Videos':kind==='pdf'?'PDFs':kind==='doc'?'Documents':kind==='sheet'?'Spreadsheets':kind==='slides'?'Presentations':kind==='audio'?'Audio':kind==='archive'?'Archives':'Other';const item=groups.get(label)||{bytes:0,count:0};item.bytes+=Math.max(0,Number(file.size)||0);item.count++;groups.set(label,item)}return [...groups.entries()].map(([name,value])=>({name,...value})).sort((a,b)=>b.bytes-a.bytes)})()
 const largestFiles=[...storageFiles].filter(file=>Number(file.size)>0).sort((a,b)=>Number(b.size)-Number(a.size)).slice(0,10)
 const oldFiles=[...storageFiles].filter(file=>file.modifiedTime).sort((a,b)=>new Date(a.modifiedTime||0).getTime()-new Date(b.modifiedTime||0).getTime()).slice(0,10)
 const menuItems=[{id:'preview',label:'Preview',icon:Eye},{id:'open',label:'Open in new tab',icon:ExternalLink},{id:'download',label:'Download',icon:Download},{id:'favorite',label:'Add to Favorites',icon:Heart},{id:'pin',label:'Pin item',icon:Pin},{id:'hide',label:'Hide in Hidden Vault',icon:EyeOff},{id:'tags',label:'Manage tags',icon:Tags},{id:'rename',label:'Rename',icon:Pencil},{id:'copy',label:'Make a copy',icon:Copy},{id:'share',label:'Share with someone',icon:Share2},{id:'move',label:'Move to folder',icon:FolderInput},{id:'versions',label:'Version history',icon:Clock3},{id:'details',label:'File information',icon:Info},{id:'trash',label:'Move to trash',icon:Trash2}] as const
 return <section className="drive-page">
  <div className="drive-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1>My files</h1><p className="drive-subtitle">Manage your files and folders in Google Drive.</p></div><div className="drive-actions"><button className="drive-secondary" onClick={()=>void scanStorage()}><img src="/toolbar-icons/storage-analyzer.webp" alt="" aria-hidden="true" style={{width:24,height:24,objectFit:"contain",display:"block",flexShrink:0}} />Storage analyzer</button><button className="drive-secondary" onClick={()=>void scanDuplicates()}><img src="/toolbar-icons/find-duplicates.webp" alt="" aria-hidden="true" style={{width:24,height:24,objectFit:"contain",display:"block",flexShrink:0}} />Find duplicates</button><button className="drive-secondary" onClick={()=>setActivityOpen(true)}><img src="/toolbar-icons/activity-history.webp" alt="" aria-hidden="true" style={{width:24,height:24,objectFit:"contain",display:"block",flexShrink:0}} />Activity history</button><button className="drive-secondary" onClick={()=>void handleCreateFolder()} disabled={loading||creatingFolder||uploading}><img src="/toolbar-icons/new-folder.webp" alt="" aria-hidden="true" style={{width:24,height:24,objectFit:"contain",display:"block",flexShrink:0}} />{creatingFolder?'Creating…':'New folder'}</button><button className="drive-secondary" onClick={()=>void loadFiles()} disabled={loading||uploading}><img src="/toolbar-icons/refresh.webp" alt="" aria-hidden="true" className={loading?'spin':''} style={{width:24,height:24,objectFit:"contain",display:"block",flexShrink:0}} />Refresh</button><button className="drive-primary" onClick={()=>inputRef.current?.click()} disabled={loading||uploading}><img src="/toolbar-icons/upload-files.webp" alt="" aria-hidden="true" style={{width:25,height:25,objectFit:"contain",display:"block",flexShrink:0}} />Upload files</button><input ref={inputRef} className="file-input" type="file" multiple onChange={e=>void handleUpload(e)} aria-label="Choose a file to upload"/></div></div>
  <div className="drive-toolbar"><label className="drive-global-search"><Search size={17}/><input ref={searchInputRef} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search files and folders in Google Drive…"/>{query&&<button onClick={()=>setQuery('')} aria-label="Clear search">×</button>}<kbd>Search Drive</kbd></label><button className="drive-secondary" onClick={()=>setFiltersOpen(v=>!v)} aria-expanded={filtersOpen}><img src="/toolbar-icons/advanced-search.webp" alt="" aria-hidden="true" style={{width:24,height:24,objectFit:"contain",display:"block",flexShrink:0}} />{filtersOpen?"Hide filters":"Advanced search"}</button><select className="files-select" value={sortBy} onChange={e=>setSortBy(e.target.value)} aria-label="Sort files"><option value="modified-desc">Newest first</option><option value="modified-asc">Oldest first</option><option value="name-asc">Name A–Z</option><option value="name-desc">Name Z–A</option><option value="size-desc">Largest first</option><option value="size-asc">Smallest first</option></select>{view==='list'&&<select className="files-select" value={density} onChange={e=>setDensity(e.target.value)} aria-label="Row density"><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select>}<div className="drive-view-toggle"><button className={view==='list'?'active':''} onClick={()=>setView('list')} title="List view"><List size={16}/></button><button className={view==='grid'?'active':''} onClick={()=>setView('grid')} title="Grid view"><Grid2X2 size={16}/></button></div></div>
  {filtersOpen&&<div className="drive-advanced-panel" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:12,padding:16,margin:'12px 0',background:'#fff',border:'1px solid #e5e7eb',borderRadius:14,boxShadow:'0 8px 24px rgba(15,23,42,.05)'}}>
   <label style={{display:'grid',gap:6,fontSize:12,fontWeight:650,color:'#475569'}}>File type<select value={typeFilter} onChange={e=>setTypeFilter(e.target.value)}><option value="all">All types</option>{['folder','pdf','image','video','doc','sheet','slides','audio','archive','other'].map(v=><option key={v} value={v}>{v==='doc'?'Documents':v==='sheet'?'Spreadsheets':v==='slides'?'Presentations':v[0].toUpperCase()+v.slice(1)}</option>)}</select></label>
   <label style={{display:'grid',gap:6,fontSize:12,fontWeight:650,color:'#475569'}}>Custom tag<select value={tagFilter} onChange={e=>setTagFilter(e.target.value)}><option value="all">All tags</option>{fileTags.map(tag=><option key={tag.id} value={tag.id}>{tag.name}</option>)}</select></label>
   <label style={{display:'grid',gap:6,fontSize:12,fontWeight:650,color:'#475569'}}>Modified<select value={dateFilter} onChange={e=>setDateFilter(e.target.value)}><option value="any">Any time</option><option value="today">Today</option><option value="7days">Last 7 days</option><option value="30days">Last 30 days</option></select></label>
   <label style={{display:'grid',gap:6,fontSize:12,fontWeight:650,color:'#475569'}}>Size<select value={sizeFilter} onChange={e=>setSizeFilter(e.target.value)}><option value="any">Any size</option><option value="small">Small (&lt; 1 MB)</option><option value="medium">Medium (1–100 MB)</option><option value="large">Large (100 MB+)</option></select></label>
   <label style={{display:'grid',gap:6,fontSize:12,fontWeight:650,color:'#475569'}}>Minimum size (MB)<input type="number" min="0" value={minSize} onChange={e=>setMinSize(e.target.value)} placeholder="No minimum"/></label>
   <label style={{display:'grid',gap:6,fontSize:12,fontWeight:650,color:'#475569'}}>Maximum size (MB)<input type="number" min="0" value={maxSize} onChange={e=>setMaxSize(e.target.value)} placeholder="No maximum"/></label>
   <label style={{display:'grid',gap:6,fontSize:12,fontWeight:650,color:'#475569'}}>Modified from<input type="date" value={dateFrom} onChange={e=>setDateFrom(e.target.value)}/></label>
   <label style={{display:'grid',gap:6,fontSize:12,fontWeight:650,color:'#475569'}}>Modified to<input type="date" value={dateTo} onChange={e=>setDateTo(e.target.value)}/></label>
   <label style={{display:'grid',gap:6,fontSize:12,fontWeight:650,color:'#475569'}}>Sort results<select value={sortBy} onChange={e=>setSortBy(e.target.value)}><option value="modified-desc">Newest modified</option><option value="modified-asc">Oldest modified</option><option value="name-asc">Name A–Z</option><option value="name-desc">Name Z–A</option><option value="size-desc">Largest first</option><option value="size-asc">Smallest first</option></select></label>
   <div style={{display:'flex',alignItems:'end'}}><button className="drive-secondary" onClick={clearFilters}>Clear filters</button></div>
  </div>}
  <div className="drive-breadcrumbs"><button onClick={()=>{setFolderPath([]);setQuery('');setVaultSessionUnlocked(false)}}>My files</button>{folderPath.map((folder,index)=><span key={folder.id} className="breadcrumb-part"><ChevronRight size={13}/><button onClick={()=>{const next=folderPath.slice(0,index+1);setFolderPath(next);if(!next.some(part=>getProtectedFolderIds().includes(part.id)))setVaultSessionUnlocked(false)}}>{folder.name}</button></span>)}{query&&<span className="breadcrumb-part"><ChevronRight size={13}/>Search results</span>}</div><div className="drive-selection-toolbar" style={{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap',margin:'10px 0 14px',padding:'11px 14px',background:'#fff',border:'1px solid #e5e7eb',borderRadius:12,boxShadow:'0 2px 8px rgba(15,23,42,.035)'}}>
   <label style={{display:'inline-flex',alignItems:'center',gap:8,cursor:'pointer',fontSize:13,fontWeight:650,marginRight:4}}><input type="checkbox" checked={displayFiles.length>0&&displayFiles.every(file=>selectedIds.includes(file.id))} onChange={toggleSelectAll} aria-label="Select all files in this view"/>Select all</label>
   <span style={{fontSize:13,color:'#64748b',minWidth:74}}>{selectedIds.length} selected</span>
   {selectedIds.length>0&&<>
    <button className="drive-secondary" onClick={bulkDownload} disabled={bulkBusy}><DownloadIcon size={15}/>Download</button>
    <button className="drive-secondary" onClick={()=>bulkSetLabel('favorites')} disabled={bulkBusy}><Heart size={15}/>Add to Favorites</button>
    <button className="drive-secondary" onClick={()=>bulkSetLabel('pinned')} disabled={bulkBusy}><Pin size={15}/>Pin</button>
    <button className="drive-secondary" onClick={()=>bulkSetLabel('hidden')} disabled={bulkBusy}><EyeOff size={15}/>Hide</button>
    <button className="drive-secondary" onClick={()=>{setTagTargetIds(selectedIds);setTagError('');setTagsOpen(true)}} disabled={bulkBusy}><Tags size={15}/>Manage tags</button>
    <button className="drive-secondary" onClick={()=>void bulkMove()} disabled={bulkBusy}><FolderInput size={15}/>Move</button>
    <button className="drive-secondary" onClick={confirmBulkTrash} disabled={bulkBusy}><TrashIcon size={15}/>{bulkBusy?'Working…':'Move to trash'}</button>
    <button className="drive-secondary" onClick={()=>setSelectedIds([])} disabled={bulkBusy}>Clear selection</button>
   </>}
  </div>
  {error&&<div className="drive-feedback error" role="alert"><AlertCircle size={17}/><span>{error}</span>{needsReconnect&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}
  {notice&&<div className="drive-feedback success" role="status"><CheckCircle2 size={17}/><span>{notice}</span></div>}
  {loading?<div className="drive-state"><LoaderCircle className="spin" size={22}/><span>{query?'Searching Google Drive…':'Loading your Google Drive files…'}</span></div>:error&&displayFiles.length===0?<div className="drive-state"><AlertCircle size={22}/><span>Could not load your files. Resolve the issue above and try again.</span><button className="drive-secondary" onClick={()=>void loadFiles()}>Try again</button></div>:displayFiles.length===0?<div className="drive-state empty"><FileIcon size={24}/><strong>{query?'No matching items':'This folder is empty'}</strong><span>{query?'Try another search term.':'Upload a file or create a folder to get started.'}</span></div>:view==='list'?<div className="drive-table-wrap"><table className={`drive-table files-table ${density}`}><thead><tr><th className="col-check" aria-label="Select"></th>{([['name','Name'],['owner','Owner'],['modified','Modified'],['size','Size'],['location','Location']] as const).map(([key,label])=>{const sortable=key==='name'||key==='modified'||key==='size';const active=sortable&&sortBy.startsWith(key);return <th key={key} className={`col-${key}`} aria-sort={active?(sortBy.endsWith('asc')?'ascending':'descending'):undefined}>{sortable?<button type="button" className="files-sort" onClick={()=>setSortBy(sortBy===`${key}-asc`?`${key}-desc`:`${key}-asc`)}>{label}{active?(sortBy.endsWith('asc')?' ↑':' ↓'):''}</button>:label}</th>})}<th className="col-actions" aria-label="Actions"></th></tr></thead><tbody>{displayFiles.map(file=>{const isFolder=file.mimeType===FOLDER_MIME;return <tr key={file.id} data-drive-file-id={file.id} className={isFolder?'drive-folder-row':''} onClick={isFolder&&!query?()=>openDriveFolder(file):undefined}><td><input type="checkbox" checked={selectedIds.includes(file.id)} onChange={()=>toggleSelected(file.id)} aria-label={`Select ${file.name}`} onClick={e=>e.stopPropagation()}/></td><td><div className="drive-file-name"><span className={`list-file-thumb ${fileKind(file)}`}>{file.thumbnailLink&&(fileKind(file)==='image'||fileKind(file)==='video')?<img src={file.thumbnailLink} alt="" loading="lazy" onError={e=>{e.currentTarget.style.display='none'}}/>:<FileTypeIcon file={file} size={19}/>}</span><span className="list-file-name-text" title={file.name}>{file.name}<small>{readableMimeType(file.mimeType,file.name)}</small></span>{(pinnedIds.includes(file.id)||favoriteIds.includes(file.id))&&<span className="drive-list-labels" aria-label={[pinnedIds.includes(file.id)?'Pinned':'',favoriteIds.includes(file.id)?'Favorite':''].filter(Boolean).join(', ')}>{pinnedIds.includes(file.id)&&<Pin size={13} fill="currentColor"/>}{favoriteIds.includes(file.id)&&<Heart size={13} fill="currentColor"/>}</span>}</div>{(fileTagMap[file.id]||[]).length>0&&<div style={{display:'flex',gap:5,flexWrap:'wrap',marginTop:5}}>{fileTagMap[file.id].map(tag=><span key={tag.id} style={{fontSize:10,padding:'2px 7px',borderRadius:20,background:`${tag.color}18`,color:tag.color,border:`1px solid ${tag.color}45`}}>{tag.name}</span>)}</div>}</td><td className="col-owner">{file.owners?.[0]?.me?'Me':file.owners?.[0]?.displayName||'—'}</td><td className="col-modified">{formatDate(file.modifiedTime)}</td><td className="col-size">{formatBytes(file.size)}</td><td className="col-location">{query?'—':folderPath[folderPath.length-1]?.name||'My Drive'}</td><td className="drive-row-menu-cell"><button className="drive-menu-trigger" onClick={e=>openFileMenu(e,file.id)} aria-label={`Options for ${file.name}`} disabled={busyFile===file.id}>{busyFile===file.id?<LoaderCircle size={16} className="spin"/>:<MoreVertical size={17}/>}</button></td></tr>})}</tbody></table></div>:<div className="drive-grid">{displayFiles.map(file=>{const kind=fileKind(file);return <article className="drive-grid-card" data-drive-file-id={file.id} key={file.id} style={{position:'relative',outline:selectedIds.includes(file.id)?'2px solid #7650e8':undefined,background:selectedIds.includes(file.id)?'#faf8ff':undefined}}>
   <div className={`drive-preview ${kind}`} onClick={()=>kind==='folder'?openDriveFolder(file):void runAction(file,'preview')}>
    {(file.thumbnailLink&&(kind==='image'||kind==='video'))?<><img src={file.thumbnailLink} alt={`${file.name} thumbnail`} loading="lazy" onError={e=>{e.currentTarget.hidden=true;const parent=e.currentTarget.parentElement;if(parent){const fallback=parent.querySelector('.preview-thumbnail-fallback') as HTMLElement|null;if(fallback)fallback.hidden=false;const play=parent.querySelector('.preview-play') as HTMLElement|null;if(play)play.hidden=true}}}/>{kind==='video'&&<span className="preview-play">▶</span>}<div hidden className={`preview-file-icon preview-thumbnail-fallback ${kind}`}><FileTypeIcon file={file} size={40}/></div></>:<div className={`preview-file-icon ${kind}`}><FileTypeIcon file={file} size={kind==='pdf'?36:40}/></div>}
   </div>
   <div className="drive-grid-info"><strong title={file.name} onClick={()=>kind==='folder'?openDriveFolder(file):void runAction(file,'preview')}>{file.name}</strong>{(pinnedIds.includes(file.id)||favoriteIds.includes(file.id))&&<span className="drive-grid-labels" aria-label={[pinnedIds.includes(file.id)?'Pinned':'',favoriteIds.includes(file.id)?'Favorite':''].filter(Boolean).join(', ')}>{pinnedIds.includes(file.id)&&<Pin size={13} fill="currentColor" strokeWidth={2.5}/ >}{favoriteIds.includes(file.id)&&<Heart size={13} fill="currentColor" strokeWidth={2.5}/>}</span>}</div>
   <small className="drive-grid-meta">{kind==='folder'?formatDate(file.modifiedTime):<>{formatBytes(file.size)} <span aria-hidden="true">·</span> {formatDate(file.modifiedTime)}</>}</small>{(fileTagMap[file.id]||[]).length>0&&<div style={{display:'flex',gap:5,flexWrap:'wrap',padding:'0 12px 10px'}}>{fileTagMap[file.id].map(tag=><span key={tag.id} style={{fontSize:10,padding:'3px 8px',borderRadius:20,background:`${tag.color}18`,color:tag.color,border:`1px solid ${tag.color}45`}}>{tag.name}</span>)}</div>}
   <button className="drive-menu-trigger grid-card-menu" style={{position:'absolute',top:8,right:8,zIndex:3}} onClick={e=>openFileMenu(e,file.id)} aria-label={`Options for ${file.name}`}><MoreVertical size={17}/></button><label className="grid-card-select" style={{position:'absolute',top:8,left:8,zIndex:3,display:'flex',alignItems:'center',justifyContent:'center',width:26,height:26,cursor:'pointer'}} title={`Select ${file.name}`}><input type="checkbox" checked={selectedIds.includes(file.id)} onChange={()=>toggleSelected(file.id)} aria-label={`Select ${file.name}`} onClick={e=>e.stopPropagation()}/></label>
   
  </article>})}</div>}
  {(uploading||uploadJobs.length>0)&&<aside className="drive-upload-float" role="status" aria-live="polite">
    <div className="drive-upload-float-head"><div className="drive-upload-float-title"><span className="drive-upload-live-dot"/><strong>{uploading?(uploadPaused?'Uploads paused':'Uploading files'):'Upload activity'}</strong><small>{uploadJobs.filter(j=>j.status==='done').length}/{uploadJobs.length} complete</small></div><div className="drive-upload-head-actions"><label className="drive-upload-sound" title={soundEnabled?'Mute activity sounds':'Enable activity sounds'}><input type="checkbox" checked={soundEnabled} onChange={e=>setSoundEnabled(e.target.checked)}/><span>♪</span></label>{uploading&&<><button className="drive-upload-pause" onClick={toggleUploadPause} title={uploadPaused?'Resume':'Pause'} aria-label={uploadPaused?'Resume uploads':'Pause uploads'}>{uploadPaused?<Play size={15}/>:<Pause size={15}/>}</button><button className="drive-upload-cancel" onClick={cancelUploads} title="Cancel uploads" aria-label="Cancel uploads"><X size={15}/></button></>}</div></div>
    <div className="drive-upload-queue">{uploadJobs.map(job=><div className={`drive-upload-job ${job.status}`} key={job.id}><div className="drive-upload-job-top"><span title={job.name}>{job.name}</span><b>{job.status==='done'?'✓ Done':job.status==='queued'?'Queued':job.status==='paused'?'Paused':job.status==='cancelled'?'Cancelled':job.status==='error'?'Failed':`${job.percent}%`}</b></div><div className="drive-upload-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.percent}><i style={{width:`${job.percent}%`}}/></div><div className="drive-upload-job-meta"><span>{formatBytes(String(job.uploadedBytes))} / {formatBytes(String(job.size))}</span>{job.status==='uploading'&&<span>{(job.speed/1024/1024).toFixed(2)} MB/s</span>}{job.status==='error'&&<span title={job.message}>{job.message}</span>}</div></div>)}</div>
    {uploading&&<div className="drive-upload-stats"><span>Current speed <b>{uploadSpeed>0?`${(uploadSpeed/1024/1024).toFixed(2)} MB/s`:'—'}</b></span><span>Network <b>{networkSpeed!==null?`${networkSpeed.toFixed(1)} Mbps est.`:'Not reported'}</b></span></div>}
    <div className="drive-upload-foot"><span>{uploading?(uploadPaused?'Paused after current chunk':`Processing ${uploadFileName}`):'Activity history'}</span><button onClick={()=>setUploadJobs([])} disabled={uploading}>Clear</button></div>
  </aside>}
  {activeMenu&&menuPosition&&createPortal(<div className="drive-context-menu drive-floating-menu" style={{position:'fixed',top:menuPosition.top,left:menuPosition.left,width:240,zIndex:10000,maxHeight:'min(380px, calc(100vh - 24px))',overflowY:'auto'}} onClick={e=>e.stopPropagation()}>{menuItems.map(item=>{const file=files.find(entry=>entry.id===activeMenu);const active=item.id==='favorite'?favoriteIds.includes(activeMenu):item.id==='pin'?pinnedIds.includes(activeMenu):item.id==='hide'?hiddenIds.includes(activeMenu):false;const label=item.id==='favorite'?(active?'Remove from Favorites':'Add to Favorites'):item.id==='pin'?(active?'Unpin item':'Pin item'):item.id==='hide'?(active?'Unhide item':'Hide in Hidden Vault'):item.label;const Icon=item.icon;return <button key={item.id} onClick={()=>{if(file)void runAction(file,item.id)}}><Icon size={15}/>{label}</button>})}</div>,document.body)}
  {storageOpen&&<div className="drive-preview-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setStorageOpen(false)}}><section className="drive-preview-modal" role="dialog" aria-modal="true" aria-label="Storage Analyzer" style={{width:'min(900px,calc(100vw - 32px))',height:'min(820px,calc(100vh - 32px))',display:'flex',flexDirection:'column'}}><style>{`.storage-analyzer-header{box-sizing:border-box!important;position:relative!important;inset:auto!important;width:100%;min-height:78px;display:flex!important;flex-direction:row!important;flex-wrap:nowrap!important;align-items:center!important;justify-content:space-between!important;gap:16px;padding:14px 20px!important;margin:0!important;border:0!important;border-bottom:1px solid #e8eaf0!important;background:#fff!important;flex-shrink:0}.storage-analyzer-heading{min-width:0;display:flex;flex-direction:column;align-items:flex-start;gap:5px}.storage-analyzer-controls{position:static!important;inset:auto!important;transform:none!important;margin:0 0 0 auto!important;display:flex!important;flex-direction:row!important;align-items:center!important;justify-content:flex-end!important;gap:10px;flex:0 0 auto;white-space:nowrap}.storage-analyzer-rescan{appearance:none!important;position:static!important;inset:auto!important;transform:none!important;margin:0!important;min-width:108px;height:40px;padding:0 16px!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:8px;border:1px solid #6842d8!important;border-radius:10px!important;background:linear-gradient(135deg,#7048e8,#8758ed)!important;color:#fff!important;font:600 13px/1 inherit!important;letter-spacing:.01em;white-space:nowrap;cursor:pointer;box-shadow:0 3px 8px rgba(112,72,232,.20);transition:transform .15s ease,box-shadow .15s ease,filter .15s ease}.storage-analyzer-rescan:hover:not(:disabled){filter:brightness(1.06);transform:translateY(-1px)!important;box-shadow:0 5px 12px rgba(112,72,232,.27)}.storage-analyzer-rescan:active:not(:disabled){transform:translateY(0)!important;box-shadow:0 2px 5px rgba(112,72,232,.18)}.storage-analyzer-rescan:focus-visible,.storage-analyzer-close:focus-visible{outline:3px solid rgba(112,72,232,.28)!important;outline-offset:2px}.storage-analyzer-rescan:disabled{opacity:.65;cursor:wait}.storage-analyzer-close{appearance:none!important;position:static!important;inset:auto!important;transform:none!important;margin:0!important;width:40px!important;height:40px!important;min-width:40px!important;padding:0!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;border:1px solid #e2e8f0!important;border-radius:10px!important;background:#fff!important;color:#64748b!important;cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease}.storage-analyzer-close:hover{background:#f8fafc!important;border-color:#cbd5e1!important;color:#1e293b!important}@media(max-width:520px){.storage-analyzer-header{padding:12px 14px!important;gap:8px}.storage-analyzer-rescan{min-width:40px;width:40px;padding:0!important;font-size:0!important}.storage-analyzer-rescan svg{flex-shrink:0}.storage-analyzer-controls{gap:7px}}`}</style><header className="storage-analyzer-header"><div className="storage-analyzer-heading"><strong style={{display:'flex',alignItems:'center',fontSize:15,lineHeight:1.3,whiteSpace:'nowrap',color:'#1e293b'}}><HardDrive size={19} style={{flexShrink:0,marginRight:8}}/>Storage Analyzer</strong><small style={{display:'block',fontSize:11,lineHeight:1.4,color:'#64748b'}}>Analyze files stored in your Google Drive</small></div><div className="storage-analyzer-controls"><button type="button" className="storage-analyzer-rescan" onClick={()=>void scanStorage()} disabled={storageScanning} aria-label={storageScanning?'Rescanning Google Drive':'Rescan Google Drive'}><RefreshCw size={15} className={storageScanning?'spin':''}/>{storageScanning?'Scanning…':'Rescan'}</button><button type="button" className="storage-analyzer-close" onClick={()=>setStorageOpen(false)} aria-label="Close Storage Analyzer" title="Close"><X size={19}/></button></div></header><div style={{padding:20,overflowY:'auto',flex:1,background:'#f8fafc'}}>{storageError&&<div className="drive-feedback error"><AlertCircle size={16}/>{storageError}</div>}<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:12,marginBottom:18}}>{driveQuota?.storageQuota?.limit&&<div style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:14,padding:16,gridColumn:'1 / -1'}}><div style={{display:'flex',justifyContent:'space-between',gap:12,alignItems:'baseline',flexWrap:'wrap'}}><span style={{fontSize:12,color:'#64748b'}}>Google account storage</span><strong style={{fontSize:16,color:'#1e293b'}}>{formatBytes(driveQuota.storageQuota.usage||'0')} used of {formatBytes(driveQuota.storageQuota.limit)}</strong></div><div style={{height:11,marginTop:12,borderRadius:99,background:'#e9edf4',overflow:'hidden'}}><div style={{height:'100%',width:`${Math.min(100,Number(driveQuota.storageQuota.usage||0)/Math.max(1,Number(driveQuota.storageQuota.limit))*100)}%`,background:'linear-gradient(90deg,#7048e8,#9b7af5)',borderRadius:99}}/></div><small style={{display:'block',marginTop:8,color:'#64748b'}}>{(Number(driveQuota.storageQuota.usage||0)/Math.max(1,Number(driveQuota.storageQuota.limit))*100).toFixed(1)}% used · {formatBytes(String(Math.max(0,Number(driveQuota.storageQuota.limit)-Number(driveQuota.storageQuota.usage||0))))} available</small></div>}<div style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:14,padding:16}}><span style={{fontSize:12,color:'#64748b'}}>Known file storage</span><strong style={{display:'block',fontSize:25,marginTop:8,color:'#1e293b'}}>{formatBytes(String(storageBytes))}</strong></div><div style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:14,padding:16}}><span style={{fontSize:12,color:'#64748b'}}>Files scanned</span><strong style={{display:'block',fontSize:25,marginTop:8,color:'#1e293b'}}>{storageFiles.length.toLocaleString()}</strong></div><div style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:14,padding:16}}><span style={{fontSize:12,color:'#64748b'}}>Largest file</span><strong style={{display:'block',fontSize:18,marginTop:8,color:'#1e293b'}}>{largestFiles[0]?formatBytes(largestFiles[0].size):'—'}</strong><small style={{display:'block',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',color:'#64748b'}}>{largestFiles[0]?.name||'No file data'}</small></div></div>{storageScanning&&<div className="drive-feedback" style={{marginBottom:16}}><LoaderCircle size={16} className="spin"/>{storageProgress}</div>}{!storageScanning&&storageProgress&&<p style={{fontSize:12,color:'#64748b',margin:'0 0 16px'}}>{storageProgress}</p>}<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(280px,1fr))',gap:16}}><section style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:14,padding:16}}><h3 style={{display:'flex',alignItems:'center',gap:8,fontSize:14,margin:'0 0 14px'}}><PieChart size={16}/>Storage by file type</h3>{storageCategories.length?storageCategories.map(item=><div key={item.name} style={{marginBottom:13}}><div style={{display:'flex',justifyContent:'space-between',fontSize:12,marginBottom:6}}><strong>{item.name}</strong><span>{formatBytes(String(item.bytes))} · {item.count}</span></div><div style={{height:7,borderRadius:9,background:'#eef2f7',overflow:'hidden'}}><div style={{height:'100%',width:`${storageBytes?Math.max(1,item.bytes/storageBytes*100):0}%`,background:'#7953e8',borderRadius:9}}/></div></div>):<p style={{fontSize:13,color:'#64748b'}}>Run a scan to see file-type usage.</p>}</section><section style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:14,padding:16}}><h3 style={{display:'flex',alignItems:'center',gap:8,fontSize:14,margin:'0 0 12px'}}><BarChart3 size={16}/>Largest files</h3>{largestFiles.length?largestFiles.map((file,index)=><div key={file.id} style={{display:'flex',gap:10,alignItems:'center',padding:'9px 0',borderBottom:'1px solid #f1f5f9'}}><span style={{fontSize:11,color:'#94a3b8',width:18}}>{index+1}</span><div style={{minWidth:0,flex:1}}><strong style={{display:'block',fontSize:12,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{file.name}</strong><small style={{color:'#64748b'}}>{formatBytes(file.size)}</small></div></div>):<p style={{fontSize:13,color:'#64748b'}}>No sized files found.</p>}</section><section style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:14,padding:16,gridColumn:'1 / -1'}}><h3 style={{fontSize:14,margin:'0 0 12px'}}>Oldest modified files</h3>{oldFiles.length?oldFiles.map(file=><div key={file.id} style={{display:'flex',justifyContent:'space-between',gap:12,padding:'9px 0',borderBottom:'1px solid #f1f5f9'}}><span style={{fontSize:12,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{file.name}</span><span style={{fontSize:12,color:'#64748b',whiteSpace:'nowrap'}}>{formatDate(file.modifiedTime)}</span></div>):<p style={{fontSize:13,color:'#64748b'}}>No modified-date information available.</p>}</section></div><p style={{fontSize:11,color:'#94a3b8',lineHeight:1.5,marginTop:16}}>Google account storage is the official quota reported by Google Drive and may include Gmail, Google Photos, and Drive data. Known file storage below is only the scanned My Drive file total and may differ.</p></div></section></div>}
  {duplicatesOpen&&<div className="drive-preview-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setDuplicatesOpen(false)}}><section className="drive-preview-modal" role="dialog" aria-modal="true" aria-label="Duplicate File Finder" style={{width:'min(980px,calc(100vw - 32px))',height:'min(820px,calc(100vh - 32px))',display:'flex',flexDirection:'column'}}><style>{`.duplicate-finder-header{box-sizing:border-box!important;position:relative!important;inset:auto!important;width:100%;min-height:78px;display:flex!important;flex-direction:row!important;flex-wrap:nowrap!important;align-items:center!important;justify-content:space-between!important;gap:16px;padding:14px 20px!important;margin:0!important;border:0!important;border-bottom:1px solid #e8eaf0!important;background:#fff!important;flex:0 0 auto}.duplicate-finder-heading{min-width:0;display:flex;flex-direction:column;align-items:flex-start;gap:5px}.duplicate-finder-title{display:flex;align-items:center;gap:8px;color:#1e293b;font-size:15px;line-height:1.3;font-weight:700;white-space:nowrap}.duplicate-finder-subtitle{display:block;color:#64748b;font-size:11px;line-height:1.4}.duplicate-finder-controls{position:static!important;inset:auto!important;transform:none!important;margin:0 0 0 auto!important;display:flex!important;flex:0 0 auto;flex-direction:row!important;align-items:center!important;justify-content:flex-end!important;gap:10px;white-space:nowrap}.duplicate-finder-rescan{appearance:none!important;position:static!important;inset:auto!important;transform:none!important;margin:0!important;min-width:108px;height:40px;padding:0 16px!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:8px;border:1px solid #6842d8!important;border-radius:10px!important;background:linear-gradient(135deg,#7048e8,#8758ed)!important;color:#fff!important;font:600 13px/1.2 inherit!important;white-space:nowrap;cursor:pointer;box-shadow:0 3px 8px rgba(112,72,232,.20);transition:transform .15s ease,box-shadow .15s ease,filter .15s ease}.duplicate-finder-rescan:hover:not(:disabled){filter:brightness(1.06);transform:translateY(-1px)!important;box-shadow:0 5px 12px rgba(112,72,232,.27)}.duplicate-finder-rescan:disabled{opacity:.65;cursor:wait}.duplicate-finder-close{appearance:none!important;position:static!important;inset:auto!important;transform:none!important;margin:0!important;width:40px!important;height:40px!important;min-width:40px!important;padding:0!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;border:1px solid #e2e8f0!important;border-radius:10px!important;background:#fff!important;color:#64748b!important;cursor:pointer}.duplicate-finder-close:hover{background:#f8fafc!important;border-color:#cbd5e1!important;color:#1e293b!important}.duplicate-finder-rescan:focus-visible,.duplicate-finder-close:focus-visible{outline:3px solid rgba(112,72,232,.28)!important;outline-offset:2px}@media(max-width:520px){.duplicate-finder-header{padding:12px 14px!important;gap:8px}.duplicate-finder-subtitle{max-width:190px}.duplicate-finder-rescan{min-width:40px;width:40px;padding:0!important;font-size:0!important}.duplicate-finder-controls{gap:7px}}`}</style><header className="duplicate-finder-header"><div className="duplicate-finder-heading"><strong className="duplicate-finder-title"><CopyCheck size={18}/>Duplicate File Finder</strong><small className="duplicate-finder-subtitle">Find repeated files in your Google Drive without deleting anything automatically.</small></div><div className="duplicate-finder-controls"><button type="button" className="duplicate-finder-rescan" onClick={()=>void scanDuplicates()} disabled={duplicateScanning}><RefreshCw size={15} className={duplicateScanning?'spin':''}/>{duplicateScanning?'Scanning…':'Rescan'}</button><button type="button" className="duplicate-finder-close" onClick={()=>setDuplicatesOpen(false)} aria-label="Close Duplicate File Finder" title="Close"><X size={19}/></button></div></header><div style={{padding:18,overflowY:'auto',flex:1,background:'#f8fafc'}}>{duplicateError&&<div className="drive-feedback error"><AlertCircle size={16}/>{duplicateError}</div>}{duplicateScanning?<div className="drive-state"><LoaderCircle className="spin" size={24}/>Scanning Google Drive file metadata…</div>:<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:12,marginBottom:16}}><div style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:12,padding:15}}><small style={{color:'#64748b'}}>Files scanned</small><strong style={{display:'block',fontSize:24,marginTop:6}}>{duplicateFiles.length.toLocaleString()}</strong></div><div style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:12,padding:15}}><small style={{color:'#64748b'}}>Duplicate groups</small><strong style={{display:'block',fontSize:24,marginTop:6}}>{duplicateGroups.length.toLocaleString()}</strong></div><div style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:12,padding:15}}><small style={{color:'#64748b'}}>Potential recoverable space</small><strong style={{display:'block',fontSize:24,marginTop:6}}>{formatBytes(String(duplicateRecoverable))}</strong></div></div><div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',marginBottom:14}}><div style={{display:'flex',gap:8,flexWrap:'wrap'}}>{(['all','exact','potential'] as const).map(filter=><button key={filter} className={duplicateFilter===filter?'drive-primary':'drive-secondary'} onClick={()=>setDuplicateFilter(filter)}>{filter==='all'?'All matches':filter==='exact'?'Exact matches':'Potential matches'}</button>)}</div><button className="drive-secondary" onClick={()=>void trashDuplicateSelection()} disabled={!duplicateSelected.length||duplicateBusy}><Trash2 size={15}/>{duplicateBusy?'Moving…':`Move selected to Trash (${duplicateSelected.length})`}</button></div>{duplicateTruncated&&<div className="drive-feedback" style={{marginBottom:12}}>Scan limit reached (10,000 files). Results may be incomplete.</div>}{duplicateGroups.length===0?<div className="drive-state empty"><ShieldCheck size={28}/><strong>No duplicates found</strong><span>{duplicateFiles.length?'No matches in this filter.':'Run a scan to inspect your Drive.'}</span></div>:duplicateGroups.map((group,index)=><section key={`${group.kind}-${index}`} style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:12,marginBottom:12,overflow:'hidden'}}><div style={{display:'flex',justifyContent:'space-between',gap:12,padding:'12px 14px',borderBottom:'1px solid #eef2f7',alignItems:'center'}}><div><strong style={{fontSize:13}}>{group.kind==='exact'?'Exact content match':'Potential match'}</strong><small style={{display:'block',color:'#64748b',marginTop:3}}>{group.files.length} files · {formatBytes(String(group.bytes))} estimated reclaimable</small></div><span style={{fontSize:11,padding:'5px 8px',borderRadius:20,background:group.kind==='exact'?'#ecfdf5':'#fff7ed',color:group.kind==='exact'?'#047857':'#c2410c'}}>{group.kind==='exact'?'MD5 checksum match':'Name + size match'}</span></div>{group.files.map((file,fileIndex)=><label key={file.id} style={{display:'flex',alignItems:'center',gap:10,padding:'11px 14px',borderBottom:'1px solid #f1f5f9',cursor:'pointer'}}><input type="checkbox" checked={duplicateSelected.includes(file.id)} onChange={()=>setDuplicateSelected(current=>current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id])}/><FileTypeIcon file={file as DriveFile} size={18}/><span style={{minWidth:0,flex:1}}><strong style={{display:'block',fontSize:12,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{file.name}</strong><small style={{display:'block',color:'#64748b',marginTop:3}}>{formatBytes(file.size)} · Modified {formatDate(file.modifiedTime)} · Folder ID: {file.parents?.[0]||'My Drive root'}{fileIndex===0?' · First copy (review before keeping)':''}</small></span>{file.webViewLink&&<a href={file.webViewLink} target="_blank" rel="noreferrer" onClick={e=>e.stopPropagation()} style={{fontSize:12,color:'#6842d8'}}>Open</a>}</label>)}</section>)}<p style={{fontSize:11,color:'#64748b',lineHeight:1.5}}>Exact matches use Google's MD5 content checksum and file size. Potential matches use only matching names and sizes and are not proof of identical content. Google Workspace documents may not expose checksums. Nothing is deleted unless you select files and choose Move to Trash. Verify each group and keep at least one copy.</p></>}</div></section></div>}
  {activityOpen&&<div className="drive-preview-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setActivityOpen(false)}}><section className="drive-preview-modal" role="dialog" aria-modal="true" aria-label="Activity History" style={{width:'min(760px,calc(100vw - 32px))',height:'min(760px,calc(100vh - 32px))',display:'flex',flexDirection:'column'}}><header><div><strong><Activity size={18} style={{verticalAlign:'middle',marginRight:8}}/>Activity History</strong><small>Your recent Doc Vault actions</small></div><div style={{display:'flex',gap:8}}><button type="button" className="drive-secondary" onClick={()=>void refreshActivity()} disabled={activityLoading} title="Reload the latest activity" aria-label="Refresh activity history" style={{display:"inline-flex",alignItems:"center",justifyContent:"center",gap:8,minHeight:38,padding:"0 13px",whiteSpace:"nowrap",borderRadius:9,fontWeight:600}}><RefreshCw size={14} className={activityLoading?'spin':''}/>{activityLoading?'Refreshing…':'Refresh activity'}</button><button onClick={()=>setActivityOpen(false)} aria-label="Close Activity History"><X size={20}/></button></div></header><div style={{padding:18,overflowY:'auto',flex:1,background:'#f8fafc'}}><div style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) 170px',gap:10,marginBottom:18}}><label className="drive-global-search"><Search size={16}/><input value={activityQuery} onChange={e=>setActivityQuery(e.target.value)} placeholder="Search activity by file name…"/></label><select value={activityFilter} onChange={e=>setActivityFilter(e.target.value)} aria-label="Filter activity by action" style={{border:'1px solid #e2e8f0',borderRadius:10,padding:'9px 10px',background:'#fff'}}><option value="all">All actions</option>{['upload','create_folder','rename','copy','trash','restore','delete','move','share'].map(a=><option key={a} value={a}>{activityLabel(a)}</option>)}</select></div>{activityError&&<div className="drive-feedback error"><AlertCircle size={16}/>{activityError}</div>}{activityLoading?<div className="drive-state"><LoaderCircle className="spin" size={22}/>Loading activity…</div>:filteredActivities.length===0?<div className="drive-state empty"><Clock3 size={26}/><strong>No activity found</strong><span>{activities.length?'Try a different search or action filter.':'Actions performed after Activity History is enabled will appear here.'}</span></div>:['Today','Yesterday','Last 7 days','Older'].map(group=>{const rows=filteredActivities.filter(item=>activityGroup(item.created_at)===group);return rows.length?<section key={group} style={{marginBottom:22}}><h3 style={{fontSize:13,color:'#64748b',margin:'0 0 10px',fontWeight:700}}>{group}</h3><div style={{background:'#fff',border:'1px solid #e5e7eb',borderRadius:12,overflow:'hidden'}}>{rows.map(item=><div key={item.id} style={{display:'flex',alignItems:'center',gap:12,padding:'13px 15px',borderBottom:'1px solid #f1f5f9'}}><span style={{width:34,height:34,borderRadius:10,display:'grid',placeItems:'center',background:'#f1edff',color:'#7650e8'}}><Activity size={16}/></span><div style={{minWidth:0,flex:1}}><strong style={{fontSize:13,color:'#1e293b'}}>{activityLabel(item.action)} <span style={{fontWeight:600}}>{item.file_name}</span></strong><small style={{display:'block',color:'#64748b',marginTop:4}}>{new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(item.created_at))}</small></div><span style={{fontSize:11,color:'#64748b',textTransform:'capitalize'}}>{item.action.replace('_',' ')}</span></div>)}</div></section>:null})}</div><footer style={{padding:'10px 18px',borderTop:'1px solid #e5e7eb',fontSize:12,color:'#64748b'}}>Showing up to 300 recent actions. History is stored securely in your Doc Vault database.</footer></section></div>}
  {vaultPinPrompt&&<div className="dv-modal-backdrop" role="presentation"><section className="dv-modal dv-modal-v2" role="dialog" aria-modal="true" aria-labelledby="drive-vault-pin-title" style={{width:'min(420px,calc(100vw - 32px))'}}><DriveModalHeader icon={<ShieldCheck size={20}/>} title="Secure Vault verification" description="This folder is protected. Enter your Secure Vault PIN to continue." titleId="drive-vault-pin-title" onClose={()=>{setVaultPinPrompt(false);setVaultPinDraft('');pendingVaultAction.current=null}}/><form onSubmit={event=>{event.preventDefault();void submitDriveVaultPin()}} style={{display:'grid',gap:12,padding:'18px 22px 22px'}}><label htmlFor="drive-vault-pin" style={{fontSize:12,fontWeight:650,color:'#475569'}}>Six-digit PIN</label><input id="drive-vault-pin" type="password" inputMode="numeric" autoComplete="off" maxLength={6} autoFocus value={vaultPinDraft} onChange={event=>setVaultPinDraft(event.target.value.replace(/\D/g,'').slice(0,6))} placeholder="••••••" style={{height:44,padding:'0 13px',border:'1px solid #dce2ea',borderRadius:9,fontSize:18,letterSpacing:'.25em'}}/>{vaultPinError&&<div className="drive-feedback error" role="alert"><AlertCircle size={15}/>{vaultPinError}</div>}<div style={{display:'flex',justifyContent:'flex-end',gap:9}}><button type="button" className="dv-modal-secondary" onClick={()=>{setVaultPinPrompt(false);setVaultPinDraft('');pendingVaultAction.current=null}}>Cancel</button><button type="submit" className="dv-modal-primary" disabled={vaultPinBusy||vaultPinDraft.length!==6}>{vaultPinBusy?'Verifying…':'Unlock folder'}</button></div></form></section></div>}
  {previewFile&&<div className="drive-preview-backdrop" role="presentation" onClick={()=>{setPreviewFile(null);setPreviewImageUrl('');setPreviewError('')}}><section className="drive-preview-modal" role="dialog" aria-modal="true" aria-label={`Preview ${previewFile.name}`} onClick={e=>e.stopPropagation()}><header><div><strong>{previewFile.name}</strong><small>File preview</small></div><button onClick={()=>{setPreviewFile(null);setPreviewImageUrl('');setPreviewError('')}} aria-label="Close preview"><X size={20}/></button></header><div className={`drive-preview-body viewer-${fileKind(previewFile)}`}>{fileKind(previewFile)==='image'?(previewLoading?<div className="preview-unavailable"><LoaderCircle className="spin" size={34}/><strong>Loading image preview…</strong></div>:previewImageUrl?<img src={previewImageUrl} alt={previewFile.name}/>:<div className="preview-unavailable"><FileTypeIcon file={previewFile} size={46}/><strong>{previewError||'Image preview could not be loaded.'}</strong><p>You can still open the original image in Google Drive.</p><button className="drive-primary" onClick={()=>window.open(previewFile.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(previewFile.id)}/view`,'_blank','noopener,noreferrer')}>Open in Google Drive <ExternalLink size={15}/></button></div>):['pdf','video','audio','doc','sheet','slides'].includes(fileKind(previewFile))?<iframe title={`Preview ${previewFile.name}`} allow="autoplay; fullscreen" src={`https://drive.google.com/file/d/${encodeURIComponent(previewFile.id)}/preview`}/>:<div className="preview-unavailable"><FileTypeIcon file={previewFile} size={46}/><strong>Preview is not available for this file</strong><p>You can still open the original file in Google Drive.</p><button className="drive-primary" onClick={()=>window.open(previewFile.webViewLink||`https://drive.google.com/file/d/${previewFile.id}/view`,'_blank','noopener,noreferrer')}>Open in Google Drive <ExternalLink size={15}/></button></div>}</div></section></div>}
  {tagsOpen&&<div className="dv-modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setTagsOpen(false)}}><section className="dv-modal dv-modal-v2" role="dialog" aria-modal="true" aria-labelledby="dv-tags-title" style={{width:'min(520px,calc(100vw - 28px))',display:'flex',flexDirection:'column',overflow:'hidden',maxHeight:'min(82vh,680px)'}}><DriveModalHeader icon={<Tags size={20}/>} title="Manage tags" description={tagTargetIds.length===1?'Choose which tags are attached to this file.':`Choose tags to apply to ${tagTargetIds.length} selected items.`} titleId="dv-tags-title" onClose={()=>setTagsOpen(false)}/><div className="dv-modal-content" style={{display:'grid',gap:12,overflowY:'auto',minHeight:0,flex:'1 1 auto'}}>{tagError&&<div className="drive-feedback error"><AlertCircle size={15}/>{tagError}</div>}<div><strong className="dv-v2-section-label">Available tags</strong><p className="dv-v2-help">Select a tag to apply it. Clear the checkbox to remove it.</p>{fileTags.length===0?<p style={{fontSize:12,color:'#64748b'}}>No tags yet. Use Manage labels to create one.</p>:<div style={{display:'grid',gap:8}}>{fileTags.map(tag=>{const allAssigned=tagTargetIds.length>0&&tagTargetIds.every(id=>(fileTagMap[id]||[]).some(item=>item.id===tag.id));return <label key={tag.id} className="dv-v2-tag-row" style={{cursor:tagBusy?'wait':'pointer'}}><input type="checkbox" checked={allAssigned} disabled={tagBusy} onChange={async()=>{setTagBusy(true);setTagError('');try{await setFilesForTag(tag.id,tagTargetIds,!allAssigned);setFileTagMap(await listFileTagAssignments(files.map(file=>file.id)))}catch(e){setTagError(readableError(e))}finally{setTagBusy(false)}}}/><span style={{width:11,height:11,borderRadius:4,background:tag.color,flex:'0 0 auto',boxShadow:'0 0 0 3px rgba(15,23,42,.04)'}}/><span className="dv-v2-tag-name">{tag.name}</span><span className="dv-v2-tag-status">{allAssigned?'Applied':'Not applied'}</span></label>})}</div>}</div></div><footer className="dv-modal-footer" style={{flex:'0 0 auto',alignItems:'center'}}><button type="button" className="dv-modal-secondary" style={{marginRight:'auto'}} onClick={()=>{setEditingTagId(null);setTagNameDraft('');setTagColorDraft('#7650e8');setTagError('');setLabelManagerOpen(true)}}>Manage labels</button><button className="dv-modal-secondary" onClick={()=>setTagsOpen(false)}>Done</button></footer></section></div>}
  {labelManagerOpen&&<div className="dv-modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setLabelManagerOpen(false)}}><section className="dv-modal dv-modal-v2" role="dialog" aria-modal="true" aria-labelledby="dv-label-manager-title" style={{width:'min(520px,calc(100vw - 28px))',display:'flex',flexDirection:'column',overflow:'hidden',maxHeight:'min(82vh,680px)'}}><DriveModalHeader icon={<Tags size={20}/>} title="Manage labels" description="Create and maintain reusable labels for organising your files." titleId="dv-label-manager-title" onClose={()=>setLabelManagerOpen(false)}/><div className="dv-modal-content" style={{display:'grid',gap:14,overflowY:'auto',minHeight:0,flex:'1 1 auto'}}>{tagError&&<div className="drive-feedback error"><AlertCircle size={15}/>{tagError}</div>}<div><strong className="dv-v2-section-label">Your labels</strong>{fileTags.length===0?<p style={{fontSize:12,color:'#64748b'}}>No labels created yet.</p>:<div style={{display:'grid',gap:8}}>{fileTags.map(tag=><div key={tag.id} className="dv-v2-tag-row" style={{display:'flex',alignItems:'center',gap:10,minHeight:54,padding:'9px 12px',border:'1px solid #e8eaf0',borderRadius:12,background:'#fff',boxSizing:'border-box'}}><span style={{width:12,height:12,borderRadius:4,background:tag.color,flex:'0 0 12px',boxShadow:'0 0 0 3px rgba(15,23,42,.04)'}}/><strong className="dv-v2-tag-name" style={{flex:'1 1 auto',minWidth:0,fontSize:13,fontWeight:650,color:'#1e293b',overflowWrap:'anywhere'}}>{tag.name}</strong><button type="button" className="dv-v2-tag-action" style={{appearance:'none',border:'1px solid #e2e8f0',borderRadius:8,background:'#f8fafc',color:'#475569',padding:'7px 12px',fontSize:12,fontWeight:600,cursor:'pointer',lineHeight:1.2}} onClick={()=>{setEditingTagId(tag.id);setTagNameDraft(tag.name);setTagColorDraft(tag.color)}}>Edit</button><button type="button" className="dv-v2-tag-action" style={{appearance:'none',border:'1px solid #fee2e2',borderRadius:8,background:'#fff7f7',color:'#b42318',padding:'7px 12px',fontSize:12,fontWeight:600,cursor:'pointer',lineHeight:1.2}} onClick={async()=>{if(!window.confirm(`Delete the label “${tag.name}”? It will be removed from all files.`))return;setTagBusy(true);setTagError('');try{await deleteFileTag(tag.id);setFileTags(await listFileTags());setFileTagMap(await listFileTagAssignments(files.map(file=>file.id)));setEditingTagId(null);setTagNameDraft('')}catch(e){setTagError(readableError(e))}finally{setTagBusy(false)}}} disabled={tagBusy}>Delete</button></div>)}</div>}</div><div style={{borderTop:'1px solid #e5e7eb',paddingTop:14}}><strong style={{fontSize:12,display:'block',marginBottom:9}}>{editingTagId?'Edit label':'Create a label'}</strong><div style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) 42px auto',gap:8,alignItems:'center'}}><input value={tagNameDraft} maxLength={32} onChange={e=>setTagNameDraft(e.target.value)} placeholder="e.g. Work, Important, Finance" aria-label="Label name"/><input type="color" value={tagColorDraft} onChange={e=>setTagColorDraft(e.target.value)} aria-label="Label colour" style={{width:48,height:40,padding:3}}/><button type="button" className="drive-primary" disabled={tagBusy||!tagNameDraft.trim()} onClick={async()=>{setTagBusy(true);setTagError('');try{if(editingTagId)await updateFileTag(editingTagId,{name:tagNameDraft.trim(),color:tagColorDraft});else await createFileTag({name:tagNameDraft.trim(),color:tagColorDraft});setFileTags(await listFileTags());setFileTagMap(await listFileTagAssignments(files.map(file=>file.id)));setTagNameDraft('');setEditingTagId(null)}catch(e){setTagError(readableError(e))}finally{setTagBusy(false)}}}>{tagBusy?'Saving…':editingTagId?'Save changes':'Create label'}</button></div>{editingTagId&&<button type="button" className="drive-secondary" style={{marginTop:9}} onClick={()=>{setEditingTagId(null);setTagNameDraft('');setTagColorDraft('#7650e8')}}>Cancel editing</button>}</div></div><footer className="dv-modal-footer" style={{flex:'0 0 auto'}}><button type="button" className="dv-modal-secondary" style={{marginRight:'auto'}} onClick={()=>setLabelManagerOpen(false)}>Back to tags</button><button type="button" className="dv-modal-secondary" onClick={()=>setLabelManagerOpen(false)}>Done</button></footer></section></div>}
  {movePicker&&<div className="dv-modal-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget&&!movePicker.busy)setMovePicker(undefined)}}><section className="dv-modal dv-modal-v2" role="dialog" aria-modal="true" aria-labelledby="dv-move-title" style={{width:'min(560px,calc(100vw - 32px))',display:'flex',flexDirection:'column',overflow:'hidden',maxHeight:'min(84vh,700px)'}}><DriveModalHeader icon={<FolderInput size={20}/>} title="Move to folder" description={movePicker.itemNames.length===1?`Choose where to move “${movePicker.itemNames[0]}”.`:`Choose a destination for ${movePicker.itemNames.length} selected items.`} titleId="dv-move-title" onClose={()=>{if(!movePicker.busy)setMovePicker(undefined)}}/><div style={{padding:'14px 20px 10px',display:'grid',gap:12,background:'#fff',flex:'1 1 auto',minHeight:0}}><label style={{position:'relative',display:'flex',alignItems:'center'}}><Search size={16} style={{position:'absolute',left:13,color:'#8792a5',pointerEvents:'none'}}/><input value={movePicker.search} onChange={event=>setMovePicker(current=>current?{...current,search:event.target.value}:current)} placeholder="Search folders in this location" aria-label="Search folders" style={{width:'100%',height:43,boxSizing:'border-box',padding:'0 13px 0 39px',border:'1px solid #dce2ea',borderRadius:10,background:'#fff',fontSize:13,color:'#172033',outline:'none'}}/></label><div style={{display:'flex',alignItems:'center',gap:5,flexWrap:'wrap',fontSize:12,color:'#64748b',minHeight:28}}><button type="button" onClick={()=>void loadMovePickerFolder([])} style={{border:0,background:'transparent',padding:'4px 5px',color:movePicker.path.length?'#64748b':'#176b55',fontWeight:movePicker.path.length?550:700,cursor:'pointer'}}>My Drive</button>{movePicker.path.map((part,index)=><span key={part.id} style={{display:'inline-flex',alignItems:'center',gap:4}}><ChevronRight size={13}/><button type="button" onClick={()=>void loadMovePickerFolder(movePicker.path.slice(0,index+1))} style={{border:0,background:'transparent',padding:'4px 2px',color:index===movePicker.path.length-1?'#176b55':'#64748b',fontWeight:index===movePicker.path.length-1?700:550,cursor:'pointer'}}>{part.name}</button></span>)}</div><button type="button" onClick={()=>setMovePicker(current=>current?{...current,destinationId:null}:current)} style={{display:'flex',alignItems:'center',gap:11,padding:'11px 12px',border:movePicker.destinationId===null?'1.5px solid #15966f':'1px solid #e5e9ef',borderRadius:10,background:movePicker.destinationId===null?'#f0faf6':'#fff',textAlign:'left',cursor:'pointer'}}><span style={{width:34,height:34,display:'grid',placeItems:'center',borderRadius:9,background:'#e7f5ef',color:'#16845f'}}><HardDrive size={17}/></span><span style={{flex:1,minWidth:0}}><strong style={{display:'block',fontSize:12.5,color:'#1e293b'}}>My Drive</strong><span style={{display:'block',fontSize:11,color:'#8490a0',marginTop:2}}>Move to the root of your Drive</span></span>{movePicker.destinationId===null&&<CheckCircle2 size={17} color="#15966f"/>}</button><div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8}}><strong style={{fontSize:11.5,color:'#64748b',letterSpacing:'.04em',textTransform:'uppercase'}}>Folders</strong><span style={{fontSize:11,color:'#94a3b8'}}>{movePicker.folders.filter(folder=>folder.name.toLowerCase().includes(movePicker.search.trim().toLowerCase())).length} available</span></div><div style={{overflowY:'auto',minHeight:100,maxHeight:290,borderTop:'1px solid #eef0f4'}}>{movePicker.loading?<div style={{display:'flex',alignItems:'center',justifyContent:'center',gap:9,padding:30,color:'#64748b',fontSize:12}}><LoaderCircle size={16} className="spin"/>Loading folders…</div>:movePicker.error?<div style={{padding:18,color:'#b42318',fontSize:12}}>{movePicker.error}</div>:movePicker.folders.filter(folder=>folder.name.toLowerCase().includes(movePicker.search.trim().toLowerCase())).length===0?<div style={{padding:24,textAlign:'center',color:'#94a3b8',fontSize:12}}>No folders found here.</div>:movePicker.folders.filter(folder=>folder.name.toLowerCase().includes(movePicker.search.trim().toLowerCase())).map(folder=><div key={folder.id} style={{display:'flex',alignItems:'center',gap:8,padding:'7px 5px',borderBottom:'1px solid #f1f3f6'}}><button type="button" onClick={()=>void loadMovePickerFolder([...movePicker.path,{id:folder.id,name:folder.name}])} style={{display:'flex',alignItems:'center',gap:10,flex:1,minWidth:0,border:0,background:'transparent',padding:'6px 5px',textAlign:'left',cursor:'pointer'}}><Folder size={20} fill="#f6b928" color="#d99a13"/><span style={{fontSize:12.5,fontWeight:550,color:'#263244',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{folder.name}</span><ChevronRight size={15} color="#9aa4b2" style={{marginLeft:'auto',flexShrink:0}}/></button><button type="button" aria-label={`Choose ${folder.name} as destination`} onClick={()=>setMovePicker(current=>current?{...current,destinationId:folder.id}:current)} style={{width:30,height:30,display:'grid',placeItems:'center',border:movePicker.destinationId===folder.id?'1px solid #15966f':'1px solid #e1e6ed',borderRadius:8,background:movePicker.destinationId===folder.id?'#effaf5':'#fff',color:'#15966f',cursor:'pointer'}}>{movePicker.destinationId===folder.id?<CheckCircle2 size={16}/>:<span style={{width:12,height:12,border:'1.5px solid #aab4c1',borderRadius:'50%'}}/>}</button></div>)}</div>{movePicker.error&&!movePicker.loading&&<p style={{margin:0,fontSize:11.5,color:'#b42318'}}>{movePicker.error}</p>}</div><footer className="dv-modal-footer" style={{flex:'0 0 auto'}}><button type="button" className="dv-modal-secondary" disabled={movePicker.busy} onClick={()=>setMovePicker(undefined)}>Cancel</button><button type="button" className="dv-modal-primary" disabled={movePicker.busy||movePicker.loading} onClick={()=>void confirmMovePicker()}>{movePicker.busy?<><LoaderCircle size={14} className="spin"/> Moving…</>:`Move ${movePicker.itemIds.length===1?'item':`${movePicker.itemIds.length} items`}`}</button></footer></section></div>}
  {actionDialog&&<div className="dv-modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setActionDialog(null)}}><section className="dv-modal dv-modal-v2" role="dialog" aria-modal="true" aria-labelledby="dv-modal-title" style={{width:actionDialog.kind==='details'?'min(700px,calc(100vw - 32px))':'min(540px,calc(100vw - 32px))',display:'flex',flexDirection:'column',overflow:'hidden',maxHeight:actionDialog.kind==='details'?'min(88vh,780px)':'min(82vh,680px)'}}><DriveModalHeader icon={actionDialog.kind==='details'?<Info size={20}/>:actionDialog.kind==='confirm'?<AlertCircle size={20}/>:<Pencil size={20}/>} title={actionDialog.title} description={actionDialog.description} titleId="dv-modal-title" onClose={()=>setActionDialog(null)}/>{actionDialog.kind==='details'?<div style={{overflowY:'auto',minHeight:0,flex:'1 1 auto'}}><FileInformation details={actionDialog.details}/></div>:actionDialog.kind==='prompt'?(actionDialog.title==='Rename item'?<div className="dv-modal-content" style={{display:'grid',gap:16,flex:'1 1 auto',padding:'20px 23px 22px',background:'#fff'}}><div style={{display:'flex',alignItems:'center',gap:10,padding:'11px 13px',border:'1px solid #e9eaf2',borderRadius:12,background:'linear-gradient(135deg,#fafaff 0%,#fff 100%)'}}><span style={{width:34,height:34,flex:'0 0 34px',display:'grid',placeItems:'center',borderRadius:10,background:'#f0ebff',color:'#7650e8'}}><FileText size={17}/></span><div style={{minWidth:0}}><strong style={{display:'block',fontSize:12,color:'#334155',fontWeight:650}}>Rename in Google Drive</strong><span style={{display:'block',fontSize:11,color:'#94a3b8',marginTop:2}}>Your file contents will remain unchanged.</span></div></div><label style={{display:'grid',gap:8}}><span style={{fontSize:12,fontWeight:650,color:'#475569'}}>New name</span><div style={{position:'relative',display:'flex',alignItems:'center'}}><FileText size={16} style={{position:'absolute',left:14,color:'#8b83a8',pointerEvents:'none'}}/><input autoFocus value={actionDialog.value??''} onChange={e=>setActionDialog(current=>current?{...current,value:e.target.value}:null)} placeholder={actionDialog.placeholder} aria-label="New file or folder name" onKeyDown={e=>{if(e.key==='Enter'&&actionDialog.value?.trim()){const current=actionDialog;setActionDialog(null);void current.onConfirm?.(current.value??'')}}} style={{width:'100%',height:48,boxSizing:'border-box',padding:'0 14px 0 42px',border:'1px solid #d9d6e8',borderRadius:11,background:'#fff',color:'#172033',fontSize:14,fontWeight:550,outline:'none',boxShadow:'0 1px 2px rgba(15,23,42,.03)'}}/></div></label><p style={{margin:0,fontSize:11.5,lineHeight:1.5,color:'#94a3b8'}}>Choose a clear, descriptive name so this item is easy to find later.</p></div>:actionDialog.title.startsWith('Share “')?<div className="dv-modal-content" style={{display:'grid',gap:18,flex:'1 1 auto',padding:'20px 23px 22px',background:'#fff'}}><label style={{display:'grid',gap:8}}><span style={{fontSize:12,fontWeight:650,color:'#475569'}}>Add people or groups</span><div style={{position:'relative',display:'flex',alignItems:'center'}}><Share2 size={17} style={{position:'absolute',left:14,color:'#64748b',pointerEvents:'none'}}/><input autoFocus type="email" value={actionDialog.value??''} onChange={e=>setActionDialog(current=>current?{...current,value:e.target.value}:null)} placeholder={actionDialog.placeholder} aria-label="Google account email address" onKeyDown={e=>{if(e.key==='Enter'&&actionDialog.value?.trim()){const current=actionDialog;setActionDialog(null);void current.onConfirm?.(current.value??'')}}} style={{width:'100%',height:48,boxSizing:'border-box',padding:'0 14px 0 43px',border:'1px solid #b8c5d8',borderRadius:9,background:'#fff',color:'#172033',fontSize:14,fontWeight:500,outline:'none'}}/></div><span style={{fontSize:11.5,color:'#64748b',lineHeight:1.45}}>They will receive an email invitation from Google Drive.</span></label><label style={{display:'grid',gap:8}}><span style={{fontSize:12,fontWeight:650,color:'#475569'}}>Access level</span><select value={shareRole} onChange={e=>setShareRole(e.target.value as 'reader'|'writer')} style={{height:44,padding:'0 12px',border:'1px solid #d8dee8',borderRadius:9,background:'#fff',color:'#172033',fontSize:13}}><option value="reader">Viewer — can view the file</option><option value="writer">Editor — can edit the file</option></select></label><div style={{display:'flex',alignItems:'flex-start',gap:10,padding:'12px 13px',border:'1px solid #e7ebf0',borderRadius:10,background:'#f8fafc'}}><ShieldCheck size={17} style={{color:'#64748b',flexShrink:0,marginTop:1}}/><p style={{margin:0,fontSize:11.5,lineHeight:1.55,color:'#64748b'}}>Only the person you invite will be added. Existing general-access and link-sharing settings will remain unchanged.</p></div></div>:<div className="dv-modal-content" style={{flex:'1 1 auto'}}><input autoFocus value={actionDialog.value??''} onChange={e=>setActionDialog(current=>current?{...current,value:e.target.value}:null)} placeholder={actionDialog.placeholder} onKeyDown={e=>{if(e.key==='Enter'&&actionDialog.value?.trim()){const current=actionDialog;setActionDialog(null);void current.onConfirm?.(current.value??'')}}}/></div>):<div className="dv-modal-content" style={{flex:'1 1 auto'}}><p className="dv-confirm-copy">Please confirm that you want to continue.</p></div>}<footer className="dv-modal-footer" style={{flex:'0 0 auto'}}><button className="dv-modal-secondary" onClick={()=>setActionDialog(null)}>{actionDialog.kind==='details'?'Close':'Cancel'}</button>{actionDialog.kind==='prompt'&&actionDialog.onSecondary&&<button className="dv-modal-secondary" onClick={()=>{const current=actionDialog;setActionDialog(null);void current.onSecondary?.()}}>{actionDialog.secondaryLabel??'More options'}</button>}{actionDialog.kind!=='details'&&<button className="dv-modal-primary" onClick={()=>{const current=actionDialog;if(current.kind==='prompt'&&!current.value?.trim())return;setActionDialog(null);void current.onConfirm?.(current.value??'')}}>{actionDialog.confirmLabel??'Continue'}</button>}</footer></section></div>}
  {secureShareDialog&&<div role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget&&!secureShareDialog.busy)setSecureShareDialog(null)}} style={{position:'fixed',inset:0,zIndex:1200,display:'grid',placeItems:'center',padding:20,background:'rgba(12,18,32,.58)',backdropFilter:'blur(9px)'}}>
   <section role="dialog" aria-modal="true" aria-labelledby="secure-share-title" style={{width:'min(600px,calc(100vw - 32px))',maxHeight:'min(88vh,780px)',display:'flex',flexDirection:'column',overflow:'hidden',border:'1px solid rgba(255,255,255,.8)',borderRadius:22,background:'#fff',boxShadow:'0 28px 90px rgba(7,15,35,.28)'}}>
    <style>{`.secure-share-scroll{scrollbar-width:thin;scrollbar-color:#cbd3e1 transparent;overscroll-behavior:contain}.secure-share-scroll::-webkit-scrollbar{width:7px}.secure-share-scroll::-webkit-scrollbar-track{background:transparent}.secure-share-scroll::-webkit-scrollbar-thumb{background:#cbd3e1;border-radius:99px;border:2px solid #fff}.secure-share-scroll::-webkit-scrollbar-thumb:hover{background:#9ba8bc}@media(max-width:520px){.secure-share-header{padding:18px 16px 15px!important}.secure-share-tabs{padding:12px 16px 0!important}.secure-share-scroll{padding:16px 16px 28px!important}.secure-share-footer{padding:12px 16px!important}}`}</style>
    <div className="secure-share-header" style={{boxSizing:'border-box',position:'relative',inset:'auto',width:'100%',height:'auto',minHeight:'unset',display:'flex',flexDirection:'row',flexWrap:'nowrap',alignItems:'flex-start',justifyContent:'space-between',gap:14,padding:'22px 26px 17px',margin:0,border:0,borderBottom:'1px solid #edf0f5',background:'linear-gradient(135deg,#f7f8ff 0%,#fff 72%)',flex:'0 0 auto',overflow:'visible'}}>
     <span style={{width:46,height:46,flex:'0 0 46px',display:'grid',placeItems:'center',borderRadius:15,background:'#e9edff',color:'#4055b5'}}><ShieldCheck size={22}/></span>
     <div style={{flex:1,minWidth:0,display:'flex',flexDirection:'column',alignItems:'flex-start',gap:0}}><div style={{fontSize:10,fontWeight:750,letterSpacing:'.13em',color:'#6474b8'}}>DOC VAULT · SECURE SHARING</div><h2 id="secure-share-title" style={{margin:'5px 0 10px',fontSize:20,lineHeight:1.25,color:'#172033',fontWeight:750}}>{secureShareDialog.mode==='create'?'Create a secure link':'Manage secure links'}</h2><div title={secureShareDialog.file.name} style={{boxSizing:'border-box',width:'100%',minWidth:0,minHeight:34,display:'flex',alignItems:'center',gap:8,padding:'7px 10px',border:'1px solid #e7eaf2',borderRadius:9,background:'#fafbfe',color:'#536176',fontSize:11.5,lineHeight:1.35,fontWeight:600}}><FileText size={14} style={{flex:'0 0 auto',color:'#6474b8'}}/><span style={{minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{secureShareDialog.file.name}</span></div></div>
     <button type="button" aria-label="Close secure sharing" disabled={secureShareDialog.busy} onClick={()=>setSecureShareDialog(null)} style={{position:'static',inset:'auto',transform:'none',flex:'0 0 36px',width:36,height:36,minWidth:36,padding:0,border:'1px solid #e7eaf0',borderRadius:10,background:'#f8f9fc',color:'#64748b',cursor:'pointer',display:'grid',placeItems:'center'}}><X size={17}/></button>
    </div>
    <div className="secure-share-tabs" style={{boxSizing:'border-box',display:'flex',flex:'0 0 auto',gap:7,padding:'14px 26px 0',background:'#fff'}}>
     <button type="button" onClick={()=>setSecureShareDialog(current=>current?{...current,mode:'create',createdUrl:undefined}:current)} style={{padding:'9px 13px',borderRadius:10,border:secureShareDialog.mode==='create'?'1px solid #cbd4ff':'1px solid transparent',background:secureShareDialog.mode==='create'?'#f0f2ff':'#f7f8fa',color:secureShareDialog.mode==='create'?'#3549a3':'#687386',fontSize:12,fontWeight:700,cursor:'pointer'}}>Create link</button>
     <button type="button" onClick={async()=>{setSecureShareDialog(current=>current?{...current,mode:'manage',loading:true,createdUrl:undefined}:current);try{const result=await listSecureShareLinks(secureShareDialog.file.id);setSecureShareDialog(current=>current?{...current,mode:'manage',links:result.links,loading:false}:current)}catch(error){setError(readableError(error));setSecureShareDialog(current=>current?{...current,loading:false}:current)}}} style={{padding:'9px 13px',borderRadius:10,border:secureShareDialog.mode==='manage'?'1px solid #cbd4ff':'1px solid transparent',background:secureShareDialog.mode==='manage'?'#f0f2ff':'#f7f8fa',color:secureShareDialog.mode==='manage'?'#3549a3':'#687386',fontSize:12,fontWeight:700,cursor:'pointer'}}>Manage links</button>
    </div>
    <div className="secure-share-scroll" style={{boxSizing:'border-box',flex:'1 1 auto',minHeight:0,padding:'20px 26px 32px',overflowY:'auto',overscrollBehavior:'contain',display:'grid',alignContent:'start',gap:17}}>
     {secureShareDialog.mode==='create'?<>
      {secureShareDialog.createdUrl?<div style={{padding:17,border:'1px solid #cfe9dc',borderRadius:15,background:'#f3fbf7'}}><div style={{display:'flex',alignItems:'center',gap:9,color:'#18734d',fontSize:13,fontWeight:750}}><CheckCircle2 size={18}/> Secure link created</div><p style={{margin:'8px 0 12px',fontSize:12,color:'#5c7469'}}>The link has been created. Copy it and share it with your recipient.</p><div style={{display:'flex',gap:8}}><input readOnly value={secureShareDialog.createdUrl} style={{flex:1,minWidth:0,height:42,padding:'0 11px',border:'1px solid #d8e9df',borderRadius:9,background:'#fff',color:'#334155',fontSize:11}}/><button type="button" onClick={()=>{void navigator.clipboard.writeText(secureShareDialog.createdUrl||'').then(()=>setNotice('Secure link copied.')).catch(()=>setError('Could not copy the link.'))}} style={{padding:'0 14px',border:0,borderRadius:9,background:'#187a54',color:'#fff',fontWeight:700,fontSize:12,cursor:'pointer'}}><Copy size={14} style={{verticalAlign:'-3px',marginRight:6}}/>Copy</button></div></div>:<>
       <div style={{display:'flex',alignItems:'center',gap:10,padding:'12px 14px',border:'1px solid #e8ebf2',borderRadius:13,background:'#fafbfe'}}><span style={{width:34,height:34,display:'grid',placeItems:'center',borderRadius:10,background:'#edf1ff',color:'#5064b5'}}><FileText size={17}/></span><div><strong style={{display:'block',fontSize:12,color:'#263248'}}>Protected file access</strong><span style={{fontSize:11,color:'#8290a3'}}>You control how and when recipients can access this file.</span></div></div>
       <label style={{display:'grid',gap:7}}><span style={{fontSize:12,fontWeight:700,color:'#344054'}}>Link password <span style={{fontWeight:450,color:'#98a2b3'}}>· optional</span></span><input type="password" autoComplete="new-password" value={secureShareDialog.password} onChange={event=>setSecureShareDialog(current=>current?{...current,password:event.target.value}:current)} placeholder="Add a password (minimum 8 characters)" style={{height:46,boxSizing:'border-box',padding:'0 13px',border:'1px solid #d8deea',borderRadius:11,background:'#fff',color:'#172033',fontSize:13,outline:'none'}}/><span style={{fontSize:10.5,color:'#8a94a6'}}>{secureShareDialog.password.trim()?'Recipients will need this password before opening the file.':'No password is set. Anyone with the link can access this file until it expires or is revoked.'}</span></label>
       <label style={{display:'grid',gap:7}}><span style={{fontSize:12,fontWeight:700,color:'#344054'}}>Link expiration</span><select value={secureShareDialog.expiresInDays} onChange={event=>setSecureShareDialog(current=>current?{...current,expiresInDays:Number(event.target.value)}:current)} style={{height:45,padding:'0 12px',border:'1px solid #d8deea',borderRadius:11,background:'#fff',color:'#172033',fontSize:13}}><option value={1}>24 hours</option><option value={7}>7 days</option><option value={14}>14 days</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={180}>180 days</option><option value={365}>1 year</option><option value={0}>Never expires</option></select></label>
       <div style={{padding:14,border:'1px solid #e8ebf2',borderRadius:13,display:'grid',gap:12}}><div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:12}}><div><strong style={{display:'block',fontSize:12,color:'#344054'}}>Allow downloads</strong><span style={{fontSize:10.5,color:'#8a94a6'}}>Turn off for view-only access.</span></div><button type="button" role="switch" aria-checked={secureShareDialog.allowDownload} onClick={()=>setSecureShareDialog(current=>current?{...current,allowDownload:!current.allowDownload,maxDownloads:0}:current)} style={{width:44,height:25,padding:3,border:0,borderRadius:99,background:secureShareDialog.allowDownload?'#4055b5':'#cbd2df',cursor:'pointer',display:'flex',justifyContent:secureShareDialog.allowDownload?'flex-end':'flex-start'}}><span style={{width:19,height:19,borderRadius:'50%',background:'#fff',boxShadow:'0 1px 3px #0002'}}/></button></div>
        {secureShareDialog.allowDownload&&<label style={{display:'grid',gap:6}}><span style={{fontSize:11,fontWeight:650,color:'#526078'}}>Maximum downloads <span style={{fontWeight:400,color:'#98a2b3'}}>· 0 means unlimited</span></span><input type="number" min={0} max={10000} value={secureShareDialog.maxDownloads} onChange={event=>setSecureShareDialog(current=>current?{...current,maxDownloads:Math.max(0,Math.min(10000,Number(event.target.value)||0))}:current)} style={{height:40,padding:'0 11px',border:'1px solid #d8deea',borderRadius:9,color:'#172033',fontSize:12}}/></label>}
       </div>
       <div style={{display:'flex',gap:9,alignItems:'flex-start',padding:'11px 12px',borderRadius:11,background:'#f7f8fc',color:'#6d7890'}}><ShieldCheck size={16} style={{flexShrink:0,marginTop:1}}/><span style={{fontSize:10.5,lineHeight:1.5}}>Access rules are checked by Doc Vault each time the recipient opens or downloads the file. Revoking the link immediately blocks future access.</span></div>
      </>}
     </>:secureShareDialog.loading?<div style={{padding:32,textAlign:'center',color:'#718096',fontSize:12}}><LoaderCircle size={22} className="spin" style={{marginBottom:9}}/><div>Loading secure links…</div></div>:secureShareDialog.links.filter(link=>!link.revoked).length===0?<div style={{padding:30,textAlign:'center',border:'1px dashed #dce2ed',borderRadius:14,color:'#8792a5'}}><Share2 size={25} style={{marginBottom:8}}/><strong style={{display:'block',fontSize:13,color:'#344054'}}>No active links</strong><span style={{fontSize:11}}>Create a secure link to share this file.</span></div>:secureShareDialog.links.filter(link=>!link.revoked).map(link=><div key={link.id} style={{display:'flex',alignItems:'center',gap:12,padding:13,border:'1px solid #e8ebf2',borderRadius:13}}><span style={{width:36,height:36,display:'grid',placeItems:'center',borderRadius:11,background:'#f0f2ff',color:'#4b5eb2'}}><Share2 size={17}/></span><div style={{flex:1,minWidth:0}}><strong style={{display:'block',fontSize:12,color:'#263248'}}>{link.fileName}</strong><span style={{display:'block',fontSize:10.5,color:'#8792a5',marginTop:3}}>{link.passwordProtected?'Password protected':'No password'} · {link.allowDownload?'Downloads enabled':'View only'} · {link.downloadCount}{link.maxDownloads?`/${link.maxDownloads}`:' downloads'}</span><small style={{display:'block',fontSize:10,color:'#9aa3b2',marginTop:3}}>{link.expiresAt?`Expires ${new Date(link.expiresAt).toLocaleString()}`:'No expiration'}</small></div><button type="button" disabled={secureShareDialog.busy} onClick={async()=>{if(!window.confirm('Revoke this secure link? Anyone using it will immediately lose access.'))return;setSecureShareDialog(current=>current?{...current,busy:true}:current);try{await revokeSecureShareLink(link.id);const result=await listSecureShareLinks(secureShareDialog.file.id);setSecureShareDialog(current=>current?{...current,links:result.links,busy:false}:current);setNotice('Secure sharing link revoked.')}catch(error){setError(readableError(error));setSecureShareDialog(current=>current?{...current,busy:false}:current)}}} style={{padding:'8px 11px',border:'1px solid #f0d7d7',borderRadius:9,background:'#fffafa',color:'#b54747',fontSize:11,fontWeight:700,cursor:'pointer'}}>Revoke</button></div>)}
    </div>
    <footer className="secure-share-footer" style={{boxSizing:'border-box',position:'relative',inset:'auto',transform:'none',flex:'0 0 auto',width:'100%',display:'flex',justifyContent:'flex-end',alignItems:'center',gap:9,padding:'15px 26px',margin:0,border:0,borderTop:'1px solid #edf0f5',background:'#fbfcfe'}}><button type="button" disabled={secureShareDialog.busy} onClick={()=>setSecureShareDialog(null)} style={{height:40,padding:'0 16px',border:'1px solid #dfe4ec',borderRadius:10,background:'#fff',color:'#536176',fontSize:12,fontWeight:650,cursor:'pointer'}}>Close</button>{secureShareDialog.mode==='create'&&!secureShareDialog.createdUrl&&<button type="button" disabled={secureShareDialog.busy||!!secureShareDialog.password&&secureShareDialog.password.length<8} onClick={async()=>{setSecureShareDialog(current=>current?{...current,busy:true}:current);try{const created=await createSecureShareLink(secureShareDialog.file.id,{password:secureShareDialog.password,expiresInDays:secureShareDialog.expiresInDays,allowDownload:secureShareDialog.allowDownload,maxDownloads:secureShareDialog.allowDownload&&secureShareDialog.maxDownloads?secureShareDialog.maxDownloads:null});const url=`${window.location.origin}/share/${created.token}`;setSecureShareDialog(current=>current?{...current,busy:false,createdUrl:url}:current);try{await navigator.clipboard.writeText(url);setNotice('Secure link created and copied.')}catch{setNotice('Secure link created. Copy it from the dialog.')}}catch(error){setError(readableError(error));setSecureShareDialog(current=>current?{...current,busy:false}:current)}}} style={{height:40,padding:'0 18px',border:0,borderRadius:10,background:'#3549a3',color:'#fff',fontSize:12,fontWeight:750,cursor:'pointer',boxShadow:'0 5px 12px rgba(53,73,163,.18)'}}>{secureShareDialog.busy?<><LoaderCircle size={14} className="spin" style={{verticalAlign:'-3px',marginRight:7}}/>Creating…</>:'Create secure link'}</button>}</footer>
   </section>
  </div>}
  {nextPageToken&&<button className="drive-secondary load-more" onClick={()=>void loadFiles(nextPageToken)} disabled={loadingMore}>{loadingMore&&<LoaderCircle size={14} className="spin"/>}{loadingMore?'Loading…':'Load more'}</button>}
 </section>
}

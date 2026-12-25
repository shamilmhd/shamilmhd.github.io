import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Clock3, Heart, Pin, Share2, Trash2, LockKeyhole, Settings, Cloud, Files, RefreshCw, Search, File as FileIcon, Folder, ExternalLink, RotateCcw, XCircle, Eye, EyeOff, ShieldCheck, Mic, AudioLines } from 'lucide-react'
import { listDriveFiles, performDriveAction } from '../services/googleDrive'
import type { DriveFile, DriveListMode } from '../services/googleDrive'
import { FaceSettings, FaceUnlockButton } from '../components/FaceUnlock'
import { applyAppearance, readAppearance, saveAppearance, type AppearancePreferences } from '../theme'

type PageKey='recent'|'favorites'|'pinned'|'shared'|'trash'|'hidden'|'settings'
const folderMime='application/vnd.google-apps.folder'
const keyFor=(user:string,kind:string)=>`docvault:${kind}:${user}`
function readIds(user:string,kind:string):string[]{try{return JSON.parse(localStorage.getItem(keyFor(user,kind))||'[]')}catch{return []}}
function writeIds(user:string,kind:string,ids:string[]){localStorage.setItem(keyFor(user,kind),JSON.stringify([...new Set(ids)]))}
function bytesToBase64(bytes:Uint8Array){let binary='';bytes.forEach(value=>binary+=String.fromCharCode(value));return btoa(binary)}
function base64ToBytes(value:string){return Uint8Array.from(atob(value),char=>char.charCodeAt(0))}
async function legacyPinHash(pin:string){const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(pin));return Array.from(new Uint8Array(digest)).map(v=>v.toString(16).padStart(2,'0')).join('')}
async function hashPin(pin:string){const salt=crypto.getRandomValues(new Uint8Array(16));const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(pin),'PBKDF2',false,['deriveBits']);const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:salt,iterations:210000},material,256);return 'pbkdf2$210000
function niceDate(value?:string){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(d)}
function openFile(file:DriveFile){const url=file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`;window.open(url,'_blank','noopener,noreferrer')}

// Uses the user's supplied original artwork for recognizable file-type icons.
function FileTypeIcon({file}:{file:DriveFile}){
 const name=file.name.toLowerCase()
 const mime=file.mimeType.toLowerCase()
 let icon=''
 if(mime===folderMime) icon='folder.webp'
 else if(mime==='application/pdf'||name.endsWith('.pdf')) icon='pdf.png'
 else if(/wordprocessingml|msword/.test(mime)||/\.(doc|docx)$/.test(name)) icon='word.png'
 else if(/spreadsheetml|ms-excel/.test(mime)||/\.(xls|xlsx|csv)$/.test(name)) icon='excel.png'
 else if(/presentationml|ms-powerpoint/.test(mime)||/\.(ppt|pptx)$/.test(name)) icon='powerpoint.png'
 else if(/zip|compressed/.test(mime)||/\.(zip|rar|7z)$/.test(name)) icon='zip.webp'
 else if(mime==='application/vnd.google-apps.form'||mime==='application/vnd.google-apps.forms') icon='google-forms.webp'
 else if(mime==='application/vnd.google-apps.video'||mime.startsWith('video/')) icon='google-vids.webp'
 else if(mime==='text/html'||name.endsWith('.html')||name.endsWith('.htm')) icon='html.webp'
 else if(mime==='text/css'||name.endsWith('.css')) icon='css.webp'
 else if(/inkscape/.test(mime)||name.endsWith('.svg')||name.endsWith('.ai')) icon='inkscape.png'
 else if(/oxps|xps/.test(mime)||/\.(oxps|xps)$/.test(name)) icon='oxps.webp'
 else if(/sqlite|database/.test(mime)||/\.(db|sqlite|sqlite3)$/.test(name)) icon='database.webp'
 if(!icon)return <FileIcon size={23}/>
 return <img src={`/file-type-icons/${icon}`} alt="" aria-hidden="true" style={{width:42,height:42,objectFit:'contain',display:'block',flexShrink:0}}/>
}
const pageInfo:Record<PageKey,{title:string;subtitle:string;icon:any}> = {recent:{title:'Recent',subtitle:'Your latest files and folders, sorted by last modification.',icon:Clock3},favorites:{title:'Favorites',subtitle:'Files you have marked as favorites on this device.',icon:Heart},pinned:{title:'Pinned',subtitle:'Keep important Drive items close at hand.',icon:Pin},shared:{title:'Shared with me',subtitle:'Files and folders shared with your Google account.',icon:Share2},trash:{title:'Trash',subtitle:'Restore items or permanently delete them from Google Drive.',icon:Trash2},hidden:{title:'Hidden vault',subtitle:'Items hidden from your regular Doc Vault workspace.',icon:LockKeyhole},settings:{title:'Settings',subtitle:'Manage your Doc Vault workspace preferences.',icon:Settings}}
export default function LibraryPage({page,userEmail,onReconnect}:{page:PageKey;userEmail:string;onReconnect:()=>void}){
 const [files,setFiles]=useState<DriveFile[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[query,setQuery]=useState(''),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[view,setView]=useState<'grid'|'list'>(()=>(localStorage.getItem(keyFor(userEmail,'view') as string)||'grid') as 'grid'|'list')
 const [favorites,setFavorites]=useState<string[]>(()=>readIds(userEmail,'favorites')),[pinned,setPinned]=useState<string[]>(()=>readIds(userEmail,'pinned')),[hidden,setHidden]=useState<string[]>(()=>readIds(userEmail,'hidden'))
 const loadRequestRef=useRef(0)
 const [selected,setSelected]=useState<string[]>([])
 const [sharedTypeFilter,setSharedTypeFilter]=useState('all')
 const [sharedRoleFilter,setSharedRoleFilter]=useState('all')
 const [sharedSort,setSharedSort]=useState<'shared'|'modified'|'name'|'size'>('shared')
 const [bulkBusy,setBulkBusy]=useState(false)
 const [vaultPin,setVaultPin]=useState(''),[vaultPinConfirm,setVaultPinConfirm]=useState(''),[vaultPinError,setVaultPinError]=useState(''),[vaultUnlocked,setVaultUnlocked]=useState(false),[vaultPinBusy,setVaultPinBusy]=useState(false)
 const [newPinLength,setNewPinLength]=useState<4|6>(4)
 const [activePinTarget,setActivePinTarget]=useState<'primary'|'confirm'>('primary')
 const settingsLockKey=`docvault:settings-lock:${userEmail}`
 const settingsSoundKey=`docvault:settings-sound:${userEmail}`
 const [settingsUnlocked,setSettingsUnlocked]=useState(false)
 const [snapListenStatus,setSnapListenStatus]=useState<'idle'|'requesting'|'listening'|'denied'|'error'>('idle')
 const [snapDetected,setSnapDetected]=useState(false)
 const snapStreamRef=useRef<MediaStream|null>(null)
 const [settingsLock,setSettingsLock]=useState(()=>localStorage.getItem(settingsLockKey)==='true')
 const [snapSound,setSnapSound]=useState(()=>localStorage.getItem(settingsSoundKey)!=='false')
 const [theme,setTheme]=useState(()=>readAppearance().theme)
 const [density,setDensity]=useState(()=>readAppearance().density)
 const [accent,setAccent]=useState(()=>readAppearance().accent)
 const [customAccent,setCustomAccent]=useState(()=>readAppearance().customAccent)
 const [fontSize,setFontSize]=useState(()=>readAppearance().fontSize)
 const [corners,setCorners]=useState(()=>readAppearance().corners)
 const [sidebar,setSidebar]=useState(()=>readAppearance().sidebar)
 const updateAppearance=(patch:Partial<AppearancePreferences>)=>{const next={...readAppearance(),theme,density,accent,customAccent,fontSize,corners,sidebar,...patch};setTheme(next.theme);setDensity(next.density);setAccent(next.accent);setCustomAccent(next.customAccent);setFontSize(next.fontSize);setCorners(next.corners);setSidebar(next.sidebar);saveAppearance(next);Object.entries(next).forEach(([key,value])=>localStorage.setItem(keyFor(userEmail,`appearance-${key}`),String(value)));localStorage.setItem(keyFor(userEmail,'theme'),next.theme);localStorage.setItem(keyFor(userEmail,'accent'),next.accent);localStorage.setItem(keyFor(userEmail,'density'),next.density);setMessage('Appearance preference saved on this browser.')} 
 const [sortBy,setSortBy]=useState(()=>localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
 const [uploadNotice,setUploadNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
 const [failureNotice,setFailureNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
 const [duplicateWarning,setDuplicateWarning]=useState(()=>localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
 const [autoLock,setAutoLock]=useState(()=>localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
 const [soundVolume,setSoundVolume]=useState(()=>Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))||'55'))
 const saveSetting=(kind:string,value:string)=>{localStorage.setItem(keyFor(userEmail,kind),value);setMessage('Preference saved on this browser.')}
 const playSnap=()=>{if(!snapSound)return;try{const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext;if(!AudioContextClass)return;const ctx=new AudioContextClass();const now=ctx.currentTime;const gain=ctx.createGain();const osc=ctx.createOscillator();osc.type='triangle';osc.frequency.setValueAtTime(1450,now);osc.frequency.exponentialRampToValueAtTime(520,now+0.055);gain.gain.setValueAtTime(Math.max(.001,soundVolume/100*.16),now);gain.gain.exponentialRampToValueAtTime(.001,now+0.085);osc.connect(gain);gain.connect(ctx.destination);osc.start(now);osc.stop(now+.09);osc.onended=()=>void ctx.close()}catch{}}
 const pinStorageKey=`docvault:hidden-pin:${userEmail}`
 const pinLengthStorageKey=`docvault:hidden-pin-length:${userEmail}`
 const storedPin=localStorage.getItem(pinStorageKey)
 const activePinLength=(Number(localStorage.getItem(pinLengthStorageKey))===4?4:6) as 4|6
 async function submitVaultPin(){
  setVaultPinError('')
  const requiredLength=storedPin?activePinLength:newPinLength
  const currentValue=activePinTarget==='confirm'?vaultPinConfirm:vaultPin
  if(currentValue.length!==requiredLength){setVaultPinError(`Enter all ${requiredLength} PIN digits.`);return}
  if(!storedPin&&activePinTarget==='primary'){setActivePinTarget('confirm');setVaultPinConfirm('');return}
  setVaultPinBusy(true)
  try{
   if(!storedPin){if(vaultPin!==vaultPinConfirm){setVaultPinError('The PIN entries do not match. Please enter the confirmation again.');setVaultPinConfirm('');setActivePinTarget('confirm');return}localStorage.setItem(pinStorageKey,await hashPin(vaultPin));localStorage.setItem(pinLengthStorageKey,String(requiredLength));setVaultUnlocked(true);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}
   else if(await verifyPin(vaultPin,storedPin)){if(!storedPin.startsWith('pbkdf2
   else setVaultPinError('Incorrect PIN. Please try again.')
  }catch{setVaultPinError('Could not securely verify the PIN in this browser.')}finally{setVaultPinBusy(false)}
 }
 useEffect(()=>{setVaultUnlocked(false);setVaultPin('');setVaultPinConfirm('');setVaultPinError('')},[userEmail,page])
 useEffect(()=>{if(page==='settings'){setSettingsLock(localStorage.getItem(settingsLockKey)==='true');setSnapSound(localStorage.getItem(settingsSoundKey)!=='false');setSettingsUnlocked(localStorage.getItem(settingsLockKey)!=='true')}else setSettingsUnlocked(false)},[userEmail,page])
 useEffect(()=>{
  if(page!=='settings'||!settingsLock||settingsUnlocked){setSnapListenStatus('idle');setSnapDetected(false);return}
  let cancelled=false
  let audioContext:AudioContext|null=null
  let animationFrame=0
  let unlockTimeout=0
  let stream:MediaStream|null=null
  let previousRms=0
  let lastDetection=0
  const stop=()=>{cancelAnimationFrame(animationFrame);window.clearTimeout(unlockTimeout);stream?.getTracks().forEach(track=>track.stop());if(audioContext&&audioContext.state!=='closed')void audioContext.close();if(snapStreamRef.current===stream)snapStreamRef.current=null}
  const start=async()=>{
   if(!navigator.mediaDevices?.getUserMedia){setSnapListenStatus('error');return}
   setSnapListenStatus('requesting')
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
    if(cancelled){stream.getTracks().forEach(track=>track.stop());return}
    snapStreamRef.current=stream
    const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext
    if(!AudioContextClass)throw new Error('Audio detection is not supported in this browser.')
    audioContext=new AudioContextClass()
    if(audioContext.state==='suspended')await audioContext.resume()
    const source=audioContext.createMediaStreamSource(stream)
    const analyser=audioContext.createAnalyser()
    // Short analysis windows help distinguish a sharp finger-snap transient from speech.
    analyser.fftSize=1024
    analyser.smoothingTimeConstant=0.04
    source.connect(analyser)
    const timeData=new Float32Array(analyser.fftSize)
    const frequencyData=new Uint8Array(analyser.frequencyBinCount)
    setSnapListenStatus('listening')
    const detect=()=>{
     if(cancelled||!audioContext)return
     analyser.getFloatTimeDomainData(timeData)
     analyser.getByteFrequencyData(frequencyData)
     let sum=0,peak=0
     for(let i=0;i<timeData.length;i++){const value=Math.abs(timeData[i]);sum+=value*value;if(value>peak)peak=value}
     const rms=Math.sqrt(sum/timeData.length)
     let low=0,mid=0,high=0,total=0
     for(let i=1;i<frequencyData.length;i++){
      const value=frequencyData[i];total+=value
      const hz=i*audioContext.sampleRate/analyser.fftSize
      if(hz<1400)low+=value
      else if(hz<3000)mid+=value
      else if(hz<9000)high+=value
     }
     const highRatio=total?high/total:0
     const lowRatio=total?low/total:1
     const crestFactor=rms?peak/rms:0
     const now=performance.now()
     // Use a more microphone-tolerant snap heuristic: a short transient peak,
     // elevated high-frequency energy, and a fast rise above the adaptive noise floor.
     // Browser microphones vary widely, so avoid overly strict fixed thresholds.
     const sharpSnap=peak>.10&&rms>.012&&rms>Math.max(.012,previousRms*1.55)&&highRatio>.34&&high>mid*.40&&lowRatio<.48&&crestFactor>2.35
     if(sharpSnap&&now-lastDetection>1400){
      lastDetection=now
      setSnapDetected(true)
      playSnap()
      unlockTimeout=window.setTimeout(()=>{if(!cancelled){setSettingsUnlocked(true);setMessage('Finger snap detected. Settings unlocked.')}},650)
      return
     }
     previousRms=previousRms*.82+rms*.18
     animationFrame=requestAnimationFrame(detect)
    }
    animationFrame=requestAnimationFrame(detect)
   }catch(error){
    stop()
    if(cancelled)return
    const name=(error as DOMException)?.name
    setSnapListenStatus(name==='NotAllowedError'||name==='PermissionDeniedError'?'denied':'error')
   }
  }
  void start()
  return()=>{cancelled=true;stop()}
 },[page,settingsLock,settingsUnlocked])
 useEffect(()=>{applyAppearance({...readAppearance(),theme,accent,density,customAccent,fontSize,corners,sidebar})},[theme,accent,density,customAccent,fontSize,corners,sidebar])
 useEffect(()=>{if(page!=='settings'||!settingsLock||!settingsUnlocked||autoLock==='0')return;const timeoutMs=Number(autoLock)*60_000;let timer:number;const lock=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>setSettingsUnlocked(false),timeoutMs)};const events=['pointerdown','keydown','touchstart','mousemove'];events.forEach(event=>window.addEventListener(event,lock,{passive:true}));lock();return()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,lock))}},[page,settingsLock,settingsUnlocked,autoLock])
 useEffect(()=>{if(page==='hidden'&&!storedPin&&activePinTarget==='primary'&&vaultPin.length===newPinLength){setActivePinTarget('confirm')}},[page,storedPin,activePinTarget,vaultPin,newPinLength])
 useEffect(()=>{
  if(page!=='hidden'||vaultUnlocked)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.ctrlKey||event.altKey||event.metaKey)return
   const target=event.target as HTMLElement|null
   if(target&&(['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return
   const isConfirm=!storedPin&&activePinTarget==='confirm'
   const current=isConfirm?vaultPinConfirm:vaultPin
   const setter=isConfirm?setVaultPinConfirm:setVaultPin
   const limit=storedPin?activePinLength:newPinLength
   if(/^\d$/.test(event.key)){event.preventDefault();if(current.length<limit)setter(current+event.key)}
   else if(event.key==='Backspace'){event.preventDefault();setter(current.slice(0,-1))}
   else if(event.key==='Escape'){event.preventDefault();setter('')}
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 },[page,vaultUnlocked,activePinTarget,vaultPin,vaultPinConfirm,storedPin,activePinLength,newPinLength])
 const mode:DriveListMode=page==='shared'?'shared':page==='trash'?'trash':'recent'
 const load=useCallback(async()=>{const requestId=++loadRequestRef.current;setLoading(true);setError('');setMessage('');try{let token:string|undefined;const all:DriveFile[]=[];const seen=new Set<string>();do{const result=await listDriveFiles(token,undefined,query.trim()||undefined,true,mode);if(requestId!==loadRequestRef.current)return;for(const f of result.files){if(f.id&&!seen.has(f.id)){seen.add(f.id);all.push(f)}}token=result.nextPageToken}while(token);if(requestId!==loadRequestRef.current)return;all.sort((a,b)=>sortBy==='name'?a.name.localeCompare(b.name):new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime());setFiles(all)}catch(e){if(requestId!==loadRequestRef.current)return;const m=e instanceof Error?e.message:'Could not load this section.';setError(m)}finally{if(requestId===loadRequestRef.current)setLoading(false)}},[mode,query,sortBy])
 useEffect(()=>{const base=readAppearance();const get=(key:string)=>localStorage.getItem(keyFor(userEmail,`appearance-${key}`));setTheme((get('theme')||localStorage.getItem(keyFor(userEmail,'theme'))||base.theme) as AppearancePreferences['theme']);setAccent((get('accent')||localStorage.getItem(keyFor(userEmail,'accent'))||base.accent) as AppearancePreferences['accent']);setCustomAccent(get('customAccent')||base.customAccent);setDensity((get('density')||localStorage.getItem(keyFor(userEmail,'density'))||base.density) as AppearancePreferences['density']);setFontSize((get('fontSize')||base.fontSize) as AppearancePreferences['fontSize']);setCorners((get('corners')||base.corners) as AppearancePreferences['corners']);setSidebar((get('sidebar')||base.sidebar) as AppearancePreferences['sidebar'])},[userEmail])
 useEffect(()=>{if(page!=='settings')void load()},[load,page])
 useEffect(()=>{
  setFavorites(readIds(userEmail,'favorites'))
  setPinned(readIds(userEmail,'pinned'))
  setHidden(readIds(userEmail,'hidden'))
  setView((localStorage.getItem(keyFor(userEmail,'view'))||'grid') as 'grid'|'list')
  setSortBy(localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
  setUploadNotice(localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
  setFailureNotice(localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
  setDuplicateWarning(localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
  setAutoLock(localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
  const savedVolume=Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))??'55')
  setSoundVolume(Number.isFinite(savedVolume)?Math.min(100,Math.max(0,savedVolume)):55)
 },[userEmail])
 useEffect(()=>{setSelected([])},[page,query,files])
 const ids=page==='favorites'?favorites:page==='pinned'?pinned:page==='hidden'?hidden:[]
 const visible=useMemo(()=>{let list=page==='favorites'||page==='pinned'||page==='hidden'?files.filter(f=>ids.includes(f.id)):files;if(page==='recent')list=list.filter(f=>!hidden.includes(f.id));list=list.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));if(page==='favorites'||page==='pinned'){list=[...list].sort((a,b)=>ids.indexOf(b.id)-ids.indexOf(a.id))}if(page==='shared'){if(sharedTypeFilter!=='all')list=list.filter(f=>sharedTypeFilter==='folders'?f.mimeType===folderMime:sharedTypeFilter==='images'?f.mimeType.startsWith('image/'):sharedTypeFilter==='videos'?f.mimeType.startsWith('video/'):sharedTypeFilter==='pdfs'?f.mimeType==='application/pdf':f.mimeType!==folderMime);if(sharedRoleFilter!=='all')list=list.filter(f=>(f.permissions||[]).some(p=>p.role===sharedRoleFilter));list=[...list].sort((a,b)=>sharedSort==='name'?a.name.localeCompare(b.name):sharedSort==='size'?Number(b.size||0)-Number(a.size||0):sharedSort==='modified'?new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime():Date.parse(String(b.sharedWithMeTime||b.modifiedTime||''))-Date.parse(String(a.sharedWithMeTime||a.modifiedTime||'')))}return list},[files,page,ids,query,hidden,sharedTypeFilter,sharedRoleFilter,sharedSort])
 const toggle=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden;const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id];writeIds(userEmail,kind,next);if(kind==='favorites')setFavorites(next);if(kind==='pinned')setPinned(next);if(kind==='hidden')setHidden(next);setMessage(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)}
 async function trashAction(file:DriveFile,action:'restore'|'delete'){if(action==='delete'&&!window.confirm(`Permanently delete “${file.name}”? This cannot be undone.`))return;setBusy(file.id);setError('');try{await performDriveAction(action,file.id);setFiles(current=>current.filter(f=>f.id!==file.id));setMessage(action==='restore'?`Restored “${file.name}”.`:`Permanently deleted “${file.name}”.`)}catch(e){setError(e instanceof Error?e.message:'The action failed.')}finally{setBusy('')}}

 const selectedFiles=visible.filter(file=>selected.includes(file.id))
 const toggleSelected=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
 const bulkLabel=(kind:'favorites'|'pinned'|'hidden')=>{
  const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden
  const add=selectedFiles.filter(file=>!current.includes(file.id)).map(file=>file.id)
  const remove=selectedFiles.filter(file=>current.includes(file.id)).map(file=>file.id)
  const next=[...current.filter(id=>!remove.includes(id)),...add]
  writeIds(userEmail,kind,next)
  if(kind==='favorites')setFavorites(next);else if(kind==='pinned')setPinned(next);else setHidden(next)
  setMessage(`${selectedFiles.length} item(s) updated in ${kind}.`)
  setSelected([])
 }
 const runBulk=async(action:'download'|'favorite'|'pin'|'hide'|'trash'|'move')=>{
  if(!selectedFiles.length)return
  if(action==='favorite'||action==='pin'||action==='hide'){bulkLabel(action==='favorite'?'favorites':action==='pin'?'pinned':'hidden');return}
  if(action==='download'){selectedFiles.forEach(file=>openFile(file));setMessage(`Opened ${selectedFiles.length} item(s) in Google Drive for download.`);setSelected([]);return}
  if(action==='trash'){
   if(!window.confirm(`Move ${selectedFiles.length} selected item(s) to Trash?`))return
   setBulkBusy(true)
   try{for(const file of selectedFiles)await performDriveAction('trash',file.id);setFiles(current=>current.filter(file=>!selected.includes(file.id)));setMessage(`${selectedFiles.length} item(s) moved to Trash.`);setSelected([])}
   catch(e){setError(e instanceof Error?e.message:'Some items could not be moved to Trash.')}
   finally{setBulkBusy(false)}
   return
  }
  const destinationFolderId=window.prompt('Enter the destination Google Drive folder ID:')
  if(!destinationFolderId)return
  setBulkBusy(true)
  try{for(const file of selectedFiles)await performDriveAction('move',file.id,{destinationFolderId});setMessage(`${selectedFiles.length} item(s) moved.`);setSelected([]);await load()}
  catch(e){setError(e instanceof Error?e.message:'Some items could not be moved.')}
  finally{setBulkBusy(false)}
 }

 function renderPinPad(value:string,setValue:(value:string)=>void,label:string,length:4|6){
  const targetKey=label==='CONFIRM PIN'?'confirm':'primary'
  const inputId=`vault-pin-input-${label.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`
  return <div className="vault-keypad-group">
   <span className="vault-keypad-label">{label}</span>
   <div className="vault-pin-slots" onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}}>
    {Array.from({length},(_,i)=><button type="button" key={i} className={`vault-pin-slot ${i<value.length?'filled':''} ${i===value.length?'current':''}`} onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}} aria-label={`PIN digit ${i+1}`}>{i<value.length?'•':''}</button>)}
   </div>
   <input id={inputId} className="vault-pin-keyboard-input" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={value} maxLength={length} aria-label={label} onFocus={()=>setActivePinTarget(targetKey)} onChange={e=>setValue(e.target.value.replace(/\D/g,'').slice(0,length))}/>
   <div className="vault-keypad">
    {['1','2','3','4','5','6','7','8','9','clear','0','back'].map(key=><button type="button" key={key} className={key==='clear'||key==='back'?'utility':''} onClick={()=>setValue(key==='clear'?'':key==='back'?value.slice(0,-1):value.length<length?value+key:value)}>{key==='clear'?'Clear':key==='back'?'⌫':key}</button>)}
   </div>
  </div>
 }

 const info=pageInfo[page],Icon=info.icon
 if(page==='hidden'&&!vaultUnlocked)return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">PRIVATE WORKSPACE</p><h1><LockKeyhole size={25}/> Hidden Vault</h1><p>{storedPin?'Enter your PIN to unlock hidden items.':'Create a PIN to protect your Hidden Vault.'}</p></div></div><div className="library-settings-card vault-pin-card"><div className="vault-lock-mark"><ShieldCheck size={30}/></div><h2>{storedPin?'Unlock Hidden Vault':'Set your Hidden Vault PIN'}</h2><p>Your PIN is stored as a one-way hash in this browser. It is an app access lock, not file encryption.</p><FaceUnlockButton email={userEmail} onSuccess={()=>setVaultUnlocked(true)}/>{!storedPin&&<div className="vault-pin-length-picker"><span>PIN length</span><button type="button" className={newPinLength===4?'active':''} onClick={()=>{setNewPinLength(4);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>4 digits</button><button type="button" className={newPinLength===6?'active':''} onClick={()=>{setNewPinLength(6);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>6 digits</button></div>}{renderPinPad(storedPin||activePinTarget==='primary'?vaultPin:vaultPinConfirm,storedPin||activePinTarget==='primary'?setVaultPin:setVaultPinConfirm,storedPin?'ENTER PIN':activePinTarget==='primary'?'CREATE PIN':'CONFIRM PIN',storedPin?activePinLength:newPinLength)}{vaultPinError&&<p className="library-message">{vaultPinError}</p>}<button className="library-primary vault-unlock-button" onClick={()=>void submitVaultPin()} disabled={vaultPinBusy}>{vaultPinBusy?'Please wait…':storedPin?'Unlock vault':activePinTarget==='primary'?'Continue to confirmation':'Confirm & create PIN'}</button></div></section>
 if(page==='settings'&&settingsLock&&!settingsUnlocked)return <section className="library-page settings-page settings-lock-screen"><div className={`settings-lock-card ${snapDetected?'snap-detected':''}`}><div className="settings-lock-topline"><span className="settings-lock-mark"><LockKeyhole size={25}/></span><span className="settings-lock-badge"><span/> PRIVATE AREA</span></div><span className="settings-kicker">DOC VAULT · SECURITY GATE</span><h1>Settings are locked</h1><p className="settings-lock-intro">To continue, make <strong>one sharp finger snap</strong> near your microphone.</p><div className={`snap-unlock-visual ${snapListenStatus==='listening'?'is-listening':''} ${snapDetected?'is-detected':''}`} aria-hidden="true"><div className="snap-visual-rings"><span/><span/><span/></div><div className="snap-visual-icon"><AudioLines size={32}/></div></div><div className="snap-instruction"><span className="snap-instruction-icon"><Mic size={16}/></span><span>{snapDetected?'SNAP RECOGNIZED':'MAKE ONE FINGER SNAP'}</span><span className="snap-live-dot"/></div><div className="snap-listen-status" role="status">{snapListenStatus==='requesting'?'Requesting microphone permission…':snapListenStatus==='listening'?'Microphone active · Waiting for a sharp finger snap':snapListenStatus==='denied'?'Microphone permission denied. Allow microphone access for localhost in your browser settings, then reopen Settings.':snapListenStatus==='error'?'Microphone unavailable. Check browser permissions and your input device, then reopen Settings.':'Preparing microphone…'}</div><div className="settings-lock-divider"/><small className="settings-lock-footnote">No clicking or button press is required. Voice and ordinary sounds are filtered; Settings opens when a snap-like sound is detected.</small></div></section>
 if(page==='settings')return <section className="library-page settings-page"><div className="library-heading"><div><p className="eyebrow">WORKSPACE CONTROL CENTER</p><h1><Settings size={25}/> Settings</h1><p>Personalize your Doc Vault experience and manage account security.</p></div><div className="settings-status-pill"><span/> All systems ready</div></div><div className="settings-layout"><div className="settings-main-column">
 <section className="settings-panel settings-profile-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">ACCOUNT</span><h2>Account & connection</h2><p>Your connected Google identity and Drive access.</p></div><span className="settings-icon"><ShieldCheck size={20}/></span></div><div className="settings-account-row"><div className="settings-account-avatar">{(userEmail[0]||'D').toUpperCase()}</div><div className="settings-account-copy"><strong>{userEmail.split('@')[0]||'Doc Vault user'}</strong><span>{userEmail}</span><small><i/> Google Drive connected</small></div><button className="library-secondary" onClick={onReconnect}>Reconnect Drive</button></div></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PERSONALIZATION</span><h2>Appearance & experience</h2><p>Make your workspace feel the way you like.</p></div><span className="settings-icon violet"><Files size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Default file view</strong><small>Choose how files open across your workspace.</small></span><select value={view} onChange={e=>{const v=e.target.value as 'grid'|'list';setView(v);saveSetting('view',v)}}><option value="grid">Grid view</option><option value="list">List view</option></select></label>
 <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose the workspace appearance. System follows your device preference.</small></span><select value={theme} onChange={e=>updateAppearance({theme:e.target.value as AppearancePreferences['theme']})}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
 <div className="settings-preference-row"><span><strong>Accent colour</strong><small>Personalize buttons, active navigation and highlights.</small></span><div className="dv-accent-picker">{[['violet','#7655d9','Violet'],['blue','#2878d0','Blue'],['indigo','#4f46e5','Indigo'],['emerald','#15966b','Emerald'],['rose','#df5278','Rose'],['orange','#d97706','Orange'],['teal','#0d9488','Teal']].map(([name,color,label])=><button type="button" key={name} title={label} aria-label={`${label} accent`} aria-pressed={accent===name} className={accent===name?'active':''} style={{'--swatch':color} as React.CSSProperties} onClick={()=>updateAppearance({accent:name as AppearancePreferences['accent']})}/>)}</div></div>
 <label className="settings-preference-row"><span><strong>Custom accent</strong><small>Choose any brand colour using the colour picker.</small></span><input aria-label="Custom accent colour" className="dv-colour-input" type="color" value={customAccent} onChange={e=>updateAppearance({accent:'custom',customAccent:e.target.value})}/></label>
 <label className="settings-preference-row"><span><strong>Interface density</strong><small>Adjust spacing in file lists and panels.</small></span><select value={density} onChange={e=>updateAppearance({density:e.target.value as AppearancePreferences['density']})}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
 <label className="settings-preference-row"><span><strong>Font size</strong><small>Adjust the overall interface text scale.</small></span><select value={fontSize} onChange={e=>updateAppearance({fontSize:e.target.value as AppearancePreferences['fontSize']})}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
 <label className="settings-preference-row"><span><strong>Corner style</strong><small>Choose the shape of cards and controls.</small></span><select value={corners} onChange={e=>updateAppearance({corners:e.target.value as AppearancePreferences['corners']})}><option value="rounded">Rounded</option><option value="sharp">Sharp</option></select></label>
 <label className="settings-preference-row"><span><strong>Sidebar</strong><small>Choose your preferred navigation width.</small></span><select value={sidebar} onChange={e=>updateAppearance({sidebar:e.target.value as AppearancePreferences['sidebar']})}><option value="expanded">Expanded</option><option value="collapsed">Collapsed</option></select></label>
 <div className="settings-preference-row"><span><strong>Reset appearance</strong><small>Restore the original Doc Vault appearance.</small></span><button type="button" className="library-secondary" onClick={()=>updateAppearance({theme:'light',accent:'violet',customAccent:'#7655d9',density:'comfortable',fontSize:'medium',corners:'rounded',sidebar:'expanded'})}>Reset to default</button></div>
 <label className="settings-preference-row"><span><strong>Default sorting</strong><small>Preferred file sorting order.</small></span><select value={sortBy} onChange={e=>{setSortBy(e.target.value);saveSetting('sort',e.target.value)}}><option value="modified">Last modified</option><option value="name">Name</option></select></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">UPLOAD EXPERIENCE</span><h2>Upload preferences</h2><p>Choose how Doc Vault responds to upload activity.</p></div><span className="settings-icon violet"><Cloud size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Upload completion notifications</strong><small>Show a notification when an upload finishes.</small></span><input type="checkbox" checked={uploadNotice} onChange={e=>{setUploadNotice(e.target.checked);saveSetting('upload-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Upload failure alerts</strong><small>Show an alert when an upload fails.</small></span><input type="checkbox" checked={failureNotice} onChange={e=>{setFailureNotice(e.target.checked);saveSetting('failure-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Duplicate file warning</strong><small>Preference for warning before uploading a possible duplicate.</small></span><input type="checkbox" checked={duplicateWarning} onChange={e=>{setDuplicateWarning(e.target.checked);saveSetting('duplicate-warning',String(e.target.checked))}}/></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">SECURITY CENTER</span><h2>Settings lock & sound</h2><p>Unlock Settings automatically when your microphone detects a finger snap.</p></div><span className="settings-icon green"><LockKeyhole size={20}/></span></div>
 <div className="settings-preference-row"><span><strong>Require finger-snap unlock</strong><small>When enabled, Settings listens for a real finger snap each time you open it. Microphone access is required.</small></span><input type="checkbox" checked={settingsLock} onChange={e=>{const enabled=e.target.checked;setSettingsLock(enabled);localStorage.setItem(settingsLockKey,String(enabled));setSettingsUnlocked(true);setMessage(enabled?'Settings lock enabled. It will be required the next time you open Settings.':'Settings lock disabled.')}}/></div>
 <div className="settings-preference-row"><span><strong>Finger-snap confirmation sound</strong><small>Play a short sound effect after the microphone detects your snap.</small></span><input type="checkbox" checked={snapSound} onChange={e=>{setSnapSound(e.target.checked);localStorage.setItem(settingsSoundKey,String(e.target.checked));setMessage('Unlock sound preference saved.')}}/></div>
 <label className="settings-preference-row"><span><strong>Snap volume</strong><small>Adjust the unlock sound volume.</small></span><input aria-label="Snap volume" type="range" min="0" max="100" value={soundVolume} onChange={e=>{const v=Number(e.target.value);setSoundVolume(v);localStorage.setItem(keyFor(userEmail,'sound-volume'),String(v))}} onMouseUp={playSnap} onTouchEnd={playSnap}/></label>
 <label className="settings-preference-row"><span><strong>Auto-lock preference</strong><small>Automatically require finger-snap verification again after inactivity while Settings is open.</small></span><select value={autoLock} onChange={e=>{setAutoLock(e.target.value);saveSetting('auto-lock',e.target.value)}}><option value="0">Never</option><option value="1">1 minute</option><option value="5">5 minutes</option><option value="15">15 minutes</option></select></label>
 <div className="settings-preference-row"><span><strong>Hidden Vault PIN</strong><small>{localStorage.getItem(pinStorageKey)?'A PIN is configured for this browser. Verify your face to reset it.':'No PIN has been configured yet.'}</small></span><FaceUnlockButton email={userEmail} onSuccess={()=>{playSnap();localStorage.removeItem(pinStorageKey);localStorage.removeItem(pinLengthStorageKey);setVaultPin('');setVaultPinConfirm('');setNewPinLength(4);setActivePinTarget('primary');setVaultPinError('');setMessage('Face verified. Your old PIN has been reset. Open Hidden Vault to create a new PIN.')}}/></div>
 <div className="settings-preference-row"><span><strong>Biometric profile</strong><small>Manage the face profile registered on this browser and device.</small></span></div><FaceSettings email={userEmail}/></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PRIVACY</span><h2>Local data controls</h2><p>Manage organization labels stored in this browser.</p></div><span className="settings-icon green"><ShieldCheck size={20}/></span></div><div className="settings-preference-row"><span><strong>Clear local organization labels</strong><small>Remove Favorites, Pinned and Hidden Vault labels for this account on this browser.</small></span><button className="library-danger" onClick={()=>{if(!window.confirm('Clear all Favorites, Pinned and Hidden Vault labels for this account on this browser?'))return;['favorites','pinned','hidden'].forEach(k=>localStorage.removeItem(keyFor(userEmail,k)));setFavorites([]);setPinned([]);setHidden([]);setMessage('Local organization labels cleared.')}}>Clear labels</button></div></section>
 </div><aside className="settings-side-column"><section className="settings-side-card settings-help-card"><span className="settings-side-icon"><Cloud size={20}/></span><h3>Doc Vault workspace</h3><p>Your files remain in Google Drive. Doc Vault manages the workspace experience and local organization preferences.</p><div className="settings-mini-stat"><span>Connection</span><strong>Connected</strong></div><div className="settings-mini-stat"><span>Preferences</span><strong>Saved locally</strong></div></section><section className="settings-side-card"><h3>Security status</h3><p>{settingsLock?'Settings access is protected by microphone-based finger-snap detection.':'Settings access lock is currently disabled.'}</p><div className="settings-mini-stat"><span>Unlock sound</span><strong>{snapSound?'Finger snap on':'Muted'}</strong></div><div className="settings-mini-stat"><span>Vault PIN</span><strong>{localStorage.getItem(pinStorageKey)?'Configured':'Not configured'}</strong></div></section><section className="settings-side-card"><h3>Storage & account</h3><p>Google Drive remains the source of truth for file storage. Storage totals should be read from Drive metadata rather than estimated in this browser.</p><button className="library-secondary" onClick={onReconnect}>Reconnect Google Drive</button></section></aside></div>{message&&<div className="settings-feedback" role="status">{message}</div>}</section>
 return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1><Icon size={25}/> {info.title}</h1><p>{info.subtitle}</p></div><div className="library-heading-actions">{page==='hidden'&&<button className="library-secondary" onClick={()=>setVaultUnlocked(false)}><LockKeyhole size={15}/> Lock vault</button>}<button className="library-secondary" onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div>
 <div className="library-toolbar"><label><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${info.title.toLowerCase()}…`}/></label><div><button className={view==='grid'?'active':''} onClick={()=>setView('grid')}>Grid</button><button className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div></div>
 {page==='shared'&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:12,margin:'16px 0'}}><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared items</span><strong>{files.length}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared by</span><strong>{new Set(files.map(f=>f.sharingUser?.emailAddress||f.owners?.[0]?.emailAddress).filter(Boolean)).size}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Folders</span><strong>{files.filter(f=>f.mimeType===folderMime).length}</strong></div></div><div style={{display:'flex',flexWrap:'wrap',gap:10,margin:'0 0 16px'}}><select aria-label="Filter shared files by type" value={sharedTypeFilter} onChange={e=>setSharedTypeFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All file types</option><option value="folders">Folders</option><option value="images">Images</option><option value="videos">Videos</option><option value="pdfs">PDFs</option><option value="files">Other files</option></select><select aria-label="Filter shared files by permission" value={sharedRoleFilter} onChange={e=>setSharedRoleFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All permissions</option><option value="reader">Viewer</option><option value="commenter">Commenter</option><option value="writer">Editor</option><option value="owner">Owner</option></select><select aria-label="Sort shared files" value={sharedSort} onChange={e=>setSharedSort(e.target.value as typeof sharedSort)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="shared">Sort: Recently shared</option><option value="modified">Recently modified</option><option value="name">Name</option><option value="size">Largest first</option></select></div></>}
 {visible.length>0&&page!=='trash'&&<div className="bulk-selection-row">
 <label className="bulk-select-all"><input type="checkbox" checked={visible.length>0&&visible.every(file=>selected.includes(file.id))} onChange={e=>setSelected(e.target.checked?visible.map(file=>file.id):[])} /> Select all</label>
 {selected.length>0&&<div className="bulk-action-toolbar"><strong>{selected.length} selected</strong>
 <button onClick={()=>void runBulk('download')} disabled={bulkBusy}>Open / Download</button>{page!=='shared'&&<button onClick={()=>void runBulk('move')} disabled={bulkBusy}>Move</button>}<button onClick={()=>void runBulk('favorite')} disabled={bulkBusy}>Favourite</button><button onClick={()=>void runBulk('pin')} disabled={bulkBusy}>Pin</button><button onClick={()=>void runBulk('hide')} disabled={bulkBusy}>Hide</button>{page!=='shared'&&<button className="bulk-delete" onClick={()=>void runBulk('trash')} disabled={bulkBusy}>Delete</button>}<button className="bulk-clear" onClick={()=>setSelected([])}>Clear</button></div>}</div>}
 {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span>{/sign in again|denied|permission/i.test(error)&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}{message&&<div className="drive-feedback success">{message}</div>}
 {loading?<div className="drive-state">Loading {info.title.toLowerCase()}…</div>:visible.length===0?<div className="drive-state empty"><Icon size={26}/><strong>{page==='favorites'?'No favorites yet':page==='pinned'?'Nothing pinned':page==='hidden'?'Your Hidden Vault is empty':page==='trash'?'Trash is empty':page==='shared'?'No items shared with you':'No recent items found'}</strong><span>{page==='favorites'||page==='pinned'||page==='hidden'?'Open My files and use the item menu to organize files.':'Try refreshing or changing your search.'}</span></div>:<div className={view==='grid'?'library-grid':'library-list'}>{visible.map(file=><article className={`library-item ${selected.includes(file.id)?"is-selected":""}`} key={file.id}><label className="bulk-item-check" aria-label={`Select ${file.name}`}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggleSelected(file.id)}/></label><div className="library-item-icon"><FileTypeIcon file={file}/></div><div className="library-item-main"><strong title={file.name}>{file.name}{page==='favorites'&&<Heart size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#dc6488'}}/>}{page==='pinned'&&<Pin size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#7650d8'}}/>}</strong><small>{file.mimeType===folderMime?'Folder':file.mimeType} · {niceDate(file.modifiedTime)}{page==='shared'?` · Shared ${niceDate(file.sharedWithMeTime||file.modifiedTime)}`:''}</small>{page==='shared'&&<small style={{display:'block',marginTop:4,color:'#64748b'}}>From: {file.sharingUser?.displayName||file.owners?.[0]?.displayName||file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress||'Owner details unavailable'}{(file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress)?` (${file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress})`:''} · Access: {({reader:'Viewer',commenter:'Commenter',writer:'Editor',owner:'Owner'} as Record<string,string>)[file.permissions?.[0]?.role||'']||'Not provided by Google'}</small>}</div><div className="library-item-actions">{page==='trash'?<><button title="Restore" onClick={()=>void trashAction(file,'restore')} disabled={busy===file.id}><RotateCcw size={16}/></button><button title="Permanently delete" onClick={()=>void trashAction(file,'delete')} disabled={busy===file.id}><XCircle size={16}/></button></>:<><button title="Open in Drive" onClick={()=>openFile(file)}><ExternalLink size={16}/></button><button title={favorites.includes(file.id)?'Remove favorite':'Add favorite'} onClick={()=>toggle('favorites',file)}><Heart size={16} fill={favorites.includes(file.id)?'currentColor':'none'}/></button><button title={pinned.includes(file.id)?'Unpin':'Pin'} onClick={()=>toggle('pinned',file)}><Pin size={16}/></button><button title={hidden.includes(file.id)?'Unhide':'Hide'} onClick={()=>toggle('hidden',file)}>{hidden.includes(file.id)?<Eye size={16}/>:<EyeOff size={16}/>}</button></>}</div></article>)}</div>}</section>
}
+bytesToBase64(salt)+'
function niceDate(value?:string){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(d)}
function openFile(file:DriveFile){const url=file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`;window.open(url,'_blank','noopener,noreferrer')}

// Uses the user's supplied original artwork for recognizable file-type icons.
function FileTypeIcon({file}:{file:DriveFile}){
 const name=file.name.toLowerCase()
 const mime=file.mimeType.toLowerCase()
 let icon=''
 if(mime===folderMime) icon='folder.webp'
 else if(mime==='application/pdf'||name.endsWith('.pdf')) icon='pdf.png'
 else if(/wordprocessingml|msword/.test(mime)||/\.(doc|docx)$/.test(name)) icon='word.png'
 else if(/spreadsheetml|ms-excel/.test(mime)||/\.(xls|xlsx|csv)$/.test(name)) icon='excel.png'
 else if(/presentationml|ms-powerpoint/.test(mime)||/\.(ppt|pptx)$/.test(name)) icon='powerpoint.png'
 else if(/zip|compressed/.test(mime)||/\.(zip|rar|7z)$/.test(name)) icon='zip.webp'
 else if(mime==='application/vnd.google-apps.form'||mime==='application/vnd.google-apps.forms') icon='google-forms.webp'
 else if(mime==='application/vnd.google-apps.video'||mime.startsWith('video/')) icon='google-vids.webp'
 else if(mime==='text/html'||name.endsWith('.html')||name.endsWith('.htm')) icon='html.webp'
 else if(mime==='text/css'||name.endsWith('.css')) icon='css.webp'
 else if(/inkscape/.test(mime)||name.endsWith('.svg')||name.endsWith('.ai')) icon='inkscape.png'
 else if(/oxps|xps/.test(mime)||/\.(oxps|xps)$/.test(name)) icon='oxps.webp'
 else if(/sqlite|database/.test(mime)||/\.(db|sqlite|sqlite3)$/.test(name)) icon='database.webp'
 if(!icon)return <FileIcon size={23}/>
 return <img src={`/file-type-icons/${icon}`} alt="" aria-hidden="true" style={{width:42,height:42,objectFit:'contain',display:'block',flexShrink:0}}/>
}
const pageInfo:Record<PageKey,{title:string;subtitle:string;icon:any}> = {recent:{title:'Recent',subtitle:'Your latest files and folders, sorted by last modification.',icon:Clock3},favorites:{title:'Favorites',subtitle:'Files you have marked as favorites on this device.',icon:Heart},pinned:{title:'Pinned',subtitle:'Keep important Drive items close at hand.',icon:Pin},shared:{title:'Shared with me',subtitle:'Files and folders shared with your Google account.',icon:Share2},trash:{title:'Trash',subtitle:'Restore items or permanently delete them from Google Drive.',icon:Trash2},hidden:{title:'Hidden vault',subtitle:'Items hidden from your regular Doc Vault workspace.',icon:LockKeyhole},settings:{title:'Settings',subtitle:'Manage your Doc Vault workspace preferences.',icon:Settings}}
export default function LibraryPage({page,userEmail,onReconnect}:{page:PageKey;userEmail:string;onReconnect:()=>void}){
 const [files,setFiles]=useState<DriveFile[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[query,setQuery]=useState(''),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[view,setView]=useState<'grid'|'list'>(()=>(localStorage.getItem(keyFor(userEmail,'view') as string)||'grid') as 'grid'|'list')
 const [favorites,setFavorites]=useState<string[]>(()=>readIds(userEmail,'favorites')),[pinned,setPinned]=useState<string[]>(()=>readIds(userEmail,'pinned')),[hidden,setHidden]=useState<string[]>(()=>readIds(userEmail,'hidden'))
 const loadRequestRef=useRef(0)
 const [selected,setSelected]=useState<string[]>([])
 const [sharedTypeFilter,setSharedTypeFilter]=useState('all')
 const [sharedRoleFilter,setSharedRoleFilter]=useState('all')
 const [sharedSort,setSharedSort]=useState<'shared'|'modified'|'name'|'size'>('shared')
 const [bulkBusy,setBulkBusy]=useState(false)
 const [vaultPin,setVaultPin]=useState(''),[vaultPinConfirm,setVaultPinConfirm]=useState(''),[vaultPinError,setVaultPinError]=useState(''),[vaultUnlocked,setVaultUnlocked]=useState(false),[vaultPinBusy,setVaultPinBusy]=useState(false)
 const [newPinLength,setNewPinLength]=useState<4|6>(4)
 const [activePinTarget,setActivePinTarget]=useState<'primary'|'confirm'>('primary')
 const settingsLockKey=`docvault:settings-lock:${userEmail}`
 const settingsSoundKey=`docvault:settings-sound:${userEmail}`
 const [settingsUnlocked,setSettingsUnlocked]=useState(false)
 const [snapListenStatus,setSnapListenStatus]=useState<'idle'|'requesting'|'listening'|'denied'|'error'>('idle')
 const [snapDetected,setSnapDetected]=useState(false)
 const snapStreamRef=useRef<MediaStream|null>(null)
 const [settingsLock,setSettingsLock]=useState(()=>localStorage.getItem(settingsLockKey)==='true')
 const [snapSound,setSnapSound]=useState(()=>localStorage.getItem(settingsSoundKey)!=='false')
 const [theme,setTheme]=useState(()=>readAppearance().theme)
 const [density,setDensity]=useState(()=>readAppearance().density)
 const [accent,setAccent]=useState(()=>readAppearance().accent)
 const [customAccent,setCustomAccent]=useState(()=>readAppearance().customAccent)
 const [fontSize,setFontSize]=useState(()=>readAppearance().fontSize)
 const [corners,setCorners]=useState(()=>readAppearance().corners)
 const [sidebar,setSidebar]=useState(()=>readAppearance().sidebar)
 const updateAppearance=(patch:Partial<AppearancePreferences>)=>{const next={...readAppearance(),theme,density,accent,customAccent,fontSize,corners,sidebar,...patch};setTheme(next.theme);setDensity(next.density);setAccent(next.accent);setCustomAccent(next.customAccent);setFontSize(next.fontSize);setCorners(next.corners);setSidebar(next.sidebar);saveAppearance(next);Object.entries(next).forEach(([key,value])=>localStorage.setItem(keyFor(userEmail,`appearance-${key}`),String(value)));localStorage.setItem(keyFor(userEmail,'theme'),next.theme);localStorage.setItem(keyFor(userEmail,'accent'),next.accent);localStorage.setItem(keyFor(userEmail,'density'),next.density);setMessage('Appearance preference saved on this browser.')} 
 const [sortBy,setSortBy]=useState(()=>localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
 const [uploadNotice,setUploadNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
 const [failureNotice,setFailureNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
 const [duplicateWarning,setDuplicateWarning]=useState(()=>localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
 const [autoLock,setAutoLock]=useState(()=>localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
 const [soundVolume,setSoundVolume]=useState(()=>Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))||'55'))
 const saveSetting=(kind:string,value:string)=>{localStorage.setItem(keyFor(userEmail,kind),value);setMessage('Preference saved on this browser.')}
 const playSnap=()=>{if(!snapSound)return;try{const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext;if(!AudioContextClass)return;const ctx=new AudioContextClass();const now=ctx.currentTime;const gain=ctx.createGain();const osc=ctx.createOscillator();osc.type='triangle';osc.frequency.setValueAtTime(1450,now);osc.frequency.exponentialRampToValueAtTime(520,now+0.055);gain.gain.setValueAtTime(Math.max(.001,soundVolume/100*.16),now);gain.gain.exponentialRampToValueAtTime(.001,now+0.085);osc.connect(gain);gain.connect(ctx.destination);osc.start(now);osc.stop(now+.09);osc.onended=()=>void ctx.close()}catch{}}
 const pinStorageKey=`docvault:hidden-pin:${userEmail}`
 const pinLengthStorageKey=`docvault:hidden-pin-length:${userEmail}`
 const storedPin=localStorage.getItem(pinStorageKey)
 const activePinLength=(Number(localStorage.getItem(pinLengthStorageKey))===4?4:6) as 4|6
 async function submitVaultPin(){
  setVaultPinError('')
  const requiredLength=storedPin?activePinLength:newPinLength
  const currentValue=activePinTarget==='confirm'?vaultPinConfirm:vaultPin
  if(currentValue.length!==requiredLength){setVaultPinError(`Enter all ${requiredLength} PIN digits.`);return}
  if(!storedPin&&activePinTarget==='primary'){setActivePinTarget('confirm');setVaultPinConfirm('');return}
  setVaultPinBusy(true)
  try{
   if(!storedPin){if(vaultPin!==vaultPinConfirm){setVaultPinError('The PIN entries do not match. Please enter the confirmation again.');setVaultPinConfirm('');setActivePinTarget('confirm');return}localStorage.setItem(pinStorageKey,await hashPin(vaultPin));localStorage.setItem(pinLengthStorageKey,String(requiredLength));setVaultUnlocked(true);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}
   else if(await hashPin(vaultPin)===storedPin){setVaultUnlocked(true);setVaultPin('')}
   else setVaultPinError('Incorrect PIN. Please try again.')
  }catch{setVaultPinError('Could not securely verify the PIN in this browser.')}finally{setVaultPinBusy(false)}
 }
 useEffect(()=>{setVaultUnlocked(false);setVaultPin('');setVaultPinConfirm('');setVaultPinError('')},[userEmail,page])
 useEffect(()=>{if(page==='settings'){setSettingsLock(localStorage.getItem(settingsLockKey)==='true');setSnapSound(localStorage.getItem(settingsSoundKey)!=='false');setSettingsUnlocked(localStorage.getItem(settingsLockKey)!=='true')}else setSettingsUnlocked(false)},[userEmail,page])
 useEffect(()=>{
  if(page!=='settings'||!settingsLock||settingsUnlocked){setSnapListenStatus('idle');setSnapDetected(false);return}
  let cancelled=false
  let audioContext:AudioContext|null=null
  let animationFrame=0
  let stream:MediaStream|null=null
  let previousRms=0
  let lastDetection=0
  const stop=()=>{cancelAnimationFrame(animationFrame);stream?.getTracks().forEach(track=>track.stop());if(audioContext&&audioContext.state!=='closed')void audioContext.close();if(snapStreamRef.current===stream)snapStreamRef.current=null}
  const start=async()=>{
   if(!navigator.mediaDevices?.getUserMedia){setSnapListenStatus('error');return}
   setSnapListenStatus('requesting')
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
    if(cancelled){stream.getTracks().forEach(track=>track.stop());return}
    snapStreamRef.current=stream
    const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext
    if(!AudioContextClass)throw new Error('Audio detection is not supported in this browser.')
    audioContext=new AudioContextClass()
    if(audioContext.state==='suspended')await audioContext.resume()
    const source=audioContext.createMediaStreamSource(stream)
    const analyser=audioContext.createAnalyser()
    // Short analysis windows help distinguish a sharp finger-snap transient from speech.
    analyser.fftSize=1024
    analyser.smoothingTimeConstant=0.04
    source.connect(analyser)
    const timeData=new Float32Array(analyser.fftSize)
    const frequencyData=new Uint8Array(analyser.frequencyBinCount)
    setSnapListenStatus('listening')
    const detect=()=>{
     if(cancelled||!audioContext)return
     analyser.getFloatTimeDomainData(timeData)
     analyser.getByteFrequencyData(frequencyData)
     let sum=0,peak=0
     for(let i=0;i<timeData.length;i++){const value=Math.abs(timeData[i]);sum+=value*value;if(value>peak)peak=value}
     const rms=Math.sqrt(sum/timeData.length)
     let low=0,mid=0,high=0,total=0
     for(let i=1;i<frequencyData.length;i++){
      const value=frequencyData[i];total+=value
      const hz=i*audioContext.sampleRate/analyser.fftSize
      if(hz<1400)low+=value
      else if(hz<3000)mid+=value
      else if(hz<9000)high+=value
     }
     const highRatio=total?high/total:0
     const lowRatio=total?low/total:1
     const crestFactor=rms?peak/rms:0
     const now=performance.now()
     // Use a more microphone-tolerant snap heuristic: a short transient peak,
     // elevated high-frequency energy, and a fast rise above the adaptive noise floor.
     // Browser microphones vary widely, so avoid overly strict fixed thresholds.
     const sharpSnap=peak>.10&&rms>.012&&rms>Math.max(.012,previousRms*1.55)&&highRatio>.34&&high>mid*.40&&lowRatio<.48&&crestFactor>2.35
     if(sharpSnap&&now-lastDetection>1400){
      lastDetection=now
      setSnapDetected(true)
      playSnap()
      setTimeout(()=>{if(!cancelled){setSettingsUnlocked(true);setMessage('Finger snap detected. Settings unlocked.')}},650)
      return
     }
     previousRms=previousRms*.82+rms*.18
     animationFrame=requestAnimationFrame(detect)
    }
    animationFrame=requestAnimationFrame(detect)
   }catch(error){
    if(cancelled)return
    const name=(error as DOMException)?.name
    setSnapListenStatus(name==='NotAllowedError'||name==='PermissionDeniedError'?'denied':'error')
   }
  }
  void start()
  return()=>{cancelled=true;stop()}
 },[page,settingsLock,settingsUnlocked])
 useEffect(()=>{applyAppearance({...readAppearance(),theme,accent,density,customAccent,fontSize,corners,sidebar})},[theme,accent,density,customAccent,fontSize,corners,sidebar])
 useEffect(()=>{if(page!=='settings'||!settingsLock||!settingsUnlocked||autoLock==='0')return;const timeoutMs=Number(autoLock)*60_000;let timer:number;const lock=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>setSettingsUnlocked(false),timeoutMs)};const events=['pointerdown','keydown','touchstart','mousemove'];events.forEach(event=>window.addEventListener(event,lock,{passive:true}));lock();return()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,lock))}},[page,settingsLock,settingsUnlocked,autoLock])
 useEffect(()=>{if(page==='hidden'&&!storedPin&&activePinTarget==='primary'&&vaultPin.length===newPinLength){setActivePinTarget('confirm')}},[page,storedPin,activePinTarget,vaultPin,newPinLength])
 useEffect(()=>{
  if(page!=='hidden'||vaultUnlocked)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.ctrlKey||event.altKey||event.metaKey)return
   const target=event.target as HTMLElement|null
   if(target&&(['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return
   const isConfirm=!storedPin&&activePinTarget==='confirm'
   const current=isConfirm?vaultPinConfirm:vaultPin
   const setter=isConfirm?setVaultPinConfirm:setVaultPin
   const limit=storedPin?activePinLength:newPinLength
   if(/^\d$/.test(event.key)){event.preventDefault();if(current.length<limit)setter(current+event.key)}
   else if(event.key==='Backspace'){event.preventDefault();setter(current.slice(0,-1))}
   else if(event.key==='Escape'){event.preventDefault();setter('')}
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 },[page,vaultUnlocked,activePinTarget,vaultPin,vaultPinConfirm,storedPin,activePinLength,newPinLength])
 const mode:DriveListMode=page==='shared'?'shared':page==='trash'?'trash':'recent'
 const load=useCallback(async()=>{const requestId=++loadRequestRef.current;setLoading(true);setError('');setMessage('');try{let token:string|undefined;const all:DriveFile[]=[];const seen=new Set<string>();do{const result=await listDriveFiles(token,undefined,query.trim()||undefined,true,mode);if(requestId!==loadRequestRef.current)return;for(const f of result.files){if(f.id&&!seen.has(f.id)){seen.add(f.id);all.push(f)}}token=result.nextPageToken}while(token);if(requestId!==loadRequestRef.current)return;all.sort((a,b)=>sortBy==='name'?a.name.localeCompare(b.name):new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime());setFiles(all)}catch(e){if(requestId!==loadRequestRef.current)return;const m=e instanceof Error?e.message:'Could not load this section.';setError(m)}finally{if(requestId===loadRequestRef.current)setLoading(false)}},[mode,query,sortBy])
 useEffect(()=>{const base=readAppearance();const get=(key:string)=>localStorage.getItem(keyFor(userEmail,`appearance-${key}`));setTheme((get('theme')||localStorage.getItem(keyFor(userEmail,'theme'))||base.theme) as AppearancePreferences['theme']);setAccent((get('accent')||localStorage.getItem(keyFor(userEmail,'accent'))||base.accent) as AppearancePreferences['accent']);setCustomAccent(get('customAccent')||base.customAccent);setDensity((get('density')||localStorage.getItem(keyFor(userEmail,'density'))||base.density) as AppearancePreferences['density']);setFontSize((get('fontSize')||base.fontSize) as AppearancePreferences['fontSize']);setCorners((get('corners')||base.corners) as AppearancePreferences['corners']);setSidebar((get('sidebar')||base.sidebar) as AppearancePreferences['sidebar'])},[userEmail])
 useEffect(()=>{if(page!=='settings')void load()},[load,page])
 useEffect(()=>{
  setFavorites(readIds(userEmail,'favorites'))
  setPinned(readIds(userEmail,'pinned'))
  setHidden(readIds(userEmail,'hidden'))
  setView((localStorage.getItem(keyFor(userEmail,'view'))||'grid') as 'grid'|'list')
  setSortBy(localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
  setUploadNotice(localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
  setFailureNotice(localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
  setDuplicateWarning(localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
  setAutoLock(localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
  const savedVolume=Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))??'55')
  setSoundVolume(Number.isFinite(savedVolume)?Math.min(100,Math.max(0,savedVolume)):55)
 },[userEmail])
 useEffect(()=>{setSelected([])},[page,query,files])
 const ids=page==='favorites'?favorites:page==='pinned'?pinned:page==='hidden'?hidden:[]
 const visible=useMemo(()=>{let list=page==='favorites'||page==='pinned'||page==='hidden'?files.filter(f=>ids.includes(f.id)):files;if(page==='recent')list=list.filter(f=>!hidden.includes(f.id));list=list.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));if(page==='favorites'||page==='pinned'){list=[...list].sort((a,b)=>ids.indexOf(b.id)-ids.indexOf(a.id))}if(page==='shared'){if(sharedTypeFilter!=='all')list=list.filter(f=>sharedTypeFilter==='folders'?f.mimeType===folderMime:sharedTypeFilter==='images'?f.mimeType.startsWith('image/'):sharedTypeFilter==='videos'?f.mimeType.startsWith('video/'):sharedTypeFilter==='pdfs'?f.mimeType==='application/pdf':f.mimeType!==folderMime);if(sharedRoleFilter!=='all')list=list.filter(f=>(f.permissions||[]).some(p=>p.role===sharedRoleFilter));list=[...list].sort((a,b)=>sharedSort==='name'?a.name.localeCompare(b.name):sharedSort==='size'?Number(b.size||0)-Number(a.size||0):sharedSort==='modified'?new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime():Date.parse(String(b.sharedWithMeTime||b.modifiedTime||''))-Date.parse(String(a.sharedWithMeTime||a.modifiedTime||'')))}return list},[files,page,ids,query,hidden,sharedTypeFilter,sharedRoleFilter,sharedSort])
 const toggle=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden;const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id];writeIds(userEmail,kind,next);if(kind==='favorites')setFavorites(next);if(kind==='pinned')setPinned(next);if(kind==='hidden')setHidden(next);setMessage(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)}
 async function trashAction(file:DriveFile,action:'restore'|'delete'){if(action==='delete'&&!window.confirm(`Permanently delete “${file.name}”? This cannot be undone.`))return;setBusy(file.id);setError('');try{await performDriveAction(action,file.id);setFiles(current=>current.filter(f=>f.id!==file.id));setMessage(action==='restore'?`Restored “${file.name}”.`:`Permanently deleted “${file.name}”.`)}catch(e){setError(e instanceof Error?e.message:'The action failed.')}finally{setBusy('')}}

 const selectedFiles=visible.filter(file=>selected.includes(file.id))
 const toggleSelected=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
 const bulkLabel=(kind:'favorites'|'pinned'|'hidden')=>{
  const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden
  const add=selectedFiles.filter(file=>!current.includes(file.id)).map(file=>file.id)
  const remove=selectedFiles.filter(file=>current.includes(file.id)).map(file=>file.id)
  const next=[...current.filter(id=>!remove.includes(id)),...add]
  writeIds(userEmail,kind,next)
  if(kind==='favorites')setFavorites(next);else if(kind==='pinned')setPinned(next);else setHidden(next)
  setMessage(`${selectedFiles.length} item(s) updated in ${kind}.`)
  setSelected([])
 }
 const runBulk=async(action:'download'|'favorite'|'pin'|'hide'|'trash'|'move')=>{
  if(!selectedFiles.length)return
  if(action==='favorite'||action==='pin'||action==='hide'){bulkLabel(action==='favorite'?'favorites':action==='pin'?'pinned':'hidden');return}
  if(action==='download'){selectedFiles.forEach(file=>openFile(file));setMessage(`Opened ${selectedFiles.length} item(s) in Google Drive for download.`);setSelected([]);return}
  if(action==='trash'){
   if(!window.confirm(`Move ${selectedFiles.length} selected item(s) to Trash?`))return
   setBulkBusy(true)
   try{for(const file of selectedFiles)await performDriveAction('trash',file.id);setFiles(current=>current.filter(file=>!selected.includes(file.id)));setMessage(`${selectedFiles.length} item(s) moved to Trash.`);setSelected([])}
   catch(e){setError(e instanceof Error?e.message:'Some items could not be moved to Trash.')}
   finally{setBulkBusy(false)}
   return
  }
  const destinationFolderId=window.prompt('Enter the destination Google Drive folder ID:')
  if(!destinationFolderId)return
  setBulkBusy(true)
  try{for(const file of selectedFiles)await performDriveAction('move',file.id,{destinationFolderId});setMessage(`${selectedFiles.length} item(s) moved.`);setSelected([]);await load()}
  catch(e){setError(e instanceof Error?e.message:'Some items could not be moved.')}
  finally{setBulkBusy(false)}
 }

 function renderPinPad(value:string,setValue:(value:string)=>void,label:string,length:4|6){
  const targetKey=label==='CONFIRM PIN'?'confirm':'primary'
  const inputId=`vault-pin-input-${label.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`
  return <div className="vault-keypad-group">
   <span className="vault-keypad-label">{label}</span>
   <div className="vault-pin-slots" onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}}>
    {Array.from({length},(_,i)=><button type="button" key={i} className={`vault-pin-slot ${i<value.length?'filled':''} ${i===value.length?'current':''}`} onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}} aria-label={`PIN digit ${i+1}`}>{i<value.length?'•':''}</button>)}
   </div>
   <input id={inputId} className="vault-pin-keyboard-input" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={value} maxLength={length} aria-label={label} onFocus={()=>setActivePinTarget(targetKey)} onChange={e=>setValue(e.target.value.replace(/\D/g,'').slice(0,length))}/>
   <div className="vault-keypad">
    {['1','2','3','4','5','6','7','8','9','clear','0','back'].map(key=><button type="button" key={key} className={key==='clear'||key==='back'?'utility':''} onClick={()=>setValue(key==='clear'?'':key==='back'?value.slice(0,-1):value.length<length?value+key:value)}>{key==='clear'?'Clear':key==='back'?'⌫':key}</button>)}
   </div>
  </div>
 }

 const info=pageInfo[page],Icon=info.icon
 if(page==='hidden'&&!vaultUnlocked)return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">PRIVATE WORKSPACE</p><h1><LockKeyhole size={25}/> Hidden Vault</h1><p>{storedPin?'Enter your PIN to unlock hidden items.':'Create a PIN to protect your Hidden Vault.'}</p></div></div><div className="library-settings-card vault-pin-card"><div className="vault-lock-mark"><ShieldCheck size={30}/></div><h2>{storedPin?'Unlock Hidden Vault':'Set your Hidden Vault PIN'}</h2><p>Your PIN is stored as a one-way hash in this browser. It is an app access lock, not file encryption.</p><FaceUnlockButton email={userEmail} onSuccess={()=>setVaultUnlocked(true)}/>{!storedPin&&<div className="vault-pin-length-picker"><span>PIN length</span><button type="button" className={newPinLength===4?'active':''} onClick={()=>{setNewPinLength(4);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>4 digits</button><button type="button" className={newPinLength===6?'active':''} onClick={()=>{setNewPinLength(6);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>6 digits</button></div>}{renderPinPad(storedPin||activePinTarget==='primary'?vaultPin:vaultPinConfirm,storedPin||activePinTarget==='primary'?setVaultPin:setVaultPinConfirm,storedPin?'ENTER PIN':activePinTarget==='primary'?'CREATE PIN':'CONFIRM PIN',storedPin?activePinLength:newPinLength)}{vaultPinError&&<p className="library-message">{vaultPinError}</p>}<button className="library-primary vault-unlock-button" onClick={()=>void submitVaultPin()} disabled={vaultPinBusy}>{vaultPinBusy?'Please wait…':storedPin?'Unlock vault':activePinTarget==='primary'?'Continue to confirmation':'Confirm & create PIN'}</button></div></section>
 if(page==='settings'&&settingsLock&&!settingsUnlocked)return <section className="library-page settings-page settings-lock-screen"><div className={`settings-lock-card ${snapDetected?'snap-detected':''}`}><div className="settings-lock-topline"><span className="settings-lock-mark"><LockKeyhole size={25}/></span><span className="settings-lock-badge"><span/> PRIVATE AREA</span></div><span className="settings-kicker">DOC VAULT · SECURITY GATE</span><h1>Settings are locked</h1><p className="settings-lock-intro">To continue, make <strong>one sharp finger snap</strong> near your microphone.</p><div className={`snap-unlock-visual ${snapListenStatus==='listening'?'is-listening':''} ${snapDetected?'is-detected':''}`} aria-hidden="true"><div className="snap-visual-rings"><span/><span/><span/></div><div className="snap-visual-icon"><AudioLines size={32}/></div></div><div className="snap-instruction"><span className="snap-instruction-icon"><Mic size={16}/></span><span>{snapDetected?'SNAP RECOGNIZED':'MAKE ONE FINGER SNAP'}</span><span className="snap-live-dot"/></div><div className="snap-listen-status" role="status">{snapListenStatus==='requesting'?'Requesting microphone permission…':snapListenStatus==='listening'?'Microphone active · Waiting for a sharp finger snap':snapListenStatus==='denied'?'Microphone permission denied. Allow microphone access for localhost in your browser settings, then reopen Settings.':snapListenStatus==='error'?'Microphone unavailable. Check browser permissions and your input device, then reopen Settings.':'Preparing microphone…'}</div><div className="settings-lock-divider"/><small className="settings-lock-footnote">No clicking or button press is required. Voice and ordinary sounds are filtered; Settings opens when a snap-like sound is detected.</small></div></section>
 if(page==='settings')return <section className="library-page settings-page"><div className="library-heading"><div><p className="eyebrow">WORKSPACE CONTROL CENTER</p><h1><Settings size={25}/> Settings</h1><p>Personalize your Doc Vault experience and manage account security.</p></div><div className="settings-status-pill"><span/> All systems ready</div></div><div className="settings-layout"><div className="settings-main-column">
 <section className="settings-panel settings-profile-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">ACCOUNT</span><h2>Account & connection</h2><p>Your connected Google identity and Drive access.</p></div><span className="settings-icon"><ShieldCheck size={20}/></span></div><div className="settings-account-row"><div className="settings-account-avatar">{(userEmail[0]||'D').toUpperCase()}</div><div className="settings-account-copy"><strong>{userEmail.split('@')[0]||'Doc Vault user'}</strong><span>{userEmail}</span><small><i/> Google Drive connected</small></div><button className="library-secondary" onClick={onReconnect}>Reconnect Drive</button></div></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PERSONALIZATION</span><h2>Appearance & experience</h2><p>Make your workspace feel the way you like.</p></div><span className="settings-icon violet"><Files size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Default file view</strong><small>Choose how files open across your workspace.</small></span><select value={view} onChange={e=>{const v=e.target.value as 'grid'|'list';setView(v);saveSetting('view',v)}}><option value="grid">Grid view</option><option value="list">List view</option></select></label>
 <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose the workspace appearance. System follows your device preference.</small></span><select value={theme} onChange={e=>updateAppearance({theme:e.target.value as AppearancePreferences['theme']})}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
 <div className="settings-preference-row"><span><strong>Accent colour</strong><small>Personalize buttons, active navigation and highlights.</small></span><div className="dv-accent-picker">{[['violet','#7655d9','Violet'],['blue','#2878d0','Blue'],['indigo','#4f46e5','Indigo'],['emerald','#15966b','Emerald'],['rose','#df5278','Rose'],['orange','#d97706','Orange'],['teal','#0d9488','Teal']].map(([name,color,label])=><button type="button" key={name} title={label} aria-label={`${label} accent`} aria-pressed={accent===name} className={accent===name?'active':''} style={{'--swatch':color} as React.CSSProperties} onClick={()=>updateAppearance({accent:name as AppearancePreferences['accent']})}/>)}</div></div>
 <label className="settings-preference-row"><span><strong>Custom accent</strong><small>Choose any brand colour using the colour picker.</small></span><input aria-label="Custom accent colour" className="dv-colour-input" type="color" value={customAccent} onChange={e=>updateAppearance({accent:'custom',customAccent:e.target.value})}/></label>
 <label className="settings-preference-row"><span><strong>Interface density</strong><small>Adjust spacing in file lists and panels.</small></span><select value={density} onChange={e=>updateAppearance({density:e.target.value as AppearancePreferences['density']})}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
 <label className="settings-preference-row"><span><strong>Font size</strong><small>Adjust the overall interface text scale.</small></span><select value={fontSize} onChange={e=>updateAppearance({fontSize:e.target.value as AppearancePreferences['fontSize']})}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
 <label className="settings-preference-row"><span><strong>Corner style</strong><small>Choose the shape of cards and controls.</small></span><select value={corners} onChange={e=>updateAppearance({corners:e.target.value as AppearancePreferences['corners']})}><option value="rounded">Rounded</option><option value="sharp">Sharp</option></select></label>
 <label className="settings-preference-row"><span><strong>Sidebar</strong><small>Choose your preferred navigation width.</small></span><select value={sidebar} onChange={e=>updateAppearance({sidebar:e.target.value as AppearancePreferences['sidebar']})}><option value="expanded">Expanded</option><option value="collapsed">Collapsed</option></select></label>
 <div className="settings-preference-row"><span><strong>Reset appearance</strong><small>Restore the original Doc Vault appearance.</small></span><button type="button" className="library-secondary" onClick={()=>updateAppearance({theme:'light',accent:'violet',customAccent:'#7655d9',density:'comfortable',fontSize:'medium',corners:'rounded',sidebar:'expanded'})}>Reset to default</button></div>
 <label className="settings-preference-row"><span><strong>Default sorting</strong><small>Preferred file sorting order.</small></span><select value={sortBy} onChange={e=>{setSortBy(e.target.value);saveSetting('sort',e.target.value)}}><option value="modified">Last modified</option><option value="name">Name</option></select></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">UPLOAD EXPERIENCE</span><h2>Upload preferences</h2><p>Choose how Doc Vault responds to upload activity.</p></div><span className="settings-icon violet"><Cloud size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Upload completion notifications</strong><small>Show a notification when an upload finishes.</small></span><input type="checkbox" checked={uploadNotice} onChange={e=>{setUploadNotice(e.target.checked);saveSetting('upload-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Upload failure alerts</strong><small>Show an alert when an upload fails.</small></span><input type="checkbox" checked={failureNotice} onChange={e=>{setFailureNotice(e.target.checked);saveSetting('failure-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Duplicate file warning</strong><small>Preference for warning before uploading a possible duplicate.</small></span><input type="checkbox" checked={duplicateWarning} onChange={e=>{setDuplicateWarning(e.target.checked);saveSetting('duplicate-warning',String(e.target.checked))}}/></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">SECURITY CENTER</span><h2>Settings lock & sound</h2><p>Unlock Settings automatically when your microphone detects a finger snap.</p></div><span className="settings-icon green"><LockKeyhole size={20}/></span></div>
 <div className="settings-preference-row"><span><strong>Require finger-snap unlock</strong><small>When enabled, Settings listens for a real finger snap each time you open it. Microphone access is required.</small></span><input type="checkbox" checked={settingsLock} onChange={e=>{const enabled=e.target.checked;setSettingsLock(enabled);localStorage.setItem(settingsLockKey,String(enabled));setSettingsUnlocked(true);setMessage(enabled?'Settings lock enabled. It will be required the next time you open Settings.':'Settings lock disabled.')}}/></div>
 <div className="settings-preference-row"><span><strong>Finger-snap confirmation sound</strong><small>Play a short sound effect after the microphone detects your snap.</small></span><input type="checkbox" checked={snapSound} onChange={e=>{setSnapSound(e.target.checked);localStorage.setItem(settingsSoundKey,String(e.target.checked));setMessage('Unlock sound preference saved.')}}/></div>
 <label className="settings-preference-row"><span><strong>Snap volume</strong><small>Adjust the unlock sound volume.</small></span><input aria-label="Snap volume" type="range" min="0" max="100" value={soundVolume} onChange={e=>{const v=Number(e.target.value);setSoundVolume(v);localStorage.setItem(keyFor(userEmail,'sound-volume'),String(v))}} onMouseUp={playSnap} onTouchEnd={playSnap}/></label>
 <label className="settings-preference-row"><span><strong>Auto-lock preference</strong><small>Automatically require finger-snap verification again after inactivity while Settings is open.</small></span><select value={autoLock} onChange={e=>{setAutoLock(e.target.value);saveSetting('auto-lock',e.target.value)}}><option value="0">Never</option><option value="1">1 minute</option><option value="5">5 minutes</option><option value="15">15 minutes</option></select></label>
 <div className="settings-preference-row"><span><strong>Hidden Vault PIN</strong><small>{localStorage.getItem(pinStorageKey)?'A PIN is configured for this browser. Verify your face to reset it.':'No PIN has been configured yet.'}</small></span><FaceUnlockButton email={userEmail} onSuccess={()=>{playSnap();localStorage.removeItem(pinStorageKey);localStorage.removeItem(pinLengthStorageKey);setVaultPin('');setVaultPinConfirm('');setNewPinLength(4);setActivePinTarget('primary');setVaultPinError('');setMessage('Face verified. Your old PIN has been reset. Open Hidden Vault to create a new PIN.')}}/></div>
 <div className="settings-preference-row"><span><strong>Biometric profile</strong><small>Manage the face profile registered on this browser and device.</small></span></div><FaceSettings email={userEmail}/></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PRIVACY</span><h2>Local data controls</h2><p>Manage organization labels stored in this browser.</p></div><span className="settings-icon green"><ShieldCheck size={20}/></span></div><div className="settings-preference-row"><span><strong>Clear local organization labels</strong><small>Remove Favorites, Pinned and Hidden Vault labels for this account on this browser.</small></span><button className="library-danger" onClick={()=>{if(!window.confirm('Clear all Favorites, Pinned and Hidden Vault labels for this account on this browser?'))return;['favorites','pinned','hidden'].forEach(k=>localStorage.removeItem(keyFor(userEmail,k)));setFavorites([]);setPinned([]);setHidden([]);setMessage('Local organization labels cleared.')}}>Clear labels</button></div></section>
 </div><aside className="settings-side-column"><section className="settings-side-card settings-help-card"><span className="settings-side-icon"><Cloud size={20}/></span><h3>Doc Vault workspace</h3><p>Your files remain in Google Drive. Doc Vault manages the workspace experience and local organization preferences.</p><div className="settings-mini-stat"><span>Connection</span><strong>Connected</strong></div><div className="settings-mini-stat"><span>Preferences</span><strong>Saved locally</strong></div></section><section className="settings-side-card"><h3>Security status</h3><p>{settingsLock?'Settings access is protected by microphone-based finger-snap detection.':'Settings access lock is currently disabled.'}</p><div className="settings-mini-stat"><span>Unlock sound</span><strong>{snapSound?'Finger snap on':'Muted'}</strong></div><div className="settings-mini-stat"><span>Vault PIN</span><strong>{localStorage.getItem(pinStorageKey)?'Configured':'Not configured'}</strong></div></section><section className="settings-side-card"><h3>Storage & account</h3><p>Google Drive remains the source of truth for file storage. Storage totals should be read from Drive metadata rather than estimated in this browser.</p><button className="library-secondary" onClick={onReconnect}>Reconnect Google Drive</button></section></aside></div>{message&&<div className="settings-feedback" role="status">{message}</div>}</section>
 return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1><Icon size={25}/> {info.title}</h1><p>{info.subtitle}</p></div><div className="library-heading-actions">{page==='hidden'&&<button className="library-secondary" onClick={()=>setVaultUnlocked(false)}><LockKeyhole size={15}/> Lock vault</button>}<button className="library-secondary" onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div>
 <div className="library-toolbar"><label><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${info.title.toLowerCase()}…`}/></label><div><button className={view==='grid'?'active':''} onClick={()=>setView('grid')}>Grid</button><button className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div></div>
 {page==='shared'&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:12,margin:'16px 0'}}><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared items</span><strong>{files.length}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared by</span><strong>{new Set(files.map(f=>f.sharingUser?.emailAddress||f.owners?.[0]?.emailAddress).filter(Boolean)).size}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Folders</span><strong>{files.filter(f=>f.mimeType===folderMime).length}</strong></div></div><div style={{display:'flex',flexWrap:'wrap',gap:10,margin:'0 0 16px'}}><select aria-label="Filter shared files by type" value={sharedTypeFilter} onChange={e=>setSharedTypeFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All file types</option><option value="folders">Folders</option><option value="images">Images</option><option value="videos">Videos</option><option value="pdfs">PDFs</option><option value="files">Other files</option></select><select aria-label="Filter shared files by permission" value={sharedRoleFilter} onChange={e=>setSharedRoleFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All permissions</option><option value="reader">Viewer</option><option value="commenter">Commenter</option><option value="writer">Editor</option><option value="owner">Owner</option></select><select aria-label="Sort shared files" value={sharedSort} onChange={e=>setSharedSort(e.target.value as typeof sharedSort)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="shared">Sort: Recently shared</option><option value="modified">Recently modified</option><option value="name">Name</option><option value="size">Largest first</option></select></div></>}
 {visible.length>0&&page!=='trash'&&<div className="bulk-selection-row">
 <label className="bulk-select-all"><input type="checkbox" checked={visible.length>0&&visible.every(file=>selected.includes(file.id))} onChange={e=>setSelected(e.target.checked?visible.map(file=>file.id):[])} /> Select all</label>
 {selected.length>0&&<div className="bulk-action-toolbar"><strong>{selected.length} selected</strong>
 <button onClick={()=>void runBulk('download')} disabled={bulkBusy}>Open / Download</button>{page!=='shared'&&<button onClick={()=>void runBulk('move')} disabled={bulkBusy}>Move</button>}<button onClick={()=>void runBulk('favorite')} disabled={bulkBusy}>Favourite</button><button onClick={()=>void runBulk('pin')} disabled={bulkBusy}>Pin</button><button onClick={()=>void runBulk('hide')} disabled={bulkBusy}>Hide</button>{page!=='shared'&&<button className="bulk-delete" onClick={()=>void runBulk('trash')} disabled={bulkBusy}>Delete</button>}<button className="bulk-clear" onClick={()=>setSelected([])}>Clear</button></div>}</div>}
 {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span>{/sign in again|denied|permission/i.test(error)&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}{message&&<div className="drive-feedback success">{message}</div>}
 {loading?<div className="drive-state">Loading {info.title.toLowerCase()}…</div>:visible.length===0?<div className="drive-state empty"><Icon size={26}/><strong>{page==='favorites'?'No favorites yet':page==='pinned'?'Nothing pinned':page==='hidden'?'Your Hidden Vault is empty':page==='trash'?'Trash is empty':page==='shared'?'No items shared with you':'No recent items found'}</strong><span>{page==='favorites'||page==='pinned'||page==='hidden'?'Open My files and use the item menu to organize files.':'Try refreshing or changing your search.'}</span></div>:<div className={view==='grid'?'library-grid':'library-list'}>{visible.map(file=><article className={`library-item ${selected.includes(file.id)?"is-selected":""}`} key={file.id}><label className="bulk-item-check" aria-label={`Select ${file.name}`}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggleSelected(file.id)}/></label><div className="library-item-icon"><FileTypeIcon file={file}/></div><div className="library-item-main"><strong title={file.name}>{file.name}{page==='favorites'&&<Heart size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#dc6488'}}/>}{page==='pinned'&&<Pin size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#7650d8'}}/>}</strong><small>{file.mimeType===folderMime?'Folder':file.mimeType} · {niceDate(file.modifiedTime)}{page==='shared'?` · Shared ${niceDate(file.sharedWithMeTime||file.modifiedTime)}`:''}</small>{page==='shared'&&<small style={{display:'block',marginTop:4,color:'#64748b'}}>From: {file.sharingUser?.displayName||file.owners?.[0]?.displayName||file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress||'Owner details unavailable'}{(file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress)?` (${file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress})`:''} · Access: {({reader:'Viewer',commenter:'Commenter',writer:'Editor',owner:'Owner'} as Record<string,string>)[file.permissions?.[0]?.role||'']||'Not provided by Google'}</small>}</div><div className="library-item-actions">{page==='trash'?<><button title="Restore" onClick={()=>void trashAction(file,'restore')} disabled={busy===file.id}><RotateCcw size={16}/></button><button title="Permanently delete" onClick={()=>void trashAction(file,'delete')} disabled={busy===file.id}><XCircle size={16}/></button></>:<><button title="Open in Drive" onClick={()=>openFile(file)}><ExternalLink size={16}/></button><button title={favorites.includes(file.id)?'Remove favorite':'Add favorite'} onClick={()=>toggle('favorites',file)}><Heart size={16} fill={favorites.includes(file.id)?'currentColor':'none'}/></button><button title={pinned.includes(file.id)?'Unpin':'Pin'} onClick={()=>toggle('pinned',file)}><Pin size={16}/></button><button title={hidden.includes(file.id)?'Unhide':'Hide'} onClick={()=>toggle('hidden',file)}>{hidden.includes(file.id)?<Eye size={16}/>:<EyeOff size={16}/>}</button></>}</div></article>)}</div>}</section>
}
+bytesToBase64(new Uint8Array(bits))}
async function verifyPin(pin:string,stored:string){if(!stored.startsWith('pbkdf2
function niceDate(value?:string){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(d)}
function openFile(file:DriveFile){const url=file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`;window.open(url,'_blank','noopener,noreferrer')}

// Uses the user's supplied original artwork for recognizable file-type icons.
function FileTypeIcon({file}:{file:DriveFile}){
 const name=file.name.toLowerCase()
 const mime=file.mimeType.toLowerCase()
 let icon=''
 if(mime===folderMime) icon='folder.webp'
 else if(mime==='application/pdf'||name.endsWith('.pdf')) icon='pdf.png'
 else if(/wordprocessingml|msword/.test(mime)||/\.(doc|docx)$/.test(name)) icon='word.png'
 else if(/spreadsheetml|ms-excel/.test(mime)||/\.(xls|xlsx|csv)$/.test(name)) icon='excel.png'
 else if(/presentationml|ms-powerpoint/.test(mime)||/\.(ppt|pptx)$/.test(name)) icon='powerpoint.png'
 else if(/zip|compressed/.test(mime)||/\.(zip|rar|7z)$/.test(name)) icon='zip.webp'
 else if(mime==='application/vnd.google-apps.form'||mime==='application/vnd.google-apps.forms') icon='google-forms.webp'
 else if(mime==='application/vnd.google-apps.video'||mime.startsWith('video/')) icon='google-vids.webp'
 else if(mime==='text/html'||name.endsWith('.html')||name.endsWith('.htm')) icon='html.webp'
 else if(mime==='text/css'||name.endsWith('.css')) icon='css.webp'
 else if(/inkscape/.test(mime)||name.endsWith('.svg')||name.endsWith('.ai')) icon='inkscape.png'
 else if(/oxps|xps/.test(mime)||/\.(oxps|xps)$/.test(name)) icon='oxps.webp'
 else if(/sqlite|database/.test(mime)||/\.(db|sqlite|sqlite3)$/.test(name)) icon='database.webp'
 if(!icon)return <FileIcon size={23}/>
 return <img src={`/file-type-icons/${icon}`} alt="" aria-hidden="true" style={{width:42,height:42,objectFit:'contain',display:'block',flexShrink:0}}/>
}
const pageInfo:Record<PageKey,{title:string;subtitle:string;icon:any}> = {recent:{title:'Recent',subtitle:'Your latest files and folders, sorted by last modification.',icon:Clock3},favorites:{title:'Favorites',subtitle:'Files you have marked as favorites on this device.',icon:Heart},pinned:{title:'Pinned',subtitle:'Keep important Drive items close at hand.',icon:Pin},shared:{title:'Shared with me',subtitle:'Files and folders shared with your Google account.',icon:Share2},trash:{title:'Trash',subtitle:'Restore items or permanently delete them from Google Drive.',icon:Trash2},hidden:{title:'Hidden vault',subtitle:'Items hidden from your regular Doc Vault workspace.',icon:LockKeyhole},settings:{title:'Settings',subtitle:'Manage your Doc Vault workspace preferences.',icon:Settings}}
export default function LibraryPage({page,userEmail,onReconnect}:{page:PageKey;userEmail:string;onReconnect:()=>void}){
 const [files,setFiles]=useState<DriveFile[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[query,setQuery]=useState(''),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[view,setView]=useState<'grid'|'list'>(()=>(localStorage.getItem(keyFor(userEmail,'view') as string)||'grid') as 'grid'|'list')
 const [favorites,setFavorites]=useState<string[]>(()=>readIds(userEmail,'favorites')),[pinned,setPinned]=useState<string[]>(()=>readIds(userEmail,'pinned')),[hidden,setHidden]=useState<string[]>(()=>readIds(userEmail,'hidden'))
 const loadRequestRef=useRef(0)
 const [selected,setSelected]=useState<string[]>([])
 const [sharedTypeFilter,setSharedTypeFilter]=useState('all')
 const [sharedRoleFilter,setSharedRoleFilter]=useState('all')
 const [sharedSort,setSharedSort]=useState<'shared'|'modified'|'name'|'size'>('shared')
 const [bulkBusy,setBulkBusy]=useState(false)
 const [vaultPin,setVaultPin]=useState(''),[vaultPinConfirm,setVaultPinConfirm]=useState(''),[vaultPinError,setVaultPinError]=useState(''),[vaultUnlocked,setVaultUnlocked]=useState(false),[vaultPinBusy,setVaultPinBusy]=useState(false)
 const [newPinLength,setNewPinLength]=useState<4|6>(4)
 const [activePinTarget,setActivePinTarget]=useState<'primary'|'confirm'>('primary')
 const settingsLockKey=`docvault:settings-lock:${userEmail}`
 const settingsSoundKey=`docvault:settings-sound:${userEmail}`
 const [settingsUnlocked,setSettingsUnlocked]=useState(false)
 const [snapListenStatus,setSnapListenStatus]=useState<'idle'|'requesting'|'listening'|'denied'|'error'>('idle')
 const [snapDetected,setSnapDetected]=useState(false)
 const snapStreamRef=useRef<MediaStream|null>(null)
 const [settingsLock,setSettingsLock]=useState(()=>localStorage.getItem(settingsLockKey)==='true')
 const [snapSound,setSnapSound]=useState(()=>localStorage.getItem(settingsSoundKey)!=='false')
 const [theme,setTheme]=useState(()=>readAppearance().theme)
 const [density,setDensity]=useState(()=>readAppearance().density)
 const [accent,setAccent]=useState(()=>readAppearance().accent)
 const [customAccent,setCustomAccent]=useState(()=>readAppearance().customAccent)
 const [fontSize,setFontSize]=useState(()=>readAppearance().fontSize)
 const [corners,setCorners]=useState(()=>readAppearance().corners)
 const [sidebar,setSidebar]=useState(()=>readAppearance().sidebar)
 const updateAppearance=(patch:Partial<AppearancePreferences>)=>{const next={...readAppearance(),theme,density,accent,customAccent,fontSize,corners,sidebar,...patch};setTheme(next.theme);setDensity(next.density);setAccent(next.accent);setCustomAccent(next.customAccent);setFontSize(next.fontSize);setCorners(next.corners);setSidebar(next.sidebar);saveAppearance(next);Object.entries(next).forEach(([key,value])=>localStorage.setItem(keyFor(userEmail,`appearance-${key}`),String(value)));localStorage.setItem(keyFor(userEmail,'theme'),next.theme);localStorage.setItem(keyFor(userEmail,'accent'),next.accent);localStorage.setItem(keyFor(userEmail,'density'),next.density);setMessage('Appearance preference saved on this browser.')} 
 const [sortBy,setSortBy]=useState(()=>localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
 const [uploadNotice,setUploadNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
 const [failureNotice,setFailureNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
 const [duplicateWarning,setDuplicateWarning]=useState(()=>localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
 const [autoLock,setAutoLock]=useState(()=>localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
 const [soundVolume,setSoundVolume]=useState(()=>Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))||'55'))
 const saveSetting=(kind:string,value:string)=>{localStorage.setItem(keyFor(userEmail,kind),value);setMessage('Preference saved on this browser.')}
 const playSnap=()=>{if(!snapSound)return;try{const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext;if(!AudioContextClass)return;const ctx=new AudioContextClass();const now=ctx.currentTime;const gain=ctx.createGain();const osc=ctx.createOscillator();osc.type='triangle';osc.frequency.setValueAtTime(1450,now);osc.frequency.exponentialRampToValueAtTime(520,now+0.055);gain.gain.setValueAtTime(Math.max(.001,soundVolume/100*.16),now);gain.gain.exponentialRampToValueAtTime(.001,now+0.085);osc.connect(gain);gain.connect(ctx.destination);osc.start(now);osc.stop(now+.09);osc.onended=()=>void ctx.close()}catch{}}
 const pinStorageKey=`docvault:hidden-pin:${userEmail}`
 const pinLengthStorageKey=`docvault:hidden-pin-length:${userEmail}`
 const storedPin=localStorage.getItem(pinStorageKey)
 const activePinLength=(Number(localStorage.getItem(pinLengthStorageKey))===4?4:6) as 4|6
 async function submitVaultPin(){
  setVaultPinError('')
  const requiredLength=storedPin?activePinLength:newPinLength
  const currentValue=activePinTarget==='confirm'?vaultPinConfirm:vaultPin
  if(currentValue.length!==requiredLength){setVaultPinError(`Enter all ${requiredLength} PIN digits.`);return}
  if(!storedPin&&activePinTarget==='primary'){setActivePinTarget('confirm');setVaultPinConfirm('');return}
  setVaultPinBusy(true)
  try{
   if(!storedPin){if(vaultPin!==vaultPinConfirm){setVaultPinError('The PIN entries do not match. Please enter the confirmation again.');setVaultPinConfirm('');setActivePinTarget('confirm');return}localStorage.setItem(pinStorageKey,await hashPin(vaultPin));localStorage.setItem(pinLengthStorageKey,String(requiredLength));setVaultUnlocked(true);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}
   else if(await hashPin(vaultPin)===storedPin){setVaultUnlocked(true);setVaultPin('')}
   else setVaultPinError('Incorrect PIN. Please try again.')
  }catch{setVaultPinError('Could not securely verify the PIN in this browser.')}finally{setVaultPinBusy(false)}
 }
 useEffect(()=>{setVaultUnlocked(false);setVaultPin('');setVaultPinConfirm('');setVaultPinError('')},[userEmail,page])
 useEffect(()=>{if(page==='settings'){setSettingsLock(localStorage.getItem(settingsLockKey)==='true');setSnapSound(localStorage.getItem(settingsSoundKey)!=='false');setSettingsUnlocked(localStorage.getItem(settingsLockKey)!=='true')}else setSettingsUnlocked(false)},[userEmail,page])
 useEffect(()=>{
  if(page!=='settings'||!settingsLock||settingsUnlocked){setSnapListenStatus('idle');setSnapDetected(false);return}
  let cancelled=false
  let audioContext:AudioContext|null=null
  let animationFrame=0
  let stream:MediaStream|null=null
  let previousRms=0
  let lastDetection=0
  const stop=()=>{cancelAnimationFrame(animationFrame);stream?.getTracks().forEach(track=>track.stop());if(audioContext&&audioContext.state!=='closed')void audioContext.close();if(snapStreamRef.current===stream)snapStreamRef.current=null}
  const start=async()=>{
   if(!navigator.mediaDevices?.getUserMedia){setSnapListenStatus('error');return}
   setSnapListenStatus('requesting')
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
    if(cancelled){stream.getTracks().forEach(track=>track.stop());return}
    snapStreamRef.current=stream
    const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext
    if(!AudioContextClass)throw new Error('Audio detection is not supported in this browser.')
    audioContext=new AudioContextClass()
    if(audioContext.state==='suspended')await audioContext.resume()
    const source=audioContext.createMediaStreamSource(stream)
    const analyser=audioContext.createAnalyser()
    // Short analysis windows help distinguish a sharp finger-snap transient from speech.
    analyser.fftSize=1024
    analyser.smoothingTimeConstant=0.04
    source.connect(analyser)
    const timeData=new Float32Array(analyser.fftSize)
    const frequencyData=new Uint8Array(analyser.frequencyBinCount)
    setSnapListenStatus('listening')
    const detect=()=>{
     if(cancelled||!audioContext)return
     analyser.getFloatTimeDomainData(timeData)
     analyser.getByteFrequencyData(frequencyData)
     let sum=0,peak=0
     for(let i=0;i<timeData.length;i++){const value=Math.abs(timeData[i]);sum+=value*value;if(value>peak)peak=value}
     const rms=Math.sqrt(sum/timeData.length)
     let low=0,mid=0,high=0,total=0
     for(let i=1;i<frequencyData.length;i++){
      const value=frequencyData[i];total+=value
      const hz=i*audioContext.sampleRate/analyser.fftSize
      if(hz<1400)low+=value
      else if(hz<3000)mid+=value
      else if(hz<9000)high+=value
     }
     const highRatio=total?high/total:0
     const lowRatio=total?low/total:1
     const crestFactor=rms?peak/rms:0
     const now=performance.now()
     // Use a more microphone-tolerant snap heuristic: a short transient peak,
     // elevated high-frequency energy, and a fast rise above the adaptive noise floor.
     // Browser microphones vary widely, so avoid overly strict fixed thresholds.
     const sharpSnap=peak>.10&&rms>.012&&rms>Math.max(.012,previousRms*1.55)&&highRatio>.34&&high>mid*.40&&lowRatio<.48&&crestFactor>2.35
     if(sharpSnap&&now-lastDetection>1400){
      lastDetection=now
      setSnapDetected(true)
      playSnap()
      setTimeout(()=>{if(!cancelled){setSettingsUnlocked(true);setMessage('Finger snap detected. Settings unlocked.')}},650)
      return
     }
     previousRms=previousRms*.82+rms*.18
     animationFrame=requestAnimationFrame(detect)
    }
    animationFrame=requestAnimationFrame(detect)
   }catch(error){
    if(cancelled)return
    const name=(error as DOMException)?.name
    setSnapListenStatus(name==='NotAllowedError'||name==='PermissionDeniedError'?'denied':'error')
   }
  }
  void start()
  return()=>{cancelled=true;stop()}
 },[page,settingsLock,settingsUnlocked])
 useEffect(()=>{applyAppearance({...readAppearance(),theme,accent,density,customAccent,fontSize,corners,sidebar})},[theme,accent,density,customAccent,fontSize,corners,sidebar])
 useEffect(()=>{if(page!=='settings'||!settingsLock||!settingsUnlocked||autoLock==='0')return;const timeoutMs=Number(autoLock)*60_000;let timer:number;const lock=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>setSettingsUnlocked(false),timeoutMs)};const events=['pointerdown','keydown','touchstart','mousemove'];events.forEach(event=>window.addEventListener(event,lock,{passive:true}));lock();return()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,lock))}},[page,settingsLock,settingsUnlocked,autoLock])
 useEffect(()=>{if(page==='hidden'&&!storedPin&&activePinTarget==='primary'&&vaultPin.length===newPinLength){setActivePinTarget('confirm')}},[page,storedPin,activePinTarget,vaultPin,newPinLength])
 useEffect(()=>{
  if(page!=='hidden'||vaultUnlocked)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.ctrlKey||event.altKey||event.metaKey)return
   const target=event.target as HTMLElement|null
   if(target&&(['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return
   const isConfirm=!storedPin&&activePinTarget==='confirm'
   const current=isConfirm?vaultPinConfirm:vaultPin
   const setter=isConfirm?setVaultPinConfirm:setVaultPin
   const limit=storedPin?activePinLength:newPinLength
   if(/^\d$/.test(event.key)){event.preventDefault();if(current.length<limit)setter(current+event.key)}
   else if(event.key==='Backspace'){event.preventDefault();setter(current.slice(0,-1))}
   else if(event.key==='Escape'){event.preventDefault();setter('')}
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 },[page,vaultUnlocked,activePinTarget,vaultPin,vaultPinConfirm,storedPin,activePinLength,newPinLength])
 const mode:DriveListMode=page==='shared'?'shared':page==='trash'?'trash':'recent'
 const load=useCallback(async()=>{const requestId=++loadRequestRef.current;setLoading(true);setError('');setMessage('');try{let token:string|undefined;const all:DriveFile[]=[];const seen=new Set<string>();do{const result=await listDriveFiles(token,undefined,query.trim()||undefined,true,mode);if(requestId!==loadRequestRef.current)return;for(const f of result.files){if(f.id&&!seen.has(f.id)){seen.add(f.id);all.push(f)}}token=result.nextPageToken}while(token);if(requestId!==loadRequestRef.current)return;all.sort((a,b)=>sortBy==='name'?a.name.localeCompare(b.name):new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime());setFiles(all)}catch(e){if(requestId!==loadRequestRef.current)return;const m=e instanceof Error?e.message:'Could not load this section.';setError(m)}finally{if(requestId===loadRequestRef.current)setLoading(false)}},[mode,query,sortBy])
 useEffect(()=>{const base=readAppearance();const get=(key:string)=>localStorage.getItem(keyFor(userEmail,`appearance-${key}`));setTheme((get('theme')||localStorage.getItem(keyFor(userEmail,'theme'))||base.theme) as AppearancePreferences['theme']);setAccent((get('accent')||localStorage.getItem(keyFor(userEmail,'accent'))||base.accent) as AppearancePreferences['accent']);setCustomAccent(get('customAccent')||base.customAccent);setDensity((get('density')||localStorage.getItem(keyFor(userEmail,'density'))||base.density) as AppearancePreferences['density']);setFontSize((get('fontSize')||base.fontSize) as AppearancePreferences['fontSize']);setCorners((get('corners')||base.corners) as AppearancePreferences['corners']);setSidebar((get('sidebar')||base.sidebar) as AppearancePreferences['sidebar'])},[userEmail])
 useEffect(()=>{if(page!=='settings')void load()},[load,page])
 useEffect(()=>{
  setFavorites(readIds(userEmail,'favorites'))
  setPinned(readIds(userEmail,'pinned'))
  setHidden(readIds(userEmail,'hidden'))
  setView((localStorage.getItem(keyFor(userEmail,'view'))||'grid') as 'grid'|'list')
  setSortBy(localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
  setUploadNotice(localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
  setFailureNotice(localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
  setDuplicateWarning(localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
  setAutoLock(localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
  const savedVolume=Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))??'55')
  setSoundVolume(Number.isFinite(savedVolume)?Math.min(100,Math.max(0,savedVolume)):55)
 },[userEmail])
 useEffect(()=>{setSelected([])},[page,query,files])
 const ids=page==='favorites'?favorites:page==='pinned'?pinned:page==='hidden'?hidden:[]
 const visible=useMemo(()=>{let list=page==='favorites'||page==='pinned'||page==='hidden'?files.filter(f=>ids.includes(f.id)):files;if(page==='recent')list=list.filter(f=>!hidden.includes(f.id));list=list.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));if(page==='favorites'||page==='pinned'){list=[...list].sort((a,b)=>ids.indexOf(b.id)-ids.indexOf(a.id))}if(page==='shared'){if(sharedTypeFilter!=='all')list=list.filter(f=>sharedTypeFilter==='folders'?f.mimeType===folderMime:sharedTypeFilter==='images'?f.mimeType.startsWith('image/'):sharedTypeFilter==='videos'?f.mimeType.startsWith('video/'):sharedTypeFilter==='pdfs'?f.mimeType==='application/pdf':f.mimeType!==folderMime);if(sharedRoleFilter!=='all')list=list.filter(f=>(f.permissions||[]).some(p=>p.role===sharedRoleFilter));list=[...list].sort((a,b)=>sharedSort==='name'?a.name.localeCompare(b.name):sharedSort==='size'?Number(b.size||0)-Number(a.size||0):sharedSort==='modified'?new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime():Date.parse(String(b.sharedWithMeTime||b.modifiedTime||''))-Date.parse(String(a.sharedWithMeTime||a.modifiedTime||'')))}return list},[files,page,ids,query,hidden,sharedTypeFilter,sharedRoleFilter,sharedSort])
 const toggle=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden;const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id];writeIds(userEmail,kind,next);if(kind==='favorites')setFavorites(next);if(kind==='pinned')setPinned(next);if(kind==='hidden')setHidden(next);setMessage(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)}
 async function trashAction(file:DriveFile,action:'restore'|'delete'){if(action==='delete'&&!window.confirm(`Permanently delete “${file.name}”? This cannot be undone.`))return;setBusy(file.id);setError('');try{await performDriveAction(action,file.id);setFiles(current=>current.filter(f=>f.id!==file.id));setMessage(action==='restore'?`Restored “${file.name}”.`:`Permanently deleted “${file.name}”.`)}catch(e){setError(e instanceof Error?e.message:'The action failed.')}finally{setBusy('')}}

 const selectedFiles=visible.filter(file=>selected.includes(file.id))
 const toggleSelected=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
 const bulkLabel=(kind:'favorites'|'pinned'|'hidden')=>{
  const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden
  const add=selectedFiles.filter(file=>!current.includes(file.id)).map(file=>file.id)
  const remove=selectedFiles.filter(file=>current.includes(file.id)).map(file=>file.id)
  const next=[...current.filter(id=>!remove.includes(id)),...add]
  writeIds(userEmail,kind,next)
  if(kind==='favorites')setFavorites(next);else if(kind==='pinned')setPinned(next);else setHidden(next)
  setMessage(`${selectedFiles.length} item(s) updated in ${kind}.`)
  setSelected([])
 }
 const runBulk=async(action:'download'|'favorite'|'pin'|'hide'|'trash'|'move')=>{
  if(!selectedFiles.length)return
  if(action==='favorite'||action==='pin'||action==='hide'){bulkLabel(action==='favorite'?'favorites':action==='pin'?'pinned':'hidden');return}
  if(action==='download'){selectedFiles.forEach(file=>openFile(file));setMessage(`Opened ${selectedFiles.length} item(s) in Google Drive for download.`);setSelected([]);return}
  if(action==='trash'){
   if(!window.confirm(`Move ${selectedFiles.length} selected item(s) to Trash?`))return
   setBulkBusy(true)
   try{for(const file of selectedFiles)await performDriveAction('trash',file.id);setFiles(current=>current.filter(file=>!selected.includes(file.id)));setMessage(`${selectedFiles.length} item(s) moved to Trash.`);setSelected([])}
   catch(e){setError(e instanceof Error?e.message:'Some items could not be moved to Trash.')}
   finally{setBulkBusy(false)}
   return
  }
  const destinationFolderId=window.prompt('Enter the destination Google Drive folder ID:')
  if(!destinationFolderId)return
  setBulkBusy(true)
  try{for(const file of selectedFiles)await performDriveAction('move',file.id,{destinationFolderId});setMessage(`${selectedFiles.length} item(s) moved.`);setSelected([]);await load()}
  catch(e){setError(e instanceof Error?e.message:'Some items could not be moved.')}
  finally{setBulkBusy(false)}
 }

 function renderPinPad(value:string,setValue:(value:string)=>void,label:string,length:4|6){
  const targetKey=label==='CONFIRM PIN'?'confirm':'primary'
  const inputId=`vault-pin-input-${label.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`
  return <div className="vault-keypad-group">
   <span className="vault-keypad-label">{label}</span>
   <div className="vault-pin-slots" onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}}>
    {Array.from({length},(_,i)=><button type="button" key={i} className={`vault-pin-slot ${i<value.length?'filled':''} ${i===value.length?'current':''}`} onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}} aria-label={`PIN digit ${i+1}`}>{i<value.length?'•':''}</button>)}
   </div>
   <input id={inputId} className="vault-pin-keyboard-input" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={value} maxLength={length} aria-label={label} onFocus={()=>setActivePinTarget(targetKey)} onChange={e=>setValue(e.target.value.replace(/\D/g,'').slice(0,length))}/>
   <div className="vault-keypad">
    {['1','2','3','4','5','6','7','8','9','clear','0','back'].map(key=><button type="button" key={key} className={key==='clear'||key==='back'?'utility':''} onClick={()=>setValue(key==='clear'?'':key==='back'?value.slice(0,-1):value.length<length?value+key:value)}>{key==='clear'?'Clear':key==='back'?'⌫':key}</button>)}
   </div>
  </div>
 }

 const info=pageInfo[page],Icon=info.icon
 if(page==='hidden'&&!vaultUnlocked)return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">PRIVATE WORKSPACE</p><h1><LockKeyhole size={25}/> Hidden Vault</h1><p>{storedPin?'Enter your PIN to unlock hidden items.':'Create a PIN to protect your Hidden Vault.'}</p></div></div><div className="library-settings-card vault-pin-card"><div className="vault-lock-mark"><ShieldCheck size={30}/></div><h2>{storedPin?'Unlock Hidden Vault':'Set your Hidden Vault PIN'}</h2><p>Your PIN is stored as a one-way hash in this browser. It is an app access lock, not file encryption.</p><FaceUnlockButton email={userEmail} onSuccess={()=>setVaultUnlocked(true)}/>{!storedPin&&<div className="vault-pin-length-picker"><span>PIN length</span><button type="button" className={newPinLength===4?'active':''} onClick={()=>{setNewPinLength(4);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>4 digits</button><button type="button" className={newPinLength===6?'active':''} onClick={()=>{setNewPinLength(6);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>6 digits</button></div>}{renderPinPad(storedPin||activePinTarget==='primary'?vaultPin:vaultPinConfirm,storedPin||activePinTarget==='primary'?setVaultPin:setVaultPinConfirm,storedPin?'ENTER PIN':activePinTarget==='primary'?'CREATE PIN':'CONFIRM PIN',storedPin?activePinLength:newPinLength)}{vaultPinError&&<p className="library-message">{vaultPinError}</p>}<button className="library-primary vault-unlock-button" onClick={()=>void submitVaultPin()} disabled={vaultPinBusy}>{vaultPinBusy?'Please wait…':storedPin?'Unlock vault':activePinTarget==='primary'?'Continue to confirmation':'Confirm & create PIN'}</button></div></section>
 if(page==='settings'&&settingsLock&&!settingsUnlocked)return <section className="library-page settings-page settings-lock-screen"><div className={`settings-lock-card ${snapDetected?'snap-detected':''}`}><div className="settings-lock-topline"><span className="settings-lock-mark"><LockKeyhole size={25}/></span><span className="settings-lock-badge"><span/> PRIVATE AREA</span></div><span className="settings-kicker">DOC VAULT · SECURITY GATE</span><h1>Settings are locked</h1><p className="settings-lock-intro">To continue, make <strong>one sharp finger snap</strong> near your microphone.</p><div className={`snap-unlock-visual ${snapListenStatus==='listening'?'is-listening':''} ${snapDetected?'is-detected':''}`} aria-hidden="true"><div className="snap-visual-rings"><span/><span/><span/></div><div className="snap-visual-icon"><AudioLines size={32}/></div></div><div className="snap-instruction"><span className="snap-instruction-icon"><Mic size={16}/></span><span>{snapDetected?'SNAP RECOGNIZED':'MAKE ONE FINGER SNAP'}</span><span className="snap-live-dot"/></div><div className="snap-listen-status" role="status">{snapListenStatus==='requesting'?'Requesting microphone permission…':snapListenStatus==='listening'?'Microphone active · Waiting for a sharp finger snap':snapListenStatus==='denied'?'Microphone permission denied. Allow microphone access for localhost in your browser settings, then reopen Settings.':snapListenStatus==='error'?'Microphone unavailable. Check browser permissions and your input device, then reopen Settings.':'Preparing microphone…'}</div><div className="settings-lock-divider"/><small className="settings-lock-footnote">No clicking or button press is required. Voice and ordinary sounds are filtered; Settings opens when a snap-like sound is detected.</small></div></section>
 if(page==='settings')return <section className="library-page settings-page"><div className="library-heading"><div><p className="eyebrow">WORKSPACE CONTROL CENTER</p><h1><Settings size={25}/> Settings</h1><p>Personalize your Doc Vault experience and manage account security.</p></div><div className="settings-status-pill"><span/> All systems ready</div></div><div className="settings-layout"><div className="settings-main-column">
 <section className="settings-panel settings-profile-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">ACCOUNT</span><h2>Account & connection</h2><p>Your connected Google identity and Drive access.</p></div><span className="settings-icon"><ShieldCheck size={20}/></span></div><div className="settings-account-row"><div className="settings-account-avatar">{(userEmail[0]||'D').toUpperCase()}</div><div className="settings-account-copy"><strong>{userEmail.split('@')[0]||'Doc Vault user'}</strong><span>{userEmail}</span><small><i/> Google Drive connected</small></div><button className="library-secondary" onClick={onReconnect}>Reconnect Drive</button></div></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PERSONALIZATION</span><h2>Appearance & experience</h2><p>Make your workspace feel the way you like.</p></div><span className="settings-icon violet"><Files size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Default file view</strong><small>Choose how files open across your workspace.</small></span><select value={view} onChange={e=>{const v=e.target.value as 'grid'|'list';setView(v);saveSetting('view',v)}}><option value="grid">Grid view</option><option value="list">List view</option></select></label>
 <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose the workspace appearance. System follows your device preference.</small></span><select value={theme} onChange={e=>updateAppearance({theme:e.target.value as AppearancePreferences['theme']})}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
 <div className="settings-preference-row"><span><strong>Accent colour</strong><small>Personalize buttons, active navigation and highlights.</small></span><div className="dv-accent-picker">{[['violet','#7655d9','Violet'],['blue','#2878d0','Blue'],['indigo','#4f46e5','Indigo'],['emerald','#15966b','Emerald'],['rose','#df5278','Rose'],['orange','#d97706','Orange'],['teal','#0d9488','Teal']].map(([name,color,label])=><button type="button" key={name} title={label} aria-label={`${label} accent`} aria-pressed={accent===name} className={accent===name?'active':''} style={{'--swatch':color} as React.CSSProperties} onClick={()=>updateAppearance({accent:name as AppearancePreferences['accent']})}/>)}</div></div>
 <label className="settings-preference-row"><span><strong>Custom accent</strong><small>Choose any brand colour using the colour picker.</small></span><input aria-label="Custom accent colour" className="dv-colour-input" type="color" value={customAccent} onChange={e=>updateAppearance({accent:'custom',customAccent:e.target.value})}/></label>
 <label className="settings-preference-row"><span><strong>Interface density</strong><small>Adjust spacing in file lists and panels.</small></span><select value={density} onChange={e=>updateAppearance({density:e.target.value as AppearancePreferences['density']})}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
 <label className="settings-preference-row"><span><strong>Font size</strong><small>Adjust the overall interface text scale.</small></span><select value={fontSize} onChange={e=>updateAppearance({fontSize:e.target.value as AppearancePreferences['fontSize']})}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
 <label className="settings-preference-row"><span><strong>Corner style</strong><small>Choose the shape of cards and controls.</small></span><select value={corners} onChange={e=>updateAppearance({corners:e.target.value as AppearancePreferences['corners']})}><option value="rounded">Rounded</option><option value="sharp">Sharp</option></select></label>
 <label className="settings-preference-row"><span><strong>Sidebar</strong><small>Choose your preferred navigation width.</small></span><select value={sidebar} onChange={e=>updateAppearance({sidebar:e.target.value as AppearancePreferences['sidebar']})}><option value="expanded">Expanded</option><option value="collapsed">Collapsed</option></select></label>
 <div className="settings-preference-row"><span><strong>Reset appearance</strong><small>Restore the original Doc Vault appearance.</small></span><button type="button" className="library-secondary" onClick={()=>updateAppearance({theme:'light',accent:'violet',customAccent:'#7655d9',density:'comfortable',fontSize:'medium',corners:'rounded',sidebar:'expanded'})}>Reset to default</button></div>
 <label className="settings-preference-row"><span><strong>Default sorting</strong><small>Preferred file sorting order.</small></span><select value={sortBy} onChange={e=>{setSortBy(e.target.value);saveSetting('sort',e.target.value)}}><option value="modified">Last modified</option><option value="name">Name</option></select></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">UPLOAD EXPERIENCE</span><h2>Upload preferences</h2><p>Choose how Doc Vault responds to upload activity.</p></div><span className="settings-icon violet"><Cloud size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Upload completion notifications</strong><small>Show a notification when an upload finishes.</small></span><input type="checkbox" checked={uploadNotice} onChange={e=>{setUploadNotice(e.target.checked);saveSetting('upload-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Upload failure alerts</strong><small>Show an alert when an upload fails.</small></span><input type="checkbox" checked={failureNotice} onChange={e=>{setFailureNotice(e.target.checked);saveSetting('failure-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Duplicate file warning</strong><small>Preference for warning before uploading a possible duplicate.</small></span><input type="checkbox" checked={duplicateWarning} onChange={e=>{setDuplicateWarning(e.target.checked);saveSetting('duplicate-warning',String(e.target.checked))}}/></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">SECURITY CENTER</span><h2>Settings lock & sound</h2><p>Unlock Settings automatically when your microphone detects a finger snap.</p></div><span className="settings-icon green"><LockKeyhole size={20}/></span></div>
 <div className="settings-preference-row"><span><strong>Require finger-snap unlock</strong><small>When enabled, Settings listens for a real finger snap each time you open it. Microphone access is required.</small></span><input type="checkbox" checked={settingsLock} onChange={e=>{const enabled=e.target.checked;setSettingsLock(enabled);localStorage.setItem(settingsLockKey,String(enabled));setSettingsUnlocked(true);setMessage(enabled?'Settings lock enabled. It will be required the next time you open Settings.':'Settings lock disabled.')}}/></div>
 <div className="settings-preference-row"><span><strong>Finger-snap confirmation sound</strong><small>Play a short sound effect after the microphone detects your snap.</small></span><input type="checkbox" checked={snapSound} onChange={e=>{setSnapSound(e.target.checked);localStorage.setItem(settingsSoundKey,String(e.target.checked));setMessage('Unlock sound preference saved.')}}/></div>
 <label className="settings-preference-row"><span><strong>Snap volume</strong><small>Adjust the unlock sound volume.</small></span><input aria-label="Snap volume" type="range" min="0" max="100" value={soundVolume} onChange={e=>{const v=Number(e.target.value);setSoundVolume(v);localStorage.setItem(keyFor(userEmail,'sound-volume'),String(v))}} onMouseUp={playSnap} onTouchEnd={playSnap}/></label>
 <label className="settings-preference-row"><span><strong>Auto-lock preference</strong><small>Automatically require finger-snap verification again after inactivity while Settings is open.</small></span><select value={autoLock} onChange={e=>{setAutoLock(e.target.value);saveSetting('auto-lock',e.target.value)}}><option value="0">Never</option><option value="1">1 minute</option><option value="5">5 minutes</option><option value="15">15 minutes</option></select></label>
 <div className="settings-preference-row"><span><strong>Hidden Vault PIN</strong><small>{localStorage.getItem(pinStorageKey)?'A PIN is configured for this browser. Verify your face to reset it.':'No PIN has been configured yet.'}</small></span><FaceUnlockButton email={userEmail} onSuccess={()=>{playSnap();localStorage.removeItem(pinStorageKey);localStorage.removeItem(pinLengthStorageKey);setVaultPin('');setVaultPinConfirm('');setNewPinLength(4);setActivePinTarget('primary');setVaultPinError('');setMessage('Face verified. Your old PIN has been reset. Open Hidden Vault to create a new PIN.')}}/></div>
 <div className="settings-preference-row"><span><strong>Biometric profile</strong><small>Manage the face profile registered on this browser and device.</small></span></div><FaceSettings email={userEmail}/></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PRIVACY</span><h2>Local data controls</h2><p>Manage organization labels stored in this browser.</p></div><span className="settings-icon green"><ShieldCheck size={20}/></span></div><div className="settings-preference-row"><span><strong>Clear local organization labels</strong><small>Remove Favorites, Pinned and Hidden Vault labels for this account on this browser.</small></span><button className="library-danger" onClick={()=>{if(!window.confirm('Clear all Favorites, Pinned and Hidden Vault labels for this account on this browser?'))return;['favorites','pinned','hidden'].forEach(k=>localStorage.removeItem(keyFor(userEmail,k)));setFavorites([]);setPinned([]);setHidden([]);setMessage('Local organization labels cleared.')}}>Clear labels</button></div></section>
 </div><aside className="settings-side-column"><section className="settings-side-card settings-help-card"><span className="settings-side-icon"><Cloud size={20}/></span><h3>Doc Vault workspace</h3><p>Your files remain in Google Drive. Doc Vault manages the workspace experience and local organization preferences.</p><div className="settings-mini-stat"><span>Connection</span><strong>Connected</strong></div><div className="settings-mini-stat"><span>Preferences</span><strong>Saved locally</strong></div></section><section className="settings-side-card"><h3>Security status</h3><p>{settingsLock?'Settings access is protected by microphone-based finger-snap detection.':'Settings access lock is currently disabled.'}</p><div className="settings-mini-stat"><span>Unlock sound</span><strong>{snapSound?'Finger snap on':'Muted'}</strong></div><div className="settings-mini-stat"><span>Vault PIN</span><strong>{localStorage.getItem(pinStorageKey)?'Configured':'Not configured'}</strong></div></section><section className="settings-side-card"><h3>Storage & account</h3><p>Google Drive remains the source of truth for file storage. Storage totals should be read from Drive metadata rather than estimated in this browser.</p><button className="library-secondary" onClick={onReconnect}>Reconnect Google Drive</button></section></aside></div>{message&&<div className="settings-feedback" role="status">{message}</div>}</section>
 return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1><Icon size={25}/> {info.title}</h1><p>{info.subtitle}</p></div><div className="library-heading-actions">{page==='hidden'&&<button className="library-secondary" onClick={()=>setVaultUnlocked(false)}><LockKeyhole size={15}/> Lock vault</button>}<button className="library-secondary" onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div>
 <div className="library-toolbar"><label><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${info.title.toLowerCase()}…`}/></label><div><button className={view==='grid'?'active':''} onClick={()=>setView('grid')}>Grid</button><button className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div></div>
 {page==='shared'&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:12,margin:'16px 0'}}><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared items</span><strong>{files.length}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared by</span><strong>{new Set(files.map(f=>f.sharingUser?.emailAddress||f.owners?.[0]?.emailAddress).filter(Boolean)).size}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Folders</span><strong>{files.filter(f=>f.mimeType===folderMime).length}</strong></div></div><div style={{display:'flex',flexWrap:'wrap',gap:10,margin:'0 0 16px'}}><select aria-label="Filter shared files by type" value={sharedTypeFilter} onChange={e=>setSharedTypeFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All file types</option><option value="folders">Folders</option><option value="images">Images</option><option value="videos">Videos</option><option value="pdfs">PDFs</option><option value="files">Other files</option></select><select aria-label="Filter shared files by permission" value={sharedRoleFilter} onChange={e=>setSharedRoleFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All permissions</option><option value="reader">Viewer</option><option value="commenter">Commenter</option><option value="writer">Editor</option><option value="owner">Owner</option></select><select aria-label="Sort shared files" value={sharedSort} onChange={e=>setSharedSort(e.target.value as typeof sharedSort)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="shared">Sort: Recently shared</option><option value="modified">Recently modified</option><option value="name">Name</option><option value="size">Largest first</option></select></div></>}
 {visible.length>0&&page!=='trash'&&<div className="bulk-selection-row">
 <label className="bulk-select-all"><input type="checkbox" checked={visible.length>0&&visible.every(file=>selected.includes(file.id))} onChange={e=>setSelected(e.target.checked?visible.map(file=>file.id):[])} /> Select all</label>
 {selected.length>0&&<div className="bulk-action-toolbar"><strong>{selected.length} selected</strong>
 <button onClick={()=>void runBulk('download')} disabled={bulkBusy}>Open / Download</button>{page!=='shared'&&<button onClick={()=>void runBulk('move')} disabled={bulkBusy}>Move</button>}<button onClick={()=>void runBulk('favorite')} disabled={bulkBusy}>Favourite</button><button onClick={()=>void runBulk('pin')} disabled={bulkBusy}>Pin</button><button onClick={()=>void runBulk('hide')} disabled={bulkBusy}>Hide</button>{page!=='shared'&&<button className="bulk-delete" onClick={()=>void runBulk('trash')} disabled={bulkBusy}>Delete</button>}<button className="bulk-clear" onClick={()=>setSelected([])}>Clear</button></div>}</div>}
 {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span>{/sign in again|denied|permission/i.test(error)&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}{message&&<div className="drive-feedback success">{message}</div>}
 {loading?<div className="drive-state">Loading {info.title.toLowerCase()}…</div>:visible.length===0?<div className="drive-state empty"><Icon size={26}/><strong>{page==='favorites'?'No favorites yet':page==='pinned'?'Nothing pinned':page==='hidden'?'Your Hidden Vault is empty':page==='trash'?'Trash is empty':page==='shared'?'No items shared with you':'No recent items found'}</strong><span>{page==='favorites'||page==='pinned'||page==='hidden'?'Open My files and use the item menu to organize files.':'Try refreshing or changing your search.'}</span></div>:<div className={view==='grid'?'library-grid':'library-list'}>{visible.map(file=><article className={`library-item ${selected.includes(file.id)?"is-selected":""}`} key={file.id}><label className="bulk-item-check" aria-label={`Select ${file.name}`}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggleSelected(file.id)}/></label><div className="library-item-icon"><FileTypeIcon file={file}/></div><div className="library-item-main"><strong title={file.name}>{file.name}{page==='favorites'&&<Heart size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#dc6488'}}/>}{page==='pinned'&&<Pin size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#7650d8'}}/>}</strong><small>{file.mimeType===folderMime?'Folder':file.mimeType} · {niceDate(file.modifiedTime)}{page==='shared'?` · Shared ${niceDate(file.sharedWithMeTime||file.modifiedTime)}`:''}</small>{page==='shared'&&<small style={{display:'block',marginTop:4,color:'#64748b'}}>From: {file.sharingUser?.displayName||file.owners?.[0]?.displayName||file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress||'Owner details unavailable'}{(file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress)?` (${file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress})`:''} · Access: {({reader:'Viewer',commenter:'Commenter',writer:'Editor',owner:'Owner'} as Record<string,string>)[file.permissions?.[0]?.role||'']||'Not provided by Google'}</small>}</div><div className="library-item-actions">{page==='trash'?<><button title="Restore" onClick={()=>void trashAction(file,'restore')} disabled={busy===file.id}><RotateCcw size={16}/></button><button title="Permanently delete" onClick={()=>void trashAction(file,'delete')} disabled={busy===file.id}><XCircle size={16}/></button></>:<><button title="Open in Drive" onClick={()=>openFile(file)}><ExternalLink size={16}/></button><button title={favorites.includes(file.id)?'Remove favorite':'Add favorite'} onClick={()=>toggle('favorites',file)}><Heart size={16} fill={favorites.includes(file.id)?'currentColor':'none'}/></button><button title={pinned.includes(file.id)?'Unpin':'Pin'} onClick={()=>toggle('pinned',file)}><Pin size={16}/></button><button title={hidden.includes(file.id)?'Unhide':'Hide'} onClick={()=>toggle('hidden',file)}>{hidden.includes(file.id)?<Eye size={16}/>:<EyeOff size={16}/>}</button></>}</div></article>)}</div>}</section>
}
))return await legacyPinHash(pin)===stored;const parts=stored.split('
function niceDate(value?:string){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(d)}
function openFile(file:DriveFile){const url=file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`;window.open(url,'_blank','noopener,noreferrer')}

// Uses the user's supplied original artwork for recognizable file-type icons.
function FileTypeIcon({file}:{file:DriveFile}){
 const name=file.name.toLowerCase()
 const mime=file.mimeType.toLowerCase()
 let icon=''
 if(mime===folderMime) icon='folder.webp'
 else if(mime==='application/pdf'||name.endsWith('.pdf')) icon='pdf.png'
 else if(/wordprocessingml|msword/.test(mime)||/\.(doc|docx)$/.test(name)) icon='word.png'
 else if(/spreadsheetml|ms-excel/.test(mime)||/\.(xls|xlsx|csv)$/.test(name)) icon='excel.png'
 else if(/presentationml|ms-powerpoint/.test(mime)||/\.(ppt|pptx)$/.test(name)) icon='powerpoint.png'
 else if(/zip|compressed/.test(mime)||/\.(zip|rar|7z)$/.test(name)) icon='zip.webp'
 else if(mime==='application/vnd.google-apps.form'||mime==='application/vnd.google-apps.forms') icon='google-forms.webp'
 else if(mime==='application/vnd.google-apps.video'||mime.startsWith('video/')) icon='google-vids.webp'
 else if(mime==='text/html'||name.endsWith('.html')||name.endsWith('.htm')) icon='html.webp'
 else if(mime==='text/css'||name.endsWith('.css')) icon='css.webp'
 else if(/inkscape/.test(mime)||name.endsWith('.svg')||name.endsWith('.ai')) icon='inkscape.png'
 else if(/oxps|xps/.test(mime)||/\.(oxps|xps)$/.test(name)) icon='oxps.webp'
 else if(/sqlite|database/.test(mime)||/\.(db|sqlite|sqlite3)$/.test(name)) icon='database.webp'
 if(!icon)return <FileIcon size={23}/>
 return <img src={`/file-type-icons/${icon}`} alt="" aria-hidden="true" style={{width:42,height:42,objectFit:'contain',display:'block',flexShrink:0}}/>
}
const pageInfo:Record<PageKey,{title:string;subtitle:string;icon:any}> = {recent:{title:'Recent',subtitle:'Your latest files and folders, sorted by last modification.',icon:Clock3},favorites:{title:'Favorites',subtitle:'Files you have marked as favorites on this device.',icon:Heart},pinned:{title:'Pinned',subtitle:'Keep important Drive items close at hand.',icon:Pin},shared:{title:'Shared with me',subtitle:'Files and folders shared with your Google account.',icon:Share2},trash:{title:'Trash',subtitle:'Restore items or permanently delete them from Google Drive.',icon:Trash2},hidden:{title:'Hidden vault',subtitle:'Items hidden from your regular Doc Vault workspace.',icon:LockKeyhole},settings:{title:'Settings',subtitle:'Manage your Doc Vault workspace preferences.',icon:Settings}}
export default function LibraryPage({page,userEmail,onReconnect}:{page:PageKey;userEmail:string;onReconnect:()=>void}){
 const [files,setFiles]=useState<DriveFile[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[query,setQuery]=useState(''),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[view,setView]=useState<'grid'|'list'>(()=>(localStorage.getItem(keyFor(userEmail,'view') as string)||'grid') as 'grid'|'list')
 const [favorites,setFavorites]=useState<string[]>(()=>readIds(userEmail,'favorites')),[pinned,setPinned]=useState<string[]>(()=>readIds(userEmail,'pinned')),[hidden,setHidden]=useState<string[]>(()=>readIds(userEmail,'hidden'))
 const loadRequestRef=useRef(0)
 const [selected,setSelected]=useState<string[]>([])
 const [sharedTypeFilter,setSharedTypeFilter]=useState('all')
 const [sharedRoleFilter,setSharedRoleFilter]=useState('all')
 const [sharedSort,setSharedSort]=useState<'shared'|'modified'|'name'|'size'>('shared')
 const [bulkBusy,setBulkBusy]=useState(false)
 const [vaultPin,setVaultPin]=useState(''),[vaultPinConfirm,setVaultPinConfirm]=useState(''),[vaultPinError,setVaultPinError]=useState(''),[vaultUnlocked,setVaultUnlocked]=useState(false),[vaultPinBusy,setVaultPinBusy]=useState(false)
 const [newPinLength,setNewPinLength]=useState<4|6>(4)
 const [activePinTarget,setActivePinTarget]=useState<'primary'|'confirm'>('primary')
 const settingsLockKey=`docvault:settings-lock:${userEmail}`
 const settingsSoundKey=`docvault:settings-sound:${userEmail}`
 const [settingsUnlocked,setSettingsUnlocked]=useState(false)
 const [snapListenStatus,setSnapListenStatus]=useState<'idle'|'requesting'|'listening'|'denied'|'error'>('idle')
 const [snapDetected,setSnapDetected]=useState(false)
 const snapStreamRef=useRef<MediaStream|null>(null)
 const [settingsLock,setSettingsLock]=useState(()=>localStorage.getItem(settingsLockKey)==='true')
 const [snapSound,setSnapSound]=useState(()=>localStorage.getItem(settingsSoundKey)!=='false')
 const [theme,setTheme]=useState(()=>readAppearance().theme)
 const [density,setDensity]=useState(()=>readAppearance().density)
 const [accent,setAccent]=useState(()=>readAppearance().accent)
 const [customAccent,setCustomAccent]=useState(()=>readAppearance().customAccent)
 const [fontSize,setFontSize]=useState(()=>readAppearance().fontSize)
 const [corners,setCorners]=useState(()=>readAppearance().corners)
 const [sidebar,setSidebar]=useState(()=>readAppearance().sidebar)
 const updateAppearance=(patch:Partial<AppearancePreferences>)=>{const next={...readAppearance(),theme,density,accent,customAccent,fontSize,corners,sidebar,...patch};setTheme(next.theme);setDensity(next.density);setAccent(next.accent);setCustomAccent(next.customAccent);setFontSize(next.fontSize);setCorners(next.corners);setSidebar(next.sidebar);saveAppearance(next);Object.entries(next).forEach(([key,value])=>localStorage.setItem(keyFor(userEmail,`appearance-${key}`),String(value)));localStorage.setItem(keyFor(userEmail,'theme'),next.theme);localStorage.setItem(keyFor(userEmail,'accent'),next.accent);localStorage.setItem(keyFor(userEmail,'density'),next.density);setMessage('Appearance preference saved on this browser.')} 
 const [sortBy,setSortBy]=useState(()=>localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
 const [uploadNotice,setUploadNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
 const [failureNotice,setFailureNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
 const [duplicateWarning,setDuplicateWarning]=useState(()=>localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
 const [autoLock,setAutoLock]=useState(()=>localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
 const [soundVolume,setSoundVolume]=useState(()=>Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))||'55'))
 const saveSetting=(kind:string,value:string)=>{localStorage.setItem(keyFor(userEmail,kind),value);setMessage('Preference saved on this browser.')}
 const playSnap=()=>{if(!snapSound)return;try{const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext;if(!AudioContextClass)return;const ctx=new AudioContextClass();const now=ctx.currentTime;const gain=ctx.createGain();const osc=ctx.createOscillator();osc.type='triangle';osc.frequency.setValueAtTime(1450,now);osc.frequency.exponentialRampToValueAtTime(520,now+0.055);gain.gain.setValueAtTime(Math.max(.001,soundVolume/100*.16),now);gain.gain.exponentialRampToValueAtTime(.001,now+0.085);osc.connect(gain);gain.connect(ctx.destination);osc.start(now);osc.stop(now+.09);osc.onended=()=>void ctx.close()}catch{}}
 const pinStorageKey=`docvault:hidden-pin:${userEmail}`
 const pinLengthStorageKey=`docvault:hidden-pin-length:${userEmail}`
 const storedPin=localStorage.getItem(pinStorageKey)
 const activePinLength=(Number(localStorage.getItem(pinLengthStorageKey))===4?4:6) as 4|6
 async function submitVaultPin(){
  setVaultPinError('')
  const requiredLength=storedPin?activePinLength:newPinLength
  const currentValue=activePinTarget==='confirm'?vaultPinConfirm:vaultPin
  if(currentValue.length!==requiredLength){setVaultPinError(`Enter all ${requiredLength} PIN digits.`);return}
  if(!storedPin&&activePinTarget==='primary'){setActivePinTarget('confirm');setVaultPinConfirm('');return}
  setVaultPinBusy(true)
  try{
   if(!storedPin){if(vaultPin!==vaultPinConfirm){setVaultPinError('The PIN entries do not match. Please enter the confirmation again.');setVaultPinConfirm('');setActivePinTarget('confirm');return}localStorage.setItem(pinStorageKey,await hashPin(vaultPin));localStorage.setItem(pinLengthStorageKey,String(requiredLength));setVaultUnlocked(true);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}
   else if(await hashPin(vaultPin)===storedPin){setVaultUnlocked(true);setVaultPin('')}
   else setVaultPinError('Incorrect PIN. Please try again.')
  }catch{setVaultPinError('Could not securely verify the PIN in this browser.')}finally{setVaultPinBusy(false)}
 }
 useEffect(()=>{setVaultUnlocked(false);setVaultPin('');setVaultPinConfirm('');setVaultPinError('')},[userEmail,page])
 useEffect(()=>{if(page==='settings'){setSettingsLock(localStorage.getItem(settingsLockKey)==='true');setSnapSound(localStorage.getItem(settingsSoundKey)!=='false');setSettingsUnlocked(localStorage.getItem(settingsLockKey)!=='true')}else setSettingsUnlocked(false)},[userEmail,page])
 useEffect(()=>{
  if(page!=='settings'||!settingsLock||settingsUnlocked){setSnapListenStatus('idle');setSnapDetected(false);return}
  let cancelled=false
  let audioContext:AudioContext|null=null
  let animationFrame=0
  let stream:MediaStream|null=null
  let previousRms=0
  let lastDetection=0
  const stop=()=>{cancelAnimationFrame(animationFrame);stream?.getTracks().forEach(track=>track.stop());if(audioContext&&audioContext.state!=='closed')void audioContext.close();if(snapStreamRef.current===stream)snapStreamRef.current=null}
  const start=async()=>{
   if(!navigator.mediaDevices?.getUserMedia){setSnapListenStatus('error');return}
   setSnapListenStatus('requesting')
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
    if(cancelled){stream.getTracks().forEach(track=>track.stop());return}
    snapStreamRef.current=stream
    const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext
    if(!AudioContextClass)throw new Error('Audio detection is not supported in this browser.')
    audioContext=new AudioContextClass()
    if(audioContext.state==='suspended')await audioContext.resume()
    const source=audioContext.createMediaStreamSource(stream)
    const analyser=audioContext.createAnalyser()
    // Short analysis windows help distinguish a sharp finger-snap transient from speech.
    analyser.fftSize=1024
    analyser.smoothingTimeConstant=0.04
    source.connect(analyser)
    const timeData=new Float32Array(analyser.fftSize)
    const frequencyData=new Uint8Array(analyser.frequencyBinCount)
    setSnapListenStatus('listening')
    const detect=()=>{
     if(cancelled||!audioContext)return
     analyser.getFloatTimeDomainData(timeData)
     analyser.getByteFrequencyData(frequencyData)
     let sum=0,peak=0
     for(let i=0;i<timeData.length;i++){const value=Math.abs(timeData[i]);sum+=value*value;if(value>peak)peak=value}
     const rms=Math.sqrt(sum/timeData.length)
     let low=0,mid=0,high=0,total=0
     for(let i=1;i<frequencyData.length;i++){
      const value=frequencyData[i];total+=value
      const hz=i*audioContext.sampleRate/analyser.fftSize
      if(hz<1400)low+=value
      else if(hz<3000)mid+=value
      else if(hz<9000)high+=value
     }
     const highRatio=total?high/total:0
     const lowRatio=total?low/total:1
     const crestFactor=rms?peak/rms:0
     const now=performance.now()
     // Use a more microphone-tolerant snap heuristic: a short transient peak,
     // elevated high-frequency energy, and a fast rise above the adaptive noise floor.
     // Browser microphones vary widely, so avoid overly strict fixed thresholds.
     const sharpSnap=peak>.10&&rms>.012&&rms>Math.max(.012,previousRms*1.55)&&highRatio>.34&&high>mid*.40&&lowRatio<.48&&crestFactor>2.35
     if(sharpSnap&&now-lastDetection>1400){
      lastDetection=now
      setSnapDetected(true)
      playSnap()
      setTimeout(()=>{if(!cancelled){setSettingsUnlocked(true);setMessage('Finger snap detected. Settings unlocked.')}},650)
      return
     }
     previousRms=previousRms*.82+rms*.18
     animationFrame=requestAnimationFrame(detect)
    }
    animationFrame=requestAnimationFrame(detect)
   }catch(error){
    if(cancelled)return
    const name=(error as DOMException)?.name
    setSnapListenStatus(name==='NotAllowedError'||name==='PermissionDeniedError'?'denied':'error')
   }
  }
  void start()
  return()=>{cancelled=true;stop()}
 },[page,settingsLock,settingsUnlocked])
 useEffect(()=>{applyAppearance({...readAppearance(),theme,accent,density,customAccent,fontSize,corners,sidebar})},[theme,accent,density,customAccent,fontSize,corners,sidebar])
 useEffect(()=>{if(page!=='settings'||!settingsLock||!settingsUnlocked||autoLock==='0')return;const timeoutMs=Number(autoLock)*60_000;let timer:number;const lock=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>setSettingsUnlocked(false),timeoutMs)};const events=['pointerdown','keydown','touchstart','mousemove'];events.forEach(event=>window.addEventListener(event,lock,{passive:true}));lock();return()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,lock))}},[page,settingsLock,settingsUnlocked,autoLock])
 useEffect(()=>{if(page==='hidden'&&!storedPin&&activePinTarget==='primary'&&vaultPin.length===newPinLength){setActivePinTarget('confirm')}},[page,storedPin,activePinTarget,vaultPin,newPinLength])
 useEffect(()=>{
  if(page!=='hidden'||vaultUnlocked)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.ctrlKey||event.altKey||event.metaKey)return
   const target=event.target as HTMLElement|null
   if(target&&(['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return
   const isConfirm=!storedPin&&activePinTarget==='confirm'
   const current=isConfirm?vaultPinConfirm:vaultPin
   const setter=isConfirm?setVaultPinConfirm:setVaultPin
   const limit=storedPin?activePinLength:newPinLength
   if(/^\d$/.test(event.key)){event.preventDefault();if(current.length<limit)setter(current+event.key)}
   else if(event.key==='Backspace'){event.preventDefault();setter(current.slice(0,-1))}
   else if(event.key==='Escape'){event.preventDefault();setter('')}
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 },[page,vaultUnlocked,activePinTarget,vaultPin,vaultPinConfirm,storedPin,activePinLength,newPinLength])
 const mode:DriveListMode=page==='shared'?'shared':page==='trash'?'trash':'recent'
 const load=useCallback(async()=>{const requestId=++loadRequestRef.current;setLoading(true);setError('');setMessage('');try{let token:string|undefined;const all:DriveFile[]=[];const seen=new Set<string>();do{const result=await listDriveFiles(token,undefined,query.trim()||undefined,true,mode);if(requestId!==loadRequestRef.current)return;for(const f of result.files){if(f.id&&!seen.has(f.id)){seen.add(f.id);all.push(f)}}token=result.nextPageToken}while(token);if(requestId!==loadRequestRef.current)return;all.sort((a,b)=>sortBy==='name'?a.name.localeCompare(b.name):new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime());setFiles(all)}catch(e){if(requestId!==loadRequestRef.current)return;const m=e instanceof Error?e.message:'Could not load this section.';setError(m)}finally{if(requestId===loadRequestRef.current)setLoading(false)}},[mode,query,sortBy])
 useEffect(()=>{const base=readAppearance();const get=(key:string)=>localStorage.getItem(keyFor(userEmail,`appearance-${key}`));setTheme((get('theme')||localStorage.getItem(keyFor(userEmail,'theme'))||base.theme) as AppearancePreferences['theme']);setAccent((get('accent')||localStorage.getItem(keyFor(userEmail,'accent'))||base.accent) as AppearancePreferences['accent']);setCustomAccent(get('customAccent')||base.customAccent);setDensity((get('density')||localStorage.getItem(keyFor(userEmail,'density'))||base.density) as AppearancePreferences['density']);setFontSize((get('fontSize')||base.fontSize) as AppearancePreferences['fontSize']);setCorners((get('corners')||base.corners) as AppearancePreferences['corners']);setSidebar((get('sidebar')||base.sidebar) as AppearancePreferences['sidebar'])},[userEmail])
 useEffect(()=>{if(page!=='settings')void load()},[load,page])
 useEffect(()=>{
  setFavorites(readIds(userEmail,'favorites'))
  setPinned(readIds(userEmail,'pinned'))
  setHidden(readIds(userEmail,'hidden'))
  setView((localStorage.getItem(keyFor(userEmail,'view'))||'grid') as 'grid'|'list')
  setSortBy(localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
  setUploadNotice(localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
  setFailureNotice(localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
  setDuplicateWarning(localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
  setAutoLock(localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
  const savedVolume=Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))??'55')
  setSoundVolume(Number.isFinite(savedVolume)?Math.min(100,Math.max(0,savedVolume)):55)
 },[userEmail])
 useEffect(()=>{setSelected([])},[page,query,files])
 const ids=page==='favorites'?favorites:page==='pinned'?pinned:page==='hidden'?hidden:[]
 const visible=useMemo(()=>{let list=page==='favorites'||page==='pinned'||page==='hidden'?files.filter(f=>ids.includes(f.id)):files;if(page==='recent')list=list.filter(f=>!hidden.includes(f.id));list=list.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));if(page==='favorites'||page==='pinned'){list=[...list].sort((a,b)=>ids.indexOf(b.id)-ids.indexOf(a.id))}if(page==='shared'){if(sharedTypeFilter!=='all')list=list.filter(f=>sharedTypeFilter==='folders'?f.mimeType===folderMime:sharedTypeFilter==='images'?f.mimeType.startsWith('image/'):sharedTypeFilter==='videos'?f.mimeType.startsWith('video/'):sharedTypeFilter==='pdfs'?f.mimeType==='application/pdf':f.mimeType!==folderMime);if(sharedRoleFilter!=='all')list=list.filter(f=>(f.permissions||[]).some(p=>p.role===sharedRoleFilter));list=[...list].sort((a,b)=>sharedSort==='name'?a.name.localeCompare(b.name):sharedSort==='size'?Number(b.size||0)-Number(a.size||0):sharedSort==='modified'?new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime():Date.parse(String(b.sharedWithMeTime||b.modifiedTime||''))-Date.parse(String(a.sharedWithMeTime||a.modifiedTime||'')))}return list},[files,page,ids,query,hidden,sharedTypeFilter,sharedRoleFilter,sharedSort])
 const toggle=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden;const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id];writeIds(userEmail,kind,next);if(kind==='favorites')setFavorites(next);if(kind==='pinned')setPinned(next);if(kind==='hidden')setHidden(next);setMessage(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)}
 async function trashAction(file:DriveFile,action:'restore'|'delete'){if(action==='delete'&&!window.confirm(`Permanently delete “${file.name}”? This cannot be undone.`))return;setBusy(file.id);setError('');try{await performDriveAction(action,file.id);setFiles(current=>current.filter(f=>f.id!==file.id));setMessage(action==='restore'?`Restored “${file.name}”.`:`Permanently deleted “${file.name}”.`)}catch(e){setError(e instanceof Error?e.message:'The action failed.')}finally{setBusy('')}}

 const selectedFiles=visible.filter(file=>selected.includes(file.id))
 const toggleSelected=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
 const bulkLabel=(kind:'favorites'|'pinned'|'hidden')=>{
  const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden
  const add=selectedFiles.filter(file=>!current.includes(file.id)).map(file=>file.id)
  const remove=selectedFiles.filter(file=>current.includes(file.id)).map(file=>file.id)
  const next=[...current.filter(id=>!remove.includes(id)),...add]
  writeIds(userEmail,kind,next)
  if(kind==='favorites')setFavorites(next);else if(kind==='pinned')setPinned(next);else setHidden(next)
  setMessage(`${selectedFiles.length} item(s) updated in ${kind}.`)
  setSelected([])
 }
 const runBulk=async(action:'download'|'favorite'|'pin'|'hide'|'trash'|'move')=>{
  if(!selectedFiles.length)return
  if(action==='favorite'||action==='pin'||action==='hide'){bulkLabel(action==='favorite'?'favorites':action==='pin'?'pinned':'hidden');return}
  if(action==='download'){selectedFiles.forEach(file=>openFile(file));setMessage(`Opened ${selectedFiles.length} item(s) in Google Drive for download.`);setSelected([]);return}
  if(action==='trash'){
   if(!window.confirm(`Move ${selectedFiles.length} selected item(s) to Trash?`))return
   setBulkBusy(true)
   try{for(const file of selectedFiles)await performDriveAction('trash',file.id);setFiles(current=>current.filter(file=>!selected.includes(file.id)));setMessage(`${selectedFiles.length} item(s) moved to Trash.`);setSelected([])}
   catch(e){setError(e instanceof Error?e.message:'Some items could not be moved to Trash.')}
   finally{setBulkBusy(false)}
   return
  }
  const destinationFolderId=window.prompt('Enter the destination Google Drive folder ID:')
  if(!destinationFolderId)return
  setBulkBusy(true)
  try{for(const file of selectedFiles)await performDriveAction('move',file.id,{destinationFolderId});setMessage(`${selectedFiles.length} item(s) moved.`);setSelected([]);await load()}
  catch(e){setError(e instanceof Error?e.message:'Some items could not be moved.')}
  finally{setBulkBusy(false)}
 }

 function renderPinPad(value:string,setValue:(value:string)=>void,label:string,length:4|6){
  const targetKey=label==='CONFIRM PIN'?'confirm':'primary'
  const inputId=`vault-pin-input-${label.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`
  return <div className="vault-keypad-group">
   <span className="vault-keypad-label">{label}</span>
   <div className="vault-pin-slots" onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}}>
    {Array.from({length},(_,i)=><button type="button" key={i} className={`vault-pin-slot ${i<value.length?'filled':''} ${i===value.length?'current':''}`} onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}} aria-label={`PIN digit ${i+1}`}>{i<value.length?'•':''}</button>)}
   </div>
   <input id={inputId} className="vault-pin-keyboard-input" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={value} maxLength={length} aria-label={label} onFocus={()=>setActivePinTarget(targetKey)} onChange={e=>setValue(e.target.value.replace(/\D/g,'').slice(0,length))}/>
   <div className="vault-keypad">
    {['1','2','3','4','5','6','7','8','9','clear','0','back'].map(key=><button type="button" key={key} className={key==='clear'||key==='back'?'utility':''} onClick={()=>setValue(key==='clear'?'':key==='back'?value.slice(0,-1):value.length<length?value+key:value)}>{key==='clear'?'Clear':key==='back'?'⌫':key}</button>)}
   </div>
  </div>
 }

 const info=pageInfo[page],Icon=info.icon
 if(page==='hidden'&&!vaultUnlocked)return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">PRIVATE WORKSPACE</p><h1><LockKeyhole size={25}/> Hidden Vault</h1><p>{storedPin?'Enter your PIN to unlock hidden items.':'Create a PIN to protect your Hidden Vault.'}</p></div></div><div className="library-settings-card vault-pin-card"><div className="vault-lock-mark"><ShieldCheck size={30}/></div><h2>{storedPin?'Unlock Hidden Vault':'Set your Hidden Vault PIN'}</h2><p>Your PIN is stored as a one-way hash in this browser. It is an app access lock, not file encryption.</p><FaceUnlockButton email={userEmail} onSuccess={()=>setVaultUnlocked(true)}/>{!storedPin&&<div className="vault-pin-length-picker"><span>PIN length</span><button type="button" className={newPinLength===4?'active':''} onClick={()=>{setNewPinLength(4);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>4 digits</button><button type="button" className={newPinLength===6?'active':''} onClick={()=>{setNewPinLength(6);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>6 digits</button></div>}{renderPinPad(storedPin||activePinTarget==='primary'?vaultPin:vaultPinConfirm,storedPin||activePinTarget==='primary'?setVaultPin:setVaultPinConfirm,storedPin?'ENTER PIN':activePinTarget==='primary'?'CREATE PIN':'CONFIRM PIN',storedPin?activePinLength:newPinLength)}{vaultPinError&&<p className="library-message">{vaultPinError}</p>}<button className="library-primary vault-unlock-button" onClick={()=>void submitVaultPin()} disabled={vaultPinBusy}>{vaultPinBusy?'Please wait…':storedPin?'Unlock vault':activePinTarget==='primary'?'Continue to confirmation':'Confirm & create PIN'}</button></div></section>
 if(page==='settings'&&settingsLock&&!settingsUnlocked)return <section className="library-page settings-page settings-lock-screen"><div className={`settings-lock-card ${snapDetected?'snap-detected':''}`}><div className="settings-lock-topline"><span className="settings-lock-mark"><LockKeyhole size={25}/></span><span className="settings-lock-badge"><span/> PRIVATE AREA</span></div><span className="settings-kicker">DOC VAULT · SECURITY GATE</span><h1>Settings are locked</h1><p className="settings-lock-intro">To continue, make <strong>one sharp finger snap</strong> near your microphone.</p><div className={`snap-unlock-visual ${snapListenStatus==='listening'?'is-listening':''} ${snapDetected?'is-detected':''}`} aria-hidden="true"><div className="snap-visual-rings"><span/><span/><span/></div><div className="snap-visual-icon"><AudioLines size={32}/></div></div><div className="snap-instruction"><span className="snap-instruction-icon"><Mic size={16}/></span><span>{snapDetected?'SNAP RECOGNIZED':'MAKE ONE FINGER SNAP'}</span><span className="snap-live-dot"/></div><div className="snap-listen-status" role="status">{snapListenStatus==='requesting'?'Requesting microphone permission…':snapListenStatus==='listening'?'Microphone active · Waiting for a sharp finger snap':snapListenStatus==='denied'?'Microphone permission denied. Allow microphone access for localhost in your browser settings, then reopen Settings.':snapListenStatus==='error'?'Microphone unavailable. Check browser permissions and your input device, then reopen Settings.':'Preparing microphone…'}</div><div className="settings-lock-divider"/><small className="settings-lock-footnote">No clicking or button press is required. Voice and ordinary sounds are filtered; Settings opens when a snap-like sound is detected.</small></div></section>
 if(page==='settings')return <section className="library-page settings-page"><div className="library-heading"><div><p className="eyebrow">WORKSPACE CONTROL CENTER</p><h1><Settings size={25}/> Settings</h1><p>Personalize your Doc Vault experience and manage account security.</p></div><div className="settings-status-pill"><span/> All systems ready</div></div><div className="settings-layout"><div className="settings-main-column">
 <section className="settings-panel settings-profile-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">ACCOUNT</span><h2>Account & connection</h2><p>Your connected Google identity and Drive access.</p></div><span className="settings-icon"><ShieldCheck size={20}/></span></div><div className="settings-account-row"><div className="settings-account-avatar">{(userEmail[0]||'D').toUpperCase()}</div><div className="settings-account-copy"><strong>{userEmail.split('@')[0]||'Doc Vault user'}</strong><span>{userEmail}</span><small><i/> Google Drive connected</small></div><button className="library-secondary" onClick={onReconnect}>Reconnect Drive</button></div></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PERSONALIZATION</span><h2>Appearance & experience</h2><p>Make your workspace feel the way you like.</p></div><span className="settings-icon violet"><Files size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Default file view</strong><small>Choose how files open across your workspace.</small></span><select value={view} onChange={e=>{const v=e.target.value as 'grid'|'list';setView(v);saveSetting('view',v)}}><option value="grid">Grid view</option><option value="list">List view</option></select></label>
 <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose the workspace appearance. System follows your device preference.</small></span><select value={theme} onChange={e=>updateAppearance({theme:e.target.value as AppearancePreferences['theme']})}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
 <div className="settings-preference-row"><span><strong>Accent colour</strong><small>Personalize buttons, active navigation and highlights.</small></span><div className="dv-accent-picker">{[['violet','#7655d9','Violet'],['blue','#2878d0','Blue'],['indigo','#4f46e5','Indigo'],['emerald','#15966b','Emerald'],['rose','#df5278','Rose'],['orange','#d97706','Orange'],['teal','#0d9488','Teal']].map(([name,color,label])=><button type="button" key={name} title={label} aria-label={`${label} accent`} aria-pressed={accent===name} className={accent===name?'active':''} style={{'--swatch':color} as React.CSSProperties} onClick={()=>updateAppearance({accent:name as AppearancePreferences['accent']})}/>)}</div></div>
 <label className="settings-preference-row"><span><strong>Custom accent</strong><small>Choose any brand colour using the colour picker.</small></span><input aria-label="Custom accent colour" className="dv-colour-input" type="color" value={customAccent} onChange={e=>updateAppearance({accent:'custom',customAccent:e.target.value})}/></label>
 <label className="settings-preference-row"><span><strong>Interface density</strong><small>Adjust spacing in file lists and panels.</small></span><select value={density} onChange={e=>updateAppearance({density:e.target.value as AppearancePreferences['density']})}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
 <label className="settings-preference-row"><span><strong>Font size</strong><small>Adjust the overall interface text scale.</small></span><select value={fontSize} onChange={e=>updateAppearance({fontSize:e.target.value as AppearancePreferences['fontSize']})}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
 <label className="settings-preference-row"><span><strong>Corner style</strong><small>Choose the shape of cards and controls.</small></span><select value={corners} onChange={e=>updateAppearance({corners:e.target.value as AppearancePreferences['corners']})}><option value="rounded">Rounded</option><option value="sharp">Sharp</option></select></label>
 <label className="settings-preference-row"><span><strong>Sidebar</strong><small>Choose your preferred navigation width.</small></span><select value={sidebar} onChange={e=>updateAppearance({sidebar:e.target.value as AppearancePreferences['sidebar']})}><option value="expanded">Expanded</option><option value="collapsed">Collapsed</option></select></label>
 <div className="settings-preference-row"><span><strong>Reset appearance</strong><small>Restore the original Doc Vault appearance.</small></span><button type="button" className="library-secondary" onClick={()=>updateAppearance({theme:'light',accent:'violet',customAccent:'#7655d9',density:'comfortable',fontSize:'medium',corners:'rounded',sidebar:'expanded'})}>Reset to default</button></div>
 <label className="settings-preference-row"><span><strong>Default sorting</strong><small>Preferred file sorting order.</small></span><select value={sortBy} onChange={e=>{setSortBy(e.target.value);saveSetting('sort',e.target.value)}}><option value="modified">Last modified</option><option value="name">Name</option></select></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">UPLOAD EXPERIENCE</span><h2>Upload preferences</h2><p>Choose how Doc Vault responds to upload activity.</p></div><span className="settings-icon violet"><Cloud size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Upload completion notifications</strong><small>Show a notification when an upload finishes.</small></span><input type="checkbox" checked={uploadNotice} onChange={e=>{setUploadNotice(e.target.checked);saveSetting('upload-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Upload failure alerts</strong><small>Show an alert when an upload fails.</small></span><input type="checkbox" checked={failureNotice} onChange={e=>{setFailureNotice(e.target.checked);saveSetting('failure-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Duplicate file warning</strong><small>Preference for warning before uploading a possible duplicate.</small></span><input type="checkbox" checked={duplicateWarning} onChange={e=>{setDuplicateWarning(e.target.checked);saveSetting('duplicate-warning',String(e.target.checked))}}/></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">SECURITY CENTER</span><h2>Settings lock & sound</h2><p>Unlock Settings automatically when your microphone detects a finger snap.</p></div><span className="settings-icon green"><LockKeyhole size={20}/></span></div>
 <div className="settings-preference-row"><span><strong>Require finger-snap unlock</strong><small>When enabled, Settings listens for a real finger snap each time you open it. Microphone access is required.</small></span><input type="checkbox" checked={settingsLock} onChange={e=>{const enabled=e.target.checked;setSettingsLock(enabled);localStorage.setItem(settingsLockKey,String(enabled));setSettingsUnlocked(true);setMessage(enabled?'Settings lock enabled. It will be required the next time you open Settings.':'Settings lock disabled.')}}/></div>
 <div className="settings-preference-row"><span><strong>Finger-snap confirmation sound</strong><small>Play a short sound effect after the microphone detects your snap.</small></span><input type="checkbox" checked={snapSound} onChange={e=>{setSnapSound(e.target.checked);localStorage.setItem(settingsSoundKey,String(e.target.checked));setMessage('Unlock sound preference saved.')}}/></div>
 <label className="settings-preference-row"><span><strong>Snap volume</strong><small>Adjust the unlock sound volume.</small></span><input aria-label="Snap volume" type="range" min="0" max="100" value={soundVolume} onChange={e=>{const v=Number(e.target.value);setSoundVolume(v);localStorage.setItem(keyFor(userEmail,'sound-volume'),String(v))}} onMouseUp={playSnap} onTouchEnd={playSnap}/></label>
 <label className="settings-preference-row"><span><strong>Auto-lock preference</strong><small>Automatically require finger-snap verification again after inactivity while Settings is open.</small></span><select value={autoLock} onChange={e=>{setAutoLock(e.target.value);saveSetting('auto-lock',e.target.value)}}><option value="0">Never</option><option value="1">1 minute</option><option value="5">5 minutes</option><option value="15">15 minutes</option></select></label>
 <div className="settings-preference-row"><span><strong>Hidden Vault PIN</strong><small>{localStorage.getItem(pinStorageKey)?'A PIN is configured for this browser. Verify your face to reset it.':'No PIN has been configured yet.'}</small></span><FaceUnlockButton email={userEmail} onSuccess={()=>{playSnap();localStorage.removeItem(pinStorageKey);localStorage.removeItem(pinLengthStorageKey);setVaultPin('');setVaultPinConfirm('');setNewPinLength(4);setActivePinTarget('primary');setVaultPinError('');setMessage('Face verified. Your old PIN has been reset. Open Hidden Vault to create a new PIN.')}}/></div>
 <div className="settings-preference-row"><span><strong>Biometric profile</strong><small>Manage the face profile registered on this browser and device.</small></span></div><FaceSettings email={userEmail}/></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PRIVACY</span><h2>Local data controls</h2><p>Manage organization labels stored in this browser.</p></div><span className="settings-icon green"><ShieldCheck size={20}/></span></div><div className="settings-preference-row"><span><strong>Clear local organization labels</strong><small>Remove Favorites, Pinned and Hidden Vault labels for this account on this browser.</small></span><button className="library-danger" onClick={()=>{if(!window.confirm('Clear all Favorites, Pinned and Hidden Vault labels for this account on this browser?'))return;['favorites','pinned','hidden'].forEach(k=>localStorage.removeItem(keyFor(userEmail,k)));setFavorites([]);setPinned([]);setHidden([]);setMessage('Local organization labels cleared.')}}>Clear labels</button></div></section>
 </div><aside className="settings-side-column"><section className="settings-side-card settings-help-card"><span className="settings-side-icon"><Cloud size={20}/></span><h3>Doc Vault workspace</h3><p>Your files remain in Google Drive. Doc Vault manages the workspace experience and local organization preferences.</p><div className="settings-mini-stat"><span>Connection</span><strong>Connected</strong></div><div className="settings-mini-stat"><span>Preferences</span><strong>Saved locally</strong></div></section><section className="settings-side-card"><h3>Security status</h3><p>{settingsLock?'Settings access is protected by microphone-based finger-snap detection.':'Settings access lock is currently disabled.'}</p><div className="settings-mini-stat"><span>Unlock sound</span><strong>{snapSound?'Finger snap on':'Muted'}</strong></div><div className="settings-mini-stat"><span>Vault PIN</span><strong>{localStorage.getItem(pinStorageKey)?'Configured':'Not configured'}</strong></div></section><section className="settings-side-card"><h3>Storage & account</h3><p>Google Drive remains the source of truth for file storage. Storage totals should be read from Drive metadata rather than estimated in this browser.</p><button className="library-secondary" onClick={onReconnect}>Reconnect Google Drive</button></section></aside></div>{message&&<div className="settings-feedback" role="status">{message}</div>}</section>
 return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1><Icon size={25}/> {info.title}</h1><p>{info.subtitle}</p></div><div className="library-heading-actions">{page==='hidden'&&<button className="library-secondary" onClick={()=>setVaultUnlocked(false)}><LockKeyhole size={15}/> Lock vault</button>}<button className="library-secondary" onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div>
 <div className="library-toolbar"><label><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${info.title.toLowerCase()}…`}/></label><div><button className={view==='grid'?'active':''} onClick={()=>setView('grid')}>Grid</button><button className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div></div>
 {page==='shared'&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:12,margin:'16px 0'}}><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared items</span><strong>{files.length}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared by</span><strong>{new Set(files.map(f=>f.sharingUser?.emailAddress||f.owners?.[0]?.emailAddress).filter(Boolean)).size}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Folders</span><strong>{files.filter(f=>f.mimeType===folderMime).length}</strong></div></div><div style={{display:'flex',flexWrap:'wrap',gap:10,margin:'0 0 16px'}}><select aria-label="Filter shared files by type" value={sharedTypeFilter} onChange={e=>setSharedTypeFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All file types</option><option value="folders">Folders</option><option value="images">Images</option><option value="videos">Videos</option><option value="pdfs">PDFs</option><option value="files">Other files</option></select><select aria-label="Filter shared files by permission" value={sharedRoleFilter} onChange={e=>setSharedRoleFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All permissions</option><option value="reader">Viewer</option><option value="commenter">Commenter</option><option value="writer">Editor</option><option value="owner">Owner</option></select><select aria-label="Sort shared files" value={sharedSort} onChange={e=>setSharedSort(e.target.value as typeof sharedSort)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="shared">Sort: Recently shared</option><option value="modified">Recently modified</option><option value="name">Name</option><option value="size">Largest first</option></select></div></>}
 {visible.length>0&&page!=='trash'&&<div className="bulk-selection-row">
 <label className="bulk-select-all"><input type="checkbox" checked={visible.length>0&&visible.every(file=>selected.includes(file.id))} onChange={e=>setSelected(e.target.checked?visible.map(file=>file.id):[])} /> Select all</label>
 {selected.length>0&&<div className="bulk-action-toolbar"><strong>{selected.length} selected</strong>
 <button onClick={()=>void runBulk('download')} disabled={bulkBusy}>Open / Download</button>{page!=='shared'&&<button onClick={()=>void runBulk('move')} disabled={bulkBusy}>Move</button>}<button onClick={()=>void runBulk('favorite')} disabled={bulkBusy}>Favourite</button><button onClick={()=>void runBulk('pin')} disabled={bulkBusy}>Pin</button><button onClick={()=>void runBulk('hide')} disabled={bulkBusy}>Hide</button>{page!=='shared'&&<button className="bulk-delete" onClick={()=>void runBulk('trash')} disabled={bulkBusy}>Delete</button>}<button className="bulk-clear" onClick={()=>setSelected([])}>Clear</button></div>}</div>}
 {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span>{/sign in again|denied|permission/i.test(error)&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}{message&&<div className="drive-feedback success">{message}</div>}
 {loading?<div className="drive-state">Loading {info.title.toLowerCase()}…</div>:visible.length===0?<div className="drive-state empty"><Icon size={26}/><strong>{page==='favorites'?'No favorites yet':page==='pinned'?'Nothing pinned':page==='hidden'?'Your Hidden Vault is empty':page==='trash'?'Trash is empty':page==='shared'?'No items shared with you':'No recent items found'}</strong><span>{page==='favorites'||page==='pinned'||page==='hidden'?'Open My files and use the item menu to organize files.':'Try refreshing or changing your search.'}</span></div>:<div className={view==='grid'?'library-grid':'library-list'}>{visible.map(file=><article className={`library-item ${selected.includes(file.id)?"is-selected":""}`} key={file.id}><label className="bulk-item-check" aria-label={`Select ${file.name}`}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggleSelected(file.id)}/></label><div className="library-item-icon"><FileTypeIcon file={file}/></div><div className="library-item-main"><strong title={file.name}>{file.name}{page==='favorites'&&<Heart size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#dc6488'}}/>}{page==='pinned'&&<Pin size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#7650d8'}}/>}</strong><small>{file.mimeType===folderMime?'Folder':file.mimeType} · {niceDate(file.modifiedTime)}{page==='shared'?` · Shared ${niceDate(file.sharedWithMeTime||file.modifiedTime)}`:''}</small>{page==='shared'&&<small style={{display:'block',marginTop:4,color:'#64748b'}}>From: {file.sharingUser?.displayName||file.owners?.[0]?.displayName||file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress||'Owner details unavailable'}{(file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress)?` (${file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress})`:''} · Access: {({reader:'Viewer',commenter:'Commenter',writer:'Editor',owner:'Owner'} as Record<string,string>)[file.permissions?.[0]?.role||'']||'Not provided by Google'}</small>}</div><div className="library-item-actions">{page==='trash'?<><button title="Restore" onClick={()=>void trashAction(file,'restore')} disabled={busy===file.id}><RotateCcw size={16}/></button><button title="Permanently delete" onClick={()=>void trashAction(file,'delete')} disabled={busy===file.id}><XCircle size={16}/></button></>:<><button title="Open in Drive" onClick={()=>openFile(file)}><ExternalLink size={16}/></button><button title={favorites.includes(file.id)?'Remove favorite':'Add favorite'} onClick={()=>toggle('favorites',file)}><Heart size={16} fill={favorites.includes(file.id)?'currentColor':'none'}/></button><button title={pinned.includes(file.id)?'Unpin':'Pin'} onClick={()=>toggle('pinned',file)}><Pin size={16}/></button><button title={hidden.includes(file.id)?'Unhide':'Hide'} onClick={()=>toggle('hidden',file)}>{hidden.includes(file.id)?<Eye size={16}/>:<EyeOff size={16}/>}</button></>}</div></article>)}</div>}</section>
}
);if(parts.length!==4||Number(parts[1])!==210000)return false;const salt=base64ToBytes(parts[2]);const expected=base64ToBytes(parts[3]);if(salt.length!==16||expected.length!==32)return false;const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(pin),'PBKDF2',false,['deriveBits']);const bits=new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:salt,iterations:210000},material,256));let difference=0;for(let i=0;i<bits.length;i++)difference|=bits[i]^expected[i];return difference===0}
function niceDate(value?:string){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(d)}
function openFile(file:DriveFile){const url=file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`;window.open(url,'_blank','noopener,noreferrer')}

// Uses the user's supplied original artwork for recognizable file-type icons.
function FileTypeIcon({file}:{file:DriveFile}){
 const name=file.name.toLowerCase()
 const mime=file.mimeType.toLowerCase()
 let icon=''
 if(mime===folderMime) icon='folder.webp'
 else if(mime==='application/pdf'||name.endsWith('.pdf')) icon='pdf.png'
 else if(/wordprocessingml|msword/.test(mime)||/\.(doc|docx)$/.test(name)) icon='word.png'
 else if(/spreadsheetml|ms-excel/.test(mime)||/\.(xls|xlsx|csv)$/.test(name)) icon='excel.png'
 else if(/presentationml|ms-powerpoint/.test(mime)||/\.(ppt|pptx)$/.test(name)) icon='powerpoint.png'
 else if(/zip|compressed/.test(mime)||/\.(zip|rar|7z)$/.test(name)) icon='zip.webp'
 else if(mime==='application/vnd.google-apps.form'||mime==='application/vnd.google-apps.forms') icon='google-forms.webp'
 else if(mime==='application/vnd.google-apps.video'||mime.startsWith('video/')) icon='google-vids.webp'
 else if(mime==='text/html'||name.endsWith('.html')||name.endsWith('.htm')) icon='html.webp'
 else if(mime==='text/css'||name.endsWith('.css')) icon='css.webp'
 else if(/inkscape/.test(mime)||name.endsWith('.svg')||name.endsWith('.ai')) icon='inkscape.png'
 else if(/oxps|xps/.test(mime)||/\.(oxps|xps)$/.test(name)) icon='oxps.webp'
 else if(/sqlite|database/.test(mime)||/\.(db|sqlite|sqlite3)$/.test(name)) icon='database.webp'
 if(!icon)return <FileIcon size={23}/>
 return <img src={`/file-type-icons/${icon}`} alt="" aria-hidden="true" style={{width:42,height:42,objectFit:'contain',display:'block',flexShrink:0}}/>
}
const pageInfo:Record<PageKey,{title:string;subtitle:string;icon:any}> = {recent:{title:'Recent',subtitle:'Your latest files and folders, sorted by last modification.',icon:Clock3},favorites:{title:'Favorites',subtitle:'Files you have marked as favorites on this device.',icon:Heart},pinned:{title:'Pinned',subtitle:'Keep important Drive items close at hand.',icon:Pin},shared:{title:'Shared with me',subtitle:'Files and folders shared with your Google account.',icon:Share2},trash:{title:'Trash',subtitle:'Restore items or permanently delete them from Google Drive.',icon:Trash2},hidden:{title:'Hidden vault',subtitle:'Items hidden from your regular Doc Vault workspace.',icon:LockKeyhole},settings:{title:'Settings',subtitle:'Manage your Doc Vault workspace preferences.',icon:Settings}}
export default function LibraryPage({page,userEmail,onReconnect}:{page:PageKey;userEmail:string;onReconnect:()=>void}){
 const [files,setFiles]=useState<DriveFile[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[query,setQuery]=useState(''),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[view,setView]=useState<'grid'|'list'>(()=>(localStorage.getItem(keyFor(userEmail,'view') as string)||'grid') as 'grid'|'list')
 const [favorites,setFavorites]=useState<string[]>(()=>readIds(userEmail,'favorites')),[pinned,setPinned]=useState<string[]>(()=>readIds(userEmail,'pinned')),[hidden,setHidden]=useState<string[]>(()=>readIds(userEmail,'hidden'))
 const loadRequestRef=useRef(0)
 const [selected,setSelected]=useState<string[]>([])
 const [sharedTypeFilter,setSharedTypeFilter]=useState('all')
 const [sharedRoleFilter,setSharedRoleFilter]=useState('all')
 const [sharedSort,setSharedSort]=useState<'shared'|'modified'|'name'|'size'>('shared')
 const [bulkBusy,setBulkBusy]=useState(false)
 const [vaultPin,setVaultPin]=useState(''),[vaultPinConfirm,setVaultPinConfirm]=useState(''),[vaultPinError,setVaultPinError]=useState(''),[vaultUnlocked,setVaultUnlocked]=useState(false),[vaultPinBusy,setVaultPinBusy]=useState(false)
 const [newPinLength,setNewPinLength]=useState<4|6>(4)
 const [activePinTarget,setActivePinTarget]=useState<'primary'|'confirm'>('primary')
 const settingsLockKey=`docvault:settings-lock:${userEmail}`
 const settingsSoundKey=`docvault:settings-sound:${userEmail}`
 const [settingsUnlocked,setSettingsUnlocked]=useState(false)
 const [snapListenStatus,setSnapListenStatus]=useState<'idle'|'requesting'|'listening'|'denied'|'error'>('idle')
 const [snapDetected,setSnapDetected]=useState(false)
 const snapStreamRef=useRef<MediaStream|null>(null)
 const [settingsLock,setSettingsLock]=useState(()=>localStorage.getItem(settingsLockKey)==='true')
 const [snapSound,setSnapSound]=useState(()=>localStorage.getItem(settingsSoundKey)!=='false')
 const [theme,setTheme]=useState(()=>readAppearance().theme)
 const [density,setDensity]=useState(()=>readAppearance().density)
 const [accent,setAccent]=useState(()=>readAppearance().accent)
 const [customAccent,setCustomAccent]=useState(()=>readAppearance().customAccent)
 const [fontSize,setFontSize]=useState(()=>readAppearance().fontSize)
 const [corners,setCorners]=useState(()=>readAppearance().corners)
 const [sidebar,setSidebar]=useState(()=>readAppearance().sidebar)
 const updateAppearance=(patch:Partial<AppearancePreferences>)=>{const next={...readAppearance(),theme,density,accent,customAccent,fontSize,corners,sidebar,...patch};setTheme(next.theme);setDensity(next.density);setAccent(next.accent);setCustomAccent(next.customAccent);setFontSize(next.fontSize);setCorners(next.corners);setSidebar(next.sidebar);saveAppearance(next);Object.entries(next).forEach(([key,value])=>localStorage.setItem(keyFor(userEmail,`appearance-${key}`),String(value)));localStorage.setItem(keyFor(userEmail,'theme'),next.theme);localStorage.setItem(keyFor(userEmail,'accent'),next.accent);localStorage.setItem(keyFor(userEmail,'density'),next.density);setMessage('Appearance preference saved on this browser.')} 
 const [sortBy,setSortBy]=useState(()=>localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
 const [uploadNotice,setUploadNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
 const [failureNotice,setFailureNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
 const [duplicateWarning,setDuplicateWarning]=useState(()=>localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
 const [autoLock,setAutoLock]=useState(()=>localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
 const [soundVolume,setSoundVolume]=useState(()=>Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))||'55'))
 const saveSetting=(kind:string,value:string)=>{localStorage.setItem(keyFor(userEmail,kind),value);setMessage('Preference saved on this browser.')}
 const playSnap=()=>{if(!snapSound)return;try{const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext;if(!AudioContextClass)return;const ctx=new AudioContextClass();const now=ctx.currentTime;const gain=ctx.createGain();const osc=ctx.createOscillator();osc.type='triangle';osc.frequency.setValueAtTime(1450,now);osc.frequency.exponentialRampToValueAtTime(520,now+0.055);gain.gain.setValueAtTime(Math.max(.001,soundVolume/100*.16),now);gain.gain.exponentialRampToValueAtTime(.001,now+0.085);osc.connect(gain);gain.connect(ctx.destination);osc.start(now);osc.stop(now+.09);osc.onended=()=>void ctx.close()}catch{}}
 const pinStorageKey=`docvault:hidden-pin:${userEmail}`
 const pinLengthStorageKey=`docvault:hidden-pin-length:${userEmail}`
 const storedPin=localStorage.getItem(pinStorageKey)
 const activePinLength=(Number(localStorage.getItem(pinLengthStorageKey))===4?4:6) as 4|6
 async function submitVaultPin(){
  setVaultPinError('')
  const requiredLength=storedPin?activePinLength:newPinLength
  const currentValue=activePinTarget==='confirm'?vaultPinConfirm:vaultPin
  if(currentValue.length!==requiredLength){setVaultPinError(`Enter all ${requiredLength} PIN digits.`);return}
  if(!storedPin&&activePinTarget==='primary'){setActivePinTarget('confirm');setVaultPinConfirm('');return}
  setVaultPinBusy(true)
  try{
   if(!storedPin){if(vaultPin!==vaultPinConfirm){setVaultPinError('The PIN entries do not match. Please enter the confirmation again.');setVaultPinConfirm('');setActivePinTarget('confirm');return}localStorage.setItem(pinStorageKey,await hashPin(vaultPin));localStorage.setItem(pinLengthStorageKey,String(requiredLength));setVaultUnlocked(true);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}
   else if(await hashPin(vaultPin)===storedPin){setVaultUnlocked(true);setVaultPin('')}
   else setVaultPinError('Incorrect PIN. Please try again.')
  }catch{setVaultPinError('Could not securely verify the PIN in this browser.')}finally{setVaultPinBusy(false)}
 }
 useEffect(()=>{setVaultUnlocked(false);setVaultPin('');setVaultPinConfirm('');setVaultPinError('')},[userEmail,page])
 useEffect(()=>{if(page==='settings'){setSettingsLock(localStorage.getItem(settingsLockKey)==='true');setSnapSound(localStorage.getItem(settingsSoundKey)!=='false');setSettingsUnlocked(localStorage.getItem(settingsLockKey)!=='true')}else setSettingsUnlocked(false)},[userEmail,page])
 useEffect(()=>{
  if(page!=='settings'||!settingsLock||settingsUnlocked){setSnapListenStatus('idle');setSnapDetected(false);return}
  let cancelled=false
  let audioContext:AudioContext|null=null
  let animationFrame=0
  let stream:MediaStream|null=null
  let previousRms=0
  let lastDetection=0
  const stop=()=>{cancelAnimationFrame(animationFrame);stream?.getTracks().forEach(track=>track.stop());if(audioContext&&audioContext.state!=='closed')void audioContext.close();if(snapStreamRef.current===stream)snapStreamRef.current=null}
  const start=async()=>{
   if(!navigator.mediaDevices?.getUserMedia){setSnapListenStatus('error');return}
   setSnapListenStatus('requesting')
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
    if(cancelled){stream.getTracks().forEach(track=>track.stop());return}
    snapStreamRef.current=stream
    const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext
    if(!AudioContextClass)throw new Error('Audio detection is not supported in this browser.')
    audioContext=new AudioContextClass()
    if(audioContext.state==='suspended')await audioContext.resume()
    const source=audioContext.createMediaStreamSource(stream)
    const analyser=audioContext.createAnalyser()
    // Short analysis windows help distinguish a sharp finger-snap transient from speech.
    analyser.fftSize=1024
    analyser.smoothingTimeConstant=0.04
    source.connect(analyser)
    const timeData=new Float32Array(analyser.fftSize)
    const frequencyData=new Uint8Array(analyser.frequencyBinCount)
    setSnapListenStatus('listening')
    const detect=()=>{
     if(cancelled||!audioContext)return
     analyser.getFloatTimeDomainData(timeData)
     analyser.getByteFrequencyData(frequencyData)
     let sum=0,peak=0
     for(let i=0;i<timeData.length;i++){const value=Math.abs(timeData[i]);sum+=value*value;if(value>peak)peak=value}
     const rms=Math.sqrt(sum/timeData.length)
     let low=0,mid=0,high=0,total=0
     for(let i=1;i<frequencyData.length;i++){
      const value=frequencyData[i];total+=value
      const hz=i*audioContext.sampleRate/analyser.fftSize
      if(hz<1400)low+=value
      else if(hz<3000)mid+=value
      else if(hz<9000)high+=value
     }
     const highRatio=total?high/total:0
     const lowRatio=total?low/total:1
     const crestFactor=rms?peak/rms:0
     const now=performance.now()
     // Use a more microphone-tolerant snap heuristic: a short transient peak,
     // elevated high-frequency energy, and a fast rise above the adaptive noise floor.
     // Browser microphones vary widely, so avoid overly strict fixed thresholds.
     const sharpSnap=peak>.10&&rms>.012&&rms>Math.max(.012,previousRms*1.55)&&highRatio>.34&&high>mid*.40&&lowRatio<.48&&crestFactor>2.35
     if(sharpSnap&&now-lastDetection>1400){
      lastDetection=now
      setSnapDetected(true)
      playSnap()
      setTimeout(()=>{if(!cancelled){setSettingsUnlocked(true);setMessage('Finger snap detected. Settings unlocked.')}},650)
      return
     }
     previousRms=previousRms*.82+rms*.18
     animationFrame=requestAnimationFrame(detect)
    }
    animationFrame=requestAnimationFrame(detect)
   }catch(error){
    if(cancelled)return
    const name=(error as DOMException)?.name
    setSnapListenStatus(name==='NotAllowedError'||name==='PermissionDeniedError'?'denied':'error')
   }
  }
  void start()
  return()=>{cancelled=true;stop()}
 },[page,settingsLock,settingsUnlocked])
 useEffect(()=>{applyAppearance({...readAppearance(),theme,accent,density,customAccent,fontSize,corners,sidebar})},[theme,accent,density,customAccent,fontSize,corners,sidebar])
 useEffect(()=>{if(page!=='settings'||!settingsLock||!settingsUnlocked||autoLock==='0')return;const timeoutMs=Number(autoLock)*60_000;let timer:number;const lock=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>setSettingsUnlocked(false),timeoutMs)};const events=['pointerdown','keydown','touchstart','mousemove'];events.forEach(event=>window.addEventListener(event,lock,{passive:true}));lock();return()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,lock))}},[page,settingsLock,settingsUnlocked,autoLock])
 useEffect(()=>{if(page==='hidden'&&!storedPin&&activePinTarget==='primary'&&vaultPin.length===newPinLength){setActivePinTarget('confirm')}},[page,storedPin,activePinTarget,vaultPin,newPinLength])
 useEffect(()=>{
  if(page!=='hidden'||vaultUnlocked)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.ctrlKey||event.altKey||event.metaKey)return
   const target=event.target as HTMLElement|null
   if(target&&(['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return
   const isConfirm=!storedPin&&activePinTarget==='confirm'
   const current=isConfirm?vaultPinConfirm:vaultPin
   const setter=isConfirm?setVaultPinConfirm:setVaultPin
   const limit=storedPin?activePinLength:newPinLength
   if(/^\d$/.test(event.key)){event.preventDefault();if(current.length<limit)setter(current+event.key)}
   else if(event.key==='Backspace'){event.preventDefault();setter(current.slice(0,-1))}
   else if(event.key==='Escape'){event.preventDefault();setter('')}
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 },[page,vaultUnlocked,activePinTarget,vaultPin,vaultPinConfirm,storedPin,activePinLength,newPinLength])
 const mode:DriveListMode=page==='shared'?'shared':page==='trash'?'trash':'recent'
 const load=useCallback(async()=>{const requestId=++loadRequestRef.current;setLoading(true);setError('');setMessage('');try{let token:string|undefined;const all:DriveFile[]=[];const seen=new Set<string>();do{const result=await listDriveFiles(token,undefined,query.trim()||undefined,true,mode);if(requestId!==loadRequestRef.current)return;for(const f of result.files){if(f.id&&!seen.has(f.id)){seen.add(f.id);all.push(f)}}token=result.nextPageToken}while(token);if(requestId!==loadRequestRef.current)return;all.sort((a,b)=>sortBy==='name'?a.name.localeCompare(b.name):new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime());setFiles(all)}catch(e){if(requestId!==loadRequestRef.current)return;const m=e instanceof Error?e.message:'Could not load this section.';setError(m)}finally{if(requestId===loadRequestRef.current)setLoading(false)}},[mode,query,sortBy])
 useEffect(()=>{const base=readAppearance();const get=(key:string)=>localStorage.getItem(keyFor(userEmail,`appearance-${key}`));setTheme((get('theme')||localStorage.getItem(keyFor(userEmail,'theme'))||base.theme) as AppearancePreferences['theme']);setAccent((get('accent')||localStorage.getItem(keyFor(userEmail,'accent'))||base.accent) as AppearancePreferences['accent']);setCustomAccent(get('customAccent')||base.customAccent);setDensity((get('density')||localStorage.getItem(keyFor(userEmail,'density'))||base.density) as AppearancePreferences['density']);setFontSize((get('fontSize')||base.fontSize) as AppearancePreferences['fontSize']);setCorners((get('corners')||base.corners) as AppearancePreferences['corners']);setSidebar((get('sidebar')||base.sidebar) as AppearancePreferences['sidebar'])},[userEmail])
 useEffect(()=>{if(page!=='settings')void load()},[load,page])
 useEffect(()=>{
  setFavorites(readIds(userEmail,'favorites'))
  setPinned(readIds(userEmail,'pinned'))
  setHidden(readIds(userEmail,'hidden'))
  setView((localStorage.getItem(keyFor(userEmail,'view'))||'grid') as 'grid'|'list')
  setSortBy(localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
  setUploadNotice(localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
  setFailureNotice(localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
  setDuplicateWarning(localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
  setAutoLock(localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
  const savedVolume=Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))??'55')
  setSoundVolume(Number.isFinite(savedVolume)?Math.min(100,Math.max(0,savedVolume)):55)
 },[userEmail])
 useEffect(()=>{setSelected([])},[page,query,files])
 const ids=page==='favorites'?favorites:page==='pinned'?pinned:page==='hidden'?hidden:[]
 const visible=useMemo(()=>{let list=page==='favorites'||page==='pinned'||page==='hidden'?files.filter(f=>ids.includes(f.id)):files;if(page==='recent')list=list.filter(f=>!hidden.includes(f.id));list=list.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));if(page==='favorites'||page==='pinned'){list=[...list].sort((a,b)=>ids.indexOf(b.id)-ids.indexOf(a.id))}if(page==='shared'){if(sharedTypeFilter!=='all')list=list.filter(f=>sharedTypeFilter==='folders'?f.mimeType===folderMime:sharedTypeFilter==='images'?f.mimeType.startsWith('image/'):sharedTypeFilter==='videos'?f.mimeType.startsWith('video/'):sharedTypeFilter==='pdfs'?f.mimeType==='application/pdf':f.mimeType!==folderMime);if(sharedRoleFilter!=='all')list=list.filter(f=>(f.permissions||[]).some(p=>p.role===sharedRoleFilter));list=[...list].sort((a,b)=>sharedSort==='name'?a.name.localeCompare(b.name):sharedSort==='size'?Number(b.size||0)-Number(a.size||0):sharedSort==='modified'?new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime():Date.parse(String(b.sharedWithMeTime||b.modifiedTime||''))-Date.parse(String(a.sharedWithMeTime||a.modifiedTime||'')))}return list},[files,page,ids,query,hidden,sharedTypeFilter,sharedRoleFilter,sharedSort])
 const toggle=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden;const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id];writeIds(userEmail,kind,next);if(kind==='favorites')setFavorites(next);if(kind==='pinned')setPinned(next);if(kind==='hidden')setHidden(next);setMessage(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)}
 async function trashAction(file:DriveFile,action:'restore'|'delete'){if(action==='delete'&&!window.confirm(`Permanently delete “${file.name}”? This cannot be undone.`))return;setBusy(file.id);setError('');try{await performDriveAction(action,file.id);setFiles(current=>current.filter(f=>f.id!==file.id));setMessage(action==='restore'?`Restored “${file.name}”.`:`Permanently deleted “${file.name}”.`)}catch(e){setError(e instanceof Error?e.message:'The action failed.')}finally{setBusy('')}}

 const selectedFiles=visible.filter(file=>selected.includes(file.id))
 const toggleSelected=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
 const bulkLabel=(kind:'favorites'|'pinned'|'hidden')=>{
  const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden
  const add=selectedFiles.filter(file=>!current.includes(file.id)).map(file=>file.id)
  const remove=selectedFiles.filter(file=>current.includes(file.id)).map(file=>file.id)
  const next=[...current.filter(id=>!remove.includes(id)),...add]
  writeIds(userEmail,kind,next)
  if(kind==='favorites')setFavorites(next);else if(kind==='pinned')setPinned(next);else setHidden(next)
  setMessage(`${selectedFiles.length} item(s) updated in ${kind}.`)
  setSelected([])
 }
 const runBulk=async(action:'download'|'favorite'|'pin'|'hide'|'trash'|'move')=>{
  if(!selectedFiles.length)return
  if(action==='favorite'||action==='pin'||action==='hide'){bulkLabel(action==='favorite'?'favorites':action==='pin'?'pinned':'hidden');return}
  if(action==='download'){selectedFiles.forEach(file=>openFile(file));setMessage(`Opened ${selectedFiles.length} item(s) in Google Drive for download.`);setSelected([]);return}
  if(action==='trash'){
   if(!window.confirm(`Move ${selectedFiles.length} selected item(s) to Trash?`))return
   setBulkBusy(true)
   try{for(const file of selectedFiles)await performDriveAction('trash',file.id);setFiles(current=>current.filter(file=>!selected.includes(file.id)));setMessage(`${selectedFiles.length} item(s) moved to Trash.`);setSelected([])}
   catch(e){setError(e instanceof Error?e.message:'Some items could not be moved to Trash.')}
   finally{setBulkBusy(false)}
   return
  }
  const destinationFolderId=window.prompt('Enter the destination Google Drive folder ID:')
  if(!destinationFolderId)return
  setBulkBusy(true)
  try{for(const file of selectedFiles)await performDriveAction('move',file.id,{destinationFolderId});setMessage(`${selectedFiles.length} item(s) moved.`);setSelected([]);await load()}
  catch(e){setError(e instanceof Error?e.message:'Some items could not be moved.')}
  finally{setBulkBusy(false)}
 }

 function renderPinPad(value:string,setValue:(value:string)=>void,label:string,length:4|6){
  const targetKey=label==='CONFIRM PIN'?'confirm':'primary'
  const inputId=`vault-pin-input-${label.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`
  return <div className="vault-keypad-group">
   <span className="vault-keypad-label">{label}</span>
   <div className="vault-pin-slots" onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}}>
    {Array.from({length},(_,i)=><button type="button" key={i} className={`vault-pin-slot ${i<value.length?'filled':''} ${i===value.length?'current':''}`} onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}} aria-label={`PIN digit ${i+1}`}>{i<value.length?'•':''}</button>)}
   </div>
   <input id={inputId} className="vault-pin-keyboard-input" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={value} maxLength={length} aria-label={label} onFocus={()=>setActivePinTarget(targetKey)} onChange={e=>setValue(e.target.value.replace(/\D/g,'').slice(0,length))}/>
   <div className="vault-keypad">
    {['1','2','3','4','5','6','7','8','9','clear','0','back'].map(key=><button type="button" key={key} className={key==='clear'||key==='back'?'utility':''} onClick={()=>setValue(key==='clear'?'':key==='back'?value.slice(0,-1):value.length<length?value+key:value)}>{key==='clear'?'Clear':key==='back'?'⌫':key}</button>)}
   </div>
  </div>
 }

 const info=pageInfo[page],Icon=info.icon
 if(page==='hidden'&&!vaultUnlocked)return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">PRIVATE WORKSPACE</p><h1><LockKeyhole size={25}/> Hidden Vault</h1><p>{storedPin?'Enter your PIN to unlock hidden items.':'Create a PIN to protect your Hidden Vault.'}</p></div></div><div className="library-settings-card vault-pin-card"><div className="vault-lock-mark"><ShieldCheck size={30}/></div><h2>{storedPin?'Unlock Hidden Vault':'Set your Hidden Vault PIN'}</h2><p>Your PIN is stored as a one-way hash in this browser. It is an app access lock, not file encryption.</p><FaceUnlockButton email={userEmail} onSuccess={()=>setVaultUnlocked(true)}/>{!storedPin&&<div className="vault-pin-length-picker"><span>PIN length</span><button type="button" className={newPinLength===4?'active':''} onClick={()=>{setNewPinLength(4);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>4 digits</button><button type="button" className={newPinLength===6?'active':''} onClick={()=>{setNewPinLength(6);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>6 digits</button></div>}{renderPinPad(storedPin||activePinTarget==='primary'?vaultPin:vaultPinConfirm,storedPin||activePinTarget==='primary'?setVaultPin:setVaultPinConfirm,storedPin?'ENTER PIN':activePinTarget==='primary'?'CREATE PIN':'CONFIRM PIN',storedPin?activePinLength:newPinLength)}{vaultPinError&&<p className="library-message">{vaultPinError}</p>}<button className="library-primary vault-unlock-button" onClick={()=>void submitVaultPin()} disabled={vaultPinBusy}>{vaultPinBusy?'Please wait…':storedPin?'Unlock vault':activePinTarget==='primary'?'Continue to confirmation':'Confirm & create PIN'}</button></div></section>
 if(page==='settings'&&settingsLock&&!settingsUnlocked)return <section className="library-page settings-page settings-lock-screen"><div className={`settings-lock-card ${snapDetected?'snap-detected':''}`}><div className="settings-lock-topline"><span className="settings-lock-mark"><LockKeyhole size={25}/></span><span className="settings-lock-badge"><span/> PRIVATE AREA</span></div><span className="settings-kicker">DOC VAULT · SECURITY GATE</span><h1>Settings are locked</h1><p className="settings-lock-intro">To continue, make <strong>one sharp finger snap</strong> near your microphone.</p><div className={`snap-unlock-visual ${snapListenStatus==='listening'?'is-listening':''} ${snapDetected?'is-detected':''}`} aria-hidden="true"><div className="snap-visual-rings"><span/><span/><span/></div><div className="snap-visual-icon"><AudioLines size={32}/></div></div><div className="snap-instruction"><span className="snap-instruction-icon"><Mic size={16}/></span><span>{snapDetected?'SNAP RECOGNIZED':'MAKE ONE FINGER SNAP'}</span><span className="snap-live-dot"/></div><div className="snap-listen-status" role="status">{snapListenStatus==='requesting'?'Requesting microphone permission…':snapListenStatus==='listening'?'Microphone active · Waiting for a sharp finger snap':snapListenStatus==='denied'?'Microphone permission denied. Allow microphone access for localhost in your browser settings, then reopen Settings.':snapListenStatus==='error'?'Microphone unavailable. Check browser permissions and your input device, then reopen Settings.':'Preparing microphone…'}</div><div className="settings-lock-divider"/><small className="settings-lock-footnote">No clicking or button press is required. Voice and ordinary sounds are filtered; Settings opens when a snap-like sound is detected.</small></div></section>
 if(page==='settings')return <section className="library-page settings-page"><div className="library-heading"><div><p className="eyebrow">WORKSPACE CONTROL CENTER</p><h1><Settings size={25}/> Settings</h1><p>Personalize your Doc Vault experience and manage account security.</p></div><div className="settings-status-pill"><span/> All systems ready</div></div><div className="settings-layout"><div className="settings-main-column">
 <section className="settings-panel settings-profile-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">ACCOUNT</span><h2>Account & connection</h2><p>Your connected Google identity and Drive access.</p></div><span className="settings-icon"><ShieldCheck size={20}/></span></div><div className="settings-account-row"><div className="settings-account-avatar">{(userEmail[0]||'D').toUpperCase()}</div><div className="settings-account-copy"><strong>{userEmail.split('@')[0]||'Doc Vault user'}</strong><span>{userEmail}</span><small><i/> Google Drive connected</small></div><button className="library-secondary" onClick={onReconnect}>Reconnect Drive</button></div></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PERSONALIZATION</span><h2>Appearance & experience</h2><p>Make your workspace feel the way you like.</p></div><span className="settings-icon violet"><Files size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Default file view</strong><small>Choose how files open across your workspace.</small></span><select value={view} onChange={e=>{const v=e.target.value as 'grid'|'list';setView(v);saveSetting('view',v)}}><option value="grid">Grid view</option><option value="list">List view</option></select></label>
 <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose the workspace appearance. System follows your device preference.</small></span><select value={theme} onChange={e=>updateAppearance({theme:e.target.value as AppearancePreferences['theme']})}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
 <div className="settings-preference-row"><span><strong>Accent colour</strong><small>Personalize buttons, active navigation and highlights.</small></span><div className="dv-accent-picker">{[['violet','#7655d9','Violet'],['blue','#2878d0','Blue'],['indigo','#4f46e5','Indigo'],['emerald','#15966b','Emerald'],['rose','#df5278','Rose'],['orange','#d97706','Orange'],['teal','#0d9488','Teal']].map(([name,color,label])=><button type="button" key={name} title={label} aria-label={`${label} accent`} aria-pressed={accent===name} className={accent===name?'active':''} style={{'--swatch':color} as React.CSSProperties} onClick={()=>updateAppearance({accent:name as AppearancePreferences['accent']})}/>)}</div></div>
 <label className="settings-preference-row"><span><strong>Custom accent</strong><small>Choose any brand colour using the colour picker.</small></span><input aria-label="Custom accent colour" className="dv-colour-input" type="color" value={customAccent} onChange={e=>updateAppearance({accent:'custom',customAccent:e.target.value})}/></label>
 <label className="settings-preference-row"><span><strong>Interface density</strong><small>Adjust spacing in file lists and panels.</small></span><select value={density} onChange={e=>updateAppearance({density:e.target.value as AppearancePreferences['density']})}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
 <label className="settings-preference-row"><span><strong>Font size</strong><small>Adjust the overall interface text scale.</small></span><select value={fontSize} onChange={e=>updateAppearance({fontSize:e.target.value as AppearancePreferences['fontSize']})}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
 <label className="settings-preference-row"><span><strong>Corner style</strong><small>Choose the shape of cards and controls.</small></span><select value={corners} onChange={e=>updateAppearance({corners:e.target.value as AppearancePreferences['corners']})}><option value="rounded">Rounded</option><option value="sharp">Sharp</option></select></label>
 <label className="settings-preference-row"><span><strong>Sidebar</strong><small>Choose your preferred navigation width.</small></span><select value={sidebar} onChange={e=>updateAppearance({sidebar:e.target.value as AppearancePreferences['sidebar']})}><option value="expanded">Expanded</option><option value="collapsed">Collapsed</option></select></label>
 <div className="settings-preference-row"><span><strong>Reset appearance</strong><small>Restore the original Doc Vault appearance.</small></span><button type="button" className="library-secondary" onClick={()=>updateAppearance({theme:'light',accent:'violet',customAccent:'#7655d9',density:'comfortable',fontSize:'medium',corners:'rounded',sidebar:'expanded'})}>Reset to default</button></div>
 <label className="settings-preference-row"><span><strong>Default sorting</strong><small>Preferred file sorting order.</small></span><select value={sortBy} onChange={e=>{setSortBy(e.target.value);saveSetting('sort',e.target.value)}}><option value="modified">Last modified</option><option value="name">Name</option></select></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">UPLOAD EXPERIENCE</span><h2>Upload preferences</h2><p>Choose how Doc Vault responds to upload activity.</p></div><span className="settings-icon violet"><Cloud size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Upload completion notifications</strong><small>Show a notification when an upload finishes.</small></span><input type="checkbox" checked={uploadNotice} onChange={e=>{setUploadNotice(e.target.checked);saveSetting('upload-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Upload failure alerts</strong><small>Show an alert when an upload fails.</small></span><input type="checkbox" checked={failureNotice} onChange={e=>{setFailureNotice(e.target.checked);saveSetting('failure-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Duplicate file warning</strong><small>Preference for warning before uploading a possible duplicate.</small></span><input type="checkbox" checked={duplicateWarning} onChange={e=>{setDuplicateWarning(e.target.checked);saveSetting('duplicate-warning',String(e.target.checked))}}/></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">SECURITY CENTER</span><h2>Settings lock & sound</h2><p>Unlock Settings automatically when your microphone detects a finger snap.</p></div><span className="settings-icon green"><LockKeyhole size={20}/></span></div>
 <div className="settings-preference-row"><span><strong>Require finger-snap unlock</strong><small>When enabled, Settings listens for a real finger snap each time you open it. Microphone access is required.</small></span><input type="checkbox" checked={settingsLock} onChange={e=>{const enabled=e.target.checked;setSettingsLock(enabled);localStorage.setItem(settingsLockKey,String(enabled));setSettingsUnlocked(true);setMessage(enabled?'Settings lock enabled. It will be required the next time you open Settings.':'Settings lock disabled.')}}/></div>
 <div className="settings-preference-row"><span><strong>Finger-snap confirmation sound</strong><small>Play a short sound effect after the microphone detects your snap.</small></span><input type="checkbox" checked={snapSound} onChange={e=>{setSnapSound(e.target.checked);localStorage.setItem(settingsSoundKey,String(e.target.checked));setMessage('Unlock sound preference saved.')}}/></div>
 <label className="settings-preference-row"><span><strong>Snap volume</strong><small>Adjust the unlock sound volume.</small></span><input aria-label="Snap volume" type="range" min="0" max="100" value={soundVolume} onChange={e=>{const v=Number(e.target.value);setSoundVolume(v);localStorage.setItem(keyFor(userEmail,'sound-volume'),String(v))}} onMouseUp={playSnap} onTouchEnd={playSnap}/></label>
 <label className="settings-preference-row"><span><strong>Auto-lock preference</strong><small>Automatically require finger-snap verification again after inactivity while Settings is open.</small></span><select value={autoLock} onChange={e=>{setAutoLock(e.target.value);saveSetting('auto-lock',e.target.value)}}><option value="0">Never</option><option value="1">1 minute</option><option value="5">5 minutes</option><option value="15">15 minutes</option></select></label>
 <div className="settings-preference-row"><span><strong>Hidden Vault PIN</strong><small>{localStorage.getItem(pinStorageKey)?'A PIN is configured for this browser. Verify your face to reset it.':'No PIN has been configured yet.'}</small></span><FaceUnlockButton email={userEmail} onSuccess={()=>{playSnap();localStorage.removeItem(pinStorageKey);localStorage.removeItem(pinLengthStorageKey);setVaultPin('');setVaultPinConfirm('');setNewPinLength(4);setActivePinTarget('primary');setVaultPinError('');setMessage('Face verified. Your old PIN has been reset. Open Hidden Vault to create a new PIN.')}}/></div>
 <div className="settings-preference-row"><span><strong>Biometric profile</strong><small>Manage the face profile registered on this browser and device.</small></span></div><FaceSettings email={userEmail}/></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PRIVACY</span><h2>Local data controls</h2><p>Manage organization labels stored in this browser.</p></div><span className="settings-icon green"><ShieldCheck size={20}/></span></div><div className="settings-preference-row"><span><strong>Clear local organization labels</strong><small>Remove Favorites, Pinned and Hidden Vault labels for this account on this browser.</small></span><button className="library-danger" onClick={()=>{if(!window.confirm('Clear all Favorites, Pinned and Hidden Vault labels for this account on this browser?'))return;['favorites','pinned','hidden'].forEach(k=>localStorage.removeItem(keyFor(userEmail,k)));setFavorites([]);setPinned([]);setHidden([]);setMessage('Local organization labels cleared.')}}>Clear labels</button></div></section>
 </div><aside className="settings-side-column"><section className="settings-side-card settings-help-card"><span className="settings-side-icon"><Cloud size={20}/></span><h3>Doc Vault workspace</h3><p>Your files remain in Google Drive. Doc Vault manages the workspace experience and local organization preferences.</p><div className="settings-mini-stat"><span>Connection</span><strong>Connected</strong></div><div className="settings-mini-stat"><span>Preferences</span><strong>Saved locally</strong></div></section><section className="settings-side-card"><h3>Security status</h3><p>{settingsLock?'Settings access is protected by microphone-based finger-snap detection.':'Settings access lock is currently disabled.'}</p><div className="settings-mini-stat"><span>Unlock sound</span><strong>{snapSound?'Finger snap on':'Muted'}</strong></div><div className="settings-mini-stat"><span>Vault PIN</span><strong>{localStorage.getItem(pinStorageKey)?'Configured':'Not configured'}</strong></div></section><section className="settings-side-card"><h3>Storage & account</h3><p>Google Drive remains the source of truth for file storage. Storage totals should be read from Drive metadata rather than estimated in this browser.</p><button className="library-secondary" onClick={onReconnect}>Reconnect Google Drive</button></section></aside></div>{message&&<div className="settings-feedback" role="status">{message}</div>}</section>
 return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1><Icon size={25}/> {info.title}</h1><p>{info.subtitle}</p></div><div className="library-heading-actions">{page==='hidden'&&<button className="library-secondary" onClick={()=>setVaultUnlocked(false)}><LockKeyhole size={15}/> Lock vault</button>}<button className="library-secondary" onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div>
 <div className="library-toolbar"><label><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${info.title.toLowerCase()}…`}/></label><div><button className={view==='grid'?'active':''} onClick={()=>setView('grid')}>Grid</button><button className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div></div>
 {page==='shared'&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:12,margin:'16px 0'}}><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared items</span><strong>{files.length}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared by</span><strong>{new Set(files.map(f=>f.sharingUser?.emailAddress||f.owners?.[0]?.emailAddress).filter(Boolean)).size}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Folders</span><strong>{files.filter(f=>f.mimeType===folderMime).length}</strong></div></div><div style={{display:'flex',flexWrap:'wrap',gap:10,margin:'0 0 16px'}}><select aria-label="Filter shared files by type" value={sharedTypeFilter} onChange={e=>setSharedTypeFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All file types</option><option value="folders">Folders</option><option value="images">Images</option><option value="videos">Videos</option><option value="pdfs">PDFs</option><option value="files">Other files</option></select><select aria-label="Filter shared files by permission" value={sharedRoleFilter} onChange={e=>setSharedRoleFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All permissions</option><option value="reader">Viewer</option><option value="commenter">Commenter</option><option value="writer">Editor</option><option value="owner">Owner</option></select><select aria-label="Sort shared files" value={sharedSort} onChange={e=>setSharedSort(e.target.value as typeof sharedSort)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="shared">Sort: Recently shared</option><option value="modified">Recently modified</option><option value="name">Name</option><option value="size">Largest first</option></select></div></>}
 {visible.length>0&&page!=='trash'&&<div className="bulk-selection-row">
 <label className="bulk-select-all"><input type="checkbox" checked={visible.length>0&&visible.every(file=>selected.includes(file.id))} onChange={e=>setSelected(e.target.checked?visible.map(file=>file.id):[])} /> Select all</label>
 {selected.length>0&&<div className="bulk-action-toolbar"><strong>{selected.length} selected</strong>
 <button onClick={()=>void runBulk('download')} disabled={bulkBusy}>Open / Download</button>{page!=='shared'&&<button onClick={()=>void runBulk('move')} disabled={bulkBusy}>Move</button>}<button onClick={()=>void runBulk('favorite')} disabled={bulkBusy}>Favourite</button><button onClick={()=>void runBulk('pin')} disabled={bulkBusy}>Pin</button><button onClick={()=>void runBulk('hide')} disabled={bulkBusy}>Hide</button>{page!=='shared'&&<button className="bulk-delete" onClick={()=>void runBulk('trash')} disabled={bulkBusy}>Delete</button>}<button className="bulk-clear" onClick={()=>setSelected([])}>Clear</button></div>}</div>}
 {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span>{/sign in again|denied|permission/i.test(error)&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}{message&&<div className="drive-feedback success">{message}</div>}
 {loading?<div className="drive-state">Loading {info.title.toLowerCase()}…</div>:visible.length===0?<div className="drive-state empty"><Icon size={26}/><strong>{page==='favorites'?'No favorites yet':page==='pinned'?'Nothing pinned':page==='hidden'?'Your Hidden Vault is empty':page==='trash'?'Trash is empty':page==='shared'?'No items shared with you':'No recent items found'}</strong><span>{page==='favorites'||page==='pinned'||page==='hidden'?'Open My files and use the item menu to organize files.':'Try refreshing or changing your search.'}</span></div>:<div className={view==='grid'?'library-grid':'library-list'}>{visible.map(file=><article className={`library-item ${selected.includes(file.id)?"is-selected":""}`} key={file.id}><label className="bulk-item-check" aria-label={`Select ${file.name}`}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggleSelected(file.id)}/></label><div className="library-item-icon"><FileTypeIcon file={file}/></div><div className="library-item-main"><strong title={file.name}>{file.name}{page==='favorites'&&<Heart size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#dc6488'}}/>}{page==='pinned'&&<Pin size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#7650d8'}}/>}</strong><small>{file.mimeType===folderMime?'Folder':file.mimeType} · {niceDate(file.modifiedTime)}{page==='shared'?` · Shared ${niceDate(file.sharedWithMeTime||file.modifiedTime)}`:''}</small>{page==='shared'&&<small style={{display:'block',marginTop:4,color:'#64748b'}}>From: {file.sharingUser?.displayName||file.owners?.[0]?.displayName||file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress||'Owner details unavailable'}{(file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress)?` (${file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress})`:''} · Access: {({reader:'Viewer',commenter:'Commenter',writer:'Editor',owner:'Owner'} as Record<string,string>)[file.permissions?.[0]?.role||'']||'Not provided by Google'}</small>}</div><div className="library-item-actions">{page==='trash'?<><button title="Restore" onClick={()=>void trashAction(file,'restore')} disabled={busy===file.id}><RotateCcw size={16}/></button><button title="Permanently delete" onClick={()=>void trashAction(file,'delete')} disabled={busy===file.id}><XCircle size={16}/></button></>:<><button title="Open in Drive" onClick={()=>openFile(file)}><ExternalLink size={16}/></button><button title={favorites.includes(file.id)?'Remove favorite':'Add favorite'} onClick={()=>toggle('favorites',file)}><Heart size={16} fill={favorites.includes(file.id)?'currentColor':'none'}/></button><button title={pinned.includes(file.id)?'Unpin':'Pin'} onClick={()=>toggle('pinned',file)}><Pin size={16}/></button><button title={hidden.includes(file.id)?'Unhide':'Hide'} onClick={()=>toggle('hidden',file)}>{hidden.includes(file.id)?<Eye size={16}/>:<EyeOff size={16}/>}</button></>}</div></article>)}</div>}</section>
}
))localStorage.setItem(pinStorageKey,await hashPin(vaultPin));setVaultUnlocked(true);setVaultPin('')}
   else setVaultPinError('Incorrect PIN. Please try again.')
  }catch{setVaultPinError('Could not securely verify the PIN in this browser.')}finally{setVaultPinBusy(false)}
 }
 useEffect(()=>{setVaultUnlocked(false);setVaultPin('');setVaultPinConfirm('');setVaultPinError('')},[userEmail,page])
 useEffect(()=>{if(page==='settings'){setSettingsLock(localStorage.getItem(settingsLockKey)==='true');setSnapSound(localStorage.getItem(settingsSoundKey)!=='false');setSettingsUnlocked(localStorage.getItem(settingsLockKey)!=='true')}else setSettingsUnlocked(false)},[userEmail,page])
 useEffect(()=>{
  if(page!=='settings'||!settingsLock||settingsUnlocked){setSnapListenStatus('idle');setSnapDetected(false);return}
  let cancelled=false
  let audioContext:AudioContext|null=null
  let animationFrame=0
  let stream:MediaStream|null=null
  let previousRms=0
  let lastDetection=0
  const stop=()=>{cancelAnimationFrame(animationFrame);stream?.getTracks().forEach(track=>track.stop());if(audioContext&&audioContext.state!=='closed')void audioContext.close();if(snapStreamRef.current===stream)snapStreamRef.current=null}
  const start=async()=>{
   if(!navigator.mediaDevices?.getUserMedia){setSnapListenStatus('error');return}
   setSnapListenStatus('requesting')
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
    if(cancelled){stream.getTracks().forEach(track=>track.stop());return}
    snapStreamRef.current=stream
    const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext
    if(!AudioContextClass)throw new Error('Audio detection is not supported in this browser.')
    audioContext=new AudioContextClass()
    if(audioContext.state==='suspended')await audioContext.resume()
    const source=audioContext.createMediaStreamSource(stream)
    const analyser=audioContext.createAnalyser()
    // Short analysis windows help distinguish a sharp finger-snap transient from speech.
    analyser.fftSize=1024
    analyser.smoothingTimeConstant=0.04
    source.connect(analyser)
    const timeData=new Float32Array(analyser.fftSize)
    const frequencyData=new Uint8Array(analyser.frequencyBinCount)
    setSnapListenStatus('listening')
    const detect=()=>{
     if(cancelled||!audioContext)return
     analyser.getFloatTimeDomainData(timeData)
     analyser.getByteFrequencyData(frequencyData)
     let sum=0,peak=0
     for(let i=0;i<timeData.length;i++){const value=Math.abs(timeData[i]);sum+=value*value;if(value>peak)peak=value}
     const rms=Math.sqrt(sum/timeData.length)
     let low=0,mid=0,high=0,total=0
     for(let i=1;i<frequencyData.length;i++){
      const value=frequencyData[i];total+=value
      const hz=i*audioContext.sampleRate/analyser.fftSize
      if(hz<1400)low+=value
      else if(hz<3000)mid+=value
      else if(hz<9000)high+=value
     }
     const highRatio=total?high/total:0
     const lowRatio=total?low/total:1
     const crestFactor=rms?peak/rms:0
     const now=performance.now()
     // Use a more microphone-tolerant snap heuristic: a short transient peak,
     // elevated high-frequency energy, and a fast rise above the adaptive noise floor.
     // Browser microphones vary widely, so avoid overly strict fixed thresholds.
     const sharpSnap=peak>.10&&rms>.012&&rms>Math.max(.012,previousRms*1.55)&&highRatio>.34&&high>mid*.40&&lowRatio<.48&&crestFactor>2.35
     if(sharpSnap&&now-lastDetection>1400){
      lastDetection=now
      setSnapDetected(true)
      playSnap()
      setTimeout(()=>{if(!cancelled){setSettingsUnlocked(true);setMessage('Finger snap detected. Settings unlocked.')}},650)
      return
     }
     previousRms=previousRms*.82+rms*.18
     animationFrame=requestAnimationFrame(detect)
    }
    animationFrame=requestAnimationFrame(detect)
   }catch(error){
    if(cancelled)return
    const name=(error as DOMException)?.name
    setSnapListenStatus(name==='NotAllowedError'||name==='PermissionDeniedError'?'denied':'error')
   }
  }
  void start()
  return()=>{cancelled=true;stop()}
 },[page,settingsLock,settingsUnlocked])
 useEffect(()=>{applyAppearance({...readAppearance(),theme,accent,density,customAccent,fontSize,corners,sidebar})},[theme,accent,density,customAccent,fontSize,corners,sidebar])
 useEffect(()=>{if(page!=='settings'||!settingsLock||!settingsUnlocked||autoLock==='0')return;const timeoutMs=Number(autoLock)*60_000;let timer:number;const lock=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>setSettingsUnlocked(false),timeoutMs)};const events=['pointerdown','keydown','touchstart','mousemove'];events.forEach(event=>window.addEventListener(event,lock,{passive:true}));lock();return()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,lock))}},[page,settingsLock,settingsUnlocked,autoLock])
 useEffect(()=>{if(page==='hidden'&&!storedPin&&activePinTarget==='primary'&&vaultPin.length===newPinLength){setActivePinTarget('confirm')}},[page,storedPin,activePinTarget,vaultPin,newPinLength])
 useEffect(()=>{
  if(page!=='hidden'||vaultUnlocked)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.ctrlKey||event.altKey||event.metaKey)return
   const target=event.target as HTMLElement|null
   if(target&&(['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return
   const isConfirm=!storedPin&&activePinTarget==='confirm'
   const current=isConfirm?vaultPinConfirm:vaultPin
   const setter=isConfirm?setVaultPinConfirm:setVaultPin
   const limit=storedPin?activePinLength:newPinLength
   if(/^\d$/.test(event.key)){event.preventDefault();if(current.length<limit)setter(current+event.key)}
   else if(event.key==='Backspace'){event.preventDefault();setter(current.slice(0,-1))}
   else if(event.key==='Escape'){event.preventDefault();setter('')}
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 },[page,vaultUnlocked,activePinTarget,vaultPin,vaultPinConfirm,storedPin,activePinLength,newPinLength])
 const mode:DriveListMode=page==='shared'?'shared':page==='trash'?'trash':'recent'
 const load=useCallback(async()=>{const requestId=++loadRequestRef.current;setLoading(true);setError('');setMessage('');try{let token:string|undefined;const all:DriveFile[]=[];const seen=new Set<string>();do{const result=await listDriveFiles(token,undefined,query.trim()||undefined,true,mode);if(requestId!==loadRequestRef.current)return;for(const f of result.files){if(f.id&&!seen.has(f.id)){seen.add(f.id);all.push(f)}}token=result.nextPageToken}while(token);if(requestId!==loadRequestRef.current)return;all.sort((a,b)=>sortBy==='name'?a.name.localeCompare(b.name):new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime());setFiles(all)}catch(e){if(requestId!==loadRequestRef.current)return;const m=e instanceof Error?e.message:'Could not load this section.';setError(m)}finally{if(requestId===loadRequestRef.current)setLoading(false)}},[mode,query,sortBy])
 useEffect(()=>{const base=readAppearance();const get=(key:string)=>localStorage.getItem(keyFor(userEmail,`appearance-${key}`));setTheme((get('theme')||localStorage.getItem(keyFor(userEmail,'theme'))||base.theme) as AppearancePreferences['theme']);setAccent((get('accent')||localStorage.getItem(keyFor(userEmail,'accent'))||base.accent) as AppearancePreferences['accent']);setCustomAccent(get('customAccent')||base.customAccent);setDensity((get('density')||localStorage.getItem(keyFor(userEmail,'density'))||base.density) as AppearancePreferences['density']);setFontSize((get('fontSize')||base.fontSize) as AppearancePreferences['fontSize']);setCorners((get('corners')||base.corners) as AppearancePreferences['corners']);setSidebar((get('sidebar')||base.sidebar) as AppearancePreferences['sidebar'])},[userEmail])
 useEffect(()=>{if(page!=='settings')void load()},[load,page])
 useEffect(()=>{
  setFavorites(readIds(userEmail,'favorites'))
  setPinned(readIds(userEmail,'pinned'))
  setHidden(readIds(userEmail,'hidden'))
  setView((localStorage.getItem(keyFor(userEmail,'view'))||'grid') as 'grid'|'list')
  setSortBy(localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
  setUploadNotice(localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
  setFailureNotice(localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
  setDuplicateWarning(localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
  setAutoLock(localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
  const savedVolume=Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))??'55')
  setSoundVolume(Number.isFinite(savedVolume)?Math.min(100,Math.max(0,savedVolume)):55)
 },[userEmail])
 useEffect(()=>{setSelected([])},[page,query,files])
 const ids=page==='favorites'?favorites:page==='pinned'?pinned:page==='hidden'?hidden:[]
 const visible=useMemo(()=>{let list=page==='favorites'||page==='pinned'||page==='hidden'?files.filter(f=>ids.includes(f.id)):files;if(page==='recent')list=list.filter(f=>!hidden.includes(f.id));list=list.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));if(page==='favorites'||page==='pinned'){list=[...list].sort((a,b)=>ids.indexOf(b.id)-ids.indexOf(a.id))}if(page==='shared'){if(sharedTypeFilter!=='all')list=list.filter(f=>sharedTypeFilter==='folders'?f.mimeType===folderMime:sharedTypeFilter==='images'?f.mimeType.startsWith('image/'):sharedTypeFilter==='videos'?f.mimeType.startsWith('video/'):sharedTypeFilter==='pdfs'?f.mimeType==='application/pdf':f.mimeType!==folderMime);if(sharedRoleFilter!=='all')list=list.filter(f=>(f.permissions||[]).some(p=>p.role===sharedRoleFilter));list=[...list].sort((a,b)=>sharedSort==='name'?a.name.localeCompare(b.name):sharedSort==='size'?Number(b.size||0)-Number(a.size||0):sharedSort==='modified'?new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime():Date.parse(String(b.sharedWithMeTime||b.modifiedTime||''))-Date.parse(String(a.sharedWithMeTime||a.modifiedTime||'')))}return list},[files,page,ids,query,hidden,sharedTypeFilter,sharedRoleFilter,sharedSort])
 const toggle=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden;const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id];writeIds(userEmail,kind,next);if(kind==='favorites')setFavorites(next);if(kind==='pinned')setPinned(next);if(kind==='hidden')setHidden(next);setMessage(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)}
 async function trashAction(file:DriveFile,action:'restore'|'delete'){if(action==='delete'&&!window.confirm(`Permanently delete “${file.name}”? This cannot be undone.`))return;setBusy(file.id);setError('');try{await performDriveAction(action,file.id);setFiles(current=>current.filter(f=>f.id!==file.id));setMessage(action==='restore'?`Restored “${file.name}”.`:`Permanently deleted “${file.name}”.`)}catch(e){setError(e instanceof Error?e.message:'The action failed.')}finally{setBusy('')}}

 const selectedFiles=visible.filter(file=>selected.includes(file.id))
 const toggleSelected=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
 const bulkLabel=(kind:'favorites'|'pinned'|'hidden')=>{
  const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden
  const add=selectedFiles.filter(file=>!current.includes(file.id)).map(file=>file.id)
  const remove=selectedFiles.filter(file=>current.includes(file.id)).map(file=>file.id)
  const next=[...current.filter(id=>!remove.includes(id)),...add]
  writeIds(userEmail,kind,next)
  if(kind==='favorites')setFavorites(next);else if(kind==='pinned')setPinned(next);else setHidden(next)
  setMessage(`${selectedFiles.length} item(s) updated in ${kind}.`)
  setSelected([])
 }
 const runBulk=async(action:'download'|'favorite'|'pin'|'hide'|'trash'|'move')=>{
  if(!selectedFiles.length)return
  if(action==='favorite'||action==='pin'||action==='hide'){bulkLabel(action==='favorite'?'favorites':action==='pin'?'pinned':'hidden');return}
  if(action==='download'){selectedFiles.forEach(file=>openFile(file));setMessage(`Opened ${selectedFiles.length} item(s) in Google Drive for download.`);setSelected([]);return}
  if(action==='trash'){
   if(!window.confirm(`Move ${selectedFiles.length} selected item(s) to Trash?`))return
   setBulkBusy(true)
   try{for(const file of selectedFiles)await performDriveAction('trash',file.id);setFiles(current=>current.filter(file=>!selected.includes(file.id)));setMessage(`${selectedFiles.length} item(s) moved to Trash.`);setSelected([])}
   catch(e){setError(e instanceof Error?e.message:'Some items could not be moved to Trash.')}
   finally{setBulkBusy(false)}
   return
  }
  const destinationFolderId=window.prompt('Enter the destination Google Drive folder ID:')
  if(!destinationFolderId)return
  setBulkBusy(true)
  try{for(const file of selectedFiles)await performDriveAction('move',file.id,{destinationFolderId});setMessage(`${selectedFiles.length} item(s) moved.`);setSelected([]);await load()}
  catch(e){setError(e instanceof Error?e.message:'Some items could not be moved.')}
  finally{setBulkBusy(false)}
 }

 function renderPinPad(value:string,setValue:(value:string)=>void,label:string,length:4|6){
  const targetKey=label==='CONFIRM PIN'?'confirm':'primary'
  const inputId=`vault-pin-input-${label.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`
  return <div className="vault-keypad-group">
   <span className="vault-keypad-label">{label}</span>
   <div className="vault-pin-slots" onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}}>
    {Array.from({length},(_,i)=><button type="button" key={i} className={`vault-pin-slot ${i<value.length?'filled':''} ${i===value.length?'current':''}`} onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}} aria-label={`PIN digit ${i+1}`}>{i<value.length?'•':''}</button>)}
   </div>
   <input id={inputId} className="vault-pin-keyboard-input" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={value} maxLength={length} aria-label={label} onFocus={()=>setActivePinTarget(targetKey)} onChange={e=>setValue(e.target.value.replace(/\D/g,'').slice(0,length))}/>
   <div className="vault-keypad">
    {['1','2','3','4','5','6','7','8','9','clear','0','back'].map(key=><button type="button" key={key} className={key==='clear'||key==='back'?'utility':''} onClick={()=>setValue(key==='clear'?'':key==='back'?value.slice(0,-1):value.length<length?value+key:value)}>{key==='clear'?'Clear':key==='back'?'⌫':key}</button>)}
   </div>
  </div>
 }

 const info=pageInfo[page],Icon=info.icon
 if(page==='hidden'&&!vaultUnlocked)return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">PRIVATE WORKSPACE</p><h1><LockKeyhole size={25}/> Hidden Vault</h1><p>{storedPin?'Enter your PIN to unlock hidden items.':'Create a PIN to protect your Hidden Vault.'}</p></div></div><div className="library-settings-card vault-pin-card"><div className="vault-lock-mark"><ShieldCheck size={30}/></div><h2>{storedPin?'Unlock Hidden Vault':'Set your Hidden Vault PIN'}</h2><p>Your PIN is stored as a one-way hash in this browser. It is an app access lock, not file encryption.</p><FaceUnlockButton email={userEmail} onSuccess={()=>setVaultUnlocked(true)}/>{!storedPin&&<div className="vault-pin-length-picker"><span>PIN length</span><button type="button" className={newPinLength===4?'active':''} onClick={()=>{setNewPinLength(4);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>4 digits</button><button type="button" className={newPinLength===6?'active':''} onClick={()=>{setNewPinLength(6);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>6 digits</button></div>}{renderPinPad(storedPin||activePinTarget==='primary'?vaultPin:vaultPinConfirm,storedPin||activePinTarget==='primary'?setVaultPin:setVaultPinConfirm,storedPin?'ENTER PIN':activePinTarget==='primary'?'CREATE PIN':'CONFIRM PIN',storedPin?activePinLength:newPinLength)}{vaultPinError&&<p className="library-message">{vaultPinError}</p>}<button className="library-primary vault-unlock-button" onClick={()=>void submitVaultPin()} disabled={vaultPinBusy}>{vaultPinBusy?'Please wait…':storedPin?'Unlock vault':activePinTarget==='primary'?'Continue to confirmation':'Confirm & create PIN'}</button></div></section>
 if(page==='settings'&&settingsLock&&!settingsUnlocked)return <section className="library-page settings-page settings-lock-screen"><div className={`settings-lock-card ${snapDetected?'snap-detected':''}`}><div className="settings-lock-topline"><span className="settings-lock-mark"><LockKeyhole size={25}/></span><span className="settings-lock-badge"><span/> PRIVATE AREA</span></div><span className="settings-kicker">DOC VAULT · SECURITY GATE</span><h1>Settings are locked</h1><p className="settings-lock-intro">To continue, make <strong>one sharp finger snap</strong> near your microphone.</p><div className={`snap-unlock-visual ${snapListenStatus==='listening'?'is-listening':''} ${snapDetected?'is-detected':''}`} aria-hidden="true"><div className="snap-visual-rings"><span/><span/><span/></div><div className="snap-visual-icon"><AudioLines size={32}/></div></div><div className="snap-instruction"><span className="snap-instruction-icon"><Mic size={16}/></span><span>{snapDetected?'SNAP RECOGNIZED':'MAKE ONE FINGER SNAP'}</span><span className="snap-live-dot"/></div><div className="snap-listen-status" role="status">{snapListenStatus==='requesting'?'Requesting microphone permission…':snapListenStatus==='listening'?'Microphone active · Waiting for a sharp finger snap':snapListenStatus==='denied'?'Microphone permission denied. Allow microphone access for localhost in your browser settings, then reopen Settings.':snapListenStatus==='error'?'Microphone unavailable. Check browser permissions and your input device, then reopen Settings.':'Preparing microphone…'}</div><div className="settings-lock-divider"/><small className="settings-lock-footnote">No clicking or button press is required. Voice and ordinary sounds are filtered; Settings opens when a snap-like sound is detected.</small></div></section>
 if(page==='settings')return <section className="library-page settings-page"><div className="library-heading"><div><p className="eyebrow">WORKSPACE CONTROL CENTER</p><h1><Settings size={25}/> Settings</h1><p>Personalize your Doc Vault experience and manage account security.</p></div><div className="settings-status-pill"><span/> All systems ready</div></div><div className="settings-layout"><div className="settings-main-column">
 <section className="settings-panel settings-profile-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">ACCOUNT</span><h2>Account & connection</h2><p>Your connected Google identity and Drive access.</p></div><span className="settings-icon"><ShieldCheck size={20}/></span></div><div className="settings-account-row"><div className="settings-account-avatar">{(userEmail[0]||'D').toUpperCase()}</div><div className="settings-account-copy"><strong>{userEmail.split('@')[0]||'Doc Vault user'}</strong><span>{userEmail}</span><small><i/> Google Drive connected</small></div><button className="library-secondary" onClick={onReconnect}>Reconnect Drive</button></div></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PERSONALIZATION</span><h2>Appearance & experience</h2><p>Make your workspace feel the way you like.</p></div><span className="settings-icon violet"><Files size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Default file view</strong><small>Choose how files open across your workspace.</small></span><select value={view} onChange={e=>{const v=e.target.value as 'grid'|'list';setView(v);saveSetting('view',v)}}><option value="grid">Grid view</option><option value="list">List view</option></select></label>
 <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose the workspace appearance. System follows your device preference.</small></span><select value={theme} onChange={e=>updateAppearance({theme:e.target.value as AppearancePreferences['theme']})}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
 <div className="settings-preference-row"><span><strong>Accent colour</strong><small>Personalize buttons, active navigation and highlights.</small></span><div className="dv-accent-picker">{[['violet','#7655d9','Violet'],['blue','#2878d0','Blue'],['indigo','#4f46e5','Indigo'],['emerald','#15966b','Emerald'],['rose','#df5278','Rose'],['orange','#d97706','Orange'],['teal','#0d9488','Teal']].map(([name,color,label])=><button type="button" key={name} title={label} aria-label={`${label} accent`} aria-pressed={accent===name} className={accent===name?'active':''} style={{'--swatch':color} as React.CSSProperties} onClick={()=>updateAppearance({accent:name as AppearancePreferences['accent']})}/>)}</div></div>
 <label className="settings-preference-row"><span><strong>Custom accent</strong><small>Choose any brand colour using the colour picker.</small></span><input aria-label="Custom accent colour" className="dv-colour-input" type="color" value={customAccent} onChange={e=>updateAppearance({accent:'custom',customAccent:e.target.value})}/></label>
 <label className="settings-preference-row"><span><strong>Interface density</strong><small>Adjust spacing in file lists and panels.</small></span><select value={density} onChange={e=>updateAppearance({density:e.target.value as AppearancePreferences['density']})}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
 <label className="settings-preference-row"><span><strong>Font size</strong><small>Adjust the overall interface text scale.</small></span><select value={fontSize} onChange={e=>updateAppearance({fontSize:e.target.value as AppearancePreferences['fontSize']})}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
 <label className="settings-preference-row"><span><strong>Corner style</strong><small>Choose the shape of cards and controls.</small></span><select value={corners} onChange={e=>updateAppearance({corners:e.target.value as AppearancePreferences['corners']})}><option value="rounded">Rounded</option><option value="sharp">Sharp</option></select></label>
 <label className="settings-preference-row"><span><strong>Sidebar</strong><small>Choose your preferred navigation width.</small></span><select value={sidebar} onChange={e=>updateAppearance({sidebar:e.target.value as AppearancePreferences['sidebar']})}><option value="expanded">Expanded</option><option value="collapsed">Collapsed</option></select></label>
 <div className="settings-preference-row"><span><strong>Reset appearance</strong><small>Restore the original Doc Vault appearance.</small></span><button type="button" className="library-secondary" onClick={()=>updateAppearance({theme:'light',accent:'violet',customAccent:'#7655d9',density:'comfortable',fontSize:'medium',corners:'rounded',sidebar:'expanded'})}>Reset to default</button></div>
 <label className="settings-preference-row"><span><strong>Default sorting</strong><small>Preferred file sorting order.</small></span><select value={sortBy} onChange={e=>{setSortBy(e.target.value);saveSetting('sort',e.target.value)}}><option value="modified">Last modified</option><option value="name">Name</option></select></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">UPLOAD EXPERIENCE</span><h2>Upload preferences</h2><p>Choose how Doc Vault responds to upload activity.</p></div><span className="settings-icon violet"><Cloud size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Upload completion notifications</strong><small>Show a notification when an upload finishes.</small></span><input type="checkbox" checked={uploadNotice} onChange={e=>{setUploadNotice(e.target.checked);saveSetting('upload-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Upload failure alerts</strong><small>Show an alert when an upload fails.</small></span><input type="checkbox" checked={failureNotice} onChange={e=>{setFailureNotice(e.target.checked);saveSetting('failure-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Duplicate file warning</strong><small>Preference for warning before uploading a possible duplicate.</small></span><input type="checkbox" checked={duplicateWarning} onChange={e=>{setDuplicateWarning(e.target.checked);saveSetting('duplicate-warning',String(e.target.checked))}}/></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">SECURITY CENTER</span><h2>Settings lock & sound</h2><p>Unlock Settings automatically when your microphone detects a finger snap.</p></div><span className="settings-icon green"><LockKeyhole size={20}/></span></div>
 <div className="settings-preference-row"><span><strong>Require finger-snap unlock</strong><small>When enabled, Settings listens for a real finger snap each time you open it. Microphone access is required.</small></span><input type="checkbox" checked={settingsLock} onChange={e=>{const enabled=e.target.checked;setSettingsLock(enabled);localStorage.setItem(settingsLockKey,String(enabled));setSettingsUnlocked(true);setMessage(enabled?'Settings lock enabled. It will be required the next time you open Settings.':'Settings lock disabled.')}}/></div>
 <div className="settings-preference-row"><span><strong>Finger-snap confirmation sound</strong><small>Play a short sound effect after the microphone detects your snap.</small></span><input type="checkbox" checked={snapSound} onChange={e=>{setSnapSound(e.target.checked);localStorage.setItem(settingsSoundKey,String(e.target.checked));setMessage('Unlock sound preference saved.')}}/></div>
 <label className="settings-preference-row"><span><strong>Snap volume</strong><small>Adjust the unlock sound volume.</small></span><input aria-label="Snap volume" type="range" min="0" max="100" value={soundVolume} onChange={e=>{const v=Number(e.target.value);setSoundVolume(v);localStorage.setItem(keyFor(userEmail,'sound-volume'),String(v))}} onMouseUp={playSnap} onTouchEnd={playSnap}/></label>
 <label className="settings-preference-row"><span><strong>Auto-lock preference</strong><small>Automatically require finger-snap verification again after inactivity while Settings is open.</small></span><select value={autoLock} onChange={e=>{setAutoLock(e.target.value);saveSetting('auto-lock',e.target.value)}}><option value="0">Never</option><option value="1">1 minute</option><option value="5">5 minutes</option><option value="15">15 minutes</option></select></label>
 <div className="settings-preference-row"><span><strong>Hidden Vault PIN</strong><small>{localStorage.getItem(pinStorageKey)?'A PIN is configured for this browser. Verify your face to reset it.':'No PIN has been configured yet.'}</small></span><FaceUnlockButton email={userEmail} onSuccess={()=>{playSnap();localStorage.removeItem(pinStorageKey);localStorage.removeItem(pinLengthStorageKey);setVaultPin('');setVaultPinConfirm('');setNewPinLength(4);setActivePinTarget('primary');setVaultPinError('');setMessage('Face verified. Your old PIN has been reset. Open Hidden Vault to create a new PIN.')}}/></div>
 <div className="settings-preference-row"><span><strong>Biometric profile</strong><small>Manage the face profile registered on this browser and device.</small></span></div><FaceSettings email={userEmail}/></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PRIVACY</span><h2>Local data controls</h2><p>Manage organization labels stored in this browser.</p></div><span className="settings-icon green"><ShieldCheck size={20}/></span></div><div className="settings-preference-row"><span><strong>Clear local organization labels</strong><small>Remove Favorites, Pinned and Hidden Vault labels for this account on this browser.</small></span><button className="library-danger" onClick={()=>{if(!window.confirm('Clear all Favorites, Pinned and Hidden Vault labels for this account on this browser?'))return;['favorites','pinned','hidden'].forEach(k=>localStorage.removeItem(keyFor(userEmail,k)));setFavorites([]);setPinned([]);setHidden([]);setMessage('Local organization labels cleared.')}}>Clear labels</button></div></section>
 </div><aside className="settings-side-column"><section className="settings-side-card settings-help-card"><span className="settings-side-icon"><Cloud size={20}/></span><h3>Doc Vault workspace</h3><p>Your files remain in Google Drive. Doc Vault manages the workspace experience and local organization preferences.</p><div className="settings-mini-stat"><span>Connection</span><strong>Connected</strong></div><div className="settings-mini-stat"><span>Preferences</span><strong>Saved locally</strong></div></section><section className="settings-side-card"><h3>Security status</h3><p>{settingsLock?'Settings access is protected by microphone-based finger-snap detection.':'Settings access lock is currently disabled.'}</p><div className="settings-mini-stat"><span>Unlock sound</span><strong>{snapSound?'Finger snap on':'Muted'}</strong></div><div className="settings-mini-stat"><span>Vault PIN</span><strong>{localStorage.getItem(pinStorageKey)?'Configured':'Not configured'}</strong></div></section><section className="settings-side-card"><h3>Storage & account</h3><p>Google Drive remains the source of truth for file storage. Storage totals should be read from Drive metadata rather than estimated in this browser.</p><button className="library-secondary" onClick={onReconnect}>Reconnect Google Drive</button></section></aside></div>{message&&<div className="settings-feedback" role="status">{message}</div>}</section>
 return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1><Icon size={25}/> {info.title}</h1><p>{info.subtitle}</p></div><div className="library-heading-actions">{page==='hidden'&&<button className="library-secondary" onClick={()=>setVaultUnlocked(false)}><LockKeyhole size={15}/> Lock vault</button>}<button className="library-secondary" onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div>
 <div className="library-toolbar"><label><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${info.title.toLowerCase()}…`}/></label><div><button className={view==='grid'?'active':''} onClick={()=>setView('grid')}>Grid</button><button className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div></div>
 {page==='shared'&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:12,margin:'16px 0'}}><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared items</span><strong>{files.length}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared by</span><strong>{new Set(files.map(f=>f.sharingUser?.emailAddress||f.owners?.[0]?.emailAddress).filter(Boolean)).size}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Folders</span><strong>{files.filter(f=>f.mimeType===folderMime).length}</strong></div></div><div style={{display:'flex',flexWrap:'wrap',gap:10,margin:'0 0 16px'}}><select aria-label="Filter shared files by type" value={sharedTypeFilter} onChange={e=>setSharedTypeFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All file types</option><option value="folders">Folders</option><option value="images">Images</option><option value="videos">Videos</option><option value="pdfs">PDFs</option><option value="files">Other files</option></select><select aria-label="Filter shared files by permission" value={sharedRoleFilter} onChange={e=>setSharedRoleFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All permissions</option><option value="reader">Viewer</option><option value="commenter">Commenter</option><option value="writer">Editor</option><option value="owner">Owner</option></select><select aria-label="Sort shared files" value={sharedSort} onChange={e=>setSharedSort(e.target.value as typeof sharedSort)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="shared">Sort: Recently shared</option><option value="modified">Recently modified</option><option value="name">Name</option><option value="size">Largest first</option></select></div></>}
 {visible.length>0&&page!=='trash'&&<div className="bulk-selection-row">
 <label className="bulk-select-all"><input type="checkbox" checked={visible.length>0&&visible.every(file=>selected.includes(file.id))} onChange={e=>setSelected(e.target.checked?visible.map(file=>file.id):[])} /> Select all</label>
 {selected.length>0&&<div className="bulk-action-toolbar"><strong>{selected.length} selected</strong>
 <button onClick={()=>void runBulk('download')} disabled={bulkBusy}>Open / Download</button>{page!=='shared'&&<button onClick={()=>void runBulk('move')} disabled={bulkBusy}>Move</button>}<button onClick={()=>void runBulk('favorite')} disabled={bulkBusy}>Favourite</button><button onClick={()=>void runBulk('pin')} disabled={bulkBusy}>Pin</button><button onClick={()=>void runBulk('hide')} disabled={bulkBusy}>Hide</button>{page!=='shared'&&<button className="bulk-delete" onClick={()=>void runBulk('trash')} disabled={bulkBusy}>Delete</button>}<button className="bulk-clear" onClick={()=>setSelected([])}>Clear</button></div>}</div>}
 {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span>{/sign in again|denied|permission/i.test(error)&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}{message&&<div className="drive-feedback success">{message}</div>}
 {loading?<div className="drive-state">Loading {info.title.toLowerCase()}…</div>:visible.length===0?<div className="drive-state empty"><Icon size={26}/><strong>{page==='favorites'?'No favorites yet':page==='pinned'?'Nothing pinned':page==='hidden'?'Your Hidden Vault is empty':page==='trash'?'Trash is empty':page==='shared'?'No items shared with you':'No recent items found'}</strong><span>{page==='favorites'||page==='pinned'||page==='hidden'?'Open My files and use the item menu to organize files.':'Try refreshing or changing your search.'}</span></div>:<div className={view==='grid'?'library-grid':'library-list'}>{visible.map(file=><article className={`library-item ${selected.includes(file.id)?"is-selected":""}`} key={file.id}><label className="bulk-item-check" aria-label={`Select ${file.name}`}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggleSelected(file.id)}/></label><div className="library-item-icon"><FileTypeIcon file={file}/></div><div className="library-item-main"><strong title={file.name}>{file.name}{page==='favorites'&&<Heart size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#dc6488'}}/>}{page==='pinned'&&<Pin size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#7650d8'}}/>}</strong><small>{file.mimeType===folderMime?'Folder':file.mimeType} · {niceDate(file.modifiedTime)}{page==='shared'?` · Shared ${niceDate(file.sharedWithMeTime||file.modifiedTime)}`:''}</small>{page==='shared'&&<small style={{display:'block',marginTop:4,color:'#64748b'}}>From: {file.sharingUser?.displayName||file.owners?.[0]?.displayName||file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress||'Owner details unavailable'}{(file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress)?` (${file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress})`:''} · Access: {({reader:'Viewer',commenter:'Commenter',writer:'Editor',owner:'Owner'} as Record<string,string>)[file.permissions?.[0]?.role||'']||'Not provided by Google'}</small>}</div><div className="library-item-actions">{page==='trash'?<><button title="Restore" onClick={()=>void trashAction(file,'restore')} disabled={busy===file.id}><RotateCcw size={16}/></button><button title="Permanently delete" onClick={()=>void trashAction(file,'delete')} disabled={busy===file.id}><XCircle size={16}/></button></>:<><button title="Open in Drive" onClick={()=>openFile(file)}><ExternalLink size={16}/></button><button title={favorites.includes(file.id)?'Remove favorite':'Add favorite'} onClick={()=>toggle('favorites',file)}><Heart size={16} fill={favorites.includes(file.id)?'currentColor':'none'}/></button><button title={pinned.includes(file.id)?'Unpin':'Pin'} onClick={()=>toggle('pinned',file)}><Pin size={16}/></button><button title={hidden.includes(file.id)?'Unhide':'Hide'} onClick={()=>toggle('hidden',file)}>{hidden.includes(file.id)?<Eye size={16}/>:<EyeOff size={16}/>}</button></>}</div></article>)}</div>}</section>
}
+bytesToBase64(salt)+'
function niceDate(value?:string){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(d)}
function openFile(file:DriveFile){const url=file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`;window.open(url,'_blank','noopener,noreferrer')}

// Uses the user's supplied original artwork for recognizable file-type icons.
function FileTypeIcon({file}:{file:DriveFile}){
 const name=file.name.toLowerCase()
 const mime=file.mimeType.toLowerCase()
 let icon=''
 if(mime===folderMime) icon='folder.webp'
 else if(mime==='application/pdf'||name.endsWith('.pdf')) icon='pdf.png'
 else if(/wordprocessingml|msword/.test(mime)||/\.(doc|docx)$/.test(name)) icon='word.png'
 else if(/spreadsheetml|ms-excel/.test(mime)||/\.(xls|xlsx|csv)$/.test(name)) icon='excel.png'
 else if(/presentationml|ms-powerpoint/.test(mime)||/\.(ppt|pptx)$/.test(name)) icon='powerpoint.png'
 else if(/zip|compressed/.test(mime)||/\.(zip|rar|7z)$/.test(name)) icon='zip.webp'
 else if(mime==='application/vnd.google-apps.form'||mime==='application/vnd.google-apps.forms') icon='google-forms.webp'
 else if(mime==='application/vnd.google-apps.video'||mime.startsWith('video/')) icon='google-vids.webp'
 else if(mime==='text/html'||name.endsWith('.html')||name.endsWith('.htm')) icon='html.webp'
 else if(mime==='text/css'||name.endsWith('.css')) icon='css.webp'
 else if(/inkscape/.test(mime)||name.endsWith('.svg')||name.endsWith('.ai')) icon='inkscape.png'
 else if(/oxps|xps/.test(mime)||/\.(oxps|xps)$/.test(name)) icon='oxps.webp'
 else if(/sqlite|database/.test(mime)||/\.(db|sqlite|sqlite3)$/.test(name)) icon='database.webp'
 if(!icon)return <FileIcon size={23}/>
 return <img src={`/file-type-icons/${icon}`} alt="" aria-hidden="true" style={{width:42,height:42,objectFit:'contain',display:'block',flexShrink:0}}/>
}
const pageInfo:Record<PageKey,{title:string;subtitle:string;icon:any}> = {recent:{title:'Recent',subtitle:'Your latest files and folders, sorted by last modification.',icon:Clock3},favorites:{title:'Favorites',subtitle:'Files you have marked as favorites on this device.',icon:Heart},pinned:{title:'Pinned',subtitle:'Keep important Drive items close at hand.',icon:Pin},shared:{title:'Shared with me',subtitle:'Files and folders shared with your Google account.',icon:Share2},trash:{title:'Trash',subtitle:'Restore items or permanently delete them from Google Drive.',icon:Trash2},hidden:{title:'Hidden vault',subtitle:'Items hidden from your regular Doc Vault workspace.',icon:LockKeyhole},settings:{title:'Settings',subtitle:'Manage your Doc Vault workspace preferences.',icon:Settings}}
export default function LibraryPage({page,userEmail,onReconnect}:{page:PageKey;userEmail:string;onReconnect:()=>void}){
 const [files,setFiles]=useState<DriveFile[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[query,setQuery]=useState(''),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[view,setView]=useState<'grid'|'list'>(()=>(localStorage.getItem(keyFor(userEmail,'view') as string)||'grid') as 'grid'|'list')
 const [favorites,setFavorites]=useState<string[]>(()=>readIds(userEmail,'favorites')),[pinned,setPinned]=useState<string[]>(()=>readIds(userEmail,'pinned')),[hidden,setHidden]=useState<string[]>(()=>readIds(userEmail,'hidden'))
 const loadRequestRef=useRef(0)
 const [selected,setSelected]=useState<string[]>([])
 const [sharedTypeFilter,setSharedTypeFilter]=useState('all')
 const [sharedRoleFilter,setSharedRoleFilter]=useState('all')
 const [sharedSort,setSharedSort]=useState<'shared'|'modified'|'name'|'size'>('shared')
 const [bulkBusy,setBulkBusy]=useState(false)
 const [vaultPin,setVaultPin]=useState(''),[vaultPinConfirm,setVaultPinConfirm]=useState(''),[vaultPinError,setVaultPinError]=useState(''),[vaultUnlocked,setVaultUnlocked]=useState(false),[vaultPinBusy,setVaultPinBusy]=useState(false)
 const [newPinLength,setNewPinLength]=useState<4|6>(4)
 const [activePinTarget,setActivePinTarget]=useState<'primary'|'confirm'>('primary')
 const settingsLockKey=`docvault:settings-lock:${userEmail}`
 const settingsSoundKey=`docvault:settings-sound:${userEmail}`
 const [settingsUnlocked,setSettingsUnlocked]=useState(false)
 const [snapListenStatus,setSnapListenStatus]=useState<'idle'|'requesting'|'listening'|'denied'|'error'>('idle')
 const [snapDetected,setSnapDetected]=useState(false)
 const snapStreamRef=useRef<MediaStream|null>(null)
 const [settingsLock,setSettingsLock]=useState(()=>localStorage.getItem(settingsLockKey)==='true')
 const [snapSound,setSnapSound]=useState(()=>localStorage.getItem(settingsSoundKey)!=='false')
 const [theme,setTheme]=useState(()=>readAppearance().theme)
 const [density,setDensity]=useState(()=>readAppearance().density)
 const [accent,setAccent]=useState(()=>readAppearance().accent)
 const [customAccent,setCustomAccent]=useState(()=>readAppearance().customAccent)
 const [fontSize,setFontSize]=useState(()=>readAppearance().fontSize)
 const [corners,setCorners]=useState(()=>readAppearance().corners)
 const [sidebar,setSidebar]=useState(()=>readAppearance().sidebar)
 const updateAppearance=(patch:Partial<AppearancePreferences>)=>{const next={...readAppearance(),theme,density,accent,customAccent,fontSize,corners,sidebar,...patch};setTheme(next.theme);setDensity(next.density);setAccent(next.accent);setCustomAccent(next.customAccent);setFontSize(next.fontSize);setCorners(next.corners);setSidebar(next.sidebar);saveAppearance(next);Object.entries(next).forEach(([key,value])=>localStorage.setItem(keyFor(userEmail,`appearance-${key}`),String(value)));localStorage.setItem(keyFor(userEmail,'theme'),next.theme);localStorage.setItem(keyFor(userEmail,'accent'),next.accent);localStorage.setItem(keyFor(userEmail,'density'),next.density);setMessage('Appearance preference saved on this browser.')} 
 const [sortBy,setSortBy]=useState(()=>localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
 const [uploadNotice,setUploadNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
 const [failureNotice,setFailureNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
 const [duplicateWarning,setDuplicateWarning]=useState(()=>localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
 const [autoLock,setAutoLock]=useState(()=>localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
 const [soundVolume,setSoundVolume]=useState(()=>Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))||'55'))
 const saveSetting=(kind:string,value:string)=>{localStorage.setItem(keyFor(userEmail,kind),value);setMessage('Preference saved on this browser.')}
 const playSnap=()=>{if(!snapSound)return;try{const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext;if(!AudioContextClass)return;const ctx=new AudioContextClass();const now=ctx.currentTime;const gain=ctx.createGain();const osc=ctx.createOscillator();osc.type='triangle';osc.frequency.setValueAtTime(1450,now);osc.frequency.exponentialRampToValueAtTime(520,now+0.055);gain.gain.setValueAtTime(Math.max(.001,soundVolume/100*.16),now);gain.gain.exponentialRampToValueAtTime(.001,now+0.085);osc.connect(gain);gain.connect(ctx.destination);osc.start(now);osc.stop(now+.09);osc.onended=()=>void ctx.close()}catch{}}
 const pinStorageKey=`docvault:hidden-pin:${userEmail}`
 const pinLengthStorageKey=`docvault:hidden-pin-length:${userEmail}`
 const storedPin=localStorage.getItem(pinStorageKey)
 const activePinLength=(Number(localStorage.getItem(pinLengthStorageKey))===4?4:6) as 4|6
 async function submitVaultPin(){
  setVaultPinError('')
  const requiredLength=storedPin?activePinLength:newPinLength
  const currentValue=activePinTarget==='confirm'?vaultPinConfirm:vaultPin
  if(currentValue.length!==requiredLength){setVaultPinError(`Enter all ${requiredLength} PIN digits.`);return}
  if(!storedPin&&activePinTarget==='primary'){setActivePinTarget('confirm');setVaultPinConfirm('');return}
  setVaultPinBusy(true)
  try{
   if(!storedPin){if(vaultPin!==vaultPinConfirm){setVaultPinError('The PIN entries do not match. Please enter the confirmation again.');setVaultPinConfirm('');setActivePinTarget('confirm');return}localStorage.setItem(pinStorageKey,await hashPin(vaultPin));localStorage.setItem(pinLengthStorageKey,String(requiredLength));setVaultUnlocked(true);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}
   else if(await hashPin(vaultPin)===storedPin){setVaultUnlocked(true);setVaultPin('')}
   else setVaultPinError('Incorrect PIN. Please try again.')
  }catch{setVaultPinError('Could not securely verify the PIN in this browser.')}finally{setVaultPinBusy(false)}
 }
 useEffect(()=>{setVaultUnlocked(false);setVaultPin('');setVaultPinConfirm('');setVaultPinError('')},[userEmail,page])
 useEffect(()=>{if(page==='settings'){setSettingsLock(localStorage.getItem(settingsLockKey)==='true');setSnapSound(localStorage.getItem(settingsSoundKey)!=='false');setSettingsUnlocked(localStorage.getItem(settingsLockKey)!=='true')}else setSettingsUnlocked(false)},[userEmail,page])
 useEffect(()=>{
  if(page!=='settings'||!settingsLock||settingsUnlocked){setSnapListenStatus('idle');setSnapDetected(false);return}
  let cancelled=false
  let audioContext:AudioContext|null=null
  let animationFrame=0
  let stream:MediaStream|null=null
  let previousRms=0
  let lastDetection=0
  const stop=()=>{cancelAnimationFrame(animationFrame);stream?.getTracks().forEach(track=>track.stop());if(audioContext&&audioContext.state!=='closed')void audioContext.close();if(snapStreamRef.current===stream)snapStreamRef.current=null}
  const start=async()=>{
   if(!navigator.mediaDevices?.getUserMedia){setSnapListenStatus('error');return}
   setSnapListenStatus('requesting')
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
    if(cancelled){stream.getTracks().forEach(track=>track.stop());return}
    snapStreamRef.current=stream
    const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext
    if(!AudioContextClass)throw new Error('Audio detection is not supported in this browser.')
    audioContext=new AudioContextClass()
    if(audioContext.state==='suspended')await audioContext.resume()
    const source=audioContext.createMediaStreamSource(stream)
    const analyser=audioContext.createAnalyser()
    // Short analysis windows help distinguish a sharp finger-snap transient from speech.
    analyser.fftSize=1024
    analyser.smoothingTimeConstant=0.04
    source.connect(analyser)
    const timeData=new Float32Array(analyser.fftSize)
    const frequencyData=new Uint8Array(analyser.frequencyBinCount)
    setSnapListenStatus('listening')
    const detect=()=>{
     if(cancelled||!audioContext)return
     analyser.getFloatTimeDomainData(timeData)
     analyser.getByteFrequencyData(frequencyData)
     let sum=0,peak=0
     for(let i=0;i<timeData.length;i++){const value=Math.abs(timeData[i]);sum+=value*value;if(value>peak)peak=value}
     const rms=Math.sqrt(sum/timeData.length)
     let low=0,mid=0,high=0,total=0
     for(let i=1;i<frequencyData.length;i++){
      const value=frequencyData[i];total+=value
      const hz=i*audioContext.sampleRate/analyser.fftSize
      if(hz<1400)low+=value
      else if(hz<3000)mid+=value
      else if(hz<9000)high+=value
     }
     const highRatio=total?high/total:0
     const lowRatio=total?low/total:1
     const crestFactor=rms?peak/rms:0
     const now=performance.now()
     // Use a more microphone-tolerant snap heuristic: a short transient peak,
     // elevated high-frequency energy, and a fast rise above the adaptive noise floor.
     // Browser microphones vary widely, so avoid overly strict fixed thresholds.
     const sharpSnap=peak>.10&&rms>.012&&rms>Math.max(.012,previousRms*1.55)&&highRatio>.34&&high>mid*.40&&lowRatio<.48&&crestFactor>2.35
     if(sharpSnap&&now-lastDetection>1400){
      lastDetection=now
      setSnapDetected(true)
      playSnap()
      setTimeout(()=>{if(!cancelled){setSettingsUnlocked(true);setMessage('Finger snap detected. Settings unlocked.')}},650)
      return
     }
     previousRms=previousRms*.82+rms*.18
     animationFrame=requestAnimationFrame(detect)
    }
    animationFrame=requestAnimationFrame(detect)
   }catch(error){
    if(cancelled)return
    const name=(error as DOMException)?.name
    setSnapListenStatus(name==='NotAllowedError'||name==='PermissionDeniedError'?'denied':'error')
   }
  }
  void start()
  return()=>{cancelled=true;stop()}
 },[page,settingsLock,settingsUnlocked])
 useEffect(()=>{applyAppearance({...readAppearance(),theme,accent,density,customAccent,fontSize,corners,sidebar})},[theme,accent,density,customAccent,fontSize,corners,sidebar])
 useEffect(()=>{if(page!=='settings'||!settingsLock||!settingsUnlocked||autoLock==='0')return;const timeoutMs=Number(autoLock)*60_000;let timer:number;const lock=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>setSettingsUnlocked(false),timeoutMs)};const events=['pointerdown','keydown','touchstart','mousemove'];events.forEach(event=>window.addEventListener(event,lock,{passive:true}));lock();return()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,lock))}},[page,settingsLock,settingsUnlocked,autoLock])
 useEffect(()=>{if(page==='hidden'&&!storedPin&&activePinTarget==='primary'&&vaultPin.length===newPinLength){setActivePinTarget('confirm')}},[page,storedPin,activePinTarget,vaultPin,newPinLength])
 useEffect(()=>{
  if(page!=='hidden'||vaultUnlocked)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.ctrlKey||event.altKey||event.metaKey)return
   const target=event.target as HTMLElement|null
   if(target&&(['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return
   const isConfirm=!storedPin&&activePinTarget==='confirm'
   const current=isConfirm?vaultPinConfirm:vaultPin
   const setter=isConfirm?setVaultPinConfirm:setVaultPin
   const limit=storedPin?activePinLength:newPinLength
   if(/^\d$/.test(event.key)){event.preventDefault();if(current.length<limit)setter(current+event.key)}
   else if(event.key==='Backspace'){event.preventDefault();setter(current.slice(0,-1))}
   else if(event.key==='Escape'){event.preventDefault();setter('')}
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 },[page,vaultUnlocked,activePinTarget,vaultPin,vaultPinConfirm,storedPin,activePinLength,newPinLength])
 const mode:DriveListMode=page==='shared'?'shared':page==='trash'?'trash':'recent'
 const load=useCallback(async()=>{const requestId=++loadRequestRef.current;setLoading(true);setError('');setMessage('');try{let token:string|undefined;const all:DriveFile[]=[];const seen=new Set<string>();do{const result=await listDriveFiles(token,undefined,query.trim()||undefined,true,mode);if(requestId!==loadRequestRef.current)return;for(const f of result.files){if(f.id&&!seen.has(f.id)){seen.add(f.id);all.push(f)}}token=result.nextPageToken}while(token);if(requestId!==loadRequestRef.current)return;all.sort((a,b)=>sortBy==='name'?a.name.localeCompare(b.name):new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime());setFiles(all)}catch(e){if(requestId!==loadRequestRef.current)return;const m=e instanceof Error?e.message:'Could not load this section.';setError(m)}finally{if(requestId===loadRequestRef.current)setLoading(false)}},[mode,query,sortBy])
 useEffect(()=>{const base=readAppearance();const get=(key:string)=>localStorage.getItem(keyFor(userEmail,`appearance-${key}`));setTheme((get('theme')||localStorage.getItem(keyFor(userEmail,'theme'))||base.theme) as AppearancePreferences['theme']);setAccent((get('accent')||localStorage.getItem(keyFor(userEmail,'accent'))||base.accent) as AppearancePreferences['accent']);setCustomAccent(get('customAccent')||base.customAccent);setDensity((get('density')||localStorage.getItem(keyFor(userEmail,'density'))||base.density) as AppearancePreferences['density']);setFontSize((get('fontSize')||base.fontSize) as AppearancePreferences['fontSize']);setCorners((get('corners')||base.corners) as AppearancePreferences['corners']);setSidebar((get('sidebar')||base.sidebar) as AppearancePreferences['sidebar'])},[userEmail])
 useEffect(()=>{if(page!=='settings')void load()},[load,page])
 useEffect(()=>{
  setFavorites(readIds(userEmail,'favorites'))
  setPinned(readIds(userEmail,'pinned'))
  setHidden(readIds(userEmail,'hidden'))
  setView((localStorage.getItem(keyFor(userEmail,'view'))||'grid') as 'grid'|'list')
  setSortBy(localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
  setUploadNotice(localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
  setFailureNotice(localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
  setDuplicateWarning(localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
  setAutoLock(localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
  const savedVolume=Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))??'55')
  setSoundVolume(Number.isFinite(savedVolume)?Math.min(100,Math.max(0,savedVolume)):55)
 },[userEmail])
 useEffect(()=>{setSelected([])},[page,query,files])
 const ids=page==='favorites'?favorites:page==='pinned'?pinned:page==='hidden'?hidden:[]
 const visible=useMemo(()=>{let list=page==='favorites'||page==='pinned'||page==='hidden'?files.filter(f=>ids.includes(f.id)):files;if(page==='recent')list=list.filter(f=>!hidden.includes(f.id));list=list.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));if(page==='favorites'||page==='pinned'){list=[...list].sort((a,b)=>ids.indexOf(b.id)-ids.indexOf(a.id))}if(page==='shared'){if(sharedTypeFilter!=='all')list=list.filter(f=>sharedTypeFilter==='folders'?f.mimeType===folderMime:sharedTypeFilter==='images'?f.mimeType.startsWith('image/'):sharedTypeFilter==='videos'?f.mimeType.startsWith('video/'):sharedTypeFilter==='pdfs'?f.mimeType==='application/pdf':f.mimeType!==folderMime);if(sharedRoleFilter!=='all')list=list.filter(f=>(f.permissions||[]).some(p=>p.role===sharedRoleFilter));list=[...list].sort((a,b)=>sharedSort==='name'?a.name.localeCompare(b.name):sharedSort==='size'?Number(b.size||0)-Number(a.size||0):sharedSort==='modified'?new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime():Date.parse(String(b.sharedWithMeTime||b.modifiedTime||''))-Date.parse(String(a.sharedWithMeTime||a.modifiedTime||'')))}return list},[files,page,ids,query,hidden,sharedTypeFilter,sharedRoleFilter,sharedSort])
 const toggle=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden;const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id];writeIds(userEmail,kind,next);if(kind==='favorites')setFavorites(next);if(kind==='pinned')setPinned(next);if(kind==='hidden')setHidden(next);setMessage(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)}
 async function trashAction(file:DriveFile,action:'restore'|'delete'){if(action==='delete'&&!window.confirm(`Permanently delete “${file.name}”? This cannot be undone.`))return;setBusy(file.id);setError('');try{await performDriveAction(action,file.id);setFiles(current=>current.filter(f=>f.id!==file.id));setMessage(action==='restore'?`Restored “${file.name}”.`:`Permanently deleted “${file.name}”.`)}catch(e){setError(e instanceof Error?e.message:'The action failed.')}finally{setBusy('')}}

 const selectedFiles=visible.filter(file=>selected.includes(file.id))
 const toggleSelected=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
 const bulkLabel=(kind:'favorites'|'pinned'|'hidden')=>{
  const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden
  const add=selectedFiles.filter(file=>!current.includes(file.id)).map(file=>file.id)
  const remove=selectedFiles.filter(file=>current.includes(file.id)).map(file=>file.id)
  const next=[...current.filter(id=>!remove.includes(id)),...add]
  writeIds(userEmail,kind,next)
  if(kind==='favorites')setFavorites(next);else if(kind==='pinned')setPinned(next);else setHidden(next)
  setMessage(`${selectedFiles.length} item(s) updated in ${kind}.`)
  setSelected([])
 }
 const runBulk=async(action:'download'|'favorite'|'pin'|'hide'|'trash'|'move')=>{
  if(!selectedFiles.length)return
  if(action==='favorite'||action==='pin'||action==='hide'){bulkLabel(action==='favorite'?'favorites':action==='pin'?'pinned':'hidden');return}
  if(action==='download'){selectedFiles.forEach(file=>openFile(file));setMessage(`Opened ${selectedFiles.length} item(s) in Google Drive for download.`);setSelected([]);return}
  if(action==='trash'){
   if(!window.confirm(`Move ${selectedFiles.length} selected item(s) to Trash?`))return
   setBulkBusy(true)
   try{for(const file of selectedFiles)await performDriveAction('trash',file.id);setFiles(current=>current.filter(file=>!selected.includes(file.id)));setMessage(`${selectedFiles.length} item(s) moved to Trash.`);setSelected([])}
   catch(e){setError(e instanceof Error?e.message:'Some items could not be moved to Trash.')}
   finally{setBulkBusy(false)}
   return
  }
  const destinationFolderId=window.prompt('Enter the destination Google Drive folder ID:')
  if(!destinationFolderId)return
  setBulkBusy(true)
  try{for(const file of selectedFiles)await performDriveAction('move',file.id,{destinationFolderId});setMessage(`${selectedFiles.length} item(s) moved.`);setSelected([]);await load()}
  catch(e){setError(e instanceof Error?e.message:'Some items could not be moved.')}
  finally{setBulkBusy(false)}
 }

 function renderPinPad(value:string,setValue:(value:string)=>void,label:string,length:4|6){
  const targetKey=label==='CONFIRM PIN'?'confirm':'primary'
  const inputId=`vault-pin-input-${label.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`
  return <div className="vault-keypad-group">
   <span className="vault-keypad-label">{label}</span>
   <div className="vault-pin-slots" onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}}>
    {Array.from({length},(_,i)=><button type="button" key={i} className={`vault-pin-slot ${i<value.length?'filled':''} ${i===value.length?'current':''}`} onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}} aria-label={`PIN digit ${i+1}`}>{i<value.length?'•':''}</button>)}
   </div>
   <input id={inputId} className="vault-pin-keyboard-input" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={value} maxLength={length} aria-label={label} onFocus={()=>setActivePinTarget(targetKey)} onChange={e=>setValue(e.target.value.replace(/\D/g,'').slice(0,length))}/>
   <div className="vault-keypad">
    {['1','2','3','4','5','6','7','8','9','clear','0','back'].map(key=><button type="button" key={key} className={key==='clear'||key==='back'?'utility':''} onClick={()=>setValue(key==='clear'?'':key==='back'?value.slice(0,-1):value.length<length?value+key:value)}>{key==='clear'?'Clear':key==='back'?'⌫':key}</button>)}
   </div>
  </div>
 }

 const info=pageInfo[page],Icon=info.icon
 if(page==='hidden'&&!vaultUnlocked)return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">PRIVATE WORKSPACE</p><h1><LockKeyhole size={25}/> Hidden Vault</h1><p>{storedPin?'Enter your PIN to unlock hidden items.':'Create a PIN to protect your Hidden Vault.'}</p></div></div><div className="library-settings-card vault-pin-card"><div className="vault-lock-mark"><ShieldCheck size={30}/></div><h2>{storedPin?'Unlock Hidden Vault':'Set your Hidden Vault PIN'}</h2><p>Your PIN is stored as a one-way hash in this browser. It is an app access lock, not file encryption.</p><FaceUnlockButton email={userEmail} onSuccess={()=>setVaultUnlocked(true)}/>{!storedPin&&<div className="vault-pin-length-picker"><span>PIN length</span><button type="button" className={newPinLength===4?'active':''} onClick={()=>{setNewPinLength(4);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>4 digits</button><button type="button" className={newPinLength===6?'active':''} onClick={()=>{setNewPinLength(6);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>6 digits</button></div>}{renderPinPad(storedPin||activePinTarget==='primary'?vaultPin:vaultPinConfirm,storedPin||activePinTarget==='primary'?setVaultPin:setVaultPinConfirm,storedPin?'ENTER PIN':activePinTarget==='primary'?'CREATE PIN':'CONFIRM PIN',storedPin?activePinLength:newPinLength)}{vaultPinError&&<p className="library-message">{vaultPinError}</p>}<button className="library-primary vault-unlock-button" onClick={()=>void submitVaultPin()} disabled={vaultPinBusy}>{vaultPinBusy?'Please wait…':storedPin?'Unlock vault':activePinTarget==='primary'?'Continue to confirmation':'Confirm & create PIN'}</button></div></section>
 if(page==='settings'&&settingsLock&&!settingsUnlocked)return <section className="library-page settings-page settings-lock-screen"><div className={`settings-lock-card ${snapDetected?'snap-detected':''}`}><div className="settings-lock-topline"><span className="settings-lock-mark"><LockKeyhole size={25}/></span><span className="settings-lock-badge"><span/> PRIVATE AREA</span></div><span className="settings-kicker">DOC VAULT · SECURITY GATE</span><h1>Settings are locked</h1><p className="settings-lock-intro">To continue, make <strong>one sharp finger snap</strong> near your microphone.</p><div className={`snap-unlock-visual ${snapListenStatus==='listening'?'is-listening':''} ${snapDetected?'is-detected':''}`} aria-hidden="true"><div className="snap-visual-rings"><span/><span/><span/></div><div className="snap-visual-icon"><AudioLines size={32}/></div></div><div className="snap-instruction"><span className="snap-instruction-icon"><Mic size={16}/></span><span>{snapDetected?'SNAP RECOGNIZED':'MAKE ONE FINGER SNAP'}</span><span className="snap-live-dot"/></div><div className="snap-listen-status" role="status">{snapListenStatus==='requesting'?'Requesting microphone permission…':snapListenStatus==='listening'?'Microphone active · Waiting for a sharp finger snap':snapListenStatus==='denied'?'Microphone permission denied. Allow microphone access for localhost in your browser settings, then reopen Settings.':snapListenStatus==='error'?'Microphone unavailable. Check browser permissions and your input device, then reopen Settings.':'Preparing microphone…'}</div><div className="settings-lock-divider"/><small className="settings-lock-footnote">No clicking or button press is required. Voice and ordinary sounds are filtered; Settings opens when a snap-like sound is detected.</small></div></section>
 if(page==='settings')return <section className="library-page settings-page"><div className="library-heading"><div><p className="eyebrow">WORKSPACE CONTROL CENTER</p><h1><Settings size={25}/> Settings</h1><p>Personalize your Doc Vault experience and manage account security.</p></div><div className="settings-status-pill"><span/> All systems ready</div></div><div className="settings-layout"><div className="settings-main-column">
 <section className="settings-panel settings-profile-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">ACCOUNT</span><h2>Account & connection</h2><p>Your connected Google identity and Drive access.</p></div><span className="settings-icon"><ShieldCheck size={20}/></span></div><div className="settings-account-row"><div className="settings-account-avatar">{(userEmail[0]||'D').toUpperCase()}</div><div className="settings-account-copy"><strong>{userEmail.split('@')[0]||'Doc Vault user'}</strong><span>{userEmail}</span><small><i/> Google Drive connected</small></div><button className="library-secondary" onClick={onReconnect}>Reconnect Drive</button></div></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PERSONALIZATION</span><h2>Appearance & experience</h2><p>Make your workspace feel the way you like.</p></div><span className="settings-icon violet"><Files size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Default file view</strong><small>Choose how files open across your workspace.</small></span><select value={view} onChange={e=>{const v=e.target.value as 'grid'|'list';setView(v);saveSetting('view',v)}}><option value="grid">Grid view</option><option value="list">List view</option></select></label>
 <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose the workspace appearance. System follows your device preference.</small></span><select value={theme} onChange={e=>updateAppearance({theme:e.target.value as AppearancePreferences['theme']})}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
 <div className="settings-preference-row"><span><strong>Accent colour</strong><small>Personalize buttons, active navigation and highlights.</small></span><div className="dv-accent-picker">{[['violet','#7655d9','Violet'],['blue','#2878d0','Blue'],['indigo','#4f46e5','Indigo'],['emerald','#15966b','Emerald'],['rose','#df5278','Rose'],['orange','#d97706','Orange'],['teal','#0d9488','Teal']].map(([name,color,label])=><button type="button" key={name} title={label} aria-label={`${label} accent`} aria-pressed={accent===name} className={accent===name?'active':''} style={{'--swatch':color} as React.CSSProperties} onClick={()=>updateAppearance({accent:name as AppearancePreferences['accent']})}/>)}</div></div>
 <label className="settings-preference-row"><span><strong>Custom accent</strong><small>Choose any brand colour using the colour picker.</small></span><input aria-label="Custom accent colour" className="dv-colour-input" type="color" value={customAccent} onChange={e=>updateAppearance({accent:'custom',customAccent:e.target.value})}/></label>
 <label className="settings-preference-row"><span><strong>Interface density</strong><small>Adjust spacing in file lists and panels.</small></span><select value={density} onChange={e=>updateAppearance({density:e.target.value as AppearancePreferences['density']})}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
 <label className="settings-preference-row"><span><strong>Font size</strong><small>Adjust the overall interface text scale.</small></span><select value={fontSize} onChange={e=>updateAppearance({fontSize:e.target.value as AppearancePreferences['fontSize']})}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
 <label className="settings-preference-row"><span><strong>Corner style</strong><small>Choose the shape of cards and controls.</small></span><select value={corners} onChange={e=>updateAppearance({corners:e.target.value as AppearancePreferences['corners']})}><option value="rounded">Rounded</option><option value="sharp">Sharp</option></select></label>
 <label className="settings-preference-row"><span><strong>Sidebar</strong><small>Choose your preferred navigation width.</small></span><select value={sidebar} onChange={e=>updateAppearance({sidebar:e.target.value as AppearancePreferences['sidebar']})}><option value="expanded">Expanded</option><option value="collapsed">Collapsed</option></select></label>
 <div className="settings-preference-row"><span><strong>Reset appearance</strong><small>Restore the original Doc Vault appearance.</small></span><button type="button" className="library-secondary" onClick={()=>updateAppearance({theme:'light',accent:'violet',customAccent:'#7655d9',density:'comfortable',fontSize:'medium',corners:'rounded',sidebar:'expanded'})}>Reset to default</button></div>
 <label className="settings-preference-row"><span><strong>Default sorting</strong><small>Preferred file sorting order.</small></span><select value={sortBy} onChange={e=>{setSortBy(e.target.value);saveSetting('sort',e.target.value)}}><option value="modified">Last modified</option><option value="name">Name</option></select></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">UPLOAD EXPERIENCE</span><h2>Upload preferences</h2><p>Choose how Doc Vault responds to upload activity.</p></div><span className="settings-icon violet"><Cloud size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Upload completion notifications</strong><small>Show a notification when an upload finishes.</small></span><input type="checkbox" checked={uploadNotice} onChange={e=>{setUploadNotice(e.target.checked);saveSetting('upload-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Upload failure alerts</strong><small>Show an alert when an upload fails.</small></span><input type="checkbox" checked={failureNotice} onChange={e=>{setFailureNotice(e.target.checked);saveSetting('failure-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Duplicate file warning</strong><small>Preference for warning before uploading a possible duplicate.</small></span><input type="checkbox" checked={duplicateWarning} onChange={e=>{setDuplicateWarning(e.target.checked);saveSetting('duplicate-warning',String(e.target.checked))}}/></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">SECURITY CENTER</span><h2>Settings lock & sound</h2><p>Unlock Settings automatically when your microphone detects a finger snap.</p></div><span className="settings-icon green"><LockKeyhole size={20}/></span></div>
 <div className="settings-preference-row"><span><strong>Require finger-snap unlock</strong><small>When enabled, Settings listens for a real finger snap each time you open it. Microphone access is required.</small></span><input type="checkbox" checked={settingsLock} onChange={e=>{const enabled=e.target.checked;setSettingsLock(enabled);localStorage.setItem(settingsLockKey,String(enabled));setSettingsUnlocked(true);setMessage(enabled?'Settings lock enabled. It will be required the next time you open Settings.':'Settings lock disabled.')}}/></div>
 <div className="settings-preference-row"><span><strong>Finger-snap confirmation sound</strong><small>Play a short sound effect after the microphone detects your snap.</small></span><input type="checkbox" checked={snapSound} onChange={e=>{setSnapSound(e.target.checked);localStorage.setItem(settingsSoundKey,String(e.target.checked));setMessage('Unlock sound preference saved.')}}/></div>
 <label className="settings-preference-row"><span><strong>Snap volume</strong><small>Adjust the unlock sound volume.</small></span><input aria-label="Snap volume" type="range" min="0" max="100" value={soundVolume} onChange={e=>{const v=Number(e.target.value);setSoundVolume(v);localStorage.setItem(keyFor(userEmail,'sound-volume'),String(v))}} onMouseUp={playSnap} onTouchEnd={playSnap}/></label>
 <label className="settings-preference-row"><span><strong>Auto-lock preference</strong><small>Automatically require finger-snap verification again after inactivity while Settings is open.</small></span><select value={autoLock} onChange={e=>{setAutoLock(e.target.value);saveSetting('auto-lock',e.target.value)}}><option value="0">Never</option><option value="1">1 minute</option><option value="5">5 minutes</option><option value="15">15 minutes</option></select></label>
 <div className="settings-preference-row"><span><strong>Hidden Vault PIN</strong><small>{localStorage.getItem(pinStorageKey)?'A PIN is configured for this browser. Verify your face to reset it.':'No PIN has been configured yet.'}</small></span><FaceUnlockButton email={userEmail} onSuccess={()=>{playSnap();localStorage.removeItem(pinStorageKey);localStorage.removeItem(pinLengthStorageKey);setVaultPin('');setVaultPinConfirm('');setNewPinLength(4);setActivePinTarget('primary');setVaultPinError('');setMessage('Face verified. Your old PIN has been reset. Open Hidden Vault to create a new PIN.')}}/></div>
 <div className="settings-preference-row"><span><strong>Biometric profile</strong><small>Manage the face profile registered on this browser and device.</small></span></div><FaceSettings email={userEmail}/></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PRIVACY</span><h2>Local data controls</h2><p>Manage organization labels stored in this browser.</p></div><span className="settings-icon green"><ShieldCheck size={20}/></span></div><div className="settings-preference-row"><span><strong>Clear local organization labels</strong><small>Remove Favorites, Pinned and Hidden Vault labels for this account on this browser.</small></span><button className="library-danger" onClick={()=>{if(!window.confirm('Clear all Favorites, Pinned and Hidden Vault labels for this account on this browser?'))return;['favorites','pinned','hidden'].forEach(k=>localStorage.removeItem(keyFor(userEmail,k)));setFavorites([]);setPinned([]);setHidden([]);setMessage('Local organization labels cleared.')}}>Clear labels</button></div></section>
 </div><aside className="settings-side-column"><section className="settings-side-card settings-help-card"><span className="settings-side-icon"><Cloud size={20}/></span><h3>Doc Vault workspace</h3><p>Your files remain in Google Drive. Doc Vault manages the workspace experience and local organization preferences.</p><div className="settings-mini-stat"><span>Connection</span><strong>Connected</strong></div><div className="settings-mini-stat"><span>Preferences</span><strong>Saved locally</strong></div></section><section className="settings-side-card"><h3>Security status</h3><p>{settingsLock?'Settings access is protected by microphone-based finger-snap detection.':'Settings access lock is currently disabled.'}</p><div className="settings-mini-stat"><span>Unlock sound</span><strong>{snapSound?'Finger snap on':'Muted'}</strong></div><div className="settings-mini-stat"><span>Vault PIN</span><strong>{localStorage.getItem(pinStorageKey)?'Configured':'Not configured'}</strong></div></section><section className="settings-side-card"><h3>Storage & account</h3><p>Google Drive remains the source of truth for file storage. Storage totals should be read from Drive metadata rather than estimated in this browser.</p><button className="library-secondary" onClick={onReconnect}>Reconnect Google Drive</button></section></aside></div>{message&&<div className="settings-feedback" role="status">{message}</div>}</section>
 return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1><Icon size={25}/> {info.title}</h1><p>{info.subtitle}</p></div><div className="library-heading-actions">{page==='hidden'&&<button className="library-secondary" onClick={()=>setVaultUnlocked(false)}><LockKeyhole size={15}/> Lock vault</button>}<button className="library-secondary" onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div>
 <div className="library-toolbar"><label><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${info.title.toLowerCase()}…`}/></label><div><button className={view==='grid'?'active':''} onClick={()=>setView('grid')}>Grid</button><button className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div></div>
 {page==='shared'&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:12,margin:'16px 0'}}><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared items</span><strong>{files.length}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared by</span><strong>{new Set(files.map(f=>f.sharingUser?.emailAddress||f.owners?.[0]?.emailAddress).filter(Boolean)).size}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Folders</span><strong>{files.filter(f=>f.mimeType===folderMime).length}</strong></div></div><div style={{display:'flex',flexWrap:'wrap',gap:10,margin:'0 0 16px'}}><select aria-label="Filter shared files by type" value={sharedTypeFilter} onChange={e=>setSharedTypeFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All file types</option><option value="folders">Folders</option><option value="images">Images</option><option value="videos">Videos</option><option value="pdfs">PDFs</option><option value="files">Other files</option></select><select aria-label="Filter shared files by permission" value={sharedRoleFilter} onChange={e=>setSharedRoleFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All permissions</option><option value="reader">Viewer</option><option value="commenter">Commenter</option><option value="writer">Editor</option><option value="owner">Owner</option></select><select aria-label="Sort shared files" value={sharedSort} onChange={e=>setSharedSort(e.target.value as typeof sharedSort)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="shared">Sort: Recently shared</option><option value="modified">Recently modified</option><option value="name">Name</option><option value="size">Largest first</option></select></div></>}
 {visible.length>0&&page!=='trash'&&<div className="bulk-selection-row">
 <label className="bulk-select-all"><input type="checkbox" checked={visible.length>0&&visible.every(file=>selected.includes(file.id))} onChange={e=>setSelected(e.target.checked?visible.map(file=>file.id):[])} /> Select all</label>
 {selected.length>0&&<div className="bulk-action-toolbar"><strong>{selected.length} selected</strong>
 <button onClick={()=>void runBulk('download')} disabled={bulkBusy}>Open / Download</button>{page!=='shared'&&<button onClick={()=>void runBulk('move')} disabled={bulkBusy}>Move</button>}<button onClick={()=>void runBulk('favorite')} disabled={bulkBusy}>Favourite</button><button onClick={()=>void runBulk('pin')} disabled={bulkBusy}>Pin</button><button onClick={()=>void runBulk('hide')} disabled={bulkBusy}>Hide</button>{page!=='shared'&&<button className="bulk-delete" onClick={()=>void runBulk('trash')} disabled={bulkBusy}>Delete</button>}<button className="bulk-clear" onClick={()=>setSelected([])}>Clear</button></div>}</div>}
 {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span>{/sign in again|denied|permission/i.test(error)&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}{message&&<div className="drive-feedback success">{message}</div>}
 {loading?<div className="drive-state">Loading {info.title.toLowerCase()}…</div>:visible.length===0?<div className="drive-state empty"><Icon size={26}/><strong>{page==='favorites'?'No favorites yet':page==='pinned'?'Nothing pinned':page==='hidden'?'Your Hidden Vault is empty':page==='trash'?'Trash is empty':page==='shared'?'No items shared with you':'No recent items found'}</strong><span>{page==='favorites'||page==='pinned'||page==='hidden'?'Open My files and use the item menu to organize files.':'Try refreshing or changing your search.'}</span></div>:<div className={view==='grid'?'library-grid':'library-list'}>{visible.map(file=><article className={`library-item ${selected.includes(file.id)?"is-selected":""}`} key={file.id}><label className="bulk-item-check" aria-label={`Select ${file.name}`}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggleSelected(file.id)}/></label><div className="library-item-icon"><FileTypeIcon file={file}/></div><div className="library-item-main"><strong title={file.name}>{file.name}{page==='favorites'&&<Heart size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#dc6488'}}/>}{page==='pinned'&&<Pin size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#7650d8'}}/>}</strong><small>{file.mimeType===folderMime?'Folder':file.mimeType} · {niceDate(file.modifiedTime)}{page==='shared'?` · Shared ${niceDate(file.sharedWithMeTime||file.modifiedTime)}`:''}</small>{page==='shared'&&<small style={{display:'block',marginTop:4,color:'#64748b'}}>From: {file.sharingUser?.displayName||file.owners?.[0]?.displayName||file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress||'Owner details unavailable'}{(file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress)?` (${file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress})`:''} · Access: {({reader:'Viewer',commenter:'Commenter',writer:'Editor',owner:'Owner'} as Record<string,string>)[file.permissions?.[0]?.role||'']||'Not provided by Google'}</small>}</div><div className="library-item-actions">{page==='trash'?<><button title="Restore" onClick={()=>void trashAction(file,'restore')} disabled={busy===file.id}><RotateCcw size={16}/></button><button title="Permanently delete" onClick={()=>void trashAction(file,'delete')} disabled={busy===file.id}><XCircle size={16}/></button></>:<><button title="Open in Drive" onClick={()=>openFile(file)}><ExternalLink size={16}/></button><button title={favorites.includes(file.id)?'Remove favorite':'Add favorite'} onClick={()=>toggle('favorites',file)}><Heart size={16} fill={favorites.includes(file.id)?'currentColor':'none'}/></button><button title={pinned.includes(file.id)?'Unpin':'Pin'} onClick={()=>toggle('pinned',file)}><Pin size={16}/></button><button title={hidden.includes(file.id)?'Unhide':'Hide'} onClick={()=>toggle('hidden',file)}>{hidden.includes(file.id)?<Eye size={16}/>:<EyeOff size={16}/>}</button></>}</div></article>)}</div>}</section>
}
+bytesToBase64(new Uint8Array(bits))}
async function verifyPin(pin:string,stored:string){if(!stored.startsWith('pbkdf2
function niceDate(value?:string){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(d)}
function openFile(file:DriveFile){const url=file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`;window.open(url,'_blank','noopener,noreferrer')}

// Uses the user's supplied original artwork for recognizable file-type icons.
function FileTypeIcon({file}:{file:DriveFile}){
 const name=file.name.toLowerCase()
 const mime=file.mimeType.toLowerCase()
 let icon=''
 if(mime===folderMime) icon='folder.webp'
 else if(mime==='application/pdf'||name.endsWith('.pdf')) icon='pdf.png'
 else if(/wordprocessingml|msword/.test(mime)||/\.(doc|docx)$/.test(name)) icon='word.png'
 else if(/spreadsheetml|ms-excel/.test(mime)||/\.(xls|xlsx|csv)$/.test(name)) icon='excel.png'
 else if(/presentationml|ms-powerpoint/.test(mime)||/\.(ppt|pptx)$/.test(name)) icon='powerpoint.png'
 else if(/zip|compressed/.test(mime)||/\.(zip|rar|7z)$/.test(name)) icon='zip.webp'
 else if(mime==='application/vnd.google-apps.form'||mime==='application/vnd.google-apps.forms') icon='google-forms.webp'
 else if(mime==='application/vnd.google-apps.video'||mime.startsWith('video/')) icon='google-vids.webp'
 else if(mime==='text/html'||name.endsWith('.html')||name.endsWith('.htm')) icon='html.webp'
 else if(mime==='text/css'||name.endsWith('.css')) icon='css.webp'
 else if(/inkscape/.test(mime)||name.endsWith('.svg')||name.endsWith('.ai')) icon='inkscape.png'
 else if(/oxps|xps/.test(mime)||/\.(oxps|xps)$/.test(name)) icon='oxps.webp'
 else if(/sqlite|database/.test(mime)||/\.(db|sqlite|sqlite3)$/.test(name)) icon='database.webp'
 if(!icon)return <FileIcon size={23}/>
 return <img src={`/file-type-icons/${icon}`} alt="" aria-hidden="true" style={{width:42,height:42,objectFit:'contain',display:'block',flexShrink:0}}/>
}
const pageInfo:Record<PageKey,{title:string;subtitle:string;icon:any}> = {recent:{title:'Recent',subtitle:'Your latest files and folders, sorted by last modification.',icon:Clock3},favorites:{title:'Favorites',subtitle:'Files you have marked as favorites on this device.',icon:Heart},pinned:{title:'Pinned',subtitle:'Keep important Drive items close at hand.',icon:Pin},shared:{title:'Shared with me',subtitle:'Files and folders shared with your Google account.',icon:Share2},trash:{title:'Trash',subtitle:'Restore items or permanently delete them from Google Drive.',icon:Trash2},hidden:{title:'Hidden vault',subtitle:'Items hidden from your regular Doc Vault workspace.',icon:LockKeyhole},settings:{title:'Settings',subtitle:'Manage your Doc Vault workspace preferences.',icon:Settings}}
export default function LibraryPage({page,userEmail,onReconnect}:{page:PageKey;userEmail:string;onReconnect:()=>void}){
 const [files,setFiles]=useState<DriveFile[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[query,setQuery]=useState(''),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[view,setView]=useState<'grid'|'list'>(()=>(localStorage.getItem(keyFor(userEmail,'view') as string)||'grid') as 'grid'|'list')
 const [favorites,setFavorites]=useState<string[]>(()=>readIds(userEmail,'favorites')),[pinned,setPinned]=useState<string[]>(()=>readIds(userEmail,'pinned')),[hidden,setHidden]=useState<string[]>(()=>readIds(userEmail,'hidden'))
 const loadRequestRef=useRef(0)
 const [selected,setSelected]=useState<string[]>([])
 const [sharedTypeFilter,setSharedTypeFilter]=useState('all')
 const [sharedRoleFilter,setSharedRoleFilter]=useState('all')
 const [sharedSort,setSharedSort]=useState<'shared'|'modified'|'name'|'size'>('shared')
 const [bulkBusy,setBulkBusy]=useState(false)
 const [vaultPin,setVaultPin]=useState(''),[vaultPinConfirm,setVaultPinConfirm]=useState(''),[vaultPinError,setVaultPinError]=useState(''),[vaultUnlocked,setVaultUnlocked]=useState(false),[vaultPinBusy,setVaultPinBusy]=useState(false)
 const [newPinLength,setNewPinLength]=useState<4|6>(4)
 const [activePinTarget,setActivePinTarget]=useState<'primary'|'confirm'>('primary')
 const settingsLockKey=`docvault:settings-lock:${userEmail}`
 const settingsSoundKey=`docvault:settings-sound:${userEmail}`
 const [settingsUnlocked,setSettingsUnlocked]=useState(false)
 const [snapListenStatus,setSnapListenStatus]=useState<'idle'|'requesting'|'listening'|'denied'|'error'>('idle')
 const [snapDetected,setSnapDetected]=useState(false)
 const snapStreamRef=useRef<MediaStream|null>(null)
 const [settingsLock,setSettingsLock]=useState(()=>localStorage.getItem(settingsLockKey)==='true')
 const [snapSound,setSnapSound]=useState(()=>localStorage.getItem(settingsSoundKey)!=='false')
 const [theme,setTheme]=useState(()=>readAppearance().theme)
 const [density,setDensity]=useState(()=>readAppearance().density)
 const [accent,setAccent]=useState(()=>readAppearance().accent)
 const [customAccent,setCustomAccent]=useState(()=>readAppearance().customAccent)
 const [fontSize,setFontSize]=useState(()=>readAppearance().fontSize)
 const [corners,setCorners]=useState(()=>readAppearance().corners)
 const [sidebar,setSidebar]=useState(()=>readAppearance().sidebar)
 const updateAppearance=(patch:Partial<AppearancePreferences>)=>{const next={...readAppearance(),theme,density,accent,customAccent,fontSize,corners,sidebar,...patch};setTheme(next.theme);setDensity(next.density);setAccent(next.accent);setCustomAccent(next.customAccent);setFontSize(next.fontSize);setCorners(next.corners);setSidebar(next.sidebar);saveAppearance(next);Object.entries(next).forEach(([key,value])=>localStorage.setItem(keyFor(userEmail,`appearance-${key}`),String(value)));localStorage.setItem(keyFor(userEmail,'theme'),next.theme);localStorage.setItem(keyFor(userEmail,'accent'),next.accent);localStorage.setItem(keyFor(userEmail,'density'),next.density);setMessage('Appearance preference saved on this browser.')} 
 const [sortBy,setSortBy]=useState(()=>localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
 const [uploadNotice,setUploadNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
 const [failureNotice,setFailureNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
 const [duplicateWarning,setDuplicateWarning]=useState(()=>localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
 const [autoLock,setAutoLock]=useState(()=>localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
 const [soundVolume,setSoundVolume]=useState(()=>Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))||'55'))
 const saveSetting=(kind:string,value:string)=>{localStorage.setItem(keyFor(userEmail,kind),value);setMessage('Preference saved on this browser.')}
 const playSnap=()=>{if(!snapSound)return;try{const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext;if(!AudioContextClass)return;const ctx=new AudioContextClass();const now=ctx.currentTime;const gain=ctx.createGain();const osc=ctx.createOscillator();osc.type='triangle';osc.frequency.setValueAtTime(1450,now);osc.frequency.exponentialRampToValueAtTime(520,now+0.055);gain.gain.setValueAtTime(Math.max(.001,soundVolume/100*.16),now);gain.gain.exponentialRampToValueAtTime(.001,now+0.085);osc.connect(gain);gain.connect(ctx.destination);osc.start(now);osc.stop(now+.09);osc.onended=()=>void ctx.close()}catch{}}
 const pinStorageKey=`docvault:hidden-pin:${userEmail}`
 const pinLengthStorageKey=`docvault:hidden-pin-length:${userEmail}`
 const storedPin=localStorage.getItem(pinStorageKey)
 const activePinLength=(Number(localStorage.getItem(pinLengthStorageKey))===4?4:6) as 4|6
 async function submitVaultPin(){
  setVaultPinError('')
  const requiredLength=storedPin?activePinLength:newPinLength
  const currentValue=activePinTarget==='confirm'?vaultPinConfirm:vaultPin
  if(currentValue.length!==requiredLength){setVaultPinError(`Enter all ${requiredLength} PIN digits.`);return}
  if(!storedPin&&activePinTarget==='primary'){setActivePinTarget('confirm');setVaultPinConfirm('');return}
  setVaultPinBusy(true)
  try{
   if(!storedPin){if(vaultPin!==vaultPinConfirm){setVaultPinError('The PIN entries do not match. Please enter the confirmation again.');setVaultPinConfirm('');setActivePinTarget('confirm');return}localStorage.setItem(pinStorageKey,await hashPin(vaultPin));localStorage.setItem(pinLengthStorageKey,String(requiredLength));setVaultUnlocked(true);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}
   else if(await hashPin(vaultPin)===storedPin){setVaultUnlocked(true);setVaultPin('')}
   else setVaultPinError('Incorrect PIN. Please try again.')
  }catch{setVaultPinError('Could not securely verify the PIN in this browser.')}finally{setVaultPinBusy(false)}
 }
 useEffect(()=>{setVaultUnlocked(false);setVaultPin('');setVaultPinConfirm('');setVaultPinError('')},[userEmail,page])
 useEffect(()=>{if(page==='settings'){setSettingsLock(localStorage.getItem(settingsLockKey)==='true');setSnapSound(localStorage.getItem(settingsSoundKey)!=='false');setSettingsUnlocked(localStorage.getItem(settingsLockKey)!=='true')}else setSettingsUnlocked(false)},[userEmail,page])
 useEffect(()=>{
  if(page!=='settings'||!settingsLock||settingsUnlocked){setSnapListenStatus('idle');setSnapDetected(false);return}
  let cancelled=false
  let audioContext:AudioContext|null=null
  let animationFrame=0
  let stream:MediaStream|null=null
  let previousRms=0
  let lastDetection=0
  const stop=()=>{cancelAnimationFrame(animationFrame);stream?.getTracks().forEach(track=>track.stop());if(audioContext&&audioContext.state!=='closed')void audioContext.close();if(snapStreamRef.current===stream)snapStreamRef.current=null}
  const start=async()=>{
   if(!navigator.mediaDevices?.getUserMedia){setSnapListenStatus('error');return}
   setSnapListenStatus('requesting')
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
    if(cancelled){stream.getTracks().forEach(track=>track.stop());return}
    snapStreamRef.current=stream
    const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext
    if(!AudioContextClass)throw new Error('Audio detection is not supported in this browser.')
    audioContext=new AudioContextClass()
    if(audioContext.state==='suspended')await audioContext.resume()
    const source=audioContext.createMediaStreamSource(stream)
    const analyser=audioContext.createAnalyser()
    // Short analysis windows help distinguish a sharp finger-snap transient from speech.
    analyser.fftSize=1024
    analyser.smoothingTimeConstant=0.04
    source.connect(analyser)
    const timeData=new Float32Array(analyser.fftSize)
    const frequencyData=new Uint8Array(analyser.frequencyBinCount)
    setSnapListenStatus('listening')
    const detect=()=>{
     if(cancelled||!audioContext)return
     analyser.getFloatTimeDomainData(timeData)
     analyser.getByteFrequencyData(frequencyData)
     let sum=0,peak=0
     for(let i=0;i<timeData.length;i++){const value=Math.abs(timeData[i]);sum+=value*value;if(value>peak)peak=value}
     const rms=Math.sqrt(sum/timeData.length)
     let low=0,mid=0,high=0,total=0
     for(let i=1;i<frequencyData.length;i++){
      const value=frequencyData[i];total+=value
      const hz=i*audioContext.sampleRate/analyser.fftSize
      if(hz<1400)low+=value
      else if(hz<3000)mid+=value
      else if(hz<9000)high+=value
     }
     const highRatio=total?high/total:0
     const lowRatio=total?low/total:1
     const crestFactor=rms?peak/rms:0
     const now=performance.now()
     // Use a more microphone-tolerant snap heuristic: a short transient peak,
     // elevated high-frequency energy, and a fast rise above the adaptive noise floor.
     // Browser microphones vary widely, so avoid overly strict fixed thresholds.
     const sharpSnap=peak>.10&&rms>.012&&rms>Math.max(.012,previousRms*1.55)&&highRatio>.34&&high>mid*.40&&lowRatio<.48&&crestFactor>2.35
     if(sharpSnap&&now-lastDetection>1400){
      lastDetection=now
      setSnapDetected(true)
      playSnap()
      setTimeout(()=>{if(!cancelled){setSettingsUnlocked(true);setMessage('Finger snap detected. Settings unlocked.')}},650)
      return
     }
     previousRms=previousRms*.82+rms*.18
     animationFrame=requestAnimationFrame(detect)
    }
    animationFrame=requestAnimationFrame(detect)
   }catch(error){
    if(cancelled)return
    const name=(error as DOMException)?.name
    setSnapListenStatus(name==='NotAllowedError'||name==='PermissionDeniedError'?'denied':'error')
   }
  }
  void start()
  return()=>{cancelled=true;stop()}
 },[page,settingsLock,settingsUnlocked])
 useEffect(()=>{applyAppearance({...readAppearance(),theme,accent,density,customAccent,fontSize,corners,sidebar})},[theme,accent,density,customAccent,fontSize,corners,sidebar])
 useEffect(()=>{if(page!=='settings'||!settingsLock||!settingsUnlocked||autoLock==='0')return;const timeoutMs=Number(autoLock)*60_000;let timer:number;const lock=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>setSettingsUnlocked(false),timeoutMs)};const events=['pointerdown','keydown','touchstart','mousemove'];events.forEach(event=>window.addEventListener(event,lock,{passive:true}));lock();return()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,lock))}},[page,settingsLock,settingsUnlocked,autoLock])
 useEffect(()=>{if(page==='hidden'&&!storedPin&&activePinTarget==='primary'&&vaultPin.length===newPinLength){setActivePinTarget('confirm')}},[page,storedPin,activePinTarget,vaultPin,newPinLength])
 useEffect(()=>{
  if(page!=='hidden'||vaultUnlocked)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.ctrlKey||event.altKey||event.metaKey)return
   const target=event.target as HTMLElement|null
   if(target&&(['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return
   const isConfirm=!storedPin&&activePinTarget==='confirm'
   const current=isConfirm?vaultPinConfirm:vaultPin
   const setter=isConfirm?setVaultPinConfirm:setVaultPin
   const limit=storedPin?activePinLength:newPinLength
   if(/^\d$/.test(event.key)){event.preventDefault();if(current.length<limit)setter(current+event.key)}
   else if(event.key==='Backspace'){event.preventDefault();setter(current.slice(0,-1))}
   else if(event.key==='Escape'){event.preventDefault();setter('')}
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 },[page,vaultUnlocked,activePinTarget,vaultPin,vaultPinConfirm,storedPin,activePinLength,newPinLength])
 const mode:DriveListMode=page==='shared'?'shared':page==='trash'?'trash':'recent'
 const load=useCallback(async()=>{const requestId=++loadRequestRef.current;setLoading(true);setError('');setMessage('');try{let token:string|undefined;const all:DriveFile[]=[];const seen=new Set<string>();do{const result=await listDriveFiles(token,undefined,query.trim()||undefined,true,mode);if(requestId!==loadRequestRef.current)return;for(const f of result.files){if(f.id&&!seen.has(f.id)){seen.add(f.id);all.push(f)}}token=result.nextPageToken}while(token);if(requestId!==loadRequestRef.current)return;all.sort((a,b)=>sortBy==='name'?a.name.localeCompare(b.name):new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime());setFiles(all)}catch(e){if(requestId!==loadRequestRef.current)return;const m=e instanceof Error?e.message:'Could not load this section.';setError(m)}finally{if(requestId===loadRequestRef.current)setLoading(false)}},[mode,query,sortBy])
 useEffect(()=>{const base=readAppearance();const get=(key:string)=>localStorage.getItem(keyFor(userEmail,`appearance-${key}`));setTheme((get('theme')||localStorage.getItem(keyFor(userEmail,'theme'))||base.theme) as AppearancePreferences['theme']);setAccent((get('accent')||localStorage.getItem(keyFor(userEmail,'accent'))||base.accent) as AppearancePreferences['accent']);setCustomAccent(get('customAccent')||base.customAccent);setDensity((get('density')||localStorage.getItem(keyFor(userEmail,'density'))||base.density) as AppearancePreferences['density']);setFontSize((get('fontSize')||base.fontSize) as AppearancePreferences['fontSize']);setCorners((get('corners')||base.corners) as AppearancePreferences['corners']);setSidebar((get('sidebar')||base.sidebar) as AppearancePreferences['sidebar'])},[userEmail])
 useEffect(()=>{if(page!=='settings')void load()},[load,page])
 useEffect(()=>{
  setFavorites(readIds(userEmail,'favorites'))
  setPinned(readIds(userEmail,'pinned'))
  setHidden(readIds(userEmail,'hidden'))
  setView((localStorage.getItem(keyFor(userEmail,'view'))||'grid') as 'grid'|'list')
  setSortBy(localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
  setUploadNotice(localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
  setFailureNotice(localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
  setDuplicateWarning(localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
  setAutoLock(localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
  const savedVolume=Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))??'55')
  setSoundVolume(Number.isFinite(savedVolume)?Math.min(100,Math.max(0,savedVolume)):55)
 },[userEmail])
 useEffect(()=>{setSelected([])},[page,query,files])
 const ids=page==='favorites'?favorites:page==='pinned'?pinned:page==='hidden'?hidden:[]
 const visible=useMemo(()=>{let list=page==='favorites'||page==='pinned'||page==='hidden'?files.filter(f=>ids.includes(f.id)):files;if(page==='recent')list=list.filter(f=>!hidden.includes(f.id));list=list.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));if(page==='favorites'||page==='pinned'){list=[...list].sort((a,b)=>ids.indexOf(b.id)-ids.indexOf(a.id))}if(page==='shared'){if(sharedTypeFilter!=='all')list=list.filter(f=>sharedTypeFilter==='folders'?f.mimeType===folderMime:sharedTypeFilter==='images'?f.mimeType.startsWith('image/'):sharedTypeFilter==='videos'?f.mimeType.startsWith('video/'):sharedTypeFilter==='pdfs'?f.mimeType==='application/pdf':f.mimeType!==folderMime);if(sharedRoleFilter!=='all')list=list.filter(f=>(f.permissions||[]).some(p=>p.role===sharedRoleFilter));list=[...list].sort((a,b)=>sharedSort==='name'?a.name.localeCompare(b.name):sharedSort==='size'?Number(b.size||0)-Number(a.size||0):sharedSort==='modified'?new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime():Date.parse(String(b.sharedWithMeTime||b.modifiedTime||''))-Date.parse(String(a.sharedWithMeTime||a.modifiedTime||'')))}return list},[files,page,ids,query,hidden,sharedTypeFilter,sharedRoleFilter,sharedSort])
 const toggle=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden;const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id];writeIds(userEmail,kind,next);if(kind==='favorites')setFavorites(next);if(kind==='pinned')setPinned(next);if(kind==='hidden')setHidden(next);setMessage(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)}
 async function trashAction(file:DriveFile,action:'restore'|'delete'){if(action==='delete'&&!window.confirm(`Permanently delete “${file.name}”? This cannot be undone.`))return;setBusy(file.id);setError('');try{await performDriveAction(action,file.id);setFiles(current=>current.filter(f=>f.id!==file.id));setMessage(action==='restore'?`Restored “${file.name}”.`:`Permanently deleted “${file.name}”.`)}catch(e){setError(e instanceof Error?e.message:'The action failed.')}finally{setBusy('')}}

 const selectedFiles=visible.filter(file=>selected.includes(file.id))
 const toggleSelected=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
 const bulkLabel=(kind:'favorites'|'pinned'|'hidden')=>{
  const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden
  const add=selectedFiles.filter(file=>!current.includes(file.id)).map(file=>file.id)
  const remove=selectedFiles.filter(file=>current.includes(file.id)).map(file=>file.id)
  const next=[...current.filter(id=>!remove.includes(id)),...add]
  writeIds(userEmail,kind,next)
  if(kind==='favorites')setFavorites(next);else if(kind==='pinned')setPinned(next);else setHidden(next)
  setMessage(`${selectedFiles.length} item(s) updated in ${kind}.`)
  setSelected([])
 }
 const runBulk=async(action:'download'|'favorite'|'pin'|'hide'|'trash'|'move')=>{
  if(!selectedFiles.length)return
  if(action==='favorite'||action==='pin'||action==='hide'){bulkLabel(action==='favorite'?'favorites':action==='pin'?'pinned':'hidden');return}
  if(action==='download'){selectedFiles.forEach(file=>openFile(file));setMessage(`Opened ${selectedFiles.length} item(s) in Google Drive for download.`);setSelected([]);return}
  if(action==='trash'){
   if(!window.confirm(`Move ${selectedFiles.length} selected item(s) to Trash?`))return
   setBulkBusy(true)
   try{for(const file of selectedFiles)await performDriveAction('trash',file.id);setFiles(current=>current.filter(file=>!selected.includes(file.id)));setMessage(`${selectedFiles.length} item(s) moved to Trash.`);setSelected([])}
   catch(e){setError(e instanceof Error?e.message:'Some items could not be moved to Trash.')}
   finally{setBulkBusy(false)}
   return
  }
  const destinationFolderId=window.prompt('Enter the destination Google Drive folder ID:')
  if(!destinationFolderId)return
  setBulkBusy(true)
  try{for(const file of selectedFiles)await performDriveAction('move',file.id,{destinationFolderId});setMessage(`${selectedFiles.length} item(s) moved.`);setSelected([]);await load()}
  catch(e){setError(e instanceof Error?e.message:'Some items could not be moved.')}
  finally{setBulkBusy(false)}
 }

 function renderPinPad(value:string,setValue:(value:string)=>void,label:string,length:4|6){
  const targetKey=label==='CONFIRM PIN'?'confirm':'primary'
  const inputId=`vault-pin-input-${label.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`
  return <div className="vault-keypad-group">
   <span className="vault-keypad-label">{label}</span>
   <div className="vault-pin-slots" onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}}>
    {Array.from({length},(_,i)=><button type="button" key={i} className={`vault-pin-slot ${i<value.length?'filled':''} ${i===value.length?'current':''}`} onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}} aria-label={`PIN digit ${i+1}`}>{i<value.length?'•':''}</button>)}
   </div>
   <input id={inputId} className="vault-pin-keyboard-input" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={value} maxLength={length} aria-label={label} onFocus={()=>setActivePinTarget(targetKey)} onChange={e=>setValue(e.target.value.replace(/\D/g,'').slice(0,length))}/>
   <div className="vault-keypad">
    {['1','2','3','4','5','6','7','8','9','clear','0','back'].map(key=><button type="button" key={key} className={key==='clear'||key==='back'?'utility':''} onClick={()=>setValue(key==='clear'?'':key==='back'?value.slice(0,-1):value.length<length?value+key:value)}>{key==='clear'?'Clear':key==='back'?'⌫':key}</button>)}
   </div>
  </div>
 }

 const info=pageInfo[page],Icon=info.icon
 if(page==='hidden'&&!vaultUnlocked)return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">PRIVATE WORKSPACE</p><h1><LockKeyhole size={25}/> Hidden Vault</h1><p>{storedPin?'Enter your PIN to unlock hidden items.':'Create a PIN to protect your Hidden Vault.'}</p></div></div><div className="library-settings-card vault-pin-card"><div className="vault-lock-mark"><ShieldCheck size={30}/></div><h2>{storedPin?'Unlock Hidden Vault':'Set your Hidden Vault PIN'}</h2><p>Your PIN is stored as a one-way hash in this browser. It is an app access lock, not file encryption.</p><FaceUnlockButton email={userEmail} onSuccess={()=>setVaultUnlocked(true)}/>{!storedPin&&<div className="vault-pin-length-picker"><span>PIN length</span><button type="button" className={newPinLength===4?'active':''} onClick={()=>{setNewPinLength(4);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>4 digits</button><button type="button" className={newPinLength===6?'active':''} onClick={()=>{setNewPinLength(6);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>6 digits</button></div>}{renderPinPad(storedPin||activePinTarget==='primary'?vaultPin:vaultPinConfirm,storedPin||activePinTarget==='primary'?setVaultPin:setVaultPinConfirm,storedPin?'ENTER PIN':activePinTarget==='primary'?'CREATE PIN':'CONFIRM PIN',storedPin?activePinLength:newPinLength)}{vaultPinError&&<p className="library-message">{vaultPinError}</p>}<button className="library-primary vault-unlock-button" onClick={()=>void submitVaultPin()} disabled={vaultPinBusy}>{vaultPinBusy?'Please wait…':storedPin?'Unlock vault':activePinTarget==='primary'?'Continue to confirmation':'Confirm & create PIN'}</button></div></section>
 if(page==='settings'&&settingsLock&&!settingsUnlocked)return <section className="library-page settings-page settings-lock-screen"><div className={`settings-lock-card ${snapDetected?'snap-detected':''}`}><div className="settings-lock-topline"><span className="settings-lock-mark"><LockKeyhole size={25}/></span><span className="settings-lock-badge"><span/> PRIVATE AREA</span></div><span className="settings-kicker">DOC VAULT · SECURITY GATE</span><h1>Settings are locked</h1><p className="settings-lock-intro">To continue, make <strong>one sharp finger snap</strong> near your microphone.</p><div className={`snap-unlock-visual ${snapListenStatus==='listening'?'is-listening':''} ${snapDetected?'is-detected':''}`} aria-hidden="true"><div className="snap-visual-rings"><span/><span/><span/></div><div className="snap-visual-icon"><AudioLines size={32}/></div></div><div className="snap-instruction"><span className="snap-instruction-icon"><Mic size={16}/></span><span>{snapDetected?'SNAP RECOGNIZED':'MAKE ONE FINGER SNAP'}</span><span className="snap-live-dot"/></div><div className="snap-listen-status" role="status">{snapListenStatus==='requesting'?'Requesting microphone permission…':snapListenStatus==='listening'?'Microphone active · Waiting for a sharp finger snap':snapListenStatus==='denied'?'Microphone permission denied. Allow microphone access for localhost in your browser settings, then reopen Settings.':snapListenStatus==='error'?'Microphone unavailable. Check browser permissions and your input device, then reopen Settings.':'Preparing microphone…'}</div><div className="settings-lock-divider"/><small className="settings-lock-footnote">No clicking or button press is required. Voice and ordinary sounds are filtered; Settings opens when a snap-like sound is detected.</small></div></section>
 if(page==='settings')return <section className="library-page settings-page"><div className="library-heading"><div><p className="eyebrow">WORKSPACE CONTROL CENTER</p><h1><Settings size={25}/> Settings</h1><p>Personalize your Doc Vault experience and manage account security.</p></div><div className="settings-status-pill"><span/> All systems ready</div></div><div className="settings-layout"><div className="settings-main-column">
 <section className="settings-panel settings-profile-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">ACCOUNT</span><h2>Account & connection</h2><p>Your connected Google identity and Drive access.</p></div><span className="settings-icon"><ShieldCheck size={20}/></span></div><div className="settings-account-row"><div className="settings-account-avatar">{(userEmail[0]||'D').toUpperCase()}</div><div className="settings-account-copy"><strong>{userEmail.split('@')[0]||'Doc Vault user'}</strong><span>{userEmail}</span><small><i/> Google Drive connected</small></div><button className="library-secondary" onClick={onReconnect}>Reconnect Drive</button></div></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PERSONALIZATION</span><h2>Appearance & experience</h2><p>Make your workspace feel the way you like.</p></div><span className="settings-icon violet"><Files size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Default file view</strong><small>Choose how files open across your workspace.</small></span><select value={view} onChange={e=>{const v=e.target.value as 'grid'|'list';setView(v);saveSetting('view',v)}}><option value="grid">Grid view</option><option value="list">List view</option></select></label>
 <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose the workspace appearance. System follows your device preference.</small></span><select value={theme} onChange={e=>updateAppearance({theme:e.target.value as AppearancePreferences['theme']})}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
 <div className="settings-preference-row"><span><strong>Accent colour</strong><small>Personalize buttons, active navigation and highlights.</small></span><div className="dv-accent-picker">{[['violet','#7655d9','Violet'],['blue','#2878d0','Blue'],['indigo','#4f46e5','Indigo'],['emerald','#15966b','Emerald'],['rose','#df5278','Rose'],['orange','#d97706','Orange'],['teal','#0d9488','Teal']].map(([name,color,label])=><button type="button" key={name} title={label} aria-label={`${label} accent`} aria-pressed={accent===name} className={accent===name?'active':''} style={{'--swatch':color} as React.CSSProperties} onClick={()=>updateAppearance({accent:name as AppearancePreferences['accent']})}/>)}</div></div>
 <label className="settings-preference-row"><span><strong>Custom accent</strong><small>Choose any brand colour using the colour picker.</small></span><input aria-label="Custom accent colour" className="dv-colour-input" type="color" value={customAccent} onChange={e=>updateAppearance({accent:'custom',customAccent:e.target.value})}/></label>
 <label className="settings-preference-row"><span><strong>Interface density</strong><small>Adjust spacing in file lists and panels.</small></span><select value={density} onChange={e=>updateAppearance({density:e.target.value as AppearancePreferences['density']})}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
 <label className="settings-preference-row"><span><strong>Font size</strong><small>Adjust the overall interface text scale.</small></span><select value={fontSize} onChange={e=>updateAppearance({fontSize:e.target.value as AppearancePreferences['fontSize']})}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
 <label className="settings-preference-row"><span><strong>Corner style</strong><small>Choose the shape of cards and controls.</small></span><select value={corners} onChange={e=>updateAppearance({corners:e.target.value as AppearancePreferences['corners']})}><option value="rounded">Rounded</option><option value="sharp">Sharp</option></select></label>
 <label className="settings-preference-row"><span><strong>Sidebar</strong><small>Choose your preferred navigation width.</small></span><select value={sidebar} onChange={e=>updateAppearance({sidebar:e.target.value as AppearancePreferences['sidebar']})}><option value="expanded">Expanded</option><option value="collapsed">Collapsed</option></select></label>
 <div className="settings-preference-row"><span><strong>Reset appearance</strong><small>Restore the original Doc Vault appearance.</small></span><button type="button" className="library-secondary" onClick={()=>updateAppearance({theme:'light',accent:'violet',customAccent:'#7655d9',density:'comfortable',fontSize:'medium',corners:'rounded',sidebar:'expanded'})}>Reset to default</button></div>
 <label className="settings-preference-row"><span><strong>Default sorting</strong><small>Preferred file sorting order.</small></span><select value={sortBy} onChange={e=>{setSortBy(e.target.value);saveSetting('sort',e.target.value)}}><option value="modified">Last modified</option><option value="name">Name</option></select></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">UPLOAD EXPERIENCE</span><h2>Upload preferences</h2><p>Choose how Doc Vault responds to upload activity.</p></div><span className="settings-icon violet"><Cloud size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Upload completion notifications</strong><small>Show a notification when an upload finishes.</small></span><input type="checkbox" checked={uploadNotice} onChange={e=>{setUploadNotice(e.target.checked);saveSetting('upload-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Upload failure alerts</strong><small>Show an alert when an upload fails.</small></span><input type="checkbox" checked={failureNotice} onChange={e=>{setFailureNotice(e.target.checked);saveSetting('failure-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Duplicate file warning</strong><small>Preference for warning before uploading a possible duplicate.</small></span><input type="checkbox" checked={duplicateWarning} onChange={e=>{setDuplicateWarning(e.target.checked);saveSetting('duplicate-warning',String(e.target.checked))}}/></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">SECURITY CENTER</span><h2>Settings lock & sound</h2><p>Unlock Settings automatically when your microphone detects a finger snap.</p></div><span className="settings-icon green"><LockKeyhole size={20}/></span></div>
 <div className="settings-preference-row"><span><strong>Require finger-snap unlock</strong><small>When enabled, Settings listens for a real finger snap each time you open it. Microphone access is required.</small></span><input type="checkbox" checked={settingsLock} onChange={e=>{const enabled=e.target.checked;setSettingsLock(enabled);localStorage.setItem(settingsLockKey,String(enabled));setSettingsUnlocked(true);setMessage(enabled?'Settings lock enabled. It will be required the next time you open Settings.':'Settings lock disabled.')}}/></div>
 <div className="settings-preference-row"><span><strong>Finger-snap confirmation sound</strong><small>Play a short sound effect after the microphone detects your snap.</small></span><input type="checkbox" checked={snapSound} onChange={e=>{setSnapSound(e.target.checked);localStorage.setItem(settingsSoundKey,String(e.target.checked));setMessage('Unlock sound preference saved.')}}/></div>
 <label className="settings-preference-row"><span><strong>Snap volume</strong><small>Adjust the unlock sound volume.</small></span><input aria-label="Snap volume" type="range" min="0" max="100" value={soundVolume} onChange={e=>{const v=Number(e.target.value);setSoundVolume(v);localStorage.setItem(keyFor(userEmail,'sound-volume'),String(v))}} onMouseUp={playSnap} onTouchEnd={playSnap}/></label>
 <label className="settings-preference-row"><span><strong>Auto-lock preference</strong><small>Automatically require finger-snap verification again after inactivity while Settings is open.</small></span><select value={autoLock} onChange={e=>{setAutoLock(e.target.value);saveSetting('auto-lock',e.target.value)}}><option value="0">Never</option><option value="1">1 minute</option><option value="5">5 minutes</option><option value="15">15 minutes</option></select></label>
 <div className="settings-preference-row"><span><strong>Hidden Vault PIN</strong><small>{localStorage.getItem(pinStorageKey)?'A PIN is configured for this browser. Verify your face to reset it.':'No PIN has been configured yet.'}</small></span><FaceUnlockButton email={userEmail} onSuccess={()=>{playSnap();localStorage.removeItem(pinStorageKey);localStorage.removeItem(pinLengthStorageKey);setVaultPin('');setVaultPinConfirm('');setNewPinLength(4);setActivePinTarget('primary');setVaultPinError('');setMessage('Face verified. Your old PIN has been reset. Open Hidden Vault to create a new PIN.')}}/></div>
 <div className="settings-preference-row"><span><strong>Biometric profile</strong><small>Manage the face profile registered on this browser and device.</small></span></div><FaceSettings email={userEmail}/></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PRIVACY</span><h2>Local data controls</h2><p>Manage organization labels stored in this browser.</p></div><span className="settings-icon green"><ShieldCheck size={20}/></span></div><div className="settings-preference-row"><span><strong>Clear local organization labels</strong><small>Remove Favorites, Pinned and Hidden Vault labels for this account on this browser.</small></span><button className="library-danger" onClick={()=>{if(!window.confirm('Clear all Favorites, Pinned and Hidden Vault labels for this account on this browser?'))return;['favorites','pinned','hidden'].forEach(k=>localStorage.removeItem(keyFor(userEmail,k)));setFavorites([]);setPinned([]);setHidden([]);setMessage('Local organization labels cleared.')}}>Clear labels</button></div></section>
 </div><aside className="settings-side-column"><section className="settings-side-card settings-help-card"><span className="settings-side-icon"><Cloud size={20}/></span><h3>Doc Vault workspace</h3><p>Your files remain in Google Drive. Doc Vault manages the workspace experience and local organization preferences.</p><div className="settings-mini-stat"><span>Connection</span><strong>Connected</strong></div><div className="settings-mini-stat"><span>Preferences</span><strong>Saved locally</strong></div></section><section className="settings-side-card"><h3>Security status</h3><p>{settingsLock?'Settings access is protected by microphone-based finger-snap detection.':'Settings access lock is currently disabled.'}</p><div className="settings-mini-stat"><span>Unlock sound</span><strong>{snapSound?'Finger snap on':'Muted'}</strong></div><div className="settings-mini-stat"><span>Vault PIN</span><strong>{localStorage.getItem(pinStorageKey)?'Configured':'Not configured'}</strong></div></section><section className="settings-side-card"><h3>Storage & account</h3><p>Google Drive remains the source of truth for file storage. Storage totals should be read from Drive metadata rather than estimated in this browser.</p><button className="library-secondary" onClick={onReconnect}>Reconnect Google Drive</button></section></aside></div>{message&&<div className="settings-feedback" role="status">{message}</div>}</section>
 return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1><Icon size={25}/> {info.title}</h1><p>{info.subtitle}</p></div><div className="library-heading-actions">{page==='hidden'&&<button className="library-secondary" onClick={()=>setVaultUnlocked(false)}><LockKeyhole size={15}/> Lock vault</button>}<button className="library-secondary" onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div>
 <div className="library-toolbar"><label><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${info.title.toLowerCase()}…`}/></label><div><button className={view==='grid'?'active':''} onClick={()=>setView('grid')}>Grid</button><button className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div></div>
 {page==='shared'&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:12,margin:'16px 0'}}><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared items</span><strong>{files.length}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared by</span><strong>{new Set(files.map(f=>f.sharingUser?.emailAddress||f.owners?.[0]?.emailAddress).filter(Boolean)).size}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Folders</span><strong>{files.filter(f=>f.mimeType===folderMime).length}</strong></div></div><div style={{display:'flex',flexWrap:'wrap',gap:10,margin:'0 0 16px'}}><select aria-label="Filter shared files by type" value={sharedTypeFilter} onChange={e=>setSharedTypeFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All file types</option><option value="folders">Folders</option><option value="images">Images</option><option value="videos">Videos</option><option value="pdfs">PDFs</option><option value="files">Other files</option></select><select aria-label="Filter shared files by permission" value={sharedRoleFilter} onChange={e=>setSharedRoleFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All permissions</option><option value="reader">Viewer</option><option value="commenter">Commenter</option><option value="writer">Editor</option><option value="owner">Owner</option></select><select aria-label="Sort shared files" value={sharedSort} onChange={e=>setSharedSort(e.target.value as typeof sharedSort)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="shared">Sort: Recently shared</option><option value="modified">Recently modified</option><option value="name">Name</option><option value="size">Largest first</option></select></div></>}
 {visible.length>0&&page!=='trash'&&<div className="bulk-selection-row">
 <label className="bulk-select-all"><input type="checkbox" checked={visible.length>0&&visible.every(file=>selected.includes(file.id))} onChange={e=>setSelected(e.target.checked?visible.map(file=>file.id):[])} /> Select all</label>
 {selected.length>0&&<div className="bulk-action-toolbar"><strong>{selected.length} selected</strong>
 <button onClick={()=>void runBulk('download')} disabled={bulkBusy}>Open / Download</button>{page!=='shared'&&<button onClick={()=>void runBulk('move')} disabled={bulkBusy}>Move</button>}<button onClick={()=>void runBulk('favorite')} disabled={bulkBusy}>Favourite</button><button onClick={()=>void runBulk('pin')} disabled={bulkBusy}>Pin</button><button onClick={()=>void runBulk('hide')} disabled={bulkBusy}>Hide</button>{page!=='shared'&&<button className="bulk-delete" onClick={()=>void runBulk('trash')} disabled={bulkBusy}>Delete</button>}<button className="bulk-clear" onClick={()=>setSelected([])}>Clear</button></div>}</div>}
 {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span>{/sign in again|denied|permission/i.test(error)&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}{message&&<div className="drive-feedback success">{message}</div>}
 {loading?<div className="drive-state">Loading {info.title.toLowerCase()}…</div>:visible.length===0?<div className="drive-state empty"><Icon size={26}/><strong>{page==='favorites'?'No favorites yet':page==='pinned'?'Nothing pinned':page==='hidden'?'Your Hidden Vault is empty':page==='trash'?'Trash is empty':page==='shared'?'No items shared with you':'No recent items found'}</strong><span>{page==='favorites'||page==='pinned'||page==='hidden'?'Open My files and use the item menu to organize files.':'Try refreshing or changing your search.'}</span></div>:<div className={view==='grid'?'library-grid':'library-list'}>{visible.map(file=><article className={`library-item ${selected.includes(file.id)?"is-selected":""}`} key={file.id}><label className="bulk-item-check" aria-label={`Select ${file.name}`}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggleSelected(file.id)}/></label><div className="library-item-icon"><FileTypeIcon file={file}/></div><div className="library-item-main"><strong title={file.name}>{file.name}{page==='favorites'&&<Heart size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#dc6488'}}/>}{page==='pinned'&&<Pin size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#7650d8'}}/>}</strong><small>{file.mimeType===folderMime?'Folder':file.mimeType} · {niceDate(file.modifiedTime)}{page==='shared'?` · Shared ${niceDate(file.sharedWithMeTime||file.modifiedTime)}`:''}</small>{page==='shared'&&<small style={{display:'block',marginTop:4,color:'#64748b'}}>From: {file.sharingUser?.displayName||file.owners?.[0]?.displayName||file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress||'Owner details unavailable'}{(file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress)?` (${file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress})`:''} · Access: {({reader:'Viewer',commenter:'Commenter',writer:'Editor',owner:'Owner'} as Record<string,string>)[file.permissions?.[0]?.role||'']||'Not provided by Google'}</small>}</div><div className="library-item-actions">{page==='trash'?<><button title="Restore" onClick={()=>void trashAction(file,'restore')} disabled={busy===file.id}><RotateCcw size={16}/></button><button title="Permanently delete" onClick={()=>void trashAction(file,'delete')} disabled={busy===file.id}><XCircle size={16}/></button></>:<><button title="Open in Drive" onClick={()=>openFile(file)}><ExternalLink size={16}/></button><button title={favorites.includes(file.id)?'Remove favorite':'Add favorite'} onClick={()=>toggle('favorites',file)}><Heart size={16} fill={favorites.includes(file.id)?'currentColor':'none'}/></button><button title={pinned.includes(file.id)?'Unpin':'Pin'} onClick={()=>toggle('pinned',file)}><Pin size={16}/></button><button title={hidden.includes(file.id)?'Unhide':'Hide'} onClick={()=>toggle('hidden',file)}>{hidden.includes(file.id)?<Eye size={16}/>:<EyeOff size={16}/>}</button></>}</div></article>)}</div>}</section>
}
))return await legacyPinHash(pin)===stored;const parts=stored.split('
function niceDate(value?:string){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(d)}
function openFile(file:DriveFile){const url=file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`;window.open(url,'_blank','noopener,noreferrer')}

// Uses the user's supplied original artwork for recognizable file-type icons.
function FileTypeIcon({file}:{file:DriveFile}){
 const name=file.name.toLowerCase()
 const mime=file.mimeType.toLowerCase()
 let icon=''
 if(mime===folderMime) icon='folder.webp'
 else if(mime==='application/pdf'||name.endsWith('.pdf')) icon='pdf.png'
 else if(/wordprocessingml|msword/.test(mime)||/\.(doc|docx)$/.test(name)) icon='word.png'
 else if(/spreadsheetml|ms-excel/.test(mime)||/\.(xls|xlsx|csv)$/.test(name)) icon='excel.png'
 else if(/presentationml|ms-powerpoint/.test(mime)||/\.(ppt|pptx)$/.test(name)) icon='powerpoint.png'
 else if(/zip|compressed/.test(mime)||/\.(zip|rar|7z)$/.test(name)) icon='zip.webp'
 else if(mime==='application/vnd.google-apps.form'||mime==='application/vnd.google-apps.forms') icon='google-forms.webp'
 else if(mime==='application/vnd.google-apps.video'||mime.startsWith('video/')) icon='google-vids.webp'
 else if(mime==='text/html'||name.endsWith('.html')||name.endsWith('.htm')) icon='html.webp'
 else if(mime==='text/css'||name.endsWith('.css')) icon='css.webp'
 else if(/inkscape/.test(mime)||name.endsWith('.svg')||name.endsWith('.ai')) icon='inkscape.png'
 else if(/oxps|xps/.test(mime)||/\.(oxps|xps)$/.test(name)) icon='oxps.webp'
 else if(/sqlite|database/.test(mime)||/\.(db|sqlite|sqlite3)$/.test(name)) icon='database.webp'
 if(!icon)return <FileIcon size={23}/>
 return <img src={`/file-type-icons/${icon}`} alt="" aria-hidden="true" style={{width:42,height:42,objectFit:'contain',display:'block',flexShrink:0}}/>
}
const pageInfo:Record<PageKey,{title:string;subtitle:string;icon:any}> = {recent:{title:'Recent',subtitle:'Your latest files and folders, sorted by last modification.',icon:Clock3},favorites:{title:'Favorites',subtitle:'Files you have marked as favorites on this device.',icon:Heart},pinned:{title:'Pinned',subtitle:'Keep important Drive items close at hand.',icon:Pin},shared:{title:'Shared with me',subtitle:'Files and folders shared with your Google account.',icon:Share2},trash:{title:'Trash',subtitle:'Restore items or permanently delete them from Google Drive.',icon:Trash2},hidden:{title:'Hidden vault',subtitle:'Items hidden from your regular Doc Vault workspace.',icon:LockKeyhole},settings:{title:'Settings',subtitle:'Manage your Doc Vault workspace preferences.',icon:Settings}}
export default function LibraryPage({page,userEmail,onReconnect}:{page:PageKey;userEmail:string;onReconnect:()=>void}){
 const [files,setFiles]=useState<DriveFile[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[query,setQuery]=useState(''),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[view,setView]=useState<'grid'|'list'>(()=>(localStorage.getItem(keyFor(userEmail,'view') as string)||'grid') as 'grid'|'list')
 const [favorites,setFavorites]=useState<string[]>(()=>readIds(userEmail,'favorites')),[pinned,setPinned]=useState<string[]>(()=>readIds(userEmail,'pinned')),[hidden,setHidden]=useState<string[]>(()=>readIds(userEmail,'hidden'))
 const loadRequestRef=useRef(0)
 const [selected,setSelected]=useState<string[]>([])
 const [sharedTypeFilter,setSharedTypeFilter]=useState('all')
 const [sharedRoleFilter,setSharedRoleFilter]=useState('all')
 const [sharedSort,setSharedSort]=useState<'shared'|'modified'|'name'|'size'>('shared')
 const [bulkBusy,setBulkBusy]=useState(false)
 const [vaultPin,setVaultPin]=useState(''),[vaultPinConfirm,setVaultPinConfirm]=useState(''),[vaultPinError,setVaultPinError]=useState(''),[vaultUnlocked,setVaultUnlocked]=useState(false),[vaultPinBusy,setVaultPinBusy]=useState(false)
 const [newPinLength,setNewPinLength]=useState<4|6>(4)
 const [activePinTarget,setActivePinTarget]=useState<'primary'|'confirm'>('primary')
 const settingsLockKey=`docvault:settings-lock:${userEmail}`
 const settingsSoundKey=`docvault:settings-sound:${userEmail}`
 const [settingsUnlocked,setSettingsUnlocked]=useState(false)
 const [snapListenStatus,setSnapListenStatus]=useState<'idle'|'requesting'|'listening'|'denied'|'error'>('idle')
 const [snapDetected,setSnapDetected]=useState(false)
 const snapStreamRef=useRef<MediaStream|null>(null)
 const [settingsLock,setSettingsLock]=useState(()=>localStorage.getItem(settingsLockKey)==='true')
 const [snapSound,setSnapSound]=useState(()=>localStorage.getItem(settingsSoundKey)!=='false')
 const [theme,setTheme]=useState(()=>readAppearance().theme)
 const [density,setDensity]=useState(()=>readAppearance().density)
 const [accent,setAccent]=useState(()=>readAppearance().accent)
 const [customAccent,setCustomAccent]=useState(()=>readAppearance().customAccent)
 const [fontSize,setFontSize]=useState(()=>readAppearance().fontSize)
 const [corners,setCorners]=useState(()=>readAppearance().corners)
 const [sidebar,setSidebar]=useState(()=>readAppearance().sidebar)
 const updateAppearance=(patch:Partial<AppearancePreferences>)=>{const next={...readAppearance(),theme,density,accent,customAccent,fontSize,corners,sidebar,...patch};setTheme(next.theme);setDensity(next.density);setAccent(next.accent);setCustomAccent(next.customAccent);setFontSize(next.fontSize);setCorners(next.corners);setSidebar(next.sidebar);saveAppearance(next);Object.entries(next).forEach(([key,value])=>localStorage.setItem(keyFor(userEmail,`appearance-${key}`),String(value)));localStorage.setItem(keyFor(userEmail,'theme'),next.theme);localStorage.setItem(keyFor(userEmail,'accent'),next.accent);localStorage.setItem(keyFor(userEmail,'density'),next.density);setMessage('Appearance preference saved on this browser.')} 
 const [sortBy,setSortBy]=useState(()=>localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
 const [uploadNotice,setUploadNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
 const [failureNotice,setFailureNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
 const [duplicateWarning,setDuplicateWarning]=useState(()=>localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
 const [autoLock,setAutoLock]=useState(()=>localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
 const [soundVolume,setSoundVolume]=useState(()=>Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))||'55'))
 const saveSetting=(kind:string,value:string)=>{localStorage.setItem(keyFor(userEmail,kind),value);setMessage('Preference saved on this browser.')}
 const playSnap=()=>{if(!snapSound)return;try{const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext;if(!AudioContextClass)return;const ctx=new AudioContextClass();const now=ctx.currentTime;const gain=ctx.createGain();const osc=ctx.createOscillator();osc.type='triangle';osc.frequency.setValueAtTime(1450,now);osc.frequency.exponentialRampToValueAtTime(520,now+0.055);gain.gain.setValueAtTime(Math.max(.001,soundVolume/100*.16),now);gain.gain.exponentialRampToValueAtTime(.001,now+0.085);osc.connect(gain);gain.connect(ctx.destination);osc.start(now);osc.stop(now+.09);osc.onended=()=>void ctx.close()}catch{}}
 const pinStorageKey=`docvault:hidden-pin:${userEmail}`
 const pinLengthStorageKey=`docvault:hidden-pin-length:${userEmail}`
 const storedPin=localStorage.getItem(pinStorageKey)
 const activePinLength=(Number(localStorage.getItem(pinLengthStorageKey))===4?4:6) as 4|6
 async function submitVaultPin(){
  setVaultPinError('')
  const requiredLength=storedPin?activePinLength:newPinLength
  const currentValue=activePinTarget==='confirm'?vaultPinConfirm:vaultPin
  if(currentValue.length!==requiredLength){setVaultPinError(`Enter all ${requiredLength} PIN digits.`);return}
  if(!storedPin&&activePinTarget==='primary'){setActivePinTarget('confirm');setVaultPinConfirm('');return}
  setVaultPinBusy(true)
  try{
   if(!storedPin){if(vaultPin!==vaultPinConfirm){setVaultPinError('The PIN entries do not match. Please enter the confirmation again.');setVaultPinConfirm('');setActivePinTarget('confirm');return}localStorage.setItem(pinStorageKey,await hashPin(vaultPin));localStorage.setItem(pinLengthStorageKey,String(requiredLength));setVaultUnlocked(true);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}
   else if(await hashPin(vaultPin)===storedPin){setVaultUnlocked(true);setVaultPin('')}
   else setVaultPinError('Incorrect PIN. Please try again.')
  }catch{setVaultPinError('Could not securely verify the PIN in this browser.')}finally{setVaultPinBusy(false)}
 }
 useEffect(()=>{setVaultUnlocked(false);setVaultPin('');setVaultPinConfirm('');setVaultPinError('')},[userEmail,page])
 useEffect(()=>{if(page==='settings'){setSettingsLock(localStorage.getItem(settingsLockKey)==='true');setSnapSound(localStorage.getItem(settingsSoundKey)!=='false');setSettingsUnlocked(localStorage.getItem(settingsLockKey)!=='true')}else setSettingsUnlocked(false)},[userEmail,page])
 useEffect(()=>{
  if(page!=='settings'||!settingsLock||settingsUnlocked){setSnapListenStatus('idle');setSnapDetected(false);return}
  let cancelled=false
  let audioContext:AudioContext|null=null
  let animationFrame=0
  let stream:MediaStream|null=null
  let previousRms=0
  let lastDetection=0
  const stop=()=>{cancelAnimationFrame(animationFrame);stream?.getTracks().forEach(track=>track.stop());if(audioContext&&audioContext.state!=='closed')void audioContext.close();if(snapStreamRef.current===stream)snapStreamRef.current=null}
  const start=async()=>{
   if(!navigator.mediaDevices?.getUserMedia){setSnapListenStatus('error');return}
   setSnapListenStatus('requesting')
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
    if(cancelled){stream.getTracks().forEach(track=>track.stop());return}
    snapStreamRef.current=stream
    const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext
    if(!AudioContextClass)throw new Error('Audio detection is not supported in this browser.')
    audioContext=new AudioContextClass()
    if(audioContext.state==='suspended')await audioContext.resume()
    const source=audioContext.createMediaStreamSource(stream)
    const analyser=audioContext.createAnalyser()
    // Short analysis windows help distinguish a sharp finger-snap transient from speech.
    analyser.fftSize=1024
    analyser.smoothingTimeConstant=0.04
    source.connect(analyser)
    const timeData=new Float32Array(analyser.fftSize)
    const frequencyData=new Uint8Array(analyser.frequencyBinCount)
    setSnapListenStatus('listening')
    const detect=()=>{
     if(cancelled||!audioContext)return
     analyser.getFloatTimeDomainData(timeData)
     analyser.getByteFrequencyData(frequencyData)
     let sum=0,peak=0
     for(let i=0;i<timeData.length;i++){const value=Math.abs(timeData[i]);sum+=value*value;if(value>peak)peak=value}
     const rms=Math.sqrt(sum/timeData.length)
     let low=0,mid=0,high=0,total=0
     for(let i=1;i<frequencyData.length;i++){
      const value=frequencyData[i];total+=value
      const hz=i*audioContext.sampleRate/analyser.fftSize
      if(hz<1400)low+=value
      else if(hz<3000)mid+=value
      else if(hz<9000)high+=value
     }
     const highRatio=total?high/total:0
     const lowRatio=total?low/total:1
     const crestFactor=rms?peak/rms:0
     const now=performance.now()
     // Use a more microphone-tolerant snap heuristic: a short transient peak,
     // elevated high-frequency energy, and a fast rise above the adaptive noise floor.
     // Browser microphones vary widely, so avoid overly strict fixed thresholds.
     const sharpSnap=peak>.10&&rms>.012&&rms>Math.max(.012,previousRms*1.55)&&highRatio>.34&&high>mid*.40&&lowRatio<.48&&crestFactor>2.35
     if(sharpSnap&&now-lastDetection>1400){
      lastDetection=now
      setSnapDetected(true)
      playSnap()
      setTimeout(()=>{if(!cancelled){setSettingsUnlocked(true);setMessage('Finger snap detected. Settings unlocked.')}},650)
      return
     }
     previousRms=previousRms*.82+rms*.18
     animationFrame=requestAnimationFrame(detect)
    }
    animationFrame=requestAnimationFrame(detect)
   }catch(error){
    if(cancelled)return
    const name=(error as DOMException)?.name
    setSnapListenStatus(name==='NotAllowedError'||name==='PermissionDeniedError'?'denied':'error')
   }
  }
  void start()
  return()=>{cancelled=true;stop()}
 },[page,settingsLock,settingsUnlocked])
 useEffect(()=>{applyAppearance({...readAppearance(),theme,accent,density,customAccent,fontSize,corners,sidebar})},[theme,accent,density,customAccent,fontSize,corners,sidebar])
 useEffect(()=>{if(page!=='settings'||!settingsLock||!settingsUnlocked||autoLock==='0')return;const timeoutMs=Number(autoLock)*60_000;let timer:number;const lock=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>setSettingsUnlocked(false),timeoutMs)};const events=['pointerdown','keydown','touchstart','mousemove'];events.forEach(event=>window.addEventListener(event,lock,{passive:true}));lock();return()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,lock))}},[page,settingsLock,settingsUnlocked,autoLock])
 useEffect(()=>{if(page==='hidden'&&!storedPin&&activePinTarget==='primary'&&vaultPin.length===newPinLength){setActivePinTarget('confirm')}},[page,storedPin,activePinTarget,vaultPin,newPinLength])
 useEffect(()=>{
  if(page!=='hidden'||vaultUnlocked)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.ctrlKey||event.altKey||event.metaKey)return
   const target=event.target as HTMLElement|null
   if(target&&(['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return
   const isConfirm=!storedPin&&activePinTarget==='confirm'
   const current=isConfirm?vaultPinConfirm:vaultPin
   const setter=isConfirm?setVaultPinConfirm:setVaultPin
   const limit=storedPin?activePinLength:newPinLength
   if(/^\d$/.test(event.key)){event.preventDefault();if(current.length<limit)setter(current+event.key)}
   else if(event.key==='Backspace'){event.preventDefault();setter(current.slice(0,-1))}
   else if(event.key==='Escape'){event.preventDefault();setter('')}
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 },[page,vaultUnlocked,activePinTarget,vaultPin,vaultPinConfirm,storedPin,activePinLength,newPinLength])
 const mode:DriveListMode=page==='shared'?'shared':page==='trash'?'trash':'recent'
 const load=useCallback(async()=>{const requestId=++loadRequestRef.current;setLoading(true);setError('');setMessage('');try{let token:string|undefined;const all:DriveFile[]=[];const seen=new Set<string>();do{const result=await listDriveFiles(token,undefined,query.trim()||undefined,true,mode);if(requestId!==loadRequestRef.current)return;for(const f of result.files){if(f.id&&!seen.has(f.id)){seen.add(f.id);all.push(f)}}token=result.nextPageToken}while(token);if(requestId!==loadRequestRef.current)return;all.sort((a,b)=>sortBy==='name'?a.name.localeCompare(b.name):new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime());setFiles(all)}catch(e){if(requestId!==loadRequestRef.current)return;const m=e instanceof Error?e.message:'Could not load this section.';setError(m)}finally{if(requestId===loadRequestRef.current)setLoading(false)}},[mode,query,sortBy])
 useEffect(()=>{const base=readAppearance();const get=(key:string)=>localStorage.getItem(keyFor(userEmail,`appearance-${key}`));setTheme((get('theme')||localStorage.getItem(keyFor(userEmail,'theme'))||base.theme) as AppearancePreferences['theme']);setAccent((get('accent')||localStorage.getItem(keyFor(userEmail,'accent'))||base.accent) as AppearancePreferences['accent']);setCustomAccent(get('customAccent')||base.customAccent);setDensity((get('density')||localStorage.getItem(keyFor(userEmail,'density'))||base.density) as AppearancePreferences['density']);setFontSize((get('fontSize')||base.fontSize) as AppearancePreferences['fontSize']);setCorners((get('corners')||base.corners) as AppearancePreferences['corners']);setSidebar((get('sidebar')||base.sidebar) as AppearancePreferences['sidebar'])},[userEmail])
 useEffect(()=>{if(page!=='settings')void load()},[load,page])
 useEffect(()=>{
  setFavorites(readIds(userEmail,'favorites'))
  setPinned(readIds(userEmail,'pinned'))
  setHidden(readIds(userEmail,'hidden'))
  setView((localStorage.getItem(keyFor(userEmail,'view'))||'grid') as 'grid'|'list')
  setSortBy(localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
  setUploadNotice(localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
  setFailureNotice(localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
  setDuplicateWarning(localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
  setAutoLock(localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
  const savedVolume=Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))??'55')
  setSoundVolume(Number.isFinite(savedVolume)?Math.min(100,Math.max(0,savedVolume)):55)
 },[userEmail])
 useEffect(()=>{setSelected([])},[page,query,files])
 const ids=page==='favorites'?favorites:page==='pinned'?pinned:page==='hidden'?hidden:[]
 const visible=useMemo(()=>{let list=page==='favorites'||page==='pinned'||page==='hidden'?files.filter(f=>ids.includes(f.id)):files;if(page==='recent')list=list.filter(f=>!hidden.includes(f.id));list=list.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));if(page==='favorites'||page==='pinned'){list=[...list].sort((a,b)=>ids.indexOf(b.id)-ids.indexOf(a.id))}if(page==='shared'){if(sharedTypeFilter!=='all')list=list.filter(f=>sharedTypeFilter==='folders'?f.mimeType===folderMime:sharedTypeFilter==='images'?f.mimeType.startsWith('image/'):sharedTypeFilter==='videos'?f.mimeType.startsWith('video/'):sharedTypeFilter==='pdfs'?f.mimeType==='application/pdf':f.mimeType!==folderMime);if(sharedRoleFilter!=='all')list=list.filter(f=>(f.permissions||[]).some(p=>p.role===sharedRoleFilter));list=[...list].sort((a,b)=>sharedSort==='name'?a.name.localeCompare(b.name):sharedSort==='size'?Number(b.size||0)-Number(a.size||0):sharedSort==='modified'?new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime():Date.parse(String(b.sharedWithMeTime||b.modifiedTime||''))-Date.parse(String(a.sharedWithMeTime||a.modifiedTime||'')))}return list},[files,page,ids,query,hidden,sharedTypeFilter,sharedRoleFilter,sharedSort])
 const toggle=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden;const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id];writeIds(userEmail,kind,next);if(kind==='favorites')setFavorites(next);if(kind==='pinned')setPinned(next);if(kind==='hidden')setHidden(next);setMessage(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)}
 async function trashAction(file:DriveFile,action:'restore'|'delete'){if(action==='delete'&&!window.confirm(`Permanently delete “${file.name}”? This cannot be undone.`))return;setBusy(file.id);setError('');try{await performDriveAction(action,file.id);setFiles(current=>current.filter(f=>f.id!==file.id));setMessage(action==='restore'?`Restored “${file.name}”.`:`Permanently deleted “${file.name}”.`)}catch(e){setError(e instanceof Error?e.message:'The action failed.')}finally{setBusy('')}}

 const selectedFiles=visible.filter(file=>selected.includes(file.id))
 const toggleSelected=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
 const bulkLabel=(kind:'favorites'|'pinned'|'hidden')=>{
  const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden
  const add=selectedFiles.filter(file=>!current.includes(file.id)).map(file=>file.id)
  const remove=selectedFiles.filter(file=>current.includes(file.id)).map(file=>file.id)
  const next=[...current.filter(id=>!remove.includes(id)),...add]
  writeIds(userEmail,kind,next)
  if(kind==='favorites')setFavorites(next);else if(kind==='pinned')setPinned(next);else setHidden(next)
  setMessage(`${selectedFiles.length} item(s) updated in ${kind}.`)
  setSelected([])
 }
 const runBulk=async(action:'download'|'favorite'|'pin'|'hide'|'trash'|'move')=>{
  if(!selectedFiles.length)return
  if(action==='favorite'||action==='pin'||action==='hide'){bulkLabel(action==='favorite'?'favorites':action==='pin'?'pinned':'hidden');return}
  if(action==='download'){selectedFiles.forEach(file=>openFile(file));setMessage(`Opened ${selectedFiles.length} item(s) in Google Drive for download.`);setSelected([]);return}
  if(action==='trash'){
   if(!window.confirm(`Move ${selectedFiles.length} selected item(s) to Trash?`))return
   setBulkBusy(true)
   try{for(const file of selectedFiles)await performDriveAction('trash',file.id);setFiles(current=>current.filter(file=>!selected.includes(file.id)));setMessage(`${selectedFiles.length} item(s) moved to Trash.`);setSelected([])}
   catch(e){setError(e instanceof Error?e.message:'Some items could not be moved to Trash.')}
   finally{setBulkBusy(false)}
   return
  }
  const destinationFolderId=window.prompt('Enter the destination Google Drive folder ID:')
  if(!destinationFolderId)return
  setBulkBusy(true)
  try{for(const file of selectedFiles)await performDriveAction('move',file.id,{destinationFolderId});setMessage(`${selectedFiles.length} item(s) moved.`);setSelected([]);await load()}
  catch(e){setError(e instanceof Error?e.message:'Some items could not be moved.')}
  finally{setBulkBusy(false)}
 }

 function renderPinPad(value:string,setValue:(value:string)=>void,label:string,length:4|6){
  const targetKey=label==='CONFIRM PIN'?'confirm':'primary'
  const inputId=`vault-pin-input-${label.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`
  return <div className="vault-keypad-group">
   <span className="vault-keypad-label">{label}</span>
   <div className="vault-pin-slots" onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}}>
    {Array.from({length},(_,i)=><button type="button" key={i} className={`vault-pin-slot ${i<value.length?'filled':''} ${i===value.length?'current':''}`} onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}} aria-label={`PIN digit ${i+1}`}>{i<value.length?'•':''}</button>)}
   </div>
   <input id={inputId} className="vault-pin-keyboard-input" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={value} maxLength={length} aria-label={label} onFocus={()=>setActivePinTarget(targetKey)} onChange={e=>setValue(e.target.value.replace(/\D/g,'').slice(0,length))}/>
   <div className="vault-keypad">
    {['1','2','3','4','5','6','7','8','9','clear','0','back'].map(key=><button type="button" key={key} className={key==='clear'||key==='back'?'utility':''} onClick={()=>setValue(key==='clear'?'':key==='back'?value.slice(0,-1):value.length<length?value+key:value)}>{key==='clear'?'Clear':key==='back'?'⌫':key}</button>)}
   </div>
  </div>
 }

 const info=pageInfo[page],Icon=info.icon
 if(page==='hidden'&&!vaultUnlocked)return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">PRIVATE WORKSPACE</p><h1><LockKeyhole size={25}/> Hidden Vault</h1><p>{storedPin?'Enter your PIN to unlock hidden items.':'Create a PIN to protect your Hidden Vault.'}</p></div></div><div className="library-settings-card vault-pin-card"><div className="vault-lock-mark"><ShieldCheck size={30}/></div><h2>{storedPin?'Unlock Hidden Vault':'Set your Hidden Vault PIN'}</h2><p>Your PIN is stored as a one-way hash in this browser. It is an app access lock, not file encryption.</p><FaceUnlockButton email={userEmail} onSuccess={()=>setVaultUnlocked(true)}/>{!storedPin&&<div className="vault-pin-length-picker"><span>PIN length</span><button type="button" className={newPinLength===4?'active':''} onClick={()=>{setNewPinLength(4);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>4 digits</button><button type="button" className={newPinLength===6?'active':''} onClick={()=>{setNewPinLength(6);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>6 digits</button></div>}{renderPinPad(storedPin||activePinTarget==='primary'?vaultPin:vaultPinConfirm,storedPin||activePinTarget==='primary'?setVaultPin:setVaultPinConfirm,storedPin?'ENTER PIN':activePinTarget==='primary'?'CREATE PIN':'CONFIRM PIN',storedPin?activePinLength:newPinLength)}{vaultPinError&&<p className="library-message">{vaultPinError}</p>}<button className="library-primary vault-unlock-button" onClick={()=>void submitVaultPin()} disabled={vaultPinBusy}>{vaultPinBusy?'Please wait…':storedPin?'Unlock vault':activePinTarget==='primary'?'Continue to confirmation':'Confirm & create PIN'}</button></div></section>
 if(page==='settings'&&settingsLock&&!settingsUnlocked)return <section className="library-page settings-page settings-lock-screen"><div className={`settings-lock-card ${snapDetected?'snap-detected':''}`}><div className="settings-lock-topline"><span className="settings-lock-mark"><LockKeyhole size={25}/></span><span className="settings-lock-badge"><span/> PRIVATE AREA</span></div><span className="settings-kicker">DOC VAULT · SECURITY GATE</span><h1>Settings are locked</h1><p className="settings-lock-intro">To continue, make <strong>one sharp finger snap</strong> near your microphone.</p><div className={`snap-unlock-visual ${snapListenStatus==='listening'?'is-listening':''} ${snapDetected?'is-detected':''}`} aria-hidden="true"><div className="snap-visual-rings"><span/><span/><span/></div><div className="snap-visual-icon"><AudioLines size={32}/></div></div><div className="snap-instruction"><span className="snap-instruction-icon"><Mic size={16}/></span><span>{snapDetected?'SNAP RECOGNIZED':'MAKE ONE FINGER SNAP'}</span><span className="snap-live-dot"/></div><div className="snap-listen-status" role="status">{snapListenStatus==='requesting'?'Requesting microphone permission…':snapListenStatus==='listening'?'Microphone active · Waiting for a sharp finger snap':snapListenStatus==='denied'?'Microphone permission denied. Allow microphone access for localhost in your browser settings, then reopen Settings.':snapListenStatus==='error'?'Microphone unavailable. Check browser permissions and your input device, then reopen Settings.':'Preparing microphone…'}</div><div className="settings-lock-divider"/><small className="settings-lock-footnote">No clicking or button press is required. Voice and ordinary sounds are filtered; Settings opens when a snap-like sound is detected.</small></div></section>
 if(page==='settings')return <section className="library-page settings-page"><div className="library-heading"><div><p className="eyebrow">WORKSPACE CONTROL CENTER</p><h1><Settings size={25}/> Settings</h1><p>Personalize your Doc Vault experience and manage account security.</p></div><div className="settings-status-pill"><span/> All systems ready</div></div><div className="settings-layout"><div className="settings-main-column">
 <section className="settings-panel settings-profile-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">ACCOUNT</span><h2>Account & connection</h2><p>Your connected Google identity and Drive access.</p></div><span className="settings-icon"><ShieldCheck size={20}/></span></div><div className="settings-account-row"><div className="settings-account-avatar">{(userEmail[0]||'D').toUpperCase()}</div><div className="settings-account-copy"><strong>{userEmail.split('@')[0]||'Doc Vault user'}</strong><span>{userEmail}</span><small><i/> Google Drive connected</small></div><button className="library-secondary" onClick={onReconnect}>Reconnect Drive</button></div></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PERSONALIZATION</span><h2>Appearance & experience</h2><p>Make your workspace feel the way you like.</p></div><span className="settings-icon violet"><Files size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Default file view</strong><small>Choose how files open across your workspace.</small></span><select value={view} onChange={e=>{const v=e.target.value as 'grid'|'list';setView(v);saveSetting('view',v)}}><option value="grid">Grid view</option><option value="list">List view</option></select></label>
 <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose the workspace appearance. System follows your device preference.</small></span><select value={theme} onChange={e=>updateAppearance({theme:e.target.value as AppearancePreferences['theme']})}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
 <div className="settings-preference-row"><span><strong>Accent colour</strong><small>Personalize buttons, active navigation and highlights.</small></span><div className="dv-accent-picker">{[['violet','#7655d9','Violet'],['blue','#2878d0','Blue'],['indigo','#4f46e5','Indigo'],['emerald','#15966b','Emerald'],['rose','#df5278','Rose'],['orange','#d97706','Orange'],['teal','#0d9488','Teal']].map(([name,color,label])=><button type="button" key={name} title={label} aria-label={`${label} accent`} aria-pressed={accent===name} className={accent===name?'active':''} style={{'--swatch':color} as React.CSSProperties} onClick={()=>updateAppearance({accent:name as AppearancePreferences['accent']})}/>)}</div></div>
 <label className="settings-preference-row"><span><strong>Custom accent</strong><small>Choose any brand colour using the colour picker.</small></span><input aria-label="Custom accent colour" className="dv-colour-input" type="color" value={customAccent} onChange={e=>updateAppearance({accent:'custom',customAccent:e.target.value})}/></label>
 <label className="settings-preference-row"><span><strong>Interface density</strong><small>Adjust spacing in file lists and panels.</small></span><select value={density} onChange={e=>updateAppearance({density:e.target.value as AppearancePreferences['density']})}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
 <label className="settings-preference-row"><span><strong>Font size</strong><small>Adjust the overall interface text scale.</small></span><select value={fontSize} onChange={e=>updateAppearance({fontSize:e.target.value as AppearancePreferences['fontSize']})}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
 <label className="settings-preference-row"><span><strong>Corner style</strong><small>Choose the shape of cards and controls.</small></span><select value={corners} onChange={e=>updateAppearance({corners:e.target.value as AppearancePreferences['corners']})}><option value="rounded">Rounded</option><option value="sharp">Sharp</option></select></label>
 <label className="settings-preference-row"><span><strong>Sidebar</strong><small>Choose your preferred navigation width.</small></span><select value={sidebar} onChange={e=>updateAppearance({sidebar:e.target.value as AppearancePreferences['sidebar']})}><option value="expanded">Expanded</option><option value="collapsed">Collapsed</option></select></label>
 <div className="settings-preference-row"><span><strong>Reset appearance</strong><small>Restore the original Doc Vault appearance.</small></span><button type="button" className="library-secondary" onClick={()=>updateAppearance({theme:'light',accent:'violet',customAccent:'#7655d9',density:'comfortable',fontSize:'medium',corners:'rounded',sidebar:'expanded'})}>Reset to default</button></div>
 <label className="settings-preference-row"><span><strong>Default sorting</strong><small>Preferred file sorting order.</small></span><select value={sortBy} onChange={e=>{setSortBy(e.target.value);saveSetting('sort',e.target.value)}}><option value="modified">Last modified</option><option value="name">Name</option></select></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">UPLOAD EXPERIENCE</span><h2>Upload preferences</h2><p>Choose how Doc Vault responds to upload activity.</p></div><span className="settings-icon violet"><Cloud size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Upload completion notifications</strong><small>Show a notification when an upload finishes.</small></span><input type="checkbox" checked={uploadNotice} onChange={e=>{setUploadNotice(e.target.checked);saveSetting('upload-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Upload failure alerts</strong><small>Show an alert when an upload fails.</small></span><input type="checkbox" checked={failureNotice} onChange={e=>{setFailureNotice(e.target.checked);saveSetting('failure-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Duplicate file warning</strong><small>Preference for warning before uploading a possible duplicate.</small></span><input type="checkbox" checked={duplicateWarning} onChange={e=>{setDuplicateWarning(e.target.checked);saveSetting('duplicate-warning',String(e.target.checked))}}/></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">SECURITY CENTER</span><h2>Settings lock & sound</h2><p>Unlock Settings automatically when your microphone detects a finger snap.</p></div><span className="settings-icon green"><LockKeyhole size={20}/></span></div>
 <div className="settings-preference-row"><span><strong>Require finger-snap unlock</strong><small>When enabled, Settings listens for a real finger snap each time you open it. Microphone access is required.</small></span><input type="checkbox" checked={settingsLock} onChange={e=>{const enabled=e.target.checked;setSettingsLock(enabled);localStorage.setItem(settingsLockKey,String(enabled));setSettingsUnlocked(true);setMessage(enabled?'Settings lock enabled. It will be required the next time you open Settings.':'Settings lock disabled.')}}/></div>
 <div className="settings-preference-row"><span><strong>Finger-snap confirmation sound</strong><small>Play a short sound effect after the microphone detects your snap.</small></span><input type="checkbox" checked={snapSound} onChange={e=>{setSnapSound(e.target.checked);localStorage.setItem(settingsSoundKey,String(e.target.checked));setMessage('Unlock sound preference saved.')}}/></div>
 <label className="settings-preference-row"><span><strong>Snap volume</strong><small>Adjust the unlock sound volume.</small></span><input aria-label="Snap volume" type="range" min="0" max="100" value={soundVolume} onChange={e=>{const v=Number(e.target.value);setSoundVolume(v);localStorage.setItem(keyFor(userEmail,'sound-volume'),String(v))}} onMouseUp={playSnap} onTouchEnd={playSnap}/></label>
 <label className="settings-preference-row"><span><strong>Auto-lock preference</strong><small>Automatically require finger-snap verification again after inactivity while Settings is open.</small></span><select value={autoLock} onChange={e=>{setAutoLock(e.target.value);saveSetting('auto-lock',e.target.value)}}><option value="0">Never</option><option value="1">1 minute</option><option value="5">5 minutes</option><option value="15">15 minutes</option></select></label>
 <div className="settings-preference-row"><span><strong>Hidden Vault PIN</strong><small>{localStorage.getItem(pinStorageKey)?'A PIN is configured for this browser. Verify your face to reset it.':'No PIN has been configured yet.'}</small></span><FaceUnlockButton email={userEmail} onSuccess={()=>{playSnap();localStorage.removeItem(pinStorageKey);localStorage.removeItem(pinLengthStorageKey);setVaultPin('');setVaultPinConfirm('');setNewPinLength(4);setActivePinTarget('primary');setVaultPinError('');setMessage('Face verified. Your old PIN has been reset. Open Hidden Vault to create a new PIN.')}}/></div>
 <div className="settings-preference-row"><span><strong>Biometric profile</strong><small>Manage the face profile registered on this browser and device.</small></span></div><FaceSettings email={userEmail}/></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PRIVACY</span><h2>Local data controls</h2><p>Manage organization labels stored in this browser.</p></div><span className="settings-icon green"><ShieldCheck size={20}/></span></div><div className="settings-preference-row"><span><strong>Clear local organization labels</strong><small>Remove Favorites, Pinned and Hidden Vault labels for this account on this browser.</small></span><button className="library-danger" onClick={()=>{if(!window.confirm('Clear all Favorites, Pinned and Hidden Vault labels for this account on this browser?'))return;['favorites','pinned','hidden'].forEach(k=>localStorage.removeItem(keyFor(userEmail,k)));setFavorites([]);setPinned([]);setHidden([]);setMessage('Local organization labels cleared.')}}>Clear labels</button></div></section>
 </div><aside className="settings-side-column"><section className="settings-side-card settings-help-card"><span className="settings-side-icon"><Cloud size={20}/></span><h3>Doc Vault workspace</h3><p>Your files remain in Google Drive. Doc Vault manages the workspace experience and local organization preferences.</p><div className="settings-mini-stat"><span>Connection</span><strong>Connected</strong></div><div className="settings-mini-stat"><span>Preferences</span><strong>Saved locally</strong></div></section><section className="settings-side-card"><h3>Security status</h3><p>{settingsLock?'Settings access is protected by microphone-based finger-snap detection.':'Settings access lock is currently disabled.'}</p><div className="settings-mini-stat"><span>Unlock sound</span><strong>{snapSound?'Finger snap on':'Muted'}</strong></div><div className="settings-mini-stat"><span>Vault PIN</span><strong>{localStorage.getItem(pinStorageKey)?'Configured':'Not configured'}</strong></div></section><section className="settings-side-card"><h3>Storage & account</h3><p>Google Drive remains the source of truth for file storage. Storage totals should be read from Drive metadata rather than estimated in this browser.</p><button className="library-secondary" onClick={onReconnect}>Reconnect Google Drive</button></section></aside></div>{message&&<div className="settings-feedback" role="status">{message}</div>}</section>
 return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1><Icon size={25}/> {info.title}</h1><p>{info.subtitle}</p></div><div className="library-heading-actions">{page==='hidden'&&<button className="library-secondary" onClick={()=>setVaultUnlocked(false)}><LockKeyhole size={15}/> Lock vault</button>}<button className="library-secondary" onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div>
 <div className="library-toolbar"><label><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${info.title.toLowerCase()}…`}/></label><div><button className={view==='grid'?'active':''} onClick={()=>setView('grid')}>Grid</button><button className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div></div>
 {page==='shared'&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:12,margin:'16px 0'}}><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared items</span><strong>{files.length}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared by</span><strong>{new Set(files.map(f=>f.sharingUser?.emailAddress||f.owners?.[0]?.emailAddress).filter(Boolean)).size}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Folders</span><strong>{files.filter(f=>f.mimeType===folderMime).length}</strong></div></div><div style={{display:'flex',flexWrap:'wrap',gap:10,margin:'0 0 16px'}}><select aria-label="Filter shared files by type" value={sharedTypeFilter} onChange={e=>setSharedTypeFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All file types</option><option value="folders">Folders</option><option value="images">Images</option><option value="videos">Videos</option><option value="pdfs">PDFs</option><option value="files">Other files</option></select><select aria-label="Filter shared files by permission" value={sharedRoleFilter} onChange={e=>setSharedRoleFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All permissions</option><option value="reader">Viewer</option><option value="commenter">Commenter</option><option value="writer">Editor</option><option value="owner">Owner</option></select><select aria-label="Sort shared files" value={sharedSort} onChange={e=>setSharedSort(e.target.value as typeof sharedSort)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="shared">Sort: Recently shared</option><option value="modified">Recently modified</option><option value="name">Name</option><option value="size">Largest first</option></select></div></>}
 {visible.length>0&&page!=='trash'&&<div className="bulk-selection-row">
 <label className="bulk-select-all"><input type="checkbox" checked={visible.length>0&&visible.every(file=>selected.includes(file.id))} onChange={e=>setSelected(e.target.checked?visible.map(file=>file.id):[])} /> Select all</label>
 {selected.length>0&&<div className="bulk-action-toolbar"><strong>{selected.length} selected</strong>
 <button onClick={()=>void runBulk('download')} disabled={bulkBusy}>Open / Download</button>{page!=='shared'&&<button onClick={()=>void runBulk('move')} disabled={bulkBusy}>Move</button>}<button onClick={()=>void runBulk('favorite')} disabled={bulkBusy}>Favourite</button><button onClick={()=>void runBulk('pin')} disabled={bulkBusy}>Pin</button><button onClick={()=>void runBulk('hide')} disabled={bulkBusy}>Hide</button>{page!=='shared'&&<button className="bulk-delete" onClick={()=>void runBulk('trash')} disabled={bulkBusy}>Delete</button>}<button className="bulk-clear" onClick={()=>setSelected([])}>Clear</button></div>}</div>}
 {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span>{/sign in again|denied|permission/i.test(error)&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}{message&&<div className="drive-feedback success">{message}</div>}
 {loading?<div className="drive-state">Loading {info.title.toLowerCase()}…</div>:visible.length===0?<div className="drive-state empty"><Icon size={26}/><strong>{page==='favorites'?'No favorites yet':page==='pinned'?'Nothing pinned':page==='hidden'?'Your Hidden Vault is empty':page==='trash'?'Trash is empty':page==='shared'?'No items shared with you':'No recent items found'}</strong><span>{page==='favorites'||page==='pinned'||page==='hidden'?'Open My files and use the item menu to organize files.':'Try refreshing or changing your search.'}</span></div>:<div className={view==='grid'?'library-grid':'library-list'}>{visible.map(file=><article className={`library-item ${selected.includes(file.id)?"is-selected":""}`} key={file.id}><label className="bulk-item-check" aria-label={`Select ${file.name}`}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggleSelected(file.id)}/></label><div className="library-item-icon"><FileTypeIcon file={file}/></div><div className="library-item-main"><strong title={file.name}>{file.name}{page==='favorites'&&<Heart size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#dc6488'}}/>}{page==='pinned'&&<Pin size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#7650d8'}}/>}</strong><small>{file.mimeType===folderMime?'Folder':file.mimeType} · {niceDate(file.modifiedTime)}{page==='shared'?` · Shared ${niceDate(file.sharedWithMeTime||file.modifiedTime)}`:''}</small>{page==='shared'&&<small style={{display:'block',marginTop:4,color:'#64748b'}}>From: {file.sharingUser?.displayName||file.owners?.[0]?.displayName||file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress||'Owner details unavailable'}{(file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress)?` (${file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress})`:''} · Access: {({reader:'Viewer',commenter:'Commenter',writer:'Editor',owner:'Owner'} as Record<string,string>)[file.permissions?.[0]?.role||'']||'Not provided by Google'}</small>}</div><div className="library-item-actions">{page==='trash'?<><button title="Restore" onClick={()=>void trashAction(file,'restore')} disabled={busy===file.id}><RotateCcw size={16}/></button><button title="Permanently delete" onClick={()=>void trashAction(file,'delete')} disabled={busy===file.id}><XCircle size={16}/></button></>:<><button title="Open in Drive" onClick={()=>openFile(file)}><ExternalLink size={16}/></button><button title={favorites.includes(file.id)?'Remove favorite':'Add favorite'} onClick={()=>toggle('favorites',file)}><Heart size={16} fill={favorites.includes(file.id)?'currentColor':'none'}/></button><button title={pinned.includes(file.id)?'Unpin':'Pin'} onClick={()=>toggle('pinned',file)}><Pin size={16}/></button><button title={hidden.includes(file.id)?'Unhide':'Hide'} onClick={()=>toggle('hidden',file)}>{hidden.includes(file.id)?<Eye size={16}/>:<EyeOff size={16}/>}</button></>}</div></article>)}</div>}</section>
}
);if(parts.length!==4||Number(parts[1])!==210000)return false;const salt=base64ToBytes(parts[2]);const expected=base64ToBytes(parts[3]);if(salt.length!==16||expected.length!==32)return false;const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(pin),'PBKDF2',false,['deriveBits']);const bits=new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:salt,iterations:210000},material,256));let difference=0;for(let i=0;i<bits.length;i++)difference|=bits[i]^expected[i];return difference===0}
function niceDate(value?:string){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(d)}
function openFile(file:DriveFile){const url=file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`;window.open(url,'_blank','noopener,noreferrer')}

// Uses the user's supplied original artwork for recognizable file-type icons.
function FileTypeIcon({file}:{file:DriveFile}){
 const name=file.name.toLowerCase()
 const mime=file.mimeType.toLowerCase()
 let icon=''
 if(mime===folderMime) icon='folder.webp'
 else if(mime==='application/pdf'||name.endsWith('.pdf')) icon='pdf.png'
 else if(/wordprocessingml|msword/.test(mime)||/\.(doc|docx)$/.test(name)) icon='word.png'
 else if(/spreadsheetml|ms-excel/.test(mime)||/\.(xls|xlsx|csv)$/.test(name)) icon='excel.png'
 else if(/presentationml|ms-powerpoint/.test(mime)||/\.(ppt|pptx)$/.test(name)) icon='powerpoint.png'
 else if(/zip|compressed/.test(mime)||/\.(zip|rar|7z)$/.test(name)) icon='zip.webp'
 else if(mime==='application/vnd.google-apps.form'||mime==='application/vnd.google-apps.forms') icon='google-forms.webp'
 else if(mime==='application/vnd.google-apps.video'||mime.startsWith('video/')) icon='google-vids.webp'
 else if(mime==='text/html'||name.endsWith('.html')||name.endsWith('.htm')) icon='html.webp'
 else if(mime==='text/css'||name.endsWith('.css')) icon='css.webp'
 else if(/inkscape/.test(mime)||name.endsWith('.svg')||name.endsWith('.ai')) icon='inkscape.png'
 else if(/oxps|xps/.test(mime)||/\.(oxps|xps)$/.test(name)) icon='oxps.webp'
 else if(/sqlite|database/.test(mime)||/\.(db|sqlite|sqlite3)$/.test(name)) icon='database.webp'
 if(!icon)return <FileIcon size={23}/>
 return <img src={`/file-type-icons/${icon}`} alt="" aria-hidden="true" style={{width:42,height:42,objectFit:'contain',display:'block',flexShrink:0}}/>
}
const pageInfo:Record<PageKey,{title:string;subtitle:string;icon:any}> = {recent:{title:'Recent',subtitle:'Your latest files and folders, sorted by last modification.',icon:Clock3},favorites:{title:'Favorites',subtitle:'Files you have marked as favorites on this device.',icon:Heart},pinned:{title:'Pinned',subtitle:'Keep important Drive items close at hand.',icon:Pin},shared:{title:'Shared with me',subtitle:'Files and folders shared with your Google account.',icon:Share2},trash:{title:'Trash',subtitle:'Restore items or permanently delete them from Google Drive.',icon:Trash2},hidden:{title:'Hidden vault',subtitle:'Items hidden from your regular Doc Vault workspace.',icon:LockKeyhole},settings:{title:'Settings',subtitle:'Manage your Doc Vault workspace preferences.',icon:Settings}}
export default function LibraryPage({page,userEmail,onReconnect}:{page:PageKey;userEmail:string;onReconnect:()=>void}){
 const [files,setFiles]=useState<DriveFile[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[query,setQuery]=useState(''),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[view,setView]=useState<'grid'|'list'>(()=>(localStorage.getItem(keyFor(userEmail,'view') as string)||'grid') as 'grid'|'list')
 const [favorites,setFavorites]=useState<string[]>(()=>readIds(userEmail,'favorites')),[pinned,setPinned]=useState<string[]>(()=>readIds(userEmail,'pinned')),[hidden,setHidden]=useState<string[]>(()=>readIds(userEmail,'hidden'))
 const loadRequestRef=useRef(0)
 const [selected,setSelected]=useState<string[]>([])
 const [sharedTypeFilter,setSharedTypeFilter]=useState('all')
 const [sharedRoleFilter,setSharedRoleFilter]=useState('all')
 const [sharedSort,setSharedSort]=useState<'shared'|'modified'|'name'|'size'>('shared')
 const [bulkBusy,setBulkBusy]=useState(false)
 const [vaultPin,setVaultPin]=useState(''),[vaultPinConfirm,setVaultPinConfirm]=useState(''),[vaultPinError,setVaultPinError]=useState(''),[vaultUnlocked,setVaultUnlocked]=useState(false),[vaultPinBusy,setVaultPinBusy]=useState(false)
 const [newPinLength,setNewPinLength]=useState<4|6>(4)
 const [activePinTarget,setActivePinTarget]=useState<'primary'|'confirm'>('primary')
 const settingsLockKey=`docvault:settings-lock:${userEmail}`
 const settingsSoundKey=`docvault:settings-sound:${userEmail}`
 const [settingsUnlocked,setSettingsUnlocked]=useState(false)
 const [snapListenStatus,setSnapListenStatus]=useState<'idle'|'requesting'|'listening'|'denied'|'error'>('idle')
 const [snapDetected,setSnapDetected]=useState(false)
 const snapStreamRef=useRef<MediaStream|null>(null)
 const [settingsLock,setSettingsLock]=useState(()=>localStorage.getItem(settingsLockKey)==='true')
 const [snapSound,setSnapSound]=useState(()=>localStorage.getItem(settingsSoundKey)!=='false')
 const [theme,setTheme]=useState(()=>readAppearance().theme)
 const [density,setDensity]=useState(()=>readAppearance().density)
 const [accent,setAccent]=useState(()=>readAppearance().accent)
 const [customAccent,setCustomAccent]=useState(()=>readAppearance().customAccent)
 const [fontSize,setFontSize]=useState(()=>readAppearance().fontSize)
 const [corners,setCorners]=useState(()=>readAppearance().corners)
 const [sidebar,setSidebar]=useState(()=>readAppearance().sidebar)
 const updateAppearance=(patch:Partial<AppearancePreferences>)=>{const next={...readAppearance(),theme,density,accent,customAccent,fontSize,corners,sidebar,...patch};setTheme(next.theme);setDensity(next.density);setAccent(next.accent);setCustomAccent(next.customAccent);setFontSize(next.fontSize);setCorners(next.corners);setSidebar(next.sidebar);saveAppearance(next);Object.entries(next).forEach(([key,value])=>localStorage.setItem(keyFor(userEmail,`appearance-${key}`),String(value)));localStorage.setItem(keyFor(userEmail,'theme'),next.theme);localStorage.setItem(keyFor(userEmail,'accent'),next.accent);localStorage.setItem(keyFor(userEmail,'density'),next.density);setMessage('Appearance preference saved on this browser.')} 
 const [sortBy,setSortBy]=useState(()=>localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
 const [uploadNotice,setUploadNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
 const [failureNotice,setFailureNotice]=useState(()=>localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
 const [duplicateWarning,setDuplicateWarning]=useState(()=>localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
 const [autoLock,setAutoLock]=useState(()=>localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
 const [soundVolume,setSoundVolume]=useState(()=>Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))||'55'))
 const saveSetting=(kind:string,value:string)=>{localStorage.setItem(keyFor(userEmail,kind),value);setMessage('Preference saved on this browser.')}
 const playSnap=()=>{if(!snapSound)return;try{const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext;if(!AudioContextClass)return;const ctx=new AudioContextClass();const now=ctx.currentTime;const gain=ctx.createGain();const osc=ctx.createOscillator();osc.type='triangle';osc.frequency.setValueAtTime(1450,now);osc.frequency.exponentialRampToValueAtTime(520,now+0.055);gain.gain.setValueAtTime(Math.max(.001,soundVolume/100*.16),now);gain.gain.exponentialRampToValueAtTime(.001,now+0.085);osc.connect(gain);gain.connect(ctx.destination);osc.start(now);osc.stop(now+.09);osc.onended=()=>void ctx.close()}catch{}}
 const pinStorageKey=`docvault:hidden-pin:${userEmail}`
 const pinLengthStorageKey=`docvault:hidden-pin-length:${userEmail}`
 const storedPin=localStorage.getItem(pinStorageKey)
 const activePinLength=(Number(localStorage.getItem(pinLengthStorageKey))===4?4:6) as 4|6
 async function submitVaultPin(){
  setVaultPinError('')
  const requiredLength=storedPin?activePinLength:newPinLength
  const currentValue=activePinTarget==='confirm'?vaultPinConfirm:vaultPin
  if(currentValue.length!==requiredLength){setVaultPinError(`Enter all ${requiredLength} PIN digits.`);return}
  if(!storedPin&&activePinTarget==='primary'){setActivePinTarget('confirm');setVaultPinConfirm('');return}
  setVaultPinBusy(true)
  try{
   if(!storedPin){if(vaultPin!==vaultPinConfirm){setVaultPinError('The PIN entries do not match. Please enter the confirmation again.');setVaultPinConfirm('');setActivePinTarget('confirm');return}localStorage.setItem(pinStorageKey,await hashPin(vaultPin));localStorage.setItem(pinLengthStorageKey,String(requiredLength));setVaultUnlocked(true);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}
   else if(await hashPin(vaultPin)===storedPin){setVaultUnlocked(true);setVaultPin('')}
   else setVaultPinError('Incorrect PIN. Please try again.')
  }catch{setVaultPinError('Could not securely verify the PIN in this browser.')}finally{setVaultPinBusy(false)}
 }
 useEffect(()=>{setVaultUnlocked(false);setVaultPin('');setVaultPinConfirm('');setVaultPinError('')},[userEmail,page])
 useEffect(()=>{if(page==='settings'){setSettingsLock(localStorage.getItem(settingsLockKey)==='true');setSnapSound(localStorage.getItem(settingsSoundKey)!=='false');setSettingsUnlocked(localStorage.getItem(settingsLockKey)!=='true')}else setSettingsUnlocked(false)},[userEmail,page])
 useEffect(()=>{
  if(page!=='settings'||!settingsLock||settingsUnlocked){setSnapListenStatus('idle');setSnapDetected(false);return}
  let cancelled=false
  let audioContext:AudioContext|null=null
  let animationFrame=0
  let stream:MediaStream|null=null
  let previousRms=0
  let lastDetection=0
  const stop=()=>{cancelAnimationFrame(animationFrame);stream?.getTracks().forEach(track=>track.stop());if(audioContext&&audioContext.state!=='closed')void audioContext.close();if(snapStreamRef.current===stream)snapStreamRef.current=null}
  const start=async()=>{
   if(!navigator.mediaDevices?.getUserMedia){setSnapListenStatus('error');return}
   setSnapListenStatus('requesting')
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
    if(cancelled){stream.getTracks().forEach(track=>track.stop());return}
    snapStreamRef.current=stream
    const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext
    if(!AudioContextClass)throw new Error('Audio detection is not supported in this browser.')
    audioContext=new AudioContextClass()
    if(audioContext.state==='suspended')await audioContext.resume()
    const source=audioContext.createMediaStreamSource(stream)
    const analyser=audioContext.createAnalyser()
    // Short analysis windows help distinguish a sharp finger-snap transient from speech.
    analyser.fftSize=1024
    analyser.smoothingTimeConstant=0.04
    source.connect(analyser)
    const timeData=new Float32Array(analyser.fftSize)
    const frequencyData=new Uint8Array(analyser.frequencyBinCount)
    setSnapListenStatus('listening')
    const detect=()=>{
     if(cancelled||!audioContext)return
     analyser.getFloatTimeDomainData(timeData)
     analyser.getByteFrequencyData(frequencyData)
     let sum=0,peak=0
     for(let i=0;i<timeData.length;i++){const value=Math.abs(timeData[i]);sum+=value*value;if(value>peak)peak=value}
     const rms=Math.sqrt(sum/timeData.length)
     let low=0,mid=0,high=0,total=0
     for(let i=1;i<frequencyData.length;i++){
      const value=frequencyData[i];total+=value
      const hz=i*audioContext.sampleRate/analyser.fftSize
      if(hz<1400)low+=value
      else if(hz<3000)mid+=value
      else if(hz<9000)high+=value
     }
     const highRatio=total?high/total:0
     const lowRatio=total?low/total:1
     const crestFactor=rms?peak/rms:0
     const now=performance.now()
     // Use a more microphone-tolerant snap heuristic: a short transient peak,
     // elevated high-frequency energy, and a fast rise above the adaptive noise floor.
     // Browser microphones vary widely, so avoid overly strict fixed thresholds.
     const sharpSnap=peak>.10&&rms>.012&&rms>Math.max(.012,previousRms*1.55)&&highRatio>.34&&high>mid*.40&&lowRatio<.48&&crestFactor>2.35
     if(sharpSnap&&now-lastDetection>1400){
      lastDetection=now
      setSnapDetected(true)
      playSnap()
      setTimeout(()=>{if(!cancelled){setSettingsUnlocked(true);setMessage('Finger snap detected. Settings unlocked.')}},650)
      return
     }
     previousRms=previousRms*.82+rms*.18
     animationFrame=requestAnimationFrame(detect)
    }
    animationFrame=requestAnimationFrame(detect)
   }catch(error){
    if(cancelled)return
    const name=(error as DOMException)?.name
    setSnapListenStatus(name==='NotAllowedError'||name==='PermissionDeniedError'?'denied':'error')
   }
  }
  void start()
  return()=>{cancelled=true;stop()}
 },[page,settingsLock,settingsUnlocked])
 useEffect(()=>{applyAppearance({...readAppearance(),theme,accent,density,customAccent,fontSize,corners,sidebar})},[theme,accent,density,customAccent,fontSize,corners,sidebar])
 useEffect(()=>{if(page!=='settings'||!settingsLock||!settingsUnlocked||autoLock==='0')return;const timeoutMs=Number(autoLock)*60_000;let timer:number;const lock=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>setSettingsUnlocked(false),timeoutMs)};const events=['pointerdown','keydown','touchstart','mousemove'];events.forEach(event=>window.addEventListener(event,lock,{passive:true}));lock();return()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,lock))}},[page,settingsLock,settingsUnlocked,autoLock])
 useEffect(()=>{if(page==='hidden'&&!storedPin&&activePinTarget==='primary'&&vaultPin.length===newPinLength){setActivePinTarget('confirm')}},[page,storedPin,activePinTarget,vaultPin,newPinLength])
 useEffect(()=>{
  if(page!=='hidden'||vaultUnlocked)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.ctrlKey||event.altKey||event.metaKey)return
   const target=event.target as HTMLElement|null
   if(target&&(['INPUT','TEXTAREA','SELECT'].includes(target.tagName)))return
   const isConfirm=!storedPin&&activePinTarget==='confirm'
   const current=isConfirm?vaultPinConfirm:vaultPin
   const setter=isConfirm?setVaultPinConfirm:setVaultPin
   const limit=storedPin?activePinLength:newPinLength
   if(/^\d$/.test(event.key)){event.preventDefault();if(current.length<limit)setter(current+event.key)}
   else if(event.key==='Backspace'){event.preventDefault();setter(current.slice(0,-1))}
   else if(event.key==='Escape'){event.preventDefault();setter('')}
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 },[page,vaultUnlocked,activePinTarget,vaultPin,vaultPinConfirm,storedPin,activePinLength,newPinLength])
 const mode:DriveListMode=page==='shared'?'shared':page==='trash'?'trash':'recent'
 const load=useCallback(async()=>{const requestId=++loadRequestRef.current;setLoading(true);setError('');setMessage('');try{let token:string|undefined;const all:DriveFile[]=[];const seen=new Set<string>();do{const result=await listDriveFiles(token,undefined,query.trim()||undefined,true,mode);if(requestId!==loadRequestRef.current)return;for(const f of result.files){if(f.id&&!seen.has(f.id)){seen.add(f.id);all.push(f)}}token=result.nextPageToken}while(token);if(requestId!==loadRequestRef.current)return;all.sort((a,b)=>sortBy==='name'?a.name.localeCompare(b.name):new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime());setFiles(all)}catch(e){if(requestId!==loadRequestRef.current)return;const m=e instanceof Error?e.message:'Could not load this section.';setError(m)}finally{if(requestId===loadRequestRef.current)setLoading(false)}},[mode,query,sortBy])
 useEffect(()=>{const base=readAppearance();const get=(key:string)=>localStorage.getItem(keyFor(userEmail,`appearance-${key}`));setTheme((get('theme')||localStorage.getItem(keyFor(userEmail,'theme'))||base.theme) as AppearancePreferences['theme']);setAccent((get('accent')||localStorage.getItem(keyFor(userEmail,'accent'))||base.accent) as AppearancePreferences['accent']);setCustomAccent(get('customAccent')||base.customAccent);setDensity((get('density')||localStorage.getItem(keyFor(userEmail,'density'))||base.density) as AppearancePreferences['density']);setFontSize((get('fontSize')||base.fontSize) as AppearancePreferences['fontSize']);setCorners((get('corners')||base.corners) as AppearancePreferences['corners']);setSidebar((get('sidebar')||base.sidebar) as AppearancePreferences['sidebar'])},[userEmail])
 useEffect(()=>{if(page!=='settings')void load()},[load,page])
 useEffect(()=>{
  setFavorites(readIds(userEmail,'favorites'))
  setPinned(readIds(userEmail,'pinned'))
  setHidden(readIds(userEmail,'hidden'))
  setView((localStorage.getItem(keyFor(userEmail,'view'))||'grid') as 'grid'|'list')
  setSortBy(localStorage.getItem(keyFor(userEmail,'sort'))||'modified')
  setUploadNotice(localStorage.getItem(keyFor(userEmail,'upload-notice'))!=='false')
  setFailureNotice(localStorage.getItem(keyFor(userEmail,'failure-notice'))!=='false')
  setDuplicateWarning(localStorage.getItem(keyFor(userEmail,'duplicate-warning'))!=='false')
  setAutoLock(localStorage.getItem(keyFor(userEmail,'auto-lock'))||'5')
  const savedVolume=Number(localStorage.getItem(keyFor(userEmail,'sound-volume'))??'55')
  setSoundVolume(Number.isFinite(savedVolume)?Math.min(100,Math.max(0,savedVolume)):55)
 },[userEmail])
 useEffect(()=>{setSelected([])},[page,query,files])
 const ids=page==='favorites'?favorites:page==='pinned'?pinned:page==='hidden'?hidden:[]
 const visible=useMemo(()=>{let list=page==='favorites'||page==='pinned'||page==='hidden'?files.filter(f=>ids.includes(f.id)):files;if(page==='recent')list=list.filter(f=>!hidden.includes(f.id));list=list.filter(f=>f.name.toLowerCase().includes(query.toLowerCase()));if(page==='favorites'||page==='pinned'){list=[...list].sort((a,b)=>ids.indexOf(b.id)-ids.indexOf(a.id))}if(page==='shared'){if(sharedTypeFilter!=='all')list=list.filter(f=>sharedTypeFilter==='folders'?f.mimeType===folderMime:sharedTypeFilter==='images'?f.mimeType.startsWith('image/'):sharedTypeFilter==='videos'?f.mimeType.startsWith('video/'):sharedTypeFilter==='pdfs'?f.mimeType==='application/pdf':f.mimeType!==folderMime);if(sharedRoleFilter!=='all')list=list.filter(f=>(f.permissions||[]).some(p=>p.role===sharedRoleFilter));list=[...list].sort((a,b)=>sharedSort==='name'?a.name.localeCompare(b.name):sharedSort==='size'?Number(b.size||0)-Number(a.size||0):sharedSort==='modified'?new Date(b.modifiedTime||0).getTime()-new Date(a.modifiedTime||0).getTime():Date.parse(String(b.sharedWithMeTime||b.modifiedTime||''))-Date.parse(String(a.sharedWithMeTime||a.modifiedTime||'')))}return list},[files,page,ids,query,hidden,sharedTypeFilter,sharedRoleFilter,sharedSort])
 const toggle=(kind:'favorites'|'pinned'|'hidden',file:DriveFile)=>{const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden;const next=current.includes(file.id)?current.filter(id=>id!==file.id):[...current,file.id];writeIds(userEmail,kind,next);if(kind==='favorites')setFavorites(next);if(kind==='pinned')setPinned(next);if(kind==='hidden')setHidden(next);setMessage(`${file.name} ${current.includes(file.id)?'removed from':'added to'} ${kind}.`)}
 async function trashAction(file:DriveFile,action:'restore'|'delete'){if(action==='delete'&&!window.confirm(`Permanently delete “${file.name}”? This cannot be undone.`))return;setBusy(file.id);setError('');try{await performDriveAction(action,file.id);setFiles(current=>current.filter(f=>f.id!==file.id));setMessage(action==='restore'?`Restored “${file.name}”.`:`Permanently deleted “${file.name}”.`)}catch(e){setError(e instanceof Error?e.message:'The action failed.')}finally{setBusy('')}}

 const selectedFiles=visible.filter(file=>selected.includes(file.id))
 const toggleSelected=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id])
 const bulkLabel=(kind:'favorites'|'pinned'|'hidden')=>{
  const current=kind==='favorites'?favorites:kind==='pinned'?pinned:hidden
  const add=selectedFiles.filter(file=>!current.includes(file.id)).map(file=>file.id)
  const remove=selectedFiles.filter(file=>current.includes(file.id)).map(file=>file.id)
  const next=[...current.filter(id=>!remove.includes(id)),...add]
  writeIds(userEmail,kind,next)
  if(kind==='favorites')setFavorites(next);else if(kind==='pinned')setPinned(next);else setHidden(next)
  setMessage(`${selectedFiles.length} item(s) updated in ${kind}.`)
  setSelected([])
 }
 const runBulk=async(action:'download'|'favorite'|'pin'|'hide'|'trash'|'move')=>{
  if(!selectedFiles.length)return
  if(action==='favorite'||action==='pin'||action==='hide'){bulkLabel(action==='favorite'?'favorites':action==='pin'?'pinned':'hidden');return}
  if(action==='download'){selectedFiles.forEach(file=>openFile(file));setMessage(`Opened ${selectedFiles.length} item(s) in Google Drive for download.`);setSelected([]);return}
  if(action==='trash'){
   if(!window.confirm(`Move ${selectedFiles.length} selected item(s) to Trash?`))return
   setBulkBusy(true)
   try{for(const file of selectedFiles)await performDriveAction('trash',file.id);setFiles(current=>current.filter(file=>!selected.includes(file.id)));setMessage(`${selectedFiles.length} item(s) moved to Trash.`);setSelected([])}
   catch(e){setError(e instanceof Error?e.message:'Some items could not be moved to Trash.')}
   finally{setBulkBusy(false)}
   return
  }
  const destinationFolderId=window.prompt('Enter the destination Google Drive folder ID:')
  if(!destinationFolderId)return
  setBulkBusy(true)
  try{for(const file of selectedFiles)await performDriveAction('move',file.id,{destinationFolderId});setMessage(`${selectedFiles.length} item(s) moved.`);setSelected([]);await load()}
  catch(e){setError(e instanceof Error?e.message:'Some items could not be moved.')}
  finally{setBulkBusy(false)}
 }

 function renderPinPad(value:string,setValue:(value:string)=>void,label:string,length:4|6){
  const targetKey=label==='CONFIRM PIN'?'confirm':'primary'
  const inputId=`vault-pin-input-${label.toLowerCase().replace(/[^a-z0-9]+/g,'-')}`
  return <div className="vault-keypad-group">
   <span className="vault-keypad-label">{label}</span>
   <div className="vault-pin-slots" onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}}>
    {Array.from({length},(_,i)=><button type="button" key={i} className={`vault-pin-slot ${i<value.length?'filled':''} ${i===value.length?'current':''}`} onClick={()=>{setActivePinTarget(targetKey);document.getElementById(inputId)?.focus()}} aria-label={`PIN digit ${i+1}`}>{i<value.length?'•':''}</button>)}
   </div>
   <input id={inputId} className="vault-pin-keyboard-input" type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={value} maxLength={length} aria-label={label} onFocus={()=>setActivePinTarget(targetKey)} onChange={e=>setValue(e.target.value.replace(/\D/g,'').slice(0,length))}/>
   <div className="vault-keypad">
    {['1','2','3','4','5','6','7','8','9','clear','0','back'].map(key=><button type="button" key={key} className={key==='clear'||key==='back'?'utility':''} onClick={()=>setValue(key==='clear'?'':key==='back'?value.slice(0,-1):value.length<length?value+key:value)}>{key==='clear'?'Clear':key==='back'?'⌫':key}</button>)}
   </div>
  </div>
 }

 const info=pageInfo[page],Icon=info.icon
 if(page==='hidden'&&!vaultUnlocked)return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">PRIVATE WORKSPACE</p><h1><LockKeyhole size={25}/> Hidden Vault</h1><p>{storedPin?'Enter your PIN to unlock hidden items.':'Create a PIN to protect your Hidden Vault.'}</p></div></div><div className="library-settings-card vault-pin-card"><div className="vault-lock-mark"><ShieldCheck size={30}/></div><h2>{storedPin?'Unlock Hidden Vault':'Set your Hidden Vault PIN'}</h2><p>Your PIN is stored as a one-way hash in this browser. It is an app access lock, not file encryption.</p><FaceUnlockButton email={userEmail} onSuccess={()=>setVaultUnlocked(true)}/>{!storedPin&&<div className="vault-pin-length-picker"><span>PIN length</span><button type="button" className={newPinLength===4?'active':''} onClick={()=>{setNewPinLength(4);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>4 digits</button><button type="button" className={newPinLength===6?'active':''} onClick={()=>{setNewPinLength(6);setVaultPin('');setVaultPinConfirm('');setActivePinTarget('primary')}}>6 digits</button></div>}{renderPinPad(storedPin||activePinTarget==='primary'?vaultPin:vaultPinConfirm,storedPin||activePinTarget==='primary'?setVaultPin:setVaultPinConfirm,storedPin?'ENTER PIN':activePinTarget==='primary'?'CREATE PIN':'CONFIRM PIN',storedPin?activePinLength:newPinLength)}{vaultPinError&&<p className="library-message">{vaultPinError}</p>}<button className="library-primary vault-unlock-button" onClick={()=>void submitVaultPin()} disabled={vaultPinBusy}>{vaultPinBusy?'Please wait…':storedPin?'Unlock vault':activePinTarget==='primary'?'Continue to confirmation':'Confirm & create PIN'}</button></div></section>
 if(page==='settings'&&settingsLock&&!settingsUnlocked)return <section className="library-page settings-page settings-lock-screen"><div className={`settings-lock-card ${snapDetected?'snap-detected':''}`}><div className="settings-lock-topline"><span className="settings-lock-mark"><LockKeyhole size={25}/></span><span className="settings-lock-badge"><span/> PRIVATE AREA</span></div><span className="settings-kicker">DOC VAULT · SECURITY GATE</span><h1>Settings are locked</h1><p className="settings-lock-intro">To continue, make <strong>one sharp finger snap</strong> near your microphone.</p><div className={`snap-unlock-visual ${snapListenStatus==='listening'?'is-listening':''} ${snapDetected?'is-detected':''}`} aria-hidden="true"><div className="snap-visual-rings"><span/><span/><span/></div><div className="snap-visual-icon"><AudioLines size={32}/></div></div><div className="snap-instruction"><span className="snap-instruction-icon"><Mic size={16}/></span><span>{snapDetected?'SNAP RECOGNIZED':'MAKE ONE FINGER SNAP'}</span><span className="snap-live-dot"/></div><div className="snap-listen-status" role="status">{snapListenStatus==='requesting'?'Requesting microphone permission…':snapListenStatus==='listening'?'Microphone active · Waiting for a sharp finger snap':snapListenStatus==='denied'?'Microphone permission denied. Allow microphone access for localhost in your browser settings, then reopen Settings.':snapListenStatus==='error'?'Microphone unavailable. Check browser permissions and your input device, then reopen Settings.':'Preparing microphone…'}</div><div className="settings-lock-divider"/><small className="settings-lock-footnote">No clicking or button press is required. Voice and ordinary sounds are filtered; Settings opens when a snap-like sound is detected.</small></div></section>
 if(page==='settings')return <section className="library-page settings-page"><div className="library-heading"><div><p className="eyebrow">WORKSPACE CONTROL CENTER</p><h1><Settings size={25}/> Settings</h1><p>Personalize your Doc Vault experience and manage account security.</p></div><div className="settings-status-pill"><span/> All systems ready</div></div><div className="settings-layout"><div className="settings-main-column">
 <section className="settings-panel settings-profile-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">ACCOUNT</span><h2>Account & connection</h2><p>Your connected Google identity and Drive access.</p></div><span className="settings-icon"><ShieldCheck size={20}/></span></div><div className="settings-account-row"><div className="settings-account-avatar">{(userEmail[0]||'D').toUpperCase()}</div><div className="settings-account-copy"><strong>{userEmail.split('@')[0]||'Doc Vault user'}</strong><span>{userEmail}</span><small><i/> Google Drive connected</small></div><button className="library-secondary" onClick={onReconnect}>Reconnect Drive</button></div></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PERSONALIZATION</span><h2>Appearance & experience</h2><p>Make your workspace feel the way you like.</p></div><span className="settings-icon violet"><Files size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Default file view</strong><small>Choose how files open across your workspace.</small></span><select value={view} onChange={e=>{const v=e.target.value as 'grid'|'list';setView(v);saveSetting('view',v)}}><option value="grid">Grid view</option><option value="list">List view</option></select></label>
 <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose the workspace appearance. System follows your device preference.</small></span><select value={theme} onChange={e=>updateAppearance({theme:e.target.value as AppearancePreferences['theme']})}><option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option></select></label>
 <div className="settings-preference-row"><span><strong>Accent colour</strong><small>Personalize buttons, active navigation and highlights.</small></span><div className="dv-accent-picker">{[['violet','#7655d9','Violet'],['blue','#2878d0','Blue'],['indigo','#4f46e5','Indigo'],['emerald','#15966b','Emerald'],['rose','#df5278','Rose'],['orange','#d97706','Orange'],['teal','#0d9488','Teal']].map(([name,color,label])=><button type="button" key={name} title={label} aria-label={`${label} accent`} aria-pressed={accent===name} className={accent===name?'active':''} style={{'--swatch':color} as React.CSSProperties} onClick={()=>updateAppearance({accent:name as AppearancePreferences['accent']})}/>)}</div></div>
 <label className="settings-preference-row"><span><strong>Custom accent</strong><small>Choose any brand colour using the colour picker.</small></span><input aria-label="Custom accent colour" className="dv-colour-input" type="color" value={customAccent} onChange={e=>updateAppearance({accent:'custom',customAccent:e.target.value})}/></label>
 <label className="settings-preference-row"><span><strong>Interface density</strong><small>Adjust spacing in file lists and panels.</small></span><select value={density} onChange={e=>updateAppearance({density:e.target.value as AppearancePreferences['density']})}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
 <label className="settings-preference-row"><span><strong>Font size</strong><small>Adjust the overall interface text scale.</small></span><select value={fontSize} onChange={e=>updateAppearance({fontSize:e.target.value as AppearancePreferences['fontSize']})}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
 <label className="settings-preference-row"><span><strong>Corner style</strong><small>Choose the shape of cards and controls.</small></span><select value={corners} onChange={e=>updateAppearance({corners:e.target.value as AppearancePreferences['corners']})}><option value="rounded">Rounded</option><option value="sharp">Sharp</option></select></label>
 <label className="settings-preference-row"><span><strong>Sidebar</strong><small>Choose your preferred navigation width.</small></span><select value={sidebar} onChange={e=>updateAppearance({sidebar:e.target.value as AppearancePreferences['sidebar']})}><option value="expanded">Expanded</option><option value="collapsed">Collapsed</option></select></label>
 <div className="settings-preference-row"><span><strong>Reset appearance</strong><small>Restore the original Doc Vault appearance.</small></span><button type="button" className="library-secondary" onClick={()=>updateAppearance({theme:'light',accent:'violet',customAccent:'#7655d9',density:'comfortable',fontSize:'medium',corners:'rounded',sidebar:'expanded'})}>Reset to default</button></div>
 <label className="settings-preference-row"><span><strong>Default sorting</strong><small>Preferred file sorting order.</small></span><select value={sortBy} onChange={e=>{setSortBy(e.target.value);saveSetting('sort',e.target.value)}}><option value="modified">Last modified</option><option value="name">Name</option></select></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">UPLOAD EXPERIENCE</span><h2>Upload preferences</h2><p>Choose how Doc Vault responds to upload activity.</p></div><span className="settings-icon violet"><Cloud size={20}/></span></div>
 <label className="settings-preference-row"><span><strong>Upload completion notifications</strong><small>Show a notification when an upload finishes.</small></span><input type="checkbox" checked={uploadNotice} onChange={e=>{setUploadNotice(e.target.checked);saveSetting('upload-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Upload failure alerts</strong><small>Show an alert when an upload fails.</small></span><input type="checkbox" checked={failureNotice} onChange={e=>{setFailureNotice(e.target.checked);saveSetting('failure-notice',String(e.target.checked))}}/></label>
 <label className="settings-preference-row"><span><strong>Duplicate file warning</strong><small>Preference for warning before uploading a possible duplicate.</small></span><input type="checkbox" checked={duplicateWarning} onChange={e=>{setDuplicateWarning(e.target.checked);saveSetting('duplicate-warning',String(e.target.checked))}}/></label></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">SECURITY CENTER</span><h2>Settings lock & sound</h2><p>Unlock Settings automatically when your microphone detects a finger snap.</p></div><span className="settings-icon green"><LockKeyhole size={20}/></span></div>
 <div className="settings-preference-row"><span><strong>Require finger-snap unlock</strong><small>When enabled, Settings listens for a real finger snap each time you open it. Microphone access is required.</small></span><input type="checkbox" checked={settingsLock} onChange={e=>{const enabled=e.target.checked;setSettingsLock(enabled);localStorage.setItem(settingsLockKey,String(enabled));setSettingsUnlocked(true);setMessage(enabled?'Settings lock enabled. It will be required the next time you open Settings.':'Settings lock disabled.')}}/></div>
 <div className="settings-preference-row"><span><strong>Finger-snap confirmation sound</strong><small>Play a short sound effect after the microphone detects your snap.</small></span><input type="checkbox" checked={snapSound} onChange={e=>{setSnapSound(e.target.checked);localStorage.setItem(settingsSoundKey,String(e.target.checked));setMessage('Unlock sound preference saved.')}}/></div>
 <label className="settings-preference-row"><span><strong>Snap volume</strong><small>Adjust the unlock sound volume.</small></span><input aria-label="Snap volume" type="range" min="0" max="100" value={soundVolume} onChange={e=>{const v=Number(e.target.value);setSoundVolume(v);localStorage.setItem(keyFor(userEmail,'sound-volume'),String(v))}} onMouseUp={playSnap} onTouchEnd={playSnap}/></label>
 <label className="settings-preference-row"><span><strong>Auto-lock preference</strong><small>Automatically require finger-snap verification again after inactivity while Settings is open.</small></span><select value={autoLock} onChange={e=>{setAutoLock(e.target.value);saveSetting('auto-lock',e.target.value)}}><option value="0">Never</option><option value="1">1 minute</option><option value="5">5 minutes</option><option value="15">15 minutes</option></select></label>
 <div className="settings-preference-row"><span><strong>Hidden Vault PIN</strong><small>{localStorage.getItem(pinStorageKey)?'A PIN is configured for this browser. Verify your face to reset it.':'No PIN has been configured yet.'}</small></span><FaceUnlockButton email={userEmail} onSuccess={()=>{playSnap();localStorage.removeItem(pinStorageKey);localStorage.removeItem(pinLengthStorageKey);setVaultPin('');setVaultPinConfirm('');setNewPinLength(4);setActivePinTarget('primary');setVaultPinError('');setMessage('Face verified. Your old PIN has been reset. Open Hidden Vault to create a new PIN.')}}/></div>
 <div className="settings-preference-row"><span><strong>Biometric profile</strong><small>Manage the face profile registered on this browser and device.</small></span></div><FaceSettings email={userEmail}/></section>
 <section className="settings-panel"><div className="settings-panel-heading"><div><span className="settings-kicker">PRIVACY</span><h2>Local data controls</h2><p>Manage organization labels stored in this browser.</p></div><span className="settings-icon green"><ShieldCheck size={20}/></span></div><div className="settings-preference-row"><span><strong>Clear local organization labels</strong><small>Remove Favorites, Pinned and Hidden Vault labels for this account on this browser.</small></span><button className="library-danger" onClick={()=>{if(!window.confirm('Clear all Favorites, Pinned and Hidden Vault labels for this account on this browser?'))return;['favorites','pinned','hidden'].forEach(k=>localStorage.removeItem(keyFor(userEmail,k)));setFavorites([]);setPinned([]);setHidden([]);setMessage('Local organization labels cleared.')}}>Clear labels</button></div></section>
 </div><aside className="settings-side-column"><section className="settings-side-card settings-help-card"><span className="settings-side-icon"><Cloud size={20}/></span><h3>Doc Vault workspace</h3><p>Your files remain in Google Drive. Doc Vault manages the workspace experience and local organization preferences.</p><div className="settings-mini-stat"><span>Connection</span><strong>Connected</strong></div><div className="settings-mini-stat"><span>Preferences</span><strong>Saved locally</strong></div></section><section className="settings-side-card"><h3>Security status</h3><p>{settingsLock?'Settings access is protected by microphone-based finger-snap detection.':'Settings access lock is currently disabled.'}</p><div className="settings-mini-stat"><span>Unlock sound</span><strong>{snapSound?'Finger snap on':'Muted'}</strong></div><div className="settings-mini-stat"><span>Vault PIN</span><strong>{localStorage.getItem(pinStorageKey)?'Configured':'Not configured'}</strong></div></section><section className="settings-side-card"><h3>Storage & account</h3><p>Google Drive remains the source of truth for file storage. Storage totals should be read from Drive metadata rather than estimated in this browser.</p><button className="library-secondary" onClick={onReconnect}>Reconnect Google Drive</button></section></aside></div>{message&&<div className="settings-feedback" role="status">{message}</div>}</section>
 return <section className="library-page"><div className="library-heading"><div><p className="eyebrow">YOUR GOOGLE DRIVE</p><h1><Icon size={25}/> {info.title}</h1><p>{info.subtitle}</p></div><div className="library-heading-actions">{page==='hidden'&&<button className="library-secondary" onClick={()=>setVaultUnlocked(false)}><LockKeyhole size={15}/> Lock vault</button>}<button className="library-secondary" onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div>
 <div className="library-toolbar"><label><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${info.title.toLowerCase()}…`}/></label><div><button className={view==='grid'?'active':''} onClick={()=>setView('grid')}>Grid</button><button className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div></div>
 {page==='shared'&&<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:12,margin:'16px 0'}}><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared items</span><strong>{files.length}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Shared by</span><strong>{new Set(files.map(f=>f.sharingUser?.emailAddress||f.owners?.[0]?.emailAddress).filter(Boolean)).size}</strong></div><div className="settings-mini-stat" style={{padding:16,border:'1px solid #e5e7eb',borderRadius:12,background:'#fff'}}><span>Folders</span><strong>{files.filter(f=>f.mimeType===folderMime).length}</strong></div></div><div style={{display:'flex',flexWrap:'wrap',gap:10,margin:'0 0 16px'}}><select aria-label="Filter shared files by type" value={sharedTypeFilter} onChange={e=>setSharedTypeFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All file types</option><option value="folders">Folders</option><option value="images">Images</option><option value="videos">Videos</option><option value="pdfs">PDFs</option><option value="files">Other files</option></select><select aria-label="Filter shared files by permission" value={sharedRoleFilter} onChange={e=>setSharedRoleFilter(e.target.value)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="all">All permissions</option><option value="reader">Viewer</option><option value="commenter">Commenter</option><option value="writer">Editor</option><option value="owner">Owner</option></select><select aria-label="Sort shared files" value={sharedSort} onChange={e=>setSharedSort(e.target.value as typeof sharedSort)} style={{padding:'10px 12px',border:'1px solid #dbe1ea',borderRadius:10,background:'#fff'}}><option value="shared">Sort: Recently shared</option><option value="modified">Recently modified</option><option value="name">Name</option><option value="size">Largest first</option></select></div></>}
 {visible.length>0&&page!=='trash'&&<div className="bulk-selection-row">
 <label className="bulk-select-all"><input type="checkbox" checked={visible.length>0&&visible.every(file=>selected.includes(file.id))} onChange={e=>setSelected(e.target.checked?visible.map(file=>file.id):[])} /> Select all</label>
 {selected.length>0&&<div className="bulk-action-toolbar"><strong>{selected.length} selected</strong>
 <button onClick={()=>void runBulk('download')} disabled={bulkBusy}>Open / Download</button>{page!=='shared'&&<button onClick={()=>void runBulk('move')} disabled={bulkBusy}>Move</button>}<button onClick={()=>void runBulk('favorite')} disabled={bulkBusy}>Favourite</button><button onClick={()=>void runBulk('pin')} disabled={bulkBusy}>Pin</button><button onClick={()=>void runBulk('hide')} disabled={bulkBusy}>Hide</button>{page!=='shared'&&<button className="bulk-delete" onClick={()=>void runBulk('trash')} disabled={bulkBusy}>Delete</button>}<button className="bulk-clear" onClick={()=>setSelected([])}>Clear</button></div>}</div>}
 {error&&<div className="drive-feedback error"><AlertCircle size={17}/><span>{error}</span>{/sign in again|denied|permission/i.test(error)&&<button className="text-action" onClick={onReconnect}>Reconnect Google</button>}</div>}{message&&<div className="drive-feedback success">{message}</div>}
 {loading?<div className="drive-state">Loading {info.title.toLowerCase()}…</div>:visible.length===0?<div className="drive-state empty"><Icon size={26}/><strong>{page==='favorites'?'No favorites yet':page==='pinned'?'Nothing pinned':page==='hidden'?'Your Hidden Vault is empty':page==='trash'?'Trash is empty':page==='shared'?'No items shared with you':'No recent items found'}</strong><span>{page==='favorites'||page==='pinned'||page==='hidden'?'Open My files and use the item menu to organize files.':'Try refreshing or changing your search.'}</span></div>:<div className={view==='grid'?'library-grid':'library-list'}>{visible.map(file=><article className={`library-item ${selected.includes(file.id)?"is-selected":""}`} key={file.id}><label className="bulk-item-check" aria-label={`Select ${file.name}`}><input type="checkbox" checked={selected.includes(file.id)} onChange={()=>toggleSelected(file.id)}/></label><div className="library-item-icon"><FileTypeIcon file={file}/></div><div className="library-item-main"><strong title={file.name}>{file.name}{page==='favorites'&&<Heart size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#dc6488'}}/>}{page==='pinned'&&<Pin size={13} fill="currentColor" style={{display:'inline-block',verticalAlign:'-2px',marginLeft:7,color:'#7650d8'}}/>}</strong><small>{file.mimeType===folderMime?'Folder':file.mimeType} · {niceDate(file.modifiedTime)}{page==='shared'?` · Shared ${niceDate(file.sharedWithMeTime||file.modifiedTime)}`:''}</small>{page==='shared'&&<small style={{display:'block',marginTop:4,color:'#64748b'}}>From: {file.sharingUser?.displayName||file.owners?.[0]?.displayName||file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress||'Owner details unavailable'}{(file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress)?` (${file.sharingUser?.emailAddress||file.owners?.[0]?.emailAddress})`:''} · Access: {({reader:'Viewer',commenter:'Commenter',writer:'Editor',owner:'Owner'} as Record<string,string>)[file.permissions?.[0]?.role||'']||'Not provided by Google'}</small>}</div><div className="library-item-actions">{page==='trash'?<><button title="Restore" onClick={()=>void trashAction(file,'restore')} disabled={busy===file.id}><RotateCcw size={16}/></button><button title="Permanently delete" onClick={()=>void trashAction(file,'delete')} disabled={busy===file.id}><XCircle size={16}/></button></>:<><button title="Open in Drive" onClick={()=>openFile(file)}><ExternalLink size={16}/></button><button title={favorites.includes(file.id)?'Remove favorite':'Add favorite'} onClick={()=>toggle('favorites',file)}><Heart size={16} fill={favorites.includes(file.id)?'currentColor':'none'}/></button><button title={pinned.includes(file.id)?'Unpin':'Pin'} onClick={()=>toggle('pinned',file)}><Pin size={16}/></button><button title={hidden.includes(file.id)?'Unhide':'Hide'} onClick={()=>toggle('hidden',file)}>{hidden.includes(file.id)?<Eye size={16}/>:<EyeOff size={16}/>}</button></>}</div></article>)}</div>}</section>
}

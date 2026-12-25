import { useEffect, useRef, useState } from 'react'
import { Camera, ScanFace, ShieldCheck, Trash2, X, LockKeyhole, CheckCircle2, AlertCircle } from 'lucide-react'
import * as faceapi from 'face-api.js'
import './face-auth.css'

const TEMPLATE_KEY = (email: string) => `docvault:face-template:${email}`
const DB_NAME = 'docvault-biometric'
const STORE = 'keys'
const MODEL_URL = '/face-models'

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
async function getCryptoKey(email: string): Promise<CryptoKey> {
  const db = await openKeyDb()
  const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(email)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  if (existing) { db.close(); return existing }
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(key, email)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  db.close()
  return key
}
async function saveTemplate(email: string, descriptor: number[]) {
  const key = await getCryptoKey(email)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = new TextEncoder().encode(JSON.stringify(descriptor))
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data)
  localStorage.setItem(TEMPLATE_KEY(email), JSON.stringify({ iv: Array.from(iv), data: Array.from(new Uint8Array(encrypted)) }))
}
async function readTemplate(email: string): Promise<number[] | null> {
  const raw = localStorage.getItem(TEMPLATE_KEY(email))
  if (!raw) return null
  try {
    const item = JSON.parse(raw)
    const key = await getCryptoKey(email)
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(item.iv) }, key, new Uint8Array(item.data))
    return JSON.parse(new TextDecoder().decode(plain))
  } catch { return null }
}
let modelsPromise: Promise<void> | null = null
async function loadModels() {
  if (!modelsPromise) {
    modelsPromise = Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
    ]).then(() => undefined).catch(error => { modelsPromise = null; throw error })
  }
  return modelsPromise
}
function distance(a: number[], b: number[]) {
  return Math.sqrt(a.reduce((sum, value, index) => sum + (value - (b[index] || 0)) ** 2, 0))
}
async function captureDescriptor(video: HTMLVideoElement) {
  const result = await faceapi.detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 }))
    .withFaceLandmarks().withFaceDescriptor()
  return result ? Array.from(result.descriptor) : null
}

export function FaceSettings({ email }: { email: string }) {
  const video = useRef<HTMLVideoElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [active, setActive] = useState(() => !!localStorage.getItem(TEMPLATE_KEY(email)))
  const [camera, setCamera] = useState(false)
  const stop = () => {
    stream.current?.getTracks().forEach(track => track.stop())
    stream.current = null
    setCamera(false)
  }
  useEffect(() => () => { stream.current?.getTracks().forEach(track => track.stop()) }, [])
  const register = async () => {
    setBusy(true); setStatus('Loading local recognition models…')
    try {
      await loadModels()
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false })
      setCamera(true)
      await new Promise(resolve => setTimeout(resolve, 200))
      if (!video.current) throw new Error('Camera preview is not ready.')
      video.current.srcObject = stream.current
      await video.current.play()
      await new Promise(resolve => setTimeout(resolve, 800))
      const descriptor = await captureDescriptor(video.current)
      if (!descriptor) throw new Error('No face detected. Keep your face centered in good lighting and try again.')
      await saveTemplate(email, descriptor)
      setActive(true); setStatus('Face profile registered on this device.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not register face.')
    } finally { stop(); setBusy(false) }
  }
  const remove = () => {
    localStorage.removeItem(TEMPLATE_KEY(email))
    setActive(false); setStatus('Face profile removed from this browser.')
  }
  return <div className="face-security-card">
    <div className="face-security-copy">
      <strong>Webcam face unlock</strong>
      <small>{active ? 'A face profile is registered on this device.' : 'Register a face profile for convenient Hidden Vault access.'} Processing is performed locally in this browser; the encrypted template stays on this device.</small>
      <div className="face-security-status"><span className={active ? 'is-on' : ''} />{active ? 'Face profile active' : 'Not configured'}</div>
      {status && <p role="status">{status}</p>}
    </div>
    <div className="face-security-actions">
      <button className="library-secondary" onClick={() => void register()} disabled={busy}><ScanFace size={15} />{busy ? 'Registering…' : active ? 'Re-register face' : 'Register face'}</button>
      {active && <button className="library-danger" onClick={remove}><Trash2 size={15}/>Remove</button>}
    </div>
    {camera && <div className="face-camera-modal"><div className="face-camera-panel">
      <ScanFace size={30}/><strong>Face registration</strong><span>Look directly at your camera in good lighting.</span>
      <video ref={video} muted playsInline autoPlay/>
      <small>Face matching runs locally in this browser.</small>
      <button className="library-secondary" onClick={stop}><X size={16}/>Cancel</button>
    </div></div>}
  </div>
}

type AuthState = 'starting' | 'scanning' | 'success' | 'error'
export function FaceUnlockButton({ email, onSuccess }: { email: string; onSuccess: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [show, setShow] = useState(false)
  const [authState, setAuthState] = useState<AuthState>('starting')
  const [message, setMessage] = useState('Preparing secure camera access')

  const close = () => {
    streamRef.current?.getTracks().forEach(track => track.stop())
    streamRef.current = null
    setShow(false)
    setBusy(false)
  }
  useEffect(() => () => { streamRef.current?.getTracks().forEach(track => track.stop()) }, [])

  const verify = async () => {
    setBusy(true); setError(''); setShow(true)
    setAuthState('starting'); setMessage('Preparing secure camera access')
    try {
      const template = await readTemplate(email)
      if (!template) throw new Error('No usable face profile found. Use your PIN or register your face again.')
      setMessage('Loading on-device recognition models')
      await loadModels()
      setMessage('Requesting camera permission')
      streamRef.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false })
      if (!video.current) throw new Error('Camera could not be initialized.')
      video.current.srcObject = streamRef.current
      await video.current.play()
      setAuthState('scanning')
      setMessage('Align your face with the scanner')
      let descriptor: number[] | null = null
      const deadline = Date.now() + 9000
      while (Date.now() < deadline && !descriptor) {
        descriptor = await captureDescriptor(video.current)
        if (!descriptor) await new Promise(resolve => setTimeout(resolve, 350))
      }
      if (!descriptor) throw new Error('No face detected. Check lighting and try again.')
      setMessage('Comparing encrypted face profile')
      const score = distance(template, descriptor)
      if (score > 0.48) throw new Error('Face did not match. Try again or use your PIN.')
      setAuthState('success')
      setMessage('Identity verified. Opening Hidden Vault')
      await new Promise(resolve => setTimeout(resolve, 650))
      close()
      onSuccess()
    } catch (error) {
      setAuthState('error')
      setMessage('Verification could not be completed')
      setError(error instanceof Error ? error.message : 'Face verification failed.')
      streamRef.current?.getTracks().forEach(track => track.stop())
      streamRef.current = null
      setBusy(false)
    }
  }

  return <div className="face-unlock-area">
    <button className="library-secondary face-unlock-button" onClick={() => void verify()} disabled={busy}>
      <ScanFace size={16}/>{busy ? 'Verifying identity…' : 'Unlock with face'}
    </button>
    {show && <div className="face-auth-overlay" role="dialog" aria-modal="true" aria-label="Face authentication">
      <div className={`face-auth-card state-${authState}`}>
        <div className="face-auth-topline"><span className="face-auth-brand-mark"><LockKeyhole size={15}/></span><span>DOC VAULT <b>SECURITY</b></span><span className="face-auth-encrypted">LOCAL VERIFICATION</span></div>
        <div className="face-auth-orb-wrap">
          <div className="face-auth-orbit orbit-one"/><div className="face-auth-orbit orbit-two"/>
          <div className="face-auth-scanline"/>
          <div className="face-auth-avatar" aria-hidden="true">{authState === 'success' ? <CheckCircle2 size={62}/> : authState === 'error' ? <AlertCircle size={62}/> : '👤'}</div>
          <div className="face-auth-corner corner-tl"/><div className="face-auth-corner corner-tr"/><div className="face-auth-corner corner-bl"/><div className="face-auth-corner corner-br"/>
        </div>
        <div className="face-auth-copy">
          <span className="face-auth-eyebrow">{authState === 'success' ? 'ACCESS APPROVED' : authState === 'error' ? 'AUTHENTICATION FAILED' : 'BIOMETRIC AUTHENTICATION'}</span>
          <h2>{authState === 'success' ? 'Identity verified' : authState === 'error' ? 'Unable to verify' : 'Verifying your identity'}</h2>
          <p>{authState === 'error' ? error : message}</p>
        </div>
        <div className="face-auth-progress"><span/></div>
        <div className="face-auth-footer"><span><i className={authState === 'success' ? 'secure' : authState === 'error' ? 'failed' : ''}/>{authState === 'success' ? 'Secure session established' : authState === 'error' ? 'Vault remains locked' : 'Camera active · Video stays on this device'}</span>
          {authState === 'error' ? <button onClick={close}>Close</button> : <span className="face-auth-step">{authState === 'success' ? 'COMPLETE' : 'PLEASE WAIT'}</span>}
        </div>
        <video ref={video} className="face-auth-video" muted playsInline autoPlay aria-hidden="true"/>
        {authState !== 'success' && authState !== 'error' && <button className="face-auth-cancel" onClick={close}>Cancel authentication</button>}
      </div>
    </div>}
    {error && !show && <p className="face-error" role="alert">{error}</p>}
  </div>
}

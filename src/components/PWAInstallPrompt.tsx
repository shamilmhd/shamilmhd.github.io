import { useEffect, useState } from 'react'
import { Download, X } from 'lucide-react'

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

export default function PWAInstallPrompt() {
  const [installEvent, setInstallEvent] = useState<InstallPromptEvent | null>(null)
  const [showIOSHelp, setShowIOSHelp] = useState(false)
  const [hidden, setHidden] = useState(() => {
    try { return sessionStorage.getItem('docvault:pwa-install-dismissed') === '1' } catch { return false }
  })

  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true
    if (standalone) return

    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent)
    if (isIOS) setShowIOSHelp(true)

    const handlePrompt = (event: Event) => {
      event.preventDefault()
      setInstallEvent(event as InstallPromptEvent)
    }
    const handleInstalled = () => {
      setInstallEvent(null)
      setShowIOSHelp(false)
      setHidden(true)
    }
    window.addEventListener('beforeinstallprompt', handlePrompt)
    window.addEventListener('appinstalled', handleInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', handlePrompt)
      window.removeEventListener('appinstalled', handleInstalled)
    }
  }, [])

  if (hidden || (!installEvent && !showIOSHelp)) return null

  const dismiss = () => {
    setHidden(true)
    try { sessionStorage.setItem('docvault:pwa-install-dismissed', '1') } catch { /* storage may be unavailable */ }
  }

  const install = async () => {
    if (!installEvent) return
    await installEvent.prompt()
    const choice = await installEvent.userChoice
    if (choice.outcome === 'accepted') setHidden(true)
    setInstallEvent(null)
  }

  return <aside role="region" aria-label="Install Doc Vault" style={{ position: 'fixed', zIndex: 1200, left: 16, right: 16, bottom: 'max(16px, env(safe-area-inset-bottom))', maxWidth: 440, margin: '0 auto', padding: '14px 16px', borderRadius: 16, background: '#101f38', color: '#fff', boxShadow: '0 12px 40px rgba(0,0,0,.28)', display: 'flex', alignItems: 'center', gap: 12 }}>
    <img src="/brand/doc-vault-mark.svg" alt="" width="42" height="42" style={{ borderRadius: 10, flexShrink: 0 }} />
    <div style={{ flex: 1, minWidth: 0 }}>
      <strong style={{ display: 'block', fontSize: 14 }}>Install Doc Vault</strong>
      <span style={{ display: 'block', fontSize: 12, opacity: .82, marginTop: 3 }}>{showIOSHelp && !installEvent ? 'Tap Share, then Add to Home Screen.' : 'Add the app to your home screen for a full-screen experience.'}</span>
    </div>
    {installEvent && <button type="button" onClick={() => void install()} style={{ border: 0, borderRadius: 10, padding: '10px 13px', background: '#f59e0b', color: '#101522', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}><Download size={15} style={{ verticalAlign: 'middle', marginRight: 5 }} />Install</button>}
    <button type="button" onClick={dismiss} aria-label="Dismiss install prompt" style={{ border: 0, background: 'transparent', color: '#fff', padding: 5, cursor: 'pointer' }}><X size={18} /></button>
  </aside>
}

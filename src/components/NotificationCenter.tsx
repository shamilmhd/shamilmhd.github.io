import { useCallback, useEffect, useState } from 'react'
import { Bell, Check, ExternalLink, Trash2, X } from 'lucide-react'
import { supabase } from '../services/supabase'

type NotificationItem = {
  id: string
  type: string
  title: string
  message: string
  document_id: string | null
  document_name: string | null
  is_read: boolean
  created_at: string
}

export default function NotificationCenter({ userId }: { userId: string }) {
  const [items, setItems] = useState<NotificationItem[]>([])
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const unread = items.filter(item => !item.is_read).length

  const load = useCallback(async () => {
    if (!supabase) return
    setLoading(true)
    const { data, error } = await supabase
      .from('document_notifications')
      .select('id,type,title,message,document_id,document_name,is_read,created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(40)
    if (!error && data) setItems(data as NotificationItem[])
    if (error) console.warn('Could not load notifications', error.message)
    setLoading(false)
  }, [userId])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 30000)
    const channel = supabase?.channel(`document-notifications-${userId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'document_notifications',
        filter: `user_id=eq.${userId}`,
      }, () => void load())
      .subscribe()
    return () => {
      window.clearInterval(timer)
      if (channel) void supabase?.removeChannel(channel)
    }
  }, [load, userId])

  const markRead = async (item: NotificationItem) => {
    if (!supabase || item.is_read) return
    const { error } = await supabase.from('document_notifications')
      .update({ is_read: true }).eq('id', item.id).eq('user_id', userId)
    if (!error) setItems(current => current.map(row => row.id === item.id ? { ...row, is_read: true } : row))
  }

  const markAllRead = async () => {
    if (!supabase || unread === 0) return
    const { error } = await supabase.from('document_notifications')
      .update({ is_read: true }).eq('user_id', userId).eq('is_read', false)
    if (!error) setItems(current => current.map(row => ({ ...row, is_read: true })))
  }

  const remove = async (id: string) => {
    if (!supabase) return
    const { error } = await supabase.from('document_notifications').delete().eq('id', id).eq('user_id', userId)
    if (!error) setItems(current => current.filter(row => row.id !== id))
  }

  const openDocument = (item: NotificationItem) => {
    void markRead(item)
    if (item.document_id) window.open(`https://drive.google.com/open?id=${encodeURIComponent(item.document_id)}`, '_blank', 'noopener,noreferrer')
    setOpen(false)
  }

  return <div style={{ position: 'relative' }}>
    <button type="button" aria-label={`Notifications, ${unread} unread`} data-docvault-notification-bell="true" title="Notifications" onClick={() => { setOpen(value => !value); if (!open) void load() }} style={{ position: 'relative', display: 'grid', placeItems: 'center', width: 40, height: 40, minWidth: 40, height: 40, border: '1px solid rgba(148,163,184,.4)', borderRadius: 11, background: 'transparent', color: 'inherit', cursor: 'pointer' }}>
      <Bell size={18}/>
      {unread > 0 && <span style={{ position: 'absolute', top: -5, right: -5, minWidth: 17, height: 17, padding: '0 4px', display: 'grid', placeItems: 'center', borderRadius: 99, background: '#ef4444', color: '#fff', fontSize: 10, fontWeight: 700 }}>{unread > 99 ? '99+' : unread}</span>}
    </button>
    {open && <div style={{ position: 'absolute', zIndex: 100, top: 46, right: 0, width: 'min(360px, calc(100vw - 32px))', maxHeight: 480, overflow: 'hidden', border: '1px solid rgba(148,163,184,.28)', borderRadius: 14, background: 'var(--panel-bg, #fff)', color: 'var(--text-primary, #172033)', boxShadow: '0 16px 48px rgba(0,0,0,.18)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 15px', borderBottom: '1px solid rgba(148,163,184,.2)' }}>
        <strong style={{ fontSize: 14 }}>Notifications {unread > 0 ? `(${unread})` : ''}</strong>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          {unread > 0 && <button type="button" onClick={() => void markAllRead()} style={{ border: 0, background: 'transparent', color: '#6474d9', fontSize: 11, cursor: 'pointer' }}>Mark all read</button>}
          <button type="button" aria-label="Close notifications" onClick={() => setOpen(false)} style={{ border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer' }}><X size={16}/></button>
        </div>
      </div>
      <div style={{ maxHeight: 420, overflowY: 'auto' }}>
        {loading && items.length === 0 ? <p style={{ padding: 18, fontSize: 12, opacity: .7 }}>Loading notifications…</p> : items.length === 0 ? <p style={{ padding: 22, textAlign: 'center', fontSize: 12, opacity: .65 }}>You're all caught up. New activity will appear here.</p> : items.map(item => <div key={item.id} style={{ display: 'flex', gap: 9, padding: '12px 13px', borderBottom: '1px solid rgba(148,163,184,.14)', background: item.is_read ? 'transparent' : 'rgba(99,102,241,.055)' }}>
          <button type="button" onClick={() => openDocument(item)} style={{ flex: 1, minWidth: 0, textAlign: 'left', border: 0, padding: 0, background: 'transparent', color: 'inherit', cursor: item.document_id ? 'pointer' : 'default' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 650 }}>{!item.is_read && <i style={{ width: 6, height: 6, borderRadius: 9, background: '#6366f1' }}/ >}{item.title}</span>
            <span style={{ display: 'block', marginTop: 4, fontSize: 11, lineHeight: 1.45, opacity: .75 }}>{item.message}</span>
            <span style={{ display: 'block', marginTop: 5, fontSize: 10, opacity: .5 }}>{new Date(item.created_at).toLocaleString()}</span>
          </button>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {!item.is_read && <button type="button" title="Mark as read" onClick={() => void markRead(item)} style={{ border: 0, background: 'transparent', color: '#6474d9', cursor: 'pointer' }}><Check size={14}/></button>}
            <button type="button" title="Delete notification" onClick={() => void remove(item.id)} style={{ border: 0, background: 'transparent', color: 'inherit', opacity: .55, cursor: 'pointer' }}><Trash2 size={14}/></button>
          </div>
        </div>)}
      </div>
      <div style={{ padding: '8px 13px', fontSize: 10, opacity: .55, borderTop: '1px solid rgba(148,163,184,.16)' }}>In-app activity updates</div>
    </div>}
  </div>
}

import { supabase } from './supabase'

export interface ReportHistoryEntry {
  id: string
  title: string
  template: string
  content: string
  updatedAt: string
  createdAt: string
  isDraft: boolean
}

type ReportHistoryRow = {
  id: string
  title: string
  template: string
  content: string
  updated_at: string
  created_at: string
  is_draft: boolean
}

async function requireUserId(): Promise<string> {
  if (!supabase) throw new Error('Supabase is not configured. Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.')
  const { data, error } = await supabase.auth.getUser()
  if (error || !data.user) throw new Error('Sign in to save and access your report history.')
  return data.user.id
}

function mapRow(row: ReportHistoryRow): ReportHistoryEntry {
  return {
    id: row.id,
    title: row.title,
    template: row.template,
    content: row.content,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    isDraft: row.is_draft,
  }
}

export async function listReportHistory(): Promise<ReportHistoryEntry[]> {
  if (!supabase) throw new Error('Supabase is not configured.')
  await requireUserId()
  const { data, error } = await supabase
    .from('report_history')
    .select('id,title,template,content,updated_at,created_at,is_draft')
    .order('updated_at', { ascending: false })
    .limit(100)
  if (error) throw new Error(`Could not load report history: ${error.message}`)
  return (data ?? []).map(row => mapRow(row as ReportHistoryRow))
}

export async function saveReportHistory(entry: Pick<ReportHistoryEntry, 'id' | 'title' | 'template' | 'content' | 'isDraft'>): Promise<ReportHistoryEntry> {
  if (!supabase) throw new Error('Supabase is not configured.')
  const userId = await requireUserId()
  const { data, error } = await supabase
    .from('report_history')
    .upsert({
      id: entry.id,
      user_id: userId,
      title: entry.title.trim().slice(0, 180) || 'Untitled Report',
      template: entry.template,
      content: entry.content,
      is_draft: entry.isDraft,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'id' })
    .select('id,title,template,content,updated_at,created_at,is_draft')
    .single()
  if (error) throw new Error(`Could not save report: ${error.message}`)
  return mapRow(data as ReportHistoryRow)
}

export async function deleteReportHistory(id: string): Promise<void> {
  if (!supabase) throw new Error('Supabase is not configured.')
  await requireUserId()
  const { error } = await supabase.from('report_history').delete().eq('id', id)
  if (error) throw new Error(`Could not delete report: ${error.message}`)
}

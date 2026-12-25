import { supabase } from './supabase'

export interface FileTag {
  id: string
  name: string
  color: string
  created_at: string
}

export type FileTagMap = Record<string, FileTag[]>

async function requireUserId(): Promise<string> {
  if (!supabase) throw new Error('Supabase is not configured.')
  const { data, error } = await supabase.auth.getUser()
  if (error || !data.user) throw new Error('Sign in to manage your custom tags.')
  return data.user.id
}

export async function listFileTags(): Promise<FileTag[]> {
  if (!supabase) throw new Error('Supabase is not configured.')
  await requireUserId()
  const { data, error } = await supabase.from('file_tags').select('id,name,color,created_at').order('name')
  if (error) throw new Error(error.message)
  return (data ?? []) as FileTag[]
}

export async function listFileTagAssignments(fileIds: string[]): Promise<FileTagMap> {
  if (!supabase) throw new Error('Supabase is not configured.')
  if (!fileIds.length) return {}
  await requireUserId()
  const { data: assignments, error: assignmentError } = await supabase.from('file_tag_assignments')
    .select('drive_file_id,tag_id').in('drive_file_id', fileIds)
  if (assignmentError) throw new Error(assignmentError.message)
  const tagIds = [...new Set((assignments ?? []).map(row => row.tag_id as string))]
  if (!tagIds.length) return {}
  const { data: tags, error: tagsError } = await supabase.from('file_tags')
    .select('id,name,color,created_at').in('id', tagIds)
  if (tagsError) throw new Error(tagsError.message)
  const tagsById = new Map((tags ?? []).map(tag => [tag.id, tag as FileTag]))
  const result: FileTagMap = {}
  for (const assignment of assignments ?? []) {
    const tag = tagsById.get(assignment.tag_id as string)
    if (tag) (result[assignment.drive_file_id] ??= []).push(tag)
  }
  return result
}

export async function createFileTag(input: { name: string; color: string }): Promise<FileTag> {
  if (!supabase) throw new Error('Supabase is not configured.')
  const userId = await requireUserId()
  const name = input.name.trim().replace(/\s+/g, ' ')
  if (!name || name.length > 32) throw new Error('Tag names must be between 1 and 32 characters.')
  if (!/^#[0-9a-f]{6}$/i.test(input.color)) throw new Error('Choose a valid tag colour.')
  const { data, error } = await supabase.from('file_tags')
    .insert({ user_id: userId, name, color: input.color })
    .select('id,name,color,created_at').single()
  if (error) throw new Error(error.code === '23505' ? 'A tag with this name already exists.' : error.message)
  return data as FileTag
}

export async function updateFileTag(tagId: string, input: { name: string; color: string }): Promise<FileTag> {
  if (!supabase) throw new Error('Supabase is not configured.')
  await requireUserId()
  const name = input.name.trim().replace(/\s+/g, ' ')
  if (!name || name.length > 32) throw new Error('Tag names must be between 1 and 32 characters.')
  if (!/^#[0-9a-f]{6}$/i.test(input.color)) throw new Error('Choose a valid tag colour.')
  const { data, error } = await supabase.from('file_tags').update({ name, color: input.color })
    .eq('id', tagId).select('id,name,color,created_at').single()
  if (error) throw new Error(error.code === '23505' ? 'A tag with this name already exists.' : error.message)
  return data as FileTag
}

export async function deleteFileTag(tagId: string): Promise<void> {
  if (!supabase) throw new Error('Supabase is not configured.')
  await requireUserId()
  const { error } = await supabase.from('file_tags').delete().eq('id', tagId)
  if (error) throw new Error(error.message)
}

export async function setFilesForTag(tagId: string, fileIds: string[], assigned: boolean): Promise<void> {
  if (!supabase) throw new Error('Supabase is not configured.')
  if (!fileIds.length) return
  const userId = await requireUserId()
  if (assigned) {
    const rows = fileIds.map(drive_file_id => ({ user_id: userId, tag_id: tagId, drive_file_id }))
    const { error } = await supabase.from('file_tag_assignments').upsert(rows, { onConflict: 'user_id,tag_id,drive_file_id', ignoreDuplicates: true })
    if (error) throw new Error(error.message)
  } else {
    const { error } = await supabase.from('file_tag_assignments').delete().eq('tag_id', tagId).in('drive_file_id', fileIds)
    if (error) throw new Error(error.message)
  }
}

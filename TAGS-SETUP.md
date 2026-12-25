# Doc Vault — Custom Tags & Labels

## What this adds

- Create personal tags with a name and colour.
- Edit or delete tags.
- Apply multiple tags to one file.
- Apply/remove a tag across multiple selected files.
- Display tag chips in Grid and List views.
- Filter the current Google Drive file listing by tag.
- Store tag definitions and file associations in Supabase; file contents remain in Google Drive.
- Row-level security restricts each user's tags and assignments to that user.

## Supabase setup

Run the migration in the Supabase SQL Editor:

`supabase/migrations/005_custom_tags.sql`

The migration creates `public.file_tags` and `public.file_tag_assignments`, enables RLS, adds owner-only policies, and creates indexes.

## How to use

1. Open **My Files**.
2. Open a file's three-dot menu and choose **Manage tags**, or select multiple files and choose **Manage tags** in the selection toolbar.
3. Create a tag with a name and colour.
4. Tick the tag to apply it to the target file(s). Untick it to remove it.
5. Use **Advanced search → Custom tag** to filter the currently loaded folder/search results.

## Notes

- Tags are Doc Vault metadata and do not modify Google Drive file names, contents, or native Drive labels.
- Tags are private to the signed-in Doc Vault account.
- Tag filtering applies to files currently loaded in the Drive view; use **Load more** where available to load additional results.
- The UI reports Supabase errors if the migration has not yet been applied or the user is not authenticated.

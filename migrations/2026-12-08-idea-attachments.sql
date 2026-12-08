-- Idea attachments: files stored in the private Supabase Storage bucket "idea-files",
-- listed on each idea as [{"name": "...", "path": "<object path in idea-files>", "size": bytes, "added": "YYYY-MM-DD"}].
-- The app downloads them through short-lived signed URLs; only staff (admin / director) can read them.
alter table public.ideas add column if not exists attachments jsonb not null default '[]'::jsonb;

-- Bucket is created via the Storage API (private, 50 MB limit). Read access for staff only:
drop policy if exists "staff read idea files" on storage.objects;
create policy "staff read idea files" on storage.objects
  for select to authenticated
  using (bucket_id = 'idea-files' and public.is_staff());

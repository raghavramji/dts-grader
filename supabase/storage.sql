-- Supabase only: run once as project owner. This bucket is accessed by the backend.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('dts-private','dts-private',false,20971520,array['application/pdf','image/jpeg','image/png'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
-- No browser/public upload policies are needed for the server-mediated v1 transport.

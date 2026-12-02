-- Private bucket for the original uploaded files. Only the server's secret key can read or write it:
-- with no storage policies, the public (anon) key gets nothing. 4 MB matches the upload limit.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('uploads', 'uploads', false, 4194304,
        array['text/csv', 'application/xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

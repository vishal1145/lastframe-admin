-- Uploading the original film file.
-- New status 'uploaded': the original is in the storage and waits for FFmpeg (draft -> uploading -> uploaded -> processing -> ready).

alter table videos drop constraint videos_status_check;
alter table videos add constraint videos_status_check check (status in ('draft', 'uploading', 'uploaded', 'processing', 'ready', 'failed'));

alter table videos
  add column source_name      text,     -- the file's name on the admin's computer, e.g. "Barbarik final v3.mov"
  add column source_size      bigint,   -- bytes
  -- an upload that is under way (all null when none is)
  add column upload_key       text,     -- where the file is being written; becomes source_key when the upload is confirmed
  add column upload_id        text,     -- the storage's id for an upload in parts; null when the file goes in one request
  add column upload_name      text,
  add column upload_size      bigint,
  add column upload_part_size bigint;

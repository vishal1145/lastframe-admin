-- The FFmpeg worker (uploaded -> processing -> ready / failed).

alter table videos
  add column progress        smallint check (progress between 0 and 100),  -- how far the worker is, in percent; null when it is not working
  add column processing_beat timestamptz,                                  -- the worker's "still alive" mark, renewed every few seconds
  add column attempts        integer not null default 0;                   -- how many times processing was started for the current original

-- the worker's queue
create index videos_queue on videos (updated_at) where status in ('uploaded', 'processing');

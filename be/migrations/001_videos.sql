-- The video catalog: one row per film. Files are not stored here, only their keys in the storage (see storage.js).

create table videos (
  id               bigint generated always as identity primary key,
  slug             text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title            text not null,
  description      text not null default '',
  category         text not null default '',   -- e.g. 'Product Commercials'
  kind             text not null default '',   -- e.g. 'App ad', 'Short film'
  duration_seconds integer check (duration_seconds >= 0),
  width            integer check (width > 0),
  height           integer check (height > 0),

  -- draft: row made, no file yet · uploading: the original is being uploaded · processing: FFmpeg is cutting it into
  -- stream pieces · ready: can be played · failed: processing broke (see error)
  status           text not null default 'draft' check (status in ('draft', 'uploading', 'processing', 'ready', 'failed')),
  error            text,

  -- storage keys (paths inside the bucket), never full addresses
  source_key       text,   -- the uploaded original, e.g. originals/42/source.mp4
  hls_key          text,   -- the stream's master playlist, e.g. hls/42/master.m3u8
  mp4_key          text,   -- single-file fallback for browsers that cannot stream
  poster_key       text,   -- the thumbnail
  clip_key         text,   -- the short silent preview loop

  sort_order       integer not null default 0,
  published_at     timestamptz,   -- null = hidden from the site
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- the site's list: published, ready films in their set order
create index videos_listing on videos (sort_order, id) where published_at is not null and status = 'ready';

create function touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

create trigger videos_touch before update on videos for each row execute function touch_updated_at();

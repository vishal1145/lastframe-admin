-- Stills along each film for the site's film strips (worker.js writes frames/01.jpg … next to the film's pieces).

alter table videos
  add column frame_count smallint not null default 0;  -- how many stills the worker made; 0 for films processed before this

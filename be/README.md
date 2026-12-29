# Last Frame video backend (`be/`)

The API and the FFmpeg worker behind `api.lastframe.studio`. The admin page (`../fe`) uses it to upload films; the
public site (`lastframe.studio`) reads the catalog and plays the streams from it.

Node 20.12+, PostgreSQL, S3-compatible storage (AWS S3 today; see `services/storage.js`).

## How a film moves through it

1. The admin creates a film (`draft`) and picks a file. The browser gets a short-lived upload address and sends the
   file **straight to the storage** (`originals/<id>/…`); it never passes through this server.
2. `POST …/upload/complete` checks the file really arrived; the film becomes `uploaded`.
3. `worker.js` polls for `uploaded` films: downloads the original, makes a poster, six stills, a muted preview clip (the whole film
   when it is 40 s or shorter) and an HLS ladder (1080/720/480/360), uploads them to `hls/<id>/<version>/`, marks the
   film `ready`, and removes the previous version's files.
4. The site lists films that are `ready` **and** published (admin "Show on site"), in admin "Order". The card plays the
   clip; a click plays the HLS stream. Its Ad Studio page (`lastframe.studio/ads`) lists only the films whose
   admin "Category" is `Ad`.

The originals are never publicly reachable. Only `hls/` is served.

## Layout

```
index.js          Express app: CORS, /media dev proxy, /health, mounts the routers, error handler
worker.js         the FFmpeg worker (a separate process)
config/           env.js loads .env; db.js is the one PostgreSQL pool
routes/           URL -> handler only
controllers/      HTTP in, validation, HTTP out (no SQL)
services/         videos.js: all SQL · uploads.js: the upload flow · storage.js: S3 / local files
                  password.js, session.js, loginThrottle.js: sign-in pieces
middleware/       auth.js: requireAdmin (checks the Bearer token)
utils/            text.js (text, slugify, clock), http.js (error answers)
migrations/       SQL, applied in order by `npm run db:migrate`
scripts/          one-off commands (admin:set, db:*, storage:check)
tests/            `node --test`, no database needed
```

## Running it

```bash
cp .env.example .env        # then fill it in (database, storage, CORS_ORIGINS)
npm install
npm run db:setup            # creates the database and runs the migrations
npm run admin:set           # sets the admin email + password (asks in the terminal)
npm run dev                 # API on http://localhost:8787, restarts on save
npm run worker              # the FFmpeg worker, in a second terminal
```

| Script                  | What it does                              |
| ----------------------- | ----------------------------------------- |
| `npm start`             | the API (what pm2 runs)                   |
| `npm run worker`        | the FFmpeg worker                         |
| `npm test`              | unit tests (`tests/`)                     |
| `npm run lint`          | ESLint                                    |
| `npm run format`        | Prettier, writes the files                |
| `npm run format:check`  | Prettier, only reports                    |
| `npm run db:migrate`    | applies new files in `migrations/`        |
| `npm run storage:check` | writes, reads and deletes one test object |

## Deploying

The backend runs on the studio machine under pm2, behind a Cloudflare Tunnel. There is no build step.

```bash
pm2 ls                                    # lastframe-backend, lastframe-worker, lastframe-tunnel
pm2 restart lastframe-backend             # after changing API code or .env
pm2 restart lastframe-worker              # after changing worker.js
pm2 logs lastframe-backend --lines 50
```

A film that is reprocessed leaves the site until the worker has finished it (a few minutes). Reprocess one at a time.

## API

Public (read by the site; the two GETs are cacheable for 60 s):

| Method | Path                       | Answer                                                                          |
| ------ | -------------------------- | ------------------------------------------------------------------------------- |
| GET    | `/api/videos`              | films that are ready and published, in order; `?category=Ad` keeps one category |
| GET    | `/api/videos/:idOrSlug`    | one film                                                                        |
| POST   | `/api/videos/:id/playback` | `{ playback: { manifestUrl, … } }`                                              |
| GET    | `/health`                  | `{ ok, storage }`                                                               |

Admin (`Authorization: Bearer <token>` from `/login`; 8 wrong sign-ins from one address wait 15 minutes):

| Method | Path                                    | Does                                            |
| ------ | --------------------------------------- | ----------------------------------------------- |
| POST   | `/api/admin/login`                      | `{ email, password }` → `{ token }`             |
| GET    | `/api/admin/videos`                     | every film (`?q=` filters by title)             |
| POST   | `/api/admin/videos`                     | a new draft                                     |
| PATCH  | `/api/admin/videos/:id`                 | title, description, …, `sortOrder`, `published` |
| DELETE | `/api/admin/videos/:id`                 | the film and all its files                      |
| POST   | `/api/admin/videos/:id/upload`          | `{ filename, size }` → where to send the file   |
| POST   | `/api/admin/videos/:id/upload/parts`    | addresses for parts of a big file               |
| POST   | `/api/admin/videos/:id/upload/complete` | checks the file arrived                         |
| POST   | `/api/admin/videos/:id/upload/cancel`   |                                                 |
| POST   | `/api/admin/videos/:id/process`         | run the worker on the stored original again     |

Every error answer has the shape `{ error: 'machine_code', message: 'what a person reads' }`.

## Configuration

Everything is read from `.env` (see `.env.example`, which documents each key). The ones people change most:

- `DATABASE_URL`, `STORAGE_PROVIDER` + the S3 keys, `S3_PUBLIC_URL`
- `CORS_ORIGINS`: the sites allowed to call the API from a browser
- `TRUST_PROXY=loopback`: the API sits behind cloudflared on the same machine, so the visitor address comes from
  `X-Forwarded-For`. Without it every visitor shares one address and the sign-in throttle locks everyone at once.
- `UPLOAD_MAX_GB`, `UPLOAD_SINGLE_MAX_MB`, `UPLOAD_PART_MB`: upload limits
- `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `JWT_SECRET`: written by `npm run admin:set`, never by hand

Secrets stay in `.env` (git-ignored, mode 600). Nothing in this folder is sent to a browser.

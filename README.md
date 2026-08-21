# zine-maker

An open-source tool for turning your Bluesky photos into a printable zine.

Sign in with any AT Protocol account, pick photos from your own posts, lay
them out across pages, and either download a high-resolution PDF or publish
a compressed copy straight to your own PDS.

This is a from-scratch, independent implementation of the layout/render
mechanism, built as a small standalone app rather than a fork of any larger
product. It talks only to the AT Protocol network directly — your own PDS,
the PLC directory, and (optionally) Bluesky's public CDN for image bytes —
with no AppView, no separate database, and no first-party backend of any
kind in the loop.

## How it works

- **Auth**: ATProto OAuth (`@atproto/oauth-client-browser`), scoped to just
  `atproto`, `repo:<your NSID>`, and `blob:application/pdf` — this app never
  asks for permission to post, like, follow, or touch anything outside its
  own record collection.
- **Photos**: read straight from the signed-in user's own PDS via
  `com.atproto.repo.listRecords` on `app.bsky.feed.post`, filtered
  client-side for posts with image embeds. No indexer, no AppView.
- **Layout**: a deterministic, DOM-free layout engine (`src/lib/zine/`)
  computes exact page geometry from real font metrics (via `fontkit`). The
  same computed frames drive both the live editor preview (`ZinePage.svelte`)
  and the PDF (`pdf-lib` + `sharp`), so what you see is what prints.
- **Download**: renders on demand, in-process, and streams the bytes back to
  your browser. Nothing is written to disk or stored server-side.
- **Publish**: uploads a compressed render as a blob to your own PDS and
  writes a record (`page.zine.doc`) referencing it, using your own OAuth
  session in the browser — the render step itself never holds write
  credentials.

## Setup

```bash
npm install
cp .env.example .env
# generate a session-cookie secret:
openssl rand -hex 32
```

Fill in `.env`:

| Var | Meaning |
|---|---|
| `PUBLIC_APP_URL` | Where this app is served. Must match exactly (used to build the OAuth client-metadata). |
| `PUBLIC_APP_NAME` | Shown at login, in the OAuth consent screen, and as the small credit line printed on the back cover and page footers. |
| `SESSION_SECRET` | Signs the session cookie. `openssl rand -hex 32`. |
| `PUBLIC_ZINE_NSID` | The AT Protocol lexicon this app writes zine records under. Defaults to the shared `page.zine.doc` namespace (see `lexicons/page.zine.doc.json`) — not owned by any one deployment, so any app reading/writing this shape can interoperate. Change it only if you want your fork's zines to *not* be visible to other `page.zine.doc` clients. |

```bash
npm run dev
```

Local dev uses ATProto's loopback OAuth client form automatically — no
registered `client-metadata.json` needed against `127.0.0.1`.

## Deploying

Builds to a standalone Node server via `@sveltejs/adapter-node`:

```bash
npm run build
node build
```

Set `PUBLIC_APP_URL` to your real domain before building — it's baked into
the OAuth client metadata served at `/client-metadata.json`, which ATProto
auth servers fetch over the public internet, so it has to be reachable
there (not `localhost`).

`sharp` and `fontkit` compile native bindings for the machine they're
installed on — run `npm install` on the deploy target itself rather than
copying `node_modules` from your laptop.

## What's deliberately not here

This is the stripped-down version, on purpose: no feed, no social graph, no
admin panel, no EXIF/film metadata (most Bluesky posts don't carry it — the
layout engine supports it if you want to wire a source back in), no
render-service split (renders happen in-process; `RenderJobInput` in
`src/lib/zine/renderJob.ts` is written so pulling that out into a separate
box later is a small change, not a rewrite).

## License

MIT (see `LICENSE`). Inter, the body/heading typeface, is bundled under the
SIL Open Font License (`static/fonts/OFL.txt`).

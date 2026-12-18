# Toe Tags

*Placeholder name.* A personal ordinals finder with a morgue / toe-tag look, similar to ordinals.com: paste a Bitcoin address (`bc1...`) and every inscription in it shows up as a toe tag with its real art.

## What it does

- Shows every inscription at an address as a grid of thumbnails, including HTML, recursive and 3D pieces.
- Saves each address you add as a "drawer" in the sidebar, with an **All wallets** view. Saved wallets stay in your browser (localStorage).
- Search by collection, name, inscription number, id or trait, plus collection filter chips and sorting.
- Click a tag to see the number, inscription id, collection, content type, which wallet it is in, and links to ordinals.com and ordinalswallet.com.
- Refresh button per wallet. Inscriptions that have left a wallet stay saved with a **MOVED** stamp.

Read-only. It never connects to a wallet and never signs anything.

## How it works

A small Node server (no dependencies) serves the static frontend in `public/` and relays a fixed set of upstream resources:

- `GET /api/wallet/<bc1 address>/inscriptions` goes to `https://turbo.ordinalswallet.com/wallet/<address>/inscriptions`. The address must be a valid bc1 address (bech32/bech32m checksum checked).
- `GET /content/<id>` and `GET /preview/<id>` go to Ordinals Wallet's ord instance, `https://ord-lb.ordinalswallet.com` (same ord `/content` and `/preview` paths). The id must match `^[0-9a-f]{64}i[0-9]+$`. ordinals.com blocks requests from Render's servers with a Cloudflare 403, so it can't be used as the art source when hosted there. Override with `ORD_BASE`.

Nothing else is proxied. The art hosts refuse to be embedded by other sites (CORP / X-Frame-Options), and Node's `fetch` gets a Cloudflare challenge from ordinals.com, so the server fetches with `curl`. Render's native runtimes include curl.

Hardening:

- HTML/SVG previews are served with `Content-Security-Policy: sandbox allow-scripts`, and the iframes use `sandbox="allow-scripts"` without `allow-same-origin`. Previews run in an opaque origin and cannot read the app's localStorage or DOM.
- Per-IP rate limits: 30 wallet lookups and 600 thumbnail/preview requests per minute (change with `RL_API_PER_MIN` / `RL_MEDIA_PER_MIN`).
- Best-effort cache of ordinals.com content in memory and in `./cache` (on Render's free plan the disk is wiped on restart or sleep).

## Run locally

```
node server.js        # http://localhost:4747
PORT=8080 node server.js
```

Needs Node 18+ and `curl`.

## Data sources

Inscription lists: Ordinals Wallet turbo API. Art: Ordinals Wallet ord instance (ord-lb.ordinalswallet.com). Links in the detail view still go to ordinals.com and ordinalswallet.com.

## Visitor counter

A small "VISITORS" badge in the left rail (under the admit box on phones) counts unique visitors, one per browser, using a localStorage flag (toe_tags_visited_v1).

- The count is stored in the free Abacus counter API (abacus.jasoncameron.dev, namespace toe-tags-kayy, key unique-visitors), so it survives Render free-plan restarts, redeploys, and spin-downs. Abacus resets a key that goes 6 months without being read.
- The browser talks only to this server: GET /api/visitors reads the count, POST /api/visitors/hit adds one. A counter that doesn't exist yet reads as 0. If the counter can't be reached, the badge hides.
- Open /?owner=1 once on each of your own browsers to be left out of the count (/?owner=0 turns that off). The owner flag is toe_tags_owner.
- Override the counter with VISITOR_COUNTER_BASE, VISITOR_COUNTER_NS, VISITOR_COUNTER_KEY (handy for local testing).

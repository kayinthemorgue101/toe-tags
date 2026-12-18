// Toe Tags (placeholder name) — small server for the ordinals finder.
// Serves ./public and relays a fixed set of upstream resources:
//   GET /api/wallet/<bc1 address>/inscriptions  -> https://turbo.ordinalswallet.com/wallet/<addr>/inscriptions
//   GET /content/<inscription id>               -> https://ordinals.com/content/<id>
//   GET /preview/<inscription id>               -> https://ordinals.com/preview/<id>
// Nothing else is proxied. Responses are cached best-effort in memory and on disk (./cache).
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");

const PORT = Number(process.env.PORT || 4747);
const HOST = process.env.HOST || "0.0.0.0";
const PUB = path.join(__dirname, "public");
const CACHE = path.join(__dirname, "cache");
const MEDIA_DIR = path.join(CACHE, "media");
const WALLET_DIR = path.join(CACHE, "wallets");
const UPSTREAM = "https://turbo.ordinalswallet.com/wallet/";
// ordinals.com blocks Render servers with a Cloudflare 403, so art is relayed from Ordinals Wallet's ord instance,
// which serves the same ord /content and /preview paths and allows cross-origin embedding.
const ORD = process.env.ORD_BASE || "https://ord-lb.ordinalswallet.com";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const ID_RE = /^[0-9a-f]{64}i\d{1,8}$/;

for (const d of [MEDIA_DIR, WALLET_DIR]) fs.mkdirSync(d, { recursive: true });

// ---------- bech32 / bech32m address check (bc1 only) ----------
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}
function hrpExpand(hrp) {
  const out = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}
function validBc1(addr) {
  if (typeof addr !== "string" || addr.length < 14 || addr.length > 74) return false;
  if (addr !== addr.toLowerCase() && addr !== addr.toUpperCase()) return false;
  addr = addr.toLowerCase();
  if (!addr.startsWith("bc1")) return false;
  const data = [];
  for (const c of addr.slice(3)) {
    const v = CHARSET.indexOf(c);
    if (v === -1) return false;
    data.push(v);
  }
  if (data.length < 7) return false;
  const witver = data[0];
  const groups = data.length - 7; // 5-bit groups, minus version and 6 checksum chars
  const bytes = Math.floor(groups * 5 / 8);
  if (groups * 5 % 8 >= 5) return false;
  if (witver > 16) return false;
  if (witver === 0 && bytes !== 20 && bytes !== 32) return false;
  if (witver === 1 && bytes !== 32) return false;
  if (witver > 1 && (bytes < 2 || bytes > 40)) return false;
  const chk = polymod(hrpExpand("bc").concat(data));
  return chk === (witver === 0 ? 1 : 0x2bc830a3);
}

// ---------- rate limiting (per client IP, fixed window) ----------
const RL_WINDOW = 60 * 1000;
const RL_API = Number(process.env.RL_API_PER_MIN || 30);     // wallet lookups
const RL_MEDIA = Number(process.env.RL_MEDIA_PER_MIN || 600); // thumbnails/previews
const buckets = new Map();
function clientIp(req) {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xff || req.socket.remoteAddress || "unknown";
}
function limited(req, kind) {
  const key = kind + ":" + clientIp(req);
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.start > RL_WINDOW) { b = { start: now, n: 0 }; buckets.set(key, b); }
  b.n++;
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now - v.start > RL_WINDOW) buckets.delete(k);
  return b.n > (kind === "api" ? RL_API : RL_MEDIA);
}

// ---------- upstream fetch via curl ----------
// Node's fetch gets a Cloudflare challenge (403) from ordinals.com; curl passes.
function curlGet(url, maxBytes = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    execFile("curl", ["-s", "-L", "--proto", "=https", "--max-redirs", "3", "--max-time", "30",
      "--max-filesize", String(maxBytes), "-A", UA, "-w", "\n%{http_code} %{content_type}", "--output", "-", url],
      { encoding: "buffer", maxBuffer: maxBytes + 1024 }, (err, stdout) => {
        if (err && (!stdout || !stdout.length)) return reject(err);
        const nl = stdout.lastIndexOf(0x0a);
        const meta = stdout.subarray(nl + 1).toString("utf8").trim();
        const sp = meta.indexOf(" ");
        resolve({ buf: stdout.subarray(0, Math.max(nl, 0)), status: Number(meta.slice(0, sp)) || 502, type: meta.slice(sp + 1) || "application/octet-stream" });
      });
  });
}

// ---------- media cache (memory + disk, best-effort) ----------
const MEM_MAX_BYTES = 48 * 1024 * 1024;
const DISK_MAX_BYTES = 300 * 1024 * 1024;
const mediaMem = new Map();
let mediaMemBytes = 0;
const inflight = new Map();
const diskName = (key) => path.join(MEDIA_DIR, crypto.createHash("sha1").update(key).digest("hex"));

function memPut(key, entry) {
  if (entry.buf.length > 8 * 1024 * 1024) return;
  mediaMem.set(key, entry);
  mediaMemBytes += entry.buf.length;
  while (mediaMemBytes > MEM_MAX_BYTES && mediaMem.size) {
    const k = mediaMem.keys().next().value;
    mediaMemBytes -= mediaMem.get(k).buf.length;
    mediaMem.delete(k);
  }
}
function diskPut(key, entry) {
  try {
    const f = diskName(key);
    fs.writeFileSync(f, entry.buf);
    fs.writeFileSync(f + ".json", JSON.stringify({ type: entry.type, kind: entry.kind }));
  } catch {}
}
function diskGet(key) {
  try {
    const f = diskName(key);
    const meta = JSON.parse(fs.readFileSync(f + ".json", "utf8"));
    return { buf: fs.readFileSync(f), type: meta.type, kind: meta.kind, status: 200 };
  } catch { return null; }
}
function pruneDisk() {
  try {
    const files = fs.readdirSync(MEDIA_DIR).filter(f => !f.endsWith(".json"))
      .map(f => { const p = path.join(MEDIA_DIR, f); const s = fs.statSync(p); return { p, size: s.size, t: s.mtimeMs }; })
      .sort((a, b) => a.t - b.t);
    let total = files.reduce((s, f) => s + f.size, 0);
    for (const f of files) {
      if (total <= DISK_MAX_BYTES) break;
      try { fs.unlinkSync(f.p); fs.unlinkSync(f.p + ".json"); } catch {}
      total -= f.size;
    }
  } catch {}
}
setInterval(pruneDisk, 10 * 60 * 1000).unref();

async function getMedia(kind, id) {
  const key = kind + "/" + id;
  const m = mediaMem.get(key);
  if (m) return m;
  const d = diskGet(key);
  if (d) { memPut(key, d); return d; }
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const { buf, status, type } = await curlGet(ORD + "/" + kind + "/" + id);
    if (status !== 200) return { buf, type, status };
    let out = buf;
    if (/text\/html/.test(type)) {
      // recursive inscriptions reference /content/<id> on ordinals.com
      out = Buffer.from(buf.toString("utf8").replace(/https:\/\/ordinals\.com\/(content|preview|r)\//g, "/$1/"), "utf8");
    }
    const entry = { buf: out, type, status, kind };
    memPut(key, entry);
    diskPut(key, entry);
    return entry;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// Previews (and any HTML/SVG content) run untrusted inscription code. The CSP sandbox
// directive forces an opaque origin even if an iframe asked for allow-same-origin, so that
// code cannot read the app's localStorage or DOM. Scripts still run; module scripts and
// fetches become cross-origin, which is why relayed resources send Access-Control-Allow-Origin: *.
const SANDBOX_CSP = "sandbox allow-scripts; frame-ancestors 'self'";

async function relay(kind, id, res, isHead) {
  if (!ID_RE.test(id)) return send(res, 400, "bad inscription id", "text/plain");
  let e;
  try { e = await getMedia(kind, id); } catch { return send(res, 502, "relay failed", "text/plain"); }
  const headers = {
    "content-type": e.type,
    "cache-control": e.status === 200 ? "public, max-age=86400" : "no-store",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  };
  if (kind === "preview" || /text\/html|svg|xml/i.test(e.type)) headers["content-security-policy"] = SANDBOX_CSP;
  res.writeHead(e.status, headers);
  res.end(isHead ? undefined : e.buf);
}

// ---------- wallet lookup ----------
const walletMem = new Map(); // addr -> { at, text }
const WALLET_TTL = 60 * 1000;

async function proxyWallet(addr, res) {
  if (!validBc1(addr)) return send(res, 400, JSON.stringify({ error: "That doesn't look like a bc1 Bitcoin address." }));
  addr = addr.toLowerCase();
  const hit = walletMem.get(addr);
  if (hit && Date.now() - hit.at < WALLET_TTL)
    return send(res, 200, hit.text, "application/json", { "x-toetags-source": "cache" });
  const cacheFile = path.join(WALLET_DIR, addr + ".json");
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await curlGet(UPSTREAM + addr + "/inscriptions", 32 * 1024 * 1024);
      const text = r.buf.toString("utf8");
      if (r.status === 200) {
        JSON.parse(text);
        walletMem.set(addr, { at: Date.now(), text });
        if (walletMem.size > 500) walletMem.delete(walletMem.keys().next().value);
        try { fs.writeFileSync(cacheFile, JSON.stringify({ fetchedAt: new Date().toISOString(), body: text })); } catch {}
        return send(res, 200, text, "application/json", { "x-toetags-source": "live" });
      }
      if (r.status === 400) return send(res, 400, JSON.stringify({ error: "Ordinals Wallet rejected this address." }));
      lastErr = "upstream HTTP " + r.status;
    } catch (e) { lastErr = String(e && e.message || e); }
    await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
  }
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    return send(res, 200, c.body, "application/json", { "x-toetags-source": "cache", "x-toetags-cached-at": c.fetchedAt });
  } catch {}
  return send(res, 502, JSON.stringify({ error: "Couldn't reach Ordinals Wallet (" + lastErr + ")." }));
}

// ---------- visitor counter ----------
// Unique-visitor count lives in Abacus (abacus.jasoncameron.dev), a free counter API, because Render's free plan
// wipes the local disk on every restart, redeploy, and idle spin-down. The browser calls this server (same origin,
// so the app's CSP stays connect-src 'self') and the server relays to Abacus.
//   GET  /api/visitors      -> read the count without changing it (a counter that doesn't exist yet reads as 0)
//   POST /api/visitors/hit  -> add one and return the new count
const COUNTER_BASE = process.env.VISITOR_COUNTER_BASE || "https://abacus.jasoncameron.dev";
const COUNTER_NS = process.env.VISITOR_COUNTER_NS || "toe-tags-kayy";
const COUNTER_KEY = process.env.VISITOR_COUNTER_KEY || "unique-visitors";

async function counterCall(action) {
  const { buf, status } = await curlGet(`${COUNTER_BASE}/${action}/${COUNTER_NS}/${COUNTER_KEY}`, 64 * 1024);
  if (status === 404 && action === "get") return 0; // not created yet: nobody counted so far
  if (status !== 200) throw new Error("counter HTTP " + status);
  const v = JSON.parse(buf.toString("utf8")).value;
  if (!Number.isInteger(v) || v < 0) throw new Error("bad counter value");
  return v;
}

async function visitors(req, res, hit) {
  if (limited(req, "api")) return send(res, 429, JSON.stringify({ error: "slow down" }), "application/json", { "retry-after": "60" });
  try {
    const count = await counterCall(hit ? "hit" : "get");
    return send(res, 200, JSON.stringify({ count }));
  } catch {
    return send(res, 502, JSON.stringify({ error: "counter unavailable" }));
  }
}

// ---------- static ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".json": "application/json", ".txt": "text/plain; charset=utf-8" };
const APP_CSP = "default-src 'self'; img-src 'self' data:; frame-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

function send(res, code, body, type = "application/json", extra = {}) {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra });
  res.end(body);
}

http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, "http://x"); } catch { return send(res, 400, "bad request", "text/plain"); }
  const isHead = req.method === "HEAD";
  if (url.pathname === "/api/visitors/hit") {
    if (req.method !== "POST") return send(res, 405, "method not allowed", "text/plain");
    // Only this site's own pages may add a visit (browsers send Origin / Sec-Fetch-Site on POST).
    const origin = req.headers.origin;
    if (req.headers["sec-fetch-site"] === "cross-site" || (origin && origin !== "https://" + req.headers.host && origin !== "http://" + req.headers.host))
      return send(res, 403, JSON.stringify({ error: "forbidden" }));
    return visitors(req, res, true);
  }
  if (req.method !== "GET" && !isHead) return send(res, 405, "method not allowed", "text/plain");
  if (url.pathname === "/healthz") return send(res, 200, "ok", "text/plain");
  if (url.pathname === "/api/visitors") return visitors(req, res, false);

  const m = url.pathname.match(/^\/api\/wallet\/([^/]{1,100})\/inscriptions\/?$/);
  if (m) {
    if (limited(req, "api")) return send(res, 429, JSON.stringify({ error: "Slow down a little, too many lookups." }), "application/json", { "retry-after": "60" });
    let a; try { a = decodeURIComponent(m[1]); } catch { a = ""; }
    return proxyWallet(a, res);
  }
  const mm = url.pathname.match(/^\/(content|preview)\/([^/]{1,100})$/);
  if (mm) {
    if (limited(req, "media")) return send(res, 429, "too many requests", "text/plain", { "retry-after": "60" });
    return relay(mm[1], mm[2], res, isHead);
  }
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/content/") || url.pathname.startsWith("/preview/"))
    return send(res, 404, "not found", "text/plain");

  let p;
  try { p = decodeURIComponent(url.pathname); } catch { return send(res, 400, "bad request", "text/plain"); }
  if (p === "/") p = "/index.html";
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB + path.sep)) return send(res, 403, "no", "text/plain");
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, "not found", "text/plain");
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache",
      "content-security-policy": APP_CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
    res.end(isHead ? undefined : data);
  });
}).listen(PORT, HOST, () => console.log("Toe Tags on http://" + HOST + ":" + PORT));

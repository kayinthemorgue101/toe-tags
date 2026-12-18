/* Toe Tags (placeholder name) — standalone ordinals finder mockup.
   Data: /api/wallet/<addr>/inscriptions (local proxy to turbo.ordinalswallet.com).
   Fields used from the real response: id, num, content_type, meta.name, meta.rank,
   meta.attributes[{trait_type,value}], collection.name, collection.slug, outpoint.sats, pending_sale. */
(() => {
"use strict";
const KEY = "toetags.v1";
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ADDR_RE = /^(bc1[02-9ac-hj-np-z]{6,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/i;

// ---------- state ----------
let store = load();
function load() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && Array.isArray(s.wallets)) return s; } catch {}
  return { wallets: [] };
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { toast("Couldn't save locally: " + e.message); } }
const wallet = (addr) => store.wallets.find(w => w.address === addr);
const short = (a) => a.length > 16 ? a.slice(0, 8) + "…" + a.slice(-4) : a;
const wname = (w) => w.label || short(w.address);
const fmtNum = (n) => "#" + Number(n).toLocaleString("en-US");
const fmtTime = (iso) => iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never";

function normalize(x) {
  const m = x.meta || {}, c = x.collection || {};
  return {
    id: x.id, num: x.num, ct: x.content_type || "",
    name: m.name || null, rank: m.rank ?? null,
    attrs: Array.isArray(m.attributes) ? m.attributes.map(a => ({ t: a.trait_type, v: a.value })) : null,
    coll: c.name || null, slug: c.slug || null,
    sats: x.outpoint && x.outpoint.sats != null ? x.outpoint.sats : null,
    pending: !!x.pending_sale,
  };
}
function mergeInscriptions(prev, fresh, now) {
  const old = new Map((prev || []).map(i => [i.id, i]));
  const out = fresh.map(f => {
    const o = old.get(f.id);
    return { ...f, firstSeen: o ? o.firstSeen : now, lastSeen: now, gone: false };
  });
  const freshIds = new Set(fresh.map(f => f.id));
  // Keep pieces that left the wallet as placeholders, flagged as moved.
  for (const o of old.values()) if (!freshIds.has(o.id)) out.push({ ...o, gone: true, goneSince: o.goneSince || now });
  return out;
}

async function fetchWallet(addr) {
  const r = await fetch("/api/wallet/" + encodeURIComponent(addr) + "/inscriptions");
  let body = null;
  try { body = await r.json(); } catch {}
  if (!r.ok) throw new Error((body && body.error) || ("HTTP " + r.status));
  if (!Array.isArray(body)) throw new Error("Unexpected response from the indexer.");
  return { list: body.map(normalize), source: r.headers.get("x-toetags-source") || "live" };
}

// ---------- routing ----------
// #/            intake (or all, if wallets exist and none chosen -> intake stays reachable via +)
// #/all
// #/w/<addr>
// detail is an overlay: ?i=<id> appended as #/all?i=<id>
const ui = { q: "", coll: null, sort: "num-desc" };
function route() {
  const h = location.hash.replace(/^#/, "") || "/";
  const [path, query] = h.split("?");
  const params = new URLSearchParams(query || "");
  let view = { kind: "intake" };
  if (path === "/all") view = { kind: "all" };
  else if (path.startsWith("/w/")) view = { kind: "wallet", addr: decodeURIComponent(path.slice(3)) };
  return { view, detail: params.get("i"), path };
}
const go = (path) => { location.hash = path; };

// ---------- thumbnails ----------
const isImage = (ct) => /^image\//.test(ct) && !/svg/.test(ct);
const isSvg = (ct) => /svg/.test(ct);
function thumbHTML(it) {
  const id = encodeURIComponent(it.id);
  // no_content_type is common in the turbo response; those turned out to be images when fetched,
  // so try <img> first and fall back to the ordinals.com preview iframe if it fails.
  if (isImage(it.ct) || it.ct === "no_content_type" || it.ct === "")
    return '<img loading="lazy" decoding="async" alt="" src="/content/' + id + '" data-fallback="1">';
  if (isSvg(it.ct))
    return '<img loading="lazy" alt="" src="/content/' + id + '" data-fallback="1">';
  return frameHTML(it.id) + '<span class="kind">' + esc(kindLabel(it.ct)) + "</span>";
}
function frameHTML(id) {
  return '<div class="frame-wrap"><iframe loading="lazy" tabindex="-1" scrolling="no" sandbox="allow-scripts" src="/preview/' + encodeURIComponent(id) + '"></iframe></div>';
}
function kindLabel(ct) {
  if (/html/.test(ct)) return "HTML";
  if (/svg/.test(ct)) return "SVG";
  if (/^video/.test(ct)) return "VIDEO";
  if (/^audio/.test(ct)) return "AUDIO";
  if (/^text/.test(ct)) return "TEXT";
  if (/model|gltf/.test(ct)) return "3D";
  return (ct.split("/")[1] || ct).toUpperCase().slice(0, 6);
}
function fitFrames(root = document) {
  root.querySelectorAll(".frame-wrap").forEach(w => {
    const f = w.querySelector("iframe"); if (!f) return;
    const size = w.clientWidth || 200;
    const base = 400; // render the preview at 400px and scale it down to the tile
    f.style.width = base + "px"; f.style.height = base + "px";
    f.style.transform = "scale(" + (size / base) + ")"; f.style.transformOrigin = "0 0";
  });
}
document.addEventListener("load", (e) => {
  const t = e.target;
  if (t.tagName === "IMG" || t.tagName === "IFRAME") t.closest(".tag-art")?.classList.add("loaded");
}, true);
document.addEventListener("error", (e) => {
  const t = e.target;
  if (t.tagName === "IMG" && t.dataset.fallback) {
    const art = t.closest(".tag-art") || t.parentElement;
    t.remove();
    art.insertAdjacentHTML("afterbegin", frameHTML(t.dataset.id || art.dataset.id));
    fitFrames(art);
  }
}, true);
window.addEventListener("resize", () => fitFrames());

// ---------- rendering ----------
function itemsFor(view) {
  if (view.kind === "wallet") {
    const w = wallet(view.addr);
    return w ? w.inscriptions.map(i => ({ ...i, wallets: [w.address] })) : [];
  }
  const map = new Map();
  for (const w of store.wallets) for (const i of w.inscriptions) {
    const e = map.get(i.id);
    if (!e) map.set(i.id, { ...i, wallets: [w.address] });
    else { e.wallets.push(w.address); if (!i.gone) e.gone = false; }
  }
  return [...map.values()];
}
function matches(it, q) {
  if (!q) return true;
  const hay = [it.name, it.coll, it.slug, it.id, it.num, "#" + it.num, fmtNum(it.num),
    it.attrs ? it.attrs.map(a => a.t + " " + a.v).join(" ") : ""].filter(Boolean).join(" ").toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(tok => hay.includes(tok));
}
function sortItems(arr) {
  const s = ui.sort;
  return arr.sort((a, b) => {
    if (s === "num-asc") return a.num - b.num;
    if (s === "name") return (a.name || "~").localeCompare(b.name || "~");
    if (s === "coll") return (a.coll || "~").localeCompare(b.coll || "~") || a.num - b.num;
    return b.num - a.num;
  });
}

function renderRail(view) {
  const total = itemsFor({ kind: "all" }).length;
  const rows = [];
  if (store.wallets.length) {
    rows.push('<button class="drawer all' + (view.kind === "all" ? " active" : "") + '" data-go="#/all"><span class="d-name">ALL WALLETS</span><span class="d-count">' + total + '</span><span class="d-addr">' + store.wallets.length + " saved wallet" + (store.wallets.length === 1 ? "" : "s") + "</span></button>");
  }
  store.wallets.forEach((w, idx) => {
    const live = w.inscriptions.filter(i => !i.gone).length;
    rows.push('<button class="drawer' + (view.kind === "wallet" && view.addr === w.address ? " active" : "") + '" data-go="#/w/' + encodeURIComponent(w.address) + '" title="' + esc(w.address) + '">' +
      '<span class="d-name">' + esc(wname(w)) + '</span><span class="d-count">' + live + '</span>' +
      '<span class="d-addr">DRAWER ' + String(idx + 1).padStart(2, "0") + " · " + esc(short(w.address)) + "</span></button>");
  });
  if (store.wallets.length && view.kind !== "intake")
    rows.push('<button class="drawer add" data-go="#/"><span class="d-name">+ admit another wallet</span></button>');
  $("#drawers").innerHTML = rows.join("");
}

function renderIntake() {
  $("#topbar").innerHTML = '<div class="tb-title"><div class="tb-kicker">INTAKE DESK</div><h1 class="tb-h">Paste an address. We tag everything in it.</h1></div>';
  $("#content").innerHTML =
    '<div class="intake"><form class="big-tag" id="intakeForm" autocomplete="off"><div class="tag-hole"></div>' +
    "<h1>UNIDENTIFIED WALLET</h1>" +
    '<p class="sub">Every inscription gets a toe tag and stays on file, even after you close the tab.</p>' +
    '<div class="field"><span>ADDRESS</span><input id="intakeInput" spellcheck="false" placeholder="bc1p…" aria-label="Bitcoin ordinals address"></div>' +
    '<div class="err" id="intakeErr"></div>' +
    '<button class="go" type="submit">ADMIT &amp; TAG →</button>' +
    '<div class="lines"><div>NAME: ____________</div><div>INSCRIPTIONS: ____</div><div>ADMITTED: ________</div><div>DRAWER: __________</div></div>' +
    "</form>" +
    '<div class="how"><div><b>01 · PASTE</b><span>Drop in any Bitcoin address, like ordinals.com does.</span></div>' +
    "<div><b>02 · TAG</b><span>Thumbnails, names, collections and numbers, saved in this browser.</span></div>" +
    "<div><b>03 · FIND</b><span>Search every saved wallet by collection, name or number.</span></div></div></div>";
  setTimeout(() => $("#intakeInput")?.focus(), 30);
}

function renderList(view) {
  const w = view.kind === "wallet" ? wallet(view.addr) : null;
  if (view.kind === "wallet" && !w) { go("#/"); return; }
  const all = itemsFor(view);
  const live = all.filter(i => !i.gone).length;
  const moved = all.length - live;

  let head;
  if (w) {
    head = '<div class="tb-title"><div class="tb-kicker">DRAWER ' + String(store.wallets.indexOf(w) + 1).padStart(2, "0") + " · SAVED WALLET</div>" +
      '<h1 class="tb-h">' + esc(wname(w)) + ' <button class="edit" data-rename="' + esc(w.address) + '">rename</button></h1>' +
      '<div class="tb-addr"><code>' + esc(w.address) + '</code><button class="edit" data-copy="' + esc(w.address) + '">copy</button>' +
      '<span class="chip">' + live + " inscription" + (live === 1 ? "" : "s") + "</span>" +
      (moved ? '<span class="chip">' + moved + " moved out</span>" : "") +
      '<span class="chip">refreshed ' + esc(fmtTime(w.refreshedAt)) + "</span>" +
      (w.source === "cache" ? '<span class="chip">from server cache</span>' : "") + "</div></div>";
  } else {
    head = '<div class="tb-title"><div class="tb-kicker">COLD STORAGE · ALL DRAWERS</div><h1 class="tb-h">All wallets</h1>' +
      '<div class="tb-addr"><span class="chip">' + live + " inscriptions</span><span class=\"chip\">" + store.wallets.length + " wallets</span>" +
      (moved ? '<span class="chip">' + moved + " moved out</span>" : "") + "</div></div>";
  }
  $("#topbar").innerHTML = head +
    '<div class="tb-tools"><label class="search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>' +
    '<input id="search" type="search" placeholder="collection, name, #number, id…" value="' + esc(ui.q) + '" aria-label="Search inscriptions">' +
    (ui.q ? '<button class="clear" id="clearQ" aria-label="Clear search">×</button>' : "") + "</label>" +
    '<select class="sort" id="sort" aria-label="Sort"><option value="num-desc">newest #</option><option value="num-asc">oldest #</option><option value="name">name</option><option value="coll">collection</option></select>' +
    (w ? '<button class="btn" id="refresh" data-refresh="' + esc(w.address) + '">↻ refresh</button><button class="btn danger" id="forget" data-forget="' + esc(w.address) + '">remove</button>'
       : '<button class="btn" id="refreshAll">↻ refresh all</button>') +
    "</div>";
  $("#sort").value = ui.sort;
  renderGrid(view);
}

function renderGrid(view) {
  const all = itemsFor(view);
  const qMatched = all.filter(i => matches(i, ui.q));
  const counts = new Map();
  for (const i of qMatched) { const k = i.coll || "Unlabeled"; counts.set(k, (counts.get(k) || 0) + 1); }
  const colls = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  let shown = ui.coll ? qMatched.filter(i => (i.coll || "Unlabeled") === ui.coll) : qMatched;
  shown = sortItems(shown.slice());

  let html = "";
  if (colls.length > 1 || ui.coll) {
    html += '<div class="coll-row"><button class="coll' + (!ui.coll ? " on" : "") + '" data-coll="">ALL<b>' + qMatched.length + "</b></button>" +
      colls.map(([k, n]) => '<button class="coll' + (ui.coll === k ? " on" : "") + '" data-coll="' + esc(k) + '">' + esc(k.toUpperCase()) + "<b>" + n + "</b></button>").join("") + "</div>";
  }
  if (ui.q || ui.coll) html += '<div class="tb-kicker" id="resultCount" style="margin-bottom:4px">' + shown.length + " match" + (shown.length === 1 ? "" : "es") + (ui.q ? ' for “' + esc(ui.q) + "”" : "") + "</div>";
  if (!shown.length) {
    html += '<div class="empty-note">' + (all.length ? "Nothing tagged with that. Try a collection, a name, or a number." : "This drawer is empty. No inscriptions came back for this address.") + "</div>";
  } else {
    html += '<div class="grid" id="grid">' + shown.map(tagHTML).join("") + "</div>";
  }
  $("#content").innerHTML = html;
  fitFrames();
}

function tagHTML(it) {
  const wl = it.wallets.map(a => { const w = wallet(a); return w ? wname(w) : short(a); }).join(", ");
  return '<button class="tag" data-id="' + esc(it.id) + '" title="' + esc(it.name || fmtNum(it.num)) + '">' +
    '<svg class="string" viewBox="0 0 60 34" aria-hidden="true"><path d="M30 34 C30 18 8 22 12 8 C15 -2 40 -2 44 8"/></svg>' +
    '<div class="tag-body"><div class="tag-hole"></div>' +
    '<div class="tag-art" data-id="' + esc(it.id) + '"><span class="loading">LOADING</span>' + thumbHTML(it) + (it.gone ? '<span class="gone">MOVED</span>' : "") + "</div>" +
    '<div class="tag-lines"><div class="tag-name">' + esc(it.name || "Unnamed inscription") + "</div>" +
    '<div class="tag-coll">' + esc(it.coll || "no collection on file") + "</div>" +
    '<div class="tag-meta"><span>' + esc(fmtNum(it.num)) + '</span><span class="w">' + esc(wl) + "</span></div></div></div></button>";
}

function findItem(id) {
  for (const it of itemsFor({ kind: "all" })) if (it.id === id) return it;
  return null;
}
function renderDetail(id) {
  const it = id && findItem(id);
  const sheet = $("#sheet"), bd = $("#backdrop");
  if (!it) { sheet.hidden = true; bd.hidden = true; return; }
  const idEnc = encodeURIComponent(it.id);
  const useFrame = /html|svg/.test(it.ct);
  const art = useFrame
    ? '<iframe sandbox="allow-scripts" src="/preview/' + idEnc + '" title="preview"></iframe>'
    : '<img alt="" src="/content/' + idEnc + '" data-fallback="1">';
  const row = (k, v) => '<div class="row"><div class="k">' + k + '</div><div class="v">' + v + "</div></div>";
  sheet.innerHTML = '<button class="close" data-close aria-label="Close">×</button>' +
    '<div class="sheet-kicker">TOE TAG · INSCRIPTION ' + esc(fmtNum(it.num)) + (it.gone ? " · MOVED OUT OF WALLET" : "") + "</div>" +
    "<h2>" + esc(it.name || "Unnamed inscription") + "</h2>" +
    '<div class="s-coll">' + esc(it.coll || "no collection on file") + "</div>" +
    '<div class="sheet-art" data-id="' + esc(it.id) + '">' + art + "</div>" +
    '<div class="links"><a href="https://ordinals.com/inscription/' + idEnc + '" target="_blank" rel="noopener">ordinals.com ↗</a>' +
    '<a href="https://ordinalswallet.com/inscription/' + idEnc + '" target="_blank" rel="noopener">ordinalswallet.com ↗</a></div>' +
    '<div class="fields">' +
    row("Number", esc(fmtNum(it.num))) +
    row("Inscription ID", esc(it.id) + '<button data-copy="' + esc(it.id) + '">copy</button>') +
    row("Collection", esc(it.coll || "—") + (it.slug ? ' <span style="color:var(--dim)">(' + esc(it.slug) + ")</span>" : "")) +
    row("Content type", it.ct === "no_content_type" ? '<span style="color:var(--muted)">not reported by Ordinals Wallet</span>' : esc(it.ct || "—")) +
    row("In wallet", '<div class="wallets-in">' + it.wallets.map(a => { const w = wallet(a); return '<div><button data-go="#/w/' + encodeURIComponent(a) + '" data-close>' + esc(w ? wname(w) : a) + "</button><small>" + esc(a) + "</small></div>"; }).join("") + "</div>") +
    (it.sats != null ? row("Output sats", esc(it.sats.toLocaleString("en-US"))) : "") +
    (it.rank != null ? row("Rank", esc(it.rank)) : "") +
    (it.pending ? row("Status", "pending sale") : "") +
    row("First tagged", esc(fmtTime(it.firstSeen))) +
    "</div>" +
    (it.attrs && it.attrs.length ? '<div class="attrs">' + it.attrs.map(a => "<span>" + esc(a.t) + ": <b>" + esc(a.v) + "</b></span>").join("") + "</div>" : "") +
    '<a href="https://ordinalswallet.com/inscription/' + idEnc + '" target="_blank" rel="noopener">ordinalswallet.com ↗</a></div>';
  sheet.hidden = false; bd.hidden = false;
}

function render() {
  const { view, detail } = route();
  renderRail(view);
  if (view.kind === "intake" || (view.kind === "all" && !store.wallets.length)) renderIntake();
  else renderList(view);
  renderDetail(detail);
}

// ---------- actions ----------
let toastT;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2400); }

function cleanAddr(s) {
  s = (s || "").trim();
  const m = s.match(/(bc1[02-9ac-hj-np-z]{6,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})/i); // also pulls the address out of a pasted URL
  return m ? m[1] : s;
}

async function admit(raw, msgEl) {
  const addr = cleanAddr(raw);
  const say = (m, err) => { if (msgEl) { msgEl.textContent = m; msgEl.classList.toggle("err", !!err); } };
  if (!ADDR_RE.test(addr)) { say("That doesn't look like a Bitcoin address.", true); return; }
  const existing = wallet(addr);
  say(existing ? "Already on file. Refreshing…" : "Pulling inscriptions…");
  try {
    const { list, source } = await fetchWallet(addr);
    const now = new Date().toISOString();
    if (existing) {
      existing.inscriptions = mergeInscriptions(existing.inscriptions, list, now);
      existing.refreshedAt = now; existing.source = source;
    } else {
      store.wallets.push({ address: addr, label: "", addedAt: now, refreshedAt: now, source,
        inscriptions: list.map(i => ({ ...i, firstSeen: now, lastSeen: now, gone: false })) });
    }
    save(); say("");
    ui.q = ""; ui.coll = null;
    go("#/w/" + encodeURIComponent(addr));
    render();
    toast((existing ? "Refreshed " : "Tagged ") + list.length + " inscription" + (list.length === 1 ? "" : "s"));
  } catch (e) { say(e.message, true); }
}

async function refresh(addr, btn) {
  const w = wallet(addr); if (!w) return;
  if (btn) { btn.disabled = true; btn.textContent = "↻ refreshing…"; }
  try {
    const { list, source } = await fetchWallet(addr);
    const now = new Date().toISOString();
    w.inscriptions = mergeInscriptions(w.inscriptions, list, now);
    w.refreshedAt = now; w.source = source;
    save(); render();
    toast("Refreshed: " + list.length + " in wallet now");
  } catch (e) { toast(e.message); if (btn) { btn.disabled = false; btn.textContent = "↻ refresh"; } }
}

document.addEventListener("submit", (e) => {
  if (e.target.id === "admitForm") { e.preventDefault(); const i = $("#addrInput"); admit(i.value, $("#admitMsg")).then(() => { i.value = ""; }); }
  if (e.target.id === "intakeForm") { e.preventDefault(); admit($("#intakeInput").value, $("#intakeErr")); }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "search") {
    ui.q = e.target.value;
    const { view } = route();
    renderGrid(view);
    const c = $("#clearQ");
    if (ui.q && !c) e.target.insertAdjacentHTML("afterend", '<button class="clear" id="clearQ" aria-label="Clear search">×</button>');
    if (!ui.q && c) c.remove();
  }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "sort") { ui.sort = e.target.value; renderGrid(route().view); }
});
document.addEventListener("click", (e) => {
  let t = e.target.closest("[data-go],[data-id],[data-coll],[data-copy],[data-rename],[data-refresh],[data-forget],[data-close],#clearQ,#refreshAll,#backdrop");
  if (!t) return;
  if (t.id === "clearQ") { ui.q = ""; renderList(route().view); $("#search")?.focus(); return; }
  if (t.dataset.copy) { navigator.clipboard?.writeText(t.dataset.copy).then(() => toast("Copied")); return; }
  if (t.dataset.rename) {
    const w = wallet(t.dataset.rename);
    const v = prompt("Name this drawer (e.g. Ugly Soul wallet)", w.label || "");
    if (v !== null) { w.label = v.trim().slice(0, 40); save(); render(); }
    return;
  }
  if (t.dataset.refresh) { refresh(t.dataset.refresh, t); return; }
  if (t.id === "refreshAll") {
    (async () => { t.disabled = true; for (const w of store.wallets) await refresh(w.address); toast("All drawers refreshed"); })();
    return;
  }
  if (t.dataset.forget) {
    const w = wallet(t.dataset.forget);
    if (confirm("Remove " + wname(w) + " and its saved tags from this browser?")) {
      store.wallets = store.wallets.filter(x => x !== w); save(); go(store.wallets.length ? "#/all" : "#/"); render();
    }
    return;
  }
  if (t.hasAttribute("data-coll")) { ui.coll = t.dataset.coll || null; renderGrid(route().view); return; }
  if (t.hasAttribute("data-close") || t.id === "backdrop") {
    const { path } = route();
    if (t.dataset.go) { go(t.dataset.go); return; }
    history.replaceState(null, "", "#" + path); renderDetail(null); return;
  }
  if (t.dataset.go) { ui.coll = null; go(t.dataset.go); return; }
  const tagEl = e.target.closest(".tag");
  if (tagEl) {
    t = tagEl;
    const { path } = route();
    location.hash = (path === "/" ? "/all" : path) + "?i=" + encodeURIComponent(t.dataset.id);
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#sheet").hidden) { history.replaceState(null, "", "#" + route().path); renderDetail(null); }
  if (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName) && $("#search")) { e.preventDefault(); $("#search").focus(); }
});
window.addEventListener("hashchange", render);
render();

// ---------- visitor counter ----------
// Counts unique visitors (one per browser, via localStorage) and leaves out Kayy herself:
// opening ?owner=1 (before the #hash) marks this browser as the owner, ?owner=0 undoes it.
// The count is kept by the server at /api/visitors (stored off-box so it survives Render restarts).
(() => {
  const VISITED = "toe_tags_visited_v1";
  const OWNER = "toe_tags_owner";
  const box = $("#visitors"), num = $("#visitorsN"), ownerTag = $("#visitorsOwner");
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } };
  const lsDel = (k) => { try { localStorage.removeItem(k); } catch {} };

  // Owner switch: read ?owner= from the query string (before the hash), remember it, then tidy the URL.
  const params = new URLSearchParams(location.search);
  if (params.has("owner")) {
    const v = params.get("owner");
    if (v === "0") lsDel(OWNER); else lsSet(OWNER, "1");
    params.delete("owner");
    const qs = params.toString();
    try { history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash); } catch {}
  }
  const isOwner = () => lsGet(OWNER) === "1";

  function show(count) {
    if (!Number.isInteger(count) || count < 0) { box.hidden = true; return; }
    num.textContent = count.toLocaleString("en-US");
    box.querySelector(".visitors-label").textContent = count === 1 ? "VISITOR" : "VISITORS";
    const owner = isOwner();
    ownerTag.hidden = !owner;
    box.classList.toggle("is-owner", owner);
    box.title = owner ? "You're excluded from this count" : "Unique visitors, not counting the owner";
    box.hidden = false;
  }

  async function run() {
    const owner = isOwner();
    const seen = lsGet(VISITED) === "1";
    // Owner browsers are marked as seen, so switching owner mode off later still won't count them.
    if (owner && !seen) lsSet(VISITED, "1");
    const hit = !owner && !seen;
    try {
      const r = await fetch(hit ? "/api/visitors/hit" : "/api/visitors", {
        method: hit ? "POST" : "GET", cache: "no-store",
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const body = await r.json();
      if (hit) lsSet(VISITED, "1");
      show(body && body.count);
    } catch {
      box.hidden = true; // counter unreachable: stay quiet, the rest of Toe Tags keeps working
    }
  }
  run();
})();
})();

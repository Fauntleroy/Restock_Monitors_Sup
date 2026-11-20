// Shock Drop Monitor — hype brand stores + sneaker boutiques (Shopify),
// plus an optional Instagram announcement watcher (Meta business_discovery).
//
// The thesis: shock drops have no calendar date — the product APPEARING in a
// watched store IS the event. New items alert as 🚨 SHOCK DROP, restocks as
// 🔄, and each shop's first shock of the day is posted to the hub calendar as
// a LIVE entry (which fires lock-screen push via the backend).
//
// Env:
//   SHOCK_WEBHOOK       Discord webhook (optional — hub feed works without)
//   SHOCK_SHOPS         override roster: "domain:mode,..." (mode: all|shoes)
//   CALENDAR_API_URL / CALENDAR_API_KEY   hub restocks feed + calendar entries
//   IG_ACCESS_TOKEN / IG_BUSINESS_ID      arm the Instagram watcher
//   IG_WATCH            comma usernames (defaults below), IG_POLL_MS
//   SLOW_POLL_MS / FAST_POLL_MS / WAVE_COOLDOWN_MS / SNAPSHOT_PATH / PROXIES

import fetch from 'node-fetch';
import fs    from 'fs';
import http  from 'http';
import { HttpsProxyAgent } from 'https-proxy-agent';

// ─── HEALTH CHECK SERVER ─────────────────────────────────────────────────────
const PORT = process.env.PORT || 8080;
http.createServer((req, res) => {
  res.writeHead(200);
  res.end('OK');
}).listen(PORT, () => console.log(`[Health] Listening on port ${PORT}`));

// ─── CONFIG ──────────────────────────────────────────────────────────────────

const WEBHOOK = process.env.SHOCK_WEBHOOK || '';

// mode 'all': every new product alerts (brand stores — their adds ARE news).
// mode 'shoes': only footwear alerts (boutiques churn tees/accessories).
const SHOP_META = {
  'shop.travisscott.com':      { label: 'Travis Scott',   brand: 'Travis Scott', mode: 'all' },
  'cactusplantfleamarket.com': { label: 'CPFM',           brand: 'Cactus Plant Flea Market', mode: 'all' },
  'denimtears.com':            { label: 'Denim Tears',    brand: 'Denim Tears',  mode: 'all' },
  'hellstar.com':              { label: 'Hellstar',       brand: 'Hellstar',     mode: 'all' },
  'octobersveryown.com':       { label: 'OVO',            brand: 'OVO',          mode: 'all' },
  'gallerydept.com':           { label: 'Gallery Dept',   brand: 'Gallery Dept', mode: 'all' },
  'fearofgod.com':             { label: 'Fear of God',    brand: 'Fear of God',  mode: 'all' },
  'stussy.com':                { label: 'Stussy',         brand: 'Stussy',       mode: 'all' },
  'unionlosangeles.com':       { label: 'Union LA',       brand: 'Union LA',     mode: 'shoes' },
  'shopnicekicks.com':         { label: 'Nice Kicks',     brand: 'Nice Kicks',   mode: 'shoes' },
  'a-ma-maniere.com':          { label: 'A Ma Maniére',   brand: 'A Ma Maniére', mode: 'shoes' },
  'undefeated.com':            { label: 'Undefeated',     brand: 'Undefeated',   mode: 'shoes' },
  'cncpts.com':                { label: 'Concepts',       brand: 'Concepts',     mode: 'shoes' },
  'feature.com':               { label: 'Feature',        brand: 'Feature',      mode: 'shoes' },
  'extrabutterny.com':         { label: 'Extra Butter',   brand: 'Extra Butter', mode: 'shoes' },
  'sneakerpolitics.com':       { label: 'Sneaker Politics', brand: 'Sneaker Politics', mode: 'shoes' },
  'bdgastore.com':             { label: 'Bodega',         brand: 'Bodega',       mode: 'shoes' },
  'socialstatuspgh.com':       { label: 'Social Status',  brand: 'Social Status', mode: 'shoes' },
  // US mall-tier chains — watched via their hype collections, not full catalogs
  'shoepalace.com':            { label: 'Shoe Palace',    brand: 'Shoe Palace',  mode: 'shoes' },
  'dtlr.com':                  { label: 'DTLR',           brand: 'DTLR',         mode: 'shoes' },
  'shopwss.com':               { label: 'Shop WSS',       brand: 'Shop WSS',     mode: 'shoes' },
};

// Entry: "domain[/collection][:mode]" — a domain may appear once per collection.
const DEFAULT_ENTRIES = [
  ...Object.keys(SHOP_META).filter(d => !['shoepalace.com', 'dtlr.com', 'shopwss.com'].includes(d)),
  'shoepalace.com/jordan',
  'shoepalace.com/new-arrivals',
  'dtlr.com/jordan',
  'shopwss.com/jordan',
];

const SHOPS = (process.env.SHOCK_SHOPS
  ? process.env.SHOCK_SHOPS.split(',').map(s => s.trim()).filter(Boolean)
  : DEFAULT_ENTRIES
).map(entry => {
  const [pathPart, modeOverride] = entry.split(':');
  const slash = pathPart.indexOf('/');
  const domain = slash === -1 ? pathPart : pathPart.slice(0, slash);
  const collection = slash === -1 ? null : pathPart.slice(slash + 1);
  const meta = SHOP_META[domain] || { label: domain.replace(/^(shop|www)\./, ''), brand: domain, mode: 'all' };
  return {
    key: collection ? `${domain}/${collection}` : domain,
    domain, collection, baseUrl: `https://${domain}`,
    ...meta, mode: modeOverride || meta.mode,
  };
});

// Footwear detection for 'shoes' mode — product_type first, title silhouettes second
const SHOE_TYPE_RE  = /shoe|sneaker|footwear|lifestyle|runner|basketball|skate/i;
const SHOE_TITLE_RE = /\b(air jordan|jordan \d|dunk|air force|air max|blazer|yeezy|foamposite|kobe|lebron|ja \d|kd \d|sb |samba|gazelle|campus|superstar|handball|spezial|new balance|\d{3,4}r?v?\d?|1906|2002|9060|asics|gel-|salomon|mizuno|clog|mule|slide|ultraboost|vomero|shox|uptempo|barkley|griffey|penny)\b/i;

const SLOW_POLL_MS     = Number(process.env.SLOW_POLL_MS ?? 30 * 1000);
const FAST_POLL_MS     = Number(process.env.FAST_POLL_MS ?? 12 * 1000);
const WAVE_COOLDOWN_MS = Number(process.env.WAVE_COOLDOWN_MS ?? 5 * 60 * 1000);
const ALERT_USERNAME   = process.env.ALERT_USERNAME   || 'Lawrence · Finest Leaks';
const ALERT_AVATAR_URL = process.env.ALERT_AVATAR_URL || 'https://fauntleroy-drop-calendar-production.up.railway.app/assets/lawrence2-avatar.png';
const REQUEST_TIMEOUT  = 15 * 1000;
const SNAPSHOT_FILE    = process.env.SNAPSHOT_PATH || 'shock-snapshot.json';
const ALERT_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_PAGES         = 2;   // 500 newest per shop — products.json is newest-first
const MAX_ALERTS_PER_SHOP_CYCLE = 6; // a 40-item seasonal delivery = 6 embeds + summary
const EMBED_COLOR_SHOCK   = 0xFF2D55;
const EMBED_COLOR_RESTOCK = 0x2ECC71;

// ─── PROXY POOL (optional) ───────────────────────────────────────────────────

function parseProxyEntry(raw) {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('#')) return null;
  if (/^https?:\/\//i.test(s)) return s;
  const parts = s.split(':');
  if (parts.length === 4) {
    const [host, port, user, pass] = parts;
    return `http://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
  }
  if (parts.length === 2) return `http://${s}`;
  return null;
}

const proxyLines = (() => {
  const inputs = [];
  try { inputs.push(...fs.readFileSync(process.env.PROXIES_PATH || 'proxies.txt', 'utf8').split('\n')); } catch {}
  if (process.env.PROXIES) inputs.push(...process.env.PROXIES.split(/[\n,]/));
  if (process.env.PROXY)   inputs.push(process.env.PROXY);
  const parsed = inputs.map(parseProxyEntry).filter(Boolean);
  console.log(parsed.length ? `[Proxy] Loaded ${parsed.length} proxy URL(s)` : `[Proxy] No proxies — polling direct`);
  return parsed;
})();

const proxyPool = (() => {
  const banned = new Set();
  const proxies = proxyLines.map(url => ({ url }));
  let i = 0;
  return {
    next() {
      if (!proxies.length) return null;
      const avail = proxies.filter(p => !banned.has(p.url));
      if (!avail.length) { banned.clear(); return proxies[i++ % proxies.length]; }
      return avail[i++ % avail.length];
    },
    ban(p) { if (p) banned.add(p.url); },
    ok(p)  { if (p) banned.delete(p.url); },
  };
})();

// ─── STATE ───────────────────────────────────────────────────────────────────

let snapshot  = {};  // { shopKey: { productId: { title, variants: {} } }, _calDays: { domain: 'YYYY-MM-DD' }, _igSeen: { user: mediaId } }
let cooldowns = {};

let inWave = false;
let lastHitAt = 0;
function onHit() {
  lastHitAt = Date.now();
  if (!inWave) { inWave = true; console.log(`[${ts()}] 🌊 Wave mode ON`); }
}
function checkWave() {
  if (inWave && Date.now() - lastHitAt > WAVE_COOLDOWN_MS) {
    inWave = false;
    console.log(`[${ts()}] 💤 Wave mode OFF`);
  }
}

function loadSnapshot() {
  try {
    if (fs.existsSync(SNAPSHOT_FILE)) {
      snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
      console.log(`[Snapshot] Loaded from ${SNAPSHOT_FILE}`);
    }
  } catch (err) {
    console.error(`[Snapshot] Load failed: ${err.message}`);
    snapshot = {};
  }
}
function saveSnapshot() {
  try { fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(snapshot)); }
  catch (err) { console.error(`[Snapshot] Save failed: ${err.message}`); }
}

function ts() {
  return new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function nowET() {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date()).reduce((o, x) => ((o[x.type] = x.value), o), {});
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}

// ─── FETCH ───────────────────────────────────────────────────────────────────

async function fetchShop(shop) {
  const all = [];
  const basePath = shop.collection
    ? `${shop.baseUrl}/collections/${shop.collection}/products.json`
    : `${shop.baseUrl}/products.json`;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const proxy = proxyPool.next();
    const agent = proxy ? new HttpsProxyAgent(proxy.url) : undefined;
    const res = await fetch(`${basePath}?limit=250&page=${page}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'Accept': 'application/json',
      },
      agent,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    });
    if (!res.ok) { proxyPool.ban(proxy); throw new Error(`HTTP ${res.status}`); }
    proxyPool.ok(proxy);
    const json = await res.json();
    if (!Array.isArray(json?.products)) throw new Error('No products array');
    all.push(...json.products);
    if (json.products.length < 250) break;
  }
  return all;
}

function passesMode(shop, product) {
  if (shop.mode !== 'shoes') return true;
  return SHOE_TYPE_RE.test(product.product_type || '') || SHOE_TITLE_RE.test(product.title || '');
}

// ─── DISCORD + HUB ───────────────────────────────────────────────────────────

async function sendDiscord(embed) {
  if (!WEBHOOK || WEBHOOK.startsWith('PASTE')) return;
  if (embed.fields) for (const f of embed.fields) if (!f.value?.trim()) f.value = '—';
  const res = await fetch(WEBHOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ALERT_USERNAME, avatar_url: ALERT_AVATAR_URL, embeds: [embed] }),
  });
  if (res.status === 429) {
    const data = await res.json().catch(() => ({}));
    await new Promise(r => setTimeout(r, ((data.retry_after || 2) + 0.5) * 1000));
    return sendDiscord(embed);
  }
  if (res.status === 400) console.error(`[Discord] 400: ${await res.text().catch(() => '')}`);
}

const CALENDAR_API_URL = (process.env.CALENDAR_API_URL || '').replace(/\/$/, '');
const CALENDAR_API_KEY = process.env.CALENDAR_API_KEY || '';

async function hubPost(path, body) {
  if (!CALENDAR_API_URL) return;
  try {
    const res = await fetch(`${CALENDAR_API_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': CALENDAR_API_KEY },
      body: JSON.stringify(body),
    });
    if (!res.ok) console.error(`[Hub] ${res.status} on ${path}`);
  } catch (err) {
    console.error(`[Hub] ${path} failed: ${err.message}`);
  }
}

// First shock of the day per shop → LIVE calendar entry (backend pushes it)
async function postCalendarShock(shop, product, extraCount) {
  const { date, time } = nowET();
  snapshot._calDays ||= {};
  if (snapshot._calDays[shop.domain] === date) return;
  snapshot._calDays[shop.domain] = date;
  const img = product.images?.[0]?.src || null;
  await hubPost('/api/drops', {
    name:     `🚨 ${shop.brand} — Shock Drop`,
    brand:    shop.brand,
    category: shop.mode === 'shoes' ? 'Sneakers' : 'Apparel',
    date, time,
    status:   'LIVE',
    retailer: shop.label,
    img,
    notes:    `Dropped out of nowhere: ${product.title}${extraCount > 0 ? ` +${extraCount} more` : ''} — ${shop.baseUrl}`,
  });
  console.log(`[${ts()}][${shop.key}] 📅 Calendar LIVE entry posted`);
}

async function sendAlert(shop, product, isNew) {
  const cooldownKey = `${shop.domain}:${product.title}`;
  if (cooldowns[cooldownKey] && Date.now() - cooldowns[cooldownKey] < ALERT_COOLDOWN_MS) return;
  cooldowns[cooldownKey] = Date.now();
  onHit();

  const availableVariants = (product.variants || []).filter(v => v.available);
  const prices = availableVariants.map(v => Number(v.price)).filter(n => Number.isFinite(n));
  const priceDisplay = prices.length ? `$${Math.min(...prices).toFixed(2)}` : null;
  const productUrl = `${shop.baseUrl}/products/${product.handle}`;
  const img = product.images?.[0]?.src || null;
  const atc = (id, qty = 1) => `${shop.baseUrl}/cart/${id}:${qty}`;

  const sizeLines = availableVariants.slice(0, 16).map(v =>
    `🟢 **[${v.title === 'Default Title' ? 'OS' : v.title}](${atc(v.id)})**`
  ).join(' · ');

  const tag = isNew ? '🚨 SHOCK DROP' : '🔄 RESTOCK';
  const embed = {
    title: `${tag}: ${product.title}`,
    url: productUrl,
    color: isNew ? EMBED_COLOR_SHOCK : EMBED_COLOR_RESTOCK,
    thumbnail: img ? { url: img } : undefined,
    fields: [
      { name: '🏷️ Price', value: priceDisplay || '—', inline: true },
      { name: '🏪 Store', value: shop.label, inline: true },
      { name: '📦 Sizes', value: (sizeLines || '—').slice(0, 1024), inline: false },
    ],
    footer: { text: `Shock Radar | ${shop.label}` },
    timestamp: new Date().toISOString(),
  };

  hubPost('/api/restocks', {
    brand:  shop.brand,
    region: 'SHOCK',
    name:   product.title,
    price:  priceDisplay,
    url:    productUrl,
    img,
    sizes:  availableVariants.slice(0, 16).map(v => ({ size: v.title === 'Default Title' ? 'OS' : v.title, atc: atc(v.id) })),
    kind:   isNew ? 'new' : 'restock',
  }); // fire-and-forget

  await sendDiscord(embed);
  console.log(`[${ts()}][${shop.key}] 📣 ${tag}: ${product.title}`);
}

async function sendOverflowSummary(shop, count) {
  await sendDiscord({
    title: `🚨 ${shop.label} — drop wave: ${count} more items`,
    url: `${shop.baseUrl}/collections/all`,
    color: EMBED_COLOR_SHOCK,
    footer: { text: `Shock Radar | ${shop.label}` },
    timestamp: new Date().toISOString(),
  });
}

// ─── SHOP CHECK ──────────────────────────────────────────────────────────────

const shopErrors = {}; // consecutive error counter — log quietly after the first

async function checkShop(shop) {
  try {
    const products = (await fetchShop(shop)).filter(p => passesMode(shop, p));
    shopErrors[shop.key] = 0;

    const prev = snapshot[shop.key] || {};
    const firstSync = Object.keys(prev).length === 0;
    const next = {};
    const newOnes = [];
    const restocked = [];

    for (const product of products) {
      const pid = String(product.id);
      const variantMap = {};
      for (const v of product.variants || []) variantMap[String(v.id)] = !!v.available;
      next[pid] = { title: product.title, variants: variantMap };

      const anyAvailable = (product.variants || []).some(v => v.available);
      const prevP = prev[pid];
      if (!prevP) {
        if (anyAvailable && !firstSync) newOnes.push(product);
        continue;
      }
      if ((product.variants || []).some(v => v.available && prevP.variants?.[String(v.id)] === false)) {
        restocked.push(product);
      }
    }

    snapshot[shop.key] = next;

    // New products: capped burst. Only brand stores ('all' mode) post LIVE
    // calendar entries — routine boutique/chain arrivals are feed-only.
    if (newOnes.length > 0) {
      if (shop.mode === 'all') await postCalendarShock(shop, newOnes[0], newOnes.length - 1);
      for (const p of newOnes.slice(0, MAX_ALERTS_PER_SHOP_CYCLE)) await sendAlert(shop, p, true);
      if (newOnes.length > MAX_ALERTS_PER_SHOP_CYCLE) await sendOverflowSummary(shop, newOnes.length - MAX_ALERTS_PER_SHOP_CYCLE);
    }
    for (const p of restocked.slice(0, MAX_ALERTS_PER_SHOP_CYCLE)) await sendAlert(shop, p, false);

    console.log(`[${ts()}][${shop.key}] ${products.length} tracked${firstSync ? ' (baseline synced)' : ''}${newOnes.length ? ` | ${newOnes.length} NEW` : ''}${restocked.length ? ` | ${restocked.length} restocked` : ''}`);
  } catch (err) {
    shopErrors[shop.key] = (shopErrors[shop.key] || 0) + 1;
    if (shopErrors[shop.key] === 1 || shopErrors[shop.key] % 60 === 0) {
      console.warn(`[${ts()}][${shop.key}] Error (${shopErrors[shop.key]}x): ${err.message}`);
    }
  }
}

// ─── INSTAGRAM WATCHER (Meta business_discovery — dormant without token) ─────

const IG_TOKEN = process.env.IG_ACCESS_TOKEN || '';
const IG_BIZ   = process.env.IG_BUSINESS_ID || '';
const IG_WATCH = (process.env.IG_WATCH ||
  'travisscott,stussy,denimtears,cactusplantfleamarket,hellstarstudiosworldwide,galleryDept,welcomeovo,feargod'
).split(',').map(u => u.trim()).filter(Boolean);
const IG_POLL_MS = Number(process.env.IG_POLL_MS ?? 5 * 60 * 1000);
const IG_HOT_RE = /\b(live now|out now|available now|dropping|drops? (now|today|tonight)|shop now|online now|restock)\b/i;

async function checkIG(username) {
  const fields = `business_discovery.username(${username}){media.limit(3){id,caption,permalink,timestamp,media_url}}`;
  const url = `https://graph.facebook.com/v21.0/${IG_BIZ}?fields=${encodeURIComponent(fields)}&access_token=${IG_TOKEN}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT) });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
  const media = json?.business_discovery?.media?.data || [];
  snapshot._igSeen ||= {};
  const seen = snapshot._igSeen[username];
  if (!seen) { // baseline
    if (media[0]) snapshot._igSeen[username] = media[0].id;
    return;
  }
  for (const m of media) {
    if (m.id === seen) break;
    const caption = (m.caption || '').slice(0, 300);
    const hot = IG_HOT_RE.test(caption);
    await sendDiscord({
      title: `📸 @${username} just posted${hot ? ' — 🚨 DROP LANGUAGE DETECTED' : ''}`,
      url: m.permalink,
      description: caption || '(no caption)',
      color: hot ? EMBED_COLOR_SHOCK : 0xa06bff,
      thumbnail: m.media_url ? { url: m.media_url } : undefined,
      footer: { text: 'Shock Radar | Instagram' },
      timestamp: m.timestamp || new Date().toISOString(),
    });
    console.log(`[${ts()}][ig:${username}] 📸 new post${hot ? ' (HOT)' : ''}`);
    if (hot) onHit();
  }
  if (media[0]) snapshot._igSeen[username] = media[0].id;
}

async function igLoop() {
  if (!IG_TOKEN || !IG_BIZ) return;
  console.log(`[IG] Watching: ${IG_WATCH.join(', ')} every ${IG_POLL_MS / 1000}s`);
  while (true) {
    for (const u of IG_WATCH) {
      try { await checkIG(u); } catch (err) { console.warn(`[ig:${u}] ${err.message}`); }
      await new Promise(r => setTimeout(r, 2000));
    }
    saveSnapshot();
    await new Promise(r => setTimeout(r, IG_POLL_MS));
  }
}

// ─── MAIN ────────────────────────────────────────────────────────────────────

async function main() {
  console.log('🚨 Shock Drop Monitor starting...');
  console.log(`Shops (${SHOPS.length}): ${SHOPS.map(s => `${s.label}[${s.mode}]`).join(', ')}`);
  console.log(`Poll: quiet ${SLOW_POLL_MS / 1000}s / wave ${FAST_POLL_MS / 1000}s`);
  if (!WEBHOOK) console.warn('[Discord] SHOCK_WEBHOOK not set — hub feed + logs only');
  if (!CALENDAR_API_URL) console.warn('[Hub] CALENDAR_API_URL not set');
  console.log(IG_TOKEN && IG_BIZ
    ? '[IG] Instagram watcher ACTIVE'
    : '[IG] Dormant — set IG_ACCESS_TOKEN + IG_BUSINESS_ID to watch brand accounts');

  loadSnapshot();
  igLoop().catch(err => console.error('[IG] Loop died:', err.message));

  while (true) {
    for (const shop of SHOPS) await checkShop(shop);
    saveSnapshot();
    checkWave();
    await new Promise(r => setTimeout(r, inWave ? FAST_POLL_MS : SLOW_POLL_MS));
  }
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});

// HighlightVault - Stremio addon: recent official match highlights from YouTube
// Rows: Latest Football Highlights (big clubs), International Football Highlights, NBA Full Game Highlights.
// Zero dependencies. Needs Node 18+. No API key needed (uses public YouTube channel feeds).
const http = require('http');

const PORT = process.env.PORT || 7000;
const VERSION = '1.0.0';
const WINDOW_DAYS = 3;                       // only videos from the last 3 days are shown
const REFRESH_MS = 20 * 60 * 1000;           // refresh feeds every 20 minutes
const WINDOW_MS = WINDOW_DAYS * 86400000;

// ---------- Channels ----------
// handles = YouTube @handles to try in order (the addon finds the channel ID itself).
// Put a known channel ID in "id" to skip the lookup. role decides how videos are sorted into rows.
const CHANNELS = [
  { name: 'NBA',              role: 'nba',    handles: ['NBA'], legacyUser: 'NBA' },
  { name: 'Premier League',   role: 'league', handles: ['premierleague', 'PremierLeague'], legacyUser: 'premierleague' },
  { name: 'LaLiga',           role: 'league', handles: ['LaLiga', 'laliga'], legacyUser: 'LaLiga' },
  { name: 'Serie A',          role: 'league', handles: ['SerieA', 'seriea', 'SerieAEnglish'], legacyUser: 'SerieA' },
  { name: 'Bundesliga',       role: 'league', handles: ['bundesliga', 'Bundesliga'], legacyUser: 'bundesliga' },
  { name: 'Ligue 1',          role: 'league', handles: ['ligue1', 'Ligue1', 'Ligue1UberEats', 'Ligue1McDonalds'], legacyUser: 'Ligue1' },
  { name: 'UEFA',             role: 'uefa',   handles: ['UEFA', 'uefa', 'UEFAchampionsleague', 'ChampionsLeague'], legacyUser: 'UEFA' },
  { name: 'FIFA',             role: 'intl',   handles: ['FIFA', 'fifa'], legacyUser: 'FIFATV' },
  { name: 'CAF',              role: 'intl',   handles: ['cafonline', 'CAFOnline', 'CAF'], legacyUser: 'cafonline' },
  { name: 'CONMEBOL',         role: 'intl',   handles: ['CONMEBOL', 'conmebol'], legacyUser: 'CONMEBOL' },
];

// ---------- Filters ----------
const BIG_CLUBS = new RegExp(
  '\\b(' + [
    'Manchester United', 'Man United', 'Man Utd', 'Manchester City', 'Man City', 'Liverpool', 'Arsenal', 'Chelsea', 'Tottenham', 'Spurs',
    'Real Madrid', 'Barcelona', 'Bar[cç]a', 'Atl[eé]tico( de)? Madrid', 'Atl[eé]tico', 'Atletico',
    'Juventus', 'Juve', 'Inter Milan', 'Internazionale', 'Inter', 'AC Milan', 'Milan', 'Napoli', 'Roma', 'Lazio',
    'Bayern( Munich| M[uü]nchen)?', 'Borussia Dortmund', 'Dortmund', 'BVB',
    'PSG', 'Paris Saint-Germain', 'Paris SG',
  ].join('|') + ')\\b',
  'i'
);
const IS_HIGHLIGHT = /\bhighlights?\b|\bresumen\b|\bsintesi\b|\bzusammenfassung\b|\bmatch recap\b|\br[eé]sum[eé]/i;
const NOT_HIGHLIGHT = /press conference|preview|training|interview|reaction|behind the scenes|skills|best goals|goals of the (week|month|season)|top \d+|top ten|player of the|mic'?d|quiz|podcast|every goal|predict|#shorts|\bshorts?\b|women|femin|\bWSL\b|\bWNBA\b|\bu-?\d{2}\b|under-?\d{2}|youth|legends|classic|throwback|rewind|\bvs\b.*\b(20(0\d|1\d|2[0-4]))\b/i;
const CLUB_COMP = /champions league|europa league|\bUCL\b|\bUEL\b/i;
const INTL_COMP = /world cup|uefa euro|\beuro 20\d\d\b|\beuros\b|nations league|copa am[eé]rica|africa cup|\bafcon\b|international friendl/i;
const CLUB_WORLD_CUP = /club world cup/i;

// Returns 'football' | 'international' | 'nba' | null
function classify(title, channel) {
  if (channel.role === 'nba') return /full game highlights/i.test(title) && !/podcast|women|wnba/i.test(title) ? 'nba' : null;
  if (!IS_HIGHLIGHT.test(title) || NOT_HIGHLIGHT.test(title)) return null;
  if (CLUB_WORLD_CUP.test(title)) return BIG_CLUBS.test(title) ? 'football' : null;
  if (channel.role === 'league') return BIG_CLUBS.test(title) ? 'football' : null;
  if (channel.role === 'uefa') {
    if (INTL_COMP.test(title)) return 'international';
    return CLUB_COMP.test(title) && BIG_CLUBS.test(title) ? 'football' : null;
  }
  if (channel.role === 'intl') return INTL_COMP.test(title) ? 'international' : null;
  return null;
}

const CATALOGS = [
  { id: 'hv-football',      name: 'Latest Football Highlights (Big Clubs)', row: 'football' },
  { id: 'hv-international', name: 'International Football Highlights',      row: 'international' },
  { id: 'hv-nba',           name: 'NBA Full Game Highlights',               row: 'nba' },
];

const manifest = {
  id: 'community.highlightvault',
  version: VERSION,
  name: 'HighlightVault',
  description: 'Recent official match highlights from YouTube: big clubs, international football and NBA full games. Last 3 days only.',
  resources: ['catalog', 'meta', 'stream'],
  types: ['movie'],
  idPrefixes: ['hv:'],
  catalogs: CATALOGS.map((c) => ({ type: 'movie', id: c.id, name: c.name, extra: [] })),
  behaviorHints: { configurable: false },
};

// ---------- Fetch helpers ----------
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Cookie: 'CONSENT=YES+1; SOCS=CAI',
};

async function getText(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15000), redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

const decode = (s) =>
  String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function parseFeed(xml) {
  const out = [];
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
  for (const e of entries) {
    const id = (e.match(/<yt:videoId>([^<]+)<\/yt:videoId>/) || [])[1];
    const title = decode((e.match(/<title>([\s\S]*?)<\/title>/) || [])[1]).trim();
    const published = (e.match(/<published>([^<]+)<\/published>/) || [])[1];
    const description = decode((e.match(/<media:description>([\s\S]*?)<\/media:description>/) || [])[1]).trim();
    if (id && title && published) out.push({ videoId: id, title, published, description });
  }
  return out;
}

// ---------- Channel lookup + feed loading ----------
const status = { startedAt: new Date().toISOString(), lastRefresh: null, refreshing: false, channels: {}, rows: {} };

async function resolveChannelId(ch) {
  if (ch.id) return ch.id;
  if (ch.resolvedId) return ch.resolvedId;
  const errors = [];
  for (const h of ch.handles) {
    try {
      const html = await getText(`https://www.youtube.com/@${h}`);
      const m =
        html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) ||
        html.match(/"externalId":"(UC[\w-]{22})"/) ||
        html.match(/"browseId":"(UC[\w-]{22})"/);
      if (m) { ch.resolvedId = m[1]; ch.resolvedFrom = '@' + h; return m[1]; }
      errors.push(`@${h}: no channel id in page`);
    } catch (e) {
      errors.push(`@${h}: ${e.message}`);
    }
  }
  ch.lookupErrors = errors;
  return null;
}

async function loadChannel(ch) {
  const info = (status.channels[ch.name] = { handleTried: ch.handles, channelId: null, via: null, entries: 0, newest: null, error: null });
  let entries = null;
  const id = await resolveChannelId(ch);
  if (id) {
    info.channelId = id;
    info.via = ch.resolvedFrom || 'configured id';
    try { entries = parseFeed(await getText(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`)); }
    catch (e) { info.error = 'feed: ' + e.message; }
  }
  if (!entries && ch.legacyUser) {
    try {
      entries = parseFeed(await getText(`https://www.youtube.com/feeds/videos.xml?user=${ch.legacyUser}`));
      info.via = 'legacy user ' + ch.legacyUser;
      info.error = null;
    } catch (e) {
      info.error = (info.error ? info.error + ' | ' : '') + 'legacy feed: ' + e.message + (ch.lookupErrors ? ' | ' + ch.lookupErrors.join('; ') : '');
    }
  }
  entries = entries || [];
  info.entries = entries.length;
  info.newest = entries.length ? entries.map((e) => e.published).sort().pop() : null;
  return entries.map((e) => ({ ...e, channel: ch }));
}

// ---------- Store (keeps videos for the 3-day window; older ones disappear) ----------
const store = new Map(); // videoId -> item
let firstLoad = null;

async function refresh() {
  if (status.refreshing) return;
  status.refreshing = true;
  try {
    const all = await Promise.all(CHANNELS.map((ch) => loadChannel(ch).catch((e) => { status.channels[ch.name].error = e.message; return []; })));
    const cutoff = Date.now() - WINDOW_MS;
    for (const v of all.flat()) {
      const t = Date.parse(v.published);
      if (!t || t < cutoff || t > Date.now() + 3600000) continue;
      const row = classify(v.title, v.channel);
      if (!row) continue;
      store.set('hv:' + v.videoId, {
        id: 'hv:' + v.videoId,
        videoId: v.videoId,
        row,
        t,
        name: v.title,
        published: v.published,
        description: v.description,
        source: v.channel.name,
      });
    }
    for (const [k, it] of store) if (it.t < cutoff) store.delete(k); // roll the window
    status.lastRefresh = new Date().toISOString();
    for (const c of CATALOGS) status.rows[c.name] = [...store.values()].filter((i) => i.row === c.row).length;
    console.log('refreshed:', JSON.stringify(status.rows));
  } finally {
    status.refreshing = false;
  }
}

function ensureFresh() {
  if (!firstLoad) firstLoad = refresh().catch((e) => console.error('refresh failed', e));
  return firstLoad;
}

// ---------- Stremio responses ----------
const thumb = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

function metaOf(it, full) {
  const m = {
    id: it.id,
    type: 'movie',
    name: it.name,
    poster: thumb(it.videoId),
    posterShape: 'landscape',
    background: thumb(it.videoId),
    releaseInfo: it.published.slice(0, 10),
    released: it.published,
    genres: ['Sport', 'Highlights'],
  };
  if (full) m.description = `${it.source} - official highlights\n${it.description ? it.description.slice(0, 400) : ''}`.trim();
  return m;
}

function send(res, code, body) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Cache-Control': 'max-age=300',
  });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    const path = decodeURIComponent(req.url.split('?')[0]);

    if (path === '/' || path === '/health') return send(res, 200, { name: 'HighlightVault', version: VERSION, ok: true, manifest: '/manifest.json', status: '/status' });
    if (path === '/manifest.json') return send(res, 200, manifest);
    // which channels were found and how many videos each row has right now
    if (path === '/status') { await ensureFresh(); return send(res, 200, { ...status, windowDays: WINDOW_DAYS, items: store.size }); }

    const m = path.match(/^\/(catalog|meta|stream)\/movie\/([^/]+?)(?:\/[^/]+)?\.json$/);
    if (!m) return send(res, 404, { error: 'not found' });
    await ensureFresh();
    if (!store.size && !status.lastRefresh) await refresh();

    if (m[1] === 'catalog') {
      const cat = CATALOGS.find((c) => c.id === m[2]);
      if (!cat) return send(res, 404, { metas: [] });
      const metas = [...store.values()].filter((i) => i.row === cat.row).sort((a, b) => b.t - a.t).map((i) => metaOf(i, false));
      return send(res, 200, { metas });
    }
    const it = store.get(m[2]);
    if (m[1] === 'meta') return send(res, 200, it ? { meta: metaOf(it, true) } : { meta: null });
    if (m[1] === 'stream') {
      if (!it) return send(res, 200, { streams: [] });
      return send(res, 200, {
        streams: [
          { name: 'YouTube', title: it.name, ytId: it.videoId },
          { name: 'YouTube', title: 'Open in YouTube app/browser', externalUrl: `https://www.youtube.com/watch?v=${it.videoId}` },
        ],
      });
    }
  } catch (e) {
    console.error(e);
    return send(res, 500, { metas: [] });
  }
});

server.listen(PORT, () => {
  console.log(`HighlightVault v${VERSION} listening on ${PORT}`);
  ensureFresh();
  setInterval(() => refresh().catch((e) => console.error('refresh failed', e)), REFRESH_MS);
});

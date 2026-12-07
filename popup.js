const MAX_LINKS = 1000;
let rows = [];
let isStopped = false;
let running = false;

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function setStatus(msg, color) {
  $('dot').className = 'dot ' + (color || '');
  const t = $('statusMsg');
  t.className = 'status-msg ' + (color || '');
  t.textContent = msg;
}
function setProgress(c, t, label) {
  $('progressWrap').classList.add('show');
  $('barFill').style.width = Math.min((c / t) * 100, 100) + '%';
  $('barLabel').textContent = (label || 'Processing') + ' ' + c + ' / ' + t;
}
function showBanner(msg) {
  const b = $('banner');
  if (!msg) { b.classList.remove('show'); return; }
  b.textContent = msg;
  b.classList.add('show');
}

// ---------- Input handling ----------
function extractLinesFromText(raw) {
  return (raw || '')
    .split(/\s+/)
    .flatMap(l => l.split(/(?<=.)(?=https?:\/\/)/))
    .map(l => l.trim())
    .filter(Boolean);
}

function countLinks() {
  const n = extractLinesFromText($('linksInput').value).filter(l => parseFB(l)).length;
  const c = $('counter');
  c.textContent = n + ' / ' + MAX_LINKS;
  c.className = 'counter' + (n > MAX_LINKS ? ' over' : '');
}

// ---------- Scrapers injected into the Facebook tab (must be fully self-contained) ----------
async function scrapeFB() {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const decode = s => { try { return JSON.parse('"' + s + '"'); } catch (e) { return s; } };
  const isNum = s => /^\d+$/.test(String(s || '').trim());

  function normProfile(href) {
    try {
      const u = new URL(href);
      if (!/(^|\.)facebook\.com$/.test(u.hostname)) return null;
      const parts = u.pathname.split('/').filter(Boolean);
      if (!parts.length) return null;
      if (parts[0] === 'profile.php') {
        const id = u.searchParams.get('id');
        return id ? { url: 'https://www.facebook.com/profile.php?id=' + id, id } : null;
      }
      if (parts[0] === 'groups' && parts[2] === 'user' && /^\d+$/.test(parts[3] || '')) {
        return { url: 'https://www.facebook.com/profile.php?id=' + parts[3], id: parts[3] };
      }
      if (/^\d+$/.test(parts[0])) return { url: 'https://www.facebook.com/profile.php?id=' + parts[0], id: parts[0] };
      const bad = ['watch', 'groups', 'reel', 'reels', 'share', 'photo', 'photos', 'hashtag', 'stories', 'events',
        'marketplace', 'permalink.php', 'story.php', 'login', 'help', 'pages', 'people', 'policies', 'gaming', 'ads', 'business'];
      if (bad.includes(parts[0].toLowerCase())) return null;
      if (parts.length === 1) return { url: 'https://www.facebook.com/' + parts[0], id: null };
      return null;
    } catch (e) { return null; }
  }

  // Which post/video are we on? Used to pick the owner of THIS content, not of a related video.
  let mainId = null;
  {
    const h = location.href;
    const m = h.match(/\/(?:reel|videos|posts|permalink)\/(\d{8,}|pfbid\w+)/) || h.match(/[?&](?:v|fbid|story_fbid)=(\d{8,}|pfbid\w+)/);
    if (m) mainId = m[1];
  }

  // Page data often references the owner by id only; the display name lives in another node.
  // Matches "id":"ID" and "name":"X" inside the SAME JSON object (only scalar keys in between).
  const okName = t => t && t.length >= 2 && t.length <= 100 && !isNum(t) && /\p{L}/u.test(t) &&
    !/^(facebook|follow|following|like|share|comment|message|add friend|see more|reels?|watch)$/i.test(t);
  function nameForId(txt, id) {
    if (!id) return null;
    const S = '"(?:[^"\\\\]|\\\\.)*"';
    const KV = '"[^"]{1,40}":(?:' + S + '|true|false|null|-?\\d[\\d.eE+-]*)';
    const I = '"id":"' + id + '"';
    const N = '"name":(' + S + ')';
    const pats = [I + '(?:,' + KV + '){0,12}?,' + N, '[{,]' + N + '(?:,' + KV + '){0,12}?,' + I];
    for (const src of pats) {
      const re = new RegExp(src, 'g');
      let m, n = 0;
      while ((m = re.exec(txt)) && n++ < 60) {
        const v = decode(m[1].slice(1, -1));
        if (okName(v)) return v;
      }
    }
    return null;
  }
  // Visible link / avatar label pointing at this profile.
  function domNameFor(profileUrl) {
    const t = normProfile(profileUrl);
    if (!t) return null;
    for (const a of document.querySelectorAll('a[href]')) {
      const p = normProfile(a.href);
      if (!p || p.url.toLowerCase() !== t.url.toLowerCase()) continue;
      for (const c of [a.textContent, a.getAttribute('aria-label')]) {
        const v = (c || '').replace(/\s+/g, ' ').trim();
        if (okName(v) && v.length <= 80) return v;
      }
    }
    return null;
  }

  function fromScripts() {
    const txt = [...document.querySelectorAll('script')].map(s => s.textContent || '').filter(t => t.length > 50).join('\n');
    const keys = ['actors', 'video_owner', 'owner', 'author'];
    const cands = [];
    for (const key of keys) {
      const re = new RegExp('"' + key + '"\\s*:\\s*\\[?\\s*\\{', 'g');
      let m;
      while ((m = re.exec(txt))) {
        const seg = txt.slice(m.index, m.index + 900);
        if (!/"__typename"\s*:\s*"(User|Page)"/.test(seg)) continue;
        const id = (seg.match(/"id"\s*:\s*"(\d{5,})"/) || [])[1];
        const nm = (seg.match(/"name"\s*:\s*"((?:[^"\\]|\\.)*)"/) || [])[1];
        const ur = (seg.match(/"(?:profile_url|url)"\s*:\s*"(https?:(?:[^"\\]|\\.)*)"/) || [])[1];
        if (id || ur) cands.push({ pos: m.index, key, id, name: nm ? decode(nm) : null, url: ur ? decode(ur) : null });
        if (cands.length > 3000) break;
      }
    }
    if (!cands.length) return null;

    let chosen = null, via = 'first';
    if (mainId) {
      const needle = '"' + mainId + '"';
      const idPos = [];
      let i = -1;
      while ((i = txt.indexOf(needle, i + 1)) !== -1 && idPos.length < 200) idPos.push(i);
      if (idPos.length) {
        let bestD = Infinity;
        for (const c of cands) for (const p of idPos) {
          const d = Math.abs(c.pos - p);
          if (d < bestD) { bestD = d; chosen = c; }
        }
        if (chosen && bestD < 5000) via = 'anchor'; else chosen = null;
      }
    }
    if (!chosen) {
      cands.sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key) || a.pos - b.pos);
      chosen = cands[0];
    }
    let name = okName(chosen.name) ? chosen.name : null;
    if (!name && chosen.id) name = nameForId(txt, chosen.id);
    return Object.assign({}, chosen, { name, via });
  }

  function fromDom() {
    const scope = document.querySelector('[role="article"]') || document.querySelector('[role="main"]') || document.body;
    for (const a of scope.querySelectorAll('h2 a[href], h3 a[href], h4 a[href], strong a[href]')) {
      const p = normProfile(a.href);
      if (p) return { id: p.id, url: p.url, name: (a.textContent || '').trim() || null, via: 'dom' };
    }
    return null;
  }

  const unavailRe = /isn.t available|link you followed may be broken|no longer available|This video (is )?unavailable/i;
  let found = null;
  for (let i = 0; i < 25 && !found; i++) {
    found = fromScripts() || fromDom();
    if (found) break;
    if (i >= 4) {
      const body = document.body ? (document.body.innerText || '') : '';
      if (unavailRe.test(body)) return { found: false, status: 'UNAVAILABLE' };
      if (i >= 8 && document.querySelector('input[name="email"]') && document.querySelector('input[name="pass"]')) {
        return { found: false, status: 'LOGIN' };
      }
    }
    await sleep(400);
  }

  if (found) {
    let profileUrl = null;
    if (found.url) { const p = normProfile(found.url); if (p) profileUrl = p.url; }
    if (!profileUrl && found.id) profileUrl = 'https://www.facebook.com/profile.php?id=' + found.id;
    if (profileUrl) {
      let name = okName(found.name) ? found.name : null;
      if (!name) name = domNameFor(profileUrl);
      return { found: true, name: name || null, profileUrl, via: found.via || '' };
    }
  }

  const body = document.body ? (document.body.innerText || '') : '';
  if (unavailRe.test(body)) return { found: false, status: 'UNAVAILABLE' };
  if (document.querySelector('input[name="email"]') && document.querySelector('input[name="pass"]')) return { found: false, status: 'LOGIN' };
  return { found: false, status: null };
}

// Runs on a profile page and returns the account's display name.
async function scrapeName(id) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const decode = s => { try { return JSON.parse('"' + s + '"'); } catch (e) { return s; } };
  const bad = /^(facebook|notifications?|log in|log into facebook|menu|home|chats?|reels?|watch|marketplace|friends|groups)$/i;
  const clean = t => (t || '').replace(/\s+/g, ' ').replace(/^\(\d+\+?\)\s*/, '').replace(/\s*[|\-–]\s*Facebook.*$/i, '').trim();
  const ok = t => t && t.length >= 2 && t.length <= 80 && !bad.test(t) && !/^\d+$/.test(t) && /\p{L}/u.test(t);
  if (!id) { const m = location.href.match(/[?&]id=(\d+)/); if (m) id = m[1]; }
  function fromScripts() {
    if (!id) return null;
    const txt = [...document.querySelectorAll('script')].map(s => s.textContent || '').filter(t => t.length > 50).join('\n');
    const S = '"(?:[^"\\\\]|\\\\.)*"';
    const KV = '"[^"]{1,40}":(?:' + S + '|true|false|null|-?\\d[\\d.eE+-]*)';
    const I = '"id":"' + id + '"', N = '"name":(' + S + ')';
    for (const src of [I + '(?:,' + KV + '){0,12}?,' + N, '[{,]' + N + '(?:,' + KV + '){0,12}?,' + I]) {
      const re = new RegExp(src, 'g');
      let m, n = 0;
      while ((m = re.exec(txt)) && n++ < 60) { const v = clean(decode(m[1].slice(1, -1))); if (ok(v)) return v; }
    }
    return null;
  }
  for (let i = 0; i < 14; i++) {
    if (i >= 6 && document.querySelector('input[name="email"]') && document.querySelector('input[name="pass"]')) return null;
    const og = document.querySelector('meta[property="og:title"]');
    const o = og ? clean(og.content) : '';
    if (ok(o)) return o;
    for (const h of document.querySelectorAll('[role="main"] h1, h1')) { const t = clean(h.textContent); if (ok(t)) return t; }
    const sc = fromScripts();
    if (sc) return sc;
    if (i >= 4) { const t = clean(document.title); if (ok(t)) return t; }
    await sleep(400);
  }
  return null;
}

// Runs on the post/reel/video page and returns its view count (number) or null.
async function scrapeViews() {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const toNum = s => {
    const m = String(s).trim().replace(/,/g, '').match(/^([\d.]+)\s*([KMBkmb]?)$/);
    if (!m) return null;
    const mult = { k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()] || 1;
    const n = Math.round(parseFloat(m[1]) * mult);
    return isNaN(n) ? null : n;
  };
  let mainId = null;
  {
    const h = location.href;
    const m = h.match(/\/(?:reel|videos|posts|permalink)\/(\d{8,}|pfbid\w+)/) || h.match(/[?&](?:v|fbid|story_fbid)=(\d{8,}|pfbid\w+)/);
    if (m) mainId = m[1];
  }
  function fromScripts() {
    const txt = [...document.querySelectorAll('script')].map(s => s.textContent || '').filter(t => t.length > 50).join('\n');
    const re = /"(?:play_count|video_view_count|post_view_count|view_count)"\s*:\s*(?:\{\s*"count"\s*:\s*)?(\d+)/g;
    const cands = [];
    let m;
    while ((m = re.exec(txt)) && cands.length < 500) {
      const n = parseInt(m[1], 10);
      if (n > 0) cands.push({ pos: m.index, n });
    }
    if (!cands.length) return null;
    if (mainId) {
      const needle = '"' + mainId + '"';
      const idPos = [];
      let i = -1;
      while ((i = txt.indexOf(needle, i + 1)) !== -1 && idPos.length < 200) idPos.push(i);
      let best = null, bestD = Infinity;
      for (const c of cands) for (const p of idPos) {
        const d = Math.abs(c.pos - p);
        if (d < bestD) { bestD = d; best = c; }
      }
      if (best && bestD < 6000) return best.n;
      return null; // could belong to a related video, so don't guess
    }
    return cands[0].n;
  }
  function fromDom() {
    const scope = document.querySelector('[role="main"]') || document.body;
    const t = scope ? (scope.innerText || '') : '';
    const m = t.match(/(\d[\d.,]*\s?[KMBkmb]?)\s+(?:views?|plays?)\b/i);
    return m ? toNum(m[1]) : null;
  }
  const unavailRe = /isn.t available|link you followed may be broken|no longer available|This video (is )?unavailable/i;
  for (let i = 0; i < 10; i++) {
    const v = fromScripts();
    if (v != null) return v;
    const d = fromDom();
    if (d != null) return d;
    if (i >= 3) {
      const body = document.body ? (document.body.innerText || '') : '';
      if (unavailRe.test(body)) return null;
      if (document.querySelector('input[name="email"]') && document.querySelector('input[name="pass"]')) return null;
    }
    await sleep(400);
  }
  return null;
}

// Opens url in a background tab, runs func on the final page, closes the tab.
function fetchInTab(url, func, waitMs, args, wantViews) {
  return new Promise(resolve => {
    chrome.tabs.create({ url, active: false }, tab => {
      if (chrome.runtime.lastError || !tab) { resolve({ finalUrl: url, data: null }); return; }
      const tabId = tab.id;
      let done = false, pending = null, hardTimer = null;

      function finish(r) {
        if (done) return;
        done = true;
        clearTimeout(pending);
        clearTimeout(hardTimer);
        chrome.tabs.onUpdated.removeListener(onUp);
        try { chrome.tabs.remove(tabId, () => { void chrome.runtime.lastError; }); } catch (e) {}
        resolve(r);
      }
      // 'complete' can fire more than once (share links redirect) — always use the last one.
      function onUp(tid, info) {
        if (tid !== tabId || info.status !== 'complete') return;
        clearTimeout(pending);
        pending = setTimeout(() => {
          chrome.tabs.get(tabId, t => {
            const finalUrl = (t && t.url) || url;
            chrome.scripting.executeScript({ target: { tabId }, func, args: args || [] }, res => {
              if (chrome.runtime.lastError) { finish({ finalUrl, data: null, views: null }); return; }
              const data = res && res[0] ? res[0].result : null;
              if (!wantViews) { finish({ finalUrl, data }); return; }
              chrome.scripting.executeScript({ target: { tabId }, func: scrapeViews }, vr => {
                const views = (!chrome.runtime.lastError && vr && vr[0] && typeof vr[0].result === 'number') ? vr[0].result : null;
                finish({ finalUrl, data, views });
              });
            });
          });
        }, waitMs);
      }
      chrome.tabs.onUpdated.addListener(onUp);
      hardTimer = setTimeout(() => finish({ finalUrl: url, data: null, timeout: true }), waitMs + 20000);
    });
  });
}

const isNumName = n => !n || /^\d+$/.test(String(n).trim());

// ---------- Account names (one profile visit per account, shared by all its posts) ----------
const nameCache = new Map(); // profileUrl(lower) -> Promise<string|null>
function applyName(profileUrl, name) {
  const key = profileUrl.toLowerCase();
  for (const r of rows) if (r.profileUrl && r.profileUrl.toLowerCase() === key) { r.name = name; r.nameOk = true; }
}
function ensureName(profileUrl, waitMs) {
  const key = profileUrl.toLowerCase();
  if (!nameCache.has(key)) {
    const id = (profileUrl.match(/[?&]id=(\d+)/) || [])[1] || null;
    nameCache.set(key, fetchInTab(profileUrl, scrapeName, Math.min(waitMs, 1500), [id])
      .then(r => (r.data && !isNumName(r.data) ? r.data : null)).catch(() => null));
  }
  return nameCache.get(key);
}
async function fillName(row, waitMs) {
  if (!row.profileUrl) return;
  const key = row.profileUrl.toLowerCase();
  if (row.nameOk && !isNumName(row.name)) {
    if (!nameCache.has(key)) nameCache.set(key, Promise.resolve(row.name));
    applyName(row.profileUrl, row.name);
    return;
  }
  const n = await ensureName(row.profileUrl, waitMs);
  if (n) applyName(row.profileUrl, n);
}

// Direct post links (no profile lookup needed) still need a visit to read the view count.
async function fillViews(row, waitMs) {
  if (row.views != null || !row.postLink || row.type === 'Profile') return;
  const r = await fetchInTab(row.postLink, scrapeViews, waitMs);
  if (typeof r.data === 'number') row.views = r.data;
}
const fmtViews = v => (v == null ? '-' : Number(v).toLocaleString('en-US'));

// Resolve one row (mutates it).
async function resolveRow(row, waitMs) {
  row.nameOk = false;
  row.loginWall = false;
  const res = await fetchInTab(row.postLink, scrapeFB, waitMs, [], true);
  if (typeof res.views === 'number') row.views = res.views;
  const d = res.data;
  const good = !!(d && d.found && d.profileUrl);

  // 1) Tab ended on a clean /username/posts/... URL: most reliable profile source.
  const fp = parseFB(res.finalUrl || '');
  if (fp && fp.profileUrl && fp.type !== 'Profile' && !fp.needsFetch) {
    row.profileUrl = fp.profileUrl;
    const sameOwner = good && d.profileUrl.toLowerCase() === fp.profileUrl.toLowerCase();
    if (sameOwner && d.name && !isNumName(d.name)) { row.name = d.name; row.nameOk = true; }
    else { row.name = fp.name; row.nameOk = false; }
    row.status = 'Active';
    row.via = 'url';
    return;
  }
  // 2) Data scraped from the page
  if (good) {
    row.profileUrl = d.profileUrl;
    row.name = d.name || d.profileUrl.replace(/^https:\/\/www\.facebook\.com\/(profile\.php\?id=)?/, '');
    row.nameOk = !!d.name && !isNumName(d.name);
    row.status = 'Active';
    row.via = d.via || '';
    return;
  }
  // 3) Link nahi chali (down / timeout / login wall) -> sirf "Unknown"
  row.status = 'Unknown';
  row.loginWall = !!(d && d.status === 'LOGIN');
}

// ---------- Merge same-account posts ----------
function mergeRows(data) {
  const map = new Map();
  const resolved = [], unresolved = [];
  for (const r of data) {
    if (!r.profileUrl) { unresolved.push({ ...r, extras: [] }); continue; }
    const key = r.profileUrl.toLowerCase();
    if (!map.has(key)) {
      const o = { ...r, extras: [] };
      map.set(key, o);
      resolved.push(o);
    } else {
      map.get(key).extras.push(r.postLink);
    }
  }
  return [...resolved, ...unresolved];
}

function profileShort(u) {
  return String(u || '').replace(/^https:\/\/www\.facebook\.com\/(profile\.php\?id=)?/, '').replace(/\/$/, '');
}
function accountLabel(r) {
  if (r.profileUrl) return (r.nameOk && r.name) ? r.name : (r.name && !isNumName(r.name) ? r.name : profileShort(r.profileUrl));
  return 'Unknown';
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

let renderTimer = null;
function renderResults(now) {
  if (now) { clearTimeout(renderTimer); renderTimer = null; doRender(); return; }
  if (renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; doRender(); }, 300);
}
function doRender() {
  if (!rows.length) { $('resultsSection').classList.remove('show'); return; }
  $('resultsSection').classList.add('show');
  const merged = mergeRows(rows.filter(r => r.status !== 'Pending'));
  const accounts = merged.filter(r => r.profileUrl).length;
  $('resultsCount').textContent = rows.length + ' links · ' + accounts + ' accounts';
  const badge = s => (s === 'Active' ? '✓' : 'Unknown');
  $('resultsBody').innerHTML = merged.map((r, i) => `<tr>
    <td>${i + 1}</td>
    <td class="acc" title="found via: ${esc(r.via || '-')}">${r.profileUrl && !r.nameOk ? '<span style="color:#777">' + esc(accountLabel(r)) + (running ? ' ⏳' : '') + '</span>' : esc(accountLabel(r))}${r.extras.length ? ' <span style="color:#f4a012">(+' + r.extras.length + ')</span>' : ''}</td>
    <td>${r.profileUrl ? '<a href="' + esc(r.profileUrl) + '" target="_blank">↗</a>' : '-'}</td>
    <td><a href="${esc(r.postLink)}" target="_blank">Open ↗</a></td>
    <td>${fmtViews(r.views)}</td>
    <td>${badge(r.status)}</td></tr>`).join('');
}

// ---------- XLSX export ----------
function downloadXLSX(data, filename) {
  const merged = mergeRows(data);
  const now = new Date();
  const sheetName = String(now.getDate()).padStart(2, '0') + ' ' +
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][now.getMonth()] + ' ' + now.getFullYear();

  const wsData = [['S No', 'Account Name', 'Profile Link', 'Post Links', 'Views', 'Other Problematic Links']];
  const merges = [];
  let no = 1, rowIdx = 1;
  for (const r of merged) {
    const extras = r.extras.filter(Boolean);
    const start = rowIdx;
    wsData.push([no++, accountLabel(r), r.profileUrl || '', r.postLink || '', r.views != null ? r.views : 'N/A', extras.length ? extras[0] : 'N/A']);
    rowIdx++;
    for (let j = 1; j < extras.length; j++) { wsData.push(['', '', '', '', '', extras[j]]); rowIdx++; }
    if (rowIdx - 1 > start) for (let c = 0; c <= 3; c++) merges.push({ s: { r: start, c }, e: { r: rowIdx - 1, c } });
  }

  const ws = XLSX.utils.aoa_to_sheet(wsData);
  ws['!cols'] = [{ wch: 7 }, { wch: 30 }, { wch: 60 }, { wch: 70 }, { wch: 14 }, { wch: 70 }];
  ws['!merges'] = merges;
  ws['!rows'] = [{ hpt: 24 }];
  for (let r = 1; r < wsData.length; r++) ws['!rows'].push({ hpt: 16.5 });

  const thin = { style: 'thin', color: { rgb: '000000' } };
  const border = { top: thin, bottom: thin, left: thin, right: thin };
  const center = { horizontal: 'center', vertical: 'center' };
  const fill = { patternType: 'solid', fgColor: { rgb: 'FFFFFF' } };
  const styles = [
    { font: { bold: true, name: 'Arial', sz: 12 }, fill, alignment: center, border },
    { font: { bold: true, name: 'Arial', sz: 12, color: { rgb: '080809' } }, fill, alignment: center, border },
    { font: { name: 'Arial', sz: 11, color: { rgb: '1155CC' } }, fill, alignment: center, border },
    { font: { name: 'Arial', sz: 11, color: { rgb: '1155CC' } }, fill, alignment: center, border },
    { font: { bold: true, name: 'Arial', sz: 11, color: { rgb: '000000' } }, fill, alignment: center, border },
    { font: { name: 'Arial', sz: 11, color: { rgb: '999999' } }, fill, alignment: center, border }
  ];
  const headerStyle = {
    font: { bold: true, color: { rgb: 'FFFFFF' }, name: 'Arial', sz: 12 },
    fill: { patternType: 'solid', fgColor: { rgb: '073763' } }, alignment: center, border
  };
  const cols = ['A', 'B', 'C', 'D', 'E', 'F'];
  for (let r = 0; r < wsData.length; r++) {
    for (let c = 0; c < 6; c++) {
      const addr = cols[c] + (r + 1);
      if (!ws[addr]) ws[addr] = { v: '', t: 's' };
      ws[addr].s = r === 0 ? headerStyle : styles[c];
      if (r > 0 && c === 4 && typeof ws[addr].v === 'number') ws[addr].z = '#,##0';
      // clickable links in C, D, F
      if (r > 0 && c !== 4 && c >= 2 && /^https?:\/\//.test(String(ws[addr].v))) ws[addr].l = { Target: ws[addr].v };
    }
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const b64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64', cellStyles: true });
  chrome.downloads.download({
    url: 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + b64,
    filename: filename + '.xlsx',
    saveAs: false
  });
}

function currentFileName() {
  const custom = $('fileNameInput').value.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return custom || 'fb_data_' + new Date().toISOString().split('T')[0];
}

// ---------- Main run ----------
async function startExtraction() {
  if (running) return;
  const all = extractLinesFromText($('linksInput').value);
  if (!all.length) { setStatus('⚠ Pehle links paste karo!', 'red'); return; }

  let invalid = 0, dupes = 0;
  const seen = new Set();
  const parsed = [];
  for (const l of all) {
    const p = parseFB(l);
    if (!p) { invalid++; continue; }
    if (seen.has(p.postLink)) { dupes++; continue; }
    seen.add(p.postLink);
    parsed.push(p);
  }
  if (!parsed.length) { setStatus('⚠ Koi valid Facebook link nahi mila!', 'red'); return; }

  let cut = 0;
  if (parsed.length > MAX_LINKS) { cut = parsed.length - MAX_LINKS; parsed.length = MAX_LINKS; }
  const notes = [];
  if (cut) notes.push('Limit ' + MAX_LINKS + ' hai — ' + cut + ' extra link chhod diye.');
  if (dupes) notes.push(dupes + ' duplicate link skip.');
  if (invalid) notes.push(invalid + ' invalid/non-FB link skip.');
  showBanner(notes.join(' '));

  running = true; isStopped = false;
  $('extractBtn').disabled = true;
  $('downloadBtn').disabled = true;
  $('stopBtn').classList.add('show');
  $('stopBtn').disabled = false;
  $('stopBtn').textContent = '⏹ Stop';

  nameCache.clear();
  rows = parsed.map(p => ({
    postLink: p.postLink, type: p.type,
    profileUrl: p.needsFetch ? null : p.profileUrl,
    name: p.needsFetch ? null : p.name,
    nameOk: false,
    status: p.needsFetch ? 'Pending' : 'Active',
    needsFetch: p.needsFetch
  }));

  const total = rows.length;
  const waitMs = Math.max(1, Math.min(30, parseFloat($('waitInput').value) || 2)) * 1000;
  const parallel = Math.max(1, Math.min(5, parseInt($('parallelInput').value) || 3));
  let completed = 0, started = 0;
  setProgress(0, total);
  renderResults(true);

  let loginStreak = 0;
  async function runPool(list, worker) {
    let cursor = 0;
    await Promise.all(Array.from({ length: parallel }, async () => {
      while (!isStopped) {
        const item = list[cursor++];
        if (!item) return;
        await worker(item);
        await sleep(150 + Math.random() * 300);
      }
    }));
  }

  // ---- Pass 1: every link -> owner profile, then the account's real name (live in the table) ----
  await runPool(rows, async row => {
    setStatus('Processing ' + (++started) + '/' + total + '...', 'blue');
    if (row.needsFetch) {
      await resolveRow(row, waitMs);
      if (row.loginWall) loginStreak++; else loginStreak = 0;
      if (loginStreak >= 3) {
        isStopped = true;
        setStatus('🔒 Facebook login nahi hai — Chrome me FB login karke dobara chalao.', 'red');
      }
    }
    else if (row.type !== 'Profile') await fillViews(row, waitMs);
    if (!isStopped) await fillName(row, waitMs);
    setProgress(Math.min(++completed, total), total);
    renderResults();
  });

  // ---- Pass 2: retry Unknown links ----
  if (!isStopped) {
    const rounds = $('retryToggle').checked ? 2 : 1;
    for (let round = 1; round <= rounds && !isStopped; round++) {
      const again = rows.filter(r => r.needsFetch && r.status === 'Unknown');
      if (!again.length) break;
      const label = 'Retrying Unknown';
      let k = 0, finished = 0;
      setProgress(0, again.length, label);
      await runPool(again, async row => {
        setStatus(label + ' ' + (++k) + '/' + again.length + '...', 'yellow');
        await resolveRow(row, waitMs);
        if (!isStopped) await fillName(row, waitMs);
        setProgress(++finished, again.length, label);
        renderResults();
      });
    }
  }

  // ---- Pass 2b: retry views for videos/reels that came back empty ----
  if (!isStopped && $('retryToggle').checked) {
    const noViews = rows.filter(r => (r.type === 'Video' || r.type === 'Reel') && r.status === 'Active' && r.views == null);
    if (noViews.length) {
      let k = 0, finished = 0;
      setProgress(0, noViews.length, 'Retrying Views');
      await runPool(noViews, async row => {
        setStatus('Views dobara la raha hu ' + (++k) + '/' + noViews.length + '...', 'yellow');
        await fillViews(row, waitMs + 1500);
        setProgress(++finished, noViews.length, 'Retrying Views');
        renderResults();
      });
    }
  }

  // ---- Pass 3: one more try for accounts whose name still did not load ----
  if (!isStopped) {
    const need = new Map();
    for (const r of rows) {
      if (!r.profileUrl || (r.nameOk && !isNumName(r.name))) continue;
      const key = r.profileUrl.toLowerCase();
      if (!need.has(key)) need.set(key, r.profileUrl);
    }
    const list = [...need.values()];
    if (list.length) {
      list.forEach(u => nameCache.delete(u.toLowerCase()));
      let n = 0, finished = 0;
      setProgress(0, list.length, 'Account names (retry)');
      await runPool(list, async url => {
        setStatus('Account names dobara la raha hu ' + (++n) + '/' + list.length + '...', 'yellow');
        const nm = await ensureName(url, Math.max(waitMs, 2500));
        if (nm) applyName(url, nm);
        setProgress(++finished, list.length, 'Account names (retry)');
        renderResults();
      });
    }
  }

  // Anything still pending (stopped early) is marked so it is clear in the sheet
  for (const r of rows) if (r.status === 'Pending') r.status = 'Unknown';
  running = false;
  renderResults(true);

  const failed = rows.filter(r => !r.profileUrl).length;
  const noName = mergeRows(rows).filter(r => r.profileUrl && !r.nameOk).length;
  if (rows.length) downloadXLSX(rows, currentFileName());

  if (isStopped) {
    if ($('statusMsg').textContent.indexOf('login nahi') === -1) setStatus('⏹ Stopped — ab tak ka data Excel me save ho gaya.', 'yellow');
  } else {
    setStatus('✓ Done! ' + rows.length + ' links' + (failed ? ' · ' + failed + ' me profile nahi mila' : '') + (noName ? ' · ' + noName + ' account ka naam nahi mila' : '') + ' — Excel download ho gayi.', 'green');
    try { chrome.notifications.create('done-' + Date.now(), { type: 'basic', iconUrl: 'icon48.png', title: '✅ Done!', message: 'FB extraction complete.' }); } catch (e) {}
  }

  running = false;
  $('extractBtn').disabled = false;
  $('stopBtn').classList.remove('show');
  $('downloadBtn').disabled = !rows.length;
}

document.addEventListener('DOMContentLoaded', () => {
  $('extractBtn').addEventListener('click', startExtraction);
  $('stopBtn').addEventListener('click', function () {
    isStopped = true;
    setStatus('Stopping...', 'yellow');
    this.disabled = true;
    this.textContent = '⏳ Stopping...';
  });
  $('downloadBtn').addEventListener('click', () => {
    if (rows.length) downloadXLSX(rows, currentFileName()); else setStatus('⚠ Abhi data nahi hai!', 'red');
  });
  $('clearBtn').addEventListener('click', () => {
    if (running) { setStatus('⚠ Pehle Stop karo.', 'yellow'); return; }
    $('linksInput').value = '';
    rows = [];
    nameCache.clear();
    $('resultsSection').classList.remove('show');
    $('progressWrap').classList.remove('show');
    $('downloadBtn').disabled = true;
    showBanner('');
    countLinks();
    setStatus('Cleared.', '');
    chrome.storage.local.set({ fbSavedLinks: '' });
  });
  $('linksInput').addEventListener('input', function () {
    countLinks();
    chrome.storage.local.set({ fbSavedLinks: this.value });
  });
  $('fileNameInput').addEventListener('input', function () { chrome.storage.local.set({ fbFileName: this.value }); });
  $('waitInput').addEventListener('change', function () { chrome.storage.local.set({ fbWait2: parseFloat(this.value) || 2 }); });
  $('parallelInput').addEventListener('change', function () { chrome.storage.local.set({ fbParallel2: parseInt(this.value) || 3 }); });
  $('retryToggle').addEventListener('change', function () { chrome.storage.local.set({ fbRetry: this.checked }); });

  chrome.storage.local.get(['fbSavedLinks', 'fbFileName', 'fbWait2', 'fbParallel2', 'fbRetry'], d => {
    if (d.fbSavedLinks) $('linksInput').value = d.fbSavedLinks;
    if (d.fbFileName) $('fileNameInput').value = d.fbFileName;
    if (d.fbWait2) $('waitInput').value = d.fbWait2;
    if (d.fbParallel2) $('parallelInput').value = d.fbParallel2;
    if (d.fbRetry === false) $('retryToggle').checked = false;
    countLinks();
  });
});

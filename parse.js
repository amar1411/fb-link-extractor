// Facebook link parser. Returns null for anything that is not a usable FB link.
const FB_BASE = 'https://www.facebook.com';
const FB_RESERVED = new Set(['watch','groups','marketplace','events','gaming','pages','people','stories','hashtag','login','help','policies','business','ads','reel','reels','share','photo','photos','permalink.php','story.php','profile.php','video.php','sharer','sharer.php','dialog','plugins','l.php','flx','privacy','settings','notifications','messages','friends','bookmarks','fundraisers','public','search','home.php','media','checkpoint','recover','r.php']);

function cleanInput(s) {
  return String(s || '').trim().replace(/^[\s"'<(\[]+|[\s"'>)\],.;]+$/g, '');
}

function parseFB(raw) {
  let url = cleanInput(raw);
  if (!url) return null;
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  let u;
  try { u = new URL(url); } catch (e) { return null; }
  const host = u.hostname.toLowerCase().replace(/^(www|m|web|mbasic|mobile|touch)\./, '');

  if (host === 'fb.watch') {
    const code = u.pathname.split('/').filter(Boolean)[0];
    if (!code) return null;
    return { type: 'Video', postLink: 'https://fb.watch/' + code + '/', needsFetch: true };
  }
  if (host !== 'facebook.com' && host !== 'fb.com') return null;

  const parts = u.pathname.split('/').filter(Boolean);
  const q = u.searchParams;
  if (!parts.length) return null;
  const p0 = parts[0].toLowerCase();

  const byId = id => ({ profileUrl: FB_BASE + '/profile.php?id=' + id, name: id });
  const byName = n => ({ profileUrl: FB_BASE + '/' + n, name: n });

  if (p0 === 'permalink.php' || p0 === 'story.php') {
    const sid = q.get('story_fbid'), id = q.get('id');
    if (!sid) return null;
    const post = FB_BASE + '/permalink.php?story_fbid=' + encodeURIComponent(sid) + (id ? '&id=' + encodeURIComponent(id) : '');
    if (id) return Object.assign({ type: 'Post', postLink: post, needsFetch: false }, byId(id));
    return { type: 'Post', postLink: post, needsFetch: true };
  }
  if (p0 === 'profile.php') {
    const id = q.get('id');
    if (!id) return null;
    return Object.assign({ type: 'Profile', postLink: FB_BASE + '/profile.php?id=' + id, needsFetch: false }, byId(id));
  }
  if (p0 === 'watch') {
    const v = q.get('v');
    if (!v) return null;
    return { type: 'Video', postLink: FB_BASE + '/watch/?v=' + v, needsFetch: true };
  }
  if (p0 === 'video.php') {
    const v = q.get('v');
    if (!v) return null;
    return { type: 'Video', postLink: FB_BASE + '/watch/?v=' + v, needsFetch: true };
  }
  if (p0 === 'reel' || p0 === 'reels') {
    if (!parts[1]) return null;
    return { type: 'Reel', postLink: FB_BASE + '/reel/' + parts[1] + '/', needsFetch: true };
  }
  if (p0 === 'photo' || p0 === 'photo.php') {
    const f = q.get('fbid');
    if (!f) return null;
    return { type: 'Photo', postLink: FB_BASE + '/photo/?fbid=' + f, needsFetch: true };
  }
  if (p0 === 'share') {
    const isKind = ['p', 'v', 'r'].includes((parts[1] || '').toLowerCase());
    const code = isKind ? parts[2] : parts[1];
    if (!code) return null;
    const kind = isKind ? { p: 'Post', v: 'Video', r: 'Reel' }[parts[1].toLowerCase()] : 'Post';
    return { type: kind, postLink: FB_BASE + '/share/' + (isKind ? parts[1] + '/' : '') + code + '/', needsFetch: true };
  }
  if (p0 === 'groups') {
    const i = parts.findIndex(x => x === 'posts' || x === 'permalink');
    if (i > 0 && parts[i + 1] && parts[1]) {
      return { type: 'Group Post', postLink: FB_BASE + '/groups/' + parts[1] + '/' + parts[i] + '/' + parts[i + 1] + '/', needsFetch: true };
    }
    return null;
  }
  if (p0 === 'pages' || p0 === 'people') {
    if (parts.length >= 3) {
      const pl = FB_BASE + '/' + parts.slice(0, 3).join('/');
      let nm = parts[1];
      try { nm = decodeURIComponent(parts[1]).replace(/-/g, ' '); } catch (e) {}
      return { type: 'Profile', postLink: pl, profileUrl: pl, name: nm, needsFetch: false };
    }
    return null;
  }
  if (FB_RESERVED.has(p0)) return null;

  // /{username or numeric id}/...
  const user = parts[0];
  const prof = /^\d+$/.test(user) ? byId(user) : byName(user);
  const seg = (parts[1] || '').toLowerCase();
  if (['posts', 'videos', 'photos', 'reel', 'reels'].includes(seg) && parts[2]) {
    const type = { posts: 'Post', videos: 'Video', photos: 'Photo', reel: 'Reel', reels: 'Reel' }[seg];
    return Object.assign({ type, postLink: FB_BASE + '/' + parts.join('/') + '/', needsFetch: false }, prof);
  }
  return Object.assign({ type: 'Profile', postLink: prof.profileUrl, needsFetch: false }, prof);
}

if (typeof module !== 'undefined') module.exports = { parseFB };

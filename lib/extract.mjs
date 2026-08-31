function decodeHtmlEntities(str) {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(parseInt(num, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function metaContent(html, property) {
  const patterns = [
    new RegExp(`property="${property}" content="([^"]*)"`, 'i'),
    new RegExp(`name="${property}" content="([^"]*)"`, 'i'),
    new RegExp(`property='${property}' content='([^']*)'`, 'i'),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m) return decodeHtmlEntities(m[1]);
  }
  return '';
}

function pageTitle(html) {
  const m = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  return m ? decodeHtmlEntities(m[1].trim()) : '';
}

function isFacebookHost(host) {
  return host === 'facebook.com' || host === 'fb.com' || host === 'fb.watch' || host === 'm.facebook.com';
}

function isFacebookUrl(url) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  return isFacebookHost(host);
}

function isSocialPost(url) {
  const { hostname, pathname } = new URL(url);
  const host = hostname.replace(/^www\./, '');

  if (host === 'threads.com' || host === 'threads.net') return true;
  if ((host === 'twitter.com' || host === 'x.com') && /\/status\//.test(pathname)) return true;
  if (host === 'instagram.com' && /\/(p|reel|reels)\//.test(pathname)) return true;
  if (isFacebookHost(host)) {
    return /\/(posts|permalink|story|photo|share|watch)/.test(pathname) || host === 'fb.watch';
  }

  return false;
}

function cleanTitle(title) {
  let out = title.trim();
  // Peel publisher names and series suffixes like " -- 上報" or "｜公車安全危機 4"
  for (let i = 0; i < 4; i++) {
    const next = out
      .replace(/\s+[-–—]{1,2}\s+[^-–—|｜]{1,80}$/, '')
      .replace(/\s*[|｜]\s*[^|｜]{1,60}$/, '')
      .trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

function cleanFacebookText(text) {
  return text
    .replace(/^(?:#\S+\s*\n)+/, '')
    .replace(/^#\S+\s+/, '')
    .replace(/^#\S+$/, '')
    .replace(/\s*\.{3}\s*$/, '')
    .replace(/\s*…\s*$/, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sanitizeText(text) {
  if (!text) return '';
  return text
    .replace(/#/g, '')
    .replace(
      /\p{RI}\p{RI}|\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\u200D(?:\p{RI}\p{RI}|\p{Extended_Pictographic})(?:\uFE0F|\uFE0E)?)*/gu,
      '',
    )
    .replace(/[\uFE0F\uFE0E\u200D]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function isChallengePage(html) {
  const title = pageTitle(html).toLowerCase();
  return (
    title === 'just a moment...' ||
    title.includes('attention required') ||
    title.includes('access denied') ||
    /cf-browser-verification|challenge-platform|cloudflare/i.test(html.slice(0, 4000))
  );
}

const FB_AGENTS = [
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
];

async function fetchFacebookDirect(url) {
  for (const ua of FB_AGENTS) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': ua, 'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8' },
        redirect: 'follow',
      });
      if (!res.ok) continue;
      const text = cleanFacebookText(metaContent(await res.text(), 'og:description'));
      if (text) return text;
    } catch {
      // try next agent
    }
  }
  return '';
}

async function fetchViaMicrolink(url, { social = false } = {}) {
  const res = await fetch(`https://api.microlink.io/?url=${encodeURIComponent(url)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data.status !== 'success') throw new Error('無法取得內容');

  if (social || isFacebookUrl(url)) {
    const text = cleanFacebookText(data.data?.description || '');
    if (text) return text;
  }

  const title = cleanTitle(data.data?.title || '');
  if (title) return title;

  const desc = (data.data?.description || '').trim();
  if (desc) return desc;

  throw new Error('無法取得內容');
}

async function fetchViaJina(url) {
  const res = await fetch(`https://r.jina.ai/${url}`, {
    headers: { Accept: 'text/plain' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const text = await res.text();
  const titleMatch = text.match(/^Title:\s*(.+)$/m);
  if (titleMatch) {
    const title = cleanTitle(titleMatch[1].trim());
    if (title) return title;
  }

  throw new Error('無法取得內容');
}

async function fetchWithFallbacks(url, { social = false } = {}) {
  const direct = await fetchDirect(url);
  if (direct) return direct;

  for (const fetcher of [
    () => fetchViaMicrolink(url, { social }),
    () => fetchViaJina(url),
  ]) {
    try {
      const text = await fetcher();
      if (text) return text;
    } catch {
      // try next source
    }
  }

  throw new Error('無法取得內容');
}

async function extractFacebookText(url) {
  const direct = await fetchFacebookDirect(url);
  if (direct) return direct;
  return fetchViaMicrolink(url, { social: true });
}

function pickText(html, url) {
  if (isChallengePage(html)) return '';

  const description = metaContent(html, 'og:description');
  const ogTitle = metaContent(html, 'og:title');
  const twitterTitle = metaContent(html, 'twitter:title');
  const docTitle = pageTitle(html);

  if (isSocialPost(url)) {
    if (ogTitle && /on Threads$/i.test(ogTitle) && description) return description;
    return description || ogTitle || twitterTitle;
  }

  const title = cleanTitle(ogTitle || twitterTitle || docTitle);
  return title || description;
}

async function fetchDirect(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
    },
    redirect: 'follow',
  });

  if (!res.ok) return '';
  return pickText(await res.text(), url).trim();
}

export async function extractText(url) {
  let text;
  if (isFacebookUrl(url)) {
    text = await extractFacebookText(url);
  } else {
    text = await fetchWithFallbacks(url, { social: isSocialPost(url) });
  }

  return sanitizeText(text);
}

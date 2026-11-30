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

function isLoginWall(html) {
  const sample = html.slice(0, 25000).toLowerCase();
  return (
    /log into facebook|login_form|name="pass"|login_button|you must log in/i.test(sample) ||
    /登入 facebook|登入以繼續|login to threads|log in to threads/i.test(sample)
  );
}

const ERROR_MESSAGES = {
  blocked: '網站阻擋伺服器讀取，請稍後再試',
  fbCloudBlocked: 'Facebook 暫時阻擋雲端讀取（有時會成功），請稍後再試',
  challenge: '網站有防護機制，伺服器無法讀取',
  login: '此內容需要登入才能查看',
  noText: '此貼文可能沒有文字（純圖片或影片）',
  rateLimit: '請求過於頻繁，請稍後再試',
  serviceFail: '擷取服務暫時無法處理此連結',
  http: (code) => `網站回應錯誤（HTTP ${code}）`,
  generic: '無法取得內容',
};

const ERROR_PRIORITY = [
  ERROR_MESSAGES.noText,
  ERROR_MESSAGES.login,
  ERROR_MESSAGES.fbCloudBlocked,
  ERROR_MESSAGES.rateLimit,
  ERROR_MESSAGES.challenge,
  ERROR_MESSAGES.blocked,
  ERROR_MESSAGES.serviceFail,
];

function isFacebookLoginWallPayload({ title = '', description = '', html = '' } = {}) {
  const sample = `${title}\n${description}\n${html}`.toLowerCase();
  return (
    /explore the things you love/i.test(sample) ||
    /log into facebook|login_form|name="pass"|login_button/i.test(sample) ||
    /登入 facebook|登入以繼續/i.test(sample)
  );
}

function pickBestError(errors) {
  for (const msg of ERROR_PRIORITY) {
    if (errors.includes(msg)) return msg;
  }
  return errors.find(Boolean) || ERROR_MESSAGES.generic;
}

function diagnoseHtml(html, url) {
  if (isChallengePage(html)) return ERROR_MESSAGES.challenge;
  if (isLoginWall(html)) return ERROR_MESSAGES.login;

  if (isSocialPost(url)) {
    const description = metaContent(html, 'og:description').trim();
    const ogTitle = metaContent(html, 'og:title').trim();
    if (!description && (!ogTitle || /on threads$/i.test(ogTitle))) {
      return ERROR_MESSAGES.noText;
    }
  }

  return ERROR_MESSAGES.generic;
}

function httpError(status) {
  if (status === 403) return ERROR_MESSAGES.blocked;
  if (status === 429) return ERROR_MESSAGES.rateLimit;
  return ERROR_MESSAGES.http(status);
}

const FB_AGENTS = [
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
];

async function fetchFacebookDirect(url) {
  let lastDiag = ERROR_MESSAGES.fbCloudBlocked;

  for (const ua of FB_AGENTS) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': ua, 'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8' },
        redirect: 'follow',
      });
      if (!res.ok) {
        lastDiag = httpError(res.status);
        continue;
      }

      const html = await res.text();
      if (isChallengePage(html)) {
        lastDiag = ERROR_MESSAGES.challenge;
        continue;
      }
      if (isLoginWall(html) || isFacebookLoginWallPayload({ html })) {
        lastDiag = ERROR_MESSAGES.fbCloudBlocked;
        continue;
      }

      const text = cleanFacebookText(metaContent(html, 'og:description'));
      if (text) return { text, error: null };

      lastDiag = diagnoseHtml(html, url);
      if (lastDiag === ERROR_MESSAGES.generic || lastDiag === ERROR_MESSAGES.login) {
        lastDiag = ERROR_MESSAGES.fbCloudBlocked;
      }
    } catch {
      // try next agent
    }
  }

  return { text: '', error: lastDiag };
}

async function fetchViaMicrolink(url, { social = false } = {}) {
  const res = await fetch(`https://api.microlink.io/?url=${encodeURIComponent(url)}`);
  if (res.status === 429) throw new Error(ERROR_MESSAGES.rateLimit);
  if (!res.ok) throw new Error(httpError(res.status));

  const data = await res.json();
  if (data.status !== 'success') throw new Error(ERROR_MESSAGES.serviceFail);

  const title = data.data?.title || '';
  const description = data.data?.description || '';

  if (isFacebookLoginWallPayload({ title, description })) {
    throw new Error(isFacebookUrl(url) ? ERROR_MESSAGES.fbCloudBlocked : ERROR_MESSAGES.login);
  }

  if (social || isFacebookUrl(url)) {
    const text = cleanFacebookText(description);
    if (text) return text;
    if (!description) throw new Error(ERROR_MESSAGES.noText);
  }

  const cleanedTitle = cleanTitle(title);
  if (cleanedTitle) return cleanedTitle;

  const desc = description.trim();
  if (desc) return desc;

  throw new Error(ERROR_MESSAGES.generic);
}

async function fetchViaJina(url) {
  const res = await fetch(`https://r.jina.ai/${url}`, {
    headers: { Accept: 'text/plain' },
  });
  if (res.status === 429) throw new Error(ERROR_MESSAGES.rateLimit);
  if (!res.ok) throw new Error(httpError(res.status));

  const text = await res.text();
  if (isLoginWall(text) || isFacebookLoginWallPayload({ html: text })) {
    throw new Error(isFacebookUrl(url) ? ERROR_MESSAGES.fbCloudBlocked : ERROR_MESSAGES.login);
  }

  const titleMatch = text.match(/^Title:\s*(.+)$/m);
  if (titleMatch) {
    const title = cleanTitle(titleMatch[1].trim());
    if (title) return title;
  }

  throw new Error(ERROR_MESSAGES.generic);
}

async function fetchWithFallbacks(url, { social = false } = {}) {
  const errors = [];

  try {
    const direct = await fetchDirect(url);
    if (direct) return direct;
  } catch (err) {
    errors.push(err.message);
  }

  for (const fetcher of [
    () => fetchViaMicrolink(url, { social }),
    () => fetchViaJina(url),
  ]) {
    try {
      const text = await fetcher();
      if (text) return text;
    } catch (err) {
      errors.push(err.message);
    }
  }

  throw new Error(pickBestError(errors));
}

async function extractFacebookText(url) {
  const errors = [];

  const direct = await fetchFacebookDirect(url);
  if (direct.text) return direct.text;
  if (direct.error) errors.push(direct.error);

  try {
    return await fetchViaMicrolink(url, { social: true });
  } catch (err) {
    errors.push(err.message);
  }

  try {
    return await fetchViaJina(url);
  } catch (err) {
    errors.push(err.message);
  }

  throw new Error(pickBestError(errors));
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

  const html = await res.text();

  if (!res.ok) {
    throw new Error(httpError(res.status));
  }

  const text = pickText(html, url).trim();
  if (text) return text;

  throw new Error(diagnoseHtml(html, url));
}

export async function extractText(url) {
  let text;
  if (isFacebookUrl(url)) {
    text = await extractFacebookText(url);
  } else {
    text = await fetchWithFallbacks(url, { social: isSocialPost(url) });
  }

  const result = sanitizeText(text);
  if (!result) throw new Error(ERROR_MESSAGES.generic);
  return result;
}

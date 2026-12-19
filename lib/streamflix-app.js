const express = require('express');
const path = require('path');
const dns = require('node:dns/promises');
const net = require('node:net');
const { Readable } = require('node:stream');

const PLAYLIST_CONTENT_TYPES = [
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl'
];

const BLOCKED_PORTS = new Set([
  '22', '23', '25', '53', '110', '135', '137', '138', '139', '143',
  '445', '3306', '3389', '5432', '6379', '27017'
]);

const PUBLIC_FILES = new Set([
  '/',
  '/index.html',
  '/player.html',
  '/about.html',
  '/download.html',
  '/404.html',
  '/manifest.webmanifest',
  '/sw.js',
  '/_routes.json',
  '/sitemap.xml',
  '/robots.txt',
  '/llms.txt',
  '/humans.txt'
]);

const PUBLIC_DIRS = ['css', 'js', 'assets', 'playlists'];
const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 12000;

function createStreamFlixApp(options = {}) {
  const app = express();
  const staticDir = path.resolve(options.staticDir || process.cwd());
  const timeoutMs = Number(options.timeoutMs || process.env.MAX_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  const allowedOrigins = parseAllowedOrigins(options.allowedOrigins || process.env.CORS_ORIGIN);

  app.disable('x-powered-by');
  if (options.trustProxy !== false) {
    app.set('trust proxy', 1);
  }

  app.use((req, res, next) => {
    const corsOrigin = resolveCorsOrigin(req.headers.origin, allowedOrigins);
    if (corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', corsOrigin);
      if (corsOrigin !== '*') {
        res.setHeader('Vary', 'Origin');
      }
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.options('*', (_req, res) => {
    res.sendStatus(204);
  });

  app.get('/api/relay/health', (_req, res) => {
    res.json({ ok: true, service: 'stream-relay' });
  });

  // Always returns HTTP 200 for upstream probe outcomes so browser consoles stay clean.
  app.get('/api/relay/probe', async (req, res) => {
    const rawTarget = req.query.url;
    if (!rawTarget || typeof rawTarget !== 'string') {
      return res.status(400).json({ error: 'Missing query param: url' });
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error('Probe timeout')), 6000);
    try {
      const targetUrl = await validateRelayTarget(rawTarget);
      const headers = buildUpstreamHeaders(req, targetUrl);
      let result = await fetchWithValidatedRedirects(targetUrl, {
        method: 'HEAD',
        headers,
        signal: controller.signal
      });
      if (result.response.status === 405 || result.response.status === 501) {
        result = await fetchWithValidatedRedirects(targetUrl, {
          method: 'GET',
          headers: { ...headers, range: 'bytes=0-0' },
          signal: controller.signal
        });
      }
      if (result.response.body) {
        result.response.body.cancel().catch(() => {});
      }
      const status = result.response.status;
      return res.json({ ok: true, live: status >= 200 && status < 400, status });
    } catch (error) {
      if (error && (error.statusCode === 400 || error.statusCode === 403)) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      return res.json({ ok: true, live: false, status: 0 });
    } finally {
      clearTimeout(timeoutId);
    }
  });

  const handleRelay = async (req, res) => {
    const rawTarget = req.query.url;
    if (!rawTarget || typeof rawTarget !== 'string') {
      return res.status(400).json({ error: 'Missing query param: url' });
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error('Upstream timeout')), timeoutMs);

    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort(new Error('Client closed connection'));
      }
    });

    try {
      const targetUrl = await validateRelayTarget(rawTarget);
      const requestHeaders = buildUpstreamHeaders(req, targetUrl);
      const { response: upstreamResponse, finalUrl } = await fetchWithValidatedRedirects(
        targetUrl,
        {
          method: req.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: requestHeaders,
          signal: controller.signal
        }
      );

      if (!upstreamResponse.ok) {
        return res.status(upstreamResponse.status).json({
          error: `Upstream error: ${upstreamResponse.status}`
        });
      }

      const contentType = upstreamResponse.headers.get('content-type') || '';
      const isPlaylist = isPlaylistResponse(finalUrl.pathname, contentType);

      res.setHeader('Cache-Control', 'no-store, max-age=0');

      if (req.method === 'HEAD') {
        if (contentType) res.setHeader('Content-Type', contentType);
        const acceptRanges = upstreamResponse.headers.get('accept-ranges');
        if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
        const contentLength = upstreamResponse.headers.get('content-length');
        if (contentLength && !upstreamResponse.headers.get('content-encoding')) {
          res.setHeader('Content-Length', contentLength);
        }
        return res.status(upstreamResponse.status).end();
      }

      if (isPlaylist) {
        const playlistText = await upstreamResponse.text();
        const rewritten = rewritePlaylist(playlistText, finalUrl, req);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        return res.status(200).send(rewritten);
      }

      if (contentType) {
        res.setHeader('Content-Type', contentType);
      }
      if (!upstreamResponse.headers.get('content-encoding')) {
        const contentLength = upstreamResponse.headers.get('content-length');
        if (contentLength) {
          res.setHeader('Content-Length', contentLength);
        }
      }
      const acceptRanges = upstreamResponse.headers.get('accept-ranges');
      if (acceptRanges) {
        res.setHeader('Accept-Ranges', acceptRanges);
      }
      const contentRange = upstreamResponse.headers.get('content-range');
      if (contentRange) {
        res.setHeader('Content-Range', contentRange);
      }

      if (!upstreamResponse.body) {
        return res.status(upstreamResponse.status).end();
      }

      const upstreamStream = Readable.fromWeb(upstreamResponse.body);
      upstreamStream.on('error', (streamError) => {
        if (!res.headersSent) {
          res.status(502).json({ error: 'Upstream stream error', detail: streamError.message });
        } else {
          res.destroy(streamError);
        }
      });

      res.on('close', () => {
        if (!res.writableEnded) {
          upstreamStream.destroy();
        }
      });

      res.status(upstreamResponse.status);
      return upstreamStream.pipe(res);
    } catch (error) {
      if (error && error.statusCode) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      return res.status(502).json({
        error: 'Failed to fetch upstream stream',
        detail: error && error.message ? error.message : String(error)
      });
    } finally {
      clearTimeout(timeoutId);
    }
  };

  app.get('/api/relay', handleRelay);
  app.head('/api/relay', handleRelay);

  // Serve only explicit public directories — never expose server.js, package.json, lib/, desktop/, worker/, etc.
  for (const dir of PUBLIC_DIRS) {
    app.use(`/${dir}`, express.static(path.join(staticDir, dir), { dotfiles: 'ignore' }));
  }

  // Serve explicit root-level public HTML/PWA files
  app.get('*', (req, res) => {
    const cleanPath = req.path;
    if (PUBLIC_FILES.has(cleanPath)) {
      const targetFile = cleanPath === '/' ? 'index.html' : cleanPath.slice(1);
      return res.sendFile(path.join(staticDir, targetFile));
    }

    // Extensionless HTML route support (e.g. /player -> /player.html)
    const htmlCandidate = `${cleanPath}.html`;
    if (PUBLIC_FILES.has(htmlCandidate)) {
      return res.sendFile(path.join(staticDir, htmlCandidate.slice(1)));
    }

    return res.status(404).sendFile(path.join(staticDir, '404.html'));
  });

  return app;
}

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parseAllowedOrigins(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return list.length > 0 ? list : null;
}

function resolveCorsOrigin(requestOrigin, allowedOrigins) {
  if (!allowedOrigins || allowedOrigins.includes('*')) return '*';
  if (requestOrigin && allowedOrigins.includes(requestOrigin)) return requestOrigin;
  return null;
}

function buildUpstreamHeaders(req, targetUrl) {
  const headers = {
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
    'accept': '*/*',
    'accept-language': 'en-US,en;q=0.9',
    'origin': targetUrl.origin,
    'referer': `${targetUrl.origin}/`
  };
  const range = req.headers.range;
  if (range && typeof range === 'string') {
    headers.range = range;
  }
  return headers;
}

async function fetchWithValidatedRedirects(initialUrl, init) {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(currentUrl.toString(), {
      ...init,
      redirect: 'manual'
    });

    const isRedirect = [301, 302, 303, 307, 308].includes(response.status);
    if (!isRedirect) {
      return { response, finalUrl: currentUrl };
    }

    const location = response.headers.get('location');
    if (!location) {
      return { response, finalUrl: currentUrl };
    }

    if (response.body) {
      response.body.cancel().catch(() => {});
    }

    const nextUrl = new URL(location, currentUrl);
    currentUrl = await validateRelayTarget(nextUrl.toString());
  }

  throw httpError(502, 'Too many redirects from upstream');
}

async function validateRelayTarget(rawUrl) {
  let targetUrl;
  try {
    targetUrl = new URL(rawUrl);
  } catch {
    throw httpError(400, 'Invalid target url');
  }

  if (!['http:', 'https:'].includes(targetUrl.protocol)) {
    throw httpError(400, 'Only http/https urls are supported');
  }

  if (targetUrl.username || targetUrl.password) {
    throw httpError(403, 'URLs with embedded credentials are not allowed');
  }

  if (targetUrl.port && BLOCKED_PORTS.has(targetUrl.port)) {
    throw httpError(403, 'Port is blocked by relay policy');
  }

  if (isBlockedHost(targetUrl.hostname)) {
    throw httpError(403, 'Host is blocked by relay policy');
  }

  const normalizedHost = stripIpv6Brackets(targetUrl.hostname);
  if (net.isIP(normalizedHost) === 0) {
    let records;
    try {
      records = await dns.lookup(normalizedHost, { all: true, verbatim: true });
    } catch {
      throw httpError(502, 'Failed to resolve upstream host');
    }
    for (const record of records) {
      if (isBlockedIp(record.address)) {
        throw httpError(403, 'Host resolves to a blocked IP address');
      }
    }
  }

  return targetUrl;
}

function stripIpv6Brackets(hostname = '') {
  return hostname.toLowerCase().trim().replace(/^\[|\]$/g, '');
}

function isBlockedHost(hostname = '') {
  const host = stripIpv6Brackets(hostname);
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }

  if (isBlockedIp(host)) {
    return true;
  }

  // Catch numeric/hex/octal/shortened IPv4 representations (e.g., 2130706433, 0x7f000001, 127.1)
  const parsedInt = parseLegacyIpv4(host);
  if (parsedInt !== null && isBlockedIpv4Int(parsedInt)) {
    return true;
  }

  return false;
}

function isBlockedIp(ip = '') {
  const clean = stripIpv6Brackets(ip).split('%')[0];
  const version = net.isIP(clean);

  if (version === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const val = ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
    return isBlockedIpv4Int(val);
  }

  if (version === 6) {
    if (clean === '::' || clean === '::1') return true;
    // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    const mappedDotted = clean.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mappedDotted) return isBlockedIp(mappedDotted[1]);
    const mappedHex = clean.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      const val = (((hi >>> 8) & 0xff) << 24 >>> 0) + ((hi & 0xff) << 16) + (((lo >>> 8) & 0xff) << 8) + (lo & 0xff);
      return isBlockedIpv4Int(val);
    }
    const firstHextet = parseInt(clean.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 (unique local)
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)
  }

  return false;
}

function isBlockedIpv4Int(val) {
  const a = (val >>> 24) & 0xff;
  const b = (val >>> 16) & 0xff;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function parseLegacyIpv4(host) {
  if (!/^[0-9a-fx.]+$/i.test(host)) return null;
  const parts = host.split('.');
  if (parts.length > 4 || parts.length === 0) return null;
  const nums = parts.map((p) => {
    if (/^0x[0-9a-f]+$/i.test(p)) return parseInt(p, 16);
    if (/^0[0-7]+$/.test(p)) return parseInt(p, 8);
    if (/^\d+$/.test(p)) return parseInt(p, 10);
    return NaN;
  });
  if (nums.some((n) => Number.isNaN(n) || n < 0)) return null;
  if (nums.length === 1 && nums[0] <= 0xffffffff) return nums[0] >>> 0;
  if (nums.length === 2 && nums[0] <= 255 && nums[1] <= 0xffffff) return ((nums[0] << 24) >>> 0) + nums[1];
  if (nums.length === 3 && nums[0] <= 255 && nums[1] <= 255 && nums[2] <= 0xffff) return ((nums[0] << 24) >>> 0) + (nums[1] << 16) + nums[2];
  if (nums.length === 4 && nums.every((n) => n <= 255)) return ((nums[0] << 24) >>> 0) + (nums[1] << 16) + (nums[2] << 8) + nums[3];
  return null;
}

function isPlaylistResponse(pathname = '', contentType = '') {
  const lowerPath = pathname.toLowerCase();
  const lowerType = contentType.toLowerCase();
  if (lowerPath.endsWith('.m3u8') || lowerPath.endsWith('.m3u')) {
    return true;
  }
  return PLAYLIST_CONTENT_TYPES.some((type) => lowerType.includes(type));
}

function rewritePlaylist(text, baseUrl, req) {
  const relayBase = `${req.protocol}://${req.get('host')}/api/relay?url=`;
  return text
    .split('\n')
    .map((line) => rewriteLine(line, baseUrl, relayBase))
    .join('\n');
}

function rewriteLine(line, baseUrl, relayBase) {
  const trimmed = line.trim();
  if (!trimmed) {
    return line;
  }

  if (trimmed.startsWith('#')) {
    return line.replace(/URI="([^"]+)"/g, (_match, uriValue) => {
      const absolute = toAbsoluteUrl(uriValue, baseUrl);
      if (!absolute) return `URI="${uriValue}"`;
      return `URI="${relayBase}${encodeURIComponent(absolute)}"`;
    });
  }

  const absolute = toAbsoluteUrl(trimmed, baseUrl);
  if (!absolute) {
    return line;
  }
  return `${relayBase}${encodeURIComponent(absolute)}`;
}

function toAbsoluteUrl(maybeRelative, baseUrl) {
  try {
    const normalized = maybeRelative.trim();
    if (!normalized || normalized.startsWith('data:')) {
      return null;
    }
    const resolved = new URL(normalized, baseUrl);
    if (!['http:', 'https:'].includes(resolved.protocol)) {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

module.exports = {
  createStreamFlixApp,
  isBlockedHost,
  isBlockedIp,
  isPlaylistResponse,
  rewritePlaylist
};

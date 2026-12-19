const BLOCKED_PORTS = new Set([
  '22', '23', '25', '53', '110', '135', '137', '138', '139', '143',
  '445', '3306', '3389', '5432', '6379', '27017'
]);
const MAX_REDIRECTS = 5;

export default {
  async fetch(request, env) {
    const reqUrl = new URL(request.url);
    const requestOrigin = request.headers.get('origin');
    const cors = corsHeaders(requestOrigin, env.ALLOWED_ORIGINS);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ error: 'Method not allowed' }, 405, cors);
    }

    if (reqUrl.pathname === '/health') {
      return json({ ok: true, service: 'streamflix-relay' }, 200, cors);
    }

    if (reqUrl.pathname === '/probe') {
      const probeTargetRaw = reqUrl.searchParams.get('url');
      if (!probeTargetRaw) {
        return json({ error: 'Missing query param: url' }, 400, cors);
      }
      let probeUrl;
      try {
        probeUrl = validateTargetUrl(probeTargetRaw);
      } catch (err) {
        return json({ error: err.message }, err.status || 400, cors);
      }
      const probeController = new AbortController();
      const probeTimeout = setTimeout(() => probeController.abort('timeout'), 6000);
      try {
        let probeRes = await fetchWithRedirects(probeUrl, 'HEAD', probeController.signal, null, true);
        if (probeRes.response.status === 401 || probeRes.response.status === 403) {
          probeRes = await fetchWithRedirects(probeUrl, 'HEAD', probeController.signal, null, false);
        }
        if (probeRes.response.status === 405 || probeRes.response.status === 501) {
          probeRes = await fetchWithRedirects(probeUrl, 'GET', probeController.signal, 'bytes=0-0', false);
        }
        if (probeRes.response.body) {
          probeRes.response.body.cancel().catch(() => {});
        }
        const status = probeRes.response.status;
        return json({ ok: true, live: status >= 200 && status < 400, status }, 200, cors);
      } catch {
        return json({ ok: true, live: false, status: 0 }, 200, cors);
      } finally {
        clearTimeout(probeTimeout);
      }
    }

    const rawTarget = reqUrl.searchParams.get('url');
    if (!rawTarget) {
      return json({ error: 'Missing query param: url' }, 400, cors);
    }

    let upstreamUrl;
    try {
      upstreamUrl = validateTargetUrl(rawTarget);
    } catch (err) {
      return json({ error: err.message }, err.status || 400, cors);
    }

    const timeoutMs = Number(env.MAX_TIMEOUT_MS || '12000');
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort('timeout'), timeoutMs);

    try {
      const range = request.headers.get('range');
      const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
      let result = await fetchWithRedirects(upstreamUrl, method, controller.signal, range, true);

      // Some origins reject strict origin/referer headers. Retry once with relaxed headers.
      if ((result.response.status === 401 || result.response.status === 403) && !range && method === 'GET') {
        result = await fetchWithRedirects(upstreamUrl, method, controller.signal, range, false);
      }

      const { response: upstreamRes, finalUrl } = result;
      const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
      const isPlaylist = isPlaylistResponse(finalUrl.pathname, contentType);

      if (method === 'HEAD') {
        const headHeaders = {
          'cache-control': 'no-store, max-age=0',
          'x-relay-upstream-status': String(upstreamRes.status)
        };
        const passType = upstreamRes.headers.get('content-type');
        if (passType) headHeaders['content-type'] = passType;
        const passRanges = upstreamRes.headers.get('accept-ranges');
        if (passRanges) headHeaders['accept-ranges'] = passRanges;
        if (!upstreamRes.headers.get('content-encoding')) {
          const passLen = upstreamRes.headers.get('content-length');
          if (passLen) headHeaders['content-length'] = passLen;
        }
        return new Response(null, {
          status: upstreamRes.status,
          headers: mergeHeaders(cors, headHeaders)
        });
      }

      if (!upstreamRes.ok) {
        return json(
          { error: `Upstream error: ${upstreamRes.status}` },
          upstreamRes.status,
          cors
        );
      }

      if (isPlaylist) {
        const sourceText = await upstreamRes.text();
        const rewritten = rewritePlaylist(sourceText, finalUrl, reqUrl.origin);
        return new Response(rewritten, {
          status: upstreamRes.status,
          headers: mergeHeaders(cors, {
            'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'cache-control': 'no-store, max-age=0',
            'x-relay-upstream-status': String(upstreamRes.status)
          })
        });
      }

      const passthroughHeaders = {
        'cache-control': 'no-store, max-age=0',
        'x-relay-upstream-status': String(upstreamRes.status)
      };
      const passContentType = upstreamRes.headers.get('content-type');
      if (passContentType) passthroughHeaders['content-type'] = passContentType;
      if (!upstreamRes.headers.get('content-encoding')) {
        const passLength = upstreamRes.headers.get('content-length');
        if (passLength) passthroughHeaders['content-length'] = passLength;
      }
      const passRanges = upstreamRes.headers.get('accept-ranges');
      if (passRanges) passthroughHeaders['accept-ranges'] = passRanges;
      const passRange = upstreamRes.headers.get('content-range');
      if (passRange) passthroughHeaders['content-range'] = passRange;

      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        headers: mergeHeaders(cors, passthroughHeaders)
      });
    } catch (error) {
      if (error && error.status) {
        return json({ error: error.message }, error.status, cors);
      }
      const detail = error && error.message ? error.message : String(error);
      return json({ error: 'Failed to fetch upstream stream', detail }, 502, cors);
    } finally {
      clearTimeout(timeoutId);
    }
  }
};

function validateTargetUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw Object.assign(new Error('Invalid target url'), { status: 400 });
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw Object.assign(new Error('Only http/https urls are supported'), { status: 400 });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error('URLs with embedded credentials are blocked'), { status: 403 });
  }
  if (isBlockedHost(parsed.hostname)) {
    throw Object.assign(new Error('Blocked host'), { status: 403 });
  }
  if (isBlockedPort(parsed.port)) {
    throw Object.assign(new Error('Blocked port'), { status: 403 });
  }
  return parsed;
}

async function fetchWithRedirects(initialUrl, method, signal, range, strictMode) {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetchUpstream(currentUrl, method, signal, range, strictMode);
    const isRedirect = [301, 302, 303, 307, 308].includes(response.status);
    if (!isRedirect) {
      return { response, finalUrl: currentUrl };
    }

    const location = response.headers.get('location');
    if (!location) {
      return { response, finalUrl: currentUrl };
    }

    const nextUrl = new URL(location, currentUrl);
    currentUrl = validateTargetUrl(nextUrl.toString());
  }

  throw Object.assign(new Error('Too many redirects from upstream'), { status: 502 });
}

function isPlaylistResponse(pathname = '', contentType = '') {
  const lowerPath = pathname.toLowerCase();
  if (lowerPath.endsWith('.m3u8') || lowerPath.endsWith('.m3u')) {
    return true;
  }
  return (
    contentType.includes('application/vnd.apple.mpegurl') ||
    contentType.includes('application/x-mpegurl') ||
    contentType.includes('audio/mpegurl') ||
    contentType.includes('audio/x-mpegurl')
  );
}

async function fetchUpstream(upstreamUrl, method, signal, range, strictMode) {
  const headers = new Headers({
    'accept': '*/*',
    'accept-language': 'en-US,en;q=0.9',
    'cache-control': 'no-cache',
    'pragma': 'no-cache',
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
  });
  if (range) {
    headers.set('range', range);
  }
  if (strictMode) {
    headers.set('origin', upstreamUrl.origin);
    headers.set('referer', `${upstreamUrl.origin}/`);
  }

  return fetch(upstreamUrl.toString(), {
    method,
    headers,
    redirect: 'manual',
    signal
  });
}

function rewritePlaylist(text, baseUrl, relayOrigin) {
  const relayBase = `${relayOrigin}/?url=`;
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

function toAbsoluteUrl(value, baseUrl) {
  try {
    const normalized = (value || '').trim();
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

function isBlockedPort(port) {
  return Boolean(port && BLOCKED_PORTS.has(port));
}

function stripBrackets(hostname = '') {
  return hostname.toLowerCase().trim().replace(/^\[|\]$/g, '');
}

function isBlockedHost(hostname) {
  const host = stripBrackets(hostname);
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === '::' ||
    host === '::1'
  ) {
    return true;
  }

  // IPv4-mapped IPv6
  const mappedDotted = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mappedDotted) return isBlockedIpv4String(mappedDotted[1]);
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const val = (((hi >>> 8) & 0xff) << 24 >>> 0) + ((hi & 0xff) << 16) + (((lo >>> 8) & 0xff) << 8) + (lo & 0xff);
    return isBlockedIpv4Int(val);
  }

  // IPv6 private/link-local/multicast
  if (host.includes(':')) {
    const firstHextet = parseInt(host.split(':')[0] || '0', 16);
    if (!Number.isNaN(firstHextet)) {
      if ((firstHextet & 0xfe00) === 0xfc00) return true;
      if ((firstHextet & 0xffc0) === 0xfe80) return true;
      if ((firstHextet & 0xff00) === 0xff00) return true;
    }
    return false;
  }

  return isBlockedIpv4String(host);
}

function isBlockedIpv4String(host) {
  const parsed = parseLegacyIpv4(host);
  return parsed !== null && isBlockedIpv4Int(parsed);
}

function isBlockedIpv4Int(val) {
  const a = (val >>> 24) & 0xff;
  const b = (val >>> 16) & 0xff;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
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

function corsHeaders(requestOrigin, allowedOriginsRaw) {
  const headers = {
    'access-control-allow-methods': 'GET,HEAD,OPTIONS',
    'access-control-allow-headers': 'Content-Type,Range',
    'x-content-type-options': 'nosniff'
  };
  if (!allowedOriginsRaw) {
    headers['access-control-allow-origin'] = '*';
    return headers;
  }
  const allowed = allowedOriginsRaw.split(',').map((s) => s.trim()).filter(Boolean);
  if (allowed.includes('*')) {
    headers['access-control-allow-origin'] = '*';
  } else if (requestOrigin && allowed.includes(requestOrigin)) {
    headers['access-control-allow-origin'] = requestOrigin;
    headers['vary'] = 'Origin';
  }
  return headers;
}

function mergeHeaders(base = {}, extra = {}) {
  const out = new Headers(base);
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null) {
      out.set(key, String(value));
    }
  }
  return out;
}

function json(payload, status = 200, baseCors = { 'access-control-allow-origin': '*' }) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: mergeHeaders(baseCors, { 'content-type': 'application/json; charset=utf-8' })
  });
}

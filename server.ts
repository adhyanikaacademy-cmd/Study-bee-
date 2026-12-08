import 'dotenv/config';
import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { Readable } from 'stream';

const DEFAULT_UPSTREAM_BASE =
  'https://ais-pre-typsois2mvs2souezxyogn-49225910278.asia-east1.run.app/api/spidy-partner/v1';
const DEFAULT_PARTNER_KEY = 'spidy_pk_live_9f4e2a8c7b1d6e3f5a0c9b8d7e6f1a2c';

const SERVER_UPSTREAM_BASE = (process.env.SPIDY_API_BASE_URL || DEFAULT_UPSTREAM_BASE).replace(
  /\/+$/,
  ''
);
const SERVER_PARTNER_KEY = (process.env.SPIDY_PARTNER_KEY || DEFAULT_PARTNER_KEY).trim();

interface OriginCookieJar {
  cookies: Map<string, string>;
  lastHandshakeAt: number;
  inFlightHandshake: Promise<void> | null;
  webShieldTicket: string;
  webShieldTicketExp: number;
  deviceId: string;
  timeOffsetMs: number;
  lastAuthHeader: string;
}

const originJars = new Map<string, OriginCookieJar>();
const revokedTokens = new Set<string>();
const usedNonces = new Map<string, number>();

const SESSION_SECRET = process.env.SESSION_SECRET
  ? crypto.createHash('sha256').update(process.env.SESSION_SECRET).digest()
  : crypto
      .createHmac('sha256', SERVER_PARTNER_KEY)
      .update(`${SERVER_UPSTREAM_BASE}:sb_session_v1`)
      .digest();

const GUARD_SECRET = crypto.createHmac('sha256', SESSION_SECRET).update('sb_guard_v1').digest();
const MEDIA_SECRET = crypto.createHmac('sha256', SESSION_SECRET).update('sb_media_v1').digest();

const MAX_CACHE_ENTRIES = 5_000;
const MAX_IMAGE_CACHE_ENTRIES = 450;
const MAX_NONCE_ENTRIES = 100_000;
const MAX_RATE_BUCKETS = 50_000;
const MAX_REVOKED_TOKENS = 20_000;

// Prevent unhandled stream/socket rejections from ever crashing the Node process
process.on('uncaughtException', (err) => {
  console.error('[Server Guard] Caught exception:', err?.message || err);
});
process.on('unhandledRejection', (reason: any) => {
  console.error('[Server Guard] Unhandled rejection:', reason?.message || reason);
});

interface CachedResponseEntry {
  body: string;
  contentType: string;
  exp: number;
}
interface CachedImageBinary {
  buf: Buffer;
  contentType: string;
  exp: number;
}
const serverResponseCache = new Map<string, CachedResponseEntry>();
const inFlightCacheRequests = new Map<string, Promise<CachedResponseEntry | null>>();
const imageBinaryCache = new Map<string, CachedImageBinary>();
const inFlightImageFetches = new Map<string, Promise<CachedImageBinary | null>>();
const batchIdToUpstreamImgSub = new Map<string, string>();
let publicBatchesCache: { payload: any; exp: number } | null = null;
let inFlightBatchesCatalog: Promise<any> | null = null;

function setBoundedCache(key: string, entry: CachedResponseEntry) {
  if (serverResponseCache.size >= MAX_CACHE_ENTRIES && !serverResponseCache.has(key)) {
    const oldestKey = serverResponseCache.keys().next().value;
    if (oldestKey !== undefined) serverResponseCache.delete(oldestKey);
  }
  serverResponseCache.set(key, entry);
}

function setBoundedImageCache(key: string, entry: CachedImageBinary) {
  if (imageBinaryCache.size >= MAX_IMAGE_CACHE_ENTRIES && !imageBinaryCache.has(key)) {
    const oldestKey = imageBinaryCache.keys().next().value;
    if (oldestKey !== undefined) imageBinaryCache.delete(oldestKey);
  }
  imageBinaryCache.set(key, entry);
}

// Periodic cleanup of expired anti-replay nonces & server response cache
setInterval(() => {
  const now = Date.now();
  for (const [k, exp] of usedNonces.entries()) {
    if (exp <= now) usedNonces.delete(k);
  }
  if (usedNonces.size > MAX_NONCE_ENTRIES) {
    let toRemove = usedNonces.size - MAX_NONCE_ENTRIES;
    for (const k of usedNonces.keys()) {
      usedNonces.delete(k);
      if (--toRemove <= 0) break;
    }
  }
  for (const [k, entry] of serverResponseCache.entries()) {
    if (entry.exp <= now) serverResponseCache.delete(k);
  }
  if (revokedTokens.size > MAX_REVOKED_TOKENS) {
    revokedTokens.clear();
  }
}, 30_000).unref();

interface RateBucket {
  count: number;
  resetAt: number;
}
const rateBuckets = new Map<string, RateBucket>();

setInterval(() => {
  const now = Date.now();
  for (const [k, bucket] of rateBuckets.entries()) {
    if (bucket.resetAt <= now) rateBuckets.delete(k);
  }
}, 30_000).unref();

function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (rateBuckets.size >= MAX_RATE_BUCKETS && !rateBuckets.has(key)) {
      const oldestKey = rateBuckets.keys().next().value;
      if (oldestKey !== undefined) rateBuckets.delete(oldestKey);
    }
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxRequests) {
    return false;
  }
  bucket.count += 1;
  return true;
}

function getClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function getEffectiveHost(req: Request): string {
  const xfh = req.headers['x-forwarded-host'];
  const raw =
    typeof xfh === 'string' && xfh.trim()
      ? xfh.split(',')[0].trim()
      : typeof req.headers['host'] === 'string'
      ? req.headers['host'].trim()
      : '';
  const lower = raw.toLowerCase();
  if (!lower || !/^[a-z0-9.-]+(:\d{1,5})?$/.test(lower)) {
    return '';
  }
  return lower;
}

function stripDefaultPort(host: string): string {
  return host.replace(/:(80|443)$/, '');
}

function getUserAgentHash(req: Request): string {
  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
  return crypto.createHash('sha256').update(ua).digest('hex').slice(0, 16);
}

function getAllowedHostSet(): Set<string> | null {
  const set = new Set<string>();
  const addHostWithTwins = (rawHost: string) => {
    const clean = stripDefaultPort(rawHost.trim().toLowerCase());
    if (!clean) return;
    set.add(clean);
    if (clean.startsWith('ais-dev-')) {
      set.add(`ais-pre-${clean.slice('ais-dev-'.length)}`);
    } else if (clean.startsWith('ais-pre-')) {
      set.add(`ais-dev-${clean.slice('ais-pre-'.length)}`);
    }
  };

  const envAllowed = (process.env.ALLOWED_HOSTS || '').trim();
  if (envAllowed) {
    for (const part of envAllowed.split(',')) {
      if (part.trim()) addHostWithTwins(part);
    }
  }

  const appUrl = (process.env.APP_URL || '').trim();
  if (appUrl && appUrl !== 'MY_APP_URL') {
    try {
      const parsed = new URL(appUrl);
      addHostWithTwins(parsed.host);
    } catch {
      // Ignore invalid APP_URL
    }
  }

  return set.size > 0 ? set : null;
}

function isRequestHttps(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers['cookie'];
  const out: Record<string, string> = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      const name = part.slice(0, eq).trim();
      const val = part.slice(eq + 1).trim();
      if (name) {
        try {
          out[name] = decodeURIComponent(val);
        } catch {
          out[name] = val;
        }
      }
    }
  }
  return out;
}

function setSecurityCookie(req: Request, res: Response, name: string, value: string, maxAgeSec: number) {
  const isHttps = isRequestHttps(req);
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  const existing = res.getHeader('Set-Cookie');
  const cookieStr = attrs.join('; ');
  if (!existing) {
    res.setHeader('Set-Cookie', [cookieStr]);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieStr]);
  }
}

function clearSecurityCookie(req: Request, res: Response, name: string) {
  setSecurityCookie(req, res, name, '', 0);
}

const CLI_UA_REGEX =
  /^(curl|wget|python-requests|python-urllib|httpie|postmanruntime|insomnia|scrapy|axios|got|undici|node-fetch|libwww-perl|go-http-client)\b/i;

function isAssetStreamOrPdfPath(reqPath: string): boolean {
  return (
    reqPath.startsWith('/api/v1/img/') ||
    reqPath.startsWith('/api/v1/pdf/') ||
    reqPath.startsWith('/api/v1/video/') ||
    reqPath.startsWith('/api/v1/chunk/') ||
    reqPath.startsWith('/api/v1/key/') ||
    reqPath.startsWith('/api/media/')
  );
}

function verifySameOriginAndAntiProxy(
  req: Request,
  res: Response
): { ok: true; host: string; uaHash: string } | { ok: false } {
  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].trim() : '';
  if (!ua || CLI_UA_REGEX.test(ua)) {
    res.status(403).json({ success: false, error: 'ACCESS_DENIED', message: 'Automated clients are not permitted.' });
    return { ok: false };
  }

  const host = getEffectiveHost(req);
  if (!host) {
    res.status(403).json({ success: false, error: 'INVALID_HOST', message: 'Invalid request host.' });
    return { ok: false };
  }

  const hostNoPort = stripDefaultPort(host);
  const allowedHosts = getAllowedHostSet();
  if (allowedHosts) {
    const isLocalHost =
      process.env.NODE_ENV !== 'production' &&
      (hostNoPort.startsWith('localhost:') ||
        hostNoPort === 'localhost' ||
        hostNoPort.startsWith('127.0.0.1:') ||
        hostNoPort === '127.0.0.1');
    if (!isLocalHost && !allowedHosts.has(hostNoPort) && !allowedHosts.has(hostNoPort.split(':')[0])) {
      res.status(403).json({
        success: false,
        error: 'HOST_NOT_ALLOWED',
        message: 'Unauthorized proxy or host domain.',
      });
      return { ok: false };
    }
  }

  const isSignedMediaOrImageAsset =
    (req.method === 'GET' || req.method === 'HEAD') &&
    isAssetStreamOrPdfPath(req.path) &&
    (req.path.startsWith('/api/v1/img/') ||
      req.path.startsWith('/api/media/img/') ||
      typeof req.query.mt === 'string');

  const originHeader =
    typeof req.headers['origin'] === 'string' ? req.headers['origin'].trim() : '';
  let hasVerifiedOriginOrReferer = false;

  if (originHeader && originHeader !== 'null') {
    try {
      const originHost = stripDefaultPort(new URL(originHeader).host.toLowerCase());
      if (originHost !== hostNoPort) {
        res.status(403).json({
          success: false,
          error: 'ORIGIN_MISMATCH',
          message: 'Origin mismatch blocked.',
        });
        return { ok: false };
      }
      hasVerifiedOriginOrReferer = true;
    } catch {
      res.status(403).json({ success: false, error: 'ORIGIN_INVALID', message: 'Invalid origin.' });
      return { ok: false };
    }
  }

  const secFetchSite =
    typeof req.headers['sec-fetch-site'] === 'string'
      ? req.headers['sec-fetch-site'].toLowerCase().trim()
      : '';
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    res.status(403).json({
      success: false,
      error: 'CROSS_SITE_BLOCKED',
      message: 'Cross-site access is blocked.',
    });
    return { ok: false };
  }

  const refererHeader =
    typeof req.headers['referer'] === 'string' ? req.headers['referer'].trim() : '';
  if (refererHeader) {
    try {
      const normalizedReferer = refererHeader.toLowerCase().startsWith('blob:')
        ? refererHeader.slice(5)
        : refererHeader;
      const refHost = stripDefaultPort(new URL(normalizedReferer).host.toLowerCase());
      if (refHost !== hostNoPort) {
        res.status(403).json({
          success: false,
          error: 'REFERER_MISMATCH',
          message: 'External domain hotlinking and proxy access is blocked.',
        });
        return { ok: false };
      }
      hasVerifiedOriginOrReferer = true;
    } catch {
      res.status(403).json({ success: false, error: 'REFERER_INVALID', message: 'Invalid referer.' });
      return { ok: false };
    }
  }

  if (isSignedMediaOrImageAsset) {
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    return { ok: true, host: hostNoPort, uaHash: getUserAgentHash(req) };
  }

  if (!hasVerifiedOriginOrReferer && secFetchSite !== 'same-origin') {
    res.status(403).json({
      success: false,
      error: 'DIRECT_API_BLOCKED',
      message: 'Direct external API access is blocked.',
    });
    return { ok: false };
  }

  return { ok: true, host: hostNoPort, uaHash: getUserAgentHash(req) };
}

function deriveGuardClientKey(jti: string, host: string, uaHash: string, exp: number): string {
  return crypto
    .createHmac('sha256', GUARD_SECRET)
    .update(`${jti}:${host}:${uaHash}:${exp}`)
    .digest('hex');
}

function mintGuardTicket(host: string, uaHash: string): { ticket: string; clientKey: string; exp: number } {
  const jti = crypto.randomBytes(12).toString('hex');
  const exp = Date.now() + 20 * 60 * 1000;
  const payloadB64 = Buffer.from(JSON.stringify({ jti, h: host, u: uaHash, exp }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', GUARD_SECRET).update(payloadB64).digest('base64url');
  const ticket = `sbg1.${payloadB64}.${sig}`;
  const clientKey = deriveGuardClientKey(jti, host, uaHash, exp);
  return { ticket, clientKey, exp };
}

function verifyGuardTicket(
  ticket: string,
  host: string,
  uaHash: string
): { jti: string; exp: number; clientKey: string } | null {
  if (!ticket || !ticket.startsWith('sbg1.')) return null;
  const parts = ticket.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', GUARD_SECRET).update(payloadB64).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (
      !parsed ||
      typeof parsed.jti !== 'string' ||
      typeof parsed.h !== 'string' ||
      typeof parsed.u !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() > parsed.exp || parsed.h !== host || parsed.u !== uaHash) {
      return null;
    }
    return {
      jti: parsed.jti,
      exp: parsed.exp,
      clientKey: deriveGuardClientKey(parsed.jti, parsed.h, parsed.u, parsed.exp),
    };
  } catch {
    return null;
  }
}

function verifySignedApiProof(req: Request, res: Response, host: string, uaHash: string): boolean {
  if (req.headers['x-requested-with'] !== 'XMLHttpRequest') {
    res.status(403).json({
      success: false,
      error: 'GUARD_REQUIRED',
      message: 'Browser security header missing.',
    });
    return false;
  }

  const guardTicket = typeof req.headers['x-sb-guard'] === 'string' ? req.headers['x-sb-guard'].trim() : '';
  const tsRaw = typeof req.headers['x-sb-ts'] === 'string' ? req.headers['x-sb-ts'].trim() : '';
  const nonce = typeof req.headers['x-sb-nonce'] === 'string' ? req.headers['x-sb-nonce'].trim() : '';
  const sig = typeof req.headers['x-sb-sig'] === 'string' ? req.headers['x-sb-sig'].trim() : '';

  if (!guardTicket || !tsRaw || !nonce || !sig || !/^[a-f0-9]{16,64}$/i.test(nonce)) {
    res.status(403).json({
      success: false,
      error: 'GUARD_REQUIRED',
      message: 'Security signature missing. Please refresh.',
    });
    return false;
  }

  const cookies = parseCookies(req);
  if (cookies.sb_guard && cookies.sb_guard !== guardTicket) {
    res.status(403).json({
      success: false,
      error: 'GUARD_MISMATCH',
      message: 'Security session mismatch. Please refresh.',
    });
    return false;
  }

  const verifiedGuard = verifyGuardTicket(guardTicket, host, uaHash);
  if (!verifiedGuard) {
    res.status(403).json({
      success: false,
      error: 'GUARD_EXPIRED',
      message: 'Security ticket expired. Refreshing...',
    });
    return false;
  }

  const ts = Number(tsRaw);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 90_000) {
    res.status(403).json({
      success: false,
      error: 'GUARD_TIMESTAMP',
      message: 'Request timestamp expired.',
    });
    return false;
  }

  const nonceKey = `${verifiedGuard.jti}:${nonce}`;
  if (usedNonces.has(nonceKey)) {
    res.status(403).json({
      success: false,
      error: 'GUARD_REPLAY',
      message: 'Duplicate request blocked.',
    });
    return false;
  }

  const canonical = `${req.method.toUpperCase()}:${req.path}:${tsRaw}:${nonce}:${host}`;
  const expectedSig = crypto
    .createHmac('sha256', Buffer.from(verifiedGuard.clientKey, 'hex'))
    .update(canonical)
    .digest('hex');

  const sigBuf = Buffer.from(sig.toLowerCase(), 'utf8');
  const expBuf = Buffer.from(expectedSig.toLowerCase(), 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    res.status(403).json({
      success: false,
      error: 'GUARD_INVALID_SIG',
      message: 'Invalid request signature.',
    });
    return false;
  }

  usedNonces.set(nonceKey, Date.now() + 95_000);
  return true;
}

interface SessionUserMeta {
  name?: string;
  phone?: string;
  userid?: string;
}

function mintSessionToken(
  upstreamToken: string,
  host: string,
  uaHash: string,
  meta?: SessionUserMeta
): string {
  const payloadObj = {
    t: upstreamToken,
    h: host,
    u: uaHash,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
    sid: crypto.randomBytes(10).toString('hex'),
    nm: meta?.name || undefined,
    ph: meta?.phone || undefined,
    uid: meta?.userid || undefined,
  };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SESSION_SECRET, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payloadObj), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const combinedB64 = Buffer.concat([iv, tag, encrypted]).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(combinedB64).digest('base64url');
  return `sb1.${combinedB64}.${sig}`;
}

function verifySessionToken(
  rawToken: string,
  host: string,
  _uaHash: string
): { upstreamToken: string; sid: string; meta?: SessionUserMeta } | null {
  const token = rawToken.trim();
  if (!token || !token.startsWith('sb1.') || revokedTokens.has(token)) {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const rawBuf = Buffer.from(payloadB64, 'base64url');
    let parsed: any = null;
    if (rawBuf.length > 28 && rawBuf[0] !== 123) {
      const iv = rawBuf.subarray(0, 12);
      const tag = rawBuf.subarray(12, 28);
      const ciphertext = rawBuf.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', SESSION_SECRET, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      parsed = JSON.parse(plain);
    } else {
      parsed = JSON.parse(rawBuf.toString('utf8'));
    }

    if (
      !parsed ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp ||
      parsed.h !== host ||
      typeof parsed.t !== 'string' ||
      !parsed.t
    ) {
      return null;
    }
    return {
      upstreamToken: parsed.t,
      sid: typeof parsed.sid === 'string' ? parsed.sid : 'legacy',
      meta: {
        name: typeof parsed.nm === 'string' ? parsed.nm : undefined,
        phone: typeof parsed.ph === 'string' ? parsed.ph : undefined,
        userid: typeof parsed.uid === 'string' ? parsed.uid : undefined,
      },
    };
  } catch {
    return null;
  }
}

const MEDIA_AES_KEY = crypto.createHash('sha256').update(MEDIA_SECRET).digest();

function mintMediaTicket(
  sid: string,
  upstreamToken: string,
  host: string,
  uaHash: string,
  pathPrefix: string
): string {
  const payloadObj = {
    sid,
    t: upstreamToken,
    h: host,
    u: uaHash,
    p: pathPrefix,
    exp: Date.now() + 2 * 60 * 60 * 1000,
  };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MEDIA_AES_KEY, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payloadObj), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `sbm1.${iv.toString('base64url')}.${encrypted.toString('base64url')}.${tag.toString('base64url')}`;
}

function verifyMediaTicket(
  rawTicket: string,
  reqPath: string,
  host: string,
  uaHash: string
): { upstreamToken: string; sid: string } | null {
  const ticket = rawTicket.trim();
  if (!ticket || !ticket.startsWith('sbm1.')) return null;
  const parts = ticket.split('.');
  if (parts.length !== 4) return null;
  const [, ivB64, encB64, tagB64] = parts;
  if (!ivB64 || !encB64 || !tagB64) return null;

  try {
    const iv = Buffer.from(ivB64, 'base64url');
    const encrypted = Buffer.from(encB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;

    const decipher = crypto.createDecipheriv('aes-256-gcm', MEDIA_AES_KEY, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted);
    if (
      !parsed ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp ||
      parsed.h !== host ||
      parsed.u !== uaHash ||
      typeof parsed.p !== 'string' ||
      typeof parsed.t !== 'string' ||
      !parsed.t
    ) {
      return null;
    }
    const allowedPrefix =
      parsed.p === '/api/'
        ? isAssetStreamOrPdfPath(reqPath)
        : reqPath.startsWith(parsed.p) || isAssetStreamOrPdfPath(reqPath);
    if (!allowedPrefix) {
      return null;
    }
    return {
      upstreamToken: parsed.t,
      sid: typeof parsed.sid === 'string' ? parsed.sid : 'media',
    };
  } catch {
    return null;
  }
}

function isSafeSubPath(subPath: string): boolean {
  if (!subPath || subPath.length > 2048) return false;
  if (subPath.startsWith('/') || subPath.includes('\\') || subPath.includes('..') || subPath.includes('://') || subPath.includes('@')) {
    return false;
  }
  let decoded = subPath;
  try {
    decoded = decodeURIComponent(subPath);
  } catch {
    return false;
  }
  if (decoded.includes('..') || decoded.includes('\\') || /[\x00-\x1f\x7f]/.test(decoded)) {
    return false;
  }
  return /^[a-zA-Z0-9._~/%+-]+$/.test(subPath);
}

function getJarForOrigin(origin: string): OriginCookieJar {
  let jar = originJars.get(origin);
  if (!jar) {
    jar = {
      cookies: new Map<string, string>(),
      lastHandshakeAt: 0,
      inFlightHandshake: null,
      webShieldTicket: '',
      webShieldTicketExp: 0,
      deviceId: `vg_dev_${Math.random().toString(36).substring(2, 10)}${Date.now().toString(36)}`,
      timeOffsetMs: 0,
      lastAuthHeader: '',
    };
    originJars.set(origin, jar);
  }
  return jar;
}

// ============================================================================
// Upstream WebShield Handshake & Payload Decryption (/stream/d/catalog & /stream/d/ebooks)
// ============================================================================
const WS_C1 = [86, 71, 95, 50, 83, 72, 65, 95, 86, 65, 85, 76, 84, 95];
const WS_Z1 = [57, 57, 50, 49, 95, 83, 80, 73, 68, 89, 95, 68, 82, 77];
const WS_O1 = [95, 50, 48, 50, 54, 95, 83, 69, 67, 95, 76, 79, 67, 75];
const WS_M1 = [
  3, 18, 10, 3, 20, 0, 25, 1, 10, 6, 16, 22, 10, 108, 108, 103, 100, 10, 16, 27, 22, 10, 22, 25,
  20, 6, 6, 13, 10, 20, 30, 20, 24, 20, 28, 10, 103, 101, 103, 99,
];

function wsRg(): string {
  let r = '';
  for (let d = 0; d < WS_M1.length; d++) {
    r += String.fromCharCode(WS_M1[d] ^ 85);
  }
  return r;
}

const WS_OG = new Uint32Array([
  1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993, 2453635748, 2870763221,
  3624381080, 310598401, 607225278, 1426881987, 1925078388, 2162078206, 2614888103, 3248222580,
  3835390401, 4022224774, 264347078, 604807628, 770255983, 1249150122, 1555081692, 1996064986,
  2554220882, 2821834349, 2952996808, 3210313671, 3336571891, 3584528711, 113926993, 338241895,
  666307205, 773529912, 1294757372, 1396182291, 1695183700, 1986661051, 2177026350, 2456956037,
  2730485921, 2820302411, 3259730800, 3345764771, 3516065817, 3600352804, 4094571909, 275423344,
  430227734, 506948616, 659060556, 883997877, 958139571, 1322822218, 1537002063, 1747873779,
  1955562222, 2024104815, 2227730452, 2361852424, 2428436474, 2756734187, 3204031479, 3329325298,
]);

function wsBl(r: number, d: number): number {
  return (d >>> r) | (d << (32 - r));
}

function wsPr(r: Uint8Array): Uint8Array {
  const d = r.length;
  const m = Math.floor((d * 8) / 4294967296);
  const S = (d * 8) >>> 0;
  const o = (d + 9 + 63) & -64;
  const z = new Uint8Array(o);
  z.set(r, 0);
  z[d] = 128;
  const w = new DataView(z.buffer);
  w.setUint32(o - 8, m, false);
  w.setUint32(o - 4, S, false);
  let j = 1779033703,
    B = 3144134277,
    M = 1013904242,
    U = 2773480762,
    _ = 1359893119,
    h = 2600822924,
    T = 528734635,
    R = 1541459225;
  const X = new Uint32Array(64);
  for (let lt = 0; lt < o; lt += 64) {
    for (let it = 0; it < 16; it++) X[it] = w.getUint32(lt + it * 4, false);
    for (let it = 16; it < 64; it++) {
      const at = wsBl(7, X[it - 15]) ^ wsBl(18, X[it - 15]) ^ (X[it - 15] >>> 3);
      const Kt = wsBl(17, X[it - 2]) ^ wsBl(19, X[it - 2]) ^ (X[it - 2] >>> 10);
      X[it] = (X[it - 16] + at + X[it - 7] + Kt) >>> 0;
    }
    let Tt = j,
      Zt = B,
      At = M,
      Xt = U,
      P = _,
      K = h,
      I = T,
      jt = R;
    for (let it = 0; it < 64; it++) {
      const at = wsBl(6, P) ^ wsBl(11, P) ^ wsBl(25, P);
      const Kt = (P & K) ^ (~P & I);
      const Mt = (jt + at + Kt + WS_OG[it] + X[it]) >>> 0;
      const It =
        ((wsBl(2, Tt) ^ wsBl(13, Tt) ^ wsBl(22, Tt)) + ((Tt & Zt) ^ (Tt & At) ^ (Zt & At))) >>> 0;
      jt = I;
      I = K;
      K = P;
      P = (Xt + Mt) >>> 0;
      Xt = At;
      At = Zt;
      Zt = Tt;
      Tt = (Mt + It) >>> 0;
    }
    j = (j + Tt) >>> 0;
    B = (B + Zt) >>> 0;
    M = (M + At) >>> 0;
    U = (U + Xt) >>> 0;
    _ = (_ + P) >>> 0;
    h = (h + K) >>> 0;
    T = (T + I) >>> 0;
    R = (R + jt) >>> 0;
  }
  const ot = new Uint8Array(32);
  const V = new DataView(ot.buffer);
  V.setUint32(0, j, false);
  V.setUint32(4, B, false);
  V.setUint32(8, M, false);
  V.setUint32(12, U, false);
  V.setUint32(16, _, false);
  V.setUint32(20, h, false);
  V.setUint32(24, T, false);
  V.setUint32(28, R, false);
  return ot;
}

function wsWc(r: Uint8Array): Uint8Array {
  return wsPr(wsPr(r));
}

const WS_QU = (() => {
  const r = new Uint8Array(WS_C1.length + WS_Z1.length + WS_O1.length);
  let d = 0;
  for (const m of WS_C1) r[d++] = m ^ 23;
  for (const m of WS_Z1) r[d++] = m ^ 43;
  for (const m of WS_O1) r[d++] = m ^ 77;
  return wsWc(r);
})();

function wsF1(r: Uint8Array, d: number): Uint8Array {
  const m = new Uint8Array(40);
  m.set(WS_QU, 0);
  m[32] = r[0];
  m[33] = r[1];
  m[34] = r[2];
  m[35] = r[3];
  m[36] = (d >>> 24) & 255;
  m[37] = (d >>> 16) & 255;
  m[38] = (d >>> 8) & 255;
  m[39] = d & 255;
  return wsWc(m);
}

function wsQn(r: string): string {
  if (!r) return '';
  try {
    const d = new TextEncoder().encode(r);
    const m = wsWc(d);
    const S = new Uint8Array([
      m[0] ^ WS_QU[3],
      m[7] ^ WS_QU[11],
      m[15] ^ WS_QU[19],
      m[23] ^ WS_QU[27],
    ]);
    const o = new Uint8Array(6 + d.length);
    o[0] = 83;
    o[1] = 50;
    o.set(S, 2);
    let z = -1;
    let w: Uint8Array = new Uint8Array(32);
    for (let B = 0; B < d.length; B++) {
      const M = B >>> 5;
      if (M !== z) {
        z = M;
        w = wsF1(S, z);
      }
      const U = w[B & 31] ^ ((B * 73 + 41) & 255);
      o[6 + B] = d[B] ^ U;
    }
    const j = Buffer.from(o).toString('base64');
    return `vg_sec_${j.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
  } catch {
    return r;
  }
}

function wsKa(r: string): string {
  if (!r || typeof r !== 'string') return '';
  const d = r.startsWith('vg_sec_');
  const m = r.startsWith('vg_enc_');
  if (
    !(
      d ||
      m ||
      (!r.startsWith('http://') && !r.startsWith('https://') && /^[A-Za-z0-9_-]{20,}$/.test(r))
    )
  ) {
    return r;
  }
  try {
    let S = r;
    if (d) S = r.replace(/^vg_sec_/, '');
    else if (m) S = r.replace(/^vg_enc_/, '');
    let o = S.replace(/-/g, '+').replace(/_/g, '/');
    while (o.length % 4 !== 0) o += '=';
    const z = new Uint8Array(Buffer.from(o, 'base64'));
    let w: Uint8Array;
    if (z.length >= 6 && z[0] === 83 && z[1] === 50) {
      const B = z.subarray(2, 6);
      const M = z.length - 6;
      w = new Uint8Array(M);
      let U = -1;
      let _: Uint8Array = new Uint8Array(32);
      for (let h = 0; h < M; h++) {
        const T = h >>> 5;
        if (T !== U) {
          U = T;
          _ = wsF1(B, U);
        }
        const R = _[h & 31] ^ ((h * 73 + 41) & 255);
        w[h] = z[6 + h] ^ R;
      }
    } else {
      const B = wsRg();
      const M = new TextEncoder().encode(B);
      w = new Uint8Array(z.length);
      for (let U = 0; U < z.length; U++) {
        w[U] = m
          ? z[U] ^ M[U % M.length] ^ ((U * 11) & 255)
          : z[U] ^ M[U % M.length] ^ ((U * 13 + 7) & 255);
      }
    }
    const j = new TextDecoder().decode(w);
    return j && !j.includes('\0') ? j : r;
  } catch {
    return r;
  }
}

function wsTo(hostname: string): string {
  try {
    const d = (hostname || 'local').toLowerCase().trim().replace(/:\d+$/, '');
    const m = wsWc(new TextEncoder().encode(`vg_host_${d}_2026`));
    let S = '';
    for (let o = 0; o < 4; o++) S += m[o].toString(16).padStart(2, '0');
    return S;
  } catch {
    return '00000000';
  }
}

function wsGenerateAuthHeader(origin: string, timeOffsetMs = 0): string {
  const hostname = new URL(origin).hostname;
  const r = Date.now() + timeOffsetMs;
  const d = Math.random().toString(36).substring(2, 10);
  return wsQn(`vg_auth_${r}_${d}_${wsTo(hostname)}_SEC_DRM_V3`);
}

function wsUnwrap(r: any): any {
  try {
    if (!r) return r;
    let d = r;
    if (typeof r === 'string') {
      const m = r.trim();
      if (m.startsWith('vg_sec_') || m.startsWith('vg_enc_')) {
        return JSON.parse(wsKa(m));
      }
      if (m.startsWith('{') || m.startsWith('[')) {
        d = JSON.parse(m);
      } else {
        return r;
      }
    }
    if (d && d.enc === 1 && typeof d.payload === 'string') {
      const m = wsKa(d.payload);
      if (m) return JSON.parse(m);
    }
    return d;
  } catch {
    return r;
  }
}

function wsMg(r: Uint8Array, d: number): boolean {
  let m = d;
  for (let S = 0; S < r.length && m > 0; S++) {
    if (m >= 8) {
      if (r[S] !== 0) return false;
      m -= 8;
    } else {
      const o = (255 << (8 - m)) & 255;
      if ((r[S] & o) !== 0) return false;
      m = 0;
    }
  }
  return true;
}

function wsSolveChallenge(seed: string, difficulty = 10): string {
  const enc = new TextEncoder();
  const S = Math.min(Math.max(difficulty || 10, 4), 16);
  for (let o = 0; o < 200_000; o++) {
    if (wsMg(wsPr(enc.encode(`${seed}:${o}`)), S)) {
      return String(o);
    }
  }
  return '0';
}

function wsSyncServerTime(jar: OriginCookieJar, res: globalThis.Response, explicitTime?: number) {
  try {
    const headerTime = Number(res.headers.get('x-server-time') || 0);
    if (Number.isFinite(headerTime) && headerTime > 17e11) {
      jar.timeOffsetMs = headerTime - Date.now();
      return;
    }
    if (typeof explicitTime === 'number' && Number.isFinite(explicitTime) && explicitTime > 17e11) {
      jar.timeOffsetMs = explicitTime - Date.now();
      return;
    }
    const dateHdr = res.headers.get('date');
    if (dateHdr) {
      const parsed = Date.parse(dateHdr);
      if (Number.isFinite(parsed) && parsed > 17e11) {
        jar.timeOffsetMs = parsed - Date.now();
      }
    }
  } catch {
    // Ignore time sync errors
  }
}

function wsBuildHeaders(origin: string, includeTicket = true): Record<string, string> {
  const jar = getJarForOrigin(origin);
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: `${origin}/`,
    Origin: origin,
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
    'X-Requested-With': 'XMLHttpRequest',
    'X-Vidyagram-Client': 'VidyagramWebShield/2026',
    'X-Vidyagram-Auth': wsGenerateAuthHeader(origin, jar.timeOffsetMs),
    'X-Vidyagram-Nonce': Math.random().toString(36).substring(2, 12),
    'X-Vidyagram-Device': jar.deviceId,
  };
  if (includeTicket && jar.webShieldTicket) {
    headers['X-Vidyagram-Ticket'] = jar.webShieldTicket;
  }
  return headers;
}

async function ensureWebShieldTicket(origin: string, force = false): Promise<string> {
  const jar = getJarForOrigin(origin);
  if (!force && jar.webShieldTicket && Date.now() < jar.webShieldTicketExp - 30_000) {
    return jar.webShieldTicket;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const chRes = await fetchUpstreamWithHandshake(new URL('/stream/sys/challenge', origin), {
      method: 'GET',
      headers: {
        ...wsBuildHeaders(origin, false),
        Accept: 'application/json',
      },
    });
    wsSyncServerTime(jar, chRes);
    if (!chRes.ok) continue;

    const chData = wsUnwrap(await chRes.text());
    if (chData && typeof chData.t === 'number') {
      wsSyncServerTime(jar, chRes, chData.t);
    }
    if (!chData || typeof chData.c !== 'string') continue;

    const nonce = wsSolveChallenge(chData.c, Number(chData.d || 10));
    const hsRes = await fetchUpstreamWithHandshake(new URL('/stream/sys/handshake', origin), {
      method: 'POST',
      headers: {
        ...wsBuildHeaders(origin, false),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ c: chData.c, n: nonce }),
    });
    wsSyncServerTime(jar, hsRes);
    if (!hsRes.ok) continue;

    const hsData = wsUnwrap(await hsRes.text());
    if (hsData?.ok && typeof hsData.ticket === 'string' && hsData.ticket) {
      jar.webShieldTicket = hsData.ticket;
      jar.webShieldTicketExp =
        typeof hsData.exp === 'number' ? hsData.exp : Date.now() + 3_600_000;
      return jar.webShieldTicket;
    }
  }
  return jar.webShieldTicket;
}

async function fetchWebShieldJson(
  origin: string,
  pathAndQuery: string,
  extraHeaders: Record<string, string> = {}
): Promise<any> {
  const jar = getJarForOrigin(origin);
  await ensureWebShieldTicket(origin, false);
  const cleanExtra: Record<string, string> = {};
  const activeAuth = extraHeaders['Authorization'] || jar.lastAuthHeader;
  if (activeAuth) {
    cleanExtra['Authorization'] = activeAuth;
  }

  const hostname = new URL(origin).hostname;
  const isRoutedPath =
    pathAndQuery.startsWith('/stream/d/') ||
    pathAndQuery.startsWith('/stream/auth/') ||
    pathAndQuery.startsWith('/api/key/') ||
    pathAndQuery.startsWith('/api/user/');

  const makeRequest = async () => {
    const reqHeaders: Record<string, string> = {
      ...cleanExtra,
      ...wsBuildHeaders(origin, true),
      Accept: 'application/json',
    };
    let actualPath = pathAndQuery;
    if (isRoutedPath) {
      const routePayload = JSON.stringify({
        u: pathAndQuery,
        t: Date.now() + jar.timeOffsetMs,
        n: Math.random().toString(36).substring(2, 11),
        h: wsTo(hostname),
      });
      reqHeaders['X-Vidyagram-Route'] = wsQn(routePayload);
      const randHex =
        Math.random().toString(16).substring(2, 6) + Math.random().toString(16).substring(2, 6);
      actualPath = `/stream/g/${randHex}`;
    }
    return fetchUpstreamWithHandshake(new URL(actualPath, origin), {
      method: 'GET',
      headers: reqHeaders,
    });
  };

  let res = await makeRequest();

  if (res.status === 401 || res.status === 403 || res.status === 404) {
    await ensureWebShieldTicket(origin, true);
    res = await makeRequest();
  }

  const rawText = await res.text();
  return wsUnwrap(rawText);
}

function normalizeStreamMediaPath(rawUrl: string | undefined, _partnerKey?: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let normalized = rawUrl.trim();
  if (normalized.startsWith('/stream/img/')) {
    normalized = `/api/v1/img/${normalized.slice('/stream/img/'.length)}`;
  } else if (normalized.startsWith('/stream/pdf/')) {
    normalized = `/api/v1/pdf/${normalized.slice('/stream/pdf/'.length)}`;
  } else if (normalized.startsWith('/api/spidy-partner/v1/')) {
    normalized = `/api/v1/${normalized.slice('/api/spidy-partner/v1/'.length)}`;
  } else if (normalized.startsWith('/stream/')) {
    normalized = `/api/media/${normalized.slice('/stream/'.length)}`;
  }
  return normalized.replace(/([?&])pkey=[^&"'\s]+(&?)/g, (_m, p1, p2) => (p2 ? p1 : ''));
}

function storeResponseCookies(jar: OriginCookieJar, res: globalThis.Response) {
  const rawCookies: string[] =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : res.headers.get('set-cookie')
      ? [res.headers.get('set-cookie') as string]
      : [];

  for (const c of rawCookies) {
    if (!c) continue;
    const firstPart = c.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (val) {
        jar.cookies.set(name, val);
      } else {
        jar.cookies.delete(name);
      }
    }
  }
}

function formatCookieHeader(jar: OriginCookieJar): string {
  const parts: string[] = [];
  jar.cookies.forEach((val, name) => {
    parts.push(`${name}=${val}`);
  });
  return parts.join('; ');
}

/**
 * Performs the 3-step AI Studio container auth bridge handshake for an upstream origin
 * and caches GAESA + __SECURE-aistudio_auth_token cookies.
 */
async function ensureUpstreamHandshake(origin: string, force = false): Promise<void> {
  const jar = getJarForOrigin(origin);
  const now = Date.now();

  if (!force && jar.cookies.size > 0 && now - jar.lastHandshakeAt < 45_000) {
    return;
  }

  if (jar.inFlightHandshake) {
    return jar.inFlightHandshake;
  }

  jar.inFlightHandshake = (async () => {
    try {
      const r1Headers: Record<string, string> = {};
      const existingCookies = formatCookieHeader(jar);
      if (existingCookies) {
        r1Headers['Cookie'] = existingCookies;
      }

      const r1 = await fetch(`${origin}/?__storage_access_granted=1`, {
        method: 'GET',
        redirect: 'manual',
        headers: r1Headers,
      });
      storeResponseCookies(jar, r1);

      if (r1.status === 200) {
        jar.lastHandshakeAt = Date.now();
        return;
      }

      let loc1 = r1.headers.get('location') || '';
      if (loc1.startsWith('/__cookie_check.html')) {
        const cookieCheckUrl = new URL(loc1, origin);
        const returnUrlStr = cookieCheckUrl.searchParams.get('return_url') || `${origin}/`;
        const retryUrl = new URL(returnUrlStr, origin);
        retryUrl.searchParams.set('__storage_access_granted', '1');
        const r1b = await fetch(retryUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          headers: { Cookie: formatCookieHeader(jar) },
        });
        storeResponseCookies(jar, r1b);
        loc1 = r1b.headers.get('location') || '';
      }

      if (loc1 && loc1.includes('applet-auth-bridge')) {
        const r2 = await fetch(loc1, {
          method: 'GET',
          redirect: 'manual',
        });
        storeResponseCookies(jar, r2);
        const loc2 = r2.headers.get('location') || '';

        if (loc2) {
          const resolvedLoc2 = loc2.startsWith('http') ? loc2 : new URL(loc2, origin).toString();
          const r3 = await fetch(resolvedLoc2, {
            method: 'GET',
            redirect: 'manual',
            headers: {
              Cookie: formatCookieHeader(jar),
            },
          });
          storeResponseCookies(jar, r3);
        }
      }

      jar.lastHandshakeAt = Date.now();
    } catch (err) {
      console.error('Upstream handshake warning:', err);
    } finally {
      jar.inFlightHandshake = null;
    }
  })();

  return jar.inFlightHandshake;
}

async function fetchUpstreamWithHandshake(
  targetUrl: URL,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
  }
): Promise<globalThis.Response> {
  const origin = targetUrl.origin;
  const jar = getJarForOrigin(origin);

  await ensureUpstreamHandshake(origin, false);

  const buildHeaders = () => {
    const h: Record<string, string> = { ...init.headers };
    const cookieStr = formatCookieHeader(jar);
    if (cookieStr) {
      h['Cookie'] = cookieStr;
    }
    return h;
  };

  let res = await fetch(targetUrl.toString(), {
    method: init.method,
    headers: buildHeaders(),
    body: init.body,
    redirect: 'manual',
  });
  storeResponseCookies(jar, res);

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const isUnexpectedCookieHtml = ct.includes('text/html') && res.status === 200;

  // If the 60s Nginx Lua cache just expired (returns 302 or 200 text/html Cookie check), refresh handshake and retry
  if (res.status === 301 || res.status === 302 || isUnexpectedCookieHtml) {
    const loc = res.headers.get('location') || '';
    if (
      isUnexpectedCookieHtml ||
      loc.includes('__cookie_check.html') ||
      loc.includes('applet-auth-bridge') ||
      loc.includes('__aistudio_auth_token') ||
      loc.startsWith(origin)
    ) {
      await ensureUpstreamHandshake(origin, true);
      res = await fetch(targetUrl.toString(), {
        method: init.method,
        headers: buildHeaders(),
        body: init.body,
        redirect: 'manual',
      });
      storeResponseCookies(jar, res);
    }
  }

  return res;
}

function rewriteUpstreamUrlsToLocal(content: string, upstreamOrigin: string): string {
  if (!content) return content;
  let out = content.includes(upstreamOrigin) ? content.split(upstreamOrigin).join('') : content;
  out = out.split('/api/spidy-partner/v1/').join('/api/v1/');
  out = out.split('/stream/').join('/api/media/');
  // Strip server-side partner key query params from responses sent to client
  out = out.replace(/([?&])pkey=[^&"'\s\r\n]+(&?)/g, (_m, p1, p2) => (p2 ? p1 : ''));
  return out;
}

async function fetchAndCacheImageSub(
  cacheKey: string,
  upstreamImgSubWithQuery: string,
  baseClean: string,
  partnerKey: string,
  authHeader?: string
): Promise<CachedImageBinary | null> {
  const now = Date.now();
  const cached = imageBinaryCache.get(cacheKey);
  if (cached && now < cached.exp) {
    return cached;
  }

  const existingPromise = inFlightImageFetches.get(cacheKey);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<CachedImageBinary | null> => {
    const attemptFetch = async (forceRefreshHandshake: boolean): Promise<CachedImageBinary | null> => {
      try {
        if (forceRefreshHandshake) {
          await ensureUpstreamHandshake(new URL(baseClean).origin, true);
        }
        const cleanSub = upstreamImgSubWithQuery.replace(/^\/+/, '');
        const imgUrl = new URL(`${baseClean}/img/${cleanSub}`);
        imgUrl.searchParams.set('pkey', partnerKey);
        const reqHeaders: Record<string, string> = {
          'X-Partner-Key': partnerKey,
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        };
        if (authHeader) {
          reqHeaders['Authorization'] = authHeader;
        }
        const res = await fetchUpstreamWithHandshake(imgUrl, {
          method: 'GET',
          headers: reqHeaders,
        });
        if (!res.ok) return null;
        const ct = (res.headers.get('content-type') || 'image/jpeg').toLowerCase();
        if (ct.includes('text/html') || ct.includes('application/json')) {
          return null;
        }
        const ab = await res.arrayBuffer();
        if (ab.byteLength < 64) return null;
        const entry: CachedImageBinary = {
          buf: Buffer.from(ab),
          contentType: ct,
          exp: Date.now() + 12 * 60 * 60_000,
        };
        setBoundedImageCache(cacheKey, entry);
        return entry;
      } catch {
        return null;
      }
    };

    const firstTry = await attemptFetch(false);
    if (firstTry) return firstTry;
    return await attemptFetch(true);
  })();

  inFlightImageFetches.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightImageFetches.delete(cacheKey);
  }
}

let isPrewarmingBatches = false;
async function prewarmBatchThumbnails(baseClean: string, partnerKey: string): Promise<void> {
  if (isPrewarmingBatches) return;
  isPrewarmingBatches = true;
  try {
    const entries = Array.from(batchIdToUpstreamImgSub.entries());
    const concurrency = 20;
    for (let i = 0; i < entries.length; i += concurrency) {
      const slice = entries.slice(i, i + concurrency);
      await Promise.allSettled(
        slice.map(([bId, upSub]) =>
          fetchAndCacheImageSub(`b_${bId}.jpg`, upSub, baseClean, partnerKey)
        )
      );
    }
  } finally {
    isPrewarmingBatches = false;
  }
}

function prewarmImagesFromPayload(
  rawJson: string,
  baseClean: string,
  partnerKey: string,
  authHeader?: string
): void {
  const matches = rawJson.match(/\/api\/(?:v1|media)\/img\/([^"'\s\\<>]+)/g);
  if (!matches || matches.length === 0) return;
  const uniqueSubs = Array.from(
    new Set(
      matches
        .map((m) => m.replace(/^\/api\/(?:v1|media)\/img\//, '').replace(/[?&]mt=[^&]+/g, ''))
        .filter((s) => s && !imageBinaryCache.has(s))
    )
  ).slice(0, 32);
  if (uniqueSubs.length === 0) return;
  Promise.allSettled(
    uniqueSubs.map((sub) => fetchAndCacheImageSub(sub, sub, baseClean, partnerKey, authHeader))
  ).catch(() => {});
}

function prewarmChildFoldersFromPayload(
  rawJson: string,
  courseId: string,
  upstreamOrigin: string,
  baseClean: string,
  partnerKey: string,
  authHeader: string | undefined
): void {
  if (!courseId || !authHeader) return;
  try {
    const parsed = JSON.parse(rawJson);
    const items: any[] = Array.isArray(parsed?.data)
      ? parsed.data
      : Array.isArray(parsed?.folders)
      ? parsed.folders
      : Array.isArray(parsed)
      ? parsed
      : [];
    const childFolderIds: string[] = [];
    for (const item of items) {
      const mType = String(item?.material_type || item?.type || '').toUpperCase();
      const isFolder =
        mType.includes('FOLDER') ||
        mType === 'DIR' ||
        Boolean(item?.is_folder) ||
        (!item?.stream_url &&
          !item?.decoded_video_link &&
          !item?.file_link &&
          !item?.pdf_url &&
          !item?.pdf_link &&
          !item?.video_id &&
          !item?.duration);
      const fId = String(item?.id ?? item?.folder_id ?? '').trim();
      if (isFolder && fId && fId !== '-1') {
        childFolderIds.push(fId);
      }
      if (childFolderIds.length >= 8) break;
    }
    if (childFolderIds.length === 0) return;

    Promise.allSettled(
      childFolderIds.map(async (fId) => {
        const subUrl = new URL(`${baseClean}/folder`);
        subUrl.searchParams.set('course_id', courseId);
        subUrl.searchParams.set('parent_id', fId);
        subUrl.searchParams.set('start', '0');
        subUrl.searchParams.set('pkey', partnerKey);
        const subCacheKey = `${subUrl.pathname}?${subUrl.searchParams.toString()}`;
        const existing = serverResponseCache.get(subCacheKey);
        if (existing && Date.now() < existing.exp) return;

        const subRes = await fetchUpstreamWithHandshake(subUrl, {
          method: 'GET',
          headers: {
            'X-Partner-Key': partnerKey,
            Authorization: authHeader,
            Accept: 'application/json, */*',
          },
        });
        if (!subRes.ok) return;
        const ct = subRes.headers.get('content-type') || 'application/json';
        if (!ct.includes('application/json')) return;
        const text = await subRes.text();
        if (text.length <= 2) return;
        const rewritten = rewriteUpstreamUrlsToLocal(text, upstreamOrigin);
        setBoundedCache(subCacheKey, {
          body: rewritten,
          contentType: ct,
          exp: Date.now() + 10 * 60_000,
        });
        prewarmImagesFromPayload(rewritten, baseClean, partnerKey);
      })
    ).catch(() => {});
  } catch {
    // Ignore background prewarm parse errors
  }
}

function normalizeBatchItemServer(raw: any, partnerKey: string, upstreamOrigin?: string) {
  if (!raw || typeof raw !== 'object') return raw;
  const batchId = String(raw.id ?? raw.course_id ?? '').trim();
  const rawThumb = String(raw.thumbnail ?? raw.image ?? raw.imageUrl ?? '');
  const cleanThumb = upstreamOrigin ? rewriteUpstreamUrlsToLocal(rawThumb, upstreamOrigin) : rawThumb;
  const normalizedThumb = normalizeStreamMediaPath(cleanThumb, partnerKey);

  let finalThumb = normalizedThumb;
  if (
    batchId &&
    (normalizedThumb.startsWith('/api/v1/img/') || normalizedThumb.startsWith('/api/media/img/'))
  ) {
    const imgSub = normalizedThumb
      .replace(/^\/api\/(?:v1|media)\/img\//, '')
      .replace(/([?&])(pkey|mt)=[^&]+(&?)/g, (_m, p1, _k, p3) => (p3 ? p1 : ''))
      .replace(/[?&]$/, '')
      .trim();
    if (imgSub && !imgSub.startsWith('b_')) {
      batchIdToUpstreamImgSub.set(batchId, imgSub);
      finalThumb = `/api/v1/img/b_${batchId}.jpg`;
    }
  }

  return {
    ...raw,
    id: batchId,
    title: raw.title ?? raw.Title ?? raw.name ?? '',
    thumbnail: finalThumb,
  };
}

async function resolveBatchesCatalog(
  upstreamOrigin: string,
  baseClean: string,
  partnerKey: string,
  headers: Record<string, string>
): Promise<any> {
  if (publicBatchesCache && Date.now() < publicBatchesCache.exp) {
    return publicBatchesCache.payload;
  }

  if (inFlightBatchesCatalog) {
    return inFlightBatchesCatalog;
  }

  const fetchTask = (async () => {
    let catalog: any = null;

    // 1. Primary: Official Partner API /batches endpoint
    try {
      const batchesUrl = new URL(`${baseClean}/batches`);
      batchesUrl.searchParams.set('pkey', partnerKey);
      const partnerRes = await fetchUpstreamWithHandshake(batchesUrl, {
        method: 'GET',
        headers,
      });
      if (partnerRes.ok && (partnerRes.headers.get('content-type') || '').includes('application/json')) {
        const parsed = await partnerRes.json();
        const hasAny =
          (Array.isArray(parsed?.batches) && parsed.batches.length > 0) ||
          (Array.isArray(parsed?.new) && parsed.new.length > 0) ||
          (Array.isArray(parsed?.old) && parsed.old.length > 0) ||
          (Array.isArray(parsed?.data) && parsed.data.length > 0);
        if (hasAny) {
          catalog = parsed;
        }
      }
    } catch {
      // Fallback to WebShield catalog below
    }

    // 2. Fallback: WebShield encrypted /stream/d/catalog
    if (!catalog) {
      try {
        catalog = await fetchWebShieldJson(upstreamOrigin, '/stream/d/catalog', headers);
      } catch {
        if (publicBatchesCache?.payload) {
          return publicBatchesCache.payload;
        }
        catalog = {};
      }
    }

    const rawNew: any[] = Array.isArray(catalog?.new) ? catalog.new : [];
    const rawOld: any[] = Array.isArray(catalog?.old) ? catalog.old : [];
    const rawDual: any[] = Array.isArray(catalog?.dual) ? catalog.dual : [];
    const rawBatches: any[] = Array.isArray(catalog?.batches)
      ? catalog.batches
      : Array.isArray(catalog?.data)
      ? catalog.data
      : [];
    const rawMyBatches: any[] = Array.isArray(catalog?.myBatches) ? catalog.myBatches : [];

    const normNew = rawNew.map((b) => normalizeBatchItemServer(b, partnerKey, upstreamOrigin));
    const normOld = rawOld.map((b) => normalizeBatchItemServer(b, partnerKey, upstreamOrigin));
    const normDual = rawDual.map((b) => normalizeBatchItemServer(b, partnerKey, upstreamOrigin));
    const normMy = rawMyBatches.map((b) => normalizeBatchItemServer(b, partnerKey, upstreamOrigin));

    const combinedMap = new Map<string, any>();
    for (const list of [rawBatches, normMy, normNew, normOld, normDual]) {
      for (const item of list) {
        const normalized = normalizeBatchItemServer(item, partnerKey, upstreamOrigin);
        if (normalized?.id && !combinedMap.has(normalized.id)) {
          combinedMap.set(normalized.id, normalized);
        }
      }
    }

    const allBatches = Array.from(combinedMap.values());
    const ownedIds = new Set<string>(normMy.map((b) => String(b.id)));
    const finalMyBatches =
      normMy.length > 0
        ? normMy
        : allBatches.filter((b) => ownedIds.has(String(b.id)));

    const payload = {
      success: true,
      batches: allBatches,
      new: normNew,
      old: normOld,
      dual: normDual,
      myBatches: finalMyBatches,
      workingOnly: true,
      workingCount: Number(catalog?.workingCount || allBatches.length),
    };

    if (allBatches.length > 0) {
      publicBatchesCache = { payload, exp: Date.now() + 10 * 60_000 };
      prewarmBatchThumbnails(baseClean, partnerKey).catch(() => {});
    }

    return payload;
  })();

  inFlightBatchesCatalog = fetchTask;
  try {
    return await fetchTask;
  } finally {
    inFlightBatchesCatalog = null;
  }
}

async function resolveEbooksLibrary(
  upstreamOrigin: string,
  baseClean: string,
  partnerKey: string,
  courseId: string | undefined,
  headers: Record<string, string>
): Promise<any> {
  let courseEbooks: any[] = [];
  let courseNotes: any[] = [];

  if (courseId) {
    try {
      const courseUrl = new URL(`${baseClean}/ebooks`);
      courseUrl.searchParams.set('course_id', courseId);
      courseUrl.searchParams.set('pkey', partnerKey);
      const cRes = await fetchUpstreamWithHandshake(courseUrl, {
        method: 'GET',
        headers,
      });
      if (cRes.ok && (cRes.headers.get('content-type') || '').includes('application/json')) {
        const cData = await cRes.json();
        if (Array.isArray(cData?.ebooks)) courseEbooks = cData.ebooks;
        else if (Array.isArray(cData?.data)) courseEbooks = cData.data;
        if (Array.isArray(cData?.notes)) courseNotes = cData.notes;
      }
    } catch {
      // Fallback to WebShield ebooks below
    }
  }

  let globalEbooks: any[] = [];
  try {
    const wsEbooks = await fetchWebShieldJson(upstreamOrigin, '/stream/d/ebooks', headers);
    if (Array.isArray(wsEbooks?.data)) {
      globalEbooks = wsEbooks.data;
    } else if (Array.isArray(wsEbooks?.ebooks)) {
      globalEbooks = wsEbooks.ebooks;
    } else if (Array.isArray(wsEbooks)) {
      globalEbooks = wsEbooks;
    }
  } catch {
    // Ignore error if courseEbooks already populated
  }

  const normalizeBook = (item: any, idx: number) => {
    const rawThumb = String(item?.thumbnail || item?.imageUrl || item?.image || '');
    const rawPdf = String(item?.pdf_url || item?.pdfUrl || item?.pdf_link || item?.url || '');
    const thumb = normalizeStreamMediaPath(
      rewriteUpstreamUrlsToLocal(rawThumb, upstreamOrigin),
      partnerKey
    );
    const pdf = normalizeStreamMediaPath(
      rewriteUpstreamUrlsToLocal(rawPdf, upstreamOrigin),
      partnerKey
    );
    return {
      ...item,
      id: String(item?.id ?? item?.ebook_id ?? idx + 1),
      title: item?.title || item?.Title || item?.name || 'Study Book',
      category: item?.category || 'General Study',
      thumbnail: thumb,
      imageUrl: thumb,
      pdf_url: pdf,
      pdfUrl: pdf,
    };
  };

  const mergedEbooks = (courseEbooks.length > 0 ? courseEbooks : globalEbooks).map(normalizeBook);
  const normalizedNotes = courseNotes.map(normalizeBook);

  return {
    success: true,
    status: 200,
    data: mergedEbooks,
    ebooks: mergedEbooks,
    notes: normalizedNotes,
  };
}

const ALLOWED_READ_ENDPOINTS = new Set([
  'batches',
  'me',
  'folder',
  'live',
  'media',
  'ebooks',
  'test-series',
  'test-series-titles',
  'test-detail',
]);

function injectMediaTicketIntoPayload(
  rawText: string,
  sid: string,
  upstreamToken: string,
  host: string,
  uaHash: string
): string {
  const streamTicket = encodeURIComponent(
    mintMediaTicket(sid, upstreamToken, host, uaHash, '/api/')
  );
  let out = rawText.replace(
    /(\/api\/(?:media\/|v1\/(?:video|chunk|key|pdf)\/)[^"'\s\\<>\r\n]+)/g,
    (matchedUrl) =>
      matchedUrl.includes('mt=')
        ? matchedUrl
        : `${matchedUrl}${matchedUrl.includes('?') ? '&' : '?'}mt=${streamTicket}`
  );

  // If this is an HLS .m3u8 manifest, also ensure any relative segment/playlist/key lines carry ?mt=
  if (out.trimStart().startsWith('#EXTM3U')) {
    out = out
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
          return line.replace(/URI="([^"]+)"/g, (_m, uriVal: string) => {
            if (uriVal.includes('mt=') || uriVal.startsWith('data:')) {
              return `URI="${uriVal}"`;
            }
            const sep = uriVal.includes('?') ? '&' : '?';
            return `URI="${uriVal}${sep}mt=${streamTicket}"`;
          });
        }
        if (trimmed.includes('mt=')) return line;
        const sep = trimmed.includes('?') ? '&' : '?';
        return `${trimmed}${sep}mt=${streamTicket}`;
      })
      .join('\n');
  }

  return out;
}

async function handleProxyRequest(
  req: Request,
  res: Response,
  mode: 'partner-api' | 'raw-origin'
) {
  try {
    const originCheck = verifySameOriginAndAntiProxy(req, res);
    if (!originCheck.ok) return;
    const { host, uaHash } = originCheck;

    const clientIp = getClientIp(req);

    const baseClean = SERVER_UPSTREAM_BASE;
    const partnerKey = SERVER_PARTNER_KEY;
    const upstreamOrigin = new URL(baseClean).origin;
    const jar = getJarForOrigin(upstreamOrigin);

    let endpointPathClean = '';
    let targetUrl: URL;
    let isImgRoute = false;
    let isPdfRoute = false;
    let isVideoRoute = false;
    let isChunkRoute = false;
    let isKeyRoute = false;

    if (mode === 'partner-api') {
      const endpointPath = (req.params as Record<string, string>)[0] || '';
      endpointPathClean = endpointPath.replace(/^\/+/, '').replace(/\/+$/, '');
      if (endpointPathClean.includes('..') || endpointPathClean.includes('\\') || endpointPathClean.includes('@')) {
        res.status(400).json({ success: false, message: 'Invalid path.' });
        return;
      }

      if (endpointPathClean === 'guard') {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, message: 'Method not allowed.' });
          return;
        }
        if (!checkRateLimit(`guard:${clientIp}`, 5_000, 60_000)) {
          res.status(429).json({ success: false, message: 'Too many requests. Please slow down.' });
          return;
        }
        if (req.headers['x-requested-with'] !== 'XMLHttpRequest') {
          res.status(403).json({ success: false, message: 'Browser guard verification failed.' });
          return;
        }
        const bodyOrigin = typeof req.body?.origin === 'string' ? req.body.origin.trim() : '';
        if (bodyOrigin) {
          try {
            const bodyHost = stripDefaultPort(new URL(bodyOrigin).host.toLowerCase());
            if (bodyHost !== host) {
              res.status(403).json({
                success: false,
                error: 'PROXY_MIRROR_BLOCKED',
                message: 'Mirror/proxy hosting is not permitted.',
              });
              return;
            }
          } catch {
            res.status(403).json({ success: false, message: 'Invalid origin payload.' });
            return;
          }
        }
        const minted = mintGuardTicket(host, uaHash);
        setSecurityCookie(req, res, 'sb_guard', minted.ticket, 20 * 60);
        res.setHeader('Cache-Control', 'no-store, private');
        res.json({ success: true, ticket: minted.ticket, clientKey: minted.clientKey, exp: minted.exp });
        return;
      }

      isImgRoute = endpointPathClean.startsWith('img/');
      isPdfRoute = endpointPathClean.startsWith('pdf/');
      isVideoRoute = endpointPathClean.startsWith('video/');
      isChunkRoute = endpointPathClean.startsWith('chunk/');
      isKeyRoute = endpointPathClean.startsWith('key/');

      if (isImgRoute) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.status(405).json({ success: false, message: 'Method not allowed.' });
          return;
        }
        const imgSub = endpointPathClean.slice('img/'.length);
        if (!isSafeSubPath(imgSub)) {
          res.status(400).json({ success: false, message: 'Invalid image path.' });
          return;
        }
        targetUrl = new URL(`${baseClean}/img/${imgSub}`);
      } else if (isPdfRoute) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.status(405).json({ success: false, message: 'Method not allowed.' });
          return;
        }
        const pdfSub = endpointPathClean.slice('pdf/'.length);
        if (!isSafeSubPath(pdfSub)) {
          res.status(400).json({ success: false, message: 'Invalid document path.' });
          return;
        }
        targetUrl = new URL(`${baseClean}/pdf/${pdfSub}`);
      } else if (isVideoRoute) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.status(405).json({ success: false, message: 'Method not allowed.' });
          return;
        }
        const videoSub = endpointPathClean.slice('video/'.length);
        if (!isSafeSubPath(videoSub)) {
          res.status(400).json({ success: false, message: 'Invalid video stream path.' });
          return;
        }
        targetUrl = new URL(`${baseClean}/video/${videoSub}`);
      } else if (isChunkRoute) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.status(405).json({ success: false, message: 'Method not allowed.' });
          return;
        }
        const chunkSub = endpointPathClean.slice('chunk/'.length);
        if (!isSafeSubPath(chunkSub)) {
          res.status(400).json({ success: false, message: 'Invalid video segment path.' });
          return;
        }
        targetUrl = new URL(`${baseClean}/chunk/${chunkSub}`);
      } else if (isKeyRoute) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.status(405).json({ success: false, message: 'Method not allowed.' });
          return;
        }
        const keySub = endpointPathClean.slice('key/'.length);
        if (!isSafeSubPath(keySub)) {
          res.status(400).json({ success: false, message: 'Invalid stream key path.' });
          return;
        }
        targetUrl = new URL(`${baseClean}/key/${keySub}`);
      } else if (endpointPathClean === 'login' || endpointPathClean === 'logout' || endpointPathClean === 'media-ticket') {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, message: 'Method not allowed.' });
          return;
        }
        if (!verifySignedApiProof(req, res, host, uaHash)) return;
        targetUrl = new URL(`${baseClean}/${endpointPathClean}`);
      } else if (ALLOWED_READ_ENDPOINTS.has(endpointPathClean)) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.status(405).json({ success: false, message: 'Method not allowed.' });
          return;
        }
        if (!verifySignedApiProof(req, res, host, uaHash)) return;
        targetUrl = new URL(`${baseClean}/${endpointPathClean}`);
      } else {
        res.status(404).json({ success: false, message: 'Endpoint not found.' });
        return;
      }
    } else {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.status(405).json({ success: false, message: 'Method not allowed.' });
        return;
      }
      const rawSubPath = req.path.startsWith('/api/media/')
        ? req.path.slice('/api/media/'.length)
        : '';
      if (!isSafeSubPath(rawSubPath)) {
        res.status(400).json({ success: false, message: 'Invalid media path.' });
        return;
      }
      const normalizedRawPath = `/stream/${rawSubPath}`;
      if (normalizedRawPath.startsWith('/stream/img/')) {
        isImgRoute = true;
        targetUrl = new URL(`${baseClean}/img/${normalizedRawPath.slice('/stream/img/'.length)}`);
      } else if (normalizedRawPath.startsWith('/stream/pdf/')) {
        isPdfRoute = true;
        targetUrl = new URL(`${baseClean}/pdf/${normalizedRawPath.slice('/stream/pdf/'.length)}`);
      } else if (normalizedRawPath.startsWith('/stream/video/')) {
        isVideoRoute = true;
        targetUrl = new URL(`${baseClean}/video/${normalizedRawPath.slice('/stream/video/'.length)}`);
      } else if (normalizedRawPath.startsWith('/stream/chunk/')) {
        isChunkRoute = true;
        targetUrl = new URL(`${baseClean}/chunk/${normalizedRawPath.slice('/stream/chunk/'.length)}`);
      } else {
        targetUrl = new URL(normalizedRawPath, upstreamOrigin);
      }
    }

    if (targetUrl.origin !== upstreamOrigin) {
      res.status(403).json({ success: false, message: 'Blocked invalid upstream target.' });
      return;
    }

    // High-concurrency CGNAT-safe rate limiting (supports 100,000+ concurrent students across shared carrier IPs)
    if (mode === 'partner-api' && endpointPathClean === 'login') {
      const loginIdKey =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier.trim().toLowerCase().slice(0, 32)
          : 'anon';
      if (
        !checkRateLimit(`login-id:${loginIdKey}`, 20, 5 * 60_000) ||
        !checkRateLimit(`login-ip:${clientIp}`, 600, 5 * 60_000)
      ) {
        res.status(429).json({
          success: false,
          message: 'Too many login attempts. Please wait a few minutes and try again.',
        });
        return;
      }
    } else if (isChunkRoute || isVideoRoute || isImgRoute || isKeyRoute) {
      if (!checkRateLimit(`stream:${clientIp}`, 60_000, 60_000)) {
        res.status(429).json({
          success: false,
          message: 'Stream rate limit exceeded.',
        });
        return;
      }
    } else {
      if (!checkRateLimit(`api:${clientIp}`, 15_000, 60_000)) {
        res.status(429).json({
          success: false,
          message: 'Too many requests. Please slow down.',
        });
        return;
      }
    }

    // Copy safe query parameters (never accept client-supplied pkey, token, mt, or client cache-buster params)
    for (const [key, value] of Object.entries(req.query)) {
      if (
        key === 'pkey' ||
        key === 'token' ||
        key === 'mt' ||
        key === '_cb' ||
        key === 'lec' ||
        key === 'r'
      ) {
        continue;
      }
      if (typeof value === 'string') {
        targetUrl.searchParams.set(key, value);
      } else if (Array.isArray(value)) {
        targetUrl.searchParams.set(key, String(value[0]));
      }
    }

    targetUrl.searchParams.set('pkey', partnerKey);

    // Extract session token from Authorization header or HttpOnly sb_sess cookie
    const cookies = parseCookies(req);
    const rawAuthHeader = req.headers['authorization'] as string | undefined;
    const bearerToken = rawAuthHeader
      ? rawAuthHeader.replace(/^Bearer\s+/i, '').trim()
      : '';
    const cookieSessionToken = cookies.sb_sess ? cookies.sb_sess.trim() : '';
    const rawSessionToken = bearerToken || cookieSessionToken;

    const isMediaOrPdfRoute =
      isPdfRoute ||
      isVideoRoute ||
      isChunkRoute ||
      isKeyRoute ||
      (mode === 'raw-origin' && !isImgRoute);

    const isPublicRoute =
      isImgRoute ||
      (mode === 'partner-api' &&
        (endpointPathClean === 'batches' ||
          endpointPathClean === 'login' ||
          endpointPathClean === 'logout'));

    let verifiedSession: { upstreamToken: string; sid: string; meta?: SessionUserMeta } | null = null;
    if (rawSessionToken) {
      verifiedSession = verifySessionToken(rawSessionToken, host, uaHash);
    }

    // Media & PDF routes also accept a signed ?mt= ticket (for HLS playlists, segments, and Chrome PDF tabs)
    if (!verifiedSession && isMediaOrPdfRoute && typeof req.query.mt === 'string') {
      verifiedSession = verifyMediaTicket(req.query.mt, req.path, host, uaHash);
    }

    if (mode === 'partner-api' && endpointPathClean === 'logout') {
      jar.lastAuthHeader = '';
      if (bearerToken) revokedTokens.add(bearerToken);
      if (cookieSessionToken) revokedTokens.add(cookieSessionToken);
      clearSecurityCookie(req, res, 'sb_sess');
      res.setHeader('Cache-Control', 'no-store, private');
      res.json({ success: true });
      return;
    }

    if (!isPublicRoute && !verifiedSession) {
      res.status(401).json({
        success: false,
        requireLogin: true,
        message: 'Please sign in to access batches, videos, and study notes.',
      });
      return;
    }

    // Mint short-lived, path-scoped media ticket for PDF/video endpoints
    if (mode === 'partner-api' && endpointPathClean === 'media-ticket') {
      const requestedUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      let parsedReq: URL | null = null;
      try {
        parsedReq = new URL(requestedUrl, `https://${host}`);
      } catch {
        parsedReq = null;
      }
      if (
        !parsedReq ||
        parsedReq.host.toLowerCase() !== host ||
        !isAssetStreamOrPdfPath(parsedReq.pathname) ||
        parsedReq.pathname.includes('..')
      ) {
        res.status(400).json({ success: false, message: 'Invalid media resource path.' });
        return;
      }
      const mt = mintMediaTicket(
        verifiedSession!.sid,
        verifiedSession!.upstreamToken,
        host,
        uaHash,
        '/api/'
      );
      parsedReq.searchParams.delete('token');
      parsedReq.searchParams.set('mt', mt);
      res.setHeader('Cache-Control', 'no-store, private');
      res.json({ success: true, url: `${parsedReq.pathname}${parsedReq.search}` });
      return;
    }

    const authHeader = verifiedSession ? `Bearer ${verifiedSession.upstreamToken}` : undefined;

    const headers: Record<string, string> = {
      'X-Partner-Key': partnerKey,
      Accept: (req.headers['accept'] as string) || 'application/json, */*',
    };

    if (authHeader) {
      headers['Authorization'] = authHeader;
    }

    if (req.headers['range']) {
      headers['Range'] = req.headers['range'] as string;
    }

    if (mode === 'partner-api' && req.method === 'GET' && endpointPathClean === 'batches') {
      const catalogPayload = await resolveBatchesCatalog(
        upstreamOrigin,
        baseClean,
        partnerKey,
        headers
      );
      res.setHeader('Cache-Control', 'no-store, private');
      res.status(200).json(catalogPayload);
      return;
    }

    // Only use in-memory binary image cache for batch cover thumbnails (b_<batchId>.jpg).
    // Lecture thumbnails bypass imageBinaryCache completely so every lecture always loads its own exact image directly from upstream.
    if (isImgRoute && (req.method === 'GET' || req.method === 'HEAD')) {
      const requestedImgSub =
        mode === 'partner-api'
          ? endpointPathClean.slice('img/'.length)
          : req.path.replace(/^\/api\/media\/img\//, '');

      if (requestedImgSub.startsWith('b_')) {
        const bId = requestedImgSub.slice(2).replace(/\.[a-z0-9]+$/i, '');
        if (!batchIdToUpstreamImgSub.has(bId)) {
          await resolveBatchesCatalog(upstreamOrigin, baseClean, partnerKey, headers).catch(() => {});
        }
        const upstreamImgSub = batchIdToUpstreamImgSub.get(bId) || requestedImgSub;
        const cachedImg = await fetchAndCacheImageSub(
          requestedImgSub,
          upstreamImgSub,
          baseClean,
          partnerKey,
          authHeader
        );
        if (cachedImg) {
          res.status(200);
          res.setHeader('Content-Type', cachedImg.contentType);
          res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
          res.setHeader('Content-Length', cachedImg.buf.length);
          if (req.method === 'HEAD') {
            res.end();
          } else {
            res.end(cachedImg.buf);
          }
          return;
        }
      }
    }

    if (mode === 'partner-api' && req.method === 'GET' && endpointPathClean === 'ebooks') {
      const courseIdParam =
        typeof req.query.course_id === 'string' ? req.query.course_id : undefined;
      const ebooksPayload = await resolveEbooksLibrary(
        upstreamOrigin,
        baseClean,
        partnerKey,
        courseIdParam,
        headers
      );
      res.setHeader('Cache-Control', 'no-store, private');
      res.status(200).json(ebooksPayload);
      return;
    }

    // Always fetch /folder, /live, and /media directly from upstream for the exact batch & folder
    // so one batch's folders/lectures can NEVER bleed into another batch or serve stale data.
    const isCacheableRead = false;
    const cacheTtlMs = 0;
    const cacheKey = '';

    if (cacheKey && verifiedSession) {
      const cached = serverResponseCache.get(cacheKey);
      if (cached && Date.now() < cached.exp) {
        const bodyWithTicket = injectMediaTicketIntoPayload(
          cached.body,
          verifiedSession.sid,
          verifiedSession.upstreamToken,
          host,
          uaHash
        );
        res.status(200);
        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('Cache-Control', 'no-store, private');
        res.setHeader('Content-Length', Buffer.byteLength(bodyWithTicket));
        res.send(bodyWithTicket);
        return;
      }

      // Singleflight coalescing: if another student is already fetching this exact folder/media/live/playlist, await the same promise
      const existingInFlight = inFlightCacheRequests.get(cacheKey);
      if (existingInFlight) {
        const coalesced = await existingInFlight;
        if (coalesced) {
          const bodyWithTicket = injectMediaTicketIntoPayload(
            coalesced.body,
            verifiedSession.sid,
            verifiedSession.upstreamToken,
            host,
            uaHash
          );
          res.status(200);
          res.setHeader('Content-Type', coalesced.contentType);
          res.setHeader('Cache-Control', 'no-store, private');
          res.setHeader('Content-Length', Buffer.byteLength(bodyWithTicket));
          res.send(bodyWithTicket);
          return;
        }
      }
    }

    let loginIdentifier = '';
    let bodyToSend: string | undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (endpointPathClean === 'login') {
        const idVal = typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
        const pwVal = typeof req.body?.password === 'string' ? req.body.password : '';
        if (!idVal || !pwVal || idVal.length > 150 || pwVal.length > 200) {
          res.status(400).json({ success: false, message: 'Valid credentials are required.' });
          return;
        }
        loginIdentifier = idVal;
        bodyToSend = JSON.stringify({ identifier: idVal, password: pwVal });
      } else {
        bodyToSend = JSON.stringify(req.body || {});
      }
      headers['Content-Type'] = 'application/json';
    }

    let resolveInFlight: ((val: CachedResponseEntry | null) => void) | null = null;
    if (cacheKey && verifiedSession && !inFlightCacheRequests.has(cacheKey)) {
      const p = new Promise<CachedResponseEntry | null>((resolve) => {
        resolveInFlight = resolve;
      });
      inFlightCacheRequests.set(cacheKey, p);
    }

    let upstreamRes: globalThis.Response;
    try {
      upstreamRes = await fetchUpstreamWithHandshake(targetUrl, {
        method: req.method,
        headers,
        body: bodyToSend,
      });

      // If upstream returned transient 401 on a content route while our own session is valid,
      // refresh upstream handshake once instead of logging the user out.
      if (
        upstreamRes.status === 401 &&
        verifiedSession &&
        endpointPathClean !== 'login' &&
        endpointPathClean !== 'me'
      ) {
        await ensureUpstreamHandshake(upstreamOrigin, true);
        upstreamRes = await fetchUpstreamWithHandshake(targetUrl, {
          method: req.method,
          headers,
          body: bodyToSend,
        });
      }
    } catch (fetchErr) {
      if (resolveInFlight) {
        (resolveInFlight as (val: CachedResponseEntry | null) => void)(null);
        inFlightCacheRequests.delete(cacheKey);
      }
      throw fetchErr;
    }

    let contentType = upstreamRes.headers.get('content-type') || 'application/octet-stream';
    const effectiveStatus =
      upstreamRes.status === 401 && verifiedSession && endpointPathClean !== 'login' && endpointPathClean !== 'me'
        ? 403
        : upstreamRes.status;

    if (isPdfRoute && (effectiveStatus === 200 || effectiveStatus === 206)) {
      contentType = 'application/pdf';
    }

    res.status(effectiveStatus);
    res.setHeader('Content-Type', contentType);

    const forwardHeaderNames = [
      'content-range',
      'accept-ranges',
      'content-disposition',
      'cache-control',
      'content-length',
    ];
    for (const hName of forwardHeaderNames) {
      const hVal = upstreamRes.headers.get(hName);
      if (hVal) {
        res.setHeader(hName, hVal);
      }
    }

    if (isPdfRoute && (effectiveStatus === 200 || effectiveStatus === 206)) {
      const existingCd = upstreamRes.headers.get('content-disposition') || '';
      if (!existingCd || existingCd.toLowerCase().startsWith('attachment')) {
        res.setHeader('Content-Disposition', 'inline; filename="StudyBee-Notes.pdf"');
      }
    } else if (isImgRoute) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
    } else if (isChunkRoute && effectiveStatus === 200) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    }

    const isJson = contentType.includes('application/json');
    const isM3u8 =
      isVideoRoute ||
      contentType.includes('mpegurl') ||
      targetUrl.pathname.endsWith('.m3u8');

    if (isJson || isM3u8) {
      res.setHeader('Cache-Control', 'no-store, private');
      let textBody = await upstreamRes.text();
      if (isJson && endpointPathClean === 'login') {
        try {
          const parsedLogin = JSON.parse(textBody);
          const issuedToken =
            parsedLogin?.token || parsedLogin?.sessionToken || parsedLogin?.data?.token;
          if (issuedToken && parsedLogin?.success !== false) {
            const rawUser = parsedLogin?.user || parsedLogin?.data?.user || {};
            const userName = String(
              rawUser?.name || rawUser?.username || parsedLogin?.name || 'Student'
            ).trim();
            const userPhone = String(
              rawUser?.phone || rawUser?.mobile || loginIdentifier || ''
            ).trim();
            const userId = String(
              rawUser?.userid || rawUser?.id || userPhone || 'student'
            ).trim();

            const signedToken = mintSessionToken(String(issuedToken).trim(), host, uaHash, {
              name: userName,
              phone: userPhone,
              userid: userId,
            });
            setSecurityCookie(req, res, 'sb_sess', signedToken, 30 * 24 * 60 * 60);
            if (parsedLogin.token) parsedLogin.token = signedToken;
            if (parsedLogin.sessionToken) parsedLogin.sessionToken = signedToken;
            if (parsedLogin.data?.token) parsedLogin.data.token = signedToken;
            parsedLogin.user = {
              ...rawUser,
              userid: userId,
              name: userName,
              phone: userPhone,
            };
            textBody = JSON.stringify(parsedLogin);
          }
        } catch {
          // Ignore parse errors
        }
      } else if (isJson && endpointPathClean === 'me' && rawSessionToken && verifiedSession) {
        try {
          const parsedMe = JSON.parse(textBody);
          if (parsedMe && typeof parsedMe === 'object') {
            parsedMe.token = rawSessionToken;
            parsedMe.sessionToken = rawSessionToken;
            const rawUser = parsedMe.user || parsedMe.data || {};
            parsedMe.user = {
              ...(typeof rawUser === 'object' ? rawUser : {}),
              userid:
                rawUser?.userid ||
                rawUser?.id ||
                verifiedSession.meta?.userid ||
                verifiedSession.meta?.phone ||
                'student',
              name:
                rawUser?.name ||
                rawUser?.username ||
                verifiedSession.meta?.name ||
                'Student',
              phone:
                rawUser?.phone ||
                rawUser?.mobile ||
                verifiedSession.meta?.phone ||
                undefined,
            };
            textBody = JSON.stringify(parsedMe);
          }
        } catch {
          // Ignore parse errors
        }
      } else if (isJson && verifiedSession && endpointPathClean !== 'login' && effectiveStatus === 403) {
        try {
          const parsedErr = JSON.parse(textBody);
          if (parsedErr && typeof parsedErr === 'object') {
            delete parsedErr.requireLogin;
            delete parsedErr.authRequired;
            if (parsedErr.status === 401) parsedErr.status = 403;
            textBody = JSON.stringify(parsedErr);
          }
        } catch {
          // Ignore parse errors
        }
      }

      const rewrittenBase = rewriteUpstreamUrlsToLocal(textBody, upstreamOrigin);
      if (isM3u8) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      }
      if (cacheKey && effectiveStatus === 200 && rewrittenBase.length > 2) {
        const cacheEntry: CachedResponseEntry = {
          body: rewrittenBase,
          contentType,
          exp: Date.now() + cacheTtlMs,
        };
        setBoundedCache(cacheKey, cacheEntry);
        if (resolveInFlight) {
          (resolveInFlight as (val: CachedResponseEntry | null) => void)(cacheEntry);
          inFlightCacheRequests.delete(cacheKey);
        }
      } else if (resolveInFlight) {
        (resolveInFlight as (val: CachedResponseEntry | null) => void)(null);
        inFlightCacheRequests.delete(cacheKey);
      }

      const rewritten =
        verifiedSession &&
        (isM3u8 ||
          endpointPathClean === 'media' ||
          endpointPathClean === 'folder' ||
          endpointPathClean === 'live')
          ? injectMediaTicketIntoPayload(
              rewrittenBase,
              verifiedSession.sid,
              verifiedSession.upstreamToken,
              host,
              uaHash
            )
          : rewrittenBase;

      res.setHeader('Content-Length', Buffer.byteLength(rewritten));
      res.send(rewritten);
      return;
    }

    if (resolveInFlight) {
      (resolveInFlight as (val: CachedResponseEntry | null) => void)(null);
      inFlightCacheRequests.delete(cacheKey);
    }

    if (upstreamRes.body) {
      const nodeStream = Readable.fromWeb(upstreamRes.body as any);
      res.on('close', () => {
        if (!nodeStream.destroyed) {
          nodeStream.destroy();
        }
      });
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          res.end();
        }
      });
      nodeStream.pipe(res);
      return;
    }

    const arrayBuffer = await upstreamRes.arrayBuffer();
    res.send(Buffer.from(arrayBuffer));
  } catch {
    if (!res.headersSent) {
      res.status(502).json({
        success: false,
        error: 'SERVICE_UNAVAILABLE',
        message: 'Unable to reach learning service right now. Please try again.',
      });
    } else {
      res.end();
    }
  }
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Strict security headers on all responses (anti-framing, anti-hotlink, anti-sniff)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (isRequestHttps(req)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' https: data: blob:",
        "media-src 'self' https: blob:",
        "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com blob:",
        "connect-src 'self' https: blob:",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'self' https://aistudio.google.com https://*.google.com https://*.googleusercontent.com https://*.scf.usercontent.com",
      ].join('; ')
    );
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // Minimal health check (no internal topology exposed)
  app.get('/api/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  // Strict same-origin backend routes (no CORS wildcard, no legacy proxy aliases)
  app.all('/api/v1/*', (req, res) => handleProxyRequest(req, res, 'partner-api'));
  app.all('/api/media/*', (req, res) => handleProxyRequest(req, res, 'raw-origin'));

  // Block unknown /api/* paths cleanly
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ success: false, message: 'Not found.' });
  });

  // Pre-warm upstream handshake + batches catalog on server boot & keep handshake warm in background
  const defaultOrigin = new URL(SERVER_UPSTREAM_BASE).origin;
  ensureUpstreamHandshake(defaultOrigin, true)
    .then(() =>
      resolveBatchesCatalog(defaultOrigin, SERVER_UPSTREAM_BASE, SERVER_PARTNER_KEY, {
        'X-Partner-Key': SERVER_PARTNER_KEY,
        Accept: 'application/json',
      })
    )
    .catch(() => {});

  setInterval(() => {
    ensureUpstreamHandshake(defaultOrigin, true).catch(() => {});
  }, 38_000).unref();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();

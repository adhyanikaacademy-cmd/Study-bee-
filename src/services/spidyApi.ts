const STORAGE_KEYS = {
  LEGACY_TOKEN: 'spidy_session_token',
  LEGACY_USER: 'spidy_student_user',
  ENCRYPTED_SESSION: 'sb_encrypted_session_v1',
  USER_PROFILE: 'sb_user_profile_v1',
  SAVED_BATCHES: 'spidy_saved_batch_ids',
};

let inMemoryToken: string | null = null;
let inMemoryUser: StudentUser | null = null;

// Restore encrypted sb1. session token and user profile on module load, purging any raw legacy keys
if (typeof window !== 'undefined') {
  try {
    localStorage.removeItem(STORAGE_KEYS.LEGACY_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.LEGACY_USER);
    const savedTok = localStorage.getItem(STORAGE_KEYS.ENCRYPTED_SESSION);
    if (savedTok && savedTok.startsWith('sb1.')) {
      inMemoryToken = savedTok;
    }
    const savedUserRaw = localStorage.getItem(STORAGE_KEYS.USER_PROFILE);
    if (savedUserRaw) {
      const parsedUser = JSON.parse(savedUserRaw);
      if (parsedUser && typeof parsedUser === 'object' && parsedUser.userid) {
        inMemoryUser = parsedUser as StudentUser;
      }
    }
  } catch {
    // Ignore storage access errors
  }
}

// Purge any previously cached folder items from sessionStorage/localStorage so folders & lectures always come fresh from the server
if (typeof window !== 'undefined') {
  try {
    sessionStorage.removeItem('sb_folder_cache_v2');
    localStorage.removeItem('sb_folder_cache_v2');
  } catch {
    // Ignore storage cleanup errors
  }
}

const inFlightFolderFetches = new Map<string, Promise<FolderContentItem[]>>();

interface GuardState {
  ticket: string;
  clientKey: string;
  exp: number;
}
let activeGuard: GuardState | null = null;
let guardPromise: Promise<GuardState> | null = null;

export interface StudentUser {
  userid: string;
  name: string;
  phone?: string;
  email?: string;
  authenticated?: boolean;
  ownedBatchCount?: number;
  ownedBatchIds?: string[];
}

export interface AttachedPdf {
  label: string;
  url: string;
}

export interface StreamQuality {
  quality: string;
  url: string;
}

export interface BatchItem {
  id: string;
  title: string;
  thumbnail: string;
  start_date?: string;
  end_date?: string;
  addedAt?: number;
  isOwned?: boolean;
  isNew?: boolean;
}

export interface BatchesResponse {
  allBatches: BatchItem[];
  myBatches: BatchItem[];
  newBatches: BatchItem[];
  workingCount: number;
}

export interface FolderContentItem {
  id: string;
  title: string;
  material_type: 'FOLDER' | 'VIDEO' | 'PDF';
  thumbnail?: string;
  duration?: string;
  date_and_time?: string;
  stream_url?: string;
  qualities?: StreamQuality[];
  pdf_url?: string;
  attached_pdfs: AttachedPdf[];
  live_status?: 'live' | 'upcoming' | 'completed';
  start_time_ms?: number;
  end_time_ms?: number;
}

export interface MediaDetailsResponse {
  success: boolean;
  video_id: string;
  course_id: string;
  title: string;
  stream_url: string;
  streams: StreamQuality[];
  attached_pdfs: AttachedPdf[];
}

export interface LiveClassesResponse {
  live: FolderContentItem[];
  upcoming: FolderContentItem[];
  completed: FolderContentItem[];
  totalPrevious: number;
}

export interface EbookItem {
  id: string;
  title: string;
  category: string;
  thumbnail?: string;
  pages?: number;
  file_size?: string;
  pdf_url: string;
  sourceType: 'ebook' | 'note';
}

export interface TestSeriesSubject {
  id: string;
  title: string;
  total_tests?: number;
  description?: string;
}

export interface MockTestTitle {
  id: string;
  title: string;
  questions_count?: number;
  duration_minutes?: number;
  max_marks?: number;
  is_free?: boolean;
}

export interface MockTestQuestion {
  id: string;
  question_number: number;
  question_text: string;
  options: Array<{ key: string; text: string }>;
  correct_option: string;
  solution_text?: string;
  positive_marks?: number;
  negative_marks?: number;
}

export interface MockTestDetail {
  test_id: string;
  title: string;
  duration_minutes: number;
  total_marks: number;
  questions: MockTestQuestion[];
}

type UnauthorizedCallback = () => void;
let unauthorizedListeners: UnauthorizedCallback[] = [];

export function onUnauthorized(cb: UnauthorizedCallback): () => void {
  unauthorizedListeners.push(cb);
  return () => {
    unauthorizedListeners = unauthorizedListeners.filter((fn) => fn !== cb);
  };
}

function triggerUnauthorized() {
  clearSession();
  unauthorizedListeners.forEach((cb) => cb());
}

export function getStoredToken(): string | null {
  return inMemoryToken;
}

export function getStoredUser(): StudentUser | null {
  return inMemoryUser;
}

export function saveSession(token: string, user: StudentUser) {
  inMemoryToken = token;
  inMemoryUser = user;
  if (typeof window !== 'undefined') {
    try {
      if (token.startsWith('sb1.')) {
        localStorage.setItem(STORAGE_KEYS.ENCRYPTED_SESSION, token);
      }
      localStorage.setItem(STORAGE_KEYS.USER_PROFILE, JSON.stringify(user));
    } catch {
      // Ignore storage quota errors
    }
  }
}

export function clearSession() {
  inMemoryToken = null;
  inMemoryUser = null;
  inFlightFolderFetches.clear();
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_KEYS.ENCRYPTED_SESSION);
      localStorage.removeItem(STORAGE_KEYS.USER_PROFILE);
      sessionStorage.removeItem('sb_folder_cache_v2');
    } catch {
      // Ignore storage access errors
    }
  }
}

export function getSavedBatchIds(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SAVED_BATCHES);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((id) => String(id)) : [];
  } catch {
    return [];
  }
}

export function toggleSavedBatchId(batchId: string): string[] {
  const idStr = String(batchId);
  const current = getSavedBatchIds();
  const next = current.includes(idStr)
    ? current.filter((id) => id !== idStr)
    : [idStr, ...current];
  try {
    localStorage.setItem(STORAGE_KEYS.SAVED_BATCHES, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function ensureClientGuard(forceRefresh = false): Promise<GuardState> {
  if (!forceRefresh && activeGuard && Date.now() < activeGuard.exp - 30_000) {
    return activeGuard;
  }
  if (!forceRefresh && guardPromise) {
    return guardPromise;
  }

  guardPromise = (async () => {
    const res = await fetch('/api/v1/guard', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ origin: window.location.origin }),
    });
    if (!res.ok) {
      let msg = 'Security check failed. Please reload the page.';
      try {
        const errJson = await res.json();
        if (errJson?.message) msg = errJson.message;
      } catch {
        // Ignore parse error
      }
      throw new SpidyApiError(msg, res.status);
    }
    const data = await res.json();
    if (!data?.ticket || !data?.clientKey || !data?.exp) {
      throw new SpidyApiError('Unable to initialize security session.', 403);
    }
    activeGuard = {
      ticket: String(data.ticket),
      clientKey: String(data.clientKey),
      exp: Number(data.exp),
    };
    return activeGuard;
  })();

  try {
    return await guardPromise;
  } finally {
    guardPromise = null;
  }
}

async function buildSignedGuardHeaders(
  method: string,
  pathname: string,
  forceRefresh = false
): Promise<Record<string, string>> {
  const guard = await ensureClientGuard(forceRefresh);
  const ts = String(Date.now());
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = bytesToHex(nonceBytes);
  const host = window.location.host.toLowerCase().replace(/:(80|443)$/, '');
  const canonical = `${method.toUpperCase()}:${pathname}:${ts}:${nonce}:${host}`;

  const keyBytes = hexToBytes(guard.clientKey);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    new TextEncoder().encode(canonical)
  );
  const sig = bytesToHex(new Uint8Array(sigBuf));

  return {
    'X-Requested-With': 'XMLHttpRequest',
    'X-SB-Guard': guard.ticket,
    'X-SB-Ts': ts,
    'X-SB-Nonce': nonce,
    'X-SB-Sig': sig,
  };
}

/**
 * Normalizes any media/PDF/HLS URL so that all content routes strictly through our same-origin
 * backend gateway (/api/v1/* or /api/media/*), blocking unsafe schemes and omitting master tokens.
 */
export function decorateMediaUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('file:')
  ) {
    return '';
  }

  try {
    const localOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost:3000';

    let urlObj: URL;
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      urlObj = new URL(trimmed);
      if (
        urlObj.pathname.startsWith('/api/v1/') ||
        urlObj.pathname.startsWith('/api/media/')
      ) {
        urlObj = new URL(`${urlObj.pathname}${urlObj.search}`, localOrigin);
      }
    } else if (trimmed.startsWith('/')) {
      urlObj = new URL(trimmed, localOrigin);
    } else {
      urlObj = new URL(`/api/v1/${trimmed.replace(/^\/+/, '')}`, localOrigin);
    }

    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      return '';
    }

    urlObj.searchParams.delete('token');
    return urlObj.toString();
  } catch {
    return '';
  }
}

export class SpidyApiError extends Error {
  status: number;
  needsGatewayAuth: boolean;
  gatewayUrl?: string;

  constructor(message: string, status = 500, needsGatewayAuth = false, gatewayUrl?: string) {
    super(message);
    this.name = 'SpidyApiError';
    this.status = status;
    this.needsGatewayAuth = needsGatewayAuth;
    this.gatewayUrl = gatewayUrl;
  }
}

async function parseAndCheckResponse(res: Response, skipAuthRedirect = false): Promise<any> {
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = null;
  }

  if (
    res.status === 401 ||
    data?.requireLogin === true ||
    data?.authRequired === true ||
    data?.status === 401
  ) {
    const errMsg =
      data?.message ||
      data?.error ||
      'Session expired or invalid credentials. Please sign in.';
    if (!skipAuthRedirect) {
      triggerUnauthorized();
    }
    throw new SpidyApiError(errMsg, 401);
  }

  if (!res.ok || data?.success === false) {
    const errMsg =
      data?.message ||
      data?.error ||
      (res.status === 404
        ? 'Requested content was not found.'
        : `Request failed (${res.status})`);
    throw new SpidyApiError(errMsg, res.status);
  }

  return data ?? { raw: text };
}

/**
 * Primary request helper:
 * Calls our same-origin Express backend (/api/v1/*) with signed anti-proxy proof headers
 * and keeps session tokens strictly in JS memory + HttpOnly cookies.
 */
export async function spidyRequest<T = any>(
  endpointPath: string,
  options: {
    method?: 'GET' | 'POST';
    params?: Record<string, string | number | undefined>;
    body?: Record<string, any>;
    skipAuthRedirect?: boolean;
  } = {}
): Promise<T> {
  const { method = 'GET', params = {}, body, skipAuthRedirect = false } = options;

  const cleanPath = endpointPath.replace(/^\/+/, '');
  const apiUrl = new URL(`/api/v1/${cleanPath}`, window.location.origin);

  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') {
      apiUrl.searchParams.set(k, String(v));
    }
  });

  const executeAttempt = async (forceRefreshGuard: boolean) => {
    const token = getStoredToken();
    const guardHeaders = await buildSignedGuardHeaders(
      method,
      apiUrl.pathname,
      forceRefreshGuard
    );
    const headers: Record<string, string> = {
      ...guardHeaders,
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    if (method !== 'GET' && body) {
      headers['Content-Type'] = 'application/json';
    }

    return fetch(apiUrl.toString(), {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      body: method !== 'GET' && body ? JSON.stringify(body) : undefined,
    });
  };

  let res = await executeAttempt(false);
  if (res.status === 403) {
    activeGuard = null;
    res = await executeAttempt(true);
  }

  return (await parseAndCheckResponse(res, skipAuthRedirect)) as T;
}

/**
 * Mints a short-lived, path-scoped media ticket for protected PDF or HLS video URLs
 */
export async function fetchMediaTicket(rawUrl: string): Promise<string> {
  const clean = decorateMediaUrl(rawUrl);
  if (!clean) return '';
  try {
    const u = new URL(clean, window.location.origin);
    if (u.origin !== window.location.origin) {
      return clean;
    }
    const isProtectedMediaPath =
      u.pathname.startsWith('/api/media/') ||
      u.pathname.startsWith('/api/v1/pdf/') ||
      u.pathname.startsWith('/api/v1/video/') ||
      u.pathname.startsWith('/api/v1/chunk/') ||
      u.pathname.startsWith('/api/v1/key/');
    if (!isProtectedMediaPath) {
      return clean;
    }
    if (u.searchParams.has('mt')) {
      return clean;
    }
    const res = await spidyRequest<{ success: boolean; url: string }>('/media-ticket', {
      method: 'POST',
      body: { url: `${u.pathname}${u.search}` },
    });
    return res?.url ? new URL(res.url, window.location.origin).toString() : clean;
  } catch {
    return clean;
  }
}

/**
 * Fetches a protected PDF over authenticated same-origin fetch() as a Blob
 */
export async function fetchSecuredPdfBlob(ticketOrPdfUrl: string): Promise<Blob> {
  const ticketUrl = await fetchMediaTicket(ticketOrPdfUrl);
  const token = getStoredToken();
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await fetch(ticketUrl, {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });
  if (res.status === 401) {
    triggerUnauthorized();
    throw new SpidyApiError('Please sign in to access this PDF.', 401);
  }
  if (!res.ok) {
    throw new SpidyApiError('Unable to load PDF document.', res.status);
  }
  return await res.blob();
}

/**
 * Checks backend connection status
 */
export async function checkBackendHealth(): Promise<{ ok: boolean; connected: boolean }> {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) return { ok: false, connected: false };
    const data = await res.json();
    return { ok: Boolean(data?.ok), connected: Boolean(data?.ok) };
  } catch {
    return { ok: false, connected: false };
  }
}

/**
 * Cleans mobile numbers (+91 / 0 prefix / spaces / dashes) while preserving email identifiers
 */
export function normalizeIdentifier(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes('@') || /[a-zA-Z]/.test(trimmed)) {
    return trimmed;
  }
  const digitsOnly = trimmed.replace(/\D/g, '');
  if (digitsOnly.length === 12 && digitsOnly.startsWith('91')) {
    return digitsOnly.slice(2);
  }
  if (digitsOnly.length === 11 && digitsOnly.startsWith('0')) {
    return digitsOnly.slice(1);
  }
  if (digitsOnly.length === 10) {
    return digitsOnly;
  }
  return trimmed;
}

// ============================================================================
// ENDPOINT IMPLEMENTATIONS & RESPONSE NORMALIZERS
// ============================================================================

/**
 * [A] STUDENT LOGIN API
 * POST /login -> Body: { identifier, password }
 */
export async function loginStudent(
  identifier: string,
  password: string
): Promise<{ token: string; user: StudentUser; workingBatchCount?: number; message?: string }> {
  const cleanedIdentifier = normalizeIdentifier(identifier);

  const res = await spidyRequest<any>('/login', {
    method: 'POST',
    body: {
      identifier: cleanedIdentifier,
      password,
    },
    skipAuthRedirect: true,
  });

  const token = res?.token || res?.sessionToken || res?.data?.token;
  if (!token || res?.success === false) {
    throw new SpidyApiError(
      res?.message || res?.error || 'Login failed. Please check your credentials.',
      401
    );
  }

  const rawUser = res?.user || res?.data?.user || {};
  const user: StudentUser = {
    userid: String(rawUser.userid || rawUser.id || cleanedIdentifier),
    name: rawUser.name || rawUser.username || 'Student',
    phone: rawUser.phone || (/^\d+$/.test(cleanedIdentifier) ? cleanedIdentifier : undefined),
    email: rawUser.email || (cleanedIdentifier.includes('@') ? cleanedIdentifier : undefined),
    authenticated: true,
    ownedBatchCount: Number(rawUser.ownedBatchCount ?? rawUser.ownedBatchIds?.length ?? 0),
    ownedBatchIds: Array.isArray(rawUser.ownedBatchIds)
      ? rawUser.ownedBatchIds.map((id: any) => String(id))
      : [],
  };

  saveSession(token, user);

  return {
    token,
    user,
    workingBatchCount: res?.workingBatchCount,
    message: res?.message,
  };
}

/**
 * [B] SESSION VERIFY / CURRENT USER PROFILE API
 * GET /me
 */
export async function fetchCurrentUser(skipAuthRedirect = false): Promise<StudentUser> {
  const res = await spidyRequest<any>('/me', { method: 'GET', skipAuthRedirect });
  if (res?.authenticated === false || res?.requireLogin === true || res?.authRequired === true) {
    if (!skipAuthRedirect) {
      triggerUnauthorized();
    }
    throw new SpidyApiError('Session is no longer authenticated.', 401);
  }

  const rawUser = res?.user || res?.data || res;
  const existing = getStoredUser();
  const user: StudentUser = {
    userid: String(rawUser?.userid || rawUser?.id || existing?.userid || ''),
    name: rawUser?.name || existing?.name || 'Student',
    phone: rawUser?.phone || existing?.phone,
    email: rawUser?.email || existing?.email,
    authenticated: true,
    ownedBatchCount: Number(
      rawUser?.ownedBatchCount ??
        rawUser?.ownedBatchIds?.length ??
        existing?.ownedBatchCount ??
        0
    ),
    ownedBatchIds: Array.isArray(rawUser?.ownedBatchIds)
      ? rawUser.ownedBatchIds.map((id: any) => String(id))
      : existing?.ownedBatchIds || [],
  };

  const existingToken = getStoredToken();
  const returnedToken = res?.sessionToken || res?.token;
  const token =
    typeof returnedToken === 'string' && returnedToken.startsWith('sb1.')
      ? returnedToken
      : existingToken;
  if (token) {
    saveSession(token, user);
  }
  return user;
}

/**
 * [C] LOGOUT API
 * POST /logout
 */
export async function logoutStudent(): Promise<void> {
  try {
    await spidyRequest('/logout', { method: 'POST', skipAuthRedirect: true });
  } catch {
    // Ignore network errors on logout and clear local session
  } finally {
    clearSession();
  }
}

function normalizeBatch(raw: any, ownedIdsSet: Set<string>, isNewFlag = false): BatchItem {
  const id = String(raw?.id ?? raw?.course_id ?? raw?.batch_id ?? '');
  return {
    id,
    title: String(raw?.title ?? raw?.Title ?? raw?.name ?? `Batch #${id}`),
    thumbnail: decorateMediaUrl(raw?.thumbnail ?? raw?.image ?? raw?.cover_image ?? ''),
    start_date: raw?.start_date ?? raw?.startDate,
    end_date: raw?.end_date ?? raw?.endDate,
    addedAt: typeof raw?.addedAt === 'number' ? raw.addedAt : undefined,
    isOwned: ownedIdsSet.has(id) || Boolean(raw?.isOwned),
    isNew: isNewFlag || Boolean(raw?.isNew),
  };
}

/**
 * [D] ALL BATCHES & MY BATCHES CATALOG API
 * GET /batches
 */
export async function fetchBatchesCatalog(): Promise<BatchesResponse> {
  const res = await spidyRequest<any>('/batches', { method: 'GET', skipAuthRedirect: true });
  const user = getStoredUser();
  const ownedIdsSet = new Set<string>(user?.ownedBatchIds || []);

  const rawMyBatches: any[] = Array.isArray(res?.myBatches) ? res.myBatches : [];
  rawMyBatches.forEach((b) => {
    const bid = String(b?.id ?? b?.course_id ?? '');
    if (bid) ownedIdsSet.add(bid);
  });

  const rawNewBatches: any[] = Array.isArray(res?.new) ? res.new : [];
  const newIdsSet = new Set<string>();
  rawNewBatches.forEach((b) => {
    const bid = String(b?.id ?? b?.course_id ?? '');
    if (bid) newIdsSet.add(bid);
  });

  const rawAll: any[] = Array.isArray(res?.batches)
    ? res.batches
    : Array.isArray(res?.data)
    ? res.data
    : Array.isArray(res)
    ? res
    : [];

  const allBatches = rawAll.map((item) =>
    normalizeBatch(item, ownedIdsSet, newIdsSet.has(String(item?.id ?? '')))
  );

  const myBatches =
    rawMyBatches.length > 0
      ? rawMyBatches.map((item) => normalizeBatch(item, ownedIdsSet))
      : allBatches.filter((b) => b.isOwned);

  const newBatches =
    rawNewBatches.length > 0
      ? rawNewBatches.map((item) => normalizeBatch(item, ownedIdsSet, true))
      : allBatches.filter((b) => b.isNew);

  const allIds = new Set(allBatches.map((b) => b.id));
  myBatches.forEach((mb) => {
    if (mb.id && !allIds.has(mb.id)) {
      allBatches.unshift(mb);
      allIds.add(mb.id);
    }
  });

  return {
    allBatches,
    myBatches,
    newBatches,
    workingCount: Number(res?.workingCount ?? allBatches.length),
  };
}

/**
 * Extracts and deduplicates all attached PDFs from a lecture/folder item
 * (handles attached_pdfs[], pdf_link, pdf_link2, pdf_url)
 */
export function extractAttachedPdfs(raw: any): AttachedPdf[] {
  const result: AttachedPdf[] = [];
  const seenUrls = new Set<string>();

  const addPdf = (label: string, rawUrl?: string | null) => {
    if (!rawUrl || typeof rawUrl !== 'string') return;
    const url = decorateMediaUrl(rawUrl);
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    result.push({ label: label || 'Class Notes PDF', url });
  };

  if (Array.isArray(raw?.attached_pdfs)) {
    raw.attached_pdfs.forEach((p: any, idx: number) => {
      if (typeof p === 'string') {
        addPdf(`Class Notes ${idx + 1}`, p);
      } else if (p && typeof p === 'object') {
        addPdf(
          p.label || p.title || p.name || `Class Notes ${idx + 1}`,
          p.url || p.pdf_url || p.link
        );
      }
    });
  }

  if (raw?.pdf_link) {
    addPdf('Class Notes', raw.pdf_link);
  }
  if (raw?.decoded_pdf_link) {
    addPdf('Class Notes', raw.decoded_pdf_link);
  }
  if (raw?.pdf_link2) {
    addPdf('Study Material / PDF 2', raw.pdf_link2);
  }
  if (raw?.decoded_pdf_link2) {
    addPdf('Study Material / PDF 2', raw.decoded_pdf_link2);
  }
  if (raw?.pdf_url) {
    addPdf(raw?.Title || raw?.title || 'Document PDF', raw.pdf_url);
  }

  return result;
}

function formatDurationLabel(rawDuration: any): string | undefined {
  if (!rawDuration) return undefined;
  const str = String(rawDuration).trim();
  if (!str) return undefined;
  if (/^\d+$/.test(str)) {
    const totalSec = Number(str);
    if (totalSec <= 0) return undefined;
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }
  return str;
}

function parseClassTimestampMs(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  const str = String(raw).trim();
  if (!str) return undefined;
  if (/^\d{10,13}$/.test(str)) {
    const num = Number(str);
    return str.length <= 10 ? num * 1000 : num;
  }
  // Handle DD-MM-YYYY or DD/MM/YYYY with optional HH:mm(:ss)? (AM/PM)?
  const dmyMatch = str.match(
    /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i
  );
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]) - 1;
    const year = Number(dmyMatch[3]);
    let hour = dmyMatch[4] ? Number(dmyMatch[4]) : 0;
    const minute = dmyMatch[5] ? Number(dmyMatch[5]) : 0;
    const second = dmyMatch[6] ? Number(dmyMatch[6]) : 0;
    const ampm = dmyMatch[7]?.toUpperCase();
    if (ampm === 'PM' && hour < 12) hour += 12;
    if (ampm === 'AM' && hour === 12) hour = 0;
    const ms = new Date(year, month, day, hour, minute, second).getTime();
    return Number.isFinite(ms) ? ms : undefined;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseDurationMs(rawDuration: unknown): number | undefined {
  if (!rawDuration) return undefined;
  const str = String(rawDuration).trim();
  if (!str) return undefined;
  if (/^\d+$/.test(str)) {
    const sec = Number(str);
    return sec > 0 ? sec * 1000 : undefined;
  }
  const hms = str.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
  if (hms) {
    if (hms[3] !== undefined) {
      return (Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3])) * 1000;
    }
    return (Number(hms[1]) * 60 + Number(hms[2])) * 1000;
  }
  return undefined;
}

function detectExplicitLiveStatus(raw: any): 'live' | 'upcoming' | 'completed' | undefined {
  if (raw?.is_live === true || raw?.isLive === true || raw?.is_live === 1 || raw?.live === true) {
    return 'live';
  }
  const statusStr = String(
    raw?.live_status ?? raw?.liveStatus ?? raw?.class_status ?? raw?.status ?? ''
  )
    .trim()
    .toLowerCase();
  if (!statusStr) return undefined;
  if (
    statusStr === 'live' ||
    statusStr === 'running' ||
    statusStr === 'started' ||
    statusStr === 'ongoing' ||
    statusStr === 'streaming'
  ) {
    return 'live';
  }
  if (
    statusStr === 'upcoming' ||
    statusStr === 'scheduled' ||
    statusStr === 'not_started' ||
    statusStr === 'pending'
  ) {
    return 'upcoming';
  }
  if (
    statusStr === 'ended' ||
    statusStr === 'completed' ||
    statusStr === 'previous' ||
    statusStr === 'recorded' ||
    statusStr === 'finished' ||
    statusStr === 'past'
  ) {
    return 'completed';
  }
  return undefined;
}

function normalizeFolderContentItem(
  raw: any,
  forcedType?: 'FOLDER' | 'VIDEO' | 'PDF',
  defaultLiveStatus?: 'live' | 'upcoming' | 'completed'
): FolderContentItem {
  const rawType = String(forcedType || raw?.material_type || raw?.type || '').toUpperCase();

  let materialType: 'FOLDER' | 'VIDEO' | 'PDF' = 'VIDEO';
  if (rawType.includes('FOLDER') || rawType === 'DIR' || raw?.is_folder) {
    materialType = 'FOLDER';
  } else if (rawType.includes('PDF') || rawType.includes('DOC') || rawType.includes('NOTE')) {
    materialType = 'PDF';
  } else if (rawType.includes('VIDEO') || rawType.includes('LECTURE') || rawType.includes('LIVE')) {
    materialType = 'VIDEO';
  } else if (
    raw?.stream_url ||
    raw?.decoded_video_link ||
    raw?.player_url ||
    raw?.file_link ||
    raw?.duration ||
    raw?.video_id
  ) {
    materialType = 'VIDEO';
  } else if (
    (raw?.pdf_url || raw?.pdf_link) &&
    !raw?.stream_url &&
    !raw?.decoded_video_link &&
    !raw?.file_link
  ) {
    materialType = 'PDF';
  } else {
    materialType = 'FOLDER';
  }

  const attachedPdfs = extractAttachedPdfs(raw);

  const rawQualities: any[] = Array.isArray(raw?.qualities)
    ? raw.qualities
    : Array.isArray(raw?.streams)
    ? raw.streams
    : [];

  const qualities: StreamQuality[] = rawQualities
    .map((q: any) => ({
      quality: String(q?.quality || q?.label || 'Auto'),
      url: decorateMediaUrl(q?.url || q?.stream_url || ''),
    }))
    .filter((q) => Boolean(q.url));

  const streamUrl = decorateMediaUrl(
    raw?.stream_url ||
      raw?.decoded_video_link ||
      raw?.player_url ||
      raw?.file_link ||
      qualities[0]?.url ||
      ''
  );

  const pdfUrl = decorateMediaUrl(
    raw?.pdf_url || raw?.pdf_link || raw?.decoded_pdf_link || attachedPdfs[0]?.url || ''
  );

  const startTimeMs = parseClassTimestampMs(
    raw?.start_time ??
      raw?.startTime ??
      raw?.start_timestamp ??
      raw?.strtotime ??
      raw?.scheduled_at ??
      raw?.live_at ??
      raw?.start_date ??
      raw?.date_and_time ??
      raw?.date
  );
  const explicitEndMs = parseClassTimestampMs(
    raw?.end_time ?? raw?.endTime ?? raw?.end_timestamp ?? raw?.end_date
  );
  const durMs = parseDurationMs(raw?.duration);
  const endTimeMs =
    explicitEndMs ?? (startTimeMs && durMs ? startTimeMs + durMs : undefined);
  const liveStatus = detectExplicitLiveStatus(raw) ?? defaultLiveStatus;

  const itemId = String(raw?.id ?? raw?.video_id ?? raw?.folder_id ?? '');
  let lectureThumb = decorateMediaUrl(raw?.thumbnail ?? raw?.image ?? '');
  if (
    lectureThumb &&
    (lectureThumb.includes('/api/v1/img/') || lectureThumb.includes('/api/media/img/')) &&
    !lectureThumb.includes('/img/b_')
  ) {
    try {
      const thumbUrlObj = new URL(lectureThumb, window.location.origin);
      thumbUrlObj.searchParams.set('lec', itemId || 'v');
      thumbUrlObj.searchParams.set('_cb', '4');
      lectureThumb = thumbUrlObj.toString();
    } catch {
      // Keep original decorated thumbnail if URL parsing fails
    }
  }

  return {
    id: itemId,
    title: String(raw?.Title ?? raw?.title ?? raw?.name ?? 'Untitled Item'),
    material_type: materialType,
    thumbnail: lectureThumb,
    duration: formatDurationLabel(raw?.duration),
    date_and_time:
      raw?.date_and_time ?? raw?.start_time ?? raw?.date ?? raw?.published_at ?? undefined,
    stream_url: streamUrl || undefined,
    qualities: qualities.length > 0 ? qualities : undefined,
    pdf_url: pdfUrl || undefined,
    attached_pdfs: attachedPdfs,
    live_status: liveStatus,
    start_time_ms: startTimeMs,
    end_time_ms: endTimeMs,
  };
}

function getFolderCacheKey(courseId: string, parentId = '-1', start = 0): string {
  return `${courseId}::${parentId}::${start}`;
}

export function getCachedFolderContents(
  _courseId: string,
  _parentId = '-1',
  _start = 0
): FolderContentItem[] | null {
  return null;
}

/**
 * [E] BATCH FOLDER & LECTURE CONTENTS API
 * Always fetches live from server for the exact course_id + parent_id (no local storage cache).
 * GET /folder?course_id={COURSE_ID}&parent_id={PARENT_ID}&start=0
 */
export async function fetchBatchFolderContents(
  courseId: string,
  parentId = '-1',
  start = 0,
  _forceRefresh = false
): Promise<FolderContentItem[]> {
  const cacheKey = getFolderCacheKey(courseId, parentId, start);
  const existingInFlight = inFlightFolderFetches.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const task = (async () => {
    const res = await spidyRequest<any>('/folder', {
      method: 'GET',
      params: {
        course_id: courseId,
        parent_id: parentId,
        start,
      },
    });

    const items: FolderContentItem[] = [];

    if (Array.isArray(res?.data)) {
      res.data.forEach((item: any) => {
        if (item && typeof item === 'object') {
          items.push(normalizeFolderContentItem(item));
        }
      });
    } else if (Array.isArray(res)) {
      res.forEach((item: any) => {
        if (item && typeof item === 'object') {
          items.push(normalizeFolderContentItem(item));
        }
      });
    } else {
      if (Array.isArray(res?.folders)) {
        res.folders.forEach((f: any) => {
          if (f && typeof f === 'object') {
            items.push(normalizeFolderContentItem(f, 'FOLDER'));
          }
        });
      }
      if (Array.isArray(res?.videos)) {
        res.videos.forEach((v: any) => {
          if (v && typeof v === 'object') {
            items.push(normalizeFolderContentItem(v, 'VIDEO'));
          }
        });
      }
      if (Array.isArray(res?.pdfs)) {
        res.pdfs.forEach((p: any) => {
          if (p && typeof p === 'object') {
            items.push(normalizeFolderContentItem(p, 'PDF'));
          }
        });
      }
    }

    return items;
  })();

  inFlightFolderFetches.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightFolderFetches.delete(cacheKey);
  }
}

export function prefetchFolderContents(
  _courseId: string,
  _parentId = '-1',
  _start = 0
): void {
  // Disabled client background prefetching so folders always load cleanly per active batch on demand
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function isWithinLastOneDay(item: FolderContentItem, nowMs: number): boolean {
  const refTimeMs =
    item.end_time_ms ??
    item.start_time_ms ??
    parseClassTimestampMs(item.date_and_time);
  if (typeof refTimeMs === 'number' && Number.isFinite(refTimeMs) && refTimeMs > 0) {
    return nowMs - refTimeMs <= ONE_DAY_MS;
  }
  const label = (item.date_and_time || '').toLowerCase();
  if (label) {
    if (
      label.includes('days ago') ||
      label.includes('week') ||
      label.includes('month') ||
      label.includes('year')
    ) {
      return false;
    }
    const dayAgoMatch = label.match(/(\d+)\s*d(?:ay)?s?\s*ago/);
    if (dayAgoMatch && Number(dayAgoMatch[1]) > 1) {
      return false;
    }
  }
  return true;
}

/**
 * Re-classifies Live / Upcoming / Previous classes dynamically by status and current time
 * so upcoming classes automatically move to Live when they start, ended classes move to Previous immediately,
 * and Previous retains only the last 1 day (24 hours) of recorded classes.
 */
export function classifyLiveClasses(
  data: LiveClassesResponse,
  nowMs = Date.now()
): LiveClassesResponse {
  const liveMap = new Map<string, FolderContentItem>();
  const upcomingMap = new Map<string, FolderContentItem>();
  const completedMap = new Map<string, FolderContentItem>();

  const addCompletedIfOneDay = (key: string, item: FolderContentItem) => {
    const withStatus: FolderContentItem = {
      ...item,
      live_status: 'completed',
      end_time_ms: item.end_time_ms ?? nowMs,
    };
    if (isWithinLastOneDay(withStatus, nowMs)) {
      completedMap.set(key, withStatus);
    }
  };

  const placeItem = (item: FolderContentItem, fallbackBucket: 'live' | 'upcoming' | 'completed') => {
    const key = item.id || item.title;
    const bucket: 'live' | 'upcoming' | 'completed' = item.live_status || fallbackBucket;

    if (bucket === 'completed') {
      if (isWithinLastOneDay(item, nowMs)) {
        completedMap.set(key, { ...item, live_status: 'completed' });
      }
      return;
    }

    if (bucket === 'live') {
      if (item.end_time_ms && nowMs >= item.end_time_ms) {
        addCompletedIfOneDay(key, item);
      } else {
        liveMap.set(key, { ...item, live_status: 'live' });
      }
      return;
    }

    // Upcoming: auto-promote to Live when start time is reached (or to Previous if already past end time)
    if (item.start_time_ms && nowMs >= item.start_time_ms) {
      if (item.end_time_ms && nowMs >= item.end_time_ms) {
        addCompletedIfOneDay(key, item);
      } else {
        liveMap.set(key, { ...item, live_status: 'live' });
      }
      return;
    }

    upcomingMap.set(key, { ...item, live_status: 'upcoming' });
  };

  data.live.forEach((item) => placeItem(item, 'live'));
  data.upcoming.forEach((item) => {
    const key = item.id || item.title;
    if (!liveMap.has(key)) placeItem(item, 'upcoming');
  });
  data.completed.forEach((item) => {
    const key = item.id || item.title;
    if (!liveMap.has(key) && !upcomingMap.has(key)) {
      placeItem(item, 'completed');
    }
  });

  const live = Array.from(liveMap.values());
  const upcoming = Array.from(upcomingMap.values());
  const completed = Array.from(completedMap.values());

  return {
    live,
    upcoming,
    completed,
    totalPrevious: completed.length,
  };
}

/**
 * [F] LIVE, UPCOMING & PREVIOUS CLASSES API
 * GET /live?course_id={COURSE_ID}&type=0
 */
export async function fetchLiveClasses(courseId: string): Promise<LiveClassesResponse> {
  const res = await spidyRequest<any>('/live', {
    method: 'GET',
    params: {
      course_id: courseId,
      type: 0,
    },
  });

  const rawLive: any[] = Array.isArray(res?.live) ? res.live : [];
  const rawUpcoming: any[] = Array.isArray(res?.upcoming) ? res.upcoming : [];
  const rawPrevious: any[] = Array.isArray(res?.previous)
    ? res.previous
    : Array.isArray(res?.completed)
    ? res.completed
    : [];

  const liveList = rawLive.map((item) => normalizeFolderContentItem(item, 'VIDEO', 'live'));
  const upcomingList = rawUpcoming.map((item) =>
    normalizeFolderContentItem(item, 'VIDEO', 'upcoming')
  );
  const completedList = rawPrevious.map((item) =>
    normalizeFolderContentItem(item, 'VIDEO', 'completed')
  );

  // If upstream returned a flat res.data array, classify each item by its status/timestamp
  if (Array.isArray(res?.data)) {
    res.data.forEach((item: any) => {
      const normalized = normalizeFolderContentItem(item, 'VIDEO', 'completed');
      if (normalized.live_status === 'live') {
        liveList.push(normalized);
      } else if (normalized.live_status === 'upcoming') {
        upcomingList.push(normalized);
      } else {
        completedList.push(normalized);
      }
    });
  }

  return classifyLiveClasses({
    live: liveList,
    upcoming: upcomingList,
    completed: completedList,
    totalPrevious: Number(res?.totalPrevious ?? completedList.length),
  });
}

/**
 * [G] VIDEO STREAM & MEDIA DETAILS API
 * Always fetches directly from server for the exact course_id + video_id.
 * GET /media?course_id={COURSE_ID}&video_id={VIDEO_ID}
 */
export async function fetchMediaDetails(
  courseId: string,
  videoId: string
): Promise<MediaDetailsResponse> {
  const res = await spidyRequest<any>('/media', {
    method: 'GET',
    params: {
      course_id: courseId,
      video_id: videoId,
    },
  });

  const payload = res?.data || res;
  const rawStreams: any[] = Array.isArray(payload?.streams)
    ? payload.streams
    : Array.isArray(payload?.qualities)
    ? payload.qualities
    : [];

  const streams: StreamQuality[] = rawStreams
    .map((s: any) => ({
      quality: String(s?.quality || s?.label || 'Auto'),
      url: decorateMediaUrl(s?.url || s?.stream_url || ''),
    }))
    .filter((s) => Boolean(s.url));

  const mainStreamUrl = decorateMediaUrl(
    payload?.decoded_video_link ||
      payload?.player_url ||
      payload?.file_link ||
      payload?.stream_url ||
      payload?.url ||
      streams[0]?.url ||
      ''
  );

  if (mainStreamUrl && streams.length === 0) {
    streams.push({ quality: 'Auto (HLS)', url: mainStreamUrl });
  }

  return {
    success: Boolean(payload?.success ?? true),
    video_id: String(payload?.video_id ?? videoId),
    course_id: String(payload?.course_id ?? courseId),
    title: String(payload?.title ?? payload?.Title ?? 'Lecture Video'),
    stream_url: mainStreamUrl,
    streams,
    attached_pdfs: extractAttachedPdfs(payload),
  };
}

export function prefetchMediaDetails(_courseId: string, _videoId: string): void {
  // Disabled so lecture details always fetch cleanly on demand for the active lecture
}

/**
 * [H] ALL E-BOOKS & BOOKS LIBRARY API
 * GET /ebooks (or GET /ebooks?course_id={COURSE_ID})
 */
export async function fetchEbooksLibrary(courseId?: string): Promise<EbookItem[]> {
  const res = await spidyRequest<any>('/ebooks', {
    method: 'GET',
    params: courseId ? { course_id: courseId } : {},
  });

  const items: EbookItem[] = [];

  const mapEbook = (raw: any, sourceType: 'ebook' | 'note' = 'ebook'): EbookItem => {
    const pdfUrl = decorateMediaUrl(
      raw?.pdf_url || raw?.pdf_link || raw?.url || raw?.attached_pdfs?.[0]?.url || ''
    );
    return {
      id: String(raw?.id ?? raw?.ebook_id ?? Math.random().toString(36).slice(2)),
      title: String(raw?.title ?? raw?.Title ?? raw?.name ?? 'Study Book'),
      category: String(
        raw?.category ?? (sourceType === 'note' ? 'Class Notes' : 'General Study')
      ),
      thumbnail: decorateMediaUrl(raw?.thumbnail ?? raw?.image ?? ''),
      pages: raw?.pages ? Number(raw.pages) : undefined,
      file_size: raw?.file_size ? String(raw.file_size) : undefined,
      pdf_url: pdfUrl,
      sourceType,
    };
  };

  if (Array.isArray(res?.data)) {
    res.data.forEach((b: any) => items.push(mapEbook(b, 'ebook')));
  }
  if (Array.isArray(res?.ebooks)) {
    res.ebooks.forEach((b: any) => items.push(mapEbook(b, 'ebook')));
  }
  if (Array.isArray(res?.notes)) {
    res.notes.forEach((n: any) => items.push(mapEbook(n, 'note')));
  }
  if (Array.isArray(res) && items.length === 0) {
    res.forEach((b: any) => items.push(mapEbook(b, 'ebook')));
  }

  return items;
}

/**
 * [I.1] GET TEST SERIES SUBJECTS
 * GET /test-series?course_id={COURSE_ID}&start=0
 */
export async function fetchTestSeriesSubjects(courseId?: string): Promise<TestSeriesSubject[]> {
  const res = await spidyRequest<any>('/test-series', {
    method: 'GET',
    params: {
      course_id: courseId,
      start: 0,
    },
  });

  const rawList: any[] = Array.isArray(res?.data)
    ? res.data
    : Array.isArray(res?.subjects)
    ? res.subjects
    : Array.isArray(res?.test_series)
    ? res.test_series
    : Array.isArray(res)
    ? res
    : [];

  return rawList.map((item: any, idx: number) => ({
    id: String(item?.id ?? item?.subject_id ?? item?.test_series_id ?? idx + 1),
    title: String(item?.title ?? item?.Title ?? item?.name ?? `Test Series #${idx + 1}`),
    total_tests:
      item?.total_tests !== undefined
        ? Number(item.total_tests)
        : item?.test_count !== undefined
        ? Number(item.test_count)
        : undefined,
    description: item?.description ?? item?.subtitle,
  }));
}

/**
 * [I.2] GET MOCK TESTS LIST IN A SUBJECT / SERIES
 * GET /test-series-titles?subject_id={ID}&test_series_id={ID}&course_id={COURSE_ID}
 */
export async function fetchTestSeriesTitles(
  subjectOrSeriesId: string,
  courseId?: string
): Promise<MockTestTitle[]> {
  const res = await spidyRequest<any>('/test-series-titles', {
    method: 'GET',
    params: {
      subject_id: subjectOrSeriesId,
      test_series_id: subjectOrSeriesId,
      course_id: courseId,
    },
  });

  const rawList: any[] = Array.isArray(res?.data)
    ? res.data
    : Array.isArray(res?.titles)
    ? res.titles
    : Array.isArray(res?.tests)
    ? res.tests
    : Array.isArray(res)
    ? res
    : [];

  return rawList.map((item: any, idx: number) => ({
    id: String(item?.id ?? item?.test_id ?? idx + 1),
    title: String(item?.title ?? item?.Title ?? item?.test_name ?? `Mock Test #${idx + 1}`),
    questions_count:
      item?.questions_count !== undefined
        ? Number(item.questions_count)
        : item?.total_questions !== undefined
        ? Number(item.total_questions)
        : undefined,
    duration_minutes:
      item?.duration_minutes !== undefined
        ? Number(item.duration_minutes)
        : item?.time !== undefined
        ? Number(item.time)
        : undefined,
    max_marks:
      item?.max_marks !== undefined
        ? Number(item.max_marks)
        : item?.total_marks !== undefined
        ? Number(item.total_marks)
        : undefined,
    is_free: Boolean(item?.is_free),
  }));
}

/**
 * [I.3] GET FULL MOCK TEST QUESTIONS & SOLUTIONS
 * GET /test-detail?test_id={TEST_ID}&test_series_id={SERIES_ID}&course_id={COURSE_ID}
 */
export async function fetchMockTestDetail(
  testId: string,
  seriesId?: string,
  courseId?: string
): Promise<MockTestDetail> {
  const res = await spidyRequest<any>('/test-detail', {
    method: 'GET',
    params: {
      test_id: testId,
      test_series_id: seriesId,
      course_id: courseId,
    },
  });

  const payload = res?.data && !Array.isArray(res.data) ? res.data : res;
  const rawQuestions: any[] = Array.isArray(payload?.questions)
    ? payload.questions
    : Array.isArray(res?.data)
    ? res.data
    : Array.isArray(res)
    ? res
    : [];

  const questions: MockTestQuestion[] = rawQuestions.map((q: any, index: number) => {
    const options: Array<{ key: string; text: string }> = [];

    if (Array.isArray(q?.options)) {
      q.options.forEach((opt: any, oIdx: number) => {
        const key = String(opt?.key ?? opt?.id ?? String.fromCharCode(65 + oIdx));
        const text = String(opt?.text ?? opt?.value ?? opt?.option ?? opt);
        options.push({ key, text });
      });
    } else {
      const optA = q?.option_1 ?? q?.option_a ?? q?.option1 ?? q?.a;
      const optB = q?.option_2 ?? q?.option_b ?? q?.option2 ?? q?.b;
      const optC = q?.option_3 ?? q?.option_c ?? q?.option3 ?? q?.c;
      const optD = q?.option_4 ?? q?.option_d ?? q?.option4 ?? q?.d;
      const optE = q?.option_5 ?? q?.option_e ?? q?.option5 ?? q?.e;
      if (optA !== undefined && optA !== '') options.push({ key: 'A', text: String(optA) });
      if (optB !== undefined && optB !== '') options.push({ key: 'B', text: String(optB) });
      if (optC !== undefined && optC !== '') options.push({ key: 'C', text: String(optC) });
      if (optD !== undefined && optD !== '') options.push({ key: 'D', text: String(optD) });
      if (optE !== undefined && optE !== '') options.push({ key: 'E', text: String(optE) });
    }

    let correctRaw = String(q?.correct_option ?? q?.answer ?? q?.correct_answer ?? 'A').trim();
    if (correctRaw === '1') correctRaw = 'A';
    else if (correctRaw === '2') correctRaw = 'B';
    else if (correctRaw === '3') correctRaw = 'C';
    else if (correctRaw === '4') correctRaw = 'D';
    else if (correctRaw === '5') correctRaw = 'E';
    else correctRaw = correctRaw.toUpperCase();

    return {
      id: String(q?.id ?? q?.question_id ?? index + 1),
      question_number: index + 1,
      question_text: String(
        q?.question ?? q?.question_text ?? q?.title ?? `Question ${index + 1}`
      ),
      options,
      correct_option: correctRaw,
      solution_text: q?.solution ?? q?.solution_text ?? q?.explanation ?? undefined,
      positive_marks: Number(q?.positive_marks ?? q?.marks ?? 2),
      negative_marks: Number(q?.negative_marks ?? 0.5),
    };
  });

  return {
    test_id: String(payload?.test_id ?? payload?.id ?? testId),
    title: String(payload?.title ?? payload?.test_name ?? `Mock Test #${testId}`),
    duration_minutes: Number(payload?.duration_minutes ?? payload?.time ?? 60),
    total_marks: Number(
      payload?.total_marks ??
        questions.reduce((acc, q) => acc + (q.positive_marks || 2), 0)
    ),
    questions,
  };
}

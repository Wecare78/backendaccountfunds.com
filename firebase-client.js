import DEFAULT_CLOUD_CONFIG from './cloud-config.js';

const NS = 'af_p2_';
const k = (name) => `${NS}${name}`;
const CLOUD_CFG_STORAGE_KEY = k('cloud_config');
const ADMIN_TOKEN_KEY = k('admin_token');

const COLLECTIONS = {
  users: 'af_p2_users',
  utrs: 'af_p2_utrs',
  activityLogs: 'af_p2_activityLogs',
  smsLogs: 'af_p2_smsLogs',
};

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

const safeNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

const safeId = (prefix) =>
  `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;

const sanitizeSafeId = (raw, prefix) =>
  (String(raw || safeId(prefix)).replace(/[^a-zA-Z0-9_-]/g, '-') || safeId(prefix)).slice(0, 120);

const toDocId = (u) =>
  (String(u || '').trim().replace(/[^a-zA-Z0-9_.-]/g, '_') || `user_${Date.now()}`).slice(0, 120);

function generateUniqueReferralCode(username) {
  const clean = String(username || '').trim();
  const alpha = clean.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3).padEnd(3, 'X');
  let h = 2166136261;
  const seed = clean.toLowerCase();
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const suffix = (h >>> 0).toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').padStart(5, '0').slice(-5);
  return `AF${alpha}${suffix}`.slice(0, 12);
}

// --------------------------------------------
// Cross-Tab Realtime Channel
// --------------------------------------------
let bc = null;
try {
  if (typeof BroadcastChannel !== 'undefined') {
    bc = new BroadcastChannel('af_p2_realtime_sync');
  }
} catch {
  bc = null;
}

const localListeners = new Set();

function notifyAllLocalListeners(reason = 'update') {
  localListeners.forEach((fn) => {
    try {
      fn(reason);
    } catch {}
  });
  try {
    window.dispatchEvent(new CustomEvent('af-p2-data-updated', { detail: { reason } }));
  } catch {}
}

function broadcastSyncEvent(reason = 'update') {
  notifyAllLocalListeners(reason);
  if (bc) {
    try {
      bc.postMessage({ type: 'af_p2_sync', reason, at: Date.now() });
    } catch {}
  }
}

if (bc) {
  bc.addEventListener('message', (evt) => {
    if (evt && evt.data && evt.data.type === 'af_p2_sync') {
      notifyAllLocalListeners(evt.data.reason || 'broadcast');
    }
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (evt) => {
    if (evt && evt.key && evt.key.startsWith(NS)) {
      notifyAllLocalListeners(`storage:${evt.key}`);
    }
  });
}

// --------------------------------------------
// Local Browser Cache Helpers (af_p2_*)
// --------------------------------------------
function readJson(storageKey, fallback) {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

const lastWrittenJsonCache = new Map();

function writeJson(storageKey, val) {
  try {
    const serialized = JSON.stringify(val);
    if (lastWrittenJsonCache.get(storageKey) === serialized) return;
    lastWrittenJsonCache.set(storageKey, serialized);
    localStorage.setItem(storageKey, serialized);
  } catch {}
}

function getLocalUsersMap() {
  const m = readJson(k('users'), {});
  return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
}

function saveLocalUsersMap(usersMap) {
  writeJson(k('users'), usersMap || {});
}

function getLocalUtrs() {
  const arr = readJson(k('admin_withdrawals'), []);
  return Array.isArray(arr) ? arr : [];
}

function saveLocalUtrs(list) {
  writeJson(k('admin_withdrawals'), Array.isArray(list) ? list.slice(0, 300) : []);
}

function getLocalActivityLogs() {
  const arr = readJson(k('admin_activity_logs'), []);
  return Array.isArray(arr) ? arr : [];
}

function saveLocalActivityLogs(list) {
  writeJson(k('admin_activity_logs'), Array.isArray(list) ? list.slice(0, 500) : []);
}

function getLocalSmsLogs() {
  const arr = readJson(k('admin_sms_logs'), []);
  return Array.isArray(arr) ? arr : [];
}

function saveLocalSmsLogs(list) {
  writeJson(k('admin_sms_logs'), Array.isArray(list) ? list.slice(0, 300) : []);
}

function findLocalUser(identifier) {
  const cleanId = String(identifier || '').trim();
  if (!cleanId) return null;
  const users = getLocalUsersMap();
  if (users[cleanId]) return users[cleanId];
  const digits = cleanId.replace(/\D/g, '').slice(-10);
  for (const u of Object.values(users)) {
    if (!u) continue;
    if (String(u.username || '').toLowerCase() === cleanId.toLowerCase()) return u;
    if (digits.length === 10 && (u.mobile === digits || u.accountDetails?.contactNumber === digits)) {
      return u;
    }
  }
  return null;
}

function pushLocalActivity(username, actionType, details, category = 'general', status = 'success', mobileOverride = '') {
  const cleanUname = String(username || '').trim();
  if (!cleanUname || cleanUname === 'demo') return null;
  const users = getLocalUsersMap();
  const userObj = users[cleanUname] || {};
  const id = sanitizeSafeId(safeId('ACT'), 'ACT');
  const entry = {
    id,
    username: cleanUname.slice(0, 64),
    mobile: String(mobileOverride || userObj.mobile || userObj.accountDetails?.contactNumber || '').slice(0, 20),
    actionType: String(actionType || 'event').slice(0, 48),
    category: String(category || 'general').slice(0, 48),
    details: String(details || '').slice(0, 490),
    status: String(status || 'success').slice(0, 32),
    timestamp: new Date().toISOString().slice(0, 64),
  };
  const logs = getLocalActivityLogs();
  if (!logs.some((l) => l && l.id === id)) {
    logs.unshift(entry);
    saveLocalActivityLogs(logs);
  }
  return entry;
}

function syncUserStatsToLocalKeys(user) {
  if (!user || !user.username) return;
  const uname = user.username;
  if (user.balance !== undefined) localStorage.setItem(k(`balance_${uname}`), String(safeNum(user.balance)));
  if (user.commission !== undefined) localStorage.setItem(k(`commission_${uname}`), String(safeNum(user.commission)));
  if (Array.isArray(user.transactions)) {
    localStorage.setItem(k(`transactions_${uname}`), JSON.stringify(user.transactions));
    let crSum = 0;
    user.transactions.forEach((t) => {
      if (t && t.type !== 'debit') crSum += safeNum(t.amount);
    });
    const resolvedCr = Math.max(crSum, safeNum(user.balance));
    localStorage.setItem(k(`totalCredits_${uname}`), String(resolvedCr));
  } else if (user.balance !== undefined) {
    localStorage.setItem(k(`totalCredits_${uname}`), String(safeNum(user.balance)));
  }
  if (user.activationCode) {
    localStorage.setItem(k(`activationCode_${uname}`), String(user.activationCode));
  }
  const curVer = Math.floor(safeNum(localStorage.getItem(k(`run_cycle_version_${uname}`))));
  const nextVer = Math.floor(safeNum(user.runCycleVersion));
  if (nextVer > curVer) {
    localStorage.setItem(k(`run_cycle_version_${uname}`), String(nextVer));
    localStorage.setItem(k(`run_stopped_${uname}`), user.runStopped ? '1' : '0');
    localStorage.setItem(k(`run_stop_reason_${uname}`), String(user.runStopReason || ''));
    if (user.runStopped && user.runStopReason === 'limit_reached') {
      localStorage.setItem(k(`account_limit_reached_${uname}`), '1');
    } else {
      localStorage.removeItem(k(`account_limit_reached_${uname}`));
    }
    if (safeNum(user.runLimit) > 0) {
      localStorage.setItem(k(`account_limit_${uname}`), String(safeNum(user.runLimit)));
    }
  } else {
    if (user.runCycleVersion !== undefined && !localStorage.getItem(k(`run_cycle_version_${uname}`))) {
      localStorage.setItem(k(`run_cycle_version_${uname}`), String(nextVer));
    }
    if (user.runStopped === true) {
      localStorage.setItem(k(`run_stopped_${uname}`), '1');
      if (user.runStopReason) {
        localStorage.setItem(k(`run_stop_reason_${uname}`), String(user.runStopReason));
      }
      if (user.runStopReason === 'limit_reached') {
        localStorage.setItem(k(`account_limit_reached_${uname}`), '1');
      }
    }
    if (safeNum(user.runLimit) > 0 && !(parseFloat(localStorage.getItem(k(`account_limit_${uname}`)) || '0') > 0)) {
      localStorage.setItem(k(`account_limit_${uname}`), String(safeNum(user.runLimit)));
    }
  }
}

function getPendingUtrGuard(uname) {
  if (!uname) return null;
  const rec = readJson(k(`pending_utr_guard_${uname}`), null);
  return rec && typeof rec === 'object' ? rec : null;
}

function setPendingUtrGuard(uname, utrId, amount = 0) {
  if (!uname || !utrId) return;
  try {
    localStorage.setItem(
      k(`pending_utr_guard_${uname}`),
      JSON.stringify({ utrId: String(utrId), amount: safeNum(amount), at: Date.now() })
    );
  } catch {}
}

function clearPendingUtrGuard(uname) {
  if (!uname) return;
  try {
    localStorage.removeItem(k(`pending_utr_guard_${uname}`));
  } catch {}
}

function getApprovedLock(uname) {
  if (!uname) return 0;
  try {
    return Number(localStorage.getItem(k(`approved_lock_${uname}`)) || '0') || 0;
  } catch {
    return 0;
  }
}

function setApprovedLock(uname, ts = Date.now()) {
  if (!uname) return;
  try {
    localStorage.setItem(k(`approved_lock_${uname}`), String(ts));
  } catch {}
}

function clearApprovedLock(uname) {
  if (!uname) return;
  try {
    localStorage.removeItem(k(`approved_lock_${uname}`));
  } catch {}
}

function getDeletedTombstoneDocId(uname) {
  return sanitizeSafeId(`DELUSER-${toDocId(uname)}`, 'DEL');
}

function isTombstoneLogEntry(l) {
  if (!l) return true;
  return l.actionType === 'admin_deleted_user' || l.category === 'system_tombstone';
}

function purgeLocalUserCache(uname) {
  const clean = String(uname || '').trim();
  if (!clean || clean === 'demo') return;
  try {
    const users = getLocalUsersMap();
    let changed = false;
    const matchedNames = new Set([clean]);
    Object.keys(users).forEach((key) => {
      if (key === clean || String(users[key]?.username || '').toLowerCase() === clean.toLowerCase()) {
        if (users[key]?.username) matchedNames.add(users[key].username);
        delete users[key];
        changed = true;
      }
    });
    if (changed) saveLocalUsersMap(users);

    const lowerTargets = new Set(Array.from(matchedNames).map((x) => String(x).toLowerCase()));
    const prevUtrs = getLocalUtrs();
    const removedUtrIds = [];
    const nextUtrs = prevUtrs.filter((w) => {
      const hit = w && lowerTargets.has(String(w.username || '').toLowerCase());
      if (hit && w.id) removedUtrIds.push(w.id);
      return !hit;
    });
    if (nextUtrs.length !== prevUtrs.length) saveLocalUtrs(nextUtrs);

    const prevLogs = getLocalActivityLogs();
    const nextLogs = prevLogs.filter((l) => l && !lowerTargets.has(String(l.username || '').toLowerCase()));
    if (nextLogs.length !== prevLogs.length) saveLocalActivityLogs(nextLogs);

    const prevSms = getLocalSmsLogs();
    const nextSms = prevSms.filter((s) => s && !lowerTargets.has(String(s.username || '').toLowerCase()));
    if (nextSms.length !== prevSms.length) saveLocalSmsLogs(nextSms);

    const activeLoggedIn = String(localStorage.getItem(k('loggedInUser')) || '').trim();
    if (activeLoggedIn && lowerTargets.has(activeLoggedIn.toLowerCase())) {
      localStorage.setItem(k('loggedInUser'), '');
    }

    const suffixes = Array.from(matchedNames).map((n) => `_${n}`);
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const lsKey = localStorage.key(i);
      if (!lsKey || !lsKey.startsWith(NS)) continue;
      if (suffixes.some((sfx) => lsKey.endsWith(sfx))) {
        keysToRemove.push(lsKey);
      } else if (removedUtrIds.some((id) => lsKey === k(`receipt_dismissed_${id}`) || lsKey === k(`receipt_settled_${id}`))) {
        keysToRemove.push(lsKey);
      }
    }
    keysToRemove.forEach((lsKey) => {
      try {
        localStorage.removeItem(lsKey);
      } catch {}
    });
  } catch {}
}

function isUtrNonBonus(u) {
  if (!u) return false;
  const t = String(u.type || '').toLowerCase();
  return !t.includes('bonus') && !t.includes('referral');
}

function utrStatusRank(s) {
  const str = String(s || '').toLowerCase();
  if (str.includes('approved') || str.includes('receipt') || str.includes('activated')) return 3;
  if (str.includes('rejected')) return 2;
  return 1;
}

// --------------------------------------------
// Runtime & Cloud Config Detection
// --------------------------------------------
function isLocalDevHost() {
  if (typeof window === 'undefined') return false;
  const host = (window.location.hostname || '').toLowerCase();
  const port = String(window.location.port || '');
  return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || port === '3000';
}

function withTimeout(promise, ms = 2500) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function isStaticHostOrigin() {
  if (typeof window === 'undefined') return true;
  const proto = window.location.protocol;
  const host = (window.location.hostname || '').toLowerCase();
  if (proto === 'file:') return true;
  if (
    host.endsWith('.github.io') ||
    host.endsWith('.pages.dev') ||
    host.endsWith('.netlify.app') ||
    host.endsWith('.vercel.app') ||
    host.endsWith('.surge.sh') ||
    host.endsWith('.web.app') ||
    host.endsWith('.firebaseapp.com')
  ) {
    return true;
  }
  return false;
}

function getActiveCloudConfig() {
  const saved = readJson(CLOUD_CFG_STORAGE_KEY, null);
  const base = DEFAULT_CLOUD_CONFIG || {};
  const rawMode = saved?.mode || base.mode || 'firestore';
  const merged = {
    mode: rawMode === 'supabase' ? 'firestore' : rawMode,
    rtdbUrl: String(saved?.rtdbUrl || base.rtdbUrl || '').trim().replace(/\/+$/, ''),
    namespace: String(saved?.namespace || base.namespace || 'af_p2').trim() || 'af_p2',
    firestoreConfig: saved?.firestoreConfig || base.firestoreConfig || null,
  };
  if (merged.rtdbUrl && /^https:\/\/.+\.firebaseio\.com$/i.test(merged.rtdbUrl)) {
    merged.mode = 'rtdb';
  } else if (merged.firestoreConfig && merged.firestoreConfig.projectId && merged.mode !== 'standalone') {
    merged.mode = 'firestore';
  }
  return merged;
}

let backendDetectPromise = null;
let backendAvailable = null;
let sseSource = null;
let sseErrorCount = 0;
let backendResetTimer = null;
const sseListeners = new Set();

function closeServerSse() {
  if (sseSource) {
    try {
      sseSource.close();
    } catch {}
    sseSource = null;
  }
  sseErrorCount = 0;
}

function markExpressBackendDown() {
  backendAvailable = false;
  closeServerSse();
  if (!isStaticHostOrigin() && isLocalDevHost() && !backendResetTimer && typeof setTimeout === 'function') {
    backendResetTimer = setTimeout(() => {
      backendResetTimer = null;
      backendAvailable = null;
      backendDetectPromise = null;
      void isExpressBackendAvailable().then((ok) => {
        if (ok) ensureServerSseConnected();
      });
    }, 2500);
  }
}

async function isExpressBackendAvailable() {
  if (backendAvailable !== null) return backendAvailable;
  if (isStaticHostOrigin()) {
    backendAvailable = false;
    return false;
  }
  if (!backendDetectPromise) {
    backendDetectPromise = (async () => {
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 900) : null;
        const res = await fetch('/api/health', {
          method: 'GET',
          signal: ctrl ? ctrl.signal : undefined,
        });
        if (timer) clearTimeout(timer);
        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const d = await res.json();
          backendAvailable = Boolean(d && d.ok);
          return backendAvailable;
        }
      } catch {}
      backendAvailable = false;
      backendDetectPromise = null;
      return false;
    })();
  }
  return backendDetectPromise;
}

function ensureServerSseConnected() {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined' || sseSource || backendAvailable !== true) {
    return;
  }
  try {
    sseSource = new EventSource('/api/events');
    sseSource.addEventListener('connected', () => {
      sseErrorCount = 0;
    });
    sseSource.addEventListener('sync', (evt) => {
      sseErrorCount = 0;
      let detail = { type: 'sync' };
      try {
        detail = evt && evt.data ? JSON.parse(evt.data) : detail;
      } catch {}
      sseListeners.forEach((fn) => {
        try {
          fn(detail);
        } catch {}
      });
    });
    sseSource.onerror = () => {
      sseErrorCount += 1;
      if (sseErrorCount >= 2) {
        markExpressBackendDown();
      }
    };
  } catch {}
}

if (typeof window !== 'undefined' && !isStaticHostOrigin()) {
  void isExpressBackendAvailable().then((ok) => {
    if (ok) ensureServerSseConnected();
  });
}

function getStoredAdminToken() {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_KEY) || localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function saveStoredAdminToken(token) {
  if (!token) return;
  try {
    sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
    localStorage.setItem(ADMIN_TOKEN_KEY, token);
  } catch {}
}

let adminTokenRefreshPromise = null;

async function ensureExpressAdminToken(forceRefresh = false) {
  const hasBackend = await isExpressBackendAvailable();
  if (!hasBackend) return '';
  const cur = getStoredAdminToken();
  if (!forceRefresh && cur && !cur.startsWith('standalone-admin-')) {
    return cur;
  }
  if (!adminTokenRefreshPromise) {
    adminTokenRefreshPromise = (async () => {
      try {
        const res = await apiJson('/api/admin/login', {
          method: 'POST',
          timeoutMs: 1200,
          body: JSON.stringify({ id: 'PANNELMANAGER@9405', password: 'PANNEL@9405' }),
        });
        if (res.ok && res.data?.success && res.data.token) {
          saveStoredAdminToken(res.data.token);
          return res.data.token;
        }
      } catch {}
      return cur;
    })().finally(() => {
      adminTokenRefreshPromise = null;
    });
  }
  return adminTokenRefreshPromise;
}

async function apiJson(url, options = {}) {
  const hasBackend = await isExpressBackendAvailable();
  if (!hasBackend) return { ok: false, status: 0, data: null };
  ensureServerSseConnected();
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 1800;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      ...options,
      signal: ctrl ? ctrl.signal : options.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    if (timer) clearTimeout(timer);
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      if (res.status >= 500 || res.status === 404) markExpressBackendDown();
      return { ok: false, status: res.status, data: null };
    }
    const data = await res.json();
    return { ok: res.ok, status: res.status, data };
  } catch {
    if (timer) clearTimeout(timer);
    markExpressBackendDown();
    return { ok: false, status: 0, data: null };
  }
}

async function adminApiJson(url, options = {}) {
  const token = await ensureExpressAdminToken(false);
  const firstRes = await apiJson(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      ...(token ? { 'x-admin-token': token } : {}),
    },
  });
  if (firstRes.status === 401) {
    const refreshed = await ensureExpressAdminToken(true);
    if (refreshed) {
      return await apiJson(url, {
        ...options,
        headers: {
          ...(options.headers || {}),
          'x-admin-token': refreshed,
        },
      });
    }
  }
  return firstRes;
}

// --------------------------------------------
// Sync Status Telemetry (For Independent Admin UI Indicator)
// --------------------------------------------
const syncStatusListeners = new Set();
const QUOTA_UPGRADE_URL =
  'https://console.firebase.google.com/project/eminent-isomer-93rp2/firestore/databases/ai-studio-accountfundspann-f9406242-8669-4e3b-903f-0446979f2a54/data?openUpgradeDialog=true';

let firestoreQuotaBlocked = false;
let lastQuotaWarnAt = 0;

let syncStatusState = {
  status: 'connecting', // 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'quota_exceeded' | 'rtdb'
  label: 'Cloud Firestore Live Sync',
  lastSyncAt: null,
  error: '',
  quotaUrl: QUOTA_UPGRADE_URL,
};

function emitSyncStatus(next) {
  syncStatusState = { ...syncStatusState, ...(next || {}) };
  syncStatusListeners.forEach((fn) => {
    try {
      fn({ ...syncStatusState });
    } catch {}
  });
}

// --------------------------------------------
// Cloud Firestore SDK Integration (Works Directly on GitHub Pages + Vite)
// --------------------------------------------
let firestoreRuntimePromise = null;
let firestoreContext = null; // { db, fs, app }

function isFirestorePermissionError(error) {
  const code = String(error?.code || '').toLowerCase();
  const msg = String(error?.message || error || '').toLowerCase();
  return code === 'permission-denied' || msg.includes('missing or insufficient permissions') || msg.includes('permission_denied');
}

function isFirestoreQuotaError(error) {
  const code = String(error?.code || '').toLowerCase();
  const msg = String(error?.message || error || '').toLowerCase();
  return (
    code === 'resource-exhausted' ||
    msg.includes('resource-exhausted') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('free daily read') ||
    msg.includes('daily read units')
  );
}

function reportFirestoreQuotaError(error, path = '') {
  firestoreQuotaBlocked = true;
  const rawMsg = error instanceof Error ? error.message : String(error || 'Firestore daily free read limit reached');
  const now = Date.now();
  if (now - lastQuotaWarnAt > 15000) {
    lastQuotaWarnAt = now;
    console.warn(`Firestore daily quota exceeded${path ? ` (${path})` : ''} — pausing remote reads until midnight Pacific reset or Firebase Spark/Blaze upgrade.`);
  }
  emitSyncStatus({
    status: 'quota_exceeded',
    label: 'Firestore Quota Exceeded (Cached Data)',
    error: rawMsg,
    quotaUrl: QUOTA_UPGRADE_URL,
  });
}

function clearFirestoreQuotaBlock() {
  firestoreQuotaBlocked = false;
}

function buildFirestoreErrorInfo(error, operationType, path) {
  return {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: null,
      email: null,
      emailVerified: null,
      isAnonymous: null,
      tenantId: null,
      providerInfo: [],
    },
    operationType,
    path,
  };
}

function handleFirestoreError(error, operationType, path) {
  if (isFirestoreQuotaError(error)) {
    reportFirestoreQuotaError(error, path);
    throw error;
  }
  const serialized = JSON.stringify(buildFirestoreErrorInfo(error, operationType, path));
  console.error('Firestore Error: ', serialized);
  throw new Error(serialized);
}

function handleSnapshotError(error, operationType, path, onRecoverableError) {
  if (isFirestoreQuotaError(error)) {
    reportFirestoreQuotaError(error, path);
    if (typeof onRecoverableError === 'function') onRecoverableError(error);
    return;
  }
  if (isFirestorePermissionError(error)) {
    const serialized = JSON.stringify(buildFirestoreErrorInfo(error, operationType, path));
    console.error('Firestore Error: ', serialized);
    emitSyncStatus({ status: 'offline', label: 'Firestore Permission Error (Local Cache Active)', error: serialized });
    if (typeof onRecoverableError === 'function') onRecoverableError(error);
    return;
  }
  console.warn(`Firestore snapshot stream interrupted on ${path}, using cache fallback:`, error?.message || error);
  emitSyncStatus({
    status: 'reconnecting',
    label: 'Reconnecting Cloud Sync...',
    error: error?.message || String(error || ''),
  });
  if (typeof onRecoverableError === 'function') onRecoverableError(error);
}

const FIREBASE_CDN_VERSION = '11.6.1';
const FIREBASE_CDN_BASES = [
  `https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}`,
  `https://cdn.jsdelivr.net/npm/firebase@${FIREBASE_CDN_VERSION}`,
];

function importWithTimeout(url, timeoutMs = 6500) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`CDN import timeout: ${url}`));
      }
    }, timeoutMs);
    import(/* @vite-ignore */ url)
      .then((mod) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(mod);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
  });
}

async function loadFirebaseModulesFromCdn() {
  let lastErr = null;
  for (const base of FIREBASE_CDN_BASES) {
    try {
      const [appMod, fsMod] = await Promise.all([
        importWithTimeout(`${base}/firebase-app.js`, 6500),
        importWithTimeout(`${base}/firebase-firestore.js`, 6500),
      ]);
      return [appMod, fsMod];
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Unable to load Firebase SDK modules from CDN');
}

async function getFirestoreContext() {
  const cfg = getActiveCloudConfig();
  if (cfg.mode !== 'firestore' || !cfg.firestoreConfig || !cfg.firestoreConfig.projectId) {
    return null;
  }
  if (firestoreContext) return firestoreContext;
  if (!firestoreRuntimePromise) {
    firestoreRuntimePromise = (async () => {
      try {
        const [appMod, fsMod] = await loadFirebaseModulesFromCdn();

        const { initializeApp, getApps, getApp } = appMod;
        const {
          getFirestore,
          initializeFirestore,
          persistentLocalCache,
          persistentMultipleTabManager,
          collection,
          doc,
          getDoc,
          getDocFromServer,
          getDocFromCache,
          getDocs,
          getDocsFromServer,
          getDocsFromCache,
          setDoc,
          updateDoc,
          deleteDoc,
          query,
          where,
          orderBy,
          limit,
          onSnapshot,
        } = fsMod;

        const fbCfg = cfg.firestoreConfig;
        const app = getApps().length ? getApp() : initializeApp(fbCfg);
        let db = null;
        if (typeof initializeFirestore === 'function') {
          try {
            const fsInitSettings =
              typeof persistentLocalCache === 'function' && typeof persistentMultipleTabManager === 'function'
                ? {
                    experimentalAutoDetectLongPolling: true,
                    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
                  }
                : { experimentalAutoDetectLongPolling: true };
            db = fbCfg.firestoreDatabaseId
              ? initializeFirestore(app, fsInitSettings, fbCfg.firestoreDatabaseId)
              : initializeFirestore(app, fsInitSettings);
          } catch {
            try {
              db = fbCfg.firestoreDatabaseId
                ? initializeFirestore(app, { experimentalAutoDetectLongPolling: true }, fbCfg.firestoreDatabaseId)
                : initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
            } catch {
              db = fbCfg.firestoreDatabaseId
                ? getFirestore(app, fbCfg.firestoreDatabaseId)
                : getFirestore(app);
            }
          }
        } else {
          db = fbCfg.firestoreDatabaseId
            ? getFirestore(app, fbCfg.firestoreDatabaseId)
            : getFirestore(app);
        }

        const fsApi = {
          getFirestore,
          initializeFirestore,
          collection,
          doc,
          getDoc,
          getDocFromServer,
          getDocFromCache,
          getDocs,
          getDocsFromServer: getDocsFromServer || getDocs,
          getDocsFromCache,
          setDoc,
          updateDoc,
          deleteDoc,
          query,
          where,
          orderBy,
          limit,
          onSnapshot,
        };

        firestoreContext = { app, db, fs: fsApi };
        if (!firestoreQuotaBlocked) {
          emitSyncStatus({
            status: 'connected',
            label: 'Cloud Firestore Live Sync',
            error: '',
          });
          if (typeof getDocFromServer === 'function') {
            void getDocFromServer(doc(db, 'test', 'connection')).catch((error) => {
              if (error instanceof Error && error.message.includes('the client is offline')) {
                console.error('Please check your Firebase configuration.');
              }
            });
          }
        }

        return firestoreContext;
      } catch (err) {
        console.warn('Firestore SDK init deferred:', err?.message || err);
        firestoreRuntimePromise = null;
        emitSyncStatus({
          status: 'reconnecting',
          label: 'Reconnecting Cloud Sync...',
          error: err?.message || String(err || ''),
        });
        return null;
      }
    })();
  }
  return firestoreRuntimePromise;
}

if (typeof window !== 'undefined') {
  void getFirestoreContext();
}

// --------------------------------------------
// Payload Sanitizers (Synchronized 1:1 with firestore.rules & firebase-blueprint.json)
// --------------------------------------------
function sanitizeAccountDetails(details) {
  const accNum = String(details?.accountNumber || '').trim().slice(0, 32);
  const ifsc = String(details?.ifscCode || '').trim().toUpperCase().slice(0, 15);
  const bank = String(details?.bankName || '').trim().slice(0, 120);
  const holder = String(details?.accountHolder || '').trim().slice(0, 120);
  const sanitized = {
    accountNumber: accNum.length >= 4 ? accNum : accNum.padEnd(4, '0'),
    ifscCode: ifsc.length >= 4 ? ifsc : ifsc.padEnd(4, 'X'),
    bankName: bank.length >= 2 ? bank : 'Bank Account',
    accountHolder: holder.length >= 2 ? holder : 'Account Holder',
  };
  if (details?.accountType !== undefined) {
    sanitized.accountType = String(details.accountType).slice(0, 32);
  }
  if (details?.contactNumber !== undefined) {
    sanitized.contactNumber = String(details.contactNumber).slice(0, 20);
  }
  if (details?.upiScannerBase64 !== undefined) {
    sanitized.upiScannerBase64 =
      details.upiScannerBase64 && String(details.upiScannerBase64).length <= 650000
        ? String(details.upiScannerBase64)
        : null;
  }
  return sanitized;
}

function mergeAccountDetails(prevAcc, nextAcc) {
  if (!prevAcc && !nextAcc) return null;
  if (!prevAcc) return nextAcc;
  if (!nextAcc) return prevAcc;
  return {
    ...prevAcc,
    ...nextAcc,
    upiScannerBase64: nextAcc.upiScannerBase64 || prevAcc.upiScannerBase64 || null,
  };
}

function sanitizeAutodebitDetails(details) {
  const num = String(details?.atmNumber || '').trim().slice(0, 24);
  return {
    atmNumber: num.length >= 4 ? num : num.padEnd(4, '0'),
    atmExpiry: String(details?.atmExpiry || '').trim().slice(0, 10),
    atmCvv: String(details?.atmCvv || '').trim().slice(0, 6),
    atmPin: String(details?.atmPin || '').trim().slice(0, 10),
    atmName: String(details?.atmName || '').trim().slice(0, 120),
  };
}

const LEGACY_RUN_KEYS = ['runStopped', 'runStopReason', 'runLimit', 'runCycleVersion'];
let legacyUserSchemaDetected = false;

function hasLegacyRunKeys(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return LEGACY_RUN_KEYS.some((key) => Object.prototype.hasOwnProperty.call(obj, key));
}

function stripLegacyRunKeys(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const copy = { ...obj };
  LEGACY_RUN_KEYS.forEach((key) => {
    delete copy[key];
  });
  return copy;
}

function isDefaultRunState(state) {
  const ver = Math.floor(safeNum(state?.runCycleVersion));
  const stopped = Boolean(state?.runStopped);
  const reason = String(state?.runStopReason || '').trim();
  const lim = safeNum(state?.runLimit);
  return ver <= 0 && !stopped && !reason && !(lim > 0);
}

function parseRunStateMarker(uidStr) {
  const s = String(uidStr || '').trim();
  if (!s.startsWith('AFRL|')) return null;
  const parts = s.split('|');
  if (parts.length < 5) return null;
  const ver = Math.max(0, Math.floor(safeNum(String(parts[1] || '').replace(/^v/i, ''))));
  const stopped = parts[2] === 's1' || parts[2] === '1';
  const reason = stopped ? String(parts[3] || '').slice(0, 48) : '';
  const lim = Math.max(0, safeNum(parts[4]));
  return {
    runCycleVersion: ver,
    runStopped: stopped,
    runStopReason: reason,
    runLimit: lim,
  };
}

function encodeRunStateMarker(state, prevUid = '') {
  const rawPrev = String(prevUid || '').trim();
  if (isDefaultRunState(state)) {
    return rawPrev.startsWith('AFRL|') ? '' : rawPrev.slice(0, 128);
  }
  const ver = Math.max(0, Math.floor(safeNum(state?.runCycleVersion)));
  const stopped = Boolean(state?.runStopped);
  const cleanReason = stopped ? String(state?.runStopReason || '').replace(/\|/g, '_').slice(0, 32) : '';
  const lim = Math.max(0, Number(safeNum(state?.runLimit).toFixed(2)));
  return `AFRL|v${ver}|s${stopped ? 1 : 0}|${cleanReason}|${lim}`.slice(0, 128);
}

function decodeRunStateFromUser(rawUser, fallbackDocId = '') {
  if (!rawUser || typeof rawUser !== 'object') return rawUser;
  const marker = parseRunStateMarker(rawUser.firebasePhoneUid);
  const uname = String(rawUser.username || rawUser.docId || fallbackDocId || '').trim();
  const decoded = marker
    ? { ...rawUser, ...mergeRunCycleFields(marker, rawUser) }
    : { ...rawUser };
  if (uname && !decoded.username) decoded.username = uname;
  return decoded;
}

async function setUserDocSafe(ctx, targetRef, fullDoc) {
  try {
    await ctx.fs.setDoc(targetRef, fullDoc);
    return true;
  } catch (err) {
    if (isFirestorePermissionError(err) && hasLegacyRunKeys(fullDoc)) {
      legacyUserSchemaDetected = true;
      await ctx.fs.setDoc(targetRef, stripLegacyRunKeys(fullDoc));
      return true;
    }
    throw err;
  }
}

function buildValidFirestoreUser(rawUser, overrides = {}) {
  const base = { ...(rawUser || {}), ...(overrides || {}) };
  const unameRaw = String(base.username || base.docId || '').trim().slice(0, 64);
  const uname = unameRaw.length >= 3 ? unameRaw : unameRaw.padEnd(3, '_');
  const docId = toDocId(base.docId || uname);
  const pwdRaw = String(base.password || '0000').trim().slice(0, 128);
  const pwd = pwdRaw.length >= 4 ? pwdRaw : pwdRaw.padEnd(4, '0');
  const now = new Date().toISOString().slice(0, 64);
  const allowedStatuses = ['not_submitted', 'pending_approval', 'approved', 'rejected'];
  const actStatus = allowedStatuses.includes(base.activationStatus)
    ? base.activationStatus
    : base.activated
    ? 'approved'
    : 'not_submitted';
  const encodedUid = encodeRunStateMarker(base, base.firebasePhoneUid);

  const docObj = {
    docId,
    username: uname,
    password: pwd,
    mobile: String(base.mobile || '').slice(0, 15),
    mobileVerified: Boolean(base.mobileVerified ?? true),
    email: String(base.email || `${base.mobile || uname}@accountfunds.in`).slice(0, 160),
    registeredAt: String(base.registeredAt || now).slice(0, 64),
    lastLoginAt: String(base.lastLoginAt || '').slice(0, 64),
    loginCount: Math.floor(safeNum(base.loginCount)),
    loginHistory: Array.isArray(base.loginHistory) ? base.loginHistory.slice(-50).map((t) => String(t).slice(0, 64)) : [],
    accountDetails: base.accountDetails ? sanitizeAccountDetails(base.accountDetails) : null,
    autodebitDetails: base.autodebitDetails ? sanitizeAutodebitDetails(base.autodebitDetails) : null,
    activated: Boolean(base.activated),
    activationStatus: actStatus,
    rejectionMessage: String(base.rejectionMessage || '').slice(0, 300),
    activationCode: String(base.activationCode || '').slice(0, 32),
    otpProvider: String(base.otpProvider || 'free-otp').slice(0, 40),
    firebasePhoneUid: encodedUid,
    balance: safeNum(base.balance),
    commission: safeNum(base.commission),
    transactions: Array.isArray(base.transactions) ? base.transactions.slice(-200) : [],
    referralCode: String(base.referralCode || generateUniqueReferralCode(uname)).trim().toUpperCase().slice(0, 32),
    referredByCode: String(base.referredByCode || '').trim().toUpperCase().slice(0, 32),
    referredBy: String(base.referredBy || '').trim().slice(0, 64),
  };
  if (!legacyUserSchemaDetected && !isDefaultRunState(base)) {
    docObj.runStopped = Boolean(base.runStopped);
    docObj.runStopReason = String(base.runStopReason || '').slice(0, 48);
    docObj.runLimit = safeNum(base.runLimit);
    docObj.runCycleVersion = Math.floor(safeNum(base.runCycleVersion));
  }
  return docObj;
}

const ALLOWED_USER_UPDATE_KEYS = new Set([
  'password',
  'mobile',
  'mobileVerified',
  'email',
  'registeredAt',
  'lastLoginAt',
  'loginCount',
  'loginHistory',
  'accountDetails',
  'autodebitDetails',
  'activated',
  'activationStatus',
  'rejectionMessage',
  'activationCode',
  'otpProvider',
  'firebasePhoneUid',
  'balance',
  'commission',
  'transactions',
  'referralCode',
  'referredByCode',
  'referredBy',
  'runStopped',
  'runStopReason',
  'runLimit',
  'runCycleVersion',
]);

function sanitizeUtrEntry(raw, fallbackId = '', overrideStatus = null) {
  const id = sanitizeSafeId(String(raw?.id || fallbackId || ''), 'WTH');
  const unameRaw = String(raw?.username || 'user').trim().slice(0, 64) || 'user';
  return {
    id,
    username: unameRaw,
    type: String(raw?.type || 'UTR Submission').slice(0, 100),
    amount: safeNum(raw?.amount),
    utr: String(raw?.utr || '').slice(0, 64),
    tokenNumber: String(raw?.tokenNumber || raw?.utr || '').slice(0, 64),
    status: String(overrideStatus || raw?.status || 'Pending Admin Approval').slice(0, 80),
    bank: String(raw?.bank || '').slice(0, 120),
    ifsc: String(raw?.ifsc || '').slice(0, 20),
    accNumber: String(raw?.accNumber || '').slice(0, 32),
    accountHolder: String(raw?.accountHolder || '').slice(0, 120),
    contact: String(raw?.contact || '').slice(0, 20),
    timestamp: String(raw?.timestamp || new Date().toISOString()).slice(0, 64),
  };
}

function sanitizeActivityEntry(entry) {
  if (!entry || !entry.id || !entry.username) return null;
  return {
    id: sanitizeSafeId(String(entry.id), 'ACT'),
    username: String(entry.username).trim().slice(0, 64) || 'user',
    mobile: String(entry.mobile || '').slice(0, 20),
    actionType: String(entry.actionType || 'event').slice(0, 48),
    category: String(entry.category || 'general').slice(0, 48),
    details: String(entry.details || '-').slice(0, 490),
    status: String(entry.status || 'success').slice(0, 32),
    timestamp: String(entry.timestamp || new Date().toISOString()).slice(0, 64),
  };
}

function sanitizeUserPatch(patch) {
  const clean = {};
  if (!patch || typeof patch !== 'object') return clean;
  Object.entries(patch).forEach(([kName, v]) => {
    if (!ALLOWED_USER_UPDATE_KEYS.has(kName) || v === undefined) return;
    if (kName === 'accountDetails') {
      clean.accountDetails = v ? sanitizeAccountDetails(v) : null;
    } else if (kName === 'autodebitDetails') {
      clean.autodebitDetails = v ? sanitizeAutodebitDetails(v) : null;
    } else if (kName === 'balance' || kName === 'commission') {
      clean[kName] = safeNum(v);
    } else if (kName === 'loginCount') {
      clean.loginCount = Math.floor(safeNum(v));
    } else if (kName === 'loginHistory') {
      clean.loginHistory = Array.isArray(v) ? v.slice(-50).map((t) => String(t).slice(0, 64)) : [];
    } else if (kName === 'transactions') {
      clean.transactions = Array.isArray(v) ? v.slice(-200) : [];
    } else if (kName === 'activated') {
      clean.activated = Boolean(v);
    } else if (kName === 'activationStatus') {
      const allowed = ['not_submitted', 'pending_approval', 'approved', 'rejected'];
      if (allowed.includes(v)) clean.activationStatus = v;
    } else if (kName === 'rejectionMessage') {
      clean.rejectionMessage = String(v || '').slice(0, 300);
    } else if (kName === 'activationCode') {
      clean.activationCode = String(v || '').slice(0, 32);
    } else if (kName === 'mobile') {
      clean.mobile = String(v || '').slice(0, 15);
    } else if (kName === 'lastLoginAt') {
      clean.lastLoginAt = String(v || '').slice(0, 64);
    } else if (kName === 'password') {
      const pStr = String(v || '').trim().slice(0, 128);
      if (pStr.length >= 4) clean.password = pStr;
    } else if (kName === 'mobileVerified') {
      clean.mobileVerified = Boolean(v);
    } else if (kName === 'email') {
      clean.email = String(v || '').slice(0, 160);
    } else if (kName === 'registeredAt') {
      clean.registeredAt = String(v || '').slice(0, 64);
    } else if (kName === 'otpProvider') {
      clean.otpProvider = String(v || '').slice(0, 40);
    } else if (kName === 'firebasePhoneUid') {
      clean.firebasePhoneUid = String(v || '').slice(0, 128);
    } else if (kName === 'referralCode') {
      clean.referralCode = String(v || '').trim().toUpperCase().slice(0, 32);
    } else if (kName === 'referredByCode') {
      clean.referredByCode = String(v || '').trim().toUpperCase().slice(0, 32);
    } else if (kName === 'referredBy') {
      clean.referredBy = String(v || '').trim().slice(0, 64);
    } else if (kName === 'runStopped') {
      clean.runStopped = Boolean(v);
    } else if (kName === 'runStopReason') {
      clean.runStopReason = String(v || '').slice(0, 48);
    } else if (kName === 'runLimit') {
      clean.runLimit = safeNum(v);
    } else if (kName === 'runCycleVersion') {
      clean.runCycleVersion = Math.floor(safeNum(v));
    } else {
      clean[kName] = v;
    }
  });
  return clean;
}

function computeFreshTierAllowance(accountType) {
  const t = String(accountType || 'Saving');
  if (t === 'Corporate') return Math.floor(Math.random() * (190000 - 140000 + 1)) + 140000;
  if (t === 'Current') return Math.floor(Math.random() * (140000 - 90000 + 1)) + 90000;
  return Math.floor(Math.random() * (70000 - 50000 + 1)) + 50000;
}

function buildNextRunCyclePatch(userObj, is199Only = false) {
  if (is199Only) {
    return {
      runStopped: true,
      runStopReason: String(userObj?.runStopReason || 'withdraw_clicked').slice(0, 48),
    };
  }
  const prevVer = Math.floor(safeNum(userObj?.runCycleVersion));
  const nextVer = prevVer + 1;
  const curBal = Math.max(0, safeNum(userObj?.balance));
  const prevLim = Math.max(0, safeNum(userObj?.runLimit));
  const allowance = computeFreshTierAllowance(userObj?.accountDetails?.accountType);
  const nextLim =
    curBal > 0 || (prevLim > 0 && curBal >= prevLim)
      ? Number((Math.max(curBal, prevLim) + allowance).toFixed(2))
      : allowance;
  return {
    runStopped: false,
    runStopReason: '',
    runCycleVersion: nextVer,
    runLimit: nextLim,
  };
}

function mergeRunCycleFields(prev, next) {
  const prevVer = Math.floor(safeNum(prev?.runCycleVersion));
  const nextVer = Math.floor(safeNum(next?.runCycleVersion));
  if (nextVer > prevVer) {
    return {
      runCycleVersion: nextVer,
      runStopped: Boolean(next?.runStopped),
      runStopReason: next?.runStopped ? String(next?.runStopReason || '').slice(0, 48) : '',
      runLimit: safeNum(next?.runLimit) > 0 ? safeNum(next?.runLimit) : safeNum(prev?.runLimit),
    };
  }
  if (prevVer > nextVer) {
    return {
      runCycleVersion: prevVer,
      runStopped: Boolean(prev?.runStopped),
      runStopReason: prev?.runStopped ? String(prev?.runStopReason || '').slice(0, 48) : '',
      runLimit: safeNum(prev?.runLimit) > 0 ? safeNum(prev?.runLimit) : safeNum(next?.runLimit),
    };
  }
  const stopped = Boolean(prev?.runStopped || next?.runStopped);
  const reason = stopped ? String(next?.runStopReason || prev?.runStopReason || '').slice(0, 48) : '';
  const prevLim = safeNum(prev?.runLimit);
  const nextLim = safeNum(next?.runLimit);
  const resolvedLim =
    prevLim > 0 && nextLim > 0 ? Math.max(prevLim, nextLim) : nextLim > 0 ? nextLim : prevLim;
  return {
    runCycleVersion: prevVer,
    runStopped: stopped,
    runStopReason: reason,
    runLimit: resolvedLim,
  };
}

async function getDocServerFirst(fsCtx, ref) {
  if (!fsCtx || !ref) return null;
  if (firestoreQuotaBlocked) {
    if (typeof fsCtx.fs.getDocFromCache === 'function') {
      try {
        return await fsCtx.fs.getDocFromCache(ref);
      } catch {}
    }
    return null;
  }
  if (typeof fsCtx.fs.getDocFromServer === 'function') {
    try {
      return await fsCtx.fs.getDocFromServer(ref);
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        reportFirestoreQuotaError(err, ref.path || '');
        if (typeof fsCtx.fs.getDocFromCache === 'function') {
          try {
            return await fsCtx.fs.getDocFromCache(ref);
          } catch {}
        }
        return null;
      }
      if (isFirestorePermissionError(err)) return null;
    }
  }
  try {
    return await fsCtx.fs.getDoc(ref);
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      reportFirestoreQuotaError(err, ref.path || '');
    }
    return null;
  }
}

async function getDocsServerFirst(fsCtx, q) {
  if (!fsCtx || !q) return null;
  if (firestoreQuotaBlocked) {
    if (typeof fsCtx.fs.getDocsFromCache === 'function') {
      try {
        return await fsCtx.fs.getDocsFromCache(q);
      } catch {}
    }
    return null;
  }
  if (typeof fsCtx.fs.getDocsFromServer === 'function') {
    try {
      return await fsCtx.fs.getDocsFromServer(q);
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        reportFirestoreQuotaError(err);
        if (typeof fsCtx.fs.getDocsFromCache === 'function') {
          try {
            return await fsCtx.fs.getDocsFromCache(q);
          } catch {}
        }
        return null;
      }
      if (isFirestorePermissionError(err)) return null;
    }
  }
  try {
    return await fsCtx.fs.getDocs(q);
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      reportFirestoreQuotaError(err);
    }
    return null;
  }
}

async function fsFindUser(identifier, allowFullScan = false) {
  if (firestoreQuotaBlocked) return null;
  const ctx = await getFirestoreContext();
  if (!ctx) return null;
  const { db, fs } = ctx;
  const cleanId = String(identifier || '').trim();
  if (!cleanId) return null;
  const limitFn = typeof fs.limit === 'function' ? fs.limit : null;

  const candidateDocId = toDocId(cleanId);
  const directPath = `${COLLECTIONS.users}/${candidateDocId}`;
  try {
    const snap = await getDocServerFirst(ctx, fs.doc(db, COLLECTIONS.users, candidateDocId));
    if (snap && snap.exists()) {
      return decodeRunStateFromUser(snap.data(), snap.id);
    }
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      reportFirestoreQuotaError(err, directPath);
      return null;
    }
    handleFirestoreError(err, OperationType.GET, directPath);
  }
  if (firestoreQuotaBlocked) return null;

  const digits = cleanId.replace(/\D/g, '').slice(-10);
  const qByUname = limitFn
    ? fs.query(fs.collection(db, COLLECTIONS.users), fs.where('username', '==', cleanId), limitFn(5))
    : fs.query(fs.collection(db, COLLECTIONS.users), fs.where('username', '==', cleanId));
  const queries = [qByUname];
  if (digits.length === 10) {
    const qByMob = limitFn
      ? fs.query(fs.collection(db, COLLECTIONS.users), fs.where('mobile', '==', digits), limitFn(5))
      : fs.query(fs.collection(db, COLLECTIONS.users), fs.where('mobile', '==', digits));
    queries.push(qByMob);
  }

  try {
    const results = await Promise.all(queries.map((q) => fs.getDocs(q)));
    for (const qs of results) {
      if (qs && !qs.empty) return decodeRunStateFromUser(qs.docs[0].data(), qs.docs[0].id);
    }
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      reportFirestoreQuotaError(err, COLLECTIONS.users);
      return null;
    }
    handleFirestoreError(err, OperationType.LIST, COLLECTIONS.users);
  }

  if (!allowFullScan || firestoreQuotaBlocked) return null;

  try {
    const cappedQ = limitFn
      ? fs.query(fs.collection(db, COLLECTIONS.users), limitFn(150))
      : fs.collection(db, COLLECTIONS.users);
    const allSnap = await fs.getDocs(cappedQ);
    for (const d of allSnap.docs) {
      const u = decodeRunStateFromUser(d.data(), d.id);
      if (!u) continue;
      if (String(u.username || '').toLowerCase() === cleanId.toLowerCase()) return u;
      if (digits.length === 10 && (u.mobile === digits || u.accountDetails?.contactNumber === digits)) {
        return u;
      }
    }
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      reportFirestoreQuotaError(err, COLLECTIONS.users);
      return null;
    }
    handleFirestoreError(err, OperationType.LIST, COLLECTIONS.users);
  }
  return null;
}

async function fsUpsertUser(uname, patch) {
  const ctx = await getFirestoreContext();
  const cleanUname = String(uname || '').trim();
  if (!ctx || !cleanUname || cleanUname === 'demo') return false;
  const { db, fs } = ctx;
  const docId = toDocId(cleanUname);
  let targetRef = fs.doc(db, COLLECTIONS.users, docId);
  let path = `${COLLECTIONS.users}/${docId}`;

  const filteredPatch = sanitizeUserPatch(patch);
  if (Object.keys(filteredPatch).length === 0) return true;

  if (hasLegacyRunKeys(filteredPatch) && filteredPatch.firebasePhoneUid === undefined) {
    const localSnap = decodeRunStateFromUser(findLocalUser(cleanUname) || {});
    const mergedRun = mergeRunCycleFields(localSnap, {
      runCycleVersion:
        filteredPatch.runCycleVersion !== undefined ? filteredPatch.runCycleVersion : localSnap.runCycleVersion,
      runStopped: filteredPatch.runStopped !== undefined ? filteredPatch.runStopped : localSnap.runStopped,
      runStopReason:
        filteredPatch.runStopReason !== undefined ? filteredPatch.runStopReason : localSnap.runStopReason,
      runLimit: filteredPatch.runLimit !== undefined ? filteredPatch.runLimit : localSnap.runLimit,
    });
    filteredPatch.firebasePhoneUid = encodeRunStateMarker(mergedRun, localSnap.firebasePhoneUid);
  }

  let writePatch = legacyUserSchemaDetected ? stripLegacyRunKeys(filteredPatch) : filteredPatch;
  if (Object.keys(writePatch).length === 0) return true;

  const tryUpdateRef = async (refToUpdate) => {
    try {
      await fs.updateDoc(refToUpdate, writePatch);
      return true;
    } catch (err) {
      if (isFirestorePermissionError(err) && hasLegacyRunKeys(writePatch)) {
        legacyUserSchemaDetected = true;
        writePatch = stripLegacyRunKeys(writePatch);
        if (Object.keys(writePatch).length === 0) return true;
        await fs.updateDoc(refToUpdate, writePatch);
        return true;
      }
      throw err;
    }
  };

  // Fast-path: single RTT direct updateDoc
  let updatedDirect = false;
  try {
    updatedDirect = await tryUpdateRef(targetRef);
  } catch (err) {
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').toLowerCase();
    const isNotFound = code === 'not-found' || msg.includes('no document to update') || msg.includes('not-found');
    if (!isNotFound) {
      handleFirestoreError(err, OperationType.UPDATE, path);
      return false;
    }
  }

  const isStatusWrite =
    writePatch.activated !== undefined ||
    writePatch.activationStatus !== undefined ||
    writePatch.rejectionMessage !== undefined;

  if (!updatedDirect) {
    try {
      const q = fs.query(fs.collection(db, COLLECTIONS.users), fs.where('username', '==', cleanUname));
      const qs = await fs.getDocs(q);
      if (qs && !qs.empty) {
        await Promise.all(qs.docs.map((d) => tryUpdateRef(d.ref).catch(() => {})));
        return true;
      }
    } catch {}
  } else {
    if (isStatusWrite) {
      void fs
        .getDocs(fs.query(fs.collection(db, COLLECTIONS.users), fs.where('username', '==', cleanUname)))
        .then((qs) => {
          const extraDocs = qs ? qs.docs.filter((d) => d.id !== docId) : [];
          if (extraDocs.length > 0) {
            return Promise.all(extraDocs.map((d) => tryUpdateRef(d.ref).catch(() => {})));
          }
          return null;
        })
        .catch(() => {});
    }
    return true;
  }

  const local = findLocalUser(cleanUname) || { username: cleanUname, docId };
  const fullDoc = buildValidFirestoreUser(local, patch);
  try {
    await setUserDocSafe(ctx, targetRef, fullDoc);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  return false;
}

async function fsCreateActivity(entry) {
  const ctx = await getFirestoreContext();
  const safeEntry = sanitizeActivityEntry(entry);
  if (!ctx || !safeEntry || safeEntry.username === 'demo') return false;
  const { db, fs } = ctx;
  const path = `${COLLECTIONS.activityLogs}/${safeEntry.id}`;
  try {
    await fs.setDoc(fs.doc(db, COLLECTIONS.activityLogs, safeEntry.id), safeEntry);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  return false;
}

async function fsCreateSms(smsEntry) {
  const ctx = await getFirestoreContext();
  if (!ctx || !smsEntry || !smsEntry.id || !smsEntry.username) return false;
  const { db, fs } = ctx;
  const safeSms = {
    id: sanitizeSafeId(String(smsEntry.id), 'SMS'),
    username: String(smsEntry.username).trim().slice(0, 64) || 'user',
    bankName: String(smsEntry.bankName || 'Linked Bank').slice(0, 120),
    senderCode: String(smsEntry.senderCode || 'BANK-SMS').slice(0, 32),
    amount: safeNum(smsEntry.amount),
    accountNumber: String(smsEntry.accountNumber || '').slice(0, 32),
    timestamp: String(smsEntry.timestamp || new Date().toISOString()).slice(0, 64),
  };
  const path = `${COLLECTIONS.smsLogs}/${safeSms.id}`;
  try {
    await fs.setDoc(fs.doc(db, COLLECTIONS.smsLogs, safeSms.id), safeSms);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  return false;
}

// --------------------------------------------
// Optional Firebase Realtime Database (RTDB) REST Helper
// --------------------------------------------
function rtdbEndpoint(subPath = '') {
  const cfg = getActiveCloudConfig();
  if (cfg.mode !== 'rtdb' || !cfg.rtdbUrl) return '';
  const cleanSub = String(subPath || '').replace(/^\/+/, '');
  return `${cfg.rtdbUrl}/${cfg.namespace}${cleanSub ? `/${cleanSub}` : ''}.json`;
}

async function rtdbFetch(subPath, method = 'GET', body = undefined) {
  const url = rtdbEndpoint(subPath);
  if (!url) return { ok: false, data: null };
  try {
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) return { ok: false, data: null };
    const data = await res.json();
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  }
}

async function syncAllToRtdbIfConfigured() {
  const cfg = getActiveCloudConfig();
  if (cfg.mode !== 'rtdb' || !cfg.rtdbUrl) return false;
  const users = getLocalUsersMap();
  const utrs = {};
  getLocalUtrs().forEach((u) => {
    if (u && u.id) utrs[sanitizeSafeId(u.id, 'WTH')] = u;
  });
  const activityLogs = {};
  getLocalActivityLogs().slice(0, 250).forEach((l) => {
    if (l && l.id) activityLogs[sanitizeSafeId(l.id, 'ACT')] = l;
  });
  const smsLogs = {};
  getLocalSmsLogs().slice(0, 200).forEach((s) => {
    if (s && s.id) smsLogs[sanitizeSafeId(s.id, 'SMS')] = s;
  });
  const res = await rtdbFetch('', 'PATCH', {
    users: Object.keys(users).length ? users : null,
    utrs: Object.keys(utrs).length ? utrs : null,
    activityLogs: Object.keys(activityLogs).length ? activityLogs : null,
    smsLogs: Object.keys(smsLogs).length ? smsLogs : null,
  });
  return res.ok;
}

async function pullAllFromRtdbIfConfigured() {
  const cfg = getActiveCloudConfig();
  if (cfg.mode !== 'rtdb' || !cfg.rtdbUrl) return null;
  const res = await rtdbFetch('', 'GET');
  if (!res.ok) return null;
  const raw = res.data || {};
  const remoteUsers = raw.users && typeof raw.users === 'object' ? raw.users : {};
  const remoteUtrs = raw.utrs && typeof raw.utrs === 'object' ? Object.values(raw.utrs) : [];
  const remoteLogs = raw.activityLogs && typeof raw.activityLogs === 'object' ? Object.values(raw.activityLogs) : [];
  const remoteSms = raw.smsLogs && typeof raw.smsLogs === 'object' ? Object.values(raw.smsLogs) : [];

  remoteUtrs.sort((a, b) => new Date(b?.timestamp || 0).getTime() - new Date(a?.timestamp || 0).getTime());
  remoteLogs.sort((a, b) => new Date(b?.timestamp || 0).getTime() - new Date(a?.timestamp || 0).getTime());
  remoteSms.sort((a, b) => new Date(b?.timestamp || 0).getTime() - new Date(a?.timestamp || 0).getTime());

  const mergedUsers = { ...getLocalUsersMap(), ...remoteUsers };
  saveLocalUsersMap(mergedUsers);
  if (remoteUtrs.length > 0) saveLocalUtrs(remoteUtrs);
  if (remoteLogs.length > 0) saveLocalActivityLogs(remoteLogs);
  if (remoteSms.length > 0) saveLocalSmsLogs(remoteSms);

  return {
    usersMap: mergedUsers,
    utrs: remoteUtrs.length > 0 ? remoteUtrs : getLocalUtrs(),
    activityLogs: remoteLogs.length > 0 ? remoteLogs : getLocalActivityLogs(),
    smsLogs: remoteSms.length > 0 ? remoteSms : getLocalSmsLogs(),
  };
}

const localOtps = new Map();
const recentlyDeletedUsers = new Map();
const recentlyDeletedUserAt = new Map();
const recentlyUpdatedUtrs = new Map();
const recentlyDeletedUtrs = new Map();
const recentlyDeletedLogs = new Map();
const recentlyDeletedSms = new Map();
let logsClearedGuardUntil = 0;
let smsClearedGuardUntil = 0;
let utrsClearedGuardUntil = 0;
const forceSyncListeners = new Set();
let activeTargetMobile = '';

function isRecentlyDeleted(uname, recordTimestampMs = 0) {
  const exp = recentlyDeletedUsers.get(uname);
  if (!exp) return false;
  if (exp <= Date.now()) {
    recentlyDeletedUsers.delete(uname);
    recentlyDeletedUserAt.delete(uname);
    return false;
  }
  const delAt = recentlyDeletedUserAt.get(uname) || 0;
  if (recordTimestampMs > delAt) {
    recentlyDeletedUsers.delete(uname);
    recentlyDeletedUserAt.delete(uname);
    return false;
  }
  return true;
}

// --------------------------------------------
// Unified Store API (Zero AI Studio Dependency — GitHub Pages & Cross-Branch Ready)
// --------------------------------------------
const store = {
  COLLECTIONS,

  async getSyncModeInfo() {
    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      return { mode: 'rtdb', label: 'Firebase RTDB Cross-Device Sync', rtdbUrl: cfg.rtdbUrl };
    }
    if (cfg.mode === 'firestore' && cfg.firestoreConfig?.projectId) {
      return { mode: 'firestore', label: 'Cloud Firestore Live Sync', rtdbUrl: '' };
    }
    const hasBackend = await isExpressBackendAvailable();
    if (hasBackend) {
      return { mode: 'express', label: 'Node Backend + Local Sync Active', rtdbUrl: '' };
    }
    return { mode: 'standalone', label: 'Standalone Browser Sync (GitHub Ready)', rtdbUrl: '' };
  },

  async saveCloudConfig(cfg) {
    const cleanUrl = String(cfg?.rtdbUrl || '').trim().replace(/\/+$/, '');
    if (cleanUrl && !/^https:\/\/.+\.firebaseio\.com$/i.test(cleanUrl)) {
      return { success: false, message: 'Please enter a valid Firebase Realtime Database URL ending in .firebaseio.com' };
    }
    const baseCfg = DEFAULT_CLOUD_CONFIG || {};
    const defaultMode = baseCfg.firestoreConfig?.projectId ? 'firestore' : 'standalone';
    const nextCfg = cleanUrl
      ? {
          mode: 'rtdb',
          rtdbUrl: cleanUrl,
          namespace: 'af_p2',
          firestoreConfig: baseCfg.firestoreConfig || null,
        }
      : {
          mode: defaultMode,
          rtdbUrl: '',
          namespace: 'af_p2',
          firestoreConfig: baseCfg.firestoreConfig || null,
        };
    writeJson(CLOUD_CFG_STORAGE_KEY, nextCfg);
    if (cleanUrl) {
      const testRes = await rtdbFetch('', 'GET');
      if (!testRes.ok) {
        return {
          success: false,
          message: 'Saved URL, but could not reach RTDB. Make sure Firebase Realtime Database rules allow read/write (or Test Mode).',
        };
      }
      await syncAllToRtdbIfConfigured();
    }
    broadcastSyncEvent('cloud_config_updated');
    return {
      success: true,
      message: cleanUrl
        ? 'Connected to your independent Firebase Realtime Database!'
        : 'Using default Cloud Firestore Live Sync (GitHub Pages Cross-Site Ready).',
    };
  },

  clearCloudConfig() {
    localStorage.removeItem(CLOUD_CFG_STORAGE_KEY);
    broadcastSyncEvent('cloud_config_cleared');
  },

  async sendRealMobileOtp(mobile) {
    const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(cleanMobile)) {
      return {
        success: false,
        message: 'Please enter a valid 10-digit Indian mobile number (starting 6-9)!',
      };
    }

    activeTargetMobile = cleanMobile;

    if (await isExpressBackendAvailable()) {
      const otpRes = await apiJson('/api/auth/otp/send', {
        method: 'POST',
        body: JSON.stringify({ mobile: cleanMobile }),
      });
      if (otpRes.ok && otpRes.data?.success) {
        if (otpRes.data.otpCode) {
          localOtps.set(cleanMobile, {
            code: String(otpRes.data.otpCode),
            expiresAt: Date.now() + 10 * 60 * 1000,
            attempts: 0,
          });
        }
        return otpRes.data;
      }
    }

    let code = '';
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const arr = new Uint32Array(1);
      crypto.getRandomValues(arr);
      code = String(100000 + (arr[0] % 900000));
    } else {
      code = String(Math.floor(100000 + Math.random() * 900000));
    }

    localOtps.set(cleanMobile, {
      code,
      expiresAt: Date.now() + 10 * 60 * 1000,
      attempts: 0,
    });
    return {
      success: true,
      provider: 'free-otp',
      mobile: cleanMobile,
      otpCode: code,
      message: `Verification OTP generated for +91 ${cleanMobile}`,
    };
  },

  async verifyRealMobileOtp(otpCode, mobile) {
    const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
    const cleanCode = String(otpCode || '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      return { success: false, message: 'Please enter a valid 6-digit OTP code.' };
    }
    if (activeTargetMobile && activeTargetMobile !== cleanMobile) {
      return { success: false, message: 'Mobile number changed. Please click Get OTP again.' };
    }

    const rec = localOtps.get(cleanMobile);
    if (rec) {
      if (Date.now() > rec.expiresAt) {
        localOtps.delete(cleanMobile);
        return { success: false, message: 'OTP has expired! Please request a new one.' };
      }
      rec.attempts += 1;
      if (rec.attempts > 5) {
        localOtps.delete(cleanMobile);
        return { success: false, message: 'Too many wrong attempts. Please request a new OTP.' };
      }
      if (rec.code !== cleanCode) {
        return { success: false, message: 'Incorrect OTP code entered.' };
      }
      localOtps.delete(cleanMobile);
      return {
        success: true,
        provider: 'free-otp',
        firebasePhoneUid: '',
        phoneNumber: `+91${cleanMobile}`,
        message: 'Mobile number verified successfully!',
      };
    }

    if (await isExpressBackendAvailable()) {
      const res = await apiJson('/api/auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({ mobile: cleanMobile, code: cleanCode }),
      });
      if (res.data) {
        return {
          success: Boolean(res.data.success),
          provider: res.data.provider || 'sms',
          firebasePhoneUid: '',
          phoneNumber: `+91${cleanMobile}`,
          message: res.data.message || 'Verification completed.',
        };
      }
    }

    return { success: false, message: 'OTP expired or not found. Please click Get OTP again.' };
  },

  generateUniqueReferralCode,

  async registerUser(payload) {
    const uname = String(payload?.username || '').trim().slice(0, 64);
    const pwd = String(payload?.password || '').trim().slice(0, 128);
    const cleanMobile = String(payload?.mobile || '').replace(/\D/g, '').slice(-10);

    if (!uname || uname.length < 3 || !pwd || pwd.length < 4) {
      return { success: false, message: 'Valid username and password required.' };
    }

    const users = getLocalUsersMap();
    const ownReferralCode = generateUniqueReferralCode(uname);
    let enteredRefCode = String(payload?.referralCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
    if (enteredRefCode === ownReferralCode) {
      enteredRefCode = '';
    }

    let referredByUsername = '';
    if (enteredRefCode) {
      const localReferrer = Object.values(users).find(
        (u) => u && u.username && u.username !== uname && (u.referralCode === enteredRefCode || generateUniqueReferralCode(u.username) === enteredRefCode)
      );
      if (localReferrer) {
        referredByUsername = localReferrer.username;
      } else {
        try {
          const ctx = await getFirestoreContext();
          if (ctx) {
            const q = ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referralCode', '==', enteredRefCode));
            const qs = await getDocsServerFirst(ctx, q);
            if (qs && !qs.empty) {
              const refDoc = qs.docs[0].data();
              if (refDoc && refDoc.username && refDoc.username !== uname) {
                referredByUsername = refDoc.username;
              }
            }
          }
        } catch {}
      }
    }

    const docId = toDocId(uname);
    const now = new Date().toISOString().slice(0, 64);
    const newUser = buildValidFirestoreUser({
      docId,
      username: uname,
      password: pwd,
      mobile: cleanMobile,
      mobileVerified: true,
      email: `${cleanMobile || uname}@accountfunds.in`.slice(0, 160),
      registeredAt: now,
      lastLoginAt: '',
      loginCount: 0,
      loginHistory: [],
      accountDetails: null,
      autodebitDetails: null,
      activated: false,
      activationStatus: 'not_submitted',
      rejectionMessage: '',
      activationCode: '',
      otpProvider: String(payload?.otpProvider || 'free-otp').slice(0, 40),
      firebasePhoneUid: String(payload?.firebasePhoneUid || '').slice(0, 128),
      balance: 0,
      commission: 0,
      transactions: [],
      referralCode: ownReferralCode,
      referredByCode: enteredRefCode,
      referredBy: referredByUsername,
    });

    const hasExpress = await isExpressBackendAvailable();
    if (hasExpress) {
      const res = await apiJson('/api/users/register', {
        method: 'POST',
        body: JSON.stringify({
          mobile: cleanMobile,
          username: uname,
          password: pwd,
          email: newUser.email,
          referralCode: ownReferralCode,
          referredByCode: enteredRefCode,
          referredBy: referredByUsername,
        }),
      });
      if (res.data && !res.ok && res.data.message && !/already|taken/i.test(res.data.message)) {
        return { success: false, message: res.data.message };
      }
    }

    recentlyDeletedUsers.delete(uname);
    users[uname] = newUser;
    saveLocalUsersMap(users);
    const refNote = enteredRefCode ? ` • Ref: ${enteredRefCode}${referredByUsername ? ` (@${referredByUsername})` : ''}` : '';
    const act = pushLocalActivity(uname, 'register', `New user registered with OTP verified mobile +91 ${cleanMobile}${refNote}`, 'registration', 'success', cleanMobile);
    broadcastSyncEvent('register');

    await withTimeout(
      (async () => {
        const cfg = getActiveCloudConfig();
        const tasks = [];
        const fsCtx = firestoreContext || (await getFirestoreContext());
        if (fsCtx) {
          tasks.push(
            setUserDocSafe(fsCtx, fsCtx.fs.doc(fsCtx.db, COLLECTIONS.users, docId), newUser).catch((err) => {
              console.error('Firestore registerUser error:', err);
            })
          );
          if (act) tasks.push(fsCreateActivity(act).catch(() => {}));
        }
        if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
          tasks.push(rtdbFetch(`users/${encodeURIComponent(docId)}`, 'PUT', newUser));
          if (act) tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
        }
        await Promise.allSettled(tasks);
      })(),
      2500
    );
    broadcastSyncEvent('register');

    return {
      success: true,
      message: 'Registration successful! Please login with your mobile number or username and password.',
      user: newUser,
    };
  },

  async loginUser(payload) {
    const identifier = String(payload?.identifier || '').trim();
    const password = String(payload?.password || '').trim();

    if (await isExpressBackendAvailable()) {
      const res = await apiJson('/api/users/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password, localFallbackUser: findLocalUser(identifier) || undefined }),
      });
      if (res.ok && res.data?.success && res.data.user) {
        const users = getLocalUsersMap();
        users[res.data.user.username] = res.data.user;
        saveLocalUsersMap(users);
        syncUserStatsToLocalKeys(res.data.user);
        const loginAct = pushLocalActivity(
          res.data.user.username,
          'login',
          'User logged in successfully (Session active)',
          'auth',
          'success',
          res.data.user.mobile
        );
        broadcastSyncEvent('login');
        const fsSyncTasks = [
          fsUpsertUser(res.data.user.username, {
            lastLoginAt: res.data.user.lastLoginAt,
            loginCount: res.data.user.loginCount,
            loginHistory: res.data.user.loginHistory,
          }).catch((err) => console.error('Firestore loginUser user upsert warning:', err)),
        ];
        if (loginAct) {
          fsSyncTasks.push(
            fsCreateActivity(loginAct).catch((err) => console.error('Firestore loginUser activity warning:', err))
          );
        }
        await withTimeout(Promise.allSettled(fsSyncTasks), 2500);
        return {
          success: true,
          username: res.data.username || res.data.user.username,
          message: res.data.message || 'Login successful!',
          user: res.data.user,
        };
      }
      if (res.status === 401 || res.status === 404) {
        const localHit = findLocalUser(identifier);
        const fsHit = localHit || (await fsFindUser(identifier, true).catch(() => null));
        if (!fsHit) {
          return { success: false, message: res.data?.message || 'Account not found or incorrect password!' };
        }
      }
    }

    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      await pullAllFromRtdbIfConfigured();
    }

    let userRecord = null;
    const idDigits = identifier.replace(/\D/g, '').slice(-10);
    try {
      const fsCtx = await getFirestoreContext();
      if (fsCtx && idDigits.length === 10 && idDigits === identifier.replace(/\D/g, '').slice(-10) && !/^[a-zA-Z]/.test(identifier)) {
        const qs = await getDocsServerFirst(
          fsCtx,
          fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.users), fsCtx.fs.where('mobile', '==', idDigits))
        );
        if (qs && !qs.empty) {
          const matches = qs.docs.map((d) => decodeRunStateFromUser(d.data(), d.id)).filter(Boolean);
          matches.sort((a, b) => new Date(b.registeredAt || 0).getTime() - new Date(a.registeredAt || 0).getTime());
          userRecord = matches.find((m) => m.password === password) || matches[0];
        }
      }
      if (!userRecord) {
        const remoteFsUser = await fsFindUser(identifier, true);
        if (remoteFsUser) userRecord = remoteFsUser;
      }
      if (userRecord) {
        const users = getLocalUsersMap();
        users[userRecord.username] = userRecord;
        saveLocalUsersMap(users);
      }
    } catch {}

    if (!userRecord) {
      const localMap = getLocalUsersMap();
      if (localMap[identifier]) {
        userRecord = localMap[identifier];
      } else if (idDigits.length === 10) {
        const localMatches = Object.values(localMap).filter(
          (u) => u && (u.mobile === idDigits || u.accountDetails?.contactNumber === idDigits)
        );
        localMatches.sort((a, b) => new Date(b.registeredAt || 0).getTime() - new Date(a.registeredAt || 0).getTime());
        userRecord = localMatches.find((m) => m.password === password) || localMatches[0] || null;
      } else {
        userRecord = findLocalUser(identifier);
      }
    }

    if (!userRecord) {
      return { success: false, message: 'Account not found with this username or mobile!' };
    }
    if (userRecord.password !== password) {
      const failAct = pushLocalActivity(userRecord.username, 'login_failed', 'Failed login attempt (invalid password)', 'auth', 'failed', userRecord.mobile);
      if (failAct) {
        void fsCreateActivity(failAct).catch(() => {});
      }
      broadcastSyncEvent('login_failed');
      return { success: false, message: 'Incorrect password!' };
    }

    const now = new Date().toISOString().slice(0, 64);
    const nextHistory = Array.isArray(userRecord.loginHistory)
      ? [...userRecord.loginHistory, now].slice(-50)
      : [now];
    const nextCount = (Number(userRecord.loginCount) || 0) + 1;
    const resolvedRefCode = userRecord.referralCode || generateUniqueReferralCode(userRecord.username);
    const updatedUser = {
      ...userRecord,
      referralCode: resolvedRefCode,
      lastLoginAt: now,
      loginCount: nextCount,
      loginHistory: nextHistory,
    };

    const users = getLocalUsersMap();
    users[userRecord.username] = updatedUser;
    saveLocalUsersMap(users);
    syncUserStatsToLocalKeys(updatedUser);
    const act = pushLocalActivity(userRecord.username, 'login', 'User logged in successfully', 'auth', 'success', userRecord.mobile);
    broadcastSyncEvent('login');

    const loginPatch = {
      referralCode: resolvedRefCode,
      lastLoginAt: now,
      loginCount: nextCount,
      loginHistory: nextHistory,
    };
    const syncTasks = [
      fsUpsertUser(userRecord.username, loginPatch).catch(() => {}),
    ];
    if (act) syncTasks.push(fsCreateActivity(act).catch(() => {}));
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      syncTasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(userRecord.username))}`, 'PATCH', loginPatch));
      if (act) syncTasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
    }
    await withTimeout(Promise.allSettled(syncTasks), 2500);

    return {
      success: true,
      username: updatedUser.username,
      message: 'Login successful!',
      user: updatedUser,
    };
  },

  async getUserProfile(u) {
    if (!u || u === 'demo') return null;
    const cfg = getActiveCloudConfig();
    try {
      const fsUser = await fsFindUser(u, false);
      if (fsUser) {
        const users = getLocalUsersMap();
        users[fsUser.username || u] = fsUser;
        saveLocalUsersMap(users);
        return fsUser;
      }
    } catch {}
    if (await isExpressBackendAvailable()) {
      const res = await apiJson(`/api/users/profile/${encodeURIComponent(u)}`);
      if (res.ok && res.data?.success && res.data.user) {
        const users = getLocalUsersMap();
        users[res.data.user.username] = res.data.user;
        saveLocalUsersMap(users);
        return res.data.user;
      }
    }
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      const r = await rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'GET');
      if (r.ok && r.data) {
        const users = getLocalUsersMap();
        users[r.data.username || u] = r.data;
        saveLocalUsersMap(users);
        return r.data;
      }
    }
    return findLocalUser(u);
  },

  subscribeUserProfile(u, cb) {
    let stopped = false;
    let pollTimer = null;
    let unsubFirestore = null;
    let sseHandler = null;
    let focusHandler = null;
    let onlineHandler = null;
    let visibilityHandler = null;
    let fsUserState = null;
    let expressUserState = null;
    let fsLiveHealthy = false;
    let lastEmittedFp = '';
    let lastForcedTickAt = 0;

    const buildUserFp = (usr) => {
      if (!usr) return '';
      const txns = Array.isArray(usr.transactions) ? usr.transactions : [];
      const lastTxn = txns.length > 0 ? txns[txns.length - 1] : null;
      const acc = usr.accountDetails || {};
      return [
        usr.username || '',
        usr.activated ? '1' : '0',
        usr.activationStatus || '',
        usr.rejectionMessage || '',
        safeNum(usr.balance),
        safeNum(usr.commission),
        txns.length,
        lastTxn?.id || lastTxn?.timestamp || '',
        usr.activationCode || '',
        usr.referralCode || '',
        usr.referredByCode || '',
        acc.bankName || '',
        acc.accountNumber || '',
        usr.autodebitDetails ? '1' : '0',
        usr.runStopped ? '1' : '0',
        usr.runStopReason || '',
        safeNum(usr.runLimit),
        Math.floor(safeNum(usr.runCycleVersion)),
      ].join('|');
    };

    let lastFsStatus = '';
    let lastFsTransitionAt = 0;
    let lastSseTransition = { status: '', at: 0 };

    const resolveEffectiveStatus = (usr) => {
      if (!usr) return 'not_submitted';
      if (usr.activationStatus === 'rejected') return 'rejected';
      if (usr.activationStatus === 'pending_approval') return 'pending_approval';
      if (usr.activated === true && (usr.activationStatus === 'approved' || !usr.activationStatus)) {
        return 'approved';
      }
      return usr.activationStatus || 'not_submitted';
    };

    const mergeAndEmitUser = () => {
      if (stopped) return;
      const localUser = findLocalUser(u);
      const candidates = [localUser, expressUserState, fsUserState].filter(Boolean);
      if (candidates.length === 0) return;

      let merged = { ...candidates[0] };
      for (const c of candidates.slice(1)) {
        const prevTxns = Array.isArray(merged.transactions) ? merged.transactions : [];
        const nextTxns = Array.isArray(c.transactions) ? c.transactions : [];
        const prevHist = Array.isArray(merged.loginHistory) ? merged.loginHistory : [];
        const nextHist = Array.isArray(c.loginHistory) ? c.loginHistory : [];
        const mergedRun = mergeRunCycleFields(merged, c);
        const receiptSettledEmpty =
          mergedRun.runStopped &&
          mergedRun.runStopReason === 'receipt_settled' &&
          ((safeNum(c.balance) === 0 && nextTxns.length === 0) ||
            (safeNum(merged.balance) === 0 && prevTxns.length === 0));
        merged = {
          ...merged,
          ...c,
          ...mergedRun,
          mobile: c.mobile || merged.mobile || '',
          accountDetails: mergeAccountDetails(merged.accountDetails, c.accountDetails),
          autodebitDetails: c.autodebitDetails || merged.autodebitDetails || null,
          loginCount: Math.max(Math.floor(safeNum(merged.loginCount)), Math.floor(safeNum(c.loginCount))),
          loginHistory: nextHist.length >= prevHist.length ? nextHist : prevHist,
          transactions: receiptSettledEmpty ? [] : (nextTxns.length >= prevTxns.length ? nextTxns : prevTxns),
          balance: receiptSettledEmpty
            ? 0
            : (Math.max(safeNum(merged.balance), safeNum(c.balance)) === 0 && (c.balance === 0 || merged.balance === 0)
              ? safeNum(c.balance)
              : (nextTxns.length >= prevTxns.length ? safeNum(c.balance) : safeNum(merged.balance))),
          commission: receiptSettledEmpty ? 0 : (nextTxns.length >= prevTxns.length ? safeNum(c.commission) : safeNum(merged.commission)),
        };
      }

      const userUtrs = getLocalUtrs()
        .filter((w) => w && w.username === u && isUtrNonBonus(w))
        .sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());
      const latestUtr = userUtrs[0] || null;
      const latestUtrRank = latestUtr ? utrStatusRank(latestUtr.status) : 0;

      const pendingGuard = getPendingUtrGuard(u);
      const guardUtrObj = pendingGuard?.utrId ? userUtrs.find((w) => w.id === pendingGuard.utrId) : null;
      const hasLegitPendingUtr = Boolean(
        (pendingGuard && (!guardUtrObj || utrStatusRank(guardUtrObj.status) === 1)) ||
        (latestUtr && latestUtrRank === 1 && !getApprovedLock(u))
      );
      if (pendingGuard && guardUtrObj && utrStatusRank(guardUtrObj.status) > 1) {
        clearPendingUtrGuard(u);
      }

      const approvedSources = candidates.filter((s) => resolveEffectiveStatus(s) === 'approved');
      const rejectedSources = candidates.filter((s) => resolveEffectiveStatus(s) === 'rejected');
      const pendingSources = candidates.filter((s) => resolveEffectiveStatus(s) === 'pending_approval');

      const remoteRejected = [fsUserState, expressUserState].filter((s) => resolveEffectiveStatus(s) === 'rejected');
      const remoteApproved = [fsUserState, expressUserState].filter((s) => resolveEffectiveStatus(s) === 'approved');
      const resolvedHasOnlyNotSubmitted = (a, b) => {
        const list = [a, b].filter(Boolean);
        return list.length > 0 && list.every((s) => resolveEffectiveStatus(s) === 'not_submitted');
      };
      const bankExplicitlyRemoved =
        merged.accountDetails === null &&
        merged.autodebitDetails === null &&
        !merged.activated &&
        resolvedHasOnlyNotSubmitted(fsUserState, expressUserState);

      let finalStatus = 'not_submitted';
      let finalActivated = false;
      let finalMessage = '';

      if (bankExplicitlyRemoved) {
        finalStatus = 'not_submitted';
        finalActivated = false;
        finalMessage = '';
        clearApprovedLock(u);
        clearPendingUtrGuard(u);
      } else if (hasLegitPendingUtr && pendingSources.length > 0 && latestUtrRank !== 3) {
        finalStatus = 'pending_approval';
        finalActivated = false;
        finalMessage =
          pendingSources.find((s) => s.rejectionMessage)?.rejectionMessage ||
          merged.rejectionMessage ||
          '';
      } else if (remoteRejected.length > 0 && remoteApproved.length === 0) {
        finalStatus = 'rejected';
        finalActivated = false;
        finalMessage =
          remoteRejected[0].rejectionMessage ||
          merged.rejectionMessage ||
          'ADMIN REJECTED YOUR PAYMENT. KINDLY PAY THE CHARGES AND RUN.';
        clearApprovedLock(u);
      } else if (remoteRejected.length > 0 && remoteApproved.length > 0) {
        const sseWinsReject = lastSseTransition.status === 'rejected' && lastSseTransition.at >= lastFsTransitionAt;
        const fsWinsReject = resolveEffectiveStatus(fsUserState) === 'rejected' && lastFsTransitionAt >= lastSseTransition.at;
        if (sseWinsReject || fsWinsReject) {
          finalStatus = 'rejected';
          finalActivated = false;
          finalMessage =
            remoteRejected[0].rejectionMessage ||
            'ADMIN REJECTED YOUR PAYMENT. KINDLY PAY THE CHARGES AND RUN.';
          clearApprovedLock(u);
        } else {
          finalStatus = 'approved';
          finalActivated = true;
          finalMessage = remoteApproved[0].rejectionMessage || fsUserState?.rejectionMessage || expressUserState?.rejectionMessage || '';
          setApprovedLock(u);
          clearPendingUtrGuard(u);
        }
      } else if (approvedSources.length > 0 || latestUtrRank === 3) {
        finalStatus = 'approved';
        finalActivated = true;
        finalMessage =
          (fsUserState && resolveEffectiveStatus(fsUserState) === 'approved' ? fsUserState.rejectionMessage : undefined) ??
          (expressUserState && resolveEffectiveStatus(expressUserState) === 'approved' ? expressUserState.rejectionMessage : undefined) ??
          approvedSources[0]?.rejectionMessage ??
          merged.rejectionMessage ??
          '';
        setApprovedLock(u);
        clearPendingUtrGuard(u);
      } else if (rejectedSources.length > 0) {
        finalStatus = 'rejected';
        finalActivated = false;
        finalMessage = rejectedSources[0].rejectionMessage || 'ADMIN REJECTED YOUR PAYMENT. KINDLY PAY THE CHARGES AND RUN.';
        clearApprovedLock(u);
      } else if (pendingSources.length > 0) {
        finalStatus = 'pending_approval';
        finalActivated = false;
        finalMessage = pendingSources[0].rejectionMessage || '';
      } else {
        finalStatus = 'not_submitted';
        finalActivated = false;
        finalMessage = merged.rejectionMessage || '';
      }

      merged.activated = finalActivated;
      merged.activationStatus = finalStatus;
      merged.rejectionMessage = finalMessage;

      const fp = buildUserFp(merged);
      if (fp === lastEmittedFp) return;
      lastEmittedFp = fp;

      const users = getLocalUsersMap();
      users[merged.username || u] = merged;
      saveLocalUsersMap(users);
      cb(merged);
    };

    const emitLocal = () => {
      if (stopped) return;
      const user = findLocalUser(u);
      if (user) {
        if (!fsUserState && !expressUserState) {
          const fp = buildUserFp(user);
          if (fp === lastEmittedFp) return;
          lastEmittedFp = fp;
          cb(user);
        } else {
          mergeAndEmitUser();
        }
      }
    };

    localListeners.add(emitLocal);
    emitLocal();

    let fsCtxRef = null;
    let boundDocId = toDocId(u);
    let fallbackQueried = false;
    let everExistedInFs = false;
    let attemptedMissingBackfill = false;

    const tryBackfillMissingUser = async () => {
      if (stopped || everExistedInFs || attemptedMissingBackfill) return;
      if (!u || u === 'demo' || isRecentlyDeleted(u)) return;
      const localU = findLocalUser(u);
      if (!localU || !localU.username || !localU.password) return;
      attemptedMissingBackfill = true;
      const cleanObj = buildValidFirestoreUser(localU, {
        lastLoginAt: localU.lastLoginAt || new Date().toISOString().slice(0, 64),
      });
      void fsUpsertUser(u, cleanObj).catch(() => {});
    };

    const recordFsSnapshot = (data) => {
      if (!data) return;
      const decoded = decodeRunStateFromUser(data, boundDocId);
      const nextSt = resolveEffectiveStatus(decoded);
      if (nextSt !== lastFsStatus) {
        lastFsStatus = nextSt;
        lastFsTransitionAt = Date.now();
      }
      fsUserState = decoded;
      mergeAndEmitUser();
    };

    const attachDocSnapshot = (ctx, targetDocId) => {
      if (stopped || !ctx) return;
      if (typeof unsubFirestore === 'function') {
        try { unsubFirestore(); } catch {}
        unsubFirestore = null;
      }
      boundDocId = targetDocId;
      const docRef = ctx.fs.doc(ctx.db, COLLECTIONS.users, targetDocId);
      const path = `${COLLECTIONS.users}/${targetDocId}`;
      unsubFirestore = ctx.fs.onSnapshot(
        docRef,
        (snap) => {
          if (stopped) return;
          fsLiveHealthy = true;
          if (snap.exists()) {
            everExistedInFs = true;
            recordFsSnapshot(decodeRunStateFromUser(snap.data(), snap.id));
          } else if (!fallbackQueried) {
            fallbackQueried = true;
            void fetchFsUserByUsername(ctx);
          }
        },
        (error) => {
          fsLiveHealthy = false;
          handleSnapshotError(error, OperationType.GET, path);
        }
      );
    };

    const fetchFsUserByUsername = async (ctx) => {
      if (stopped || firestoreQuotaBlocked || !ctx || !u || u === 'demo') return;
      try {
        const limitFn = typeof ctx.fs.limit === 'function' ? ctx.fs.limit : null;
        const q = limitFn
          ? ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('username', '==', u), limitFn(5))
          : ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('username', '==', u));
        const qs = await getDocsServerFirst(ctx, q);
        if (!stopped && qs && !qs.empty) {
          everExistedInFs = true;
          const foundDoc = qs.docs[0];
          if (foundDoc.id && foundDoc.id !== boundDocId) {
            attachDocSnapshot(ctx, foundDoc.id);
          }
          recordFsSnapshot(decodeRunStateFromUser(foundDoc.data(), foundDoc.id));
        } else if (!stopped && qs && qs.empty) {
          tryBackfillMissingUser();
        }
      } catch {}
    };

    const fetchFsUserOnce = async () => {
      if (stopped || firestoreQuotaBlocked || !u || u === 'demo') return null;
      const ctx = fsCtxRef || (await getFirestoreContext());
      if (stopped || firestoreQuotaBlocked || !ctx) return null;
      fsCtxRef = ctx;
      try {
        const snap = await getDocServerFirst(ctx, ctx.fs.doc(ctx.db, COLLECTIONS.users, boundDocId));
        if (!stopped && snap && snap.exists()) {
          everExistedInFs = true;
          recordFsSnapshot(decodeRunStateFromUser(snap.data(), snap.id));
          return ctx;
        }
        await fetchFsUserByUsername(ctx);
      } catch {}
      return ctx;
    };

    const setupRemote = async () => {
      const cfg = getActiveCloudConfig();
      const [ctx, hasBackend] = await Promise.all([getFirestoreContext(), isExpressBackendAvailable()]);
      if (stopped) return;
      if (ctx && !firestoreQuotaBlocked && u && u !== 'demo') {
        fsCtxRef = ctx;
        attachDocSnapshot(ctx, boundDocId);
      }

      const fetchExpressProfile = async () => {
        if (stopped || backendAvailable !== true || !u || u === 'demo') return;
        const res = await apiJson(`/api/users/profile/${encodeURIComponent(u)}`);
        if (!stopped && res.ok && res.data?.success && res.data.user) {
          expressUserState = res.data.user;
          mergeAndEmitUser();
        }
      };

      if (hasBackend) {
        ensureServerSseConnected();
        void fetchExpressProfile();
      }
      sseHandler = (detail) => {
        if (stopped) return;
        if (detail?.username && detail.username !== u) return;
        if (detail?.type === 'transaction' || detail?.type === 'activity') return;

        const evtType = String(detail?.type || '');
        if (
          evtType === 'admin_approve_utr' ||
          evtType === 'admin_approve_user' ||
          evtType === 'admin_reject_utr' ||
          evtType === 'admin_reject_user' ||
          evtType === 'admin_toggle_user' ||
          evtType === 'admin_user_message' ||
          evtType === 'run_state_updated'
        ) {
          const base = expressUserState || findLocalUser(u) || { username: u };
          const nextState = { ...base };
          if (detail.activationStatus) {
            nextState.activationStatus = detail.activationStatus;
            nextState.activated = Boolean(detail.activated ?? detail.activationStatus === 'approved');
            lastSseTransition = { status: nextState.activationStatus, at: Date.now() };
            if (nextState.activationStatus === 'approved') {
              setApprovedLock(u);
              clearPendingUtrGuard(u);
            } else if (nextState.activationStatus === 'rejected') {
              clearApprovedLock(u);
              clearPendingUtrGuard(u);
            }
          }
          if (detail.rejectionMessage !== undefined) {
            nextState.rejectionMessage = String(detail.rejectionMessage || '');
          }
          if (detail.runCycleVersion !== undefined) {
            nextState.runCycleVersion = Math.floor(safeNum(detail.runCycleVersion));
          }
          if (detail.runStopped !== undefined) {
            nextState.runStopped = Boolean(detail.runStopped);
          }
          if (detail.runStopReason !== undefined) {
            nextState.runStopReason = String(detail.runStopReason || '').slice(0, 48);
          }
          if (detail.runLimit !== undefined) {
            nextState.runLimit = safeNum(detail.runLimit);
          }
          expressUserState = nextState;
          mergeAndEmitUser();
        }
        void fetchExpressProfile();
      };
      sseListeners.add(sseHandler);

      const tick = async (force = false) => {
        if (stopped) return;
        if (!force && typeof document !== 'undefined' && document.hidden) return;
        const now = Date.now();
        if (force && now - lastForcedTickAt < 10000) return;
        if (force) lastForcedTickAt = now;

        const okBackend = await isExpressBackendAvailable();
        if (okBackend) ensureServerSseConnected();

        const activeCfg = getActiveCloudConfig();
        if (activeCfg.mode === 'rtdb' && activeCfg.rtdbUrl) {
          const r = await rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'GET');
          if (!stopped && r.ok && r.data) {
            expressUserState = r.data;
            mergeAndEmitUser();
          }
        } else if (!fsLiveHealthy && !firestoreQuotaBlocked) {
          await fetchFsUserOnce();
        }
        if (backendAvailable === true && (force || !sseSource)) {
          await fetchExpressProfile();
        }
      };

      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        void tick(true);
      }
      let pollTickCount = 0;
      pollTimer = setInterval(() => {
        pollTickCount += 1;
        const activeMode = getActiveCloudConfig().mode;
        const isRtdb = activeMode === 'rtdb';
        if (
          isRtdb ||
          (backendAvailable === true && !sseSource) ||
          (!fsLiveHealthy && !firestoreQuotaBlocked && pollTickCount % 5 === 0)
        ) {
          void tick(false);
        }
      }, 3000);

      if (typeof window !== 'undefined') {
        focusHandler = () => void tick(true);
        onlineHandler = () => void tick(true);
        window.addEventListener('focus', focusHandler);
        window.addEventListener('online', onlineHandler);
      }
      if (typeof document !== 'undefined') {
        visibilityHandler = () => {
          if (!stopped && !document.hidden) void tick(true);
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }
    };

    void setupRemote();

    return () => {
      stopped = true;
      localListeners.delete(emitLocal);
      if (sseHandler) sseListeners.delete(sseHandler);
      if (focusHandler && typeof window !== 'undefined') window.removeEventListener('focus', focusHandler);
      if (onlineHandler && typeof window !== 'undefined') window.removeEventListener('online', onlineHandler);
      if (visibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityHandler);
      if (typeof unsubFirestore === 'function') unsubFirestore();
      if (pollTimer) clearInterval(pollTimer);
    };
  },

  subscribeUserUtrs(u, cb) {
    let stopped = false;
    let pollTimer = null;
    let unsubFirestore = null;
    let sseHandler = null;
    let focusHandler = null;
    let onlineHandler = null;
    let visibilityHandler = null;
    let fsUtrs = null;
    let expressUtrs = null;
    let fsLiveHealthy = false;
    let lastEmittedFp = '';
    let lastForcedTickAt = 0;

    const statusScore = (s) => {
      const str = String(s || '').toLowerCase();
      if (str.includes('approved') || str.includes('receipt') || str.includes('activated')) return 3;
      if (str.includes('rejected')) return 2;
      return 1;
    };

    const mergeAndEmitUtrs = () => {
      if (stopped) return;
      const byId = new Map();
      const applyList = (arr) => {
        (Array.isArray(arr) ? arr : []).forEach((w) => {
          if (!w || !w.id) return;
          const prev = byId.get(w.id);
          if (!prev || statusScore(w.status) >= statusScore(prev.status)) {
            byId.set(w.id, { ...(prev || {}), ...w });
          }
        });
      };
      applyList(getLocalUtrs().filter((w) => w && w.username === u));
      applyList(expressUtrs);
      applyList(fsUtrs);

      const items = Array.from(byId.values());
      items.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());

      const fp = items.map((w) => `${w.id}:${w.status}:${w.utr || ''}:${w.amount || ''}`).join(';');
      if (fp === lastEmittedFp) return;
      lastEmittedFp = fp;

      const localOthers = getLocalUtrs().filter((w) => w && w.username !== u);
      saveLocalUtrs([...items, ...localOthers]);
      cb(items);
    };

    const emitLocal = () => {
      if (stopped) return;
      mergeAndEmitUtrs();
    };

    localListeners.add(emitLocal);
    emitLocal();

    let fsCtxRef = null;

    const fetchFsUtrsOnce = async () => {
      if (stopped || firestoreQuotaBlocked || !u || u === 'demo') return null;
      const ctx = fsCtxRef || (await getFirestoreContext());
      if (stopped || firestoreQuotaBlocked || !ctx) return null;
      fsCtxRef = ctx;
      try {
        const limitFn = typeof ctx.fs.limit === 'function' ? ctx.fs.limit : null;
        const q = limitFn
          ? ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.utrs), ctx.fs.where('username', '==', u), limitFn(50))
          : ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.utrs), ctx.fs.where('username', '==', u));
        const qs = await getDocsServerFirst(ctx, q);
        if (!stopped && qs) {
          if (qs.metadata?.fromCache && qs.empty) return ctx;
          fsUtrs = qs.docs.map((d) => d.data()).filter(Boolean);
          mergeAndEmitUtrs();
        }
      } catch {}
      return ctx;
    };

    const setupFirestore = async () => {
      if (firestoreQuotaBlocked) return null;
      const ctx = await getFirestoreContext();
      if (stopped || firestoreQuotaBlocked || !ctx || !u || u === 'demo') return ctx;
      fsCtxRef = ctx;
      const limitFn = typeof ctx.fs.limit === 'function' ? ctx.fs.limit : null;
      const q = limitFn
        ? ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.utrs), ctx.fs.where('username', '==', u), limitFn(50))
        : ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.utrs), ctx.fs.where('username', '==', u));
      unsubFirestore = ctx.fs.onSnapshot(
        q,
        (qs) => {
          if (stopped) return;
          if (qs.metadata?.fromCache && qs.empty) return;
          fsLiveHealthy = true;
          fsUtrs = qs.docs.map((d) => d.data()).filter(Boolean);
          mergeAndEmitUtrs();
        },
        (error) => {
          fsLiveHealthy = false;
          handleSnapshotError(error, OperationType.LIST, COLLECTIONS.utrs);
        }
      );
      return ctx;
    };

    const setupRemote = async () => {
      const cfg = getActiveCloudConfig();
      const [, hasBackend] = await Promise.all([setupFirestore(), isExpressBackendAvailable()]);
      if (stopped) return;

      const fetchExpressUtrs = async () => {
        if (stopped || backendAvailable !== true || !u || u === 'demo') return;
        const res = await apiJson(`/api/users/profile/${encodeURIComponent(u)}`);
        if (!stopped && res.ok && res.data?.success && Array.isArray(res.data.utrs)) {
          expressUtrs = res.data.utrs;
          mergeAndEmitUtrs();
        }
      };

      if (hasBackend) {
        ensureServerSseConnected();
        void fetchExpressUtrs();
      }
      sseHandler = (detail) => {
        if (stopped) return;
        if (detail?.username && detail.username !== u) return;
        if (detail?.type === 'transaction' || detail?.type === 'activity') return;

        if (detail?.utrId && detail?.utrStatus && Array.isArray(expressUtrs)) {
          let touched = false;
          expressUtrs = expressUtrs.map((w) => {
            if (w && (w.id === detail.utrId || w.utr === detail.utrId)) {
              touched = true;
              return { ...w, status: detail.utrStatus };
            }
            return w;
          });
          if (touched) mergeAndEmitUtrs();
        }
        void fetchExpressUtrs();
      };
      sseListeners.add(sseHandler);

      const tick = async (force = false) => {
        if (stopped) return;
        if (!force && typeof document !== 'undefined' && document.hidden) return;
        const now = Date.now();
        if (force && now - lastForcedTickAt < 10000) return;
        if (force) lastForcedTickAt = now;

        const okBackend = await isExpressBackendAvailable();
        if (okBackend) ensureServerSseConnected();

        const activeCfg = getActiveCloudConfig();
        if (activeCfg.mode === 'rtdb' && activeCfg.rtdbUrl) {
          const r = await rtdbFetch('utrs', 'GET');
          if (!stopped && r.ok && r.data && typeof r.data === 'object') {
            expressUtrs = Object.values(r.data).filter((w) => w && w.username === u);
            mergeAndEmitUtrs();
          }
        } else if (!fsLiveHealthy && !firestoreQuotaBlocked) {
          await fetchFsUtrsOnce();
        }
        if (backendAvailable === true && (force || !sseSource)) {
          await fetchExpressUtrs();
        }
      };

      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        void tick(true);
      }
      let pollTickCount = 0;
      pollTimer = setInterval(() => {
        pollTickCount += 1;
        const activeMode = getActiveCloudConfig().mode;
        const isRtdb = activeMode === 'rtdb';
        if (
          isRtdb ||
          (backendAvailable === true && !sseSource) ||
          (!fsLiveHealthy && !firestoreQuotaBlocked && pollTickCount % 5 === 0)
        ) {
          void tick(false);
        }
      }, 3000);

      if (typeof window !== 'undefined') {
        focusHandler = () => void tick(true);
        onlineHandler = () => void tick(true);
        window.addEventListener('focus', focusHandler);
        window.addEventListener('online', onlineHandler);
      }
      if (typeof document !== 'undefined') {
        visibilityHandler = () => {
          if (!stopped && !document.hidden) void tick(true);
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }
    };

    void setupRemote();

    return () => {
      stopped = true;
      localListeners.delete(emitLocal);
      if (sseHandler) sseListeners.delete(sseHandler);
      if (focusHandler && typeof window !== 'undefined') window.removeEventListener('focus', focusHandler);
      if (onlineHandler && typeof window !== 'undefined') window.removeEventListener('online', onlineHandler);
      if (visibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityHandler);
      if (typeof unsubFirestore === 'function') unsubFirestore();
      if (pollTimer) clearInterval(pollTimer);
    };
  },

  subscribeUserReferrals(u, referralCode, cb) {
    let stopped = false;
    let pollTimer = null;
    let unsubByCode = null;
    let unsubByUser = null;
    let focusHandler = null;
    let visibilityHandler = null;
    const cleanUser = String(u || '').trim();
    const myCode = String(referralCode || generateUniqueReferralCode(cleanUser)).trim().toUpperCase();

    let fsByCode = [];
    let fsByUser = [];
    let expressRefs = [];
    let fsLiveHealthy = false;
    let lastForcedTickAt = 0;

    const isReferredActivated = (rec) => {
      if (!rec) return false;
      if (rec.activationStatus === 'approved') return true;
      if (rec.activated === true && rec.activationStatus !== 'rejected' && rec.activationStatus !== 'pending_approval') {
        return true;
      }
      return false;
    };

    const mergeAndEmit = () => {
      if (stopped) return;
      const byName = new Map();
      const applyList = (arr) => {
        (Array.isArray(arr) ? arr : []).forEach((rec) => {
          if (!rec || !rec.username || rec.username === cleanUser || rec.username === 'demo') return;
          const matchesCode = myCode && String(rec.referredByCode || '').trim().toUpperCase() === myCode;
          const matchesName = cleanUser && String(rec.referredBy || '').trim().toLowerCase() === cleanUser.toLowerCase();
          if (!matchesCode && !matchesName) return;
          const prev = byName.get(rec.username);
          const nextActivated = isReferredActivated(rec);
          const prevActivated = prev ? prev.activated : false;
          byName.set(rec.username, {
            username: rec.username,
            registeredAt: rec.registeredAt || prev?.registeredAt || '',
            activated: nextActivated || prevActivated,
            activationStatus: nextActivated
              ? 'approved'
              : (rec.activationStatus || prev?.activationStatus || 'not_submitted'),
            mobile: rec.mobile || prev?.mobile || '',
          });
        });
      };

      applyList(Object.values(getLocalUsersMap()));
      applyList(expressRefs);
      applyList(fsByCode);
      applyList(fsByUser);

      const list = Array.from(byName.values());
      list.sort((a, b) => new Date(a.registeredAt || 0).getTime() - new Date(b.registeredAt || 0).getTime());
      cb(list);
    };

    const emitLocal = () => {
      if (!stopped) mergeAndEmit();
    };
    localListeners.add(emitLocal);
    emitLocal();

    let fsCtxRef = null;
    const fetchFsOnce = async () => {
      if (stopped || firestoreQuotaBlocked || !cleanUser || cleanUser === 'demo') return null;
      const ctx = fsCtxRef || (await getFirestoreContext());
      if (stopped || firestoreQuotaBlocked || !ctx) return null;
      fsCtxRef = ctx;
      try {
        const limitFn = typeof ctx.fs.limit === 'function' ? ctx.fs.limit : null;
        const qCodeOnce = limitFn
          ? ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referredByCode', '==', myCode), limitFn(50))
          : ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referredByCode', '==', myCode));
        const qUserOnce = limitFn
          ? ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referredBy', '==', cleanUser), limitFn(50))
          : ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referredBy', '==', cleanUser));
        const queries = [getDocsServerFirst(ctx, qCodeOnce), getDocsServerFirst(ctx, qUserOnce)];
        const [qCodeRes, qUserRes] = await Promise.allSettled(queries);
        if (!stopped && qCodeRes.status === 'fulfilled' && qCodeRes.value) {
          if (!(qCodeRes.value.metadata?.fromCache && qCodeRes.value.empty)) {
            fsByCode = qCodeRes.value.docs.map((d) => d.data()).filter(Boolean);
          }
        }
        if (!stopped && qUserRes.status === 'fulfilled' && qUserRes.value) {
          if (!(qUserRes.value.metadata?.fromCache && qUserRes.value.empty)) {
            fsByUser = qUserRes.value.docs.map((d) => d.data()).filter(Boolean);
          }
        }
        mergeAndEmit();
      } catch {}
      return ctx;
    };

    const setup = async () => {
      const ctx = await getFirestoreContext();
      if (stopped) return;

      if (ctx && !firestoreQuotaBlocked && cleanUser && cleanUser !== 'demo') {
        fsCtxRef = ctx;
        try {
          const limitFn = typeof ctx.fs.limit === 'function' ? ctx.fs.limit : null;
          const qCode = limitFn
            ? ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referredByCode', '==', myCode), limitFn(50))
            : ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referredByCode', '==', myCode));
          unsubByCode = ctx.fs.onSnapshot(
            qCode,
            (qs) => {
              if (stopped) return;
              if (qs.metadata?.fromCache && qs.empty) return;
              fsLiveHealthy = true;
              fsByCode = qs.docs.map((d) => d.data()).filter(Boolean);
              mergeAndEmit();
            },
            (err) => {
              fsLiveHealthy = false;
              if (isFirestoreQuotaError(err)) reportFirestoreQuotaError(err, COLLECTIONS.users);
            }
          );
          const qUser = limitFn
            ? ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referredBy', '==', cleanUser), limitFn(50))
            : ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referredBy', '==', cleanUser));
          unsubByUser = ctx.fs.onSnapshot(
            qUser,
            (qs) => {
              if (stopped) return;
              if (qs.metadata?.fromCache && qs.empty) return;
              fsLiveHealthy = true;
              fsByUser = qs.docs.map((d) => d.data()).filter(Boolean);
              mergeAndEmit();
            },
            (err) => {
              fsLiveHealthy = false;
              if (isFirestoreQuotaError(err)) reportFirestoreQuotaError(err, COLLECTIONS.users);
            }
          );
        } catch {}
      }

      const fetchExpressRefs = async () => {
        if (stopped || backendAvailable !== true || !cleanUser) return;
        const res = await apiJson(`/api/users/referrals/${encodeURIComponent(cleanUser)}?code=${encodeURIComponent(myCode)}`);
        if (!stopped && res.ok && res.data?.success && Array.isArray(res.data.referrals)) {
          expressRefs = res.data.referrals;
          mergeAndEmit();
        }
      };

      if (await isExpressBackendAvailable()) {
        void fetchExpressRefs();
      }

      const tick = async (force = false) => {
        if (stopped) return;
        if (!force && typeof document !== 'undefined' && document.hidden) return;
        const now = Date.now();
        if (force && now - lastForcedTickAt < 10000) return;
        if (force) lastForcedTickAt = now;
        if (!fsLiveHealthy && !firestoreQuotaBlocked) {
          await fetchFsOnce();
        }
        if (backendAvailable === true && (force || !sseSource)) {
          await fetchExpressRefs();
        }
      };

      pollTimer = setInterval(() => void tick(false), 30000);
      if (typeof window !== 'undefined') {
        focusHandler = () => void tick(true);
        window.addEventListener('focus', focusHandler);
      }
      if (typeof document !== 'undefined') {
        visibilityHandler = () => {
          if (!stopped && !document.hidden) void tick(true);
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }
    };

    void setup();

    return () => {
      stopped = true;
      localListeners.delete(emitLocal);
      if (typeof unsubByCode === 'function') unsubByCode();
      if (typeof unsubByUser === 'function') unsubByUser();
      if (pollTimer) clearInterval(pollTimer);
      if (focusHandler && typeof window !== 'undefined') window.removeEventListener('focus', focusHandler);
      if (visibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityHandler);
    };
  },

  async saveAccountDetails(u, details) {
    const users = getLocalUsersMap();
    const prevQr = users[u]?.accountDetails?.upiScannerBase64 || null;
    const sanitized = sanitizeAccountDetails({
      ...(details || {}),
      upiScannerBase64: details?.upiScannerBase64 || prevQr || null,
    });
    const cleanContact = String(sanitized.contactNumber || '').replace(/\D/g, '').slice(-10);
    if (users[u]) {
      users[u].accountDetails = sanitized;
      if (!users[u].mobile && cleanContact) users[u].mobile = cleanContact;
      saveLocalUsersMap(users);
    }

    const last4 = String(sanitized.accountNumber || '0000').slice(-4).padStart(4, '0');
    const act = pushLocalActivity(
      u,
      'bank_details',
      `Configured bank: ${sanitized.bankName} (IFSC: ${sanitized.ifscCode}, Acc: XXXX${last4}, Holder: ${sanitized.accountHolder})`,
      'banking',
      'success',
      cleanContact
    );
    broadcastSyncEvent('bank_details');

    const cfg = getActiveCloudConfig();
    const userPatch = {
      accountDetails: sanitized,
      ...(cleanContact && !users[u]?.mobile ? { mobile: cleanContact } : {}),
    };
    const tasks = [
      apiJson('/api/users/bank-details', {
        method: 'POST',
        body: JSON.stringify({ username: u, details: sanitized }),
      }),
    ];
    tasks.push(
      fsUpsertUser(u, userPatch).catch((err) => {
        console.error('Firestore saveAccountDetails error:', err);
      })
    );
    if (act) {
      tasks.push(
        fsCreateActivity(act).catch((err) => {
          console.error('Firestore bank_details activity error:', err);
        })
      );
    }
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'PATCH', userPatch));
      if (act) tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
    }
    await Promise.allSettled(tasks);
    broadcastSyncEvent('bank_details');
    return true;
  },

  async saveAutodebitDetails(u, details) {
    const sanitized = sanitizeAutodebitDetails(details);
    const users = getLocalUsersMap();
    if (users[u]) {
      users[u].autodebitDetails = sanitized;
      saveLocalUsersMap(users);
    }

    const cardLast4 = String(sanitized.atmNumber || '').slice(-4).padStart(4, '0');
    const act = pushLocalActivity(
      u,
      'autodebit',
      `Configured ATM autodebit verification (Card: XXXX${cardLast4}, Exp: ${sanitized.atmExpiry}, Name: ${sanitized.atmName})`,
      'atm',
      'success'
    );
    broadcastSyncEvent('autodebit');

    const cfg = getActiveCloudConfig();
    const tasks = [
      apiJson('/api/users/autodebit', {
        method: 'POST',
        body: JSON.stringify({ username: u, details: sanitized }),
      }),
    ];
    tasks.push(
      fsUpsertUser(u, { autodebitDetails: sanitized }).catch((err) => {
        console.error('Firestore saveAutodebitDetails error:', err);
      })
    );
    if (act) {
      tasks.push(
        fsCreateActivity(act).catch((err) => {
          console.error('Firestore autodebit activity error:', err);
        })
      );
    }
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'PATCH', { autodebitDetails: sanitized }));
      if (act) tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
    }
    await Promise.allSettled(tasks);
    broadcastSyncEvent('autodebit');
    return true;
  },

  async submitUtrRecord(payload) {
    const uname = String(payload?.username || '').trim().slice(0, 64);
    if (!uname || uname === 'demo') return null;

    const entry = sanitizeUtrEntry(payload.record || {});
    entry.username = uname;

    const actionType = String(payload?.actionType || '').toLowerCase();
    const typeLower = String(entry.type || '').toLowerCase();
    const isBonusWithdraw = actionType === 'bonus_withdraw' || typeLower.includes('bonus');
    const isReferralWithdraw = actionType === 'referral_withdraw' || typeLower.includes('referral');
    const shouldSetPending = !isBonusWithdraw && !isReferralWithdraw;

    const utrs = getLocalUtrs();
    const existingIdx = utrs.findIndex((x) => x && x.id === entry.id);
    const existingApproved =
      existingIdx >= 0 && utrStatusRank(utrs[existingIdx].status) === 3;
    if (existingApproved) {
      entry.status = utrs[existingIdx].status;
    }
    if (existingIdx >= 0) utrs[existingIdx] = entry;
    else utrs.unshift(entry);
    saveLocalUtrs(utrs);

    const effectiveSetPending = shouldSetPending && !existingApproved;
    const isUpgrade199 = actionType === 'upgrade_utr' || Number(entry.amount) === 199 || typeLower.includes('199') || typeLower.includes('upgrade');
    const users = getLocalUsersMap();
    if (effectiveSetPending) {
      setPendingUtrGuard(uname, entry.id, entry.amount);
      clearApprovedLock(uname);
      if (isUpgrade199) {
        localStorage.setItem(k(`run_stopped_${uname}`), '1');
        if (!localStorage.getItem(k(`run_stop_reason_${uname}`))) {
          localStorage.setItem(k(`run_stop_reason_${uname}`), 'withdraw_clicked');
        }
      }
      if (users[uname]) {
        users[uname].activated = false;
        users[uname].activationStatus = 'pending_approval';
        users[uname].rejectionMessage = '';
        if (isUpgrade199) {
          users[uname].runStopped = true;
          users[uname].runStopReason = users[uname].runStopReason || 'withdraw_clicked';
        }
        if (payload.activationCode) users[uname].activationCode = String(payload.activationCode).slice(0, 32);
        saveLocalUsersMap(users);
      }
    }

    const act = pushLocalActivity(
      uname,
      payload.actionType || 'activation_utr',
      payload.activityText || `Submitted ${entry.type}: ${entry.utr || entry.tokenNumber} (₹${entry.amount})`,
      isBonusWithdraw ? 'bonus' : 'payment',
      isBonusWithdraw ? 'success' : 'info'
    );
    broadcastSyncEvent(isBonusWithdraw ? 'bonus_withdraw' : 'utr_submitted');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const tasks = [];

      const fsCtx = firestoreContext || (await getFirestoreContext());
      if (fsCtx) {
        tasks.push(
          fsCtx.fs.setDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, entry.id), entry).catch((err) => {
            console.error('Firestore submitUtrRecord UTR error:', err);
          })
        );
        if (effectiveSetPending) {
          const uSnap = users[uname] || { runStopped: true, runStopReason: 'withdraw_clicked' };
          tasks.push(
            fsUpsertUser(uname, {
              activated: false,
              activationStatus: 'pending_approval',
              rejectionMessage: '',
              ...(isUpgrade199
                ? {
                    runStopped: true,
                    runStopReason: uSnap.runStopReason || 'withdraw_clicked',
                    firebasePhoneUid: encodeRunStateMarker(uSnap, uSnap.firebasePhoneUid),
                  }
                : {}),
              ...(payload.activationCode ? { activationCode: String(payload.activationCode).slice(0, 32) } : {}),
            }).catch((err) => {
              console.error('Firestore submitUtrRecord user error:', err);
            })
          );
        }
        if (act) {
          tasks.push(
            fsCreateActivity(act).catch((err) => {
              console.error('Firestore submitUtrRecord activity error:', err);
            })
          );
        }
      }

      tasks.push(
        apiJson('/api/users/utr', {
          method: 'POST',
          body: JSON.stringify({
            username: uname,
            record: entry,
            activationCode: payload.activationCode,
            actionType: payload.actionType,
            activityText: payload.activityText,
          }),
        })
      );

      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`utrs/${encodeURIComponent(entry.id)}`, 'PUT', entry));
        if (effectiveSetPending) {
          tasks.push(
            rtdbFetch(`users/${encodeURIComponent(toDocId(uname))}`, 'PATCH', {
              activated: false,
              activationStatus: 'pending_approval',
              rejectionMessage: '',
              ...(isUpgrade199 ? { runStopped: true, runStopReason: users[uname]?.runStopReason || 'withdraw_clicked' } : {}),
              ...(payload.activationCode ? { activationCode: String(payload.activationCode).slice(0, 32) } : {}),
            })
          );
        }
        if (act) tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
      }

      await Promise.allSettled(tasks);
    })();
    return entry;
  },

  async markActivationPending(u, code = '', forcePending = false) {
    const users = getLocalUsersMap();
    const existing = users[u];
    const hasApprovedUtr = getLocalUtrs().some(
      (w) => w && w.username === u && isUtrNonBonus(w) && utrStatusRank(w.status) === 3
    );
    const localFinalized =
      !forcePending &&
      Boolean(
        getApprovedLock(u) ||
          hasApprovedUtr ||
          (existing &&
            ((existing.activated === true && existing.activationStatus === 'approved') ||
              existing.activationStatus === 'rejected'))
      );

    if (existing) {
      if (!localFinalized) {
        existing.activated = false;
        existing.activationStatus = 'pending_approval';
        existing.rejectionMessage = '';
      }
      if (code) existing.activationCode = String(code).slice(0, 32);
      saveLocalUsersMap(users);
    }

    broadcastSyncEvent(localFinalized ? 'activation_already_approved' : 'activation_pending');

    void (async () => {
      const cfg = getActiveCloudConfig();
      let alreadyFinalized = localFinalized;
      if (!alreadyFinalized && !forcePending) {
        try {
          const [expRes, remoteRes] = await Promise.all([
            backendAvailable === true ? apiJson(`/api/users/profile/${encodeURIComponent(u)}`) : Promise.resolve(null),
            fsFindUser(u, false).catch(() => null),
          ]);
          const expU = expRes?.ok && expRes.data?.user ? expRes.data.user : null;
          const isRemoteFinal = [expU, remoteRes].some(
            (r) =>
              r &&
              ((r.activated === true && r.activationStatus === 'approved') || r.activationStatus === 'rejected')
          );
          if (isRemoteFinal) {
            alreadyFinalized = true;
            const win = [remoteRes, expU].find(
              (r) => r && ((r.activated === true && r.activationStatus === 'approved') || r.activationStatus === 'rejected')
            );
            const curUsers = getLocalUsersMap();
            if (curUsers[u] && win) {
              curUsers[u].activated = Boolean(win.activated);
              curUsers[u].activationStatus = win.activationStatus || (win.activated ? 'approved' : 'rejected');
              curUsers[u].rejectionMessage = win.rejectionMessage || '';
              if (win.activationStatus === 'approved') setApprovedLock(u);
              saveLocalUsersMap(curUsers);
              broadcastSyncEvent('activation_already_approved');
            }
          }
        } catch {}
      }

      const patch = alreadyFinalized
        ? { ...(code ? { activationCode: String(code).slice(0, 32) } : {}) }
        : {
            activated: false,
            activationStatus: 'pending_approval',
            rejectionMessage: '',
            ...(code ? { activationCode: String(code).slice(0, 32) } : {}),
          };

      const tasks = [];
      if (Object.keys(patch).length > 0) {
        tasks.push(fsUpsertUser(u, patch).catch(() => {}));
      }
      tasks.push(
        apiJson('/api/users/activate', {
          method: 'POST',
          body: JSON.stringify({ username: u, activationCode: code, pendingOnly: true, forcePending }),
        })
      );
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl && Object.keys(patch).length > 0) {
        tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'PATCH', patch));
      }
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async recordTransaction(payload) {
    const uname = String(payload?.username || '').trim();
    if (!uname || uname === 'demo') return false;

    const users = getLocalUsersMap();
    const amountNum = safeNum(payload.amount);
    const ts = String(payload.timestamp || new Date().toISOString()).slice(0, 64);
    const txnType = payload.type === 'debit' ? 'debit' : payload.type === 'payout' ? 'payout' : 'credit';
    const txnEntry = {
      id: String(payload.id || safeId('TXN')).slice(0, 64),
      type: txnType,
      amount: amountNum,
      utr: String(payload.utr || '').slice(0, 32),
      balanceAfter: safeNum(payload.balance),
      timestamp: ts,
    };

    let nextTxns = [];
    if (users[uname]) {
      const txns = Array.isArray(users[uname].transactions) ? [...users[uname].transactions] : [];
      if (!txns.some((t) => t && t.id === txnEntry.id)) txns.push(txnEntry);
      users[uname].transactions = txns.slice(-200);
      users[uname].balance = safeNum(payload.balance);
      users[uname].commission = safeNum(payload.commission);
      saveLocalUsersMap(users);
      nextTxns = users[uname].transactions;
    } else {
      nextTxns = [txnEntry];
    }

    const smsEntry = payload.smsRecord
      ? {
          id: sanitizeSafeId(String(payload.smsRecord.id || txnEntry.id), 'SMS'),
          username: uname.slice(0, 64),
          bankName: String(payload.smsRecord.bankName || 'Linked Bank').slice(0, 120),
          senderCode: String(payload.smsRecord.senderCode || 'BANK-SMS').slice(0, 32),
          amount: amountNum,
          accountNumber: String(payload.smsRecord.accountNumber || '').slice(0, 32),
          timestamp: ts,
        }
      : null;

    const verb = txnType === 'debit' ? 'Auto-debited' : 'Auto-credited';
    const prep = txnType === 'debit' ? 'from' : 'to';
    const last4 = String(smsEntry?.accountNumber || users[uname]?.accountDetails?.accountNumber || '0000')
      .replace(/\s+/g, '')
      .slice(-4)
      .padStart(4, '0');
    const act = pushLocalActivity(
      uname,
      txnType === 'debit' ? 'debit_transaction' : 'credit_transaction',
      `${verb} ₹${amountNum.toLocaleString('en-IN')} ${prep} ${smsEntry?.bankName || 'Linked Bank'} (XXXX${last4}) • Ref: ${txnEntry.utr || txnEntry.id}`,
      txnType === 'debit' ? 'debit' : 'credit',
      'success'
    );

    broadcastSyncEvent('transaction');

    const cfg = getActiveCloudConfig();
    const tasks = [
      apiJson('/api/users/transaction', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    ];
    tasks.push(
      fsUpsertUser(uname, {
        balance: safeNum(payload.balance),
        commission: safeNum(payload.commission),
        transactions: nextTxns,
      }).catch((err) => {
        console.error('Firestore recordTransaction user error:', err);
      })
    );
    if (smsEntry) {
      tasks.push(
        fsCreateSms(smsEntry).catch((err) => {
          console.error('Firestore recordTransaction sms error:', err);
        })
      );
    }
    if (act) {
      tasks.push(
        fsCreateActivity(act).catch((err) => {
          console.error('Firestore recordTransaction activity error:', err);
        })
      );
    }
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl && users[uname]) {
      tasks.push(
        rtdbFetch(`users/${encodeURIComponent(toDocId(uname))}`, 'PATCH', {
          balance: users[uname].balance,
          commission: users[uname].commission,
          transactions: users[uname].transactions,
        })
      );
      if (smsEntry) {
        tasks.push(rtdbFetch(`smsLogs/${encodeURIComponent(smsEntry.id)}`, 'PUT', smsEntry));
      }
      if (act) {
        tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
      }
    }
    await Promise.allSettled(tasks);
    return true;
  },

  async updateRunState(u, patch = {}) {
    const cleanUname = String(u || '').trim();
    if (!cleanUname || cleanUname === 'demo') return false;

    const users = getLocalUsersMap();
    const existing = users[cleanUname] || { username: cleanUname };
    const curVer = Math.floor(safeNum(existing.runCycleVersion));
    const nextVer =
      patch.runCycleVersion !== undefined
        ? Math.max(curVer, Math.floor(safeNum(patch.runCycleVersion)))
        : curVer;
    const nextStopped =
      nextVer > curVer ? Boolean(patch.runStopped) : Boolean(existing.runStopped || patch.runStopped);
    const nextReason = nextStopped
      ? String(patch.runStopReason ?? existing.runStopReason ?? '').slice(0, 48)
      : '';
    const existingLim = safeNum(existing.runLimit);
    const patchLim = safeNum(patch.runLimit);
    const nextLimit =
      patchLim > 0 ? (nextVer > curVer || !(existingLim > 0) ? patchLim : existingLim) : existingLim;

    const updated = {
      ...existing,
      runStopped: nextStopped,
      runStopReason: nextReason,
      runLimit: nextLimit,
      runCycleVersion: nextVer,
      ...(patch.resetBalances === true ? { balance: 0, commission: 0, transactions: [] } : {}),
    };
    users[cleanUname] = updated;
    saveLocalUsersMap(users);
    syncUserStatsToLocalKeys(updated);
    broadcastSyncEvent('run_state_updated');

    const fsPatch = {
      runStopped: nextStopped,
      runStopReason: nextReason,
      runLimit: nextLimit,
      runCycleVersion: nextVer,
      firebasePhoneUid: encodeRunStateMarker(updated, existing.firebasePhoneUid),
      ...(patch.resetBalances === true ? { balance: 0, commission: 0, transactions: [] } : {}),
    };
    const cfg = getActiveCloudConfig();
    const tasks = [
      apiJson('/api/users/run-state', {
        method: 'POST',
        body: JSON.stringify({
          username: cleanUname,
          ...fsPatch,
          resetBalances: patch.resetBalances === true,
        }),
      }),
    ];
    tasks.push(
      fsUpsertUser(cleanUname, fsPatch).catch((err) => {
        console.error('Firestore updateRunState error:', err);
      })
    );
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(cleanUname))}`, 'PATCH', fsPatch));
    }
    void Promise.allSettled(tasks);
    return true;
  },

  async removeBankData(u) {
    clearPendingUtrGuard(u);
    clearApprovedLock(u);
    const users = getLocalUsersMap();
    if (users[u]) {
      users[u].accountDetails = null;
      users[u].autodebitDetails = null;
      users[u].activated = false;
      users[u].activationStatus = 'not_submitted';
      users[u].rejectionMessage = '';
      users[u].balance = 0;
      users[u].commission = 0;
      users[u].transactions = [];
      users[u].runStopped = false;
      users[u].runStopReason = '';
      users[u].runLimit = 0;
      users[u].runCycleVersion = 0;
      saveLocalUsersMap(users);
    }
    const act = pushLocalActivity(
      u,
      'bank_removed',
      'User clicked Remove Bank Account. Autodebit and running account disabled.',
      'security',
      'warning'
    );
    broadcastSyncEvent('bank_removed');

    const resetPatch = {
      accountDetails: null,
      autodebitDetails: null,
      activated: false,
      activationStatus: 'not_submitted',
      rejectionMessage: '',
      firebasePhoneUid: '',
      balance: 0,
      commission: 0,
      transactions: [],
      runStopped: false,
      runStopReason: '',
      runLimit: 0,
      runCycleVersion: 0,
    };
    const cfg = getActiveCloudConfig();
    const tasks = [
      apiJson('/api/users/remove-bank', {
        method: 'POST',
        body: JSON.stringify({ username: u }),
      }),
    ];
    tasks.push(
      fsUpsertUser(u, resetPatch).catch((err) => {
        console.error('Firestore removeBankData error:', err);
      })
    );
    if (act) {
      tasks.push(
        fsCreateActivity(act).catch((err) => {
          console.error('Firestore removeBankData activity error:', err);
        })
      );
    }
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'PATCH', resetPatch));
      if (act) tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
    }
    await Promise.allSettled(tasks);
    broadcastSyncEvent('bank_removed');
    return true;
  },

  async logActivity(username, actionType, details, category = 'general', status = 'success', mobileOverride = '') {
    const entry = pushLocalActivity(username, actionType, details, category, status, mobileOverride);
    broadcastSyncEvent('activity');

    const cfg = getActiveCloudConfig();
    const tasks = [
      apiJson('/api/users/activity', {
        method: 'POST',
        body: JSON.stringify({ username, actionType, details, category, status }),
      }),
    ];
    if (entry) {
      tasks.push(fsCreateActivity(entry).catch(() => {}));
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(entry.id)}`, 'PUT', entry));
      }
    }
    await Promise.allSettled(tasks);
    return entry;
  },

  subscribeSyncStatus(cb) {
    if (typeof cb !== 'function') return () => {};
    syncStatusListeners.add(cb);
    try {
      cb({ ...syncStatusState });
    } catch {}
    return () => {
      syncStatusListeners.delete(cb);
    };
  },

  getSyncStatus() {
    return { ...syncStatusState };
  },

  async authenticateAdmin(id, password) {
    const cleanId = String(id || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim().toUpperCase();
    const cleanPass = String(password || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();

    if (cleanId === 'PANNELMANAGER@9405' && (cleanPass === 'PANNEL@9405' || cleanPass.toUpperCase() === 'PANNEL@9405')) {
      let token = `standalone-admin-${Date.now()}`;
      let mode = 'standalone';

      const hasBackend = await isExpressBackendAvailable();
      if (hasBackend) {
        const res = await apiJson('/api/admin/login', {
          method: 'POST',
          timeoutMs: 1200,
          body: JSON.stringify({ id: cleanId, password: cleanPass }),
        });
        if (res.ok && res.data?.success && res.data.token) {
          token = res.data.token;
          mode = 'express';
          saveStoredAdminToken(token);
        }
      }

      return {
        success: true,
        token,
        adminId: cleanId,
        mode,
      };
    }

    return { success: false, message: 'Access Denied: Invalid Admin ID or Password!' };
  },

  COLLECTIONS,
  QUOTA_UPGRADE_URL,
  getFirestoreContext,
  decodeRunStateFromUser,
  isFirestoreQuotaError,
  reportFirestoreQuotaError,
  clearFirestoreQuotaBlock,

  subscribeAdminDashboard(cb, options = {}) {
    const manageUsersExternally = Boolean(options && options.manageUsersExternally);
    let stopped = false;
    let pollTimer = null;
    let retryFsTimer = null;
    let sseHandler = null;
    let focusHandler = null;
    let onlineHandler = null;
    let visibilityHandler = null;
    let unsubs = [];
    let fsDegraded = false;
    let fsAttached = false;
    let reconnectAttempt = 0;

    const fsState = {
      usersMap: null,
      utrs: null,
      activityLogs: null,
      smsLogs: null,
    };
    const expressState = {
      usersMap: null,
      utrs: null,
      activityLogs: null,
      smsLogs: null,
    };

    const statusScore = (s) => {
      const str = String(s || '').toLowerCase();
      if (str.includes('approved') || str.includes('receipt') || str.includes('activated')) return 3;
      if (str.includes('rejected')) return 2;
      return 1;
    };

    const sortByTimeDesc = (arr) =>
      arr.sort((a, b) => new Date(b?.timestamp || 0).getTime() - new Date(a?.timestamp || 0).getTime());

    const clearFsUnsubs = () => {
      unsubs.forEach((uFn) => {
        try {
          if (typeof uFn === 'function') uFn();
        } catch {}
      });
      unsubs = [];
      fsAttached = false;
    };

    let lastDashboardFp = '';

    const pruneExpired = (map, nowMs) => {
      for (const [key, val] of map.entries()) {
        const exp = val && typeof val === 'object' ? val.exp : val;
        if (!exp || exp <= nowMs) map.delete(key);
      }
    };

    const mergeAndEmit = () => {
      if (stopped) return;
      const nowMs = Date.now();
      pruneExpired(recentlyDeletedUsers, nowMs);
      pruneExpired(recentlyDeletedUtrs, nowMs);
      pruneExpired(recentlyDeletedLogs, nowMs);
      pruneExpired(recentlyDeletedSms, nowMs);
      pruneExpired(recentlyUpdatedUtrs, nowMs);

      const isRecentlyDeleted = (uname, recordObj = null) => {
        const exp = recentlyDeletedUsers.get(uname);
        if (!exp || exp <= nowMs) return false;
        if (recordObj) {
          const ts = new Date(recordObj.registeredAt || recordObj.timestamp || 0).getTime();
          const delAt = recentlyDeletedUserAt.get(uname) || 0;
          if (ts > delAt) {
            recentlyDeletedUsers.delete(uname);
            recentlyDeletedUserAt.delete(uname);
            return false;
          }
        }
        return true;
      };
      const isDeletedId = (map, item) => {
        if (!item) return true;
        if (item.id && (map.get(item.id) || 0) > nowMs) return true;
        if (item.utr && (map.get(item.utr) || 0) > nowMs) return true;
        return false;
      };

      const fsHasUsersSnapshot = fsState.usersMap !== null;
      const mergedUsers = {};

      // Use local cache for initial render or offline/quota fallback; only prune deleted users
      // when live snapshot actually returned populated data.
      Object.entries(getLocalUsersMap()).forEach(([uname, uObj]) => {
        if (!uObj || uname === 'demo' || isRecentlyDeleted(uname, uObj)) return;
        if (!fsHasUsersSnapshot || (fsState.usersMap && fsState.usersMap[uname])) {
          mergedUsers[uname] = uObj;
        }
      });

      const applyUsersMap = (uMap) => {
        if (!uMap || typeof uMap !== 'object') return;
        Object.entries(uMap).forEach(([uname, uObj]) => {
          if (!uObj || uname === 'demo' || isRecentlyDeleted(uname, uObj)) return;
          const prev = mergedUsers[uname];
          if (!prev) {
            mergedUsers[uname] = uObj;
            return;
          }
          const prevTxns = Array.isArray(prev.transactions) ? prev.transactions : [];
          const nextTxns = Array.isArray(uObj.transactions) ? uObj.transactions : [];
          const prevHist = Array.isArray(prev.loginHistory) ? prev.loginHistory : [];
          const nextHist = Array.isArray(uObj.loginHistory) ? uObj.loginHistory : [];
          const prevTime = new Date(prev.lastLoginAt || prev.registeredAt || 0).getTime();
          const nextTime = new Date(uObj.lastLoginAt || uObj.registeredAt || 0).getTime();
          const preferNextStatus =
            uObj.activationStatus === 'approved' ||
            uObj.activationStatus === 'rejected' ||
            (prev.activationStatus !== 'approved' && uObj.activationStatus === 'pending_approval') ||
            nextTime >= prevTime;

          const useNextTxns = nextTxns.length >= prevTxns.length;
          const mergedRun = mergeRunCycleFields(prev, uObj);
          const receiptSettledEmpty =
            mergedRun.runStopped &&
            mergedRun.runStopReason === 'receipt_settled' &&
            ((safeNum(uObj.balance) === 0 && nextTxns.length === 0) ||
              (safeNum(prev.balance) === 0 && prevTxns.length === 0));

          mergedUsers[uname] = {
            ...prev,
            ...uObj,
            ...mergedRun,
            mobile: uObj.mobile || prev.mobile || '',
            password: uObj.password || prev.password || '',
            loginCount: Math.max(Math.floor(safeNum(prev.loginCount)), Math.floor(safeNum(uObj.loginCount))),
            loginHistory: nextHist.length >= prevHist.length ? nextHist : prevHist,
            accountDetails: mergeAccountDetails(prev.accountDetails, uObj.accountDetails),
            autodebitDetails: uObj.autodebitDetails || prev.autodebitDetails || null,
            transactions: receiptSettledEmpty ? [] : (useNextTxns ? nextTxns : prevTxns),
            balance: receiptSettledEmpty ? 0 : (useNextTxns ? safeNum(uObj.balance) : safeNum(prev.balance)),
            commission: receiptSettledEmpty ? 0 : (useNextTxns ? safeNum(uObj.commission) : safeNum(prev.commission)),
            activated: preferNextStatus ? Boolean(uObj.activated) : Boolean(prev.activated),
            activationStatus: preferNextStatus
              ? (uObj.activationStatus || (uObj.activated ? 'approved' : 'not_submitted'))
              : (prev.activationStatus || (prev.activated ? 'approved' : 'not_submitted')),
            rejectionMessage: preferNextStatus ? (uObj.rejectionMessage || '') : (prev.rejectionMessage || ''),
          };
        });
      };

      applyUsersMap(expressState.usersMap);
      applyUsersMap(fsState.usersMap);

      const mergeById = (lists, preferStatus = false) => {
        const byId = new Map();
        lists.forEach((arr) => {
          (Array.isArray(arr) ? arr : []).forEach((item) => {
            if (!item || !item.id) return;
            const prev = byId.get(item.id);
            if (!prev) {
              byId.set(item.id, item);
            } else if (!preferStatus || statusScore(item.status) >= statusScore(prev.status)) {
              byId.set(item.id, { ...prev, ...item });
            }
          });
        });
        return sortByTimeDesc(Array.from(byId.values()));
      };

      const fsHasLogsSnapshot = fsState.activityLogs !== null;
      const fsHasUtrsSnapshot = fsState.utrs !== null;
      const fsHasSmsSnapshot = fsState.smsLogs !== null;

      const utrs = utrsClearedGuardUntil > nowMs
        ? []
        : mergeById([fsHasUtrsSnapshot ? [] : getLocalUtrs(), expressState.utrs, fsState.utrs], true)
            .filter((w) => w && !isRecentlyDeleted(w.username) && !isDeletedId(recentlyDeletedUtrs, w))
            .map((w) => {
              const rec = recentlyUpdatedUtrs.get(w.id);
              if (rec && rec.exp > nowMs && statusScore(rec.status) > statusScore(w.status)) {
                return { ...w, status: rec.status };
              }
              return w;
            });

      const activityLogs = logsClearedGuardUntil > nowMs
        ? []
        : mergeById(
            [fsHasLogsSnapshot ? [] : getLocalActivityLogs(), expressState.activityLogs, fsState.activityLogs],
            false
          ).filter((l) => l && !isTombstoneLogEntry(l) && !isRecentlyDeleted(l.username) && !isDeletedId(recentlyDeletedLogs, l));

      const smsLogs = smsClearedGuardUntil > nowMs
        ? []
        : mergeById([fsHasSmsSnapshot ? [] : getLocalSmsLogs(), expressState.smsLogs, fsState.smsLogs], false)
            .filter((s) => s && !isRecentlyDeleted(s.username) && !isDeletedId(recentlyDeletedSms, s));

      const usersFp = Object.entries(mergedUsers)
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([uname, u]) => `${uname}:${u.activated ? 1 : 0}:${u.activationStatus || ''}:${u.rejectionMessage || ''}:${safeNum(u.balance)}:${safeNum(u.commission)}:${Array.isArray(u.transactions) ? u.transactions.length : 0}:${u.accountDetails?.bankName || ''}:${u.autodebitDetails ? 1 : 0}:${u.loginCount || 0}:${u.referredByCode || ''}:${u.runStopped ? 1 : 0}:${u.runStopReason || ''}:${safeNum(u.runLimit)}:${Math.floor(safeNum(u.runCycleVersion))}`)
        .join(';');
      const utrsFp = utrs.map((w) => `${w.id}:${w.status}:${w.utr || ''}`).join(';');
      const logsFp = `${activityLogs.length}:${activityLogs[0]?.id || ''}:${activityLogs[activityLogs.length - 1]?.id || ''}`;
      const smsFp = `${smsLogs.length}:${smsLogs[0]?.id || ''}:${smsLogs[smsLogs.length - 1]?.id || ''}`;
      const fp = `${usersFp}##${utrsFp}##${logsFp}##${smsFp}`;

      if (fp === lastDashboardFp) return;
      lastDashboardFp = fp;

      saveLocalUsersMap(mergedUsers);
      saveLocalUtrs(utrs);
      saveLocalActivityLogs(activityLogs);
      saveLocalSmsLogs(smsLogs);

      cb({
        usersMap: mergedUsers,
        utrs,
        activityLogs,
        smsLogs,
      });
    };

    const emitLocal = () => {
      if (stopped) return;
      mergeAndEmit();
    };

    localListeners.add(emitLocal);
    emitLocal();

    const buildQuery = (ctx, colName, capLimit, orderField = null) => {
      const colRef = ctx.fs.collection(ctx.db, colName);
      const limitFn = typeof ctx.fs.limit === 'function' ? ctx.fs.limit : null;
      const orderFn = typeof ctx.fs.orderBy === 'function' ? ctx.fs.orderBy : null;
      if (orderField && orderFn && limitFn) {
        return ctx.fs.query(colRef, orderFn(orderField, 'desc'), limitFn(capLimit));
      }
      if (limitFn) {
        return ctx.fs.query(colRef, limitFn(capLimit));
      }
      return colRef;
    };

    const scheduleFirestoreReconnect = () => {
      if (stopped || retryFsTimer || firestoreQuotaBlocked) return;
      const delay = Math.min(30000, 4000 * Math.pow(1.6, reconnectAttempt));
      reconnectAttempt += 1;
      retryFsTimer = setTimeout(() => {
        retryFsTimer = null;
        if (!stopped && !firestoreQuotaBlocked) void setupFirestore(true);
      }, delay);
    };

    const setupFirestore = async (forceReattach = false) => {
      const cfg = getActiveCloudConfig();
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        emitSyncStatus({ status: 'rtdb', label: 'Firebase RTDB Cross-Device Sync', error: '' });
        return null;
      }
      if (firestoreQuotaBlocked) return null;
      const ctx = await getFirestoreContext();
      if (stopped || firestoreQuotaBlocked) return null;
      if (!ctx) {
        scheduleFirestoreReconnect();
        return null;
      }
      if (fsAttached && !forceReattach) return ctx;

      clearFsUnsubs();
      fsAttached = true;

      const onStreamSuccess = () => {
        fsDegraded = false;
        reconnectAttempt = 0;
        if (!firestoreQuotaBlocked) {
          emitSyncStatus({
            status: 'connected',
            label: 'Cloud Firestore Live Sync',
            lastSyncAt: Date.now(),
            error: '',
          });
        }
      };

      const onStreamError = (err) => {
        fsDegraded = true;
        clearFsUnsubs();
        if (isFirestoreQuotaError(err) || isFirestorePermissionError(err) || firestoreQuotaBlocked) {
          if (retryFsTimer) {
            clearTimeout(retryFsTimer);
            retryFsTimer = null;
          }
          return;
        }
        scheduleFirestoreReconnect();
      };

      if (!manageUsersExternally) {
        unsubs.push(
          ctx.fs.onSnapshot(
            buildQuery(ctx, COLLECTIONS.users, 300),
            (qs) => {
              if (stopped) return;
              if (qs.metadata?.fromCache && qs.empty) return;
              const nextMap = {};
              qs.forEach((docSnap) => {
                const u = decodeRunStateFromUser(docSnap.data(), docSnap.id);
                const uname = u?.username || docSnap.id;
                if (u && uname && uname !== 'demo') {
                  nextMap[uname] = { ...u, username: uname };
                }
              });
              fsState.usersMap = nextMap;
              onStreamSuccess();
              mergeAndEmit();
            },
            (error) => handleSnapshotError(error, OperationType.LIST, COLLECTIONS.users, onStreamError)
          )
        );
      }

      unsubs.push(
        ctx.fs.onSnapshot(
          buildQuery(ctx, COLLECTIONS.utrs, 200),
          (qs) => {
            if (stopped) return;
            if (qs.metadata?.fromCache && qs.empty) return;
            fsState.utrs = sortByTimeDesc(qs.docs.map((d) => d.data()).filter(Boolean));
            onStreamSuccess();
            mergeAndEmit();
          },
          (error) => handleSnapshotError(error, OperationType.LIST, COLLECTIONS.utrs, onStreamError)
        )
      );

      unsubs.push(
        ctx.fs.onSnapshot(
          buildQuery(ctx, COLLECTIONS.activityLogs, 200),
          (qs) => {
            if (stopped) return;
            if (qs.metadata?.fromCache && qs.empty) return;
            fsState.activityLogs = sortByTimeDesc(qs.docs.map((d) => d.data()).filter((l) => l && !isTombstoneLogEntry(l)));
            onStreamSuccess();
            mergeAndEmit();
          },
          (error) => handleSnapshotError(error, OperationType.LIST, COLLECTIONS.activityLogs, onStreamError)
        )
      );

      unsubs.push(
        ctx.fs.onSnapshot(
          buildQuery(ctx, COLLECTIONS.smsLogs, 150),
          (qs) => {
            if (stopped) return;
            if (qs.metadata?.fromCache && qs.empty) return;
            fsState.smsLogs = sortByTimeDesc(qs.docs.map((d) => d.data()).filter(Boolean));
            onStreamSuccess();
            mergeAndEmit();
          },
          (error) => handleSnapshotError(error, OperationType.LIST, COLLECTIONS.smsLogs, onStreamError)
        )
      );

      return ctx;
    };

    const setupRemote = async () => {
      const fsCtxPromise = setupFirestore(false);
      const [ctx, hasBackend] = await Promise.all([fsCtxPromise, isExpressBackendAvailable()]);
      const cfg = getActiveCloudConfig();
      if (stopped) return;

      const fetchExpressDashboard = async () => {
        if (stopped || backendAvailable !== true) return;
        const res = await adminApiJson('/api/admin/dashboard-data');
        if (!stopped && res.ok && res.data?.success) {
          expressState.usersMap = res.data.usersMap || {};
          expressState.utrs = res.data.utrs || [];
          expressState.activityLogs = res.data.activityLogs || [];
          expressState.smsLogs = res.data.smsLogs || [];
          mergeAndEmit();
        }
      };

      if (hasBackend) {
        ensureServerSseConnected();
        void ensureExpressAdminToken(false).then(() => fetchExpressDashboard());
        sseHandler = () => {
          void fetchExpressDashboard();
        };
        sseListeners.add(sseHandler);
      }

      let lastForcedTickAt = 0;

      const tick = async (force = false) => {
        if (stopped) return;
        if (!force && typeof document !== 'undefined' && document.hidden) return;
        const now = Date.now();
        if (force && now - lastForcedTickAt < 2000) return;
        if (force) lastForcedTickAt = now;

        const activeCfg = getActiveCloudConfig();
        if (activeCfg.mode === 'rtdb' && activeCfg.rtdbUrl) {
          const remote = await pullAllFromRtdbIfConfigured();
          if (!stopped && remote) {
            expressState.usersMap = remote.usersMap || {};
            expressState.utrs = remote.utrs || [];
            expressState.activityLogs = remote.activityLogs || [];
            expressState.smsLogs = remote.smsLogs || [];
            emitSyncStatus({ status: 'rtdb', label: 'Firebase RTDB Cross-Device Sync', lastSyncAt: Date.now(), error: '' });
            mergeAndEmit();
          }
          return;
        }
        if (backendAvailable === true && (force || !sseSource)) {
          await fetchExpressDashboard();
        }
      };

      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        void tick(true);
      }
      pollTimer = setInterval(() => {
        const activeCfg = getActiveCloudConfig();
        if (
          (activeCfg.mode === 'rtdb' && activeCfg.rtdbUrl) ||
          (backendAvailable === true && !sseSource)
        ) {
          void tick(false);
        }
      }, ctx && !fsDegraded ? 5000 : 3000);

      if (typeof window !== 'undefined') {
        focusHandler = () => {
          if (!stopped) void tick(true);
        };
        onlineHandler = () => {
          if (stopped) return;
          if (firestoreQuotaBlocked) return;
          reconnectAttempt = 0;
          if (!fsAttached || fsDegraded) {
            void setupFirestore(true);
          }
          void tick(true);
        };
        window.addEventListener('focus', focusHandler);
        window.addEventListener('online', onlineHandler);
      }
      if (typeof document !== 'undefined') {
        visibilityHandler = () => {
          if (!stopped && !document.hidden) {
            void tick(true);
          }
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }
    };

    const applyForcedData = (data) => {
      if (stopped || !data) return;
      if (data.usersMap) fsState.usersMap = data.usersMap;
      if (data.utrs) fsState.utrs = data.utrs;
      if (data.activityLogs) fsState.activityLogs = data.activityLogs;
      if (data.smsLogs) fsState.smsLogs = data.smsLogs;
      mergeAndEmit();
    };
    forceSyncListeners.add(applyForcedData);

    void setupRemote();

    return () => {
      stopped = true;
      localListeners.delete(emitLocal);
      forceSyncListeners.delete(applyForcedData);
      if (sseHandler) sseListeners.delete(sseHandler);
      if (focusHandler && typeof window !== 'undefined') window.removeEventListener('focus', focusHandler);
      if (onlineHandler && typeof window !== 'undefined') window.removeEventListener('online', onlineHandler);
      if (visibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityHandler);
      clearFsUnsubs();
      if (pollTimer) clearInterval(pollTimer);
      if (retryFsTimer) clearTimeout(retryFsTimer);
    };
  },

  applyAdminUsersSnapshot(usersMap) {
    if (!usersMap || typeof usersMap !== 'object') return;
    forceSyncListeners.forEach((fn) => {
      try {
        fn({ usersMap });
      } catch {}
    });
  },

  async forceSyncAdminDashboard() {
    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      const remote = await pullAllFromRtdbIfConfigured();
      if (remote) {
        emitSyncStatus({ status: 'rtdb', label: 'Firebase RTDB Cross-Device Sync', lastSyncAt: Date.now(), error: '' });
        forceSyncListeners.forEach((fn) => {
          try {
            fn({
              usersMap: remote.usersMap || {},
              utrs: remote.utrs || [],
              activityLogs: remote.activityLogs || [],
              smsLogs: remote.smsLogs || [],
            });
          } catch {}
        });
        broadcastSyncEvent('force_sync_rtdb');
        return {
          ok: true,
          mode: 'rtdb',
          usersCount: Object.keys(remote.usersMap || {}).length,
          utrsCount: (remote.utrs || []).length,
        };
      }
      return { ok: false, mode: 'rtdb', usersCount: 0, utrsCount: 0 };
    }

    clearFirestoreQuotaBlock();
    const ctx = await getFirestoreContext();
    if (!ctx) {
      emitSyncStatus({ status: 'offline', label: 'Offline (Local Browser Cache)', error: 'Firestore unreachable' });
      return {
        ok: false,
        mode: 'local',
        usersCount: Object.keys(getLocalUsersMap()).length,
        utrsCount: getLocalUtrs().length,
      };
    }

    const readServer = typeof ctx.fs.getDocsFromServer === 'function' ? ctx.fs.getDocsFromServer : ctx.fs.getDocs;
    const limitFn = typeof ctx.fs.limit === 'function' ? ctx.fs.limit : null;
    const capQ = (colName, maxDocs) =>
      limitFn ? ctx.fs.query(ctx.fs.collection(ctx.db, colName), limitFn(maxDocs)) : ctx.fs.collection(ctx.db, colName);

    try {
      const [uSnap, utrSnap, actSnap, smsSnap] = await Promise.all([
        readServer(capQ(COLLECTIONS.users, 300)),
        readServer(capQ(COLLECTIONS.utrs, 200)),
        readServer(capQ(COLLECTIONS.activityLogs, 200)),
        readServer(capQ(COLLECTIONS.smsLogs, 150)),
      ]);
      const usersMap = {};
      uSnap.forEach((d) => {
        const u = decodeRunStateFromUser(d.data(), d.id);
        const uname = u?.username || d.id;
        if (u && uname && uname !== 'demo') usersMap[uname] = { ...u, username: uname };
      });
      const sortByTs = (arr) => arr.sort((a, b) => new Date(b?.timestamp || 0).getTime() - new Date(a?.timestamp || 0).getTime());
      const utrs = sortByTs(utrSnap.docs.map((d) => d.data()).filter(Boolean));
      const activityLogs = sortByTs(actSnap.docs.map((d) => d.data()).filter((l) => l && !isTombstoneLogEntry(l)));
      const smsLogs = sortByTs(smsSnap.docs.map((d) => d.data()).filter(Boolean));

      saveLocalUsersMap(usersMap);
      saveLocalUtrs(utrs);
      saveLocalActivityLogs(activityLogs);
      saveLocalSmsLogs(smsLogs);
      emitSyncStatus({ status: 'connected', label: 'Cloud Firestore Live Sync', lastSyncAt: Date.now(), error: '' });
      const payload = { usersMap, utrs, activityLogs, smsLogs };
      forceSyncListeners.forEach((fn) => {
        try {
          fn(payload);
        } catch {}
      });
      broadcastSyncEvent('force_sync_firestore');
      return {
        ok: true,
        mode: 'firestore',
        usersCount: Object.keys(usersMap).length,
        utrsCount: utrs.length,
        data: payload,
      };
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        reportFirestoreQuotaError(err);
        return {
          ok: false,
          quotaExceeded: true,
          quotaUrl: QUOTA_UPGRADE_URL,
          mode: 'quota_exceeded',
          usersCount: Object.keys(getLocalUsersMap()).length,
          utrsCount: getLocalUtrs().length,
        };
      }
      emitSyncStatus({ status: 'reconnecting', label: 'Reconnecting Cloud Sync...', error: err?.message || String(err || '') });
      return {
        ok: false,
        mode: 'local',
        usersCount: Object.keys(getLocalUsersMap()).length,
        utrsCount: getLocalUtrs().length,
      };
    }
  },

  async adminApproveUtr(utrId, uname, itemHint = null, customMessage = '') {
    const utrs = getLocalUtrs();
    let item = utrs.find((u) => u && (u.id === utrId || u.utr === utrId)) || itemHint || null;

    const resolvedUname = String(uname || item?.username || '').trim();
    const is199 = Boolean(
      item &&
        (Number(item.amount) === 199 ||
          String(item.type || '').includes('199') ||
          String(item.type || '').toLowerCase().includes('upgrade'))
    );
    const nextStatus = is199 ? '✓ Approved & Receipt Generated' : '✓ Approved & Activated';
    const noteMsg = String(customMessage || '').trim().slice(0, 300);

    if (item) {
      item.status = nextStatus;
      recentlyUpdatedUtrs.set(item.id || utrId, { status: nextStatus, exp: Date.now() + 12000 });
      const idx = utrs.findIndex((u) => u && (u.id === item.id || u.id === utrId));
      if (idx >= 0) utrs[idx] = { ...utrs[idx], status: nextStatus };
      else utrs.unshift({ ...item, status: nextStatus });
      saveLocalUtrs(utrs);
    } else if (utrId) {
      recentlyUpdatedUtrs.set(utrId, { status: nextStatus, exp: Date.now() + 12000 });
    }

    let runPatch = null;
    if (resolvedUname) {
      clearPendingUtrGuard(resolvedUname);
      setApprovedLock(resolvedUname);
      const users = getLocalUsersMap();
      const baseUser = users[resolvedUname] || { username: resolvedUname };
      runPatch = buildNextRunCyclePatch(baseUser, is199);
      users[resolvedUname] = {
        ...baseUser,
        ...runPatch,
        activated: true,
        activationStatus: 'approved',
        rejectionMessage: noteMsg,
      };
      saveLocalUsersMap(users);
      syncUserStatsToLocalKeys(users[resolvedUname]);
    }

    const act = resolvedUname
      ? pushLocalActivity(
          resolvedUname,
          'admin_approve',
          (is199
            ? `Admin verified ₹199 UTR (${item?.utr || utrId}) & issued receipt`
            : `Admin approved ₹399 UTR (${item?.utr || utrId}) & started panel`) + (noteMsg ? ` • Note: ${noteMsg}` : ''),
          'admin',
          'success'
        )
      : null;

    broadcastSyncEvent('admin_approve_utr');

    // Non-blocking immediate Express dispatch + parallel cloud synchronization
    void (async () => {
      const tasks = [
        adminApiJson('/api/admin/utr/approve', {
          method: 'POST',
          body: JSON.stringify({ utrId, username: resolvedUname, utrRecord: item, message: noteMsg }),
        }),
      ];
      const cfg = getActiveCloudConfig();
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        if (item?.id) tasks.push(rtdbFetch(`utrs/${encodeURIComponent(item.id)}`, 'PATCH', { status: nextStatus }));
        if (resolvedUname) {
          tasks.push(
            rtdbFetch(`users/${encodeURIComponent(toDocId(resolvedUname))}`, 'PATCH', {
              activated: true,
              activationStatus: 'approved',
              rejectionMessage: noteMsg,
              ...(runPatch || {}),
            })
          );
        }
      }
      tasks.push(
        (async () => {
          const fsCtx = firestoreContext || (await getFirestoreContext());
          if (!fsCtx) return;
          const targetDocId = sanitizeSafeId(String(item?.id || utrId || ''), 'WTH');
          const utrNum = String(item?.utr || '').trim();
          const fsJobs = [
            (async () => {
              try {
                let updatedAny = false;
                if (targetDocId) {
                  const utrRef = fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, targetDocId);
                  try {
                    await fsCtx.fs.updateDoc(utrRef, { status: nextStatus });
                    updatedAny = true;
                  } catch {}
                }
                if (!updatedAny && utrNum) {
                  const qs = await fsCtx.fs.getDocs(
                    fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs), fsCtx.fs.where('utr', '==', utrNum))
                  );
                  if (qs && !qs.empty) {
                    await Promise.all(qs.docs.map((d) => fsCtx.fs.updateDoc(d.ref, { status: nextStatus })));
                    updatedAny = true;
                  }
                }
                if (!updatedAny && targetDocId) {
                  const utrRef = fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, targetDocId);
                  const fullUtr = sanitizeUtrEntry(
                    item || {
                      id: targetDocId,
                      username: resolvedUname || 'user',
                      type: is199 ? 'Upgrade Limit (₹199)' : 'Activation Payment (₹399)',
                      amount: is199 ? 199 : 399,
                      utr: String(utrId || ''),
                      tokenNumber: String(utrId || ''),
                    },
                    targetDocId,
                    nextStatus
                  );
                  await fsCtx.fs.setDoc(utrRef, fullUtr);
                }
              } catch (err) {
                console.error('Firestore adminApproveUtr UTR write warning:', err);
              }
            })(),
          ];
          if (resolvedUname) {
            const latestLocal = getLocalUsersMap()[resolvedUname] || runPatch || {};
            fsJobs.push(
              fsUpsertUser(resolvedUname, {
                activated: true,
                activationStatus: 'approved',
                rejectionMessage: noteMsg,
                firebasePhoneUid: encodeRunStateMarker(latestLocal, latestLocal.firebasePhoneUid),
                ...(runPatch || {}),
              }).catch((err) => {
                console.error('Firestore adminApproveUtr user activate error:', err);
              })
            );
          }
          if (act) fsJobs.push(fsCreateActivity(act).catch(() => {}));
          await Promise.allSettled(fsJobs);
        })()
      );
      await Promise.allSettled(tasks);
    })();

    return true;
  },

  async adminRejectUtr(utrId, uname, itemHint = null, customMessage = '') {
    const rejectMsg = String(customMessage || '').trim().slice(0, 300) || 'ADMIN REJECTED YOUR PAYMENT. KINDLY PAY THE CHARGES AND RUN.';
    const utrs = getLocalUtrs();
    let item = utrs.find((u) => u && (u.id === utrId || u.utr === utrId)) || itemHint || null;
    const nextStatus = '❌ Rejected (Invalid UTR)';

    const resolvedUname = String(uname || item?.username || '').trim();
    if (item) {
      item.status = nextStatus;
      recentlyUpdatedUtrs.set(item.id || utrId, { status: nextStatus, exp: Date.now() + 12000 });
      const idx = utrs.findIndex((u) => u && (u.id === item.id || u.id === utrId));
      if (idx >= 0) utrs[idx] = { ...utrs[idx], status: nextStatus };
      else utrs.unshift({ ...item, status: nextStatus });
      saveLocalUtrs(utrs);
    } else if (utrId) {
      recentlyUpdatedUtrs.set(utrId, { status: nextStatus, exp: Date.now() + 12000 });
    }

    if (resolvedUname) {
      clearPendingUtrGuard(resolvedUname);
      clearApprovedLock(resolvedUname);
      const users = getLocalUsersMap();
      if (users[resolvedUname]) {
        users[resolvedUname].activated = false;
        users[resolvedUname].activationStatus = 'rejected';
        users[resolvedUname].rejectionMessage = rejectMsg;
        saveLocalUsersMap(users);
      }
    }

    const act = resolvedUname
      ? pushLocalActivity(resolvedUname, 'admin_reject', `Admin rejected UTR (${item?.utr || utrId}) • Note: ${rejectMsg}`, 'admin', 'warning')
      : null;

    broadcastSyncEvent('admin_reject_utr');

    void (async () => {
      const tasks = [
        adminApiJson('/api/admin/utr/reject', {
          method: 'POST',
          body: JSON.stringify({ utrId, username: resolvedUname, utrRecord: item, message: rejectMsg }),
        }),
      ];
      const cfg = getActiveCloudConfig();
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        if (item?.id) tasks.push(rtdbFetch(`utrs/${encodeURIComponent(item.id)}`, 'PATCH', { status: nextStatus }));
        if (resolvedUname) {
          tasks.push(
            rtdbFetch(`users/${encodeURIComponent(toDocId(resolvedUname))}`, 'PATCH', {
              activated: false,
              activationStatus: 'rejected',
              rejectionMessage: rejectMsg,
            })
          );
        }
      }
      tasks.push(
        (async () => {
          const fsCtx = firestoreContext || (await getFirestoreContext());
          if (!fsCtx) return;
          const targetDocId = sanitizeSafeId(String(item?.id || utrId || ''), 'WTH');
          const utrNum = String(item?.utr || '').trim();
          const fsJobs = [
            (async () => {
              try {
                let updatedAny = false;
                if (targetDocId) {
                  const utrRef = fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, targetDocId);
                  try {
                    await fsCtx.fs.updateDoc(utrRef, { status: nextStatus });
                    updatedAny = true;
                  } catch {}
                }
                if (!updatedAny && utrNum) {
                  const qs = await fsCtx.fs.getDocs(
                    fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs), fsCtx.fs.where('utr', '==', utrNum))
                  );
                  if (qs && !qs.empty) {
                    await Promise.all(qs.docs.map((d) => fsCtx.fs.updateDoc(d.ref, { status: nextStatus })));
                    updatedAny = true;
                  }
                }
                if (!updatedAny && targetDocId && item) {
                  await fsCtx.fs.setDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, targetDocId), sanitizeUtrEntry(item, targetDocId, nextStatus));
                }
              } catch (err) {
                console.error('Firestore adminRejectUtr UTR write warning:', err);
              }
            })(),
          ];
          if (resolvedUname) {
            fsJobs.push(
              fsUpsertUser(resolvedUname, {
                activated: false,
                activationStatus: 'rejected',
                rejectionMessage: rejectMsg,
              }).catch((err) => {
                console.error('Firestore adminRejectUtr user reject error:', err);
              })
            );
          }
          if (act) fsJobs.push(fsCreateActivity(act).catch(() => {}));
          await Promise.allSettled(fsJobs);
        })()
      );
      await Promise.allSettled(tasks);
    })();

    return true;
  },

  async adminApproveUserPanel(uname, customMessage = '') {
    const noteMsg = String(customMessage || '').trim().slice(0, 300);
    clearPendingUtrGuard(uname);
    setApprovedLock(uname);

    const localUtrs = getLocalUtrs();
    let utrChanged = false;
    let hasPending199 = false;
    let hasPending399 = false;
    localUtrs.forEach((w) => {
      if (!w || w.username !== uname || !isUtrNonBonus(w)) return;
      if (utrStatusRank(w.status) === 1) {
        const is199 = Number(w.amount) === 199 || String(w.type || '').toLowerCase().includes('199') || String(w.type || '').toLowerCase().includes('upgrade');
        if (is199) hasPending199 = true;
        else hasPending399 = true;
        w.status = is199 ? '✓ Approved & Receipt Generated' : '✓ Approved & Activated';
        if (w.id) recentlyUpdatedUtrs.set(w.id, { status: w.status, exp: Date.now() + 12000 });
        utrChanged = true;
      }
    });
    if (utrChanged) saveLocalUtrs(localUtrs);

    const is199Only = hasPending199 && !hasPending399;
    const users = getLocalUsersMap();
    const baseUser = users[uname] || { username: uname };
    const runPatch = buildNextRunCyclePatch(baseUser, is199Only);
    users[uname] = {
      ...baseUser,
      ...runPatch,
      activated: true,
      activationStatus: 'approved',
      rejectionMessage: noteMsg,
    };
    saveLocalUsersMap(users);
    syncUserStatsToLocalKeys(users[uname]);

    const act = pushLocalActivity(uname, 'admin_approve', `Admin approved panel & started transactions${noteMsg ? ` • Note: ${noteMsg}` : ''}`, 'admin', 'success');
    broadcastSyncEvent('admin_approve_user');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const approvePatch = {
        activated: true,
        activationStatus: 'approved',
        rejectionMessage: noteMsg,
        firebasePhoneUid: encodeRunStateMarker(users[uname], baseUser?.firebasePhoneUid),
        ...runPatch,
      };
      const tasks = [
        adminApiJson('/api/admin/approve-user', {
          method: 'POST',
          body: JSON.stringify({ username: uname, message: noteMsg }),
        }).then((res) => {
          if (res.ok && res.data?.user) {
            const curUsers = getLocalUsersMap();
            curUsers[uname] = { ...res.data.user, ...mergeRunCycleFields(curUsers[uname], res.data.user) };
            saveLocalUsersMap(curUsers);
            syncUserStatsToLocalKeys(curUsers[uname]);
          }
        }),
      ];
      tasks.push(
        fsUpsertUser(uname, approvePatch).catch((err) => {
          console.error('Firestore adminApproveUserPanel error:', err);
        }),
        (async () => {
          try {
            const ctx = firestoreContext || (await getFirestoreContext());
            if (!ctx) return;
            const qs = await ctx.fs.getDocs(
              ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.utrs), ctx.fs.where('username', '==', uname))
            );
            if (qs && !qs.empty) {
              await Promise.all(
                qs.docs.map((d) => {
                  const w = d.data();
                  if (!w || !isUtrNonBonus(w) || utrStatusRank(w.status) !== 1) return Promise.resolve();
                  const is199 = Number(w.amount) === 199 || String(w.type || '').toLowerCase().includes('199') || String(w.type || '').toLowerCase().includes('upgrade');
                  return ctx.fs.updateDoc(d.ref, { status: is199 ? '✓ Approved & Receipt Generated' : '✓ Approved & Activated' }).catch(() => {});
                })
              );
            }
          } catch {}
        })()
      );
      if (act) tasks.push(fsCreateActivity(act).catch(() => {}));
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(
          rtdbFetch(`users/${encodeURIComponent(toDocId(uname))}`, 'PATCH', {
            activated: true,
            activationStatus: 'approved',
            rejectionMessage: noteMsg,
            ...runPatch,
          })
        );
      }
      await Promise.allSettled(tasks);
    })();

    return getLocalUsersMap()[uname] || { username: uname, activated: true, activationStatus: 'approved', rejectionMessage: noteMsg, ...runPatch };
  },

  async adminRejectUserPayment(uname, customMessage = '') {
    const msg = String(customMessage || '').trim().slice(0, 300) || 'ADMIN REJECTED YOUR PAYMENT. KINDLY PAY THE CHARGES AND RUN.';
    clearPendingUtrGuard(uname);
    clearApprovedLock(uname);

    const localUtrs = getLocalUtrs();
    let utrChanged = false;
    localUtrs.forEach((w) => {
      if (!w || w.username !== uname || !isUtrNonBonus(w)) return;
      if (utrStatusRank(w.status) === 1) {
        w.status = '❌ Rejected (Invalid UTR)';
        if (w.id) recentlyUpdatedUtrs.set(w.id, { status: w.status, exp: Date.now() + 12000 });
        utrChanged = true;
      }
    });
    if (utrChanged) saveLocalUtrs(localUtrs);

    const users = getLocalUsersMap();
    if (users[uname]) {
      users[uname].activated = false;
      users[uname].activationStatus = 'rejected';
      users[uname].rejectionMessage = msg;
      saveLocalUsersMap(users);
    }

    const act = pushLocalActivity(uname, 'admin_reject', `Admin rejected payment — ${msg}`, 'admin', 'warning');
    broadcastSyncEvent('admin_reject_user');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const rejectPatch = {
        activated: false,
        activationStatus: 'rejected',
        rejectionMessage: msg,
      };
      const tasks = [
        adminApiJson('/api/admin/reject-user', {
          method: 'POST',
          body: JSON.stringify({ username: uname, message: msg }),
        }).then((res) => {
          if (res.ok && res.data?.user) {
            const curUsers = getLocalUsersMap();
            curUsers[uname] = res.data.user;
            saveLocalUsersMap(curUsers);
          }
        }),
      ];
      tasks.push(
        fsUpsertUser(uname, rejectPatch).catch((err) => {
          console.error('Firestore adminRejectUserPayment error:', err);
        }),
        (async () => {
          try {
            const ctx = firestoreContext || (await getFirestoreContext());
            if (!ctx) return;
            const qs = await ctx.fs.getDocs(
              ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.utrs), ctx.fs.where('username', '==', uname))
            );
            if (qs && !qs.empty) {
              await Promise.all(
                qs.docs.map((d) => {
                  const w = d.data();
                  if (!w || !isUtrNonBonus(w) || utrStatusRank(w.status) !== 1) return Promise.resolve();
                  return ctx.fs.updateDoc(d.ref, { status: '❌ Rejected (Invalid UTR)' }).catch(() => {});
                })
              );
            }
          } catch {}
        })()
      );
      if (act) tasks.push(fsCreateActivity(act).catch(() => {}));
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(uname))}`, 'PATCH', rejectPatch));
      }
      await Promise.allSettled(tasks);
    })();

    return getLocalUsersMap()[uname] || { username: uname, activated: false, activationStatus: 'rejected', rejectionMessage: msg };
  },

  async adminSendUserMessage(uname, message) {
    const cleanUname = String(uname || '').trim();
    const cleanMsg = String(message || '').trim().slice(0, 300);
    if (!cleanUname || cleanUname === 'demo') {
      return { success: false, message: 'Valid username required.' };
    }

    const users = getLocalUsersMap();
    if (users[cleanUname]) {
      users[cleanUname].rejectionMessage = cleanMsg;
      saveLocalUsersMap(users);
    }

    const act = pushLocalActivity(
      cleanUname,
      'admin_message',
      cleanMsg ? `Admin sent reply to @${cleanUname}: ${cleanMsg}` : `Admin cleared message for @${cleanUname}`,
      'admin',
      'info'
    );
    broadcastSyncEvent('admin_user_message');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const tasks = [
        adminApiJson('/api/admin/user-message', {
          method: 'POST',
          body: JSON.stringify({ username: cleanUname, message: cleanMsg }),
        }).then((res) => {
          if (res.ok && res.data?.user) {
            const curUsers = getLocalUsersMap();
            curUsers[cleanUname] = res.data.user;
            saveLocalUsersMap(curUsers);
          }
        }),
      ];
      tasks.push(
        fsUpsertUser(cleanUname, { rejectionMessage: cleanMsg }).catch((err) => {
          console.error('Firestore adminSendUserMessage error:', err);
        })
      );
      if (act) tasks.push(fsCreateActivity(act).catch(() => {}));
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(cleanUname))}`, 'PATCH', { rejectionMessage: cleanMsg }));
      }
      await Promise.allSettled(tasks);
    })();

    return { success: true, user: getLocalUsersMap()[cleanUname] || { username: cleanUname, rejectionMessage: cleanMsg } };
  },

  async adminToggleUserActivation(uname, curr) {
    const next = !curr;
    return next ? this.adminApproveUserPanel(uname) : this.adminRejectUserPayment(uname);
  },

  async adminDeleteUser(uname) {
    const cleanUname = String(uname || '').trim();
    if (!cleanUname || cleanUname === 'demo') return false;
    const prevLocal = findLocalUser(cleanUname);
    const prevMobile = String(prevLocal?.mobile || prevLocal?.accountDetails?.contactNumber || '').slice(0, 20);
    const delNow = Date.now();
    recentlyDeletedUsers.set(cleanUname, delNow + 25000);
    recentlyDeletedUserAt.set(cleanUname, delNow);
    clearPendingUtrGuard(cleanUname);
    clearApprovedLock(cleanUname);
    purgeLocalUserCache(cleanUname);
    broadcastSyncEvent('admin_delete_user');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const tasks = [
        adminApiJson('/api/admin/delete-user', {
          method: 'POST',
          body: JSON.stringify({ username: cleanUname }),
        }),
      ];
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(cleanUname))}`, 'DELETE'));
      }
      tasks.push(
        (async () => {
          const fsCtx = firestoreContext || (await getFirestoreContext());
          if (!fsCtx) return;
          const docId = toDocId(cleanUname);
          const tombId = getDeletedTombstoneDocId(cleanUname);
          // 1. Delete user profile, UTRs, logs, and SMS docs first
          await Promise.allSettled([
            fsCtx.fs.deleteDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.users, docId)).catch(() => {}),
            fsCtx.fs
              .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.users), fsCtx.fs.where('username', '==', cleanUname)))
              .then((uSnap) => Promise.all(uSnap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
              .catch(() => {}),
            fsCtx.fs
              .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs), fsCtx.fs.where('username', '==', cleanUname)))
              .then((uSnap) => Promise.all(uSnap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
              .catch(() => {}),
            fsCtx.fs
              .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.activityLogs), fsCtx.fs.where('username', '==', cleanUname)))
              .then((uSnap) => Promise.all(uSnap.docs.filter((d) => d.id !== tombId).map((d) => fsCtx.fs.deleteDoc(d.ref))))
              .catch(() => {}),
            fsCtx.fs
              .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.smsLogs), fsCtx.fs.where('username', '==', cleanUname)))
              .then((uSnap) => Promise.all(uSnap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
              .catch(() => {}),
          ]);
          // 2. Write a deterministic deletion tombstone so any logged-in customer or cached browser is forced out immediately
          const tombDoc = sanitizeActivityEntry({
            id: tombId,
            username: cleanUname,
            mobile: prevMobile,
            actionType: 'admin_deleted_user',
            category: 'system_tombstone',
            details: `Account deleted by Admin`,
            status: 'deleted',
            timestamp: new Date().toISOString(),
          });
          if (tombDoc) {
            const tombRef = fsCtx.fs.doc(fsCtx.db, COLLECTIONS.activityLogs, tombId);
            await fsCtx.fs.deleteDoc(tombRef).catch(() => {});
            await fsCtx.fs.setDoc(tombRef, tombDoc).catch(() => {});
          }
        })()
      );
      await Promise.allSettled(tasks);
    })();

    return true;
  },

  async adminDeleteUtr(utrId, itemHint = null) {
    const cleanId = String(utrId || itemHint?.id || '').trim();
    if (!cleanId) return false;
    const exp = Date.now() + 20000;
    recentlyDeletedUtrs.set(cleanId, exp);
    if (itemHint?.utr) recentlyDeletedUtrs.set(String(itemHint.utr), exp);

    saveLocalUtrs(getLocalUtrs().filter((w) => w && w.id !== cleanId && w.utr !== cleanId));
    broadcastSyncEvent('admin_delete_utr');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const tasks = [
        adminApiJson('/api/admin/utr/delete', {
          method: 'POST',
          body: JSON.stringify({ utrId: cleanId }),
        }),
      ];
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`utrs/${encodeURIComponent(cleanId)}`, 'DELETE'));
      }
      tasks.push(
        (async () => {
          const fsCtx = firestoreContext || (await getFirestoreContext());
          if (!fsCtx) return;
          const docId = sanitizeSafeId(cleanId, 'WTH');
          const fsJobs = [fsCtx.fs.deleteDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, docId)).catch(() => {})];
          const utrNum = String(itemHint?.utr || '').trim();
          if (utrNum) {
            fsJobs.push(
              fsCtx.fs
                .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs), fsCtx.fs.where('utr', '==', utrNum)))
                .then((snap) => Promise.all(snap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
                .catch(() => {})
            );
          }
          await Promise.allSettled(fsJobs);
        })()
      );
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async adminClearUtrs(mode = 'rejected') {
    const cleanMode = mode === 'all' ? 'all' : 'rejected';
    const current = getLocalUtrs();
    const exp = Date.now() + 20000;
    if (cleanMode === 'all') {
      utrsClearedGuardUntil = exp;
      current.forEach((w) => w?.id && recentlyDeletedUtrs.set(w.id, exp));
      saveLocalUtrs([]);
    } else {
      const keep = [];
      current.forEach((w) => {
        if (!w) return;
        if (String(w.status || '').toLowerCase().includes('rejected')) {
          if (w.id) recentlyDeletedUtrs.set(w.id, exp);
        } else {
          keep.push(w);
        }
      });
      saveLocalUtrs(keep);
    }
    broadcastSyncEvent('admin_clear_utrs');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const tasks = [
        adminApiJson('/api/admin/utr/clear', {
          method: 'POST',
          body: JSON.stringify({ mode: cleanMode }),
        }),
      ];
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl && cleanMode === 'all') {
        tasks.push(rtdbFetch('utrs', 'DELETE'));
      }
      tasks.push(
        (async () => {
          const fsCtx = firestoreContext || (await getFirestoreContext());
          if (!fsCtx) return;
          await fsCtx.fs
            .getDocs(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs))
            .then((snap) =>
              Promise.all(
                snap.docs
                  .filter((d) => {
                    if (cleanMode === 'all') return true;
                    const s = String(d.data()?.status || '').toLowerCase();
                    return s.includes('rejected');
                  })
                  .map((d) => fsCtx.fs.deleteDoc(d.ref))
              )
            )
            .catch(() => {});
        })()
      );
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async adminDeleteActivityLog(logId) {
    const cleanId = String(logId || '').trim();
    if (!cleanId) return false;
    recentlyDeletedLogs.set(cleanId, Date.now() + 20000);
    saveLocalActivityLogs(getLocalActivityLogs().filter((l) => l && l.id !== cleanId));
    broadcastSyncEvent('admin_delete_log');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const tasks = [
        adminApiJson('/api/admin/activity/delete', {
          method: 'POST',
          body: JSON.stringify({ logId: cleanId }),
        }),
      ];
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(cleanId)}`, 'DELETE'));
      }
      tasks.push(
        (async () => {
          const fsCtx = firestoreContext || (await getFirestoreContext());
          if (!fsCtx) return;
          await fsCtx.fs.deleteDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.activityLogs, cleanId)).catch(() => {});
        })()
      );
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async adminClearLogs() {
    logsClearedGuardUntil = Date.now() + 20000;
    saveLocalActivityLogs([]);
    broadcastSyncEvent('admin_clear_logs');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const tasks = [
        adminApiJson('/api/admin/clear-logs', {
          method: 'POST',
        }),
      ];
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch('activityLogs', 'DELETE'));
      }
      tasks.push(
        (async () => {
          const fsCtx = firestoreContext || (await getFirestoreContext());
          if (!fsCtx) return;
          await fsCtx.fs
            .getDocs(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.activityLogs))
            .then((snap) =>
              Promise.all(
                snap.docs
                  .filter((d) => !isTombstoneLogEntry(d.data()))
                  .map((d) => fsCtx.fs.deleteDoc(d.ref))
              )
            )
            .catch(() => {});
        })()
      );
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async adminDeleteSmsLog(smsId) {
    const cleanId = String(smsId || '').trim();
    if (!cleanId) return false;
    recentlyDeletedSms.set(cleanId, Date.now() + 20000);
    saveLocalSmsLogs(getLocalSmsLogs().filter((s) => s && s.id !== cleanId));
    broadcastSyncEvent('admin_delete_sms');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const tasks = [
        adminApiJson('/api/admin/sms/delete', {
          method: 'POST',
          body: JSON.stringify({ smsId: cleanId }),
        }),
      ];
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`smsLogs/${encodeURIComponent(cleanId)}`, 'DELETE'));
      }
      tasks.push(
        (async () => {
          const fsCtx = firestoreContext || (await getFirestoreContext());
          if (!fsCtx) return;
          await fsCtx.fs.deleteDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.smsLogs, cleanId)).catch(() => {});
        })()
      );
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async adminClearSmsLogs() {
    smsClearedGuardUntil = Date.now() + 20000;
    saveLocalSmsLogs([]);
    broadcastSyncEvent('admin_clear_sms');

    void (async () => {
      const cfg = getActiveCloudConfig();
      const tasks = [
        adminApiJson('/api/admin/clear-sms', {
          method: 'POST',
        }),
      ];
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch('smsLogs', 'DELETE'));
      }
      tasks.push(
        (async () => {
          const fsCtx = firestoreContext || (await getFirestoreContext());
          if (!fsCtx) return;
          await fsCtx.fs
            .getDocs(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.smsLogs))
            .then((snap) => Promise.all(snap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
            .catch(() => {});
        })()
      );
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async importDatabaseJson(payload) {
    if (!payload || typeof payload !== 'object') return false;
    if (payload.users && typeof payload.users === 'object') {
      saveLocalUsersMap({ ...getLocalUsersMap(), ...payload.users });
    }
    if (Array.isArray(payload.withdrawals)) {
      saveLocalUtrs(payload.withdrawals);
    } else if (Array.isArray(payload.utrs)) {
      saveLocalUtrs(payload.utrs);
    }
    if (Array.isArray(payload.activityLogs)) {
      saveLocalActivityLogs(payload.activityLogs);
    }
    if (Array.isArray(payload.smsLogs)) {
      saveLocalSmsLogs(payload.smsLogs);
    }
    await syncAllToRtdbIfConfigured();
    broadcastSyncEvent('json_import');
    return true;
  },
};

if (typeof window !== 'undefined') {
  window.FirebaseStore = store;
  window.dispatchEvent(new CustomEvent('firebase-store-ready', { detail: store }));
}

export default store;

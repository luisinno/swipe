/* ==========================================================================
   Swipe v13.0 — Device-Encrypted User Gemini Key Store (AES-256-GCM)
   - Random per-device 256-bit CryptoKey stored inside IndexedDB (`swipe_keystore_v1`)
   - Ciphertext + random 12-byte IV + masked hint (`••••XXXX`) stored in localStorage
   - Plaintext API key (legacy `AIza...` or newer Google AI Studio formats) is NEVER written to localStorage, URLs, or logs
   ========================================================================== */

const IDB_NAME = 'swipe_keystore_v1';
const IDB_STORE = 'keys';
const IDB_KEY_ID = 'device_aes_v1';
const ENC_STORAGE_KEY = 'swipe_byok_enc_v1';
const GEMINI_KEY_FORMAT_RE = /^[A-Za-z0-9._~+=-]{20,256}$/;

function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function openKeyDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexeddb_unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('idb_open_failed'));
  });
}

async function getOrCreateDeviceCryptoKey() {
  const db = await openKeyDb();
  const existing = await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const getReq = tx.objectStore(IDB_STORE).get(IDB_KEY_ID);
    getReq.onsuccess = () => resolve(getReq.result || null);
    getReq.onerror = () => reject(getReq.error);
  });
  if (existing) {
    db.close();
    return existing;
  }
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const putReq = tx.objectStore(IDB_STORE).put(key, IDB_KEY_ID);
    putReq.onsuccess = () => resolve();
    putReq.onerror = () => reject(putReq.error);
  });
  db.close();
  return key;
}

export function isValidGeminiKeyFormat(raw) {
  const clean = String(raw || '').trim();
  if (!clean || /^https?:\/\//i.test(clean)) return false;
  return GEMINI_KEY_FORMAT_RE.test(clean);
}

export function maskGeminiKey(raw) {
  const clean = String(raw || '').trim();
  if (clean.length < 4) return '••••';
  return `••••${clean.slice(-4)}`;
}

export function hasLocalUserGeminiKey() {
  try {
    const raw = localStorage.getItem(ENC_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Boolean(parsed?.ct && parsed?.iv);
  } catch {
    return false;
  }
}

export function getLocalUserGeminiKeyHint() {
  try {
    const raw = localStorage.getItem(ENC_STORAGE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    return String(parsed?.hint || '');
  } catch {
    return '';
  }
}

export async function saveLocalUserGeminiKey(rawKey) {
  const clean = String(rawKey || '').trim();
  if (!isValidGeminiKeyFormat(clean)) {
    throw new Error('invalid_gemini_key_format');
  }
  const key = await getOrCreateDeviceCryptoKey();
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(clean)
  );
  const hint = maskGeminiKey(clean);
  localStorage.setItem(
    ENC_STORAGE_KEY,
    JSON.stringify({
      v: 1,
      ct: bytesToB64(new Uint8Array(ctBuf)),
      iv: bytesToB64(iv),
      hint,
      saved_at: new Date().toISOString(),
    })
  );
  return { hint };
}

export async function getLocalUserGeminiKey() {
  try {
    const raw = localStorage.getItem(ENC_STORAGE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    if (!parsed?.ct || !parsed?.iv) return '';
    const key = await getOrCreateDeviceCryptoKey();
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(parsed.iv) },
      key,
      b64ToBytes(parsed.ct)
    );
    const plain = new TextDecoder().decode(plainBuf).trim();
    return isValidGeminiKeyFormat(plain) ? plain : '';
  } catch {
    return '';
  }
}

export function clearLocalUserGeminiKey() {
  try {
    localStorage.removeItem(ENC_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export async function getUserGeminiRequestHeaders() {
  const key = await getLocalUserGeminiKey();
  return key ? { 'X-Swipe-User-Gemini-Key': key } : {};
}

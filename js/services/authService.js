/* ==========================================================================
   Swipe — Decoupled Auth Service (Supabase GoTrue REST, zero external CDN)
   ========================================================================== */

import { safeUrl } from '../utils.js?v=10.1';

const SESSION_STORAGE_KEY = 'swipe_auth_session_v1';

function readStoredSession() {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.access_token) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredSession(session) {
  try {
    if (!session) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // Ignore private-mode storage quota failures
  }
}

function mapAuthError(payload, fallback) {
  const raw =
    payload?.error_description ||
    payload?.msg ||
    payload?.message ||
    payload?.error ||
    '';
  const lower = String(raw).toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return 'Correo o contraseña incorrectos.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Confirma tu correo electrónico antes de iniciar sesión.';
  }
  if (lower.includes('user already registered')) {
    return 'Ese correo ya tiene una cuenta registrada en Swipe.';
  }
  if (lower.includes('password should be at least')) {
    return 'La contraseña debe tener al menos 6 caracteres.';
  }
  if (lower.includes('invalid email')) {
    return 'Introduce un correo electrónico válido.';
  }
  return raw || fallback;
}

export function createAuthService(config = {}) {
  const validUrl = safeUrl(config.supabaseUrl || '');
  const baseUrl = validUrl ? validUrl.replace(/\/+$/, '') : '';
  const anonKey =
    typeof config.supabaseAnonKey === 'string' ? config.supabaseAnonKey.trim() : '';

  const configured = Boolean(baseUrl && anonKey);
  let session = configured ? readStoredSession() : null;
  const listeners = new Set();

  function notify() {
    const snapshot = getSession();
    listeners.forEach((cb) => {
      try {
        cb(snapshot);
      } catch {
        // Keep listener errors isolated
      }
    });
  }

  function setSession(next) {
    if (next && next.access_token) {
      const expiresAt = next.expires_at
        ? Number(next.expires_at)
        : Math.floor(Date.now() / 1000) + Number(next.expires_in || 3600);
      session = {
        access_token: next.access_token,
        refresh_token: next.refresh_token || '',
        expires_at: expiresAt,
        user: next.user || null
      };
      writeStoredSession(session);
    } else {
      session = null;
      writeStoredSession(null);
    }
    notify();
  }

  function isConfigured() {
    return configured;
  }

  function getSession() {
    return session ? { ...session } : null;
  }

  function getUser() {
    return session?.user || null;
  }

  function getConfig() {
    return { baseUrl, anonKey, configured };
  }

  async function authRequest(path, options = {}) {
    if (!configured) {
      throw new Error('Supabase no está configurado todavía en config/public-config.json.');
    }

    const headers = {
      apikey: anonKey,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };

    const response = await fetch(`${baseUrl}/auth/v1${path}`, {
      ...options,
      headers
    });

    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }

    if (!response.ok) {
      throw new Error(
        mapAuthError(payload, `Error de autenticación (${response.status}).`)
      );
    }
    return payload;
  }

  async function refreshSessionIfNeeded() {
    if (!configured || !session) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (session.expires_at && session.expires_at - nowSec > 90) {
      return session;
    }
    if (!session.refresh_token) {
      setSession(null);
      return null;
    }

    try {
      const data = await authRequest('/token?grant_type=refresh_token', {
        method: 'POST',
        body: JSON.stringify({ refresh_token: session.refresh_token })
      });
      setSession(data);
      return session;
    } catch {
      setSession(null);
      return null;
    }
  }

  async function getAccessToken() {
    const active = await refreshSessionIfNeeded();
    return active?.access_token || null;
  }

  async function signIn(email, password) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password) {
      throw new Error('Introduce tu correo y contraseña.');
    }

    const data = await authRequest('/token?grant_type=password', {
      method: 'POST',
      body: JSON.stringify({ email: cleanEmail, password })
    });
    setSession(data);
    return session;
  }

  async function signUp(email, password, displayName = '') {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanName = String(displayName || '').trim();
    if (!cleanEmail || !password) {
      throw new Error('Introduce un correo y una contraseña de al menos 6 caracteres.');
    }
    if (password.length < 6) {
      throw new Error('La contraseña debe tener al menos 6 caracteres.');
    }

    const data = await authRequest('/signup', {
      method: 'POST',
      body: JSON.stringify({
        email: cleanEmail,
        password,
        data: cleanName ? { display_name: cleanName } : {}
      })
    });

    if (data && data.access_token) {
      setSession(data);
      return { session, needsEmailConfirmation: false };
    }

    return { session: null, needsEmailConfirmation: true };
  }

  async function signOut() {
    const token = session?.access_token;
    setSession(null);
    if (configured && token) {
      try {
        await authRequest('/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` }
        });
      } catch {
        // Local session already cleared
      }
    }
  }

  function onAuthChange(callback) {
    listeners.add(callback);
    return () => listeners.delete(callback);
  }

  return {
    isConfigured,
    getConfig,
    getSession,
    getUser,
    getAccessToken,
    refreshSessionIfNeeded,
    signIn,
    signUp,
    signOut,
    onAuthChange
  };
}

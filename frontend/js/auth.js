// Browser authentication is backed by a Secure, HttpOnly session cookie
// and synchronized with the Firebase Client SDK for realtime Firestore queries.
import { API_BASE_URL } from './config.js';

let cachedUserProfile = null;
const authListeners = new Set();
const PLATFORM_CLAIM_VERSION = 2;
let profileFetchPromise = null;

async function request(path, options = {}) {
  const { skipAuth = false, ...fetchOptions } = options;
  // Public auth endpoints must not wait for the Firebase SDK to initialize.
  const token = skipAuth ? null : await getIdToken().catch(() => null);
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
    ...(options.headers || {})
  };
  const response = await fetch(`${API_BASE_URL}${path}`, {
    credentials: 'include',
    ...fetchOptions,
    headers,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.detail || body.message || 'Authentication request failed');
    error.status = response.status;
    throw error;
  }
  return body;
}

function notify() {
  const currentUser = getCurrentUser();
  for (const listener of authListeners) listener(currentUser);
}

export async function login(email, password) {
  // Load Firebase while the credential request is in flight, not after it returns.
  const firebaseInitPromise = import('./firebase-init.js').catch(() => null);
  const result = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }), skipAuth: true });
  cachedUserProfile = { ...result.profile, id: result.profile.id || result.profile.uid };
  try {
    localStorage.setItem('lumina_profile', JSON.stringify(cachedUserProfile));
  } catch (_) {}

  if (result.customToken) {
    try {
      const firebaseClient = await firebaseInitPromise;
      if (!firebaseClient) throw new Error('Firebase client unavailable');
      const { auth } = firebaseClient;
      const { signInWithCustomToken } = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js');
      await signInWithCustomToken(auth, result.customToken);
    } catch (e) {
      console.warn('Firebase client sign-in notice:', e);
    }
  }
  notify();
  return cachedUserProfile;
}

export async function register(data) {
  return request('/api/auth/register', { method: 'POST', body: JSON.stringify(data), skipAuth: true });
}

export async function logout() {
  await request('/api/auth/logout', { method: 'POST' }).catch(() => {});
  try {
    const { auth } = await import('./firebase-init.js');
    const { signOut } = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js');
    await signOut(auth);
  } catch (_) {}
  cachedUserProfile = null;
  try {
    localStorage.removeItem('lumina_profile');
  } catch (_) {}
  notify();
  window.location.hash = '/login';
}

export function getCurrentUser() {
  if (cachedUserProfile) {
    return { uid: cachedUserProfile.id || cachedUserProfile.uid, email: cachedUserProfile.email };
  }
  try {
    const raw = localStorage.getItem('lumina_profile');
    if (raw) {
      const p = JSON.parse(raw);
      return { uid: p.id || p.uid, email: p.email };
    }
  } catch (_) {}
  return null;
}

export async function getIdToken(forceRefresh = false) {
  try {
    const { auth } = await import('./firebase-init.js');
    if (auth && auth.currentUser) {
      return await auth.currentUser.getIdToken(forceRefresh);
    }
  } catch (_) {}
  return null;
}

function readTokenClaims(token) {
  try {
    const payload = String(token || '').split('.')[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (_) {
    return null;
  }
}

function hasCurrentAccountClaims(claims, knownRole) {
  const role = String(knownRole || claims?.role || '').toUpperCase();
  if (!role || claims?.role !== role || claims.platform_approved !== true ||
      Number(claims.platform_claim_version) !== PLATFORM_CLAIM_VERSION) return false;
  if (role === 'ADMIN') return claims.admin === true;
  if (['DEAN', 'HOD', 'SECTION_HEAD', 'MENTOR'].includes(role)) {
    return claims.platform_role === role;
  }
  return true;
}

async function applyMigratedClaims(token) {
  const migration = await request('/api/auth/bootstrap-claims', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!migration.customToken) {
    throw new Error('The server did not return refreshed sign-in claims.');
  }

  const { auth } = await import('./firebase-init.js');
  const { signInWithCustomToken } = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js');
  await signInWithCustomToken(auth, migration.customToken);
}

async function clearRejectedSession() {
  await request('/api/auth/logout', { method: 'POST', skipAuth: true }).catch(() => {});
  try {
    const { auth } = await import('./firebase-init.js');
    const { signOut } = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js');
    await signOut(auth);
  } catch (_) {}
  cachedUserProfile = null;
  try {
    localStorage.removeItem('lumina_profile');
  } catch (_) {}
}

async function requestCurrentProfile() {
  // Refresh Firebase's cached token before the first protected API request so
  // recently updated account claims do not produce a visible 403 on startup.
  const currentToken = await getIdToken(true);
  const currentClaims = readTokenClaims(currentToken);
  const cachedRole = getUserProfile()?.role;
  if (currentToken && !hasCurrentAccountClaims(currentClaims, cachedRole)) {
    await applyMigratedClaims(currentToken);
  }

  try {
    return await request('/api/auth/me');
  } catch (error) {
    if (error.status !== 403 || !currentToken) throw error;
    await applyMigratedClaims(currentToken);
    return request('/api/auth/me');
  }
}

export function onAuthChange(callback) {
  authListeners.add(callback);
  let unsubscribeFirebase = null;

  import('./firebase-init.js').then(({ auth }) => {
    return import('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js').then(({ onAuthStateChanged }) => {
      unsubscribeFirebase = onAuthStateChanged(auth, async user => {
        if (user) {
          await fetchUserProfile().catch(() => {});
        } else {
          cachedUserProfile = null;
          try {
            localStorage.removeItem('lumina_profile');
          } catch (_) {}
        }
        callback(getCurrentUser());
      });
    });
  }).catch(() => callback(getCurrentUser()));

  return () => {
    authListeners.delete(callback);
    unsubscribeFirebase?.();
  };
}

export function getUserProfile() {
  if (cachedUserProfile) return cachedUserProfile;
  try {
    const raw = localStorage.getItem('lumina_profile');
    if (raw) {
      cachedUserProfile = JSON.parse(raw);
      return cachedUserProfile;
    }
  } catch (_) {}
  return null;
}

export async function updateUserProfileData(updates) {
  if (!cachedUserProfile) return null;
  cachedUserProfile = { ...cachedUserProfile, ...updates };
  try {
    localStorage.setItem('lumina_profile', JSON.stringify(cachedUserProfile));
  } catch (_) {}
  return cachedUserProfile;
}

export function fetchUserProfile() {
  if (profileFetchPromise) return profileFetchPromise;
  profileFetchPromise = loadUserProfile().finally(() => {
    profileFetchPromise = null;
  });
  return profileFetchPromise;
}

async function loadUserProfile() {
  try {
    const profile = await requestCurrentProfile();
    cachedUserProfile = { ...profile, id: profile.id || profile.uid };
    try {
      localStorage.setItem('lumina_profile', JSON.stringify(cachedUserProfile));
    } catch (_) {}
    if (profile.customToken) {
      try {
        const { auth } = await import('./firebase-init.js');
        const { signInWithCustomToken } = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js');
        // Always re-sign with the fresh custom token so Firestore claims stay up-to-date.
        // Skipping when auth.currentUser already existed was the root cause of
        // "Missing or insufficient permissions" on the Admin Dashboard.
        if (auth) {
          await signInWithCustomToken(auth, profile.customToken);
        }
      } catch (e) {
        console.warn('Firebase client sign-in notice:', e);
      }
    }
    return cachedUserProfile;
  } catch (error) {
    if (error.status === 403) {
      await clearRejectedSession();
      return null;
    }
    return getUserProfile();
  }
}

export async function forgotPassword(email) {
  await request('/api/auth/password-reset', { method: 'POST', body: JSON.stringify({ email }), skipAuth: true });
  return true;
}

import { API_BASE_URL } from './config.js';
import { auth } from './supabase-client.js';

let cachedUserProfile = null, profileFetchPromise = null;
const listeners = new Set();
async function request(path, options = {}) {
  const { skipAuth = false, ...rest } = options;
  const token = skipAuth ? null : await getIdToken();
  const response = await fetch(API_BASE_URL + path, { credentials: 'include', ...rest,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...rest.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { const e = new Error(body.detail || body.message || 'Authentication request failed'); e.status = response.status; throw e; }
  return body;
}
function cache(profile) {
  cachedUserProfile = profile ? { ...profile, id: profile.id || profile.uid } : null;
  try { if (cachedUserProfile) localStorage.setItem('lumina_profile', JSON.stringify(cachedUserProfile)); else localStorage.removeItem('lumina_profile'); } catch (_) {}
  return cachedUserProfile;
}
function notify() { for (const callback of listeners) callback(getCurrentUser()); }
export async function login(email, password) {
  const result = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }), skipAuth: true });
  const { error } = await auth.setSession(result.session);
  if (error) throw error;
  cache(result.profile); notify(); return cachedUserProfile;
}
export const register = data => request('/api/auth/register', { method: 'POST', body: JSON.stringify(data), skipAuth: true });
export async function logout() {
  await request('/api/auth/logout', { method: 'POST' }).catch(() => {});
  await auth.signOut(); cache(null); notify(); window.location.hash = '/login';
}
export function getCurrentUser() {
  const p = getUserProfile(); return p ? { uid: p.id || p.uid, email: p.email } : null;
}
export function getUserProfile() {
  if (cachedUserProfile) return cachedUserProfile;
  try { return JSON.parse(localStorage.getItem('lumina_profile') || 'null'); } catch (_) { return null; }
}
export async function getIdToken(forceRefresh = false) {
  const { data, error } = forceRefresh ? await auth.refreshSession() : await auth.getSession();
  if (error) throw error;
  return data.session?.access_token || null;
}
export async function updateUserProfileData(updates) {
  const p = getUserProfile(); return p ? cache({ ...p, ...updates }) : null;
}
export function fetchUserProfile() {
  if (!profileFetchPromise) profileFetchPromise = request('/api/auth/me').then(cache).catch(e => {
    if (e.status === 401 || e.status === 403) { cache(null); return null; }
    throw e;
  }).finally(() => { profileFetchPromise = null; });
  return profileFetchPromise;
}
export function onAuthChange(callback) { listeners.add(callback); return () => listeners.delete(callback); }
auth.onAuthStateChange((event, session) => {
  // Defer network calls until the SDK releases its auth lock.
  setTimeout(async () => {
    if (event === 'PASSWORD_RECOVERY' && session) { showRecovery(); return; }
    if (session) {
      await request('/api/auth/session', { method: 'POST' }).catch(() => {});
      await fetchUserProfile().catch(() => {});
    } else cache(null);
    notify();
  }, 0);
});
function showRecovery() {
  const dialog = document.createElement('dialog');
  dialog.innerHTML = '<form method="dialog"><h2>Set a new password</h2><label>New password <input type="password" minlength="8" required autocomplete="new-password"></label><p role="alert"></p><button type="submit">Save password</button></form>';
  document.body.append(dialog); dialog.showModal();
  dialog.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const { error } = await auth.updateUser({ password: dialog.querySelector('input').value });
    if (error) { dialog.querySelector('p').textContent = error.message; return; }
    dialog.close(); dialog.remove(); await logout();
  };
}
export async function forgotPassword(email) {
  await request('/api/auth/password-reset', { method: 'POST', body: JSON.stringify({ email }), skipAuth: true }); return true;
}

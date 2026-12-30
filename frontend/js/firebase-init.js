import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.8/+esm';

export const supabase = createClient(
  'https://sbjlgiycwookjhdbkofn.supabase.co',
  'sb_publishable_0sFbSR_JLWRLp-7xlDTTqg_2mfqZS_i',
  { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }
);
export const auth = supabase.auth;
export const db = supabase;
export const storage = supabase.storage;
let currentSession = null;
auth.onAuthStateChange((_event, session) => { currentSession = session; });
Object.defineProperty(auth, 'currentUser', { get() {
  if (!currentSession) return null;
  const user = currentSession.user;
  const getIdToken = async (refresh = false) => {
    const result = refresh ? await auth.refreshSession() : await auth.getSession();
    if (result.error) throw result.error;
    return result.data.session?.access_token;
  };
  return { uid: user.id, email: user.email, getIdToken, async getIdTokenResult(refresh = false) {
    const token = await getIdToken(refresh);
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(part)); return { claims: { ...claims, ...claims.app_metadata } };
  } };
} });

export function createPhoneClient() {
  return createClient('https://sbjlgiycwookjhdbkofn.supabase.co', 'sb_publishable_0sFbSR_JLWRLp-7xlDTTqg_2mfqZS_i',
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}

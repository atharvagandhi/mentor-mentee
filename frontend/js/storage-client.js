import { supabase } from './supabase-client.js';
import { API_BASE_URL } from './config.js';
export function ref(storage, path) { return { path }; }
export async function uploadBytes(reference, file) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Sign in to upload a photo');
  const form = new FormData(); form.append('file', file);
  const response = await fetch(API_BASE_URL + '/api/storage/photos', { method: 'POST', headers: { Authorization: 'Bearer ' + session.access_token }, body: form });
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || 'Photo upload failed');
  reference.downloadPath = result.path;
  return result;
}
export async function getDownloadURL(reference) {
  if (!reference.downloadPath) throw new Error('Photo has not been uploaded');
  return API_BASE_URL + '/api/storage/photos/' + reference.downloadPath.split('/').map(encodeURIComponent).join('/');
}

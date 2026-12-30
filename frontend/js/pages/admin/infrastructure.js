import { createSidebar } from '/js/components/sidebar.js';
import { createHeader } from '/js/components/header.js';
import { supabase } from '/js/supabase-client.js';
import { collection, getDocs } from '/js/data-client.js';
import { API_BASE_URL } from '/js/config.js';
import { StudentService, FacultyService } from '/js/services.js';

export async function render(container) {
  container.innerHTML = `
    <div class="app-layout">
      ${createSidebar('ADMIN', '/admin/infrastructure')}
      <div id="sidebar-backdrop" class="sidebar-backdrop"></div>
      <div class="main-content">
        ${createHeader('System Intelligence & Infrastructure Dashboard')}
        <div class="content-container">
          <div class="card" style="padding:24px;margin-bottom:20px">
            <h2>Supabase infrastructure</h2>
            <p>Current connection checks and platform user counts.</p>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px">
            <div class="card" style="padding:20px"><h3>Supabase Auth</h3><p data-status="auth">Checking…</p></div>
            <div class="card" style="padding:20px"><h3>Postgres</h3><p data-status="db">Checking…</p></div>
            <div class="card" style="padding:20px"><h3>Backend API</h3><p data-status="api">Checking…</p></div>
            <div class="card" style="padding:20px"><h3>Platform users</h3><p data-status="users">Loading…</p></div>
          </div>
          <button class="btn btn-secondary" style="margin-top:20px" data-refresh>Refresh status</button>
        </div>
      </div>
    </div>`;
  const set = (key, value) => { const el = container.querySelector('[data-status="' + key + '"]'); if (el) el.textContent = value; };
  async function check(key, fn) {
    const start = performance.now();
    try { await fn(); set(key, 'Connected · ' + Math.round(performance.now() - start) + ' ms'); }
    catch { set(key, 'Unavailable'); }
  }
  async function refresh() {
    await Promise.all([
      check('auth', async () => { const { error } = await supabase.auth.getUser(); if (error) throw error; }),
      check('db', () => getDocs(collection(supabase, 'settings'))),
      check('api', async () => { const r = await fetch(API_BASE_URL + '/health'); if (!r.ok) throw Error(); }),
      (async () => { try {
        const [students, faculty] = await Promise.all([StudentService.getAll(), FacultyService.getAll()]);
        set('users', (students.length + faculty.length) + ' total');
      } catch { set('users', 'Unavailable'); } })()
    ]);
  }
  container.querySelector('[data-refresh]').addEventListener('click', refresh);
  await refresh();
}

import { getUserProfile } from '/js/auth.js';
import { createSidebar } from '/js/components/sidebar.js';
import { createHeader } from '/js/components/header.js';
import { showToast } from '/js/components/toast.js';
import { api } from '/js/api.js';
import { escapeHtml } from '/js/utils.js';

const timeLabel = value => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '—';
};
const badge = (value, kind = 'muted') => `<span class="badge badge-${kind}">${escapeHtml(value || '—')}</span>`;

export async function render(container) {
  const user = getUserProfile();
  container.innerHTML = `<div class="dashboard-layout fade-in">${createSidebar(user.role, '/subadmin/dashboard')}<div class="main-content">${createHeader('Sub Admin Operations', user)}<div class="page-content"><div id="subadmin-content"><div style="display:flex;justify-content:center;padding:48px;"><div class="spinner"></div></div></div></div></div></div>`;
  const root = container.querySelector('#subadmin-content');
  let dashboard = null;

  const renderDashboard = data => {
    dashboard = data;
    const counts = data.counts || {};
    const usage = data.usage || {};
    const averageAttendance = Number(counts.averageAttendance || 0);
    const highRisk = (data.students || []).filter(student => String(student.riskLevel || '').toUpperCase() === 'HIGH').length;
    const roles = Object.entries(data.usersByRole || {}).sort((a, b) => b[1] - a[1]);
    const departments = data.departments || [];
    const classes = data.classes || [];
    const departmentOptions = departments.map(department => `<option value="${escapeHtml(department.id)}">${escapeHtml(department.name || 'Department')}${department.schoolName ? ` · ${escapeHtml(department.schoolName)}` : ''}</option>`).join('');

    root.innerHTML = `
      <div class="dashboard-container" style="max-width:1360px;">
        <section class="card" style="padding:18px 20px;margin-bottom:16px;border-left:4px solid var(--primary);"><h2 style="margin:0 0 4px;">System oversight</h2><p style="margin:0;color:var(--text-secondary);font-size:.86rem;">Review user and platform activity, manage basic student and mentor profiles, triage submitted web issues, and monitor one-working-day follow-up.</p></section>
        <section class="stats-grid" style="grid-template-columns:repeat(auto-fit,minmax(148px,1fr));margin-bottom:16px;">
          ${[['All users', counts.totalUsers], ['Students', counts.students], ['Mentors', counts.mentors], ['Faculty', counts.faculty], ['Pending accounts', counts.pendingAccounts], ['Active users · 30d', usage.activeUsers30d], ['Observed active min · 30d', usage.activeMinutes30d], ['Page views · 30d', usage.pageViews30d], ['API calls · 30d', usage.apiRequests30d], ['Open platform issues', counts.openIssues], ['Escalated issues', counts.escalatedIssues], ['Meetings', counts.meetings], ['Completed meetings', counts.completedMeetings], ['Open web issues', counts.openWebIssues]].map(([label, value]) => `<div class="stat-card"><div class="stat-label">${escapeHtml(label)}</div><div class="stat-value">${Number(value || 0).toLocaleString()}</div></div>`).join('')}
        </section>
        <section style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-bottom:16px;">
          <div class="card" style="padding:18px;"><h3 style="margin:0 0 12px;">User mix</h3>${roles.length ? roles.map(([role, total]) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px solid var(--border);"><span>${escapeHtml(role.replaceAll('_', ' '))}</span><strong>${Number(total).toLocaleString()}</strong></div>`).join('') : '<p>No user records.</p>'}</div>
          <div class="card" style="padding:18px;"><h3 style="margin:0 0 8px;">Academic and service signals</h3><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;"><div class="stat-card"><div class="stat-label">Average recorded attendance</div><div class="stat-value">${averageAttendance.toFixed(1)}%</div></div><div class="stat-card"><div class="stat-label">Average CGPA</div><div class="stat-value">${Number(counts.averageCgpa || 0).toFixed(2)}</div></div><div class="stat-card"><div class="stat-label">High-risk students</div><div class="stat-value">${highRisk}</div></div><div class="stat-card"><div class="stat-label">Low attendance · ≤40%</div><div class="stat-value">${Number(counts.lowAttendanceStudents || 0)}</div></div><div class="stat-card"><div class="stat-label">Unassigned students</div><div class="stat-value">${Number(counts.unassignedStudents || 0)}</div></div><div class="stat-card"><div class="stat-label">Resolved issues</div><div class="stat-value">${Number(counts.resolvedIssues || 0)}</div></div><div class="stat-card"><div class="stat-label">Resolved web issues</div><div class="stat-value">${(data.webIssues || []).filter(issue => issue.status === 'RESOLVED').length}</div></div></div><p style="font-size:.74rem;color:var(--text-muted);margin:10px 0 0;">Usage minutes count one foreground minute when the page is visible and there has been input in the last five minutes. This is an estimate of active portal time, not a work-timesheet.</p></div>
          <div class="card" style="padding:18px;"><h3 style="margin:0 0 8px;">Access activity</h3><p style="margin:0 0 10px;color:var(--text-secondary);font-size:.82rem;">Recent authenticated page views and API calls, with response status and route duration. Average API latency: ${Number(usage.averageApiDurationMs30d || 0)} ms; failed requests: ${Number(usage.failedRequests30d || 0)}.</p>${(usage.topRoutes30d || []).map(item => `<div style="display:flex;justify-content:space-between;gap:10px;padding:4px 0;font-size:.76rem;"><span style="overflow-wrap:anywhere;">${escapeHtml(item.route)}</span><strong>${Number(item.events)}</strong></div>`).join('')}<p style="font-size:.76rem;color:var(--text-muted);margin:8px 0 0;">Audit list shows the latest 200 events. Usage analytics use up to the newest ${Number(usage.sampleLimit || 50000).toLocaleString()} events from 30 days and may be capped: ${usage.sampleTruncated ? 'yes' : 'no'}. Forwarded IP metadata is unverified; VPN detection is not configured.</p></div>
        </section>

        <section class="card" style="padding:18px;margin-bottom:16px;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:12px;"><div><h3 style="margin:0;">Register student, faculty, or mentor</h3><p style="margin:4px 0 0;color:var(--text-secondary);font-size:.82rem;">This form cannot create or promote HOD, Dean, department coordinator, or administrator accounts. It does not allocate mentors.</p></div></div>
          <form id="subadmin-create-user" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;align-items:end;">
            <label class="form-group" style="margin:0;">Account type<select class="form-select" name="role"><option value="STUDENT">Student</option><option value="MENTOR">Mentor</option><option value="FACULTY">Faculty</option></select></label>
            <label class="form-group" style="margin:0;">Name<input class="form-input" name="name" required></label>
            <label class="form-group" style="margin:0;">Email<input class="form-input" name="email" type="email" required></label>
            <label class="form-group" style="margin:0;">Temporary password<input class="form-input" name="password" type="password" minlength="6" required></label>
            <label class="form-group" style="margin:0;">Department<select class="form-select" name="departmentId" required><option value="">Choose department…</option>${departmentOptions}</select></label>
            <div id="subadmin-student-fields" style="display:contents;">
              <label class="form-group" style="margin:0;">Class<select class="form-select" name="classId"><option value="">Choose department first…</option></select></label>
              <label class="form-group" style="margin:0;">Year<input class="form-input" name="year" type="number" min="1" max="8"></label>
              <label class="form-group" style="margin:0;">Enrollment number<input class="form-input" name="enrollmentNumber"></label>
            </div>
            <label class="form-group" style="margin:0;">Employee ID<input class="form-input" name="employeeId"></label>
            <button class="btn btn-primary" type="submit">Create account</button>
          </form>
        </section>

        <section class="card" style="padding:18px;margin-bottom:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px;"><div><h3 style="margin:0;">One-working-day follow-up report</h3><p style="margin:4px 0 0;color:var(--text-secondary);font-size:.82rem;">A meeting report or issue resolution is on time when recorded within eight working hours after its start time.</p></div><button class="btn btn-secondary btn-sm" id="subadmin-refresh" type="button">Refresh data</button></div>
          <div class="alert alert-info" style="font-size:.8rem;">${escapeHtml(data.followUp?.rule || 'Eight working hours, Monday–Friday, 09:00–17:00 Asia/Kolkata. Holidays are not configured.')}</div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin:12px 0;">${[['Meetings on time', data.followUp?.meetings?.onTime], ['Meeting reports late', data.followUp?.meetings?.late], ['Reports pending', data.followUp?.meetings?.pending], ['Reports overdue', data.followUp?.meetings?.overdue], ['Issues resolved on time', data.followUp?.issues?.resolvedWithinOneWorkingDay], ['Open issues overdue', data.followUp?.issues?.openOverdue], ['Escalation events', data.followUp?.issues?.escalations], ['Escalations resolved on time', data.followUp?.issues?.escalationsResolvedWithinOneWorkingDay], ['Escalations resolved late', data.followUp?.issues?.escalationsResolvedLate], ['Open escalations overdue', data.followUp?.issues?.openEscalationsOverdue], ['Web issues resolved on time', data.followUp?.webIssues?.resolvedWithinOneWorkingDay], ['Web issues overdue', data.followUp?.webIssues?.openOverdue]].map(([label, value]) => `<div class="stat-card"><div class="stat-label">${escapeHtml(label)}</div><div class="stat-value">${Number(value || 0)}</div></div>`).join('')}</div>
          <h4 style="margin:16px 0 8px;">Mentor follow-up summary</h4>
          <div style="overflow:auto;">${(data.followUp?.mentors || []).length ? `<table class="data-table"><thead><tr><th>Mentor</th><th>Completed meetings</th><th>On time</th><th>Late</th><th>Pending</th><th>Overdue</th></tr></thead><tbody>${data.followUp.mentors.map(item => `<tr><td>${escapeHtml(item.mentorName)}</td><td>${item.completedMeetings}</td><td>${badge(item.onTimeReports, 'success')}</td><td>${badge(item.lateReports, 'danger')}</td><td>${badge(item.pendingReports, 'warning')}</td><td>${badge(item.overdueReports, 'danger')}</td></tr>`).join('')}</tbody></table>` : '<p style="color:var(--text-muted);">No completed meeting records yet.</p>'}</div>
          <h4 style="margin:16px 0 8px;">Recent meeting follow-ups</h4><div style="overflow:auto;max-height:320px;">${(data.followUp?.meetingRows || []).length ? `<table class="data-table"><thead><tr><th>Meeting end</th><th>Mentor</th><th>Student / group</th><th>Report due</th><th>Report saved</th><th>Status</th></tr></thead><tbody>${data.followUp.meetingRows.map(item => `<tr><td>${escapeHtml(timeLabel(item.endedAt))}</td><td>${escapeHtml(item.mentorName)}</td><td>${escapeHtml(item.studentName)}</td><td>${escapeHtml(timeLabel(item.dueAt))}</td><td>${escapeHtml(timeLabel(item.reportAt))}</td><td>${badge(item.status, item.status === 'ON_TIME' ? 'success' : item.status === 'OVERDUE' || item.status === 'LATE' ? 'danger' : 'warning')}</td></tr>`).join('')}</tbody></table>` : '<p style="color:var(--text-muted);">No completed meetings.</p>'}</div>
          <h4 style="margin:16px 0 8px;">Issue and escalation follow-ups</h4><div style="overflow:auto;max-height:320px;">${(data.followUp?.issueRows || []).length ? `<table class="data-table"><thead><tr><th>Reported</th><th>Issue</th><th>Student</th><th>Current level</th><th>Issue due</th><th>Escalation events · due · outcome</th><th>Resolved</th><th>Issue SLA</th></tr></thead><tbody>${data.followUp.issueRows.map(item => `<tr><td>${escapeHtml(timeLabel(item.createdAt))}</td><td>${escapeHtml(item.title)}${item.escalated ? ' · Escalated' : ''}</td><td>${escapeHtml(item.studentName)}</td><td>${escapeHtml(item.escalationLevel)}</td><td>${escapeHtml(timeLabel(item.dueAt))}</td><td>${(item.escalationEvents || []).map(entry => `${escapeHtml(timeLabel(entry.escalatedAt))} · ${escapeHtml(timeLabel(entry.dueAt))} · ${badge(entry.status, entry.status === 'ON_TIME' ? 'success' : entry.status === 'OVERDUE' || entry.status === 'LATE' ? 'danger' : 'warning')}${entry.estimated ? ' (estimated)' : ''}`).join('<br>') || '—'}</td><td>${escapeHtml(timeLabel(item.resolvedAt))}</td><td>${badge(item.status, item.status === 'ON_TIME' ? 'success' : item.status === 'OVERDUE' || item.status === 'LATE' ? 'danger' : 'warning')}</td></tr>`).join('')}</tbody></table>` : '<p style="color:var(--text-muted);">No issue records.</p>'}</div>
        </section>

        ${renderUserTable('Students', data.students || [], true)}
        ${renderUserTable('Mentors and faculty', data.mentors || [], false)}
        <section class="card" style="padding:18px;margin-bottom:16px;"><div style="display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px;"><div><h3 style="margin:0;">User-submitted web issues</h3><p style="margin:3px 0 0;color:var(--text-secondary);font-size:.82rem;">Change status as reports are triaged and resolved. Resolution time is included in the one-working-day report.</p></div><span class="badge badge-info">${Number(counts.webIssues || 0)} reports</span></div>${(data.webIssues || []).length ? `<div style="overflow:auto;max-height:460px;"><table class="data-table"><thead><tr><th>Reported</th><th>Issue</th><th>Reporter</th><th>Category / priority</th><th>Page</th><th>Status</th></tr></thead><tbody>${data.webIssues.map(issue => `<tr><td>${escapeHtml(timeLabel(issue.createdAt))}</td><td><strong>${escapeHtml(issue.title || 'Web issue')}</strong><div style="max-width:360px;white-space:pre-wrap;font-size:.75rem;color:var(--text-secondary);">${escapeHtml(issue.description || '')}</div></td><td>${escapeHtml(issue.reporterName || 'User')}<div style="font-size:.74rem;color:var(--text-muted);">${escapeHtml(issue.reporterRole || '')} ${escapeHtml(issue.reporterEmail || '')}</div></td><td>${escapeHtml(issue.category || 'General')}<br>${badge(issue.priority || 'Medium', issue.priority === 'Critical' || issue.priority === 'High' ? 'danger' : 'muted')}</td><td style="max-width:200px;word-break:break-word;">${escapeHtml(issue.pageUrl || '—')}</td><td><select class="form-select subadmin-web-status" data-id="${escapeHtml(issue.id)}"><option value="OPEN" ${issue.status === 'OPEN' ? 'selected' : ''}>Open</option><option value="IN_PROGRESS" ${issue.status === 'IN_PROGRESS' ? 'selected' : ''}>In progress</option><option value="RESOLVED" ${issue.status === 'RESOLVED' ? 'selected' : ''}>Resolved</option></select></td></tr>`).join('')}</tbody></table></div>` : '<p style="color:var(--text-muted);">No web issue reports.</p>'}</section>

        <section class="card" style="padding:18px;"><h3 style="margin:0 0 10px;">Recent system activity</h3><div style="overflow:auto;max-height:480px;">${(data.securityEvents || []).length ? `<table class="data-table"><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Event</th><th>Route</th><th>Code</th><th>Duration</th></tr></thead><tbody>${data.securityEvents.map(event => `<tr><td>${escapeHtml(timeLabel(event.createdAt))}</td><td>${escapeHtml(event.actorName || event.actorId || 'Unknown')}</td><td>${escapeHtml(event.actorRole || '—')}</td><td>${badge(event.eventType, event.eventType === 'suspicious_access' || Number(event.statusCode) >= 400 ? 'danger' : event.eventType === 'active_heartbeat' ? 'success' : 'muted')}</td><td>${escapeHtml(event.portalPage || event.route || '—')}</td><td>${escapeHtml(event.statusCode || '—')}</td><td>${Number(event.durationMs || 0)} ms</td></tr>`).join('')}</tbody></table>` : '<p style="color:var(--text-muted);">No audit events.</p>'}</div></section>
      </div>`;

    wireCreateForm(data);
    wireEditButtons(data);
    root.querySelector('#subadmin-refresh')?.addEventListener('click', refresh);
    root.querySelectorAll('.subadmin-web-status').forEach(select => select.addEventListener('change', async event => {
      const element = event.currentTarget;
      try { await api.put(`/subadmin/web-issues/${encodeURIComponent(element.dataset.id)}`, { status: element.value }); showToast('Web issue status updated.', 'success'); await refresh(); }
      catch (error) { showToast(error.message || 'Could not update web issue.', 'error'); await refresh(); }
    }));
  };

  function renderUserTable(title, users, isStudent) {
    const id = isStudent ? 'subadmin-students' : 'subadmin-mentors';
    return `<section class="card" style="padding:18px;margin-bottom:16px;"><div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;"><h3 style="margin:0;">${title} (${users.length})</h3><input class="form-input subadmin-user-search" data-table="${id}" placeholder="Search name, email, department…" style="max-width:300px;"></div><div style="overflow:auto;max-height:460px;"><table class="data-table" id="${id}"><thead><tr><th>Name / email</th><th>Role</th><th>Department</th>${isStudent ? '<th>Class / enrollment</th>' : '<th>Assigned students</th>'}<th>Action</th></tr></thead><tbody>${users.length ? users.map(item => `<tr><td><strong>${escapeHtml(item.name || '—')}</strong><div style="font-size:.74rem;color:var(--text-muted);">${escapeHtml(item.email || '')}</div></td><td>${badge(item.role || (isStudent ? 'STUDENT' : 'FACULTY'), 'accent')}</td><td>${escapeHtml(item.department || '—')}</td>${isStudent ? `<td>${escapeHtml(item.class || '—')}<div style="font-size:.74rem;color:var(--text-muted);">${escapeHtml(item.enrollmentNumber || '')}</div></td>` : `<td>${Number(item.assignedStudentCount || 0)}</td>`}<td><button class="btn btn-secondary btn-sm subadmin-edit-user" data-id="${escapeHtml(item.id)}" data-kind="${isStudent ? 'student' : 'faculty'}">Edit</button></td></tr>`).join('') : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:20px;">No ${isStudent ? 'students' : 'mentors or faculty'} found.</td></tr>`}</tbody></table></div></section>`;
  }

  function wireCreateForm(data) {
    const form = root.querySelector('#subadmin-create-user');
    const role = form.elements.role;
    const dept = form.elements.departmentId;
    const classSelect = form.elements.classId;
    const studentFields = root.querySelector('#subadmin-student-fields');
    const syncClasses = () => {
      const options = (data.classes || []).filter(item => item.departmentId === dept.value).map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.className || 'Class')}${item.course ? ` · ${escapeHtml(item.course)}` : ''}${item.year ? ` · ${escapeHtml(item.year)}` : ''}</option>`).join('');
      classSelect.innerHTML = `<option value="">Choose class…</option>${options}`;
    };
    const syncRole = () => {
      const student = role.value === 'STUDENT';
      studentFields.style.display = student ? 'contents' : 'none';
      ['classId', 'year', 'enrollmentNumber'].forEach(name => {
        form.elements[name].required = student;
        form.elements[name].disabled = !student;
      });
      form.elements.employeeId.disabled = student;
      form.elements.departmentId.required = true;
    };
    role.addEventListener('change', syncRole);
    dept.addEventListener('change', syncClasses);
    syncRole();
    syncClasses();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const payload = Object.fromEntries(new FormData(form));
      if (payload.year) payload.year = Number(payload.year);
      if (!payload.employeeId) delete payload.employeeId;
      try { await api.post('/subadmin/users', payload); showToast('Account created. No mentor allocation was made.', 'success'); await refresh(); }
      catch (error) { showToast(error.message || 'Could not create account.', 'error'); }
    });
  }

  function wireEditButtons(data) {
    const users = [...(data.students || []).map(item => ({ ...item, kind: 'student' })), ...(data.mentors || []).map(item => ({ ...item, kind: 'faculty' }))];
    root.querySelectorAll('.subadmin-edit-user').forEach(button => button.addEventListener('click', () => {
      const item = users.find(entry => entry.id === button.dataset.id);
      if (!item) return;
      const fields = item.kind === 'student'
        ? [['name', 'Name'], ['mobileNumber', 'Mobile number'], ['fatherContact', 'Parent contact'], ['rollNumber', 'Roll number']]
        : [['name', 'Name'], ['mobileNumber', 'Mobile number'], ['designation', 'Designation'], ['employeeId', 'Employee ID']];
      const host = document.getElementById('modal-root');
      host.innerHTML = `<div class="modal-backdrop" style="display:flex;z-index:10020;"><section class="modal card" role="dialog" aria-modal="true" style="width:min(100%,560px);padding:20px;"><h3 style="margin:0 0 12px;">Edit ${escapeHtml(item.name || 'account')}</h3><form id="subadmin-edit-form" style="display:grid;gap:10px;">${fields.map(([key, label]) => `<label class="form-group" style="margin:0;">${label}<input class="form-input" name="${key}" value="${escapeHtml(item[key] || '')}"></label>`).join('')}<p style="font-size:.76rem;color:var(--text-muted);margin:0;">Role, department, class, and mentor assignments can’t be changed here.</p><div style="display:flex;justify-content:flex-end;gap:8px;"><button class="btn btn-secondary" type="button" id="subadmin-edit-cancel">Cancel</button><button class="btn btn-primary" type="submit">Save changes</button></div></form></section></div>`;
      host.querySelector('#subadmin-edit-cancel').addEventListener('click', () => { host.innerHTML = ''; });
      host.querySelector('#subadmin-edit-form').addEventListener('submit', async event => {
        event.preventDefault();
        const payload = Object.fromEntries(new FormData(event.currentTarget));
        Object.keys(payload).forEach(key => { if (payload[key] === '') delete payload[key]; });
        try { await api.put(`/subadmin/users/${encodeURIComponent(item.id)}`, payload); host.innerHTML = ''; showToast('User profile updated.', 'success'); await refresh(); }
        catch (error) { showToast(error.message || 'Could not update profile.', 'error'); }
      });
    }));
    root.querySelectorAll('.subadmin-user-search').forEach(input => input.addEventListener('input', event => {
      const table = root.querySelector(`#${CSS.escape(event.currentTarget.dataset.table)} tbody`);
      const query = event.currentTarget.value.trim().toLowerCase();
      table?.querySelectorAll('tr').forEach(row => { row.hidden = !row.textContent.toLowerCase().includes(query); });
    }));
  }

  async function refresh() {
    try { renderDashboard(await api.get('/subadmin/dashboard')); }
    catch (error) { root.innerHTML = `<div class="empty-state card" style="padding:36px;"><h3 style="color:var(--danger);">Could not load the Sub Admin dashboard</h3><p>${escapeHtml(error.message || 'Please try again.')}</p><button class="btn btn-primary" id="subadmin-retry">Retry</button></div>`; root.querySelector('#subadmin-retry')?.addEventListener('click', refresh); }
  }
  await refresh();
}

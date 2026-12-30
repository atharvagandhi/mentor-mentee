import { getUserProfile } from '/js/auth.js';
import { createSidebar } from '/js/components/sidebar.js';
import { createHeader } from '/js/components/header.js';
import { showToast } from '/js/components/toast.js';
import { api } from '/js/api.js';
import { escapeHtml } from '/js/utils.js';

export async function render(container) {
  const user = getUserProfile();
  container.innerHTML = `<div class="dashboard-layout fade-in">${createSidebar(user.role, '/coordinator/dashboard')}<div class="main-content">${createHeader('Department Operations', user)}<div class="page-content"><div id="coordinator-content"><div style="display:flex;justify-content:center;padding:48px;"><div class="spinner"></div></div></div></div></div></div>`;
  const root = container.querySelector('#coordinator-content');

  async function load() {
    const data = await api.get('/coordinator/overview');
    const students = data.students || [];
    const mentors = data.mentors || [];
    const classes = data.classes || [];
    const courses = data.courses || [];
    const classOptions = classes.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.className)}${item.course ? ` · ${escapeHtml(item.course)}` : ''}${item.year ? ` · Year ${escapeHtml(item.year)}` : ''}</option>`).join('');
    const courseOptions = courses.map(item => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.name)} · ${escapeHtml(item.durationYears)} years</option>`).join('');
    const mentorOptions = mentors.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name || item.email || 'Mentor')} · ${Number(item.assignedStudentCount || 0)}/${Number(item.maxStudents || 20)}</option>`).join('');
    root.innerHTML = `
      <div class="dashboard-container" style="max-width:1240px;">
        <div class="card" style="padding:20px;margin-bottom:18px;border-left:4px solid var(--primary);"><h3 style="margin:0 0 4px;">${escapeHtml(data.department?.name || user.department || 'Department')} coordination</h3><p style="margin:0;color:var(--text-secondary);font-size:.86rem;">Create department classes, onboard students and mentors, and allocate students to mentors. All actions are limited to this department.</p></div>
        <div class="stats-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-bottom:18px;">
          <div class="stat-card"><div class="stat-label">Students</div><div class="stat-value">${students.length}</div></div>
          <div class="stat-card"><div class="stat-label">Mentors / Faculty</div><div class="stat-value">${mentors.length}</div></div>
          <div class="stat-card"><div class="stat-label">Classes</div><div class="stat-value">${classes.length}</div></div>
          <div class="stat-card"><div class="stat-label">Unassigned students</div><div class="stat-value">${students.filter(item => !item.mentorId).length}</div></div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;margin-bottom:18px;">
          <section class="card" style="padding:20px;"><h3 style="margin:0 0 12px;">Add a class</h3><form id="coordinator-class-form" style="display:grid;gap:10px;"><label class="form-group" style="margin:0;">Class name<input class="form-input" name="className" required placeholder="e.g. SY CSE A"></label><label class="form-group" style="margin:0;">Course / program<select class="form-select" name="course" required><option value="">Choose configured course…</option>${courseOptions}</select></label><label class="form-group" style="margin:0;">Year<input class="form-input" name="year" required placeholder="e.g. 2"></label><button class="btn btn-primary" type="submit" ${courses.length ? '' : 'disabled'}>Create class</button>${courses.length ? '' : '<p style="margin:0;color:var(--text-muted);font-size:.8rem;">Ask Admin to add course durations in Academic Settings first.</p>'}</form></section>
          <section class="card" style="padding:20px;"><h3 style="margin:0 0 12px;">Add a student or mentor</h3><form id="coordinator-user-form" style="display:grid;gap:10px;"><label class="form-group" style="margin:0;">Account type<select class="form-select" name="role"><option value="STUDENT">Student</option><option value="MENTOR">Mentor</option><option value="FACULTY">Faculty</option></select></label><label class="form-group" style="margin:0;">Full name<input class="form-input" name="name" required></label><label class="form-group" style="margin:0;">Email<input class="form-input" name="email" type="email" required></label><label class="form-group" style="margin:0;">Temporary password<input class="form-input" name="password" type="password" minlength="6" required></label><div id="coordinator-student-fields" style="display:grid;gap:10px;"><label class="form-group" style="margin:0;">Class<select class="form-select" name="classId" required><option value="">Choose class…</option>${classOptions}</select></label><label class="form-group" style="margin:0;">Year<input class="form-input" name="year" type="number" min="1" max="12" required></label><label class="form-group" style="margin:0;">Enrollment number<input class="form-input" name="enrollmentNumber" required></label></div><div id="coordinator-staff-fields" style="display:none;gap:10px;"><label class="form-group" style="margin:0;">Employee ID<input class="form-input" name="employeeId"></label><label class="form-group" style="margin:0;">Mentor capacity<input class="form-input" name="maxStudents" type="number" min="1" max="200" value="20"></label></div><button class="btn btn-primary" type="submit">Create account</button></form></section>
        </div>
        <section class="card" style="padding:20px;margin-bottom:18px;"><div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px;"><div><h3 style="margin:0;">Student mentor allocation</h3><p style="margin:4px 0 0;color:var(--text-secondary);font-size:.82rem;">Assign, reassign, or clear department student allocations. Mentor capacity and department membership are checked.</p></div><button class="btn btn-secondary" id="coordinator-auto-allocate" type="button">Auto-allocate unassigned</button></div>${students.length ? `<div style="overflow:auto;"><table class="data-table"><thead><tr><th>Student</th><th>Class</th><th>Current mentor</th><th>Assign mentor</th></tr></thead><tbody>${students.map(student => { const current = mentors.find(item => item.id === student.mentorId); return `<tr><td><strong>${escapeHtml(student.name || 'Student')}</strong><div style="font-size:.74rem;color:var(--text-muted);">${escapeHtml(student.enrollmentNumber || student.email || '')}</div></td><td>${escapeHtml(student.class || '—')}</td><td>${escapeHtml(current?.name || 'Unassigned')}</td><td><form class="coordinator-allocate-form" data-student-id="${escapeHtml(student.id)}" style="display:flex;gap:8px;min-width:250px;"><select class="form-select" name="mentorId"><option value="" ${student.mentorId ? '' : 'selected'}>Unassigned</option>${mentors.map(item => `<option value="${escapeHtml(item.id)}" ${student.mentorId === item.id ? 'selected' : ''}>${escapeHtml(item.name || item.email || 'Mentor')} · ${Number(item.assignedStudentCount || 0)}/${Number(item.maxStudents || 20)}</option>`).join('')}</select><button class="btn btn-primary btn-sm" type="submit">Save</button></form></td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty-state" style="padding:28px;"><h3>No students in this department yet</h3></div>'}</section>
        <section class="card" style="padding:20px;"><h3 style="margin:0 0 12px;">Department classes</h3>${classes.length ? `<div style="overflow:auto;"><table class="data-table"><thead><tr><th>Class</th><th>Course</th><th>Year</th><th>Students</th></tr></thead><tbody>${classes.map(item => `<tr><td>${escapeHtml(item.className || '—')}</td><td>${escapeHtml(item.course || '—')}</td><td>${escapeHtml(item.year || '—')}</td><td>${students.filter(student => student.classId === item.id).length}</td></tr>`).join('')}</tbody></table></div>` : '<p style="color:var(--text-muted);">No classes have been added yet.</p>'}</section>
      </div>`;

    const userForm = root.querySelector('#coordinator-user-form');
    const roleSelect = userForm.elements.role;
    const syncRoleFields = () => {
      const isStudent = roleSelect.value === 'STUDENT';
      root.querySelector('#coordinator-student-fields').style.display = isStudent ? 'grid' : 'none';
      root.querySelector('#coordinator-staff-fields').style.display = isStudent ? 'none' : 'grid';
      ['classId', 'year', 'enrollmentNumber'].forEach(name => { userForm.elements[name].required = isStudent; });
    };
    roleSelect.addEventListener('change', syncRoleFields);
    syncRoleFields();
    root.querySelector('#coordinator-class-form').addEventListener('submit', async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const payload = Object.fromEntries(new FormData(form));
      try { await api.post('/coordinator/classes', payload); showToast('Class created.', 'success'); await load(); }
      catch (error) { showToast(error.message || 'Could not create class.', 'error'); }
    });
    userForm.addEventListener('submit', async event => {
      event.preventDefault();
      const payload = Object.fromEntries(new FormData(userForm));
      if (payload.role === 'STUDENT') payload.year = payload.year ? Number(payload.year) : null;
      else { delete payload.classId; delete payload.year; delete payload.enrollmentNumber; }
      payload.maxStudents = Number(payload.maxStudents || 20);
      try { await api.post('/coordinator/users', payload); showToast('Account created in your department.', 'success'); await load(); }
      catch (error) { showToast(error.message || 'Could not create account.', 'error'); }
    });
    root.querySelectorAll('.coordinator-allocate-form').forEach(form => form.addEventListener('submit', async event => {
      event.preventDefault();
      try {
        const mentorId = form.elements.mentorId.value;
        if (mentorId) await api.post('/coordinator/allocate', { studentId: form.dataset.studentId, mentorId });
        else await api.post('/coordinator/unassign', { studentId: form.dataset.studentId });
        showToast(mentorId ? 'Mentor allocation saved.' : 'Student allocation cleared.', 'success');
        await load();
      }
      catch (error) { showToast(error.message || 'Could not allocate mentor.', 'error'); }
    }));
    root.querySelector('#coordinator-auto-allocate').addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try { const result = await api.post('/coordinator/auto-allocate', {}); showToast(`${result.allocated || 0} student(s) allocated; ${result.unassigned || 0} remain unassigned.`, 'success'); await load(); }
      catch (error) { showToast(error.message || 'Automatic allocation failed.', 'error'); }
      finally { button.disabled = false; }
    });
  }

  try { await load(); }
  catch (error) { root.innerHTML = `<div class="empty-state card" style="padding:36px;"><h3 style="color:var(--danger);">Could not load department operations</h3><p>${escapeHtml(error.message || 'Please try again.')}</p></div>`; }
}

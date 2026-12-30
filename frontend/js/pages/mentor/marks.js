import { getUserProfile } from '/js/auth.js';
import { createSidebar } from '/js/components/sidebar.js';
import { createHeader } from '/js/components/header.js';
import { showToast } from '/js/components/toast.js';
import { StudentService } from '/js/services.js';
import { AcademicConfigService, semesterCountForCourse, semesterNumber, yearLabel } from '/js/services/academic-service.js';
import { parseImportFile } from '/js/excel-import.js';
import { api } from '/js/api.js';
import { escapeHtml } from '/js/utils.js';

const aliases = {
  enrollmentNumber: ['enrollmentnumber', 'enrollmentno', 'enrollment', 'rollno', 'rollnumber', 'studentid'],
  semester: ['semester', 'sem', 'term'],
  sgpa: ['sgpa', 'semestergradepointaverage'],
  cgpa: ['cgpa', 'cumulativegpa'],
  backlogs: ['backlogs', 'backlog', 'kt', 'kts'],
  examName: ['examname', 'exam', 'resulttype'],
  academicYear: ['academicyear', 'session'],
  subject: ['subject', 'subjectname', 'coursecode'],
  marks: ['marks', 'score', 'marksobtained'],
  grade: ['grade', 'lettergrade']
};
const keyOf = value => {
  const key = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return Object.entries(aliases).find(([, values]) => values.includes(key))?.[0] || key;
};

function downloadTemplate(config, courseName, semester) {
  const course = (config.courses || []).find(item => item.name === courseName);
  const subjects = course?.semesterSubjects?.[String(semester)] || [];
  const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const headers = ['enrollmentNumber', 'semester', 'examName', 'academicYear', ...(subjects.length ? subjects : ['subject', 'marks', 'grade']), 'sgpa', 'cgpa', 'backlogs'];
  const sample = ['STU001', `Semester ${semester || 1}`, 'End Semester', config.activeAcademicYear || '2026-27', ...(subjects.length ? subjects.map((_, index) => index === 0 ? '82' : '') : ['Mathematics', '82', 'A']), '8.2', '8.2', '0'];
  const csv = `${headers.map(quote).join(',')}\n${sample.map(quote).join(',')}\n`;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = `${String(courseName || 'semester').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-semester-${semester || 1}-mentor-marks-template.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

export async function render(container) {
  if (!container) throw new Error('The marks page could not find its content container. Please reload and try again.');
  const user = getUserProfile();
  const [students, config] = await Promise.all([
    StudentService.getByMentor(user.id, true).catch(() => []),
    AcademicConfigService.get().catch(() => ({ activeAcademicYear: '' }))
  ]);
  const activeStudents = students.filter(student => !['PENDING', 'REJECTED', 'DISABLED', 'SUSPENDED'].includes(String(student.status || '').toUpperCase()) && student.isApproved !== false);
  const studentByEnrollment = new Map(activeStudents.map(student => [String(student.enrollmentNumberNormalized || student.enrollmentNumber || '').trim().toLowerCase(), student]));
  const studentOptions = activeStudents.map(student => `<option value="${escapeHtml(student.id)}">${escapeHtml(student.name || 'Student')} · ${escapeHtml(student.enrollmentNumber || '')}</option>`).join('');
  const courseOptions = (config.courses || []).map(course => `<option value="${escapeHtml(course.name)}">${escapeHtml(course.name)}</option>`).join('');
  let rows = [];

  container.innerHTML = `
    <div class="dashboard-layout fade-in">
      ${createSidebar(user.role, '/mentor/marks')}
      <div class="main-content">
        ${createHeader('Submit Marks', user)}
        <div class="page-content"><div class="dashboard-container" style="max-width:1080px;">
          <div class="card" style="padding:20px;margin-bottom:16px;border-left:4px solid var(--primary);">
            <h3 style="margin:0 0 5px;">Mentor mark submissions</h3>
            <p style="margin:0;color:var(--text-secondary);font-size:.86rem;">Submit marks for students assigned to you. Submissions are saved as drafts and become official only after Admin or Exam Section review and publication.</p>
          </div>
          <div class="card" style="padding:22px;margin-bottom:18px;">
            <h3 style="margin:0 0 4px;">Enter one student result</h3>
            <p style="margin:0 0 14px;color:var(--text-secondary);font-size:.82rem;">Enter a subject mark, or use SGPA, CGPA, or backlogs for a summary result.</p>
            <form id="mentor-single-result" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;align-items:end;">
              <div class="form-group" style="margin:0;grid-column:span 2;"><label class="form-label" for="mentor-result-student">Assigned student</label><select class="form-select" id="mentor-result-student" required><option value="">Select student…</option>${studentOptions}</select></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="mentor-result-semester">Semester (6 months)</label><select class="form-select" id="mentor-result-semester" required disabled><option value="">Select student first…</option></select></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="mentor-result-exam">Exam / result label</label><input class="form-input" id="mentor-result-exam" placeholder="End Semester" required></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="mentor-result-year">Academic year</label><input class="form-input" id="mentor-result-year" value="${escapeHtml(config.activeAcademicYear || '')}" placeholder="2026-27" required></div>
              <div style="grid-column:1/-1;"><label class="form-label">Subject marks</label><div id="mentor-subject-rows" style="display:grid;gap:8px;"><div class="mentor-subject-row" style="display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:8px;"><input class="form-input mentor-subject-name" aria-label="Subject name" placeholder="Mathematics"><input class="form-input mentor-subject-marks" type="number" min="0" max="100" step="0.01" aria-label="Marks" placeholder="Marks"><input class="form-input mentor-subject-grade" aria-label="Grade" placeholder="Grade"><button class="btn btn-secondary remove-mentor-subject" type="button" aria-label="Remove subject" disabled>×</button></div></div><button class="btn btn-secondary btn-sm" id="mentor-add-subject" type="button" style="margin-top:8px;">Add another subject</button></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="mentor-result-sgpa">SGPA (optional)</label><input class="form-input" id="mentor-result-sgpa" type="number" min="0" max="10" step="0.01"></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="mentor-result-cgpa">CGPA (optional)</label><input class="form-input" id="mentor-result-cgpa" type="number" min="0" max="10" step="0.01"></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="mentor-result-backlogs">Backlogs (optional)</label><input class="form-input" id="mentor-result-backlogs" type="number" min="0" step="1"></div>
              <div style="grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;"><button class="btn btn-secondary" type="submit" ${activeStudents.length ? '' : 'disabled'}>Save result draft</button><button class="btn btn-primary" id="mentor-publish-single" type="button" ${activeStudents.length ? '' : 'disabled'}>Publish result for mentee</button></div>
            </form>
          </div>
          <div class="card" style="padding:22px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:10px;"><div><h3 style="margin:0;">Import marks from CSV / Excel</h3><p style="margin:4px 0 0;color:var(--text-secondary);font-size:.82rem;">Choose a semester template to get one marks column per Admin-configured exam register subject.</p></div></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;"><select class="form-select" id="mentor-template-course" style="max-width:260px;"><option value="">Choose course…</option>${courseOptions}</select><select class="form-select" id="mentor-template-semester" style="max-width:180px;" disabled><option value="">Choose semester…</option></select><button type="button" class="btn btn-secondary btn-sm" id="mentor-marks-template" disabled>Download semester template</button></div>
            <p style="font-size:.75rem;color:var(--text-muted);margin:0 0 10px;">Each row is one student result with one column per subject. You can also use the long format columns subject, marks, and grade. All rows are checked against your assigned roster.</p>
            <input type="file" id="mentor-marks-file" class="form-input" accept=".csv,.xlsx,.xls" aria-label="Choose marks file" style="max-width:480px;">
            <div id="mentor-marks-preview" style="margin-top:14px;"></div>
            <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:12px;"><button id="mentor-submit-marks" class="btn btn-secondary" type="button" disabled>Submit ready drafts</button><button id="mentor-publish-marks" class="btn btn-primary" type="button" disabled>Publish ready marks</button></div>
          </div>
        </div></div>
      </div>
    </div>`;

  const templateCourse = container.querySelector('#mentor-template-course');
  const templateSemester = container.querySelector('#mentor-template-semester');
  const templateButton = container.querySelector('#mentor-marks-template');
  templateCourse?.addEventListener('change', () => {
    const course = (config.courses || []).find(item => item.name === templateCourse.value);
    const count = Number(course?.durationYears || 0) * 2;
    if (templateSemester) {
      templateSemester.innerHTML = count ? Array.from({ length: count }, (_, index) => `<option value="${index + 1}">Semester ${index + 1} · 6 months</option>`).join('') : '<option value="">No semester configured</option>';
      templateSemester.disabled = !count;
    }
    if (templateButton) templateButton.disabled = !count;
  });
  templateButton?.addEventListener('click', () => downloadTemplate(config, templateCourse.value, templateSemester.value));

  const studentSelect = container.querySelector('#mentor-result-student');
  const semesterSelect = container.querySelector('#mentor-result-semester');
  const subjectRows = container.querySelector('#mentor-subject-rows');
  const addSubjectButton = container.querySelector('#mentor-add-subject');
  const renderSubjects = () => {
    if (!subjectRows || !studentSelect || !semesterSelect) return;
    const student = activeStudents.find(item => item.id === studentSelect.value);
    const course = (config.courses || []).find(item => String(item.name || '').trim().toLowerCase() === String(student?.course || student?.program || '').trim().toLowerCase());
    const registered = course?.semesterSubjects?.[String(semesterSelect.value)] || [];
    if (registered.length) {
      subjectRows.innerHTML = registered.map(subject => `<div class="mentor-subject-row" style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:8px;"><input class="form-input mentor-subject-name" value="${escapeHtml(subject)}" aria-label="Registered subject" readonly><input class="form-input mentor-subject-marks" type="number" min="0" max="100" step="0.01" aria-label="${escapeHtml(subject)} marks" placeholder="Marks"><input class="form-input mentor-subject-grade" aria-label="${escapeHtml(subject)} grade" placeholder="Grade"></div>`).join('');
      if (addSubjectButton) addSubjectButton.hidden = true;
    } else {
      subjectRows.innerHTML = '<div class="mentor-subject-row" style="display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:8px;"><input class="form-input mentor-subject-name" aria-label="Subject name" placeholder="Subject"><input class="form-input mentor-subject-marks" type="number" min="0" max="100" step="0.01" aria-label="Marks" placeholder="Marks"><input class="form-input mentor-subject-grade" aria-label="Grade" placeholder="Grade"><button class="btn btn-secondary remove-mentor-subject" type="button" aria-label="Remove subject" disabled>×</button></div>';
      if (addSubjectButton) addSubjectButton.hidden = false;
    }
  };
  studentSelect?.addEventListener('change', () => {
    const student = activeStudents.find(item => item.id === studentSelect.value);
    const count = semesterCountForCourse(student, config.courses || []);
    if (semesterSelect) {
      semesterSelect.innerHTML = count ? Array.from({ length: count }, (_, index) => `<option value="${index + 1}">Semester ${index + 1} · 6 months</option>`).join('') : '<option value="">No semesters configured</option>';
      semesterSelect.disabled = !count;
    }
    renderSubjects();
  });
  semesterSelect?.addEventListener('change', renderSubjects);
  const collectManualPayload = () => {
    const form = container.querySelector('#mentor-single-result');
    const subjects = [...form.querySelectorAll('.mentor-subject-row')].map(row => {
      const name = row.querySelector('.mentor-subject-name').value.trim();
      const marksText = row.querySelector('.mentor-subject-marks').value;
      const grade = row.querySelector('.mentor-subject-grade').value.trim();
      return { name, marks: marksText === '' ? null : Number(marksText), grade };
    }).filter(subject => subject.name || subject.marks !== null || subject.grade);
    const sgpa = container.querySelector('#mentor-result-sgpa').value;
    const cgpa = container.querySelector('#mentor-result-cgpa').value;
    const backlogs = container.querySelector('#mentor-result-backlogs').value;
    return {
      studentId: container.querySelector('#mentor-result-student').value,
      semester: container.querySelector('#mentor-result-semester').value.trim(),
      examName: container.querySelector('#mentor-result-exam').value.trim(),
      academicYear: container.querySelector('#mentor-result-year').value.trim(),
      sgpa, cgpa, backlogs, subjects
    };
  };
  container.querySelector('#mentor-single-result')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const payload = collectManualPayload();
    if (!payload.subjects.some(subject => subject.marks !== null || subject.grade) && payload.sgpa === '' && payload.cgpa === '' && payload.backlogs === '') return showToast('Enter subject marks or a result metric.', 'warning');
    button.disabled = true;
    try {
      await api.post('/admissions/results/drafts', payload);
      showToast('Result draft submitted for review.', 'success');
      form.reset();
      if (semesterSelect) {
        semesterSelect.innerHTML = '<option value="">Select student first…</option>';
        semesterSelect.disabled = true;
      }
      renderSubjects();
      container.querySelector('#mentor-result-year').value = config.activeAcademicYear || '';
    } catch (error) {
      showToast(error.message || 'Could not submit result draft.', 'error');
    } finally {
      button.disabled = false;
    }
  });
  container.querySelector('#mentor-publish-single')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    const payload = collectManualPayload();
    if (!payload.studentId) return showToast('Select an assigned mentee.', 'warning');
    if (!payload.subjects.some(subject => subject.marks !== null || subject.grade) && payload.sgpa === '' && payload.cgpa === '' && payload.backlogs === '') return showToast('Enter subject marks or a result metric.', 'warning');
    button.disabled = true;
    try {
      await api.post('/admissions/results', payload);
      showToast('Marks published to the mentee’s academic record.', 'success');
      const form = container.querySelector('#mentor-single-result');
      form.reset();
      if (semesterSelect) {
        semesterSelect.innerHTML = '<option value="">Select student first…</option>';
        semesterSelect.disabled = true;
      }
      renderSubjects();
      container.querySelector('#mentor-result-year').value = config.activeAcademicYear || '';
    } catch (error) {
      showToast(error.message || 'Could not publish marks.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  container.querySelector('#mentor-add-subject')?.addEventListener('click', () => {
    const rows = container.querySelector('#mentor-subject-rows');
    rows.insertAdjacentHTML('beforeend', '<div class="mentor-subject-row" style="display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:8px;"><input class="form-input mentor-subject-name" aria-label="Subject name" placeholder="Subject"><input class="form-input mentor-subject-marks" type="number" min="0" max="100" step="0.01" aria-label="Marks" placeholder="Marks"><input class="form-input mentor-subject-grade" aria-label="Grade" placeholder="Grade"><button class="btn btn-secondary remove-mentor-subject" type="button" aria-label="Remove subject">×</button></div>');
    rows.querySelectorAll('.remove-mentor-subject').forEach(button => { button.disabled = rows.children.length === 1; });
  });
  container.querySelector('#mentor-subject-rows')?.addEventListener('click', event => {
    const button = event.target.closest('.remove-mentor-subject');
    if (!button || button.disabled) return;
    button.closest('.mentor-subject-row').remove();
    const rows = container.querySelector('#mentor-subject-rows');
    rows.querySelector('.remove-mentor-subject').disabled = rows.children.length === 1;
  });

  const fileInput = container.querySelector('#mentor-marks-file');
  const preview = container.querySelector('#mentor-marks-preview');
  const submitButton = container.querySelector('#mentor-submit-marks');
  const publishButton = container.querySelector('#mentor-publish-marks');
  fileInput?.addEventListener('change', async () => {
    rows = [];
    submitButton.disabled = true;
    publishButton.disabled = true;
    if (!fileInput.files?.[0]) return;
    try {
      const matrix = await parseImportFile(fileInput.files[0]);
      if (!matrix || matrix.length < 2) throw new Error('The file has no result rows.');
      const headers = matrix[0].map(keyOf);
      const subjectColumns = matrix[0].map((header, index) => ({ name: String(header || '').trim(), key: keyOf(header), index }))
        .filter(column => column.name && !Object.hasOwn(aliases, column.key));
      const grouped = new Map();
      matrix.slice(1).forEach(cells => {
        const row = {};
        headers.forEach((header, index) => { row[header] = String(cells[index] ?? '').trim(); });
        if (!row.enrollmentNumber || !row.semester) return;
        const key = [row.enrollmentNumber.toLowerCase(), row.semester.toLowerCase(), row.examName || '', row.academicYear || ''].join('|');
        const group = grouped.get(key) || { ...row, subjects: [] };
        if (row.subject || (row.marks !== undefined && row.marks !== '') || row.grade) group.subjects.push({ name: row.subject || '', marks: row.marks === '' || row.marks === undefined ? null : Number(row.marks), grade: row.grade || '' });
        subjectColumns.forEach(column => {
          const value = String(cells[column.index] ?? '').trim();
          if (value !== '') group.subjects.push({ name: column.name, marks: Number(value), grade: '' });
        });
        ['sgpa', 'cgpa', 'backlogs'].forEach(field => { if (row[field] !== '') group[field] = row[field]; });
        grouped.set(key, group);
      });
      rows = [...grouped.values()].map(row => {
        const student = studentByEnrollment.get(row.enrollmentNumber.toLowerCase());
        let error = '';
        const sem = semesterNumber(row.semester);
        const semLimit = student ? semesterCountForCourse(student, config.courses || []) : 0;
        const course = student && (config.courses || []).find(item => String(item.name || '').trim().toLowerCase() === String(student.course || student.program || '').trim().toLowerCase());
        const registeredSubjects = course?.semesterSubjects?.[String(sem)] || [];
        if (!student) error = 'Not assigned to you / enrollment not found';
        else if (!sem) error = 'Invalid semester';
        else if (!semLimit) error = 'Course duration not configured';
        else if (sem > semLimit) error = `Course limit is semester ${semLimit}`;
        else if (registeredSubjects.length && row.subjects.some(subject => !registeredSubjects.some(name => name.trim().toLowerCase() === String(subject.name || '').trim().toLowerCase()))) error = 'Subject columns do not match the Admin exam register';
        else if (!row.examName && !container.querySelector('#mentor-result-exam')?.value.trim()) error = 'Exam label required';
        else if (!row.academicYear && !config.activeAcademicYear) error = 'Academic year required';
        else if (!row.subjects.some(subject => subject.marks !== null && subject.marks !== undefined || subject.grade) && ![row.sgpa, row.cgpa, row.backlogs].some(value => value !== '' && value !== undefined)) error = 'No result data';
        else if (row.subjects.some(subject => subject.marks !== null && (!Number.isFinite(subject.marks) || subject.marks < 0 || subject.marks > 100))) error = 'Marks must be 0–100';
        else if (row.sgpa && (!Number.isFinite(Number(row.sgpa)) || Number(row.sgpa) > 10 || Number(row.sgpa) < 0)) error = 'SGPA must be 0–10';
        else if (row.cgpa && (!Number.isFinite(Number(row.cgpa)) || Number(row.cgpa) > 10 || Number(row.cgpa) < 0)) error = 'CGPA must be 0–10';
        else if (row.backlogs && (!Number.isInteger(Number(row.backlogs)) || Number(row.backlogs) < 0)) error = 'Backlogs must be whole number';
        return { ...row, student, error };
      });
      const ready = rows.filter(row => !row.error).length;
      if (preview) preview.innerHTML = `<p style="font-weight:700;margin:0 0 8px;">${ready} ready · ${rows.length - ready} need correction</p><div style="overflow:auto;max-height:340px;"><table class="data-table"><thead><tr><th>Student / Enrollment</th><th>Class</th><th>Exam</th><th>Semester</th><th>Subjects</th><th>Status</th></tr></thead><tbody>${rows.map(row => `<tr><td>${escapeHtml(row.student?.name || row.enrollmentNumber)}<div style="font-size:.72rem;color:var(--text-muted);">${escapeHtml(row.enrollmentNumber)}</div></td><td>${escapeHtml(row.student?.className || row.student?.class || '—')} · ${escapeHtml(row.student?.course || row.student?.program || '—')} · ${escapeHtml(yearLabel(row.student?.year, row.student?.durationYears) || 'Year —')}</td><td>${escapeHtml(row.examName || '—')}<div style="font-size:.72rem;color:var(--text-muted);">${escapeHtml(row.academicYear || config.activeAcademicYear || 'Year required')}</div></td><td>${escapeHtml(row.semester)}</td><td>${row.subjects.map(subject => `${escapeHtml(subject.name || 'Subject')}: ${subject.marks ?? '—'} ${escapeHtml(subject.grade)}`).join('<br>') || `SGPA ${escapeHtml(row.sgpa || '—')}`}</td><td><span class="badge ${row.error ? 'badge-warning' : 'badge-success'}">${escapeHtml(row.error || 'Ready')}</span></td></tr>`).join('')}</tbody></table></div>`;
      submitButton.disabled = ready === 0;
      publishButton.disabled = ready === 0;
    } catch (error) {
      if (preview) preview.innerHTML = `<p style="color:var(--danger);">${escapeHtml(error.message || 'Could not read file.')}</p>`;
      showToast(error.message || 'Could not read marks file.', 'error');
    }
  });

  submitButton?.addEventListener('click', async () => {
    const ready = rows.filter(row => !row.error);
    if (!ready.length) return;
    submitButton.disabled = true;
    publishButton.disabled = true;
    let saved = 0;
    for (const row of ready) {
      try {
        await api.post('/admissions/results/drafts', {
          studentId: row.student.id,
          semester: row.semester,
          examName: row.examName || container.querySelector('#mentor-result-exam').value.trim(),
          academicYear: row.academicYear || config.activeAcademicYear,
          sgpa: row.sgpa, cgpa: row.cgpa, backlogs: row.backlogs, subjects: row.subjects
        });
        row.error = 'Submitted for review';
        saved++;
      } catch (error) {
        row.error = error.message || 'Submission failed';
      }
    }
    preview.querySelectorAll('tbody tr').forEach((tr, index) => {
      const row = rows[index];
      const status = tr.querySelector('td:last-child .badge');
      if (status && row) {
        status.textContent = row.error || 'Ready';
        status.className = `badge ${row.error === 'Submitted for review' ? 'badge-info' : row.error ? 'badge-warning' : 'badge-success'}`;
      }
    });
    showToast(`${saved} result draft(s) sent for review.`, saved ? 'success' : 'error');
    submitButton.disabled = true;
  });

  publishButton?.addEventListener('click', async () => {
    const ready = rows.filter(row => !row.error);
    if (!ready.length) return;
    publishButton.disabled = true;
    submitButton.disabled = true;
    let published = 0;
    for (const row of ready) {
      try {
        await api.post('/admissions/results', {
          studentId: row.student.id,
          semester: row.semester,
          examName: row.examName || container.querySelector('#mentor-result-exam').value.trim(),
          academicYear: row.academicYear || config.activeAcademicYear,
          sgpa: row.sgpa, cgpa: row.cgpa, backlogs: row.backlogs, subjects: row.subjects
        });
        row.error = 'Published';
        published++;
      } catch (error) {
        row.error = error.message || 'Publish failed';
      }
    }
    preview.querySelectorAll('tbody tr').forEach((tr, index) => {
      const row = rows[index];
      const status = tr.querySelector('td:last-child .badge');
      if (status && row) {
        status.textContent = row.error || 'Ready';
        status.className = `badge ${row.error === 'Published' ? 'badge-success' : row.error ? 'badge-warning' : 'badge-success'}`;
      }
    });
    showToast(`${published} result(s) published${ready.length > published ? `, ${ready.length - published} failed` : ''}.`, published ? 'success' : 'error');
    publishButton.disabled = true;
    submitButton.disabled = true;
  });
}

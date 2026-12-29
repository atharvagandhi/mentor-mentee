import { getUserProfile } from '/js/auth.js';
import { createSidebar } from '/js/components/sidebar.js';
import { createHeader } from '/js/components/header.js';
import { showToast } from '/js/components/toast.js';
import { showModal } from '/js/components/modal.js';
import { StudentService } from '/js/services.js';
import { api } from '/js/api.js';
import { AcademicConfigService, ResultService, semesterCountForCourse, semesterNumber, yearLabel } from '/js/services/academic-service.js';
import { parseImportFile } from '/js/excel-import.js';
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
  return Object.entries(aliases).find(([, options]) => options.includes(key))?.[0] || key;
};

function resultTimestamp(value) {
  if (value?.toDate) return value.toDate().getTime();
  if (Number.isFinite(value?.seconds)) return value.seconds * 1000;
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function resultAcademicYear(result) {
  const match = String(result?.academicYear || '').match(/(?:19|20)\d{2}/);
  if (match) return Number(match[0]);
  const timestamp = resultTimestamp(result?.updatedAt);
  return timestamp ? new Date(timestamp).getFullYear() : 0;
}

function summarizeResults(results, students) {
  const activeStudents = students.filter(student => !['PENDING', 'REJECTED', 'DISABLED', 'SUSPENDED'].includes(String(student.status || '').toUpperCase()) && student.isApproved !== false);
  const studentById = new Map(activeStudents.map(student => [student.id, student]));
  const latestByStudent = new Map();
  results.forEach(result => {
    if (!studentById.has(result.studentId)) return;
    const current = latestByStudent.get(result.studentId);
    const semester = Number(result.semesterNumber) || 0;
    const currentSemester = Number(current?.semesterNumber) || 0;
    const year = resultAcademicYear(result);
    const currentYear = resultAcademicYear(current);
    if (!current || year > currentYear || (year === currentYear && semester > currentSemester) || (year === currentYear && semester === currentSemester && resultTimestamp(result.updatedAt) > resultTimestamp(current.updatedAt))) {
      latestByStudent.set(result.studentId, result);
    }
  });
  const learners = [...latestByStudent.values()].map(result => {
    const marks = (Array.isArray(result.subjects) ? result.subjects : [])
      .map(subject => subject?.marks === null || subject?.marks === undefined || subject?.marks === '' ? null : Number(subject.marks))
      .filter(mark => Number.isFinite(mark) && mark >= 0 && mark <= 100);
    const average = marks.length ? marks.reduce((sum, mark) => sum + mark, 0) / marks.length : null;
    const band = average === null ? 'NOT_ASSESSED' : average < 50 ? 'SLOW' : average < 75 ? 'MEDIUM' : 'ADVANCED';
    return { result, student: studentById.get(result.studentId), average, band };
  });
  const assessed = learners.filter(item => item.average !== null);
  const averages = assessed.map(item => item.average);
  const bands = { SLOW: 0, MEDIUM: 0, ADVANCED: 0, NOT_ASSESSED: 0 };
  learners.forEach(item => { bands[item.band]++; });
  const cohorts = new Map();
  learners.forEach(item => {
    const course = String(item.student.course || item.student.program || 'Course not set');
    const semester = Number(item.result.semesterNumber) || item.result.semester || '—';
    const key = `${course.toLowerCase()}|${semester}`;
    const cohort = cohorts.get(key) || { course, semester: String(item.result.semester || `Semester ${semester}`), students: 0, assessed: 0, marksTotal: 0, slow: 0, medium: 0, advanced: 0 };
    cohort.students++;
    if (item.average !== null) { cohort.assessed++; cohort.marksTotal += item.average; }
    if (item.band === 'SLOW') cohort.slow++;
    if (item.band === 'MEDIUM') cohort.medium++;
    if (item.band === 'ADVANCED') cohort.advanced++;
    cohorts.set(key, cohort);
  });
  return {
    activeStudentCount: activeStudents.length,
    recordCount: results.filter(result => studentById.has(result.studentId)).length,
    latestLearnerCount: learners.length,
    assessedCount: assessed.length,
    averageMarks: averages.length ? averages.reduce((sum, value) => sum + value, 0) / averages.length : null,
    bands,
    cohorts: [...cohorts.values()].map(cohort => ({ ...cohort, averageMarks: cohort.assessed ? cohort.marksTotal / cohort.assessed : null }))
      .sort((a, b) => (b.students - a.students) || a.course.localeCompare(b.course))
  };
}

function summarizeExamBreakdown(results, students) {
  const activeStudents = students.filter(student => !['PENDING', 'REJECTED', 'DISABLED', 'SUSPENDED'].includes(String(student.status || '').toUpperCase()) && student.isApproved !== false);
  const studentById = new Map(activeStudents.map(student => [student.id, student]));
  const groups = new Map();
  for (const result of results) {
    const student = studentById.get(result.studentId);
    if (!student) continue;
    const schoolName = result.schoolName || student.schoolName || student.collegeName || student.college || result.schoolId || student.schoolId || student.collegeId || 'School not set';
    const department = result.department || student.department || 'Department not set';
    const course = result.course || student.course || student.program || 'Course not set';
    const className = result.className || student.className || student.class || 'Class not set';
    const year = result.yearLabel || student.yearLabel || yearLabel(result.year || student.year, student.durationYears) || (result.year || student.year ? `Year ${result.year || student.year}` : 'Year not set');
    const examName = String(result.examName || '').trim() || 'Exam label missing';
    const academicYear = String(result.academicYear || '').trim() || 'Academic year not set';
    const semesterNumberValue = Number(result.semesterNumber) || semesterNumber(result.semester);
    const semester = result.semester || (semesterNumberValue ? `Semester ${semesterNumberValue}` : 'Semester not set');
    const schoolKey = String(result.schoolId || student.schoolId || student.collegeId || schoolName).toLowerCase();
    const departmentKey = String(result.departmentId || student.departmentId || `${department}|${schoolKey}`).toLowerCase();
    const classKey = String(result.classId || student.classId || className).toLowerCase();
    const courseKey = course.toLowerCase();
    const groupKey = JSON.stringify([schoolKey, departmentKey, classKey, courseKey, year.toLowerCase(), examName.toLowerCase(), academicYear.toLowerCase(), semesterNumberValue || semester.toLowerCase()]);
    const group = groups.get(groupKey) || {
      schoolKey, schoolName, departmentKey, department, departmentOptionLabel: `${department} — ${schoolName}`,
      classKey, className, classOptionLabel: `${className} — ${department} — ${schoolName}`, course, year,
      examName, academicYear, semester, studentIds: new Set(), assessedIds: new Set(), marksTotal: 0
    };
    group.studentIds.add(student.id);
    const marks = (Array.isArray(result.subjects) ? result.subjects : [])
      .map(subject => subject?.marks === null || subject?.marks === undefined || subject?.marks === '' ? NaN : Number(subject.marks))
      .filter(mark => Number.isFinite(mark) && mark >= 0 && mark <= 100);
    if (marks.length && !group.assessedIds.has(student.id)) {
      group.marksTotal += marks.reduce((sum, mark) => sum + mark, 0) / marks.length;
      group.assessedIds.add(student.id);
    }
    groups.set(groupKey, group);
  }
  return [...groups.values()].map(group => ({
    ...group,
    studentCount: group.studentIds.size,
    assessedCount: group.assessedIds.size,
    averageMarks: group.assessedIds.size ? group.marksTotal / group.assessedIds.size : null
  })).sort((a, b) => a.schoolName.localeCompare(b.schoolName) || a.department.localeCompare(b.department) || a.className.localeCompare(b.className) || a.course.localeCompare(b.course) || a.academicYear.localeCompare(b.academicYear) || a.semester.localeCompare(b.semester) || a.examName.localeCompare(b.examName));
}

function renderExamBreakdown(rows, container) {
  const value = id => container.querySelector(`#${id}`)?.value || '';
  const filters = {
    schoolKey: value('exam-scope-school'),
    departmentKey: value('exam-scope-department'),
    classKey: value('exam-scope-class'),
    examName: value('exam-scope-exam'),
    academicYear: value('exam-scope-year'),
    semester: value('exam-scope-semester')
  };
  const visible = rows.filter(row => Object.entries(filters).every(([key, selected]) => !selected || String(row[key]).toLowerCase() === selected.toLowerCase()));
  const target = container.querySelector('#exam-breakdown-table');
  const summary = container.querySelector('#exam-breakdown-summary');
  if (summary) {
    const studentEntries = visible.reduce((sum, row) => sum + row.studentCount, 0);
    const assessedEntries = visible.reduce((sum, row) => sum + row.assessedCount, 0);
    summary.textContent = `${visible.length} class / exam group${visible.length === 1 ? '' : 's'} · ${assessedEntries}/${studentEntries} student marks recorded`;
  }
  if (!target) return;
  const exportButton = container.querySelector('#exam-breakdown-export');
  if (exportButton) exportButton.disabled = visible.length === 0;
  target.innerHTML = visible.length ? `<div style="max-height:420px;overflow:auto;"><table class="data-table"><thead><tr><th>College / School</th><th>Department</th><th>Class</th><th>Course / Year</th><th>Exam</th><th>Academic year</th><th>Semester</th><th>Marks assessed</th><th>Average</th></tr></thead><tbody>${visible.map(row => `<tr><td>${escapeHtml(row.schoolName)}</td><td>${escapeHtml(row.department)}</td><td>${escapeHtml(row.className)}</td><td>${escapeHtml(row.course)}<div style="font-size:.72rem;color:var(--text-muted);">${escapeHtml(row.year)}</div></td><td><strong>${escapeHtml(row.examName)}</strong></td><td>${escapeHtml(row.academicYear)}</td><td>${escapeHtml(row.semester)}</td><td>${row.assessedCount} / ${row.studentCount}</td><td>${row.averageMarks === null ? '—' : `${row.averageMarks.toFixed(1)}%`}</td></tr>`).join('')}</tbody></table></div>` : '<p style="margin:0;color:var(--text-muted);font-size:.84rem;">No exam results match these filters.</p>';
}

function buildExamFilterOptions(rows, key, label) {
  const values = new Map();
  rows.forEach(row => {
    const value = String(row[key] || '');
    if (value && !values.has(value.toLowerCase())) values.set(value.toLowerCase(), { value, label: row[label] || value });
  });
  return [...values.values()].sort((a, b) => a.label.localeCompare(b.label)).map(item => `<option value="${escapeHtml(item.value)}">${escapeHtml(item.label)}</option>`).join('');
}

function isYearDown(student) {
  return Boolean(student && (student.yearDown === true || String(student.academicStanding || '').toUpperCase() === 'YEAR_DOWN'));
}

const progressionAliases = {
  enrollmentNumber: ['enrollmentnumber', 'enrollmentno', 'enrollment', 'rollno', 'rollnumber', 'studentid'],
  decision: ['decision', 'result', 'standing', 'progression', 'action'],
  targetYear: ['targetyear', 'newyear', 'year'],
  academicYear: ['academicyear', 'session'],
  reason: ['reason', 'decisionreason', 'remarks', 'notes']
};
const progressionKey = value => {
  const key = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return Object.entries(progressionAliases).find(([, aliases]) => aliases.includes(key))?.[0] || key;
};

function downloadProgressionTemplate() {
  const csv = 'enrollmentNumber,decision,targetYear,academicYear,reason\nSTU001,YEAR_DOWN,2,2026-27,Repeat decision approved by Admin\nSTU002,PROGRESS,3,2026-27,Eligible to progress after result review\n';
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = 'exam-progression-decisions-template.csv';
  link.click();
  URL.revokeObjectURL(link.href);
}

function openProgressionDecision(student, config, action, onSaved) {
  const year = Number(student.year) || 1;
  const course = (config.courses || []).find(item => String(item.name || '').trim().toLowerCase() === String(student.course || student.program || '').trim().toLowerCase());
  const duration = Number(student.durationYears || course?.durationYears) || 1;
  const clearRepeat = action === 'CLEAR';
  const targetYear = clearRepeat && year < duration ? year + 1 : year;
  const yearOptions = Array.from({ length: duration }, (_, index) => index + 1).map(value => `<option value="${value}" ${value === targetYear ? 'selected' : ''}>${escapeHtml(yearLabel(value, duration) || `Year ${value}`)}${value === year ? ' (current)' : ''}</option>`).join('');
  showModal({
    title: clearRepeat ? 'Clear year-down decision' : 'Record year-down decision',
    size: 'md',
    confirmText: clearRepeat ? 'Save progression' : 'Confirm year down',
    content: `<p style="margin:0 0 12px;color:var(--text-secondary);">${escapeHtml(student.name || 'Student')} · ${escapeHtml(student.course || student.program || 'Course')} · currently ${escapeHtml(student.yearLabel || yearLabel(year, duration) || `Year ${year}`)} · ${Number(student.backlogs) || 0} backlog(s).</p><p style="font-size:.8rem;color:var(--text-muted);margin:0 0 14px;">Backlogs are a review signal. Record a year-down only when the academic progression decision requires the student to repeat.</p>${clearRepeat ? `<div class="form-group"><label class="form-label" for="progression-target-year">Year after clearing repeat</label><select id="progression-target-year" class="form-select">${yearOptions}</select></div>` : ''}<div class="form-group" style="margin-bottom:0;"><label class="form-label" for="progression-reason">Decision / reason</label><textarea id="progression-reason" class="form-input" maxlength="500" rows="3" placeholder="Required for the academic record"></textarea></div>`,
    onConfirm: async close => {
      const button = document.getElementById('custom-modal-confirm');
      const reason = document.getElementById('progression-reason').value.trim();
      if (!reason) return showToast('Enter the exam decision reason.', 'warning');
      button.disabled = true;
      try {
        const payload = {
          academicStanding: clearRepeat ? 'CURRENT' : 'YEAR_DOWN',
          academicYear: config.activeAcademicYear || student.academicYear || '',
          reason
        };
        if (clearRepeat) payload.year = Number(document.getElementById('progression-target-year').value);
        const updated = await api.put(`/admissions/students/${encodeURIComponent(student.id)}/lifecycle`, payload);
        Object.assign(student, updated);
        showToast(clearRepeat ? 'Academic progression updated.' : 'Student marked to repeat the same year.', 'success');
        close();
        onSaved();
      } catch (error) {
        showToast(error.message || 'Could not save the academic progression decision.', 'error');
      } finally {
        if (document.getElementById('custom-modal-confirm')) button.disabled = false;
      }
    }
  });
}

function template(config, courseName, semester) {
  const course = (config.courses || []).find(item => item.name === courseName);
  const subjects = course?.semesterSubjects?.[String(semester)] || [];
  const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const headers = ['enrollmentNumber', 'semester', 'examName', 'academicYear', ...(subjects.length ? subjects : ['subject', 'marks', 'grade']), 'sgpa', 'cgpa', 'backlogs'];
  const sample = ['STU001', `Semester ${semester || 1}`, 'End Semester', config.activeAcademicYear || '2026-27', ...(subjects.length ? subjects.map((_, index) => index === 0 ? '82' : '') : ['Mathematics', '82', 'A']), '8.2', '8.2', '0'];
  const csv = `${headers.map(quote).join(',')}\n${sample.map(quote).join(',')}\n`;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = `${String(courseName || 'semester').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-semester-${semester || 1}-results-template.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

export async function render(container) {
  const user = getUserProfile();
  const role = String(user?.role || '').toUpperCase();
  const isAdmin = role === 'ADMIN';
  const isExamSection = role === 'SECTION_HEAD' && String(user?.department || '').toLowerCase().includes('exam');
  if (!isAdmin && !isExamSection) {
    window.location.hash = role === 'SECTION_HEAD' ? '/section/dashboard' : '/admin/dashboard';
    return;
  }
  const managementPath = isAdmin ? '/admin/marks' : '/section/exams';
  const [allStudents, config, results, pendingDrafts] = await Promise.all([
    StudentService.getAllFresh().catch(() => []),
    AcademicConfigService.get().catch(() => ({ activeAcademicYear: '', courses: [] })),
    ResultService.getAll().catch(error => { console.warn('Published results could not be loaded for analysis:', error); return []; }),
    api.get('/admissions/results/drafts').catch(error => { console.warn('Mentor result drafts could not be loaded:', error); return []; })
  ]);
  const analysis = summarizeResults(results, allStudents);
  const examBreakdown = summarizeExamBreakdown(results, allStudents);
  const activeStudents = allStudents.filter(student => !['PENDING', 'REJECTED', 'DISABLED', 'SUSPENDED'].includes(String(student.status || '').toUpperCase()) && student.isApproved !== false);
  const studentOptions = activeStudents.map(student => `<option value="${escapeHtml(student.id)}">${escapeHtml(student.name || 'Student')} · ${escapeHtml(student.enrollmentNumber || student.id)}</option>`).join('');
  const courseOptions = (config.courses || []).map(course => `<option value="${escapeHtml(course.name)}">${escapeHtml(course.name)}</option>`).join('');
  const progressionCandidates = activeStudents.filter(student => Number(student.backlogs) > 0 || isYearDown(student));
  let rowsToImport = [];
  container.innerHTML = `
    <div class="dashboard-layout fade-in">
      ${createSidebar(user.role, managementPath, user.department)}
      <div class="main-content">
        ${createHeader(isAdmin ? 'Manage Marks' : 'Exam Section · Marks', user)}
        <div class="page-content"><div class="dashboard-container">
          <div style="margin-bottom:16px;"><h2 style="margin:0 0 4px;">Enter and publish marks</h2><p style="margin:0;color:var(--text-muted);">Publish verified marks by CSV or one student at a time. Mentor submissions appear below for review.</p></div>
          <div class="card" style="padding:20px;margin-bottom:18px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:12px;"><div><h3 style="margin:0;">Exam marks by college, department and class</h3><p style="margin:5px 0 0;color:var(--text-secondary);font-size:.82rem;">Every published exam is grouped by academic year, semester, course and class. Averages are calculated from each student’s recorded subject marks.</p></div><div style="display:flex;gap:8px;align-items:center;"><span id="exam-breakdown-summary" class="badge badge-info"></span><button id="exam-breakdown-export" class="btn btn-secondary btn-sm" disabled>Export CSV</button></div></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:9px;margin-bottom:13px;">
              <select class="form-select" id="exam-scope-school"><option value="">All colleges / schools</option>${buildExamFilterOptions(examBreakdown, 'schoolKey', 'schoolName')}</select>
              <select class="form-select" id="exam-scope-department"><option value="">All departments</option>${buildExamFilterOptions(examBreakdown, 'departmentKey', 'departmentOptionLabel')}</select>
              <select class="form-select" id="exam-scope-class"><option value="">All classes</option>${buildExamFilterOptions(examBreakdown, 'classKey', 'classOptionLabel')}</select>
              <select class="form-select" id="exam-scope-exam"><option value="">All exams</option>${buildExamFilterOptions(examBreakdown, 'examName', 'examName')}</select>
              <select class="form-select" id="exam-scope-year"><option value="">All academic years</option>${buildExamFilterOptions(examBreakdown, 'academicYear', 'academicYear')}</select>
              <select class="form-select" id="exam-scope-semester"><option value="">All semesters</option>${buildExamFilterOptions(examBreakdown, 'semester', 'semester')}</select>
            </div>
            <div id="exam-breakdown-table"></div>
          </div>
          <details style="margin-bottom:18px;border:1px solid var(--border);border-radius:10px;padding:12px;">
            <summary style="cursor:pointer;font-size:.86rem;font-weight:600;">More results and progression tools</summary>
            <div style="margin-top:14px;">
          <div class="card" style="padding:22px;margin-bottom:20px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:14px;"><div><h3 style="margin:0;">Result coverage and learner analysis</h3><p style="margin:5px 0 0;color:var(--text-secondary);font-size:.84rem;">Latest semester result per active student. Marks bands use subject marks only: slow &lt;50, medium 50–74, advanced ≥75.</p></div><span class="badge badge-info">${analysis.latestLearnerCount}/${analysis.activeStudentCount} students have results</span></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px;">
              <div class="stat-card"><div class="stat-label">Published result records</div><div class="stat-value">${analysis.recordCount}</div></div>
              <div class="stat-card"><div class="stat-label">Latest results with marks</div><div class="stat-value">${analysis.assessedCount}<span style="font-size:.72rem;color:var(--text-muted);"> / ${analysis.latestLearnerCount}</span></div></div>
              <div class="stat-card"><div class="stat-label">Mean latest subject marks</div><div class="stat-value">${analysis.averageMarks === null ? '—' : `${analysis.averageMarks.toFixed(1)}%`}</div></div>
              <div class="stat-card"><div class="stat-label">Slow / medium / advanced</div><div class="stat-value" style="font-size:1.15rem;">${analysis.bands.SLOW} / ${analysis.bands.MEDIUM} / ${analysis.bands.ADVANCED}</div><div style="font-size:.72rem;color:var(--text-muted);">${analysis.bands.NOT_ASSESSED} latest results lack subject marks</div></div>
            </div>
            ${analysis.cohorts.length ? `<div style="overflow:auto;"><table class="data-table"><thead><tr><th>Course</th><th>Latest semester</th><th>Students</th><th>Mean marks</th><th>Slow</th><th>Medium</th><th>Advanced</th></tr></thead><tbody>${analysis.cohorts.slice(0, 12).map(cohort => `<tr><td>${escapeHtml(cohort.course)}</td><td>${escapeHtml(cohort.semester)}</td><td>${cohort.students}</td><td>${cohort.averageMarks === null ? '—' : `${cohort.averageMarks.toFixed(1)}%`}<span style="font-size:.7rem;color:var(--text-muted);"> (${cohort.assessed} assessed)</span></td><td>${cohort.slow}</td><td>${cohort.medium}</td><td>${cohort.advanced}</td></tr>`).join('')}</tbody></table></div>` : '<p style="margin:0;color:var(--text-muted);font-size:.84rem;">No active student results have been published yet.</p>'}
          </div>
          <div class="card" style="padding:22px;margin-bottom:20px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;margin-bottom:12px;"><div><h3 style="margin:0;">Academic progression decisions</h3><p style="margin:5px 0 0;color:var(--text-secondary);font-size:.84rem;">Review students with backlogs and record the formal decision to repeat or progress. A backlog alone does not automatically mark a student year down.</p></div><span id="progression-candidate-count" class="badge ${progressionCandidates.length ? 'badge-warning' : 'badge-success'}">${progressionCandidates.length} need review / already repeating</span></div>
            <div id="exam-progression-queue"></div>
            <div style="border-top:1px solid var(--border);margin-top:16px;padding-top:16px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:8px;"><div><h4 style="margin:0;">Bulk progression decisions</h4><p style="margin:4px 0 0;color:var(--text-muted);font-size:.78rem;">Upload approved progression decisions by enrollment number. A reason is required for every row.</p></div><button id="download-progression-template" class="btn btn-secondary btn-sm">Download template</button></div>
              <p style="margin:0 0 10px;color:var(--text-muted);font-size:.76rem;">Columns: enrollmentNumber, decision (YEAR_DOWN or PROGRESS), targetYear, academicYear, reason. YEAR_DOWN must keep the current year; PROGRESS can advance or clear a repeat.</p>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;"><input type="file" id="progression-file" aria-label="Choose progression decisions file" data-voice-name="Choose progression decisions file" accept=".csv,.xlsx,.xls" class="form-input" style="max-width:380px;"><button id="import-progression" class="btn btn-primary" disabled>Save ready decisions</button></div>
              <div id="progression-import-preview" style="margin-top:12px;"></div>
            </div>
          </div>
          <div class="stats-grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));margin-bottom:20px;">
            <div class="stat-card"><div class="stat-label">Active students</div><div class="stat-value">${analysis.activeStudentCount}</div></div>
            <div class="stat-card"><div class="stat-label">Active academic year</div><div class="stat-value" style="font-size:1.2rem;">${escapeHtml(config.activeAcademicYear || 'Not configured')}</div></div>
            <div class="stat-card"><div class="stat-label">Courses configured</div><div class="stat-value">${(config.courses || []).length}</div></div>
          </div>
            </div>
          </details>
          ${isAdmin ? `<div class="card" style="padding:22px;margin-bottom:18px;">
            <h3 style="margin:0 0 4px;">Exam register setup</h3>
            <p style="margin:0 0 14px;color:var(--text-secondary);font-size:.82rem;">Define the subject columns for each course and six-month semester. These subjects populate individual mark entry and the semester CSV template.</p>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;align-items:end;">
              <div class="form-group" style="margin:0;"><label class="form-label" for="register-course">Course</label><select class="form-select" id="register-course"><option value="">Select course…</option>${courseOptions}</select></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="register-semester">Semester (6 months)</label><select class="form-select" id="register-semester" disabled><option value="">Select course first…</option></select></div>
              <div class="form-group" style="margin:0;grid-column:1/-1;"><label class="form-label" for="register-subjects">Exam register subjects / columns</label><textarea class="form-input" id="register-subjects" rows="5" placeholder="One subject per line\nMathematics\nPhysics\nChemistry" disabled></textarea><small style="color:var(--text-muted);">Enter one subject per line. Saving replaces the subject list for this course and semester.</small></div>
              <div style="grid-column:1/-1;display:flex;justify-content:flex-end;"><button class="btn btn-primary" id="save-exam-register" type="button" disabled>Save semester columns</button></div>
            </div>
          </div>` : ''}
          <div class="card" style="padding:22px;margin-bottom:18px;">
            <h3 style="margin:0 0 4px;">Review mentor submissions</h3>
            <p style="margin:0 0 12px;color:var(--text-secondary);font-size:.82rem;">Mentor-entered marks stay unpublished until an authorized reviewer publishes them.</p>
            <div id="marks-draft-queue">${pendingDrafts.length ? `<div style="overflow:auto;"><table class="data-table"><thead><tr><th>Student</th><th>Enrollment</th><th>Exam</th><th>Year / Semester</th><th>Subjects</th><th>Submitted by</th><th>Action</th></tr></thead><tbody>${pendingDrafts.map(draft => { const student = allStudents.find(item => item.id === draft.studentId); return `<tr><td>${escapeHtml(student?.name || 'Student')}</td><td>${escapeHtml(student?.enrollmentNumber || '')}</td><td>${escapeHtml(draft.examName || '')}</td><td>${escapeHtml(draft.academicYear || '')} · ${escapeHtml(draft.semester || '')}</td><td>${(draft.subjects || []).map(subject => `${escapeHtml(subject.name || 'Subject')}: ${subject.marks ?? '—'}`).join('<br>') || `SGPA ${escapeHtml(draft.sgpa ?? '—')}`}</td><td>${escapeHtml(draft.submittedByName || 'Mentor')}</td><td><button class="btn btn-primary btn-sm publish-draft" data-id="${escapeHtml(draft.id)}">Review &amp; Publish</button></td></tr>`; }).join('')}</tbody></table></div>` : '<p style="margin:0;color:var(--text-muted);font-size:.84rem;">No mentor submissions are waiting for review.</p>'}</div>
          </div>
          <div class="card" style="padding:22px;margin-bottom:18px;">
            <h3 style="margin:0 0 4px;">Add one result</h3>
            <p style="margin:0 0 14px;color:var(--text-secondary);font-size:.82rem;">Use this form to publish a single student result without preparing a CSV file.</p>
            <form id="single-result-form" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;align-items:end;">
              <div class="form-group" style="margin:0;grid-column:span 2;"><label class="form-label" for="single-student">Student</label><select class="form-select" id="single-student" required><option value="">Select student…</option>${studentOptions}</select></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="single-semester">Semester (6 months)</label><select class="form-select" id="single-semester" required disabled><option value="">Select student first…</option></select></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="single-exam">Exam / result</label><input class="form-input" id="single-exam" placeholder="End Semester" required></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="single-year">Academic year</label><input class="form-input" id="single-year" value="${escapeHtml(config.activeAcademicYear || '')}" placeholder="2026-27" required></div>
              <div style="grid-column:1/-1;"><label class="form-label">Subject marks</label><div id="single-subject-rows" style="display:grid;gap:8px;"><div class="manual-subject-row" style="display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:8px;"><input class="form-input manual-subject-name" aria-label="Subject name" placeholder="Mathematics"><input class="form-input manual-subject-marks" type="number" min="0" max="100" step="0.01" aria-label="Marks" placeholder="Marks"><input class="form-input manual-subject-grade" aria-label="Grade" placeholder="Grade"><button class="btn btn-secondary remove-manual-subject" type="button" aria-label="Remove subject" disabled>×</button></div></div><button class="btn btn-secondary btn-sm" id="add-single-subject" type="button" style="margin-top:8px;">Add another subject</button></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="single-sgpa">SGPA (optional)</label><input class="form-input" id="single-sgpa" type="number" min="0" max="10" step="0.01"></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="single-cgpa">CGPA (optional)</label><input class="form-input" id="single-cgpa" type="number" min="0" max="10" step="0.01"></div>
              <div class="form-group" style="margin:0;"><label class="form-label" for="single-backlogs">Backlogs (optional)</label><input class="form-input" id="single-backlogs" type="number" min="0" step="1"></div>
              <div style="grid-column:1/-1;display:flex;justify-content:flex-end;"><button class="btn btn-primary" type="submit">Publish this result</button></div>
            </form>
          </div>
          <div class="card" style="padding:22px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:16px;">
              <div><h3 style="margin:0;">Upload results file</h3><p style="margin:5px 0 0;color:var(--text-secondary);font-size:.84rem;">Use the Admin-configured subject columns for the selected course and six-month semester.</p></div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
              <select class="form-select" id="template-course" style="max-width:260px;"><option value="">Choose course for template…</option>${courseOptions}</select>
              <select class="form-select" id="template-semester" style="max-width:180px;" disabled><option value="">Choose semester…</option></select>
              <button class="btn btn-secondary btn-sm" id="download-result-template" disabled>Download semester template</button>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;max-width:700px;margin-bottom:14px;">
              <div class="form-group" style="margin:0;"><label class="form-label">Exam / result label <span style="color:var(--danger);">*</span></label><input class="form-input" id="exam-name" placeholder="Mid-Semester, End-Semester, Backlog, etc."></div>
              <div class="form-group" style="margin:0;"><label class="form-label">Academic year <span style="color:var(--danger);">*</span></label><input class="form-input" id="result-academic-year" value="${escapeHtml(config.activeAcademicYear || '')}" placeholder="2026-27"></div>
            </div>
            <input type="file" id="results-file" aria-label="Choose results file" data-voice-name="Choose results file" accept=".csv,.xlsx,.xls" class="form-input" style="max-width:480px;">
            <div id="results-preview" style="margin-top:16px;"></div>
            <div style="display:flex;justify-content:flex-end;margin-top:14px;"><button class="btn btn-primary" id="publish-results" disabled>Publish ready results</button></div>
          </div>
        </div></div>
      </div>
    </div>`;
  ['exam-scope-school', 'exam-scope-department', 'exam-scope-class', 'exam-scope-exam', 'exam-scope-year', 'exam-scope-semester'].forEach(id => {
    container.querySelector(`#${id}`)?.addEventListener('change', () => renderExamBreakdown(examBreakdown, container));
  });
  const registerCourse = container.querySelector('#register-course');
  const registerSemester = container.querySelector('#register-semester');
  const registerSubjects = container.querySelector('#register-subjects');
  const saveRegister = container.querySelector('#save-exam-register');
  const selectedRegisterCourse = () => (config.courses || []).find(course => course.name === registerCourse?.value);
  const renderRegisterSubjectEditor = () => {
    const course = selectedRegisterCourse();
    const semesterCount = Number(course?.durationYears || 0) * 2;
    if (!course || !semesterCount) {
      registerSemester.innerHTML = '<option value="">Select course first…</option>';
      registerSemester.disabled = true;
      registerSubjects.value = '';
      registerSubjects.disabled = true;
      saveRegister.disabled = true;
      return;
    }
    registerSemester.innerHTML = Array.from({ length: semesterCount }, (_, index) => `<option value="${index + 1}">Semester ${index + 1} · 6 months</option>`).join('');
    registerSemester.disabled = false;
    registerSubjects.disabled = false;
    registerSubjects.value = (course.semesterSubjects?.[registerSemester.value || '1'] || []).join('\n');
    saveRegister.disabled = false;
  };
  registerCourse?.addEventListener('change', renderRegisterSubjectEditor);
  registerSemester?.addEventListener('change', renderRegisterSubjectEditor);
  saveRegister?.addEventListener('click', async () => {
    const course = selectedRegisterCourse();
    if (!course || !registerSemester.value) return showToast('Select a course and semester.', 'warning');
    const subjects = [...new Set(registerSubjects.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean))];
    if (subjects.length > 100) return showToast('Enter no more than 100 subjects per semester.', 'warning');
    course.semesterSubjects = { ...(course.semesterSubjects || {}), [registerSemester.value]: subjects };
    saveRegister.disabled = true;
    try {
      await AcademicConfigService.save(config);
      showToast(`Semester ${registerSemester.value} exam register saved.`, 'success');
      await render(container);
    } catch (error) {
      showToast(error.message || 'Could not save exam register.', 'error');
      saveRegister.disabled = false;
    }
  });

  const templateCourse = container.querySelector('#template-course');
  const templateSemester = container.querySelector('#template-semester');
  const downloadTemplateButton = container.querySelector('#download-result-template');
  templateCourse?.addEventListener('change', () => {
    const course = (config.courses || []).find(item => item.name === templateCourse.value);
    const count = Number(course?.durationYears || 0) * 2;
    templateSemester.innerHTML = count ? Array.from({ length: count }, (_, index) => `<option value="${index + 1}">Semester ${index + 1} · 6 months</option>`).join('') : '<option value="">No semester configured</option>';
    templateSemester.disabled = !count;
    downloadTemplateButton.disabled = !count;
  });
  downloadTemplateButton?.addEventListener('click', () => template(config, templateCourse.value, templateSemester.value));

  const singleStudentSelect = container.querySelector('#single-student');
  const singleSemesterSelect = container.querySelector('#single-semester');
  const singleSubjectRows = container.querySelector('#single-subject-rows');
  const addSingleSubjectButton = container.querySelector('#add-single-subject');
  const renderSingleSubjectRows = () => {
    const student = activeStudents.find(item => item.id === singleStudentSelect.value);
    const semester = singleSemesterSelect.value;
    const course = (config.courses || []).find(item => String(item.name || '').trim().toLowerCase() === String(student?.course || student?.program || '').trim().toLowerCase());
    const registered = course?.semesterSubjects?.[String(semester)] || [];
    if (registered.length) {
      singleSubjectRows.innerHTML = registered.map(subject => `<div class="manual-subject-row" style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:8px;"><input class="form-input manual-subject-name" value="${escapeHtml(subject)}" aria-label="Registered subject" readonly><input class="form-input manual-subject-marks" type="number" min="0" max="100" step="0.01" aria-label="${escapeHtml(subject)} marks" placeholder="Marks"><input class="form-input manual-subject-grade" aria-label="${escapeHtml(subject)} grade" placeholder="Grade"></div>`).join('');
      addSingleSubjectButton.hidden = true;
    } else {
      singleSubjectRows.innerHTML = '<div class="manual-subject-row" style="display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:8px;"><input class="form-input manual-subject-name" aria-label="Subject name" placeholder="Subject"><input class="form-input manual-subject-marks" type="number" min="0" max="100" step="0.01" aria-label="Marks" placeholder="Marks"><input class="form-input manual-subject-grade" aria-label="Grade" placeholder="Grade"><button class="btn btn-secondary remove-manual-subject" type="button" aria-label="Remove subject" disabled>×</button></div>';
      addSingleSubjectButton.hidden = false;
    }
  };
  singleStudentSelect?.addEventListener('change', () => {
    const student = activeStudents.find(item => item.id === singleStudentSelect.value);
    const count = semesterCountForCourse(student, config.courses || []);
    singleSemesterSelect.innerHTML = count ? Array.from({ length: count }, (_, index) => `<option value="${index + 1}">Semester ${index + 1} · 6 months</option>`).join('') : '<option value="">No semesters configured</option>';
    singleSemesterSelect.disabled = !count;
    renderSingleSubjectRows();
  });
  singleSemesterSelect?.addEventListener('change', renderSingleSubjectRows);

  container.querySelector('#exam-breakdown-export')?.addEventListener('click', () => {
    const csvCell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const visibleRows = examBreakdown.filter(row => {
      const selections = {
        schoolKey: container.querySelector('#exam-scope-school')?.value || '',
        departmentKey: container.querySelector('#exam-scope-department')?.value || '',
        classKey: container.querySelector('#exam-scope-class')?.value || '',
        examName: container.querySelector('#exam-scope-exam')?.value || '',
        academicYear: container.querySelector('#exam-scope-year')?.value || '',
        semester: container.querySelector('#exam-scope-semester')?.value || ''
      };
      return Object.entries(selections).every(([key, value]) => !value || String(row[key]).toLowerCase() === value.toLowerCase());
    });
    const lines = [
      ['College / School', 'Department', 'Class', 'Course', 'Year', 'Exam', 'Academic Year', 'Semester', 'Students', 'Marks Assessed', 'Average Marks (%)'],
      ...visibleRows.map(row => [row.schoolName, row.department, row.className, row.course, row.year, row.examName, row.academicYear, row.semester, row.studentCount, row.assessedCount, row.averageMarks === null ? '' : row.averageMarks.toFixed(1)])
    ];
    const url = URL.createObjectURL(new Blob([lines.map(line => line.map(csvCell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `exam-marks-breakdown-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  });
  renderExamBreakdown(examBreakdown, container);
  const progressionWrap = container.querySelector('#exam-progression-queue');
  const renderProgressionQueue = () => {
    const candidates = activeStudents.filter(student => Number(student.backlogs) > 0 || isYearDown(student));
    const countBadge = container.querySelector('#progression-candidate-count');
    if (countBadge) {
      countBadge.className = `badge ${candidates.length ? 'badge-warning' : 'badge-success'}`;
      countBadge.textContent = `${candidates.length} need review / already repeating`;
    }
    progressionWrap.innerHTML = candidates.length ? `<div style="overflow:auto;"><table class="data-table"><thead><tr><th>Student</th><th>Course / year</th><th>Backlogs</th><th>Standing</th><th>Exam decision</th></tr></thead><tbody>${candidates.slice(0, 40).map(student => {
      const repeating = isYearDown(student);
      return `<tr><td>${escapeHtml(student.name || 'Student')}<div style="font-size:.72rem;color:var(--text-muted);">${escapeHtml(student.enrollmentNumber || '')}</div></td><td>${escapeHtml(student.course || student.program || '—')} · ${escapeHtml(student.yearLabel || yearLabel(student.year, student.durationYears) || '—')}</td><td>${Number(student.backlogs) || 0}</td><td><span class="badge ${repeating ? 'badge-danger' : 'badge-warning'}">${repeating ? 'Repeating year' : 'Review required'}</span></td><td><button class="btn btn-xs ${repeating ? 'btn-secondary' : 'btn-primary'} progression-decision" data-student-id="${escapeHtml(student.id)}" data-action="${repeating ? 'CLEAR' : 'REPEAT'}">${repeating ? 'Clear / progress' : 'Record repeat decision'}</button>${repeating && student.yearDownReason ? `<div style="font-size:.7rem;color:var(--text-muted);margin-top:4px;">${escapeHtml(student.yearDownReason)}</div>` : ''}</td></tr>`;
    }).join('')}</tbody></table></div>${candidates.length > 40 ? `<p style="font-size:.75rem;color:var(--text-muted);">Showing 40 of ${candidates.length} records.</p>` : ''}` : '<p style="margin:0;color:var(--text-muted);font-size:.84rem;">No students with backlogs or active repeat-year decisions are listed.</p>';
    progressionWrap.querySelectorAll('.progression-decision').forEach(button => button.addEventListener('click', () => {
      const student = activeStudents.find(item => item.id === button.dataset.studentId);
      if (student) openProgressionDecision(student, config, button.dataset.action, renderProgressionQueue);
    }));
  };
  renderProgressionQueue();
  container.querySelector('#download-progression-template').addEventListener('click', downloadProgressionTemplate);
  const progressionFile = container.querySelector('#progression-file');
  const progressionPreview = container.querySelector('#progression-import-preview');
  const progressionButton = container.querySelector('#import-progression');
  let progressionRows = [];
  let progressionImporting = false;
  let progressionProgress = '';
  const renderProgressionPreview = () => {
    const ready = progressionRows.filter(row => !row.validationError && !row.saved);
    progressionButton.disabled = progressionImporting || ready.length === 0;
    progressionButton.textContent = progressionImporting ? progressionProgress : ready.length ? `Save ${ready.length} ready decision(s)` : 'Save ready decisions';
    progressionPreview.innerHTML = progressionRows.length
      ? `<p style="margin:0 0 8px;font-size:.78rem;font-weight:600;">${ready.length} ready · ${progressionRows.filter(row => row.saved).length} saved · ${progressionRows.filter(row => row.error || row.validationError).length} skipped / failed</p><div style="max-height:280px;overflow:auto;"><table class="data-table"><thead><tr><th>Enrollment</th><th>Student</th><th>Decision</th><th>Target year</th><th>Academic year</th><th>Status</th></tr></thead><tbody>${progressionRows.slice(0, 250).map(row => `<tr><td>${escapeHtml(row.enrollmentNumber || '—')}</td><td>${escapeHtml(row.student?.name || '—')}</td><td>${escapeHtml(row.decision || '—')}</td><td>${row.targetYear || '—'}</td><td>${escapeHtml(row.academicYear || '—')}</td><td><span class="badge ${row.saved ? 'badge-success' : row.error || row.validationError ? 'badge-danger' : 'badge-info'}">${escapeHtml(row.saved ? 'Saved' : row.error || row.validationError || 'Ready')}</span></td></tr>`).join('')}</tbody></table></div>${progressionRows.length > 250 ? '<small style="color:var(--text-muted);">Showing 250 of ' + progressionRows.length + ' rows.</small>' : ''}`
      : '';
  };
  progressionFile.addEventListener('change', async () => {
    progressionRows = [];
    progressionPreview.innerHTML = '';
    progressionButton.disabled = true;
    const file = progressionFile.files?.[0];
    if (!file) return;
    try {
      const matrix = await parseImportFile(file);
      if (matrix.length < 2) throw new Error('The progression file has no data rows.');
      const headers = matrix[0].map(progressionKey);
      if (!headers.includes('enrollmentNumber') || !headers.includes('decision') || !headers.includes('reason')) throw new Error('The file must include enrollmentNumber, decision and reason columns.');
      const studentByEnrollment = new Map();
      activeStudents.forEach(student => {
        const key = String(student.enrollmentNumber || '').trim().toLowerCase();
        if (key) studentByEnrollment.set(key, student);
      });
      const seen = new Set();
      progressionRows = matrix.slice(1).map(cells => {
        const row = {};
        headers.forEach((header, index) => { row[header] = String(cells[index] ?? '').trim(); });
        const enrollmentNumber = String(row.enrollmentNumber || '').trim();
        const student = studentByEnrollment.get(enrollmentNumber.toLowerCase());
        const rawDecision = String(row.decision || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
        const decision = ['YEAR_DOWN', 'REPEAT', 'REPEAT_YEAR'].includes(rawDecision) ? 'YEAR_DOWN'
          : ['PROGRESS', 'ADVANCE', 'CLEAR', 'CURRENT'].includes(rawDecision) ? 'PROGRESS' : '';
        const course = (config.courses || []).find(item => String(item.name || '').trim().toLowerCase() === String(student?.course || student?.program || '').trim().toLowerCase());
        const duration = Number(student?.durationYears || course?.durationYears) || 0;
        const currentYear = Number(student?.year) || 1;
        const targetYear = row.targetYear === ''
          ? decision === 'PROGRESS' && isYearDown(student) && currentYear < duration ? currentYear + 1 : currentYear
          : Number(row.targetYear);
        const reason = String(row.reason || '').trim().slice(0, 500);
        const academicYear = String(row.academicYear || config.activeAcademicYear || student?.academicYear || '').trim().slice(0, 20);
        let validationError = '';
        if (!enrollmentNumber) validationError = 'Enrollment number is required';
        else if (!student) validationError = 'Enrollment number was not found in active students';
        else if (seen.has(enrollmentNumber.toLowerCase())) validationError = 'Enrollment appears more than once in this file';
        else if (!decision) validationError = 'Decision must be YEAR_DOWN or PROGRESS';
        else if (!Number.isInteger(duration) || duration < 1) validationError = 'Configure course duration before importing progression';
        else if (!Number.isInteger(targetYear) || targetYear < 1 || targetYear > duration) validationError = `Target year must be between 1 and ${duration}`;
        else if (decision === 'YEAR_DOWN' && targetYear !== currentYear) validationError = 'Year-down must keep the student in their current year';
        else if (decision === 'PROGRESS' && targetYear < currentYear) validationError = 'A progression decision cannot move a student to an earlier year';
        else if (decision === 'PROGRESS' && targetYear === currentYear && !isYearDown(student)) validationError = 'Choose a later year for a student who is not repeating';
        else if (!reason) validationError = 'Decision reason is required';
        if (!validationError) seen.add(enrollmentNumber.toLowerCase());
        return { enrollmentNumber, student, decision, targetYear, academicYear, reason, validationError, error: '', saved: false };
      }).filter(row => row.enrollmentNumber || row.decision || row.reason);
      renderProgressionPreview();
    } catch (error) {
      progressionPreview.innerHTML = `<p class="text-danger">${escapeHtml(error.message || 'Could not read progression file.')}</p>`;
      showToast(error.message || 'Could not read progression file.', 'error');
    }
  });
  progressionButton.addEventListener('click', async () => {
    const ready = progressionRows.filter(row => !row.validationError && !row.saved);
    if (!ready.length) return;
    progressionImporting = true;
    let saved = 0;
    for (let index = 0; index < ready.length; index++) {
      const row = ready[index];
      row.error = '';
      try {
        const updated = await api.put(`/admissions/students/${encodeURIComponent(row.student.id)}/lifecycle`, {
          academicStanding: row.decision === 'YEAR_DOWN' ? 'YEAR_DOWN' : 'CURRENT',
          year: row.targetYear,
          academicYear: row.academicYear,
          reason: row.reason
        });
        Object.assign(row.student, updated);
        row.saved = true;
        saved++;
      } catch (error) {
        row.error = error.message || 'Could not save progression decision';
      }
      progressionProgress = `Saving ${index + 1} / ${ready.length}…`;
      renderProgressionPreview();
    }
    progressionImporting = false;
    progressionProgress = '';
    renderProgressionPreview();
    renderProgressionQueue();
    showToast(`${saved} progression decision(s) saved${ready.length - saved ? `, ${ready.length - saved} failed` : ''}.`, saved ? 'success' : 'error');
  });
  container.querySelector('#download-result-template').addEventListener('click', template);
  const fileInput = container.querySelector('#results-file');
  const preview = container.querySelector('#results-preview');
  const publish = container.querySelector('#publish-results');
  fileInput.addEventListener('change', async () => {
    rowsToImport = [];
    publish.disabled = true;
    try {
      const matrix = await parseImportFile(fileInput.files[0]);
      if (!matrix || matrix.length < 2) throw new Error('The file has no result rows.');
      const headers = matrix[0].map(keyOf);
      const subjectColumns = matrix[0].map((header, index) => ({ name: String(header || '').trim(), key: keyOf(header), index }))
        .filter(column => column.name && !Object.hasOwn(aliases, column.key));
      const students = new Map(allStudents.map(student => [String(student.enrollmentNumberNormalized || student.enrollmentNumber || '').trim().toLowerCase(), student]));
      const groups = new Map();
      matrix.slice(1).forEach(cells => {
        const row = {};
        headers.forEach((header, index) => { row[header] = String(cells[index] ?? '').trim(); });
        if (!row.enrollmentNumber || !row.semester) return;
        const groupKey = [row.enrollmentNumber.toLowerCase(), row.semester.toLowerCase(), row.academicYear || '', row.examName || ''].join('|');
        if (!groups.has(groupKey)) groups.set(groupKey, { ...row, subjects: [] });
        const group = groups.get(groupKey);
        if (row.subject || row.marks || row.grade) group.subjects.push({ name: row.subject || '', marks: row.marks === '' ? null : Number(row.marks), grade: row.grade || '' });
        subjectColumns.forEach(column => {
          const value = String(cells[column.index] ?? '').trim();
          if (value !== '') group.subjects.push({ name: column.name, marks: Number(value), grade: '' });
        });
        if (row.sgpa !== '') group.sgpa = row.sgpa;
        if (row.cgpa !== '') group.cgpa = row.cgpa;
        if (row.backlogs !== '') group.backlogs = row.backlogs;
      });
      rowsToImport = [...groups.values()].map(row => {
        const student = students.get(row.enrollmentNumber.toLowerCase());
        let error = '';
        const semesterIndex = semesterNumber(row.semester);
        const semesterLimit = student ? semesterCountForCourse(student, config.courses || []) : 0;
        const course = student && (config.courses || []).find(item => String(item.name || '').trim().toLowerCase() === String(student.course || student.program || '').trim().toLowerCase());
        const registeredSubjects = course?.semesterSubjects?.[String(semesterIndex)] || [];
        if (!student) error = 'Enrollment not found';
        else if (!semesterIndex) error = 'Semester must be a number or Roman numeral';
        else if (!semesterLimit) error = 'Course duration is not configured';
        else if (semesterIndex > semesterLimit) error = `Semester ${semesterIndex} exceeds this course limit of ${semesterLimit}`;
        else if (registeredSubjects.length && row.subjects.some(subject => !registeredSubjects.some(name => name.trim().toLowerCase() === String(subject.name || '').trim().toLowerCase()))) error = 'Subject columns do not match the Admin exam register';
        else if (![row.sgpa, row.cgpa, row.backlogs].some(value => value !== '' && value !== undefined) && !row.subjects.some(subject => subject.marks !== null && subject.marks !== undefined || subject.grade)) error = 'No result data';
        else if (row.sgpa && (!Number.isFinite(Number(row.sgpa)) || Number(row.sgpa) < 0 || Number(row.sgpa) > 10)) error = 'SGPA must be from 0 to 10';
        else if (row.cgpa && (!Number.isFinite(Number(row.cgpa)) || Number(row.cgpa) < 0 || Number(row.cgpa) > 10)) error = 'CGPA must be from 0 to 10';
        else if (row.backlogs !== '' && row.backlogs !== undefined && (!Number.isInteger(Number(row.backlogs)) || Number(row.backlogs) < 0)) error = 'Backlogs must be a non-negative whole number';
        else if (row.subjects.some(subject => subject.marks !== null && (!Number.isFinite(subject.marks) || subject.marks < 0 || subject.marks > 100))) error = 'Subject marks must be from 0 to 100';
        return { ...row, student, error };
      });
      const ready = rowsToImport.filter(row => !row.error).length;
      preview.innerHTML = `<p style="margin:0 0 8px;font-weight:600;">${ready} ready · ${rowsToImport.length - ready} skipped</p><div style="max-height:320px;overflow:auto;"><table class="data-table"><thead><tr><th>Student</th><th>College / Department</th><th>Class / Course</th><th>Exam</th><th>Academic year</th><th>Semester</th><th>Subject marks</th><th>Status</th></tr></thead><tbody>${rowsToImport.map(row => `<tr><td>${escapeHtml(row.student?.name || row.enrollmentNumber)}<div style="font-size:.7rem;color:var(--text-muted);">${escapeHtml(row.enrollmentNumber)}</div></td><td>${escapeHtml(row.student?.schoolName || row.student?.schoolId || 'School not set')}<div style="font-size:.7rem;color:var(--text-muted);">${escapeHtml(row.student?.department || 'Department not set')}</div></td><td>${escapeHtml(row.student?.className || row.student?.class || 'Class not set')}<div style="font-size:.7rem;color:var(--text-muted);">${escapeHtml(row.student?.course || row.student?.program || 'Course not set')} · ${escapeHtml(yearLabel(row.student?.year, row.student?.durationYears) || 'Year not set')}</div></td><td>${escapeHtml(row.examName || container.querySelector('#exam-name').value.trim() || 'Exam required')}</td><td>${escapeHtml(row.academicYear || container.querySelector('#result-academic-year').value.trim() || config.activeAcademicYear || 'Year required')}</td><td>${escapeHtml(row.semester)}</td><td>${row.subjects.length ? `${row.subjects.length} subject(s)` : 'Summary metrics'}</td><td><span class="badge ${row.error ? 'badge-warning' : 'badge-success'}">${escapeHtml(row.error || 'Ready')}</span></td></tr>`).join('')}</tbody></table></div>`;
      publish.disabled = ready === 0;
    } catch (error) {
      preview.innerHTML = `<p class="text-danger">${escapeHtml(error.message || 'Could not read file.')}</p>`;
      showToast(error.message || 'Could not read file.', 'error');
    }
  });
  publish.addEventListener('click', async () => {
    const ready = rowsToImport.filter(row => !row.error);
    if (!ready.length) return;
    publish.disabled = true;
    let saved = 0;
    let failed = 0;
    const examName = container.querySelector('#exam-name').value.trim();
    const academicYear = container.querySelector('#result-academic-year').value.trim() || config.activeAcademicYear || '';
    if (ready.some(row => !(row.examName || examName).trim())) {
      showToast('Enter an exam label or include examName in every results row.', 'warning');
      publish.disabled = false;
      return;
    }
    if (ready.some(row => !(row.academicYear || academicYear).trim())) {
      showToast('Enter an academic year or include academicYear in every results row.', 'warning');
      publish.disabled = false;
      return;
    }
    for (const row of ready) {
      try {
        await ResultService.save({
          student: row.student, semester: row.semester, examName: row.examName || examName,
          academicYear: row.academicYear || academicYear, sgpa: row.sgpa, cgpa: row.cgpa,
          backlogs: row.backlogs, subjects: row.subjects, uploadedBy: user.id || user.uid
        });
        saved++;
      } catch (error) { row.error = error.message || 'Save failed'; failed++; }
    }
    publish.disabled = false;
    showToast(`${saved} result record(s) published${failed ? `, ${failed} failed` : ''}.`, saved ? 'success' : 'error');
    if (saved) await render(container);
  });

  container.querySelectorAll('.publish-draft').forEach(button => button.addEventListener('click', async () => {
    const draft = pendingDrafts.find(item => item.id === button.dataset.id);
    if (!draft) return;
    const student = allStudents.find(item => item.id === draft.studentId);
    const subjects = (draft.subjects || []).map(subject => `<li>${escapeHtml(subject.name || 'Subject')}: ${escapeHtml(subject.marks ?? '—')} ${escapeHtml(subject.grade || '')}</li>`).join('');
    showModal({
      title: 'Review mentor result',
      size: 'md',
      confirmText: 'Publish official marks',
      content: `<p style="margin:0 0 8px;"><strong>${escapeHtml(student?.name || 'Student')}</strong> · ${escapeHtml(student?.enrollmentNumber || '')}</p><p style="margin:0 0 10px;color:var(--text-secondary);">${escapeHtml(draft.examName || '')} · ${escapeHtml(draft.academicYear || '')} · ${escapeHtml(draft.semester || '')}</p>${subjects ? `<ul style="margin:0 0 10px;padding-left:20px;">${subjects}</ul>` : ''}<p style="margin:0;color:var(--text-secondary);font-size:.82rem;">Submitted by ${escapeHtml(draft.submittedByName || 'Mentor')}. Publishing makes this result visible in the student’s official academic record.</p>`,
      onConfirm: async close => {
        const confirm = document.getElementById('custom-modal-confirm');
        if (confirm) confirm.disabled = true;
        try {
          await api.post(`/admissions/results/drafts/${encodeURIComponent(draft.id)}/publish`, {});
          showToast('Mentor result published.', 'success');
          close();
          await render(container);
        } catch (error) {
          showToast(error.message || 'Could not publish mentor result.', 'error');
        } finally {
          if (document.getElementById('custom-modal-confirm')) document.getElementById('custom-modal-confirm').disabled = false;
        }
      }
    });
  }));

  container.querySelector('#single-result-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const student = activeStudents.find(item => item.id === container.querySelector('#single-student').value);
    const subjects = [...form.querySelectorAll('.manual-subject-row')].map(row => {
      const name = row.querySelector('.manual-subject-name').value.trim();
      const marksText = row.querySelector('.manual-subject-marks').value;
      const grade = row.querySelector('.manual-subject-grade').value.trim();
      return { name, marks: marksText === '' ? null : Number(marksText), grade };
    }).filter(subject => subject.name || subject.marks !== null || subject.grade);
    const sgpa = container.querySelector('#single-sgpa').value;
    const cgpa = container.querySelector('#single-cgpa').value;
    const backlogs = container.querySelector('#single-backlogs').value;
    if (!student) return showToast('Select a student.', 'warning');
    if (!subjects.some(subject => subject.marks !== null || subject.grade) && sgpa === '' && cgpa === '' && backlogs === '') return showToast('Enter subject marks or a result metric.', 'warning');
    button.disabled = true;
    button.textContent = 'Publishing…';
    try {
      await ResultService.save({
        student,
        semester: container.querySelector('#single-semester').value.trim(),
        examName: container.querySelector('#single-exam').value.trim(),
        academicYear: container.querySelector('#single-year').value.trim(),
        sgpa, cgpa, backlogs, subjects,
        uploadedBy: user.id || user.uid
      });
      showToast('Result published successfully.', 'success');
      await render(container);
    } catch (error) {
      showToast(error.message || 'Could not publish result.', 'error');
      button.disabled = false;
      button.textContent = 'Publish this result';
    }
  });

  container.querySelector('#add-single-subject')?.addEventListener('click', () => {
    const rows = container.querySelector('#single-subject-rows');
    rows.insertAdjacentHTML('beforeend', '<div class="manual-subject-row" style="display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:8px;"><input class="form-input manual-subject-name" aria-label="Subject name" placeholder="Subject"><input class="form-input manual-subject-marks" type="number" min="0" max="100" step="0.01" aria-label="Marks" placeholder="Marks"><input class="form-input manual-subject-grade" aria-label="Grade" placeholder="Grade"><button class="btn btn-secondary remove-manual-subject" type="button" aria-label="Remove subject">×</button></div>');
    rows.querySelectorAll('.remove-manual-subject').forEach(button => { button.disabled = rows.children.length === 1; });
  });
  container.querySelector('#single-subject-rows')?.addEventListener('click', event => {
    const button = event.target.closest('.remove-manual-subject');
    if (!button || button.disabled) return;
    button.closest('.manual-subject-row').remove();
    const rows = container.querySelector('#single-subject-rows');
    rows.querySelector('.remove-manual-subject').disabled = rows.children.length === 1;
  });
}

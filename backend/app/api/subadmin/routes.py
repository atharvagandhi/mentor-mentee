"""Sub Admin oversight endpoints with no allocation or senior-role powers."""
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends

from app.core.dependencies import require_role
from app.core.exceptions import BadRequestException, ForbiddenException, LuminaException, NotFoundException
from app.core.role_claims import claims_for_account
from app.supabase.client import db, supabase_auth
from app.models.enums import UserRole
from app.repositories.base_repository import BaseRepository
from app.repositories.faculty_repository import FacultyRepository
from app.repositories.issue_repository import IssueRepository
from app.repositories.meeting_repository import MeetingRepository
from app.repositories.department_repository import DepartmentRepository
from app.repositories.student_repository import StudentRepository
from app.services.security_event_service import SecurityEventService
from app.services.working_time import add_working_hours, iso_or_none, parse_datetime
from app.services.institution_service import resolve_academic_placement
from app.utils.helpers import get_timestamp

router = APIRouter(prefix="/subadmin", tags=["Sub Admin"])
MANAGEABLE_ROLES = {"STUDENT", "FACULTY", "MENTOR"}


def _sub_admin(user=Depends(require_role(UserRole.SUB_ADMIN))):
    return user


def _event_metrics(events: list[dict]) -> dict:
    cutoff = datetime.now(timezone.utc) - timedelta(days=30)
    recent = [event for event in events if (parse_datetime(event.get("createdAt")) or datetime.min.replace(tzinfo=timezone.utc)) >= cutoff]
    actors = {event.get("actorId") for event in recent if event.get("actorId")}
    api_events = [event for event in recent if event.get("eventType") == "api_access"]
    route_counts: dict[str, int] = {}
    for event in recent:
        route = str(event.get("portalPage") or event.get("route") or "").strip()
        if route:
            route_counts[route] = route_counts.get(route, 0) + 1
    return {
        "activeUsers30d": len(actors),
        "activeMinutes30d": sum(1 for event in recent if event.get("eventType") == "active_heartbeat" and int(event.get("statusCode") or 0) < 400),
        "pageViews30d": sum(1 for event in recent if event.get("eventType") == "portal_page_view"),
        "apiRequests30d": sum(1 for event in recent if event.get("eventType") == "api_access"),
        "failedRequests30d": sum(1 for event in recent if int(event.get("statusCode") or 0) >= 400),
        "averageApiDurationMs30d": round(sum(int(event.get("durationMs") or 0) for event in api_events) / len(api_events), 1) if api_events else 0,
        "topRoutes30d": sorted(({"route": route, "events": count} for route, count in route_counts.items()), key=lambda item: item["events"], reverse=True)[:8],
        "sampleLimit": 50000,
        "sampleTruncated": len(events) >= 50000,
    }


def _follow_up_report(meetings: list[dict], issues: list[dict], faculties: list[dict], web_issues: list[dict] = None) -> dict:
    now = datetime.now(timezone.utc)
    private_reports = {}
    if db:
        try:
            private_reports = {doc.id: (doc.to_dict() or {}) for doc in db.collection("meeting_private").stream()}
        except Exception:
            private_reports = {}
    mentor_names = {str(item.get("id")): item.get("name") or item.get("email") or "Mentor" for item in faculties}
    mentor_stats: dict[str, dict] = {}
    meeting_rows = []
    completed_meetings = [meeting for meeting in meetings if str(meeting.get("status") or "").upper() == "COMPLETED"]
    for meeting in completed_meetings:
        mentor_id = str(meeting.get("mentorId") or "")
        ended_at = parse_datetime(meeting.get("endedAt") or meeting.get("completedAt") or meeting.get("updatedAt"))
        due_at = parse_datetime(meeting.get("followUpDueAt")) or add_working_hours(ended_at, 8)
        private = private_reports.get(str(meeting.get("id")), {})
        report = private.get("report") if isinstance(private.get("report"), dict) else meeting.get("report", {})
        saved_at = parse_datetime(meeting.get("followUpReportAt") or (report or {}).get("savedAt"))
        if saved_at:
            state = "ON_TIME" if due_at and saved_at <= due_at else "LATE"
        else:
            state = "OVERDUE" if due_at and now > due_at.astimezone(timezone.utc) else "PENDING"
        bucket = mentor_stats.setdefault(mentor_id, {"mentorId": mentor_id, "mentorName": mentor_names.get(mentor_id, "Unknown mentor"),
                                                     "completedMeetings": 0, "onTimeReports": 0, "lateReports": 0,
                                                     "pendingReports": 0, "overdueReports": 0})
        bucket["completedMeetings"] += 1
        bucket[{"ON_TIME": "onTimeReports", "LATE": "lateReports", "PENDING": "pendingReports", "OVERDUE": "overdueReports"}[state]] += 1
        meeting_rows.append({"meetingId": meeting.get("id"), "mentorId": mentor_id,
                             "mentorName": mentor_names.get(mentor_id, "Unknown mentor"),
                             "studentName": meeting.get("studentName") or meeting.get("studentId") or "Group meeting",
                             "endedAt": iso_or_none(ended_at), "dueAt": iso_or_none(due_at),
                             "reportAt": iso_or_none(saved_at), "status": state})

    issue_rows = []
    issue_totals = {"total": len(issues), "resolved": 0, "resolvedWithinOneWorkingDay": 0,
                    "resolvedLate": 0, "open": 0, "openOverdue": 0, "escalated": 0,
                    "escalations": 0, "escalationsResolvedWithinOneWorkingDay": 0,
                    "escalationsResolvedLate": 0, "openEscalationsOverdue": 0}
    for issue in issues:
        created_at = parse_datetime(issue.get("createdAt"))
        due_at = add_working_hours(created_at, 8)
        resolved = str(issue.get("status") or "").upper() == "RESOLVED"
        resolved_at = parse_datetime(issue.get("resolvedAt") or (issue.get("updatedAt") if resolved else None))
        escalations = issue.get("escalationHistory") if isinstance(issue.get("escalationHistory"), list) else []
        escalated = bool(escalations) or str(issue.get("status") or "").upper() == "ESCALATED"
        escalation_events = []
        if escalated:
            for entry in escalations:
                if not isinstance(entry, dict):
                    continue
                escalated_at = parse_datetime(entry.get("at") or entry.get("timestamp") or entry.get("createdAt"))
                due = add_working_hours(escalated_at, 8) if escalated_at else None
                if resolved and due and resolved_at:
                    outcome = "ON_TIME" if resolved_at <= due else "LATE"
                    issue_totals["escalationsResolvedWithinOneWorkingDay" if outcome == "ON_TIME" else "escalationsResolvedLate"] += 1
                elif not resolved and due and now > due.astimezone(timezone.utc):
                    outcome = "OVERDUE"
                    issue_totals["openEscalationsOverdue"] += 1
                else:
                    outcome = "OPEN"
                issue_totals["escalations"] += 1
                escalation_events.append({"escalatedAt": iso_or_none(escalated_at), "dueAt": iso_or_none(due), "status": outcome})
            if not escalation_events:
                # Legacy ESCALATED records with no history still appear, using the
                # best available issue timestamp and clearly flagged as estimated.
                escalated_at = parse_datetime(issue.get("updatedAt") or issue.get("createdAt"))
                due = add_working_hours(escalated_at, 8) if escalated_at else None
                outcome = "ON_TIME" if resolved and due and resolved_at and resolved_at <= due else (
                    "LATE" if resolved else "OVERDUE" if due and now > due.astimezone(timezone.utc) else "OPEN")
                issue_totals["escalations"] += 1
                if outcome == "ON_TIME": issue_totals["escalationsResolvedWithinOneWorkingDay"] += 1
                elif outcome == "LATE": issue_totals["escalationsResolvedLate"] += 1
                elif outcome == "OVERDUE": issue_totals["openEscalationsOverdue"] += 1
                escalation_events.append({"escalatedAt": iso_or_none(escalated_at), "dueAt": iso_or_none(due), "status": outcome, "estimated": True})
        last_escalation = escalation_events[-1] if escalation_events else {}
        escalation_at = parse_datetime(last_escalation.get("escalatedAt"))
        escalation_due = parse_datetime(last_escalation.get("dueAt"))
        escalation_status = last_escalation.get("status") if last_escalation else "—"
        status = "ON_TIME" if resolved and due_at and resolved_at and resolved_at <= due_at else (
            "LATE" if resolved else "OVERDUE" if due_at and now > due_at.astimezone(timezone.utc) else "OPEN")
        if resolved:
            issue_totals["resolved"] += 1
            issue_totals["resolvedWithinOneWorkingDay" if status == "ON_TIME" else "resolvedLate"] += 1
        else:
            issue_totals["open"] += 1
            if status == "OVERDUE": issue_totals["openOverdue"] += 1
        if escalated: issue_totals["escalated"] += 1
        issue_rows.append({"issueId": issue.get("id"), "title": issue.get("title") or "Issue",
                           "studentName": issue.get("studentName") or "—", "mentorId": issue.get("mentorId"),
                           "createdAt": iso_or_none(created_at), "dueAt": iso_or_none(due_at),
                           "resolvedAt": iso_or_none(resolved_at), "escalatedAt": iso_or_none(escalation_at),
                           "escalationDueAt": iso_or_none(escalation_due),
                           "escalationStatus": escalation_status,
                           "status": status,
                           "escalationLevel": issue.get("escalationLevel") or "MENTOR", "escalated": escalated,
                           "escalationEvents": escalation_events})
    meeting_rows.sort(key=lambda row: row.get("endedAt") or "", reverse=True)
    issue_rows.sort(key=lambda row: row.get("createdAt") or "", reverse=True)
    web_issue_rows = []
    web_issue_totals = {"total": len(web_issues or []), "resolvedWithinOneWorkingDay": 0, "resolvedLate": 0, "openOverdue": 0}
    for issue in web_issues or []:
        created_at = parse_datetime(issue.get("createdAt"))
        due_at = add_working_hours(created_at, 8)
        resolved = str(issue.get("status") or "").upper() == "RESOLVED"
        resolved_at = parse_datetime(issue.get("resolvedAt") or (issue.get("updatedAt") if resolved else None))
        if resolved and due_at and resolved_at and resolved_at <= due_at:
            status = "ON_TIME"
            web_issue_totals["resolvedWithinOneWorkingDay"] += 1
        elif resolved:
            status = "LATE"
            web_issue_totals["resolvedLate"] += 1
        elif due_at and now > due_at.astimezone(timezone.utc):
            status = "OVERDUE"
            web_issue_totals["openOverdue"] += 1
        else:
            status = "OPEN"
        web_issue_rows.append({"id": issue.get("id"), "title": issue.get("title") or "Web issue",
                               "createdAt": iso_or_none(created_at), "dueAt": iso_or_none(due_at),
                               "resolvedAt": iso_or_none(resolved_at), "status": status})
    web_issue_rows.sort(key=lambda row: row.get("createdAt") or "", reverse=True)
    return {"rule": "8 working hours, Monday–Friday, 09:00–17:00 Asia/Kolkata; public holidays are not configured.",
            "meetings": {"completed": len(completed_meetings),
                         "onTime": sum(1 for row in meeting_rows if row["status"] == "ON_TIME"),
                         "late": sum(1 for row in meeting_rows if row["status"] == "LATE"),
                         "pending": sum(1 for row in meeting_rows if row["status"] == "PENDING"),
                         "overdue": sum(1 for row in meeting_rows if row["status"] == "OVERDUE")},
            "issues": issue_totals,
            "mentors": sorted(mentor_stats.values(), key=lambda row: row["mentorName"].casefold()),
            "meetingRows": meeting_rows[:150], "issueRows": issue_rows[:200],
            "webIssues": web_issue_totals, "webIssueRows": web_issue_rows[:200]}


@router.get("/dashboard")
def dashboard(user=Depends(_sub_admin)):
    students = StudentRepository().get_all()
    faculty = FacultyRepository().get_all()
    issues = IssueRepository().get_all()
    meetings = MeetingRepository().get_all()
    mentors = [item for item in faculty if str(item.get("role") or "").upper() in {"FACULTY", "MENTOR"}]
    web_issues = []
    if db:
        try:
            web_issues = [{"id": doc.id, **(doc.to_dict() or {})} for doc in db.collection("web_issues").stream()]
        except Exception:
            web_issues = []
    web_issues.sort(key=lambda item: str(item.get("createdAt") or ""), reverse=True)
    usage_events = SecurityEventService.events_since(datetime.now(timezone.utc) - timedelta(days=30))
    events = SecurityEventService.recent_events(200)
    all_departments = DepartmentRepository().get_all()
    academic_departments = [item for item in all_departments if str(item.get("type") or "").upper() not in {"SCHOOL", "COLLEGE", "SECTION"}]
    valid_attendance = [float(item["attendance"]) for item in students if item.get("attendance") is not None]
    valid_cgpa = [float(item["cgpa"]) for item in students if item.get("cgpa") is not None]
    role_counts = {"STUDENT": len(students)}
    for item in faculty:
        role = str(item.get("role") or "FACULTY").upper()
        role_counts[role] = role_counts.get(role, 0) + 1
    role_counts["SUB_ADMIN"] = role_counts.get("SUB_ADMIN", 0)
    return {"counts": {"totalUsers": len(students) + len(faculty), "students": len(students),
                        "mentors": len(mentors), "faculty": sum(1 for item in faculty if str(item.get("role") or "").upper() == "FACULTY"),
                        "openIssues": sum(1 for item in issues if str(item.get("status") or "").upper() != "RESOLVED"),
                        "resolvedIssues": sum(1 for item in issues if str(item.get("status") or "").upper() == "RESOLVED"),
                        "escalatedIssues": sum(1 for item in issues if str(item.get("status") or "").upper() == "ESCALATED"),
                        "meetings": len(meetings), "completedMeetings": sum(1 for item in meetings if str(item.get("status") or "").upper() == "COMPLETED"),
                        "pendingAccounts": sum(1 for item in [*students, *faculty] if str(item.get("status") or "approved").lower() == "pending" or item.get("isApproved") is False),
                        "unassignedStudents": sum(1 for item in students if not item.get("mentorId")),
                        "highRiskStudents": sum(1 for item in students if str(item.get("riskLevel") or "").upper() == "HIGH"),
                        "lowAttendanceStudents": sum(1 for item in students if item.get("attendance") is not None and float(item["attendance"]) <= 40),
                        "averageAttendance": round(sum(valid_attendance) / len(valid_attendance), 1) if valid_attendance else 0,
                        "averageCgpa": round(sum(valid_cgpa) / len(valid_cgpa), 2) if valid_cgpa else 0,
                        "webIssues": len(web_issues),
                        "openWebIssues": sum(1 for item in web_issues if str(item.get("status") or "OPEN").upper() != "RESOLVED")},
            "usersByRole": role_counts, "usage": _event_metrics(usage_events),
            "students": students, "mentors": mentors,
            "departments": academic_departments, "classes": BaseRepository("classes").get_all(),
            "webIssues": web_issues[:300], "securityEvents": events[:200],
            "followUp": _follow_up_report(meetings, issues, faculty, web_issues)}


@router.post("/users")
def create_basic_user(data: dict, user=Depends(_sub_admin)):
    if not supabase_auth:
        raise BadRequestException("Supabase authentication is not configured")
    role = str(data.get("role") or "").upper()
    if role not in MANAGEABLE_ROLES:
        raise ForbiddenException("Sub Admin can register students, faculty, or mentors only")
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")
    name = str(data.get("name") or "").strip()
    if not name or not email or len(password) < 6:
        raise BadRequestException("Provide name, email, and password of at least 6 characters")
    if FacultyRepository().query(filters=[("email", "==", email)]) or StudentRepository().query(filters=[("email", "==", email)]):
        raise LuminaException(409, "An account with this email already exists")
    placement = resolve_academic_placement(data)
    if not placement.get("departmentId"):
        raise BadRequestException("Select a configured academic department")
    class_record = BaseRepository("classes").get_by_id(placement.get("classId")) if role == "STUDENT" and placement.get("classId") else {}
    if role == "STUDENT":
        if not placement.get("classId") or not str(data.get("enrollmentNumber") or "").strip():
            raise BadRequestException("Students need a department class and enrollment number")
        enrollment = str(data["enrollmentNumber"]).strip()
        student_repo = StudentRepository()
        if (student_repo.query(filters=[("enrollmentNumberNormalized", "==", enrollment.casefold())])
                or student_repo.query(filters=[("enrollmentNumber", "==", enrollment)])):
            raise BadRequestException("Enrollment number is already registered")
        try:
            student_year = int(data.get("year"))
            duration = int((class_record or {}).get("durationYears") or 8)
        except (TypeError, ValueError):
            raise BadRequestException("Enter a valid year for the student")
        if student_year < 1 or student_year > duration:
            raise BadRequestException(f"Student year must be between 1 and {duration}")
    else:
        student_year = None
    try:
        created = supabase_auth.create_user(email=email, password=password, display_name=name)
    except Exception as error:
        error_code = str(getattr(error, "code", "")).lower()
        error_message = str(error).lower()
        if "email" in error_code or "email" in error_message and ("exists" in error_message or "already" in error_message):
            raise LuminaException(409, "An account with this email already exists") from error
        raise
    profile = {"id": created.uid, "email": email, "name": name, "role": role,
               "department": placement.get("department"), "departmentId": placement.get("departmentId"),
               "schoolId": placement.get("schoolId"), "schoolName": placement.get("schoolName"),
               "status": "approved", "isApproved": True, "createdAt": get_timestamp(), "updatedAt": get_timestamp()}
    if role == "STUDENT":
        profile.update({"class": placement.get("class"), "classId": placement.get("classId"),
                        "year": student_year, "yearLabel": (class_record or {}).get("yearLabel"),
                        "durationYears": (class_record or {}).get("durationYears"),
                        "course": data.get("course") or (class_record or {}).get("course"),
                        "program": data.get("course") or (class_record or {}).get("course"),
                        "enrollmentNumber": data.get("enrollmentNumber"),
                        "enrollmentNumberNormalized": str(data.get("enrollmentNumber")).strip().casefold(),
                        "mentorId": None, "secondaryMentorId": None, "mentorIds": [], "cgpa": 0, "attendance": 0,
                        "attendanceStatus": "NOT_RECORDED", "riskLevel": "NOT_ASSESSED"})
    else:
        profile.update({"designation": data.get("designation") or role.title(), "employeeId": data.get("employeeId"),
                        "maxStudents": 20, "assignedStudentCount": 0})
    repository = StudentRepository() if role == "STUDENT" else FacultyRepository()
    repository.create(profile, doc_id=created.uid)
    supabase_auth.set_custom_user_claims(created.uid, claims_for_account(role, True))
    return profile


@router.put("/users/{user_id}")
def edit_basic_user(user_id: str, data: dict, user=Depends(_sub_admin)):
    student_repo, faculty_repo = StudentRepository(), FacultyRepository()
    student, faculty = student_repo.get_by_id(user_id), faculty_repo.get_by_id(user_id)
    profile = student or faculty
    if not profile or (faculty and str(faculty.get("role") or "").upper() not in MANAGEABLE_ROLES):
        raise NotFoundException("Editable student, faculty, or mentor account not found")
    allowed = {"name", "mobileNumber", "fatherContact", "rollNumber"} if student else {"name", "designation", "employeeId", "mobileNumber"}
    if not data or not set(data).issubset(allowed):
        raise BadRequestException("Only basic account details can be edited; role, department, class, and mentor assignments are protected")
    updates = {key: value for key, value in data.items() if value is not None}
    if "name" in updates and not str(updates["name"]).strip():
        raise BadRequestException("Name cannot be empty")
    updates["updatedAt"] = get_timestamp()
    (student_repo if student else faculty_repo).update(user_id, updates)
    return {**profile, **updates}


@router.get("/web-issues")
def list_web_issues(user=Depends(_sub_admin)):
    if not db:
        return []
    documents = db.collection("web_issues").stream()
    result = [{"id": doc.id, **(doc.to_dict() or {})} for doc in documents]
    return sorted(result, key=lambda item: str(item.get("createdAt") or ""), reverse=True)[:500]


@router.put("/web-issues/{issue_id}")
def update_web_issue(issue_id: str, data: dict, user=Depends(_sub_admin)):
    status = str(data.get("status") or "").upper()
    if status not in {"OPEN", "IN_PROGRESS", "RESOLVED"}:
        raise BadRequestException("Choose Open, In Progress, or Resolved")
    ref = db.collection("web_issues").document(issue_id)
    snapshot = ref.get()
    if not snapshot.exists:
        raise NotFoundException("Web issue not found")
    now = get_timestamp()
    update = {"status": status, "updatedAt": now, "updatedBy": user.get("uid")}
    if status == "RESOLVED": update["resolvedAt"] = snapshot.to_dict().get("resolvedAt") or now
    else: update["resolvedAt"] = None
    ref.update(update)
    return {"id": issue_id, **(snapshot.to_dict() or {}), **update}

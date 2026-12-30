from datetime import datetime
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends
from app.core.dependencies import get_current_user, require_role
from app.models.enums import UserRole
from app.services.report_service import ReportService
from app.services.risk_service import RiskService
from app.repositories.issue_repository import IssueRepository
from app.repositories.faculty_repository import FacultyRepository
from app.firebase.client import firebase_auth
from app.core.role_claims import claims_for_account
from app.repositories.student_repository import StudentRepository
from app.repositories.department_repository import DepartmentRepository
from app.core.exceptions import NotFoundException, ForbiddenException, BadRequestException
from app.utils.helpers import get_timestamp

from app.services.issue_service import IssueService
from app.schemas.issue import IssueEscalateRequest
from app.services.allocation_service import AllocationService
from app.services.meeting_service import MeetingService
import logging

router = APIRouter(prefix="/hod", tags=["HOD"])
logger = logging.getLogger(__name__)


def _department_scope(user: dict) -> str:
    if user.get("departmentId"):
        return f"id:{user['departmentId']}"
    department = str(user.get("department") or "")
    return f"legacy:{department}|{str(user.get('schoolId') or '')}" if department else ""


def _same_department(user: dict, record: dict) -> bool:
    user_id = user.get("departmentId")
    record_id = record.get("departmentId")
    if user_id and record_id:
        return user_id == record_id
    # Older profiles may only have the department name while newer HOD profiles
    # have a department ID. Compare the legacy placement fields in that case.
    user_department = str(user.get("department") or "").strip().casefold()
    record_department = str(record.get("department") or "").strip().casefold()
    if not user_department or user_department != record_department:
        return False
    user_school = user.get("schoolId")
    record_school = record.get("schoolId")
    if user_school and record_school:
        return user_school == record_school
    user_school_name = str(user.get("schoolName") or "").strip().casefold()
    record_school_name = str(record.get("schoolName") or "").strip().casefold()
    if user_school_name and record_school_name:
        return user_school_name == record_school_name
    # Do not combine records that identify different schools, even if one record
    # is missing its school ID. Legacy single-school records have no school data.
    return not (user_school or record_school or user_school_name or record_school_name)


def _department_records(user: dict):
    scope = _department_scope(user)
    if not scope:
        return [], []
    def load_scoped(repository):
        department_name = str(user.get("department") or "").strip()
        if user.get("departmentId") and department_name:
            # Include older profiles that have the department name but no
            # departmentId field, then enforce school/department scope below.
            records = repository.query(filters=[("departmentId", "==", user["departmentId"])])
            records += repository.query(filters=[("department", "==", department_name)])
            return list({item["id"]: item for item in records if _same_department(user, item)}.values())
        return [item for item in repository.get_by_department(scope) if _same_department(user, item)]

    students = load_scoped(StudentRepository())
    faculty = load_scoped(FacultyRepository())
    return students, faculty


def get_hod_user(user = Depends(require_role(UserRole.HOD))):
    return user


@router.get("/directory")
def get_directory(user=Depends(get_hod_user)):
    students, faculty = _department_records(user)
    return {"students": students, "faculty": faculty}


@router.get("/allocation")
def get_allocation_data(user=Depends(get_hod_user)):
    students, faculty = _department_records(user)
    mentors = [item for item in faculty if str(item.get("role") or "").upper() in {"FACULTY", "MENTOR", "HOD"}]
    departments = DepartmentRepository().get_all()
    department_id = user.get("departmentId")
    department_name = str(user.get("department") or "").strip().casefold()
    departments = [item for item in departments if
        (department_id and item.get("id") == department_id)
        or (department_name and str(item.get("name") or "").strip().casefold() == department_name
            and (not user.get("schoolId") or item.get("schoolId") == user.get("schoolId")))]
    return {"students": students, "mentors": mentors, "departments": departments}


@router.post("/allocation/assign")
def assign_students(data: dict, user=Depends(get_hod_user)):
    student_ids = list(dict.fromkeys(str(item) for item in data.get("studentIds", []) if item))
    mentor_id = str(data.get("mentorId") or "")
    is_secondary = data.get("isSecondary") is True
    if not student_ids or len(student_ids) > 50 or not mentor_id:
        raise BadRequestException("Select between 1 and 50 students and a mentor")
    student_repo = StudentRepository()
    faculty_repo = FacultyRepository()
    mentor = faculty_repo.get_by_id(mentor_id)
    if not mentor or not _same_department(user, mentor):
        raise ForbiddenException("You can only assign mentors within your department")
    if not AllocationService._eligible_mentor(mentor):
        raise BadRequestException("Selected user is not eligible to mentor students")
    students = [student_repo.get_by_id(student_id) for student_id in student_ids]
    if any(not student for student in students):
        raise NotFoundException("One or more selected students could not be found")
    if any(not _same_department(user, student) for student in students):
        raise ForbiddenException("You can only assign students within your department")
    field = "secondaryMentorId" if is_secondary else "mentorId"
    changes = [student for student in students if student.get(field) != mentor_id]
    if int(mentor.get("assignedStudentCount") or 0) + len(changes) > int(mentor.get("maxStudents") or 20):
        raise BadRequestException("Selected mentor does not have enough capacity for this batch")
    for student in students:
        if (student.get("mentorId") if is_secondary else student.get("secondaryMentorId")) == mentor_id:
            raise BadRequestException("Primary and secondary mentors must be different")
    if is_secondary:
        for student in changes:
            previous_id = student.get(field)
            student_repo.update(student["id"], {
                field: mentor_id,
                "mentorIds": list(dict.fromkeys([student.get("mentorId"), mentor_id] if student.get("mentorId") else [mentor_id])),
                "updatedAt": get_timestamp(),
            })
            if previous_id and previous_id != mentor_id:
                previous = faculty_repo.get_by_id(previous_id)
                if previous:
                    faculty_repo.update(previous_id, {"assignedStudentCount": max(0, int(previous.get("assignedStudentCount") or 0) - 1)})
            faculty_repo.update(mentor_id, {"assignedStudentCount": int(mentor.get("assignedStudentCount") or 0) + 1})
            mentor["assignedStudentCount"] = int(mentor.get("assignedStudentCount") or 0) + 1
    else:
        service = AllocationService()
        department_records = DepartmentRepository().get_all()
        for student in changes:
            service.manual_allocate(student["id"], mentor_id, department_records)
            mentor["assignedStudentCount"] = int(mentor.get("assignedStudentCount") or 0) + 1
    return {"status": "success", "allocated": len(changes)}


@router.post("/allocation/auto-allocate")
def auto_allocate_department(user=Depends(get_hod_user)):
    scope = _department_scope(user)
    if not scope:
        raise BadRequestException("Your HOD account is missing a department assignment")
    return AllocationService().auto_allocate(scope)


@router.post("/allocation/unassign")
def unassign_department_students(user=Depends(get_hod_user)):
    students, faculty = _department_records(user)
    faculty_by_id = {item["id"]: item for item in faculty}
    changed = 0
    for student in students:
        primary = student.get("mentorId")
        secondary = student.get("secondaryMentorId")
        if not primary and not secondary:
            continue
        StudentRepository().update(student["id"], {
            "mentorId": None,
            "secondaryMentorId": None,
            "mentorIds": [],
            "updatedAt": get_timestamp(),
        })
        for mentor_id in {primary, secondary} - {None, ""}:
            mentor = faculty_by_id.get(mentor_id)
            if mentor:
                mentor["assignedStudentCount"] = max(0, int(mentor.get("assignedStudentCount") or 0) - 1)
                FacultyRepository().update(mentor_id, {"assignedStudentCount": mentor["assignedStudentCount"]})
        changed += 1
    return {"status": "success", "unassigned": changed}


@router.put("/students/{student_id}/unassign")
def unassign_student(student_id: str, data: dict = None, user=Depends(get_hod_user)):
    student_repo = StudentRepository()
    faculty_repo = FacultyRepository()
    student = student_repo.get_by_id(student_id)
    if not student:
        raise NotFoundException("Student not found")
    if not _same_department(user, student):
        raise ForbiddenException("You can only update students in your department")
    which = str((data or {}).get("which") or "all").lower()
    if which not in {"all", "primary", "secondary"}:
        raise BadRequestException("Invalid mentor assignment type")
    updates = {"updatedAt": get_timestamp()}
    mentor_ids = set()
    if which in {"all", "primary"} and student.get("mentorId"):
        mentor_ids.add(student["mentorId"])
        updates["mentorId"] = None
    if which in {"all", "secondary"} and student.get("secondaryMentorId"):
        mentor_ids.add(student["secondaryMentorId"])
        updates["secondaryMentorId"] = None
    next_primary = None if which in {"all", "primary"} else student.get("mentorId")
    next_secondary = None if which in {"all", "secondary"} else student.get("secondaryMentorId")
    updates["mentorIds"] = list(dict.fromkeys(item for item in (next_primary, next_secondary) if item))
    student_repo.update(student_id, updates)
    for mentor_id in mentor_ids:
        mentor = faculty_repo.get_by_id(mentor_id)
        if mentor:
            faculty_repo.update(mentor_id, {"assignedStudentCount": max(0, int(mentor.get("assignedStudentCount") or 0) - 1)})
    return {"status": "success", "studentId": student_id}

@router.get("/dashboard")
def get_dashboard(user = Depends(get_hod_user), report_service: ReportService = Depends()):
    report = report_service.get_dashboard_stats(UserRole.HOD.value, user['uid'], _department_scope(user))
    department_id = str(user.get("departmentId") or "").strip()
    if not department_id:
        report["monthlyMeetingTarget"] = {"monthlyMinimum": 0, "error": "Department is not configured"}
        return report
    service = MeetingService()
    settings_ref = service.meeting_repo.db.collection("settings").document(f"meeting_targets_{department_id}")
    settings_doc = settings_ref.get()
    target_data = settings_doc.to_dict() or {} if settings_doc.exists else {}
    period = datetime.now(ZoneInfo("Asia/Kolkata")).date().replace(day=1)
    if period.month == 1:
        previous_year, previous_month = period.year - 1, 12
    else:
        previous_year, previous_month = period.year, period.month - 1
    now = datetime.now(ZoneInfo("Asia/Kolkata"))
    # Allow three calendar days for late entry of prior-month meetings before
    # issuing the fixed, idempotent shortfall notification to the HOD.
    if now.day > 3 and int(target_data.get("monthlyMinimum") or 0) > 0:
        service.check_monthly_target_shortfalls(department_id, previous_year, previous_month)
    report["monthlyMeetingTarget"] = {
        "monthlyMinimum": int(target_data.get("monthlyMinimum") or 0),
        "departmentId": department_id,
        "updatedAt": target_data.get("updatedAt"),
        "previousPeriod": f"{previous_year:04d}-{previous_month:02d}",
    }
    return report


@router.put("/meeting-target")
def update_meeting_target(data: dict, user=Depends(get_hod_user)):
    department_id = str(user.get("departmentId") or "").strip()
    if not department_id:
        raise BadRequestException("Your HOD account needs a configured department before setting meeting targets")
    try:
        monthly_minimum = int(data.get("monthlyMinimum"))
    except (TypeError, ValueError):
        raise BadRequestException("Enter a whole number for the monthly meeting target")
    if monthly_minimum < 0 or monthly_minimum > 100:
        raise BadRequestException("Monthly meeting target must be between 0 and 100")
    ref = MeetingService().meeting_repo.db.collection("settings").document(f"meeting_targets_{department_id}")
    ref.set({"monthlyMinimum": monthly_minimum, "departmentId": department_id,
             "department": user.get("department"), "updatedBy": user.get("uid"),
             "updatedAt": get_timestamp()}, merge=True)
    return {"monthlyMinimum": monthly_minimum, "departmentId": department_id}


@router.get("/meeting-target")
def get_meeting_target(user=Depends(get_hod_user)):
    department_id = str(user.get("departmentId") or "").strip()
    if not department_id:
        return {"monthlyMinimum": 0, "departmentId": None}
    ref = MeetingService().meeting_repo.db.collection("settings").document(f"meeting_targets_{department_id}")
    snapshot = ref.get()
    data = snapshot.to_dict() or {} if snapshot.exists else {}
    return {"monthlyMinimum": int(data.get("monthlyMinimum") or 0), "departmentId": department_id,
            "updatedAt": data.get("updatedAt")}

@router.get("/risk-students")
def get_risk_students(user = Depends(get_hod_user), risk_service: RiskService = Depends()):
    return risk_service.get_high_risk_students(_department_scope(user))

@router.get("/escalations")
def get_escalations(user = Depends(get_hod_user)):
    issue_repo = IssueRepository()
    student_repo = StudentRepository()
    issues = issue_repo.get_escalated('HOD')
    visible = []
    for issue in issues:
        placement = issue
        student_id = issue.get('studentId')
        if student_id and not issue.get('departmentId'):
            student = student_repo.get_by_id(student_id)
            placement = {**issue, **(student or {})}
        if _same_department(user, placement):
            visible.append(issue)
    return visible

@router.put("/issues/{issue_id}/escalate")
def escalate_issue(issue_id: str, data: IssueEscalateRequest, user = Depends(get_hod_user), issue_service: IssueService = Depends()):
    issue = IssueRepository().get_by_id(issue_id)
    if not issue:
        raise NotFoundException("Issue not found")
    student_id = issue.get('studentId')
    student = StudentRepository().get_by_id(student_id) if student_id else None
    placement = issue if issue.get('departmentId') else {**issue, **(student or {})}
    if not _same_department(user, placement) or issue.get('escalationLevel') != 'HOD':
        raise ForbiddenException("You can only escalate issues assigned to your department")
    if data.targetLevel.value != 'DEAN':
        raise BadRequestException("HODs can escalate issues only to the dean")
    return issue_service.escalate_issue(issue_id, user['uid'], data.reason, data.targetLevel)

@router.put("/issues/{issue_id}")
def update_issue(issue_id: str, data: dict, user = Depends(get_hod_user), issue_service: IssueService = Depends()):
    issue = IssueRepository().get_by_id(issue_id)
    if not issue:
        raise NotFoundException("Issue not found")
    student_id = issue.get('studentId')
    student = StudentRepository().get_by_id(student_id) if student_id else None
    placement = issue if issue.get('departmentId') else {**issue, **(student or {})}
    if not _same_department(user, placement) or issue.get('escalationLevel') != 'HOD':
        raise ForbiddenException("You can only update issues in your department")
    allowed_fields = {"status", "resolution", "actionTaken", "updatedAt"}
    if not set(data).issubset(allowed_fields):
        raise BadRequestException("Unsupported issue fields")
    if data.get('status') == 'RESOLVED':
        return issue_service.resolve_issue(issue_id, data.get('resolution', 'Resolved by HOD'))
    return issue_service.update_issue(issue_id, data)

@router.get("/mentors")
def get_mentors(user = Depends(get_hod_user)):
    faculty_repo = FacultyRepository()
    scope = _department_scope(user)
    if scope:
        return faculty_repo.get_by_department(scope)
    return []


@router.put("/faculty/{faculty_id}/approve")
def approve_faculty(faculty_id: str, user=Depends(get_hod_user)):
    faculty_repo = FacultyRepository()
    profile = faculty_repo.get_by_id(faculty_id)
    if not profile:
        raise NotFoundException("Faculty account not found")
    if not _same_department(user, profile):
        raise ForbiddenException("You can only approve faculty in your department")
    if profile.get("role") != UserRole.FACULTY.value or profile.get("status") != "pending":
        raise BadRequestException("Only pending faculty accounts can be approved by an HOD")
    if not firebase_auth:
        raise BadRequestException("Firebase authentication is not configured")

    updated_at = get_timestamp()
    faculty_repo.update(faculty_id, {"status": "approved", "isApproved": True, "updatedAt": updated_at})
    firebase_auth.set_custom_user_claims(faculty_id, claims_for_account(UserRole.FACULTY.value, True))
    try:
        AllocationService().auto_allocate(_department_scope(user))
    except Exception:
        logger.exception("Could not allocate unassigned students after approving faculty %s", faculty_id)
    return {**profile, "status": "approved", "isApproved": True, "updatedAt": updated_at}

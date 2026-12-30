"""Department-scoped tools for department coordinators."""
from fastapi import APIRouter, Depends

from app.core.dependencies import require_role
from app.core.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.core.role_claims import claims_for_account
from app.supabase.client import supabase_auth
from app.models.enums import UserRole
from app.repositories.base_repository import BaseRepository
from app.repositories.department_repository import DepartmentRepository
from app.repositories.faculty_repository import FacultyRepository
from app.repositories.student_repository import StudentRepository
from app.services.allocation_service import AllocationService
from app.services.institution_service import resolve_academic_placement, same_department
from app.utils.helpers import get_timestamp

router = APIRouter(prefix="/coordinator", tags=["Department Coordinator"])


def _coordinator(user=Depends(require_role(UserRole.DEPARTMENT_COORDINATOR))):
    if not user.get("departmentId") and not user.get("department"):
        raise ForbiddenException("Your coordinator account is not assigned to a department")
    return user


def _in_scope(user: dict, record: dict) -> bool:
    departments = DepartmentRepository().get_all()
    return same_department(user, record, departments)


def _scope(user: dict) -> str:
    return f"id:{user['departmentId']}" if user.get("departmentId") else f"legacy:{user.get('department')}|{user.get('schoolId') or ''}"


@router.get("/overview")
def overview(user=Depends(_coordinator)):
    students = StudentRepository().get_by_department(_scope(user))
    faculty = FacultyRepository().get_by_department(_scope(user))
    classes = BaseRepository("classes").query_department_scope(_scope(user))
    academic_settings = BaseRepository("settings").get_by_id("academics") or {}
    mentors = [item for item in faculty if str(item.get("role") or "").upper() in {"FACULTY", "MENTOR", "HOD"}]
    return {"department": {"id": user.get("departmentId"), "name": user.get("department"), "schoolId": user.get("schoolId"), "schoolName": user.get("schoolName")},
            "students": students, "faculty": faculty, "mentors": mentors, "classes": classes,
            "courses": academic_settings.get("courses", [])}


@router.post("/classes")
def create_class(data: dict, user=Depends(_coordinator)):
    class_name = str(data.get("className") or "").strip()
    if not class_name:
        raise BadRequestException("Class name is required")
    course_name = str(data.get("course") or "").strip()
    class_year = str(data.get("year") or "").strip()
    if not course_name or not class_year:
        raise BadRequestException("Choose a configured course and enter the class year")
    repository = BaseRepository("classes")
    existing = repository.query_department_scope(_scope(user))
    duplicate = any(str(item.get("className") or "").strip().casefold() == class_name.casefold()
                    and str(item.get("course") or "").strip().casefold() == str(data.get("course") or "").strip().casefold()
                    and str(item.get("year") or "").strip().casefold() == str(data.get("year") or "").strip().casefold()
                    for item in existing)
    if duplicate:
        raise BadRequestException("A class with this name, course, and year already exists in your department")
    duration_years = None
    settings = BaseRepository("settings").get_by_id("academics") or {}
    if course_name:
        configured = next((item for item in settings.get("courses", [])
                           if str(item.get("name") or "").strip().casefold() == course_name.casefold()), None)
        if not configured:
            raise BadRequestException("Choose a course configured by Admin in Academic Settings")
        try:
            duration_years = int(configured.get("durationYears"))
        except (TypeError, ValueError):
            raise BadRequestException("The selected course has no valid configured duration")
        if duration_years < 1 or duration_years > 8:
            raise BadRequestException("The selected course duration must be between 1 and 8 years")
    record = {"className": class_name, "department": user.get("department"), "departmentId": user.get("departmentId"),
              "schoolId": user.get("schoolId"), "schoolName": user.get("schoolName"),
              "course": course_name or None, "durationYears": duration_years,
              "semesterCount": duration_years * 2 if duration_years else None, "semesterDurationMonths": 6,
              "year": class_year,
              "createdAt": get_timestamp(), "createdBy": user.get("uid")}
    record["id"] = repository.create(record)
    return record


@router.post("/users")
def create_department_user(data: dict, user=Depends(_coordinator)):
    if not supabase_auth:
        raise BadRequestException("Supabase authentication is not configured")
    role = str(data.get("role") or "").strip().upper()
    if role not in {"STUDENT", "FACULTY", "MENTOR"}:
        raise BadRequestException("Coordinators can create students, faculty, and mentors")
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")
    name = str(data.get("name") or "").strip()
    if not name or not email or len(password) < 6:
        raise BadRequestException("Name, valid email, and password of at least 6 characters are required")
    placement = resolve_academic_placement({**data, "department": user.get("department"),
                                             "departmentId": user.get("departmentId"),
                                             "schoolId": user.get("schoolId"),
                                             "schoolName": user.get("schoolName")})
    if placement.get("departmentId") != user.get("departmentId") and user.get("departmentId"):
        raise ForbiddenException("You can only create accounts in your assigned department")
    if role == "STUDENT" and placement.get("classId"):
        class_record = BaseRepository("classes").get_by_id(placement["classId"])
        if not class_record or not _in_scope(user, class_record):
            raise ForbiddenException("Select a class in your department")
    elif role == "STUDENT":
        raise BadRequestException("Select a class in your department before creating a student")
    if role == "STUDENT":
        enrollment = str(data.get("enrollmentNumber") or "").strip()
        if not enrollment:
            raise BadRequestException("Enrollment number is required for students")
        try:
            student_year = int(data.get("year"))
        except (TypeError, ValueError):
            raise BadRequestException("A valid student year is required")
        duration = int(class_record.get("durationYears") or 8)
        if student_year < 1 or student_year > duration:
            raise BadRequestException(f"Student year must be between 1 and {duration}")
        class_year_raw = str(class_record.get("year") or "").strip().upper()
        class_year = int(class_year_raw) if class_year_raw.isdigit() else {
            "FY": 1, "FIRST": 1, "FIRST YEAR": 1, "SY": 2, "SECOND": 2,
            "SECOND YEAR": 2, "TY": 3, "THIRD": 3, "THIRD YEAR": 3,
            "LY": 4, "FINAL": 4, "FINAL YEAR": 4, "FOURTH YEAR": 4,
        }.get(class_year_raw)
        if class_year and class_year != student_year:
            raise BadRequestException("Student year must match the selected class")
        student_repo = StudentRepository()
        if (student_repo.query(filters=[("enrollmentNumberNormalized", "==", enrollment.casefold())])
                or student_repo.query(filters=[("enrollmentNumber", "==", enrollment)])):
            raise BadRequestException("Enrollment number is already registered")
    created = supabase_auth.create_user(email=email, password=password, display_name=name)
    profile = {"id": created.uid, "email": email, "name": name, "role": role,
               "department": placement.get("department"), "departmentId": placement.get("departmentId"),
               "schoolId": placement.get("schoolId"), "schoolName": placement.get("schoolName"),
               "status": "approved", "isApproved": True, "createdAt": get_timestamp(), "updatedAt": get_timestamp()}
    if role == "STUDENT":
        profile.update({"class": placement.get("class"), "classId": placement.get("classId"),
                        "year": student_year, "yearLabel": class_record.get("yearLabel") or data.get("yearLabel"),
                        "course": data.get("course") or class_record.get("course"), "program": data.get("course") or class_record.get("course"),
                        "durationYears": class_record.get("durationYears"),
                        "enrollmentNumber": data.get("enrollmentNumber"),
                        "enrollmentNumberNormalized": str(data.get("enrollmentNumber") or "").strip().casefold() or None,
                        "rollNumber": data.get("rollNumber"), "mobileNumber": data.get("mobileNumber"),
                        "fatherContact": str(data.get("fatherContact") or "").strip()[:30],
                        "mentorId": None, "secondaryMentorId": None, "mentorIds": [],
                        "academicStanding": "CURRENT", "yearDown": False, "yearRepeatCount": 0,
                        "academicProgressHistory": [], "cgpa": 0, "attendance": 0,
                        "attendanceStatus": "NOT_RECORDED", "riskLevel": "NOT_ASSESSED"})
    else:
        profile.update({"designation": data.get("designation") or role.title(), "employeeId": data.get("employeeId"),
                        "maxStudents": int(data.get("maxStudents") or 20), "assignedStudentCount": 0})
    repository = StudentRepository() if role == "STUDENT" else FacultyRepository()
    repository.create(profile, doc_id=created.uid)
    supabase_auth.set_custom_user_claims(created.uid, claims_for_account(role, True))
    if role in {"FACULTY", "MENTOR"}:
        try:
            AllocationService().auto_allocate(_scope(user))
        except Exception:
            pass
    return profile


@router.post("/allocate")
def allocate(data: dict, user=Depends(_coordinator)):
    student_id = str(data.get("studentId") or "")
    mentor_id = str(data.get("mentorId") or "")
    student = StudentRepository().get_by_id(student_id)
    mentor = FacultyRepository().get_by_id(mentor_id)
    if not student or not mentor:
        raise NotFoundException("Student or mentor not found")
    if not _in_scope(user, student) or not _in_scope(user, mentor):
        raise ForbiddenException("You can only allocate students and mentors in your department")
    return AllocationService().manual_allocate(student_id, mentor_id, DepartmentRepository().get_all())


@router.post("/unassign")
def unassign(data: dict, user=Depends(_coordinator)):
    student_id = str(data.get("studentId") or "")
    student_repo = StudentRepository()
    faculty_repo = FacultyRepository()
    student = student_repo.get_by_id(student_id)
    if not student:
        raise NotFoundException("Student not found")
    if not _in_scope(user, student):
        raise ForbiddenException("You can only update students in your department")
    mentor_ids = {student.get("mentorId"), student.get("secondaryMentorId")} - {None, ""}
    student_repo.update(student_id, {"mentorId": None, "secondaryMentorId": None, "mentorIds": [], "updatedAt": get_timestamp()})
    for mentor_id in mentor_ids:
        mentor = faculty_repo.get_by_id(mentor_id)
        if mentor:
            faculty_repo.update(mentor_id, {"assignedStudentCount": max(0, int(mentor.get("assignedStudentCount") or 0) - 1)})
    return {"status": "success", "studentId": student_id}


@router.post("/auto-allocate")
def auto_allocate(user=Depends(_coordinator)):
    return AllocationService().auto_allocate(_scope(user))

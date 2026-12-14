from app.repositories.student_repository import StudentRepository
from app.repositories.faculty_repository import FacultyRepository
from app.repositories.meeting_repository import MeetingRepository
from app.repositories.issue_repository import IssueRepository
from app.repositories.action_item_repository import ActionItemRepository
from app.core.exceptions import BadRequestException, NotFoundException

class StudentService:
    def __init__(self):
        self.student_repo = StudentRepository()
        self.faculty_repo = FacultyRepository()
        self.meeting_repo = MeetingRepository()
        self.issue_repo = IssueRepository()
        self.task_repo = ActionItemRepository()

    def get_profile(self, student_id: str):
        profile = self.student_repo.get_by_id(student_id)
        if not profile:
            raise NotFoundException("Student not found")
        return profile

    def update_profile(self, student_id: str, data):
        updates = data.dict(exclude_unset=True)
        if 'enrollmentNumber' in updates:
            enrollment = str(updates['enrollmentNumber'] or '').strip()
            normalized = enrollment.casefold()
            if normalized:
                matches = self.student_repo.query(filters=[('enrollmentNumberNormalized', '==', normalized)])
                matches.extend(self.student_repo.query(filters=[('enrollmentNumber', '==', enrollment)]))
                if any(student.get('id') != student_id for student in matches):
                    raise BadRequestException('This PRN or enrollment number is already in use')
            updates['enrollmentNumber'] = enrollment
            updates['enrollmentNumberNormalized'] = normalized or None
        self.student_repo.update(student_id, updates)
        return self.get_profile(student_id)

    def get_mentor(self, student_id: str):
        profile = self.get_profile(student_id)
        mentor_id = profile.get('mentorId')
        if mentor_id:
            return self.faculty_repo.get_by_id(mentor_id)
        return None

    def get_dashboard(self, student_id: str):
        profile = self.get_profile(student_id)
        mentor = self.get_mentor(student_id)
        meetings = []
        for meeting in self.meeting_repo.get_by_student(student_id):
            safe = dict(meeting)
            for field in ('aiNotes', 'report', 'transcript', 'extractedSentences', 'confidentialObservations'):
                safe.pop(field, None)
            notes = safe.get('notes')
            if isinstance(notes, dict):
                notes = dict(notes)
                for field in ('confidentialObservations', 'confidentialNotes', 'transcript', 'extractedSentences'):
                    notes.pop(field, None)
                safe['notes'] = notes
            meetings.append(safe)
        tasks = self.task_repo.get_by_student(student_id)
        issues = self.issue_repo.get_by_student(student_id)
        
        return {
            "profile": profile,
            "mentor": mentor,
            "meetings": meetings,
            "tasks": tasks,
            "issues": issues
        }

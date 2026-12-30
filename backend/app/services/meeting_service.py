"""
Business logic for scheduling, status transitions, and sessions
"""
from app.repositories.meeting_repository import MeetingRepository
from app.services.notification_service import NotificationService
from app.models.enums import MeetingStatus, NotificationType, UserRole
from app.utils.helpers import get_timestamp
from app.services.working_time import add_working_hours, iso_or_none
from app.repositories.faculty_repository import FacultyRepository
from app.core.exceptions import NotFoundException, BadRequestException
import uuid

class MeetingService:
    def __init__(self):
        self.meeting_repo = MeetingRepository()
        self.notification_service = NotificationService()

    def check_monthly_target_shortfalls(self, department_id: str, year: int, month: int) -> dict:
        """Return mentor counts for a department and notify its HODs once per month."""
        try:
            settings_doc = self.meeting_repo.db.collection("settings").document(f"meeting_targets_{department_id}").get()
            target_data = settings_doc.to_dict() or {} if settings_doc.exists else {}
            target = int(target_data.get("monthlyMinimum") or 0)
            if target <= 0:
                return {"monthlyMinimum": 0, "period": f"{year:04d}-{month:02d}", "mentors": []}
            faculty_repo = FacultyRepository()
            mentors = faculty_repo.get_by_department(f"id:{department_id}")
            mentors = [item for item in mentors if str(item.get("role") or "").upper() in {"FACULTY", "MENTOR"}
                       and str(item.get("status") or "approved").lower() == "approved" and item.get("isApproved", True) is not False]
            start = f"{year:04d}-{month:02d}-01"
            end_year, end_month = (year + 1, 1) if month == 12 else (year, month + 1)
            end = f"{end_year:04d}-{end_month:02d}-01"
            all_meetings = self.meeting_repo.get_all()
            counts = {}
            mentor_ids = {str(item.get("id")) for item in mentors}
            for item in all_meetings:
                ended = str(item.get("endedAt") or item.get("completedAt") or "")
                mentor_id = str(item.get("mentorId") or "")
                if (str(item.get("status") or "").upper() == MeetingStatus.COMPLETED.value
                        and mentor_id in mentor_ids and start <= ended[:10] < end):
                    counts[mentor_id] = counts.get(mentor_id, 0) + 1
            shortfalls = [{"mentorId": item.get("id"), "mentorName": item.get("name") or item.get("email") or "Mentor",
                           "completed": counts.get(str(item.get("id")), 0), "required": target,
                           "remaining": max(0, target - counts.get(str(item.get("id")), 0))}
                          for item in mentors if counts.get(str(item.get("id")), 0) < target]
            hods = [item for item in faculty_repo.get_by_department(f"id:{department_id}")
                    if str(item.get("role") or "").upper() == UserRole.HOD.value and item.get("id")]
            for shortfall in shortfalls:
                for hod in hods:
                    notification_id = f"monthly_meeting_shortfall_{shortfall['mentorId']}_{year}_{month:02d}_{hod['id']}"
                    self.notification_service.create_notification_once(
                        user_id=hod["id"], notif_type="MONTHLY_MEETING_SHORTFALL",
                        title="Monthly mentor meeting target missed",
                        message=f"{shortfall['mentorName']} completed {shortfall['completed']} of {target} required meetings for {year}-{month:02d} ({shortfall['remaining']} short).",
                        related_id=f"{shortfall['mentorId']}_{year}_{month:02d}", notification_id=notification_id)
            return {"monthlyMinimum": target, "period": f"{year:04d}-{month:02d}", "mentors": shortfalls}
        except Exception:
            # Operational monitoring must not block dashboard or meeting actions.
            return {"monthlyMinimum": 0, "period": f"{year:04d}-{month:02d}", "mentors": [], "notificationError": True}

    def request_meeting(self, student_id: str, student_name: str, mentor_id: str, data):
        meeting_data = data.dict()
        meeting_data.update({
            'studentId': student_id,
            'mentorId': mentor_id,
            'status': MeetingStatus.REQUESTED.value,
            'createdAt': get_timestamp()
        })
        meeting_id = self.meeting_repo.create(meeting_data)
        
        self.notification_service.create_notification(
            user_id=mentor_id,
            notif_type=NotificationType.MEETING_SCHEDULED.value,
            title="New Meeting Request",
            message=f"{student_name} has requested a meeting.",
            related_id=meeting_id
        )
        return self.meeting_repo.get_by_id(meeting_id)

    def approve_meeting(self, mentor_id: str, meeting_id: str, scheduled_at: str):
        meeting = self.meeting_repo.get_by_id(meeting_id)
        if not meeting or meeting.get('mentorId') != mentor_id:
            raise NotFoundException("Meeting not found")
            
        self.meeting_repo.update(meeting_id, {
            'status': MeetingStatus.APPROVED.value,
            'scheduledAt': scheduled_at,
            'updatedAt': get_timestamp()
        })
        
        self.notification_service.create_notification(
            user_id=meeting['studentId'],
            notif_type=NotificationType.MEETING_SCHEDULED.value,
            title="Meeting Approved",
            message=f"Your meeting has been approved and scheduled for {scheduled_at}.",
            related_id=meeting_id
        )
        return self.meeting_repo.get_by_id(meeting_id)

    def reject_meeting(self, mentor_id: str, meeting_id: str, reason: str):
        meeting = self.meeting_repo.get_by_id(meeting_id)
        if not meeting or meeting.get('mentorId') != mentor_id:
            raise NotFoundException("Meeting not found")
            
        self.meeting_repo.update(meeting_id, {
            'status': MeetingStatus.REJECTED.value,
            'rejectionReason': reason,
            'updatedAt': get_timestamp()
        })
        
        self.notification_service.create_notification(
            user_id=meeting['studentId'],
            notif_type=NotificationType.SYSTEM_ALERT.value,
            title="Meeting Rejected",
            message=f"Your meeting request was rejected: {reason}",
            related_id=meeting_id
        )
        return self.meeting_repo.get_by_id(meeting_id)

    def start_meeting(self, meeting_id: str, user_id: str):
        meeting = self.meeting_repo.get_by_id(meeting_id)
        if not meeting or meeting.get("mentorId") != user_id:
            raise NotFoundException("Meeting not found")
        if meeting.get("status") not in {
            MeetingStatus.APPROVED.value,
            MeetingStatus.SCHEDULED.value,
            MeetingStatus.ONGOING.value,
            MeetingStatus.IN_PROGRESS.value,
        }:
            raise BadRequestException("Only approved meetings can be started")
        room_id = meeting.get("roomId") or str(uuid.uuid4())
        updates = {
            'status': MeetingStatus.ONGOING.value,
            'roomId': room_id,
        }
        if meeting.get("status") not in {MeetingStatus.ONGOING.value, MeetingStatus.IN_PROGRESS.value}:
            updates['startedAt'] = get_timestamp()
        self.meeting_repo.update(meeting_id, updates)
        return {"roomId": room_id}

    def end_meeting(self, meeting_id: str, user_id: str):
        meeting = self.meeting_repo.get_by_id(meeting_id)
        if not meeting or meeting.get("mentorId") != user_id:
            raise NotFoundException("Meeting not found")
        if meeting.get("status") == MeetingStatus.COMPLETED.value:
            return meeting
        if meeting.get("status") not in {
            MeetingStatus.APPROVED.value,
            MeetingStatus.SCHEDULED.value,
            MeetingStatus.ONGOING.value,
            MeetingStatus.IN_PROGRESS.value,
        }:
            raise BadRequestException("Only an approved or active meeting can be ended")
        ended_at = get_timestamp()
        self.meeting_repo.update(meeting_id, {
            'status': MeetingStatus.COMPLETED.value,
            'endedAt': ended_at,
            'followUpDueAt': iso_or_none(add_working_hours(ended_at, 8)),
        })
        completed = self.meeting_repo.get_by_id(meeting_id)
        if completed:
            try:
                from datetime import datetime
                from zoneinfo import ZoneInfo
                local_now = datetime.now(ZoneInfo("Asia/Kolkata"))
                if local_now.day > 3:
                    mentor = FacultyRepository().get_by_id(str(completed.get("mentorId") or "")) or {}
                    department_id = str(mentor.get("departmentId") or "").strip()
                    if department_id:
                        previous_year, previous_month = ((local_now.year - 1, 12) if local_now.month == 1
                                                          else (local_now.year, local_now.month - 1))
                        self.check_monthly_target_shortfalls(department_id, previous_year, previous_month)
            except Exception:
                pass
        return completed

    def add_notes(self, meeting_id: str, notes_data):
        self.meeting_repo.update(meeting_id, {
            'notes': notes_data.notes,
            'updatedAt': get_timestamp()
        })
        return self.meeting_repo.get_by_id(meeting_id)

    def get_meetings_for_user(self, user_id: str, role: str):
        if role in ['FACULTY', 'HOD', 'DEAN']:
            return self.meeting_repo.get_by_mentor(user_id)
        return self.meeting_repo.get_by_student(user_id)

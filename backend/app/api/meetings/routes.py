import os
import base64
import hashlib
import hmac
import json
import logging
import re
import time
from datetime import datetime
from fastapi import APIRouter, Depends, UploadFile, File, Form, HTTPException, Request
from fastapi.responses import FileResponse, Response
from google.cloud.firestore_v1.base_query import FieldFilter
from app.core.dependencies import get_current_user
from app.core.rate_limit import enforce_rate_limit
from app.api.ai.routes import ChatMessage, ChatRequest, execute_ai_chat, transcribe_audio_bytes
from app.services.meeting_service import MeetingService
from app.services.drive_service import DriveService
from app.services.supabase_storage_service import SupabaseStorageService
from app.repositories.meeting_repository import MeetingRepository
from app.firebase.client import firebase_auth
from app.core.exceptions import NotFoundException, ForbiddenException, ServiceUnavailableException, BadRequestException
from app.schemas.ai_notes import AINotesRequest
from app.utils.helpers import get_timestamp
from app.config import settings
from app.services.allocation_service import AllocationService
from app.services.intervention_service import ensure_student_support_meeting, support_signals
from firebase_admin import firestore as admin_firestore
from uuid import uuid4
import httpx

router = APIRouter(prefix="/meetings", tags=["Meetings"])
logger = logging.getLogger(__name__)
MAX_MEETING_TRANSCRIPTION_BYTES = 25 * 1024 * 1024


@router.get("/ice-servers")
async def get_meeting_ice_servers(user=Depends(get_current_user)):
    """Return public STUN servers and TURN credentials when configured."""
    ice_servers = [
        {"urls": "stun:stun.cloudflare.com:3478"},
        {"urls": "stun:stun.l.google.com:19302"},
        {"urls": "stun:stun1.l.google.com:19302"},
        {"urls": "stun:stun.nextcloud.com:443"},
    ]
    urls = [value.strip() for value in settings.TURN_URLS.split(",") if value.strip()]
    secret = settings.TURN_SHARED_SECRET.strip()
    static_credential = settings.TURN_CREDENTIAL.strip()
    if urls and secret:
        username = f"{int(time.time()) + 3600}:{settings.TURN_USERNAME.strip() or user['uid']}"
        credential = base64.b64encode(
            hmac.new(secret.encode("utf-8"), username.encode("utf-8"), hashlib.sha1).digest()
        ).decode("ascii")
        ice_servers.append({"urls": urls, "username": username, "credential": credential})
    elif urls and static_credential:
        ice_servers.append({
            "urls": urls,
            "username": settings.TURN_USERNAME.strip() or "lumina",
            "credential": static_credential,
        })

    metered_url = settings.METERED_TURN_CREDENTIALS_URL.strip()
    metered_key = settings.METERED_TURN_API_KEY.strip()
    if metered_url and metered_key:
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                response = await client.get(metered_url, params={"apiKey": metered_key})
            if response.is_success:
                relay_servers = response.json()
                if isinstance(relay_servers, dict):
                    relay_servers = relay_servers.get("iceServers", [])
                if isinstance(relay_servers, list):
                    for server in relay_servers:
                        if not isinstance(server, dict):
                            continue
                        server_urls = server.get("urls", [])
                        server_urls = [server_urls] if isinstance(server_urls, str) else server_urls
                        if isinstance(server_urls, list) and any(
                            isinstance(value, str) and value.lower().startswith(("turn:", "turns:"))
                            for value in server_urls
                        ):
                            ice_servers.append(server)
                if not any(
                    (isinstance(server.get("urls"), str) and server["urls"].lower().startswith(("turn:", "turns:")))
                    or (isinstance(server.get("urls"), list) and any(
                        isinstance(value, str) and value.lower().startswith(("turn:", "turns:"))
                        for value in server["urls"]
                    ))
                    for server in ice_servers
                ):
                    logger.warning("Metered TURN credential endpoint returned no TURN servers")
            else:
                logger.warning("Metered TURN credential request failed with HTTP %s", response.status_code)
        except (httpx.HTTPError, ValueError) as error:
            logger.warning("Metered TURN credentials unavailable (%s)", type(error).__name__)

    turn_enabled = any(
        (isinstance(server.get("urls"), str) and server["urls"].lower().startswith(("turn:", "turns:")))
        or (isinstance(server.get("urls"), list) and any(
            isinstance(value, str) and value.lower().startswith(("turn:", "turns:"))
            for value in server["urls"]
        ))
        for server in ice_servers
    )
    return {"iceServers": ice_servers, "turnEnabled": turn_enabled}


@router.post("/students/{student_id}/attendance-intervention")
def request_attendance_intervention(student_id: str, user=Depends(get_current_user)):
    """Request an idempotent meeting for recorded low attendance or low marks."""
    role = str(user.get("role") or "").upper()
    if role not in {"FACULTY", "MENTOR", "HOD", "DEAN", "ADMIN"}:
        raise ForbiddenException("Your role cannot request an attendance intervention meeting")
    repo = MeetingRepository()
    student = repo.db.collection("students").document(student_id).get()
    if not student.exists:
        raise NotFoundException("Student not found")
    student_data = student.to_dict() or {}
    if str(student_data.get("status") or "").lower() not in {"approved", "active"} or student_data.get("isApproved", True) is False:
        raise BadRequestException("An approved student account is required")
    signals, _ = support_signals(student_data)
    if not signals:
        raise BadRequestException("A support meeting is available after low attendance or low academic scores are recorded")

    if role in {"FACULTY", "MENTOR"} and user["uid"] not in {
        student_data.get("mentorId"), student_data.get("secondaryMentorId")
    }:
        raise ForbiddenException("You can request this meeting only for a student assigned to you")
    if role == "HOD" and not _same_department(user, student_data):
        raise ForbiddenException("You can request this meeting only for students in your department")

    mentor_id = student_data.get("mentorId")
    if not mentor_id:
        try:
            AllocationService().allocate_student(student_id)
        except Exception:
            pass
        refreshed = repo.db.collection("students").document(student_id).get()
        student_data = refreshed.to_dict() or student_data
        mentor_id = student_data.get("mentorId")
    if not mentor_id:
        raise BadRequestException("Assign an eligible department mentor before requesting the intervention meeting")

    mentor_doc = repo.db.collection("faculty").document(mentor_id).get()
    mentor = mentor_doc.to_dict() or {} if mentor_doc.exists else {}
    if str(mentor.get("status") or "").lower() not in {"approved", "active"} or mentor.get("isApproved", True) is False:
        raise BadRequestException("The assigned mentor account is not active")

    result = ensure_student_support_meeting(student_id, requested_by=user)
    if not result:
        raise BadRequestException("The student's recorded information is not currently eligible for a support meeting")
    return result


def _same_department(user: dict, record: dict) -> bool:
    user_department_id = user.get("departmentId")
    record_department_id = record.get("departmentId")
    if user_department_id or record_department_id:
        return bool(user_department_id and record_department_id and user_department_id == record_department_id)
    user_school_id = user.get("schoolId")
    record_school_id = record.get("schoolId")
    if user_school_id or record_school_id:
        return bool(user_school_id and record_school_id and user_school_id == record_school_id
                    and user.get("department") == record.get("department"))
    return bool(user.get("department")) and user.get("department") == record.get("department")


def _can_access_meeting(user: dict, meeting: dict) -> bool:
    if user["uid"] in {meeting.get("studentId"), meeting.get("mentorId")}:
        return True
    if meeting.get("studentId") == "ALL" and user.get("role") == "STUDENT":
        profile = MeetingRepository().db.collection("students").document(user["uid"]).get()
        student = profile.to_dict() if profile.exists else {}
        return meeting.get("mentorId") in {
            student.get("mentorId"), student.get("secondaryMentorId")
        }
    if user.get("role") in {"ADMIN", "DEAN"}:
        return True
    if user.get("role") == "HOD":
        scope = meeting
        if not meeting.get("departmentId") and not meeting.get("department") and meeting.get("studentId") not in (None, "ALL"):
            student = MeetingRepository().db.collection("students").document(meeting["studentId"]).get()
            scope = {**meeting, **(student.to_dict() or {})} if student.exists else meeting
        return _same_department(user, scope)
    return False


def _can_access_private_notes(user: dict, meeting: dict) -> bool:
    if (user.get("role") in {"FACULTY", "MENTOR", "HOD"} and user["uid"] == meeting.get("mentorId")) \
            or user.get("role") in {"ADMIN", "DEAN"}:
        return True
    if user.get("role") != "HOD":
        return False
    scope = meeting
    student_id = meeting.get("studentId")
    if not meeting.get("departmentId") and not meeting.get("department") and student_id not in (None, "ALL"):
        student = MeetingRepository().db.collection("students").document(student_id).get()
        scope = {**meeting, **(student.to_dict() or {})} if student.exists else meeting
    return _same_department(user, scope)


def _sanitize_meeting_for_student(meeting: dict, user_id: str) -> dict:
    safe = dict(meeting)
    for field in ("aiNotes", "report", "transcript", "extractedSentences", "confidentialObservations"):
        safe.pop(field, None)
    notes = safe.get("notes")
    if isinstance(notes, dict):
        notes = dict(notes)
        for field in ("confidentialObservations", "confidentialNotes", "transcript", "extractedSentences"):
            notes.pop(field, None)
        safe["notes"] = notes
    attendees = safe.get("attendees")
    if isinstance(attendees, list):
        safe["attendees"] = [
            {key: item[key] for key in ("name", "role", "joinedAt", "leftAt", "durationSeconds", "status", "attended") if key in item}
            for item in attendees if isinstance(item, dict) and item.get("userId") == user_id
        ]
    return safe


def _recording_recipient_emails(repo: MeetingRepository, meeting: dict) -> list[str]:
    recipient_ids = {meeting.get("mentorId")}
    student_id = meeting.get("studentId")
    if student_id and student_id != "ALL":
        recipient_ids.add(student_id)
    elif meeting.get("mentorId"):
        for field in ("mentorId", "secondaryMentorId"):
            for student in repo.db.collection("students").where(
                filter=FieldFilter(field, "==", meeting["mentorId"])
            ).stream():
                recipient_ids.add(student.id)

    emails = set()
    for user_id in recipient_ids:
        if not user_id:
            continue
        for collection_name in ("students", "faculty"):
            profile = repo.db.collection(collection_name).document(user_id).get()
            if profile.exists:
                user_data = profile.to_dict()
                if user_data.get("status") == "approved" and user_data.get("isApproved") is True:
                    if user_data.get("email"):
                        emails.add(user_data["email"])
                break

    meeting_scope = meeting
    department = meeting.get("department")
    if not meeting.get("departmentId") and not department and meeting.get("studentId") not in (None, "ALL"):
        student = repo.db.collection("students").document(meeting["studentId"]).get()
        if student.exists:
            meeting_scope = {**meeting, **(student.to_dict() or {})}
            department = meeting_scope.get("department")
    for profile in repo.db.collection("faculty").stream():
        data = profile.to_dict()
        role = data.get("role")
        if (role in {"ADMIN", "DEAN"} or (role == "HOD" and _same_department(data, meeting_scope))) \
                and data.get("status") == "approved" and data.get("isApproved") is True and data.get("email"):
            emails.add(data["email"])
    return sorted(emails)


@router.post("/{meeting_id}/attendance")
def record_meeting_attendance(meeting_id: str, data: dict = None, user=Depends(get_current_user)):
    repo = MeetingRepository()
    meeting_ref = repo.db.collection("meetings").document(meeting_id)
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")
    if not _can_access_meeting(user, meeting):
        raise ForbiddenException("You are not a participant in this meeting")

    profile_collection = "students" if user.get("role") == "STUDENT" else "faculty"
    profile_doc = repo.db.collection(profile_collection).document(user["uid"]).get()
    profile = profile_doc.to_dict() if profile_doc.exists else {}
    if not profile:
        raise ForbiddenException("Your approved platform profile could not be found")
    session_id = str((data or {}).get("sessionId") or "").strip()[:80] or str(uuid4())
    attendee = {
        "sessionId": session_id,
        "userId": user["uid"],
        "name": profile.get("name") or user.get("name") or "Participant",
        "email": profile.get("email") or user.get("email") or "",
        "role": user.get("role") or "STUDENT",
        "class": profile.get("class") or "",
        "enrollmentNumber": profile.get("enrollmentNumber") or "",
        "department": profile.get("department") or "",
        "joinedAt": get_timestamp(),
        "status": "ATTENDED",
        "attended": True,
    }

    @admin_firestore.transactional
    def save_attendee(transaction):
        snapshot = meeting_ref.get(transaction=transaction)
        current = snapshot.to_dict() or {}
        attendees = current.get("attendees") if isinstance(current.get("attendees"), list) else []
        if not any(isinstance(item, dict) and item.get("userId") == user["uid"] and item.get("sessionId") == session_id for item in attendees):
            attendees.append(attendee)
        participant_count = len({item.get("userId") for item in attendees if isinstance(item, dict) and item.get("userId")})
        transaction.update(meeting_ref, {
            "attendees": attendees,
            "attendanceCount": participant_count,
            "updatedAt": get_timestamp(),
        })
        return participant_count

    count = save_attendee(repo.db.transaction())
    return {"recorded": True, "attendanceCount": count}


@router.post("/{meeting_id}/attendance/leave")
def record_meeting_attendance_leave(meeting_id: str, data: dict = None, user=Depends(get_current_user)):
    repo = MeetingRepository()
    meeting_ref = repo.db.collection("meetings").document(meeting_id)
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")
    if not _can_access_meeting(user, meeting):
        raise ForbiddenException("You are not a participant in this meeting")

    session_id = str((data or {}).get("sessionId") or "").strip()[:80]
    if not session_id:
        return {"recorded": False, "reason": "Attendance session was not supplied"}
    left_at = get_timestamp()

    @admin_firestore.transactional
    def save_departure(transaction):
        snapshot = meeting_ref.get(transaction=transaction)
        if not snapshot.exists:
            return False
        current = snapshot.to_dict() or {}
        attendees = current.get("attendees") if isinstance(current.get("attendees"), list) else []
        updated = []
        found = False
        for attendee in attendees:
            if isinstance(attendee, dict) and attendee.get("userId") == user["uid"] and attendee.get("sessionId") == session_id:
                found = True
                if not attendee.get("leftAt"):
                    attendee = dict(attendee)
                    attendee["leftAt"] = left_at
                    try:
                        joined = datetime.fromisoformat(str(attendee.get("joinedAt") or "").replace("Z", "+00:00"))
                        left = datetime.fromisoformat(left_at.replace("Z", "+00:00"))
                        if joined.tzinfo is None and left.tzinfo is not None:
                            joined = joined.replace(tzinfo=left.tzinfo)
                        attendee["durationSeconds"] = max(0, int((left - joined).total_seconds()))
                    except (TypeError, ValueError):
                        attendee["durationSeconds"] = None
            updated.append(attendee)
        if found:
            transaction.update(meeting_ref, {"attendees": updated, "updatedAt": left_at})
        return found

    recorded = save_departure(repo.db.transaction())
    return {"recorded": recorded}

@router.get("/{meeting_id}")
def get_meeting(meeting_id: str, user = Depends(get_current_user)):
    repo = MeetingRepository()
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")
    if not _can_access_meeting(user, meeting):
        raise ForbiddenException("You are not a participant in this meeting")
    return _sanitize_meeting_for_student(meeting, user["uid"]) if user.get("role") == "STUDENT" else meeting

@router.put("/{meeting_id}/start")
def start_meeting(meeting_id: str, user = Depends(get_current_user), meeting_service: MeetingService = Depends()):
    return meeting_service.start_meeting(meeting_id, user["uid"])

@router.put("/{meeting_id}/end")
def end_meeting(meeting_id: str, user = Depends(get_current_user), meeting_service: MeetingService = Depends()):
    meeting = meeting_service.end_meeting(meeting_id, user["uid"])
    return _sanitize_meeting_for_student(meeting, user["uid"]) if user.get("role") == "STUDENT" else meeting


# ── AI NOTES ENDPOINTS ─────────────────────────────────────────────────────────

@router.post("/{meeting_id}/ai-notes")
def save_ai_notes(meeting_id: str, data: AINotesRequest, user = Depends(get_current_user)):
    """
    Save AI-generated structured notes for a meeting.
    Called automatically by the frontend when the mentor ends a meeting.
    Only the mentor or an admin can save AI notes for a meeting.
    """
    repo = MeetingRepository()
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")
    if not (user.get("role") in {"FACULTY", "MENTOR", "HOD"} and user["uid"] == meeting.get("mentorId")) \
            and user.get("role") != "ADMIN":
        raise ForbiddenException("Only the meeting mentor can save AI notes")

    ai_notes_dict = data.dict()
    ai_notes_dict["savedAt"] = get_timestamp()

    if not firebase_auth:
        raise ServiceUnavailableException("Firebase authentication is not configured")
    saved_at = get_timestamp()
    repo.db.collection("meeting_private").document(meeting_id).set(
        {"aiNotes": ai_notes_dict, "updatedAt": saved_at}, merge=True
    )
    repo.update(meeting_id, {"hasAiNotes": True, "updatedAt": saved_at})

    return {"success": True, "message": "AI notes saved successfully", "meetingId": meeting_id}


@router.get("/{meeting_id}/ai-notes")
def get_ai_notes(meeting_id: str, user = Depends(get_current_user)):
    """
    Retrieve AI-generated notes for a specific meeting.
    Accessible by the mentor, admin, HOD, or dean.
    """
    repo = MeetingRepository()
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")

    if not _can_access_private_notes(user, meeting):
        raise ForbiddenException("You do not have access to this meeting's AI notes")

    private_doc = repo.db.collection("meeting_private").document(meeting_id).get()
    private_data = private_doc.to_dict() if private_doc.exists else {}
    ai_notes = private_data.get("aiNotes") or meeting.get("aiNotes")
    if not ai_notes:
        return {"hasAiNotes": False, "aiNotes": None}

    return {"hasAiNotes": True, "aiNotes": ai_notes, "meetingId": meeting_id}


def _report_chunks(text: str, max_chars: int = 6000) -> list[str]:
    chunks: list[str] = []
    current = ""
    for line in str(text or "").splitlines(keepends=True):
        remaining = line
        while len(remaining) > max_chars:
            split_at = remaining.rfind(" ", 0, max_chars)
            if split_at < max_chars * 0.6:
                split_at = max_chars
            if current:
                chunks.append(current)
                current = ""
            chunks.append(remaining[:split_at])
            remaining = remaining[split_at:]
        if current and len(current) + len(remaining) > max_chars:
            chunks.append(current)
            current = ""
        current += remaining
    if current:
        chunks.append(current)
    return chunks


def _report_content_missing(value: object) -> bool:
    normalized = re.sub(r"[^a-z0-9]+", " ", str(value or "").lower()).strip()
    if not normalized:
        return True
    placeholders = {
        "not recorded", "none", "n a", "nil", "no discussion details were recorded",
        "no substantive issues were recorded during this session", "no discussion details were recorded",
        "no issues recorded", "no issues were recorded", "no action items recorded",
        "no action items were recorded", "not available", "not provided",
    }
    return normalized in placeholders or normalized.startswith((
        "no discussion details were recorded ",
        "no substantive issues were recorded ",
        "no issues were recorded ",
        "no action items were recorded ",
    ))


async def _extract_report_sections(transcript: str, notes: str, meeting: dict, user: dict) -> dict:
    source_chunks = _report_chunks(transcript) if transcript else [notes[:6000]] if notes else []
    extracted = []
    for index, chunk in enumerate(source_chunks):
        notes_context = str(notes or "Not recorded")[:3000] if index == 0 else "(Included in section 1)"
        prompt = f"""Prepare a factual mentorship report summary from section {index + 1} of {len(source_chunks)}.
Meeting topic: {meeting.get('type') or meeting.get('topic') or 'Mentorship session'}
Meeting purpose: {str(meeting.get('description') or 'Not recorded')[:1000]}
Faculty notes: {notes_context}
Transcript section:
{chunk}

Return one strict JSON object with keys: topic, description, issuesDiscussed, actionItems, remarks, riskLevel, riskSignals, tasks.
- issuesDiscussed: array of concise strings summarizing only explicit student problems, academic challenges, or concerns. Never paste raw dialogue, greetings, or timestamps.
- actionItems: array of concise strings for agreed next steps or guidance given.
- tasks: array of concise strings for tasks explicitly assigned to the student or mentor.
- remarks: string with brief factual remarks only (empty string if none).
- riskSignals: array of strings for explicit risk evidence only.
- riskLevel: "NOT_ASSESSED" unless LOW, MEDIUM, or HIGH is explicitly supported by facts in this section.
Use only facts present in this section and notes. Do not invent dates, issues, tasks, or risks. Return JSON only with no markdown fences."""
        try:
            response = await execute_ai_chat(
                ChatRequest(
                    messages=[
                        ChatMessage(role="system", content="You extract structured, factual academic mentorship meeting reports. Respond with valid JSON only."),
                        ChatMessage(role="user", content=prompt),
                    ],
                    temperature=0.1,
                    maxTokens=1400,
                )
            )
        except Exception as error:
            logger.warning("Meeting report AI extraction chunk %s/%s failed (%s)", index + 1, len(source_chunks), type(error).__name__)
            continue

        content = str(response.get("content") or "")
        json_match = re.search(r"\{[\s\S]*\}", content)
        if not json_match:
            continue
        try:
            result = json.loads(json_match.group(0))
            if isinstance(result, dict):
                extracted.append(result)
        except json.JSONDecodeError:
            logger.warning("Meeting report AI extraction chunk %s/%s returned invalid JSON", index + 1, len(source_chunks))
            continue

    if not extracted:
        return {}

    def format_candidate(candidate: object) -> str:
        if isinstance(candidate, dict):
            parts = [str(v).strip() for v in candidate.values() if v not in (None, "") and str(v).strip()]
            return " — ".join(parts)
        return str(candidate or "")

    def unique_lines(key: str) -> list[str]:
        values = []
        seen = set()
        for item in extracted:
            raw = item.get(key, [])
            if isinstance(raw, list):
                candidates = raw
            else:
                candidates = str(raw or "").splitlines()
            for candidate in candidates:
                line = re.sub(r"^\s*[•*-]\s*", "", format_candidate(candidate)).strip()
                if _report_content_missing(line):
                    continue
                normalized = re.sub(r"\s+", " ", line).lower()
                if normalized not in seen:
                    seen.add(normalized)
                    values.append(line)
        return values

    risk_order = {"NOT_ASSESSED": 0, "LOW": 1, "MEDIUM": 2, "HIGH": 3}
    risks = [str(item.get("riskLevel") or "NOT_ASSESSED").upper() for item in extracted]
    risk_level = max((risk for risk in risks if risk in risk_order), key=risk_order.get, default="NOT_ASSESSED")
    topic = next((str(item.get("topic") or "").strip() for item in extracted if not _report_content_missing(item.get("topic"))), "")
    description = next((str(item.get("description") or "").strip() for item in extracted if not _report_content_missing(item.get("description"))), "")
    return {
        "topic": topic,
        "description": description,
        "issuesDiscussed": "\n".join(f"• {line}" for line in unique_lines("issuesDiscussed")) or "Not recorded.",
        "actionItems": "\n".join(f"• {line}" for line in unique_lines("actionItems")) or "Not recorded.",
        "remarks": "\n".join(f"• {line}" for line in unique_lines("remarks")),
        "tasks": unique_lines("tasks"),
        "riskSignals": unique_lines("riskSignals"),
        "riskLevel": risk_level,
    }


@router.post("/{meeting_id}/report")
async def save_private_report(meeting_id: str, data: dict, user=Depends(get_current_user)):
    repo = MeetingRepository()
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")
    if not (user.get("role") in {"FACULTY", "MENTOR", "HOD"} and user["uid"] == meeting.get("mentorId")) \
            and user.get("role") != "ADMIN":
        raise ForbiddenException("Only the meeting mentor or an administrator can save this report")
    if not firebase_auth:
        raise ServiceUnavailableException("Firebase authentication is not configured")

    if len(str(data)) > 1_000_000:
        raise HTTPException(status_code=413, detail="Meeting report exceeds the size limit")
    allowed_fields = {
        "topic", "description", "date", "time", "students", "issuesDiscussed", "transcript",
        "extractedSentences", "actionItems", "remarks", "confidentialObservations",
        "confidentialNotes", "riskLevel", "riskSignals", "tasks", "department",
        "preparedBy", "checkedBy", "verifiedBy", "hodName", "savedAt", "aiGenerated",
        "verifiedAt", "generatedAt", "analysisVersion", "recordingUrl", "recordingDownloadUrl",
        "transcriptSource",
    }
    report = {key: value for key, value in data.items() if key in allowed_fields}
    submitted_ai_notes = data.get("aiNotes") if isinstance(data.get("aiNotes"), dict) else None
    submitted_meeting_notes = data.get("meetingNotes") if isinstance(data.get("meetingNotes"), dict) else None
    private_ref = repo.db.collection("meeting_private").document(meeting_id)
    # When the caller submits the complete report and AI notes together, a
    # merge write preserves other private fields. Avoid reading the same
    # private document before that write. Legacy partial saves still read it
    # so existing report/transcript fields can be preserved server-side.
    complete_report_submission = submitted_ai_notes is not None and submitted_meeting_notes is not None
    if complete_report_submission:
        private_data = {}
    else:
        private_snapshot = private_ref.get()
        private_data = private_snapshot.to_dict() or {} if private_snapshot.exists else {}
    previous_report = private_data.get("report") if isinstance(private_data.get("report"), dict) else {}
    previous_notes = private_data.get("aiNotes") if isinstance(private_data.get("aiNotes"), dict) else {}
    report = {
        **previous_report,
        **{key: value for key, value in report.items() if value not in (None, "")},
    }

    transcript = str(report.get("transcript") or previous_notes.get("transcript") or "").strip()
    if not transcript and meeting.get("hasRecording"):
        try:
            transcription = await transcribe_stored_meeting_recording(meeting_id, user=user)
            transcript = str(transcription.get("text") or "").strip()
        except Exception as error:
            logger.warning("Stored recording could not be added to meeting report (%s)", type(error).__name__)
    if transcript:
        report["transcript"] = transcript

    notes = str(
        report.get("issuesDiscussed")
        or report.get("remarks")
        or previous_notes.get("issuesDiscussed")
        or previous_notes.get("remarks")
        or ""
    ).strip()
    if transcript and _report_content_missing(report.get("issuesDiscussed")):
        insights = await _extract_report_sections(transcript, notes, meeting, user)
        if insights:
            report.update({
                "topic": report.get("topic") if not _report_content_missing(report.get("topic")) else (insights.get("topic") or meeting.get("type") or "Mentorship Session"),
                "description": report.get("description") if not _report_content_missing(report.get("description")) else (insights.get("description") or meeting.get("description") or ""),
                "issuesDiscussed": insights.get("issuesDiscussed") or "Not recorded.",
                "actionItems": report.get("actionItems") if not _report_content_missing(report.get("actionItems")) else insights.get("actionItems"),
                "riskLevel": report.get("riskLevel") if report.get("riskLevel") not in (None, "", "NOT_ASSESSED") else insights.get("riskLevel"),
                "riskSignals": report.get("riskSignals") or insights.get("riskSignals", []),
                "tasks": report.get("tasks") or insights.get("tasks", []),
                "remarks": report.get("remarks") if not _report_content_missing(report.get("remarks")) else insights.get("remarks", ""),
                "aiGenerated": True,
                "analysisVersion": 3,
            })
            private_ai_notes = {
                **previous_notes,
                "transcript": transcript,
                "issuesDiscussed": report.get("issuesDiscussed"),
                "actionItems": report.get("actionItems"),
                "riskLevel": report.get("riskLevel", "NOT_ASSESSED"),
                "riskSignals": report.get("riskSignals", []),
                "tasks": report.get("tasks", []),
                "remarks": report.get("remarks", ""),
                "transcriptSource": "stored-recording",
                "analysisVersion": 3,
                "generatedAt": get_timestamp(),
            }
        else:
            private_ai_notes = previous_notes
    else:
        private_ai_notes = previous_notes

    saved_at = get_timestamp()
    private_update = {"report": report, "updatedAt": saved_at}
    if submitted_ai_notes is not None:
        # Save report and AI notes together in one backend request so the
        # meeting and private document do not need duplicate lookups.
        submitted_ai_notes = {
            key: value for key, value in submitted_ai_notes.items()
            if key in {
                "topic", "description", "issuesDiscussed", "transcript", "extractedSentences",
                "actionItems", "tasks", "confidentialObservations", "remarks", "riskSignals",
                "riskLevel", "requiresEscalation", "transcriptSource", "transcriptLength",
                "recordingUrl", "recordingDownloadUrl", "analysisVersion", "generatedAt", "generatedBy",
            }
        }
        submitted_ai_notes["savedAt"] = saved_at
        private_update["aiNotes"] = submitted_ai_notes
    elif private_ai_notes:
        private_update["aiNotes"] = private_ai_notes
    private_ref.set(private_update, merge=True)
    meeting_update = {"hasAiNotes": bool(submitted_ai_notes or private_ai_notes), "updatedAt": saved_at,
                      "followUpReportAt": meeting.get("followUpReportAt") or saved_at}
    if submitted_ai_notes is not None:
        current_notes = meeting.get("notes") if isinstance(meeting.get("notes"), dict) else {}
        safe_notes = {}
        if submitted_meeting_notes is not None:
            safe_notes = {
                key: value for key, value in submitted_meeting_notes.items()
                if key in {
                    "description", "issuesDiscussed", "actionTaken", "actionItems", "tasks",
                    "remarks", "summary", "aiGenerated", "aiGeneratedAt",
                }
            }
        meeting_update["notes"] = {
            **current_notes,
            **safe_notes,
            "description": submitted_ai_notes.get("description") or meeting.get("description") or "",
            "issuesDiscussed": submitted_ai_notes.get("issuesDiscussed") or "",
            "actionTaken": submitted_ai_notes.get("actionItems") or "",
            "tasks": submitted_ai_notes.get("tasks") or [],
            "remarks": submitted_ai_notes.get("remarks") or "",
            "summary": submitted_ai_notes.get("issuesDiscussed") or "",
        }
    repo.update(meeting_id, meeting_update)
    return {"success": True, "meetingId": meeting_id}


@router.get("/{meeting_id}/report")
def get_private_report(meeting_id: str, user=Depends(get_current_user)):
    repo = MeetingRepository()
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")
    if not _can_access_private_notes(user, meeting):
        raise ForbiddenException("You do not have access to this meeting's report")
    private_doc = repo.db.collection("meeting_private").document(meeting_id).get()
    private_data = private_doc.to_dict() if private_doc.exists else {}
    report = private_data.get("report") or meeting.get("report") or {}
    report = dict(report) if isinstance(report, dict) else {}
    ai_notes = private_data.get("aiNotes") or meeting.get("aiNotes") or {}
    if isinstance(ai_notes, dict):
        for field in (
            "transcript", "issuesDiscussed", "actionItems", "remarks", "riskLevel",
            "riskSignals", "tasks", "analysisVersion", "generatedAt",
        ):
            current = report.get(field)
            if (field == "riskLevel" and str(current or "").upper() == "NOT_ASSESSED") or _report_content_missing(current):
                if ai_notes.get(field) not in (None, ""):
                    report[field] = ai_notes[field]
    return {
        "report": report,
        "aiNotes": ai_notes if isinstance(ai_notes, dict) else {},
        "meetingId": meeting_id,
    }


@router.get("/{meeting_id}/minutes")
def get_student_safe_minutes(meeting_id: str, user=Depends(get_current_user)):
    repo = MeetingRepository()
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")
    if not _can_access_meeting(user, meeting):
        raise ForbiddenException("You are not a participant in this meeting")

    private_doc = repo.db.collection("meeting_private").document(meeting_id).get()
    private_data = private_doc.to_dict() if private_doc.exists else {}
    report = private_data.get("report") or meeting.get("report") or {}
    ai_notes = private_data.get("aiNotes") or meeting.get("aiNotes") or {}
    shared_notes = meeting.get("notes") if isinstance(meeting.get("notes"), dict) else {}
    return {
        "topic": report.get("topic") or ai_notes.get("topic") or meeting.get("type"),
        "issuesDiscussed": report.get("issuesDiscussed") or ai_notes.get("issuesDiscussed") or shared_notes.get("issuesDiscussed") or shared_notes.get("problem"),
        "actionItems": report.get("actionItems") or ai_notes.get("actionItems") or shared_notes.get("actionTaken") or shared_notes.get("advice"),
        "tasks": report.get("tasks") or ai_notes.get("tasks") or shared_notes.get("tasks") or [],
        "remarks": report.get("remarks") or shared_notes.get("summary") or shared_notes.get("remarks"),
    }


# ── GOOGLE DRIVE & RECORDING ENDPOINTS ──────────────────────────────────────────

@router.post("/{meeting_id}/upload-recording")
async def upload_meeting_recording(
    meeting_id: str,
    request: Request,
    file: UploadFile = File(...),
    mode: str = Form("audio"),
    duration: int = Form(0),
    user = Depends(get_current_user)
):
    """
    Upload session recording to Google Drive folder and save link in meeting document.
    Only participants or administrative users can upload recordings.
    """
    repo = MeetingRepository()
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")
    if not _can_access_meeting(user, meeting):
        raise ForbiddenException("You are not authorized to upload recordings for this meeting")

    if mode not in {"audio", "video"}:
        raise HTTPException(status_code=400, detail="Unsupported recording mode")
    allowed_types = {"audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "video/webm", "video/mp4"}
    mime_type = (file.content_type or ("audio/webm" if mode == "audio" else "video/webm")).split(";")[0].lower()
    if mime_type not in allowed_types:
        raise HTTPException(status_code=415, detail="Unsupported recording type")

    # Read binary content
    max_size = 100 * 1024 * 1024
    contents = await file.read(max_size + 1)
    if not contents:
        raise HTTPException(status_code=400, detail="Empty recording file provided")
    if len(contents) > max_size:
        raise HTTPException(status_code=413, detail="Recording exceeds the 100 MB upload limit")

    filename = os.path.basename(file.filename or f"Meeting_{meeting_id}_{mode}.webm")

    provider = (settings.RECORDING_STORAGE_PROVIDER or "google_drive").strip().lower()
    if provider not in {"google_drive", "supabase"}:
        raise HTTPException(status_code=503, detail="Recording storage provider is not configured correctly")
    if provider == "supabase" and len(contents) > 50 * 1024 * 1024:
        raise HTTPException(
            status_code=413,
            detail="This recording is over Supabase Free's 50 MB per-file limit. Download it locally or use a storage plan/provider that accepts larger files.",
        )
    drive_service = DriveService()
    mentor_name = (meeting.get("mentorName") if meeting else None) or user.get("name") or "Mentor"
    meeting_date = (meeting.get("date") if meeting else None) or get_timestamp()

    try:
        storage_service = SupabaseStorageService() if provider == "supabase" else drive_service
        result = await storage_service.upload_recording(
            file_bytes=contents,
            filename=filename,
            mime_type=mime_type,
            meeting_id=meeting_id,
            mentor_name=mentor_name,
            meeting_date=meeting_date
        )
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    if result.get("storage") == "google_drive" and result.get("fileId"):
        await drive_service.share_file_with_users(
            result["fileId"], _recording_recipient_emails(repo, meeting)
        )

    # Convert relative local paths to absolute URLs
    base_url = str(request.base_url).rstrip("/")
    if result.get("webViewLink", "").startswith("/"):
        result["webViewLink"] = f"{base_url}{result['webViewLink']}"
    if result.get("downloadLink", "").startswith("/"):
        result["downloadLink"] = f"{base_url}{result['downloadLink']}"

    # Persist recording metadata to Firestore meeting document if db is available
    rec_update = {
            "hasRecording": True,
            "recordingUrl": result.get("webViewLink", ""),
            "recordingDownloadUrl": result.get("downloadLink", ""),
            "recordingDriveId": result.get("fileId", ""),
            "recordingStorage": result.get("storage", "google_drive"),
            "recordingMode": mode,
            "recordingDuration": duration,
            "recordingUploadedAt": get_timestamp(),
            "recordingFileName": filename,
            "recordingMimeType": mime_type,
            "lastRecording": {
                "mode": mode,
                "duration": duration,
                "recordedAt": get_timestamp(),
                "fileName": filename,
                "url": result.get("webViewLink", "")
            }
    }
    if result.get("storage") in {"local_storage", "supabase_storage"}:
        protected_url = f"/api/meetings/{meeting_id}/recording/content"
        rec_update["recordingUrl"] = protected_url
        rec_update["recordingDownloadUrl"] = protected_url
    repo.update(meeting_id, rec_update)

    return {
        "success": True,
        "message": "Recording uploaded and saved successfully",
        "meetingId": meeting_id,
        "data": result
    }


@router.get("/{meeting_id}/recording")
def get_meeting_recording(meeting_id: str, user = Depends(get_current_user)):
    """
    Retrieve recording details and Google Drive link for a meeting.
    """
    repo = MeetingRepository()
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")

    if not _can_access_meeting(user, meeting):
        raise ForbiddenException("You do not have permission to view this recording")

    if not meeting.get("hasRecording"):
        return {"hasRecording": False, "message": "No recording available for this session"}

    return {
        "hasRecording": True,
        "meetingId": meeting_id,
        "recordingUrl": meeting.get("recordingUrl"),
        "recordingDownloadUrl": meeting.get("recordingDownloadUrl"),
        "recordingDriveId": meeting.get("recordingDriveId"),
        "recordingStorage": meeting.get("recordingStorage", "google_drive"),
        "mode": meeting.get("recordingMode", "audio"),
        "duration": meeting.get("recordingDuration", 0),
        "uploadedAt": meeting.get("recordingUploadedAt")
    }


@router.post("/{meeting_id}/recording/transcript")
async def transcribe_stored_meeting_recording(meeting_id: str, user=Depends(get_current_user)):
    """Transcribe the authorized recording already stored for this meeting."""
    enforce_rate_limit(
        "ai", user["uid"], "meeting_recording_transcribe", 4, 60,
        "Recording transcription limit reached. Try again shortly.",
    )
    repo = MeetingRepository()
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")
    if not _can_access_meeting(user, meeting):
        raise ForbiddenException("You do not have permission to transcribe this recording")
    if not meeting.get("hasRecording"):
        raise NotFoundException("No stored recording is available for this meeting")

    storage = meeting.get("recordingStorage")
    file_id = str(meeting.get("recordingDriveId") or "")
    filename = str(meeting.get("recordingFileName") or "meeting_recording.webm")
    mime_type = str(meeting.get("recordingMimeType") or "audio/webm").split(";")[0].lower()
    if mime_type == "video/webm":
        mime_type = "audio/webm"
    elif mime_type == "video/mp4":
        mime_type = "audio/mp4"
    if mime_type not in {"audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/mpeg"}:
        raise HTTPException(status_code=415, detail="Stored recording does not use a supported audio format")

    try:
        if storage == "local_storage":
            if not file_id or os.path.basename(file_id) != file_id or any(
                char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-" for char in file_id
            ):
                raise NotFoundException("Recording file not found")
            recording_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "static", "recordings"))
            file_path = os.path.abspath(os.path.join(recording_dir, file_id))
            if not file_path.startswith(recording_dir + os.sep) or not os.path.isfile(file_path):
                raise NotFoundException("Recording file not found")
            with open(file_path, "rb") as recording_file:
                audio = recording_file.read(MAX_MEETING_TRANSCRIPTION_BYTES + 1)
        elif storage == "supabase_storage":
            audio = await SupabaseStorageService().download_recording(file_id)
        else:
            audio = await DriveService().download_recording(file_id)
    except ValueError as error:
        raise HTTPException(status_code=413, detail="Stored recording exceeds the current transcription size limit") from error
    except RuntimeError as error:
        raise ServiceUnavailableException("Stored meeting recording could not be retrieved") from error

    if not audio:
        raise NotFoundException("Stored meeting recording is empty")
    if len(audio) > MAX_MEETING_TRANSCRIPTION_BYTES:
        raise HTTPException(status_code=413, detail="Stored recording exceeds the current transcription size limit")
    return await transcribe_audio_bytes(audio, filename, mime_type)


@router.get("/{meeting_id}/recording/content")
async def get_meeting_recording_content(meeting_id: str, user = Depends(get_current_user)):
    repo = MeetingRepository()
    meeting = repo.get_by_id(meeting_id)
    if not meeting:
        raise NotFoundException("Meeting not found")
    if not _can_access_meeting(user, meeting):
        raise ForbiddenException("You do not have permission to view this recording")
    recording_storage = meeting.get("recordingStorage")
    if recording_storage == "supabase_storage":
        file_id = str(meeting.get("recordingDriveId") or "")
        try:
            content = await SupabaseStorageService().download_recording(file_id, max_bytes=100 * 1024 * 1024)
        except ValueError as error:
            raise HTTPException(status_code=413, detail="Stored recording exceeds the download limit") from error
        except RuntimeError as error:
            raise ServiceUnavailableException("Stored meeting recording could not be retrieved") from error
        filename = os.path.basename(meeting.get("recordingFileName") or "meeting-recording.webm").replace('"', "")
        return Response(
            content=content,
            media_type=meeting.get("recordingMimeType", "application/octet-stream"),
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )
    if recording_storage != "local_storage":
        raise NotFoundException("This recording is not stored on this server")

    file_id = str(meeting.get("recordingDriveId") or "")
    if not file_id or os.path.basename(file_id) != file_id or any(ch not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-" for ch in file_id):
        raise NotFoundException("Recording file not found")
    recording_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "static", "recordings"))
    file_path = os.path.abspath(os.path.join(recording_dir, file_id))
    if not file_path.startswith(recording_dir + os.sep) or not os.path.isfile(file_path):
        raise NotFoundException("Recording file not found")
    return FileResponse(file_path, media_type=meeting.get("recordingMimeType", "application/octet-stream"))

"""Authenticated private profile photo storage."""
import re
from uuid import uuid4

import httpx
from fastapi import APIRouter, Depends, File, UploadFile
from fastapi.responses import Response

from app.config import settings
from app.core.dependencies import get_current_user
from app.core.exceptions import BadRequestException, ForbiddenException, ServiceUnavailableException
from app.firebase.client import db

router = APIRouter(prefix="/storage", tags=["Storage"])
BUCKET = "lumina-photos"
TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}


def object_url(path):
    return settings.SUPABASE_URL.rstrip("/") + "/storage/v1/object/" + BUCKET + "/" + path


def headers():
    if not settings.SUPABASE_SECRET_KEY:
        raise ServiceUnavailableException("Storage is not configured")
    return {"apikey": settings.SUPABASE_SECRET_KEY}


@router.post("/photos")
async def upload_photo(file: UploadFile = File(...), user=Depends(get_current_user)):
    if file.content_type not in TYPES:
        raise BadRequestException("Choose a JPEG, PNG or WebP image")
    content = await file.read(2 * 1024 * 1024 + 1)
    signatures = {"image/jpeg": content.startswith(b"\xff\xd8\xff"),
                  "image/png": content.startswith(b"\x89PNG\r\n\x1a\n"),
                  "image/webp": content.startswith(b"RIFF") and content[8:12] == b"WEBP"}
    if not content or len(content) > 2 * 1024 * 1024 or not signatures.get(file.content_type):
        raise BadRequestException("Invalid image or image exceeds 2 MB")
    path = user["uid"] + "/" + uuid4().hex + "." + TYPES[file.content_type]
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.post(object_url(path), content=content,
                                     headers={**headers(), "Content-Type": file.content_type})
    if response.status_code not in (200, 201):
        raise ServiceUnavailableException("Photo storage is temporarily unavailable")
    return {"path": path}


@router.get("/photos/{path:path}")
async def read_photo(path: str, user=Depends(get_current_user)):
    if not re.fullmatch(r"[0-9a-fA-F-]{36}/[0-9a-f]{32}\.(jpg|png|webp)", path):
        raise BadRequestException("Invalid photo path")
    owner = path.split("/")[0]
    if owner != user["uid"] and user["role"] not in {"ADMIN", "DEAN", "SUB_ADMIN"}:
        snapshot = db.collection("students").document(owner).get()
        student = snapshot.to_dict() or {}
        if user["uid"] not in {student.get("mentorId"), student.get("secondaryMentorId"), *(student.get("mentorIds") or [])}:
            raise ForbiddenException("Photo access denied")
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.get(object_url(path), headers=headers())
    if response.status_code != 200:
        raise BadRequestException("Photo unavailable")
    return Response(response.content, media_type=response.headers.get("content-type", "application/octet-stream"),
                    headers={"Cache-Control": "private, no-store"})

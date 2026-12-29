"""Private Supabase Storage support for meeting recordings."""

import logging
import os
import re
import secrets
from typing import Any
from urllib.parse import quote

import httpx

from app.config import settings

logger = logging.getLogger(__name__)


class SupabaseStorageService:
    """Upload and read private objects using a server-side Supabase secret key."""

    def __init__(self):
        self.base_url = (settings.SUPABASE_URL or os.environ.get("SUPABASE_URL", "")).strip().rstrip("/")
        self.secret_key = (settings.SUPABASE_SECRET_KEY or os.environ.get("SUPABASE_SECRET_KEY", "")).strip()
        self.bucket = (settings.SUPABASE_STORAGE_BUCKET or os.environ.get("SUPABASE_STORAGE_BUCKET", "meeting-recordings")).strip()

    def is_configured(self) -> bool:
        return bool(self.base_url and self.secret_key and self.bucket)

    def _headers(self, content_type: str | None = None) -> dict[str, str]:
        # Current sb_secret_* keys are API keys, not JWTs: send them only via
        # apikey. A Bearer header would make Supabase attempt JWT validation.
        headers = {
            "apikey": self.secret_key,
        }
        if content_type:
            headers["Content-Type"] = content_type
        return headers

    def _object_url(self, object_path: str) -> str:
        encoded_bucket = quote(self.bucket, safe="")
        encoded_path = "/".join(quote(part, safe="") for part in object_path.split("/"))
        return f"{self.base_url}/storage/v1/object/{encoded_bucket}/{encoded_path}"

    async def upload_recording(
        self,
        file_bytes: bytes,
        filename: str,
        mime_type: str,
        meeting_id: str,
        mentor_name: str = "",
        meeting_date: str = "",
    ) -> dict[str, Any]:
        if not self.is_configured():
            raise RuntimeError("Supabase Storage is not configured. Set SUPABASE_URL, SUPABASE_SECRET_KEY, and SUPABASE_STORAGE_BUCKET on the server.")

        clean_name = re.sub(r"[^A-Za-z0-9._-]", "_", os.path.basename(filename))[:120] or "recording.webm"
        safe_meeting_id = re.sub(r"[^A-Za-z0-9_-]", "_", meeting_id)[:120]
        object_path = f"{safe_meeting_id}/{secrets.token_hex(16)}_{clean_name}"
        headers = self._headers(mime_type)
        headers["x-upsert"] = "false"
        headers["cache-control"] = "3600"

        try:
            async with httpx.AsyncClient(timeout=180.0) as client:
                response = await client.post(self._object_url(object_path), headers=headers, content=file_bytes)
            if response.status_code not in (200, 201):
                logger.warning("Supabase Storage upload returned HTTP %s", response.status_code)
                try:
                    payload = response.json() if response.headers.get("content-type", "").startswith("application/json") else {}
                except ValueError:
                    payload = {}
                upstream_message = str(payload.get("message") or payload.get("error") or "").lower() if isinstance(payload, dict) else ""
                if response.status_code in (401, 403):
                    detail = "Supabase rejected the server key. In Render, set SUPABASE_SECRET_KEY to the full secret key from Supabase API Keys, then redeploy."
                elif response.status_code == 404 or "bucket" in upstream_message and "not found" in upstream_message:
                    detail = f"Supabase Storage bucket '{self.bucket}' was not found. Create a private bucket with this exact name in Supabase Storage."
                else:
                    detail = f"Supabase Storage rejected the recording upload (HTTP {response.status_code}). Check that the bucket '{self.bucket}' exists and the full server secret key is configured."
                if response.status_code in (413, 422):
                    detail = f"Supabase Storage rejected the recording size or file type (HTTP {response.status_code}). Check the bucket upload limit; the Supabase Free plan allows files up to 50 MB."
                raise RuntimeError(detail)
        except httpx.HTTPError as error:
            logger.warning("Supabase Storage upload request failed: %s", type(error).__name__)
            raise RuntimeError("Supabase Storage could not be reached. Check the project URL and server environment variables.") from error

        content_url = f"/api/meetings/{quote(meeting_id, safe='')}/recording/content"
        return {
            "status": "success",
            "storage": "supabase_storage",
            "fileId": object_path,
            "filename": filename,
            "webViewLink": content_url,
            "downloadLink": content_url,
            "bucket": self.bucket,
            "mimeType": mime_type,
            "meetingId": meeting_id,
        }

    async def download_recording(self, object_path: str, max_bytes: int = 25 * 1024 * 1024) -> bytes:
        if not self.is_configured():
            raise RuntimeError("Supabase Storage is not configured on the server")
        if not object_path or object_path.startswith("/") or ".." in object_path.split("/"):
            raise RuntimeError("Supabase recording path is invalid")
        content = bytearray()
        try:
            async with httpx.AsyncClient(timeout=120.0) as client:
                async with client.stream("GET", self._object_url(object_path), headers=self._headers()) as response:
                    if response.status_code != 200:
                        logger.warning("Supabase Storage download returned HTTP %s", response.status_code)
                        raise RuntimeError("Supabase Storage could not provide the stored recording")
                    async for chunk in response.aiter_bytes():
                        content.extend(chunk)
                        if len(content) > max_bytes:
                            raise ValueError("Stored recording exceeds the transcription size limit")
        except httpx.HTTPError as error:
            raise RuntimeError("Supabase Storage could not provide the stored recording") from error
        return bytes(content)

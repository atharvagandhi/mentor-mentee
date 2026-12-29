"""Authenticated, rate-limited proxy for AI providers.

Provider credentials are read only from backend environment settings and are
never returned to the browser.
"""

import base64
import logging
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field

from app.config import settings
from app.core.dependencies import get_current_user
from app.core.rate_limit import enforce_rate_limit

router = APIRouter(prefix="/ai", tags=["AI"])
logger = logging.getLogger(__name__)

GROQ_MODELS = {"qwen/qwen3.8-27b", "openai/gpt-oss-20b", "openai/gpt-oss-120b"}
GEMINI_MODELS = {"gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-3.8-flash"}
NVIDIA_MODEL = "nvidia/nemotron-3-ultra-550b-a55b"
NVIDIA_ASR_URL = "https://1598d209-5e27-4d3c-8079-4751568b1081.invocation.api.nvcf.nvidia.com/v1/audio/transcriptions"
MAX_AUDIO_BYTES = 25 * 1024 * 1024

MIME_TO_EXT = {
    "audio/webm": ".webm",
    "audio/ogg": ".ogg",
    "audio/mp4": ".mp4",
    "audio/wav": ".wav",
    "audio/mpeg": ".mp3",
}

WHISPER_DOMAIN_PROMPT = (
    "MIT-ADT University mentorship meeting between a faculty mentor and a student. "
    "Topics may include attendance, CGPA, SGPA, backlogs, internal marks, exams, "
    "assignments, projects, internships, placements, booklet review, and action items."
)

HALLUCINATION_PHRASES = {
    "thank you for watching",
    "thanks for watching",
    "please subscribe",
    "like and subscribe",
    "subtitles by the amara.org community",
    "translated by",
    "transcription by",
    "you",
}


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(max_length=12_000)


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=40)
    groqModel: str | None = None
    geminiModel: str | None = None
    temperature: float = Field(default=0.25, ge=0, le=1)
    maxTokens: int = Field(default=1500, ge=1, le=4096)


def _rate_limit(user_id: str, action: str, maximum: int, seconds: int) -> None:
    enforce_rate_limit(
        "ai", user_id, action, maximum, seconds,
        "AI request limit reached. Try again shortly.",
    )


def _model_or_default(candidate: str | None, allowed: set[str], default: str) -> str:
    return candidate if candidate in allowed else default


def _provider_availability() -> dict[str, bool]:
    return {
        "nvidia": bool(settings.NVIDIA_API_KEY.strip()),
        "gemini": bool(settings.GEMINI_API_KEY.strip()),
        "groq": bool(settings.GROQ_API_KEY.strip()),
    }


@router.get("/status")
def status(user=Depends(get_current_user)):
    """Report provider configuration without exposing credentials."""
    availability = _provider_availability()
    providers = [name for name, available in availability.items() if available]
    return {
        "configured": bool(providers),
        "providers": providers,
        "chatConfigured": availability["nvidia"] or availability["gemini"] or availability["groq"],
        "transcriptionConfigured": availability["nvidia"] or availability["gemini"] or availability["groq"],
        "transcriptionProviders": [
            name for name, available in (
                ("nvidia", availability["nvidia"]),
                ("groq", availability["groq"]),
                ("gemini", availability["gemini"]),
            ) if available
        ],
        "geminiModel": settings.GEMINI_MODEL,
    }


@router.post("/chat")
async def chat(data: ChatRequest, user=Depends(get_current_user)):
    _rate_limit(user["uid"], "chat", maximum=20, seconds=60)
    return await execute_ai_chat(data)


async def execute_ai_chat(data: ChatRequest) -> dict:
    """Execute an AI chat completion across configured providers without route rate-limiting."""
    messages = [message.model_dump() if hasattr(message, "model_dump") else message.dict() for message in data.messages]
    if sum(len(message["content"]) for message in messages) > 40_000:
        raise HTTPException(status_code=413, detail="AI conversation exceeds the size limit")

    async with httpx.AsyncClient(timeout=45.0) as client:
        nvidia_key = settings.NVIDIA_API_KEY.strip()
        if nvidia_key:
            try:
                response = await client.post(
                    "https://integrate.api.nvidia.com/v1/chat/completions",
                    headers={"Authorization": f"Bearer {nvidia_key}"},
                    json={
                        "model": NVIDIA_MODEL,
                        "messages": messages,
                        "temperature": data.temperature,
                        "max_tokens": data.maxTokens,
                    },
                )
                if response.is_success:
                    result = response.json()
                    choice = (result.get("choices") or [{}])[0]
                    message = choice.get("message") or {}
                    content = message.get("content") or message.get("reasoning_content")
                    if content and content.strip():
                        return {"content": content.strip(), "model": NVIDIA_MODEL, "usage": result.get("usage")}
                else:
                    logger.warning("NVIDIA chat request failed with HTTP %s", response.status_code)
            except httpx.HTTPError as error:
                logger.warning("NVIDIA chat request error (%s)", type(error).__name__)

        gemini_key = settings.GEMINI_API_KEY.strip()
        if gemini_key:
            selected = _model_or_default(
                data.geminiModel or settings.GEMINI_MODEL,
                GEMINI_MODELS,
                "gemini-3.8-flash",
            )
            system_text = "\n\n".join(message["content"] for message in messages if message["role"] == "system")
            contents = []
            for message in messages:
                if message["role"] == "system" or not message["content"].strip():
                    continue
                role = "user" if message["role"] == "user" else "model"
                if contents and contents[-1]["role"] == role:
                    contents[-1]["parts"][0]["text"] += "\n\n" + message["content"]
                else:
                    contents.append({"role": role, "parts": [{"text": message["content"]}]})
            if contents and contents[0]["role"] != "user":
                contents[0]["role"] = "user"
            if contents:
                try:
                    gemini_body = {
                        "contents": contents,
                        "generationConfig": {
                            "temperature": data.temperature,
                            "maxOutputTokens": max(data.maxTokens, 2048),
                        },
                    }
                    if system_text:
                        gemini_body["systemInstruction"] = {"parts": [{"text": system_text}]}
                    response = await client.post(
                        f"https://generativelanguage.googleapis.com/v1beta/models/{selected}:generateContent",
                        headers={"x-goog-api-key": gemini_key},
                        json=gemini_body,
                    )
                    if response.is_success:
                        result = response.json()
                        content = "".join(
                            part.get("text", "")
                            for part in ((result.get("candidates") or [{}])[0].get("content") or {}).get("parts", [])
                        ).strip()
                        if content:
                            return {"content": content, "model": selected, "usage": result.get("usageMetadata")}
                    else:
                        logger.warning("Gemini chat request failed with HTTP %s", response.status_code)
                except httpx.HTTPError as error:
                    logger.warning("Gemini chat request error (%s)", type(error).__name__)

        groq_key = settings.GROQ_API_KEY.strip()
        if groq_key:
            selected = _model_or_default(data.groqModel, GROQ_MODELS, "qwen/qwen3.8-27b")
            models = list(dict.fromkeys([selected, "openai/gpt-oss-20b", "openai/gpt-oss-120b"]))
            for model in models:
                try:
                    response = await client.post(
                        "https://api.groq.com/openai/v1/chat/completions",
                        headers={"Authorization": f"Bearer {groq_key}"},
                        json={
                            "model": model,
                            "messages": messages,
                            "temperature": data.temperature,
                            "max_tokens": data.maxTokens,
                        },
                    )
                    if response.is_success:
                        result = response.json()
                        choice = (result.get("choices") or [{}])[0]
                        content = (choice.get("message") or {}).get("content") or (choice.get("message") or {}).get("reasoning")
                        if content and content.strip():
                            return {"content": content.strip(), "model": model, "usage": result.get("usage")}
                    else:
                        logger.warning("Groq chat (%s) failed with HTTP %s", model, response.status_code)
                except httpx.HTTPError as error:
                    logger.warning("Groq chat (%s) error (%s)", model, type(error).__name__)
                    continue

    availability = _provider_availability()
    if not any(availability.values()):
        raise HTTPException(
            status_code=503,
            detail="AI providers are not configured on the server. Set NVIDIA_API_KEY, GEMINI_API_KEY, or GROQ_API_KEY in the backend environment.",
        )
    raise HTTPException(
        status_code=503,
        detail="Configured AI providers could not complete the request. Check provider key validity, model access, quota, and backend deployment logs.",
    )


@router.post("/transcribe")
async def transcribe(file: UploadFile = File(...), user=Depends(get_current_user)):
    _rate_limit(user["uid"], "transcribe", maximum=4, seconds=60)
    allowed_types = {"audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/mpeg"}
    mime_type = (file.content_type or "audio/webm").split(";")[0].lower()
    if mime_type not in allowed_types:
        raise HTTPException(status_code=415, detail="Unsupported audio recording type")
    audio = await file.read(MAX_AUDIO_BYTES + 1)
    if not audio:
        raise HTTPException(status_code=400, detail="Empty audio recording")
    if len(audio) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio recording exceeds the 25 MB limit")

    return await transcribe_audio_bytes(audio, file.filename or "meeting_recording.webm", mime_type)


def _normalize_audio_filename(filename: str, mime_type: str) -> str:
    expected_ext = MIME_TO_EXT.get(mime_type, ".webm")
    safe_name = (filename or "meeting_recording").rsplit("/", 1)[-1].rsplit("\\", 1)[-1].strip()
    stem = safe_name.rsplit(".", 1)[0] if "." in safe_name else safe_name
    stem = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in stem).strip("._-") or "meeting_recording"
    return f"{stem[:80]}{expected_ext}"


def _format_whisper_timestamp(seconds: float) -> str:
    total = max(0, int(seconds))
    mins, secs = divmod(total, 60)
    return f"{mins:02d}:{secs:02d}"


def _clean_whisper_transcript(payload: dict) -> str:
    segments = payload.get("segments")
    if isinstance(segments, list) and segments:
        lines: list[str] = []
        last_normalized = ""
        for seg in segments:
            if not isinstance(seg, dict):
                continue
            text = str(seg.get("text") or "").strip()
            if not text:
                continue
            no_speech = seg.get("no_speech_prob")
            if isinstance(no_speech, (int, float)) and no_speech > 0.85:
                continue
            normalized = text.lower().strip(" .,!?;:\"'")
            if normalized in HALLUCINATION_PHRASES or (normalized and normalized == last_normalized):
                continue
            last_normalized = normalized
            start = seg.get("start")
            if isinstance(start, (int, float)):
                lines.append(f"[{_format_whisper_timestamp(start)}] {text}")
            else:
                lines.append(text)
        if lines:
            return "\n".join(lines).strip()

    raw_text = str(payload.get("text") or "").strip()
    if raw_text.lower().strip(" .,!?;:\"'") in HALLUCINATION_PHRASES:
        return ""
    return raw_text


def _whisper_transcript_is_truncated(payload: dict) -> bool:
    """Detect a transcript that only covers the start of a longer recording.

    Whisper reports both the decoded media duration and segment end times. If
    speech ends far before the media ends, the result may have been cut short
    (the failure mode that previously replaced a full live transcript with
    only the opening seconds). Long pauses are possible, so use a generous
    threshold and let the next provider try before rejecting the result.
    """
    duration = payload.get("duration")
    segments = payload.get("segments")
    if not isinstance(duration, (int, float)) or duration < 120 or not isinstance(segments, list) or not segments:
        return False
    ends = [segment.get("end") for segment in segments if isinstance(segment, dict) and isinstance(segment.get("end"), (int, float))]
    if not ends:
        return False
    tail_gap = max(0, float(duration) - max(ends))
    return tail_gap > max(90, float(duration) * 0.25)


async def transcribe_audio_bytes(audio: bytes, filename: str, mime_type: str) -> dict:
    """Transcribe supplied audio bytes through configured server-side providers."""
    clean_mime = (mime_type or "audio/webm").split(";")[0].lower().strip()
    if clean_mime == "video/webm":
        clean_mime = "audio/webm"
    elif clean_mime == "video/mp4":
        clean_mime = "audio/mp4"
    upload_name = _normalize_audio_filename(filename, clean_mime)

    async with httpx.AsyncClient(timeout=105.0) as client:
        # Use NVIDIA's Parakeet ASR endpoint first, then retain the existing
        # multilingual Groq/Gemini fallbacks if NVIDIA is unavailable or rejects
        # the uploaded container/format.
        nvidia_key = settings.NVIDIA_API_KEY.strip()
        if nvidia_key:
            try:
                response = await client.post(
                    NVIDIA_ASR_URL,
                    headers={"Authorization": f"Bearer {nvidia_key}"},
                    data={"language": "en-US", "response_format": "json"},
                    files={"file": (upload_name, audio, clean_mime)},
                )
                if response.is_success:
                    payload = response.json()
                    text = str(payload.get("text") or payload.get("transcript") or "").strip()
                    if not text and isinstance(payload.get("results"), list):
                        text = " ".join(
                            str(alternative.get("transcript") or "").strip()
                            for result in payload["results"] if isinstance(result, dict)
                            for alternative in (result.get("alternatives") or [])
                            if isinstance(alternative, dict) and alternative.get("transcript")
                        ).strip()
                    if text:
                        return {"text": text, "model": "nvidia/parakeet-ctc-1.1b-asr", "complete": True}
                    logger.warning("NVIDIA Parakeet returned an empty transcript for %s", upload_name)
                else:
                    logger.warning("NVIDIA Parakeet transcription failed with HTTP %s", response.status_code)
            except (httpx.HTTPError, ValueError) as error:
                logger.warning("NVIDIA Parakeet transcription error (%s)", type(error).__name__)

        # Groq Whisper is the multilingual fallback; Gemini can also transcribe
        # audio and label speakers when Groq is unavailable or returns a partial.
        groq_key = settings.GROQ_API_KEY.strip()
        if groq_key:
            try:
                response = await client.post(
                    "https://api.groq.com/openai/v1/audio/transcriptions",
                    headers={"Authorization": f"Bearer {groq_key}"},
                    data={
                        "model": "whisper-large-v3-turbo",
                        "temperature": "0.0",
                        "response_format": "verbose_json",
                        "prompt": WHISPER_DOMAIN_PROMPT,
                    },
                    files={"file": (upload_name, audio, clean_mime)},
                )
                if response.is_success:
                    payload = response.json()
                    text = _clean_whisper_transcript(payload)
                    if text:
                        if _whisper_transcript_is_truncated(payload):
                            logger.warning(
                                "Groq Whisper transcript covered only the beginning of a %ss recording; trying fallback provider",
                                int(payload.get("duration", 0)),
                            )
                        else:
                            return {"text": text, "model": "whisper-large-v3-turbo", "complete": True}
                    logger.warning("Groq Whisper returned an empty or filtered transcript for %s", upload_name)
                else:
                    logger.warning("Groq Whisper transcription failed with HTTP %s", response.status_code)
            except httpx.HTTPError as error:
                logger.warning("Groq Whisper transcription error (%s)", type(error).__name__)

        gemini_key = settings.GEMINI_API_KEY.strip()
        if gemini_key:
            gemini_model = _model_or_default(settings.GEMINI_MODEL, GEMINI_MODELS, "gemini-3.8-flash")
            try:
                response = await client.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{gemini_model}:generateContent",
                    headers={"x-goog-api-key": gemini_key},
                    json={
                        "contents": [{"parts": [
                            {"inlineData": {"mimeType": clean_mime, "data": base64.b64encode(audio).decode("ascii")}},
                            {"text": (
                                "Transcribe this university mentorship meeting audio verbatim from beginning to end. "
                                "Include accurate punctuation and timestamps like [MM:SS] when speakers switch, "
                                "labeling speakers as [Mentor] and [Student] when distinguishable. "
                                "Preserve English, Hindi, or Marathi terms faithfully (translate only if unclear). "
                                "Do not summarize, invent words, or stop early. Return only the transcript."
                            )},
                        ]}],
                        "generationConfig": {"temperature": 0.1, "maxOutputTokens": 8192},
                    },
                )
                if response.is_success:
                    result = response.json()
                    text = "".join(
                        part.get("text", "")
                        for part in ((result.get("candidates") or [{}])[0].get("content") or {}).get("parts", [])
                    ).strip()
                    if text:
                        return {"text": text, "model": gemini_model}
                    logger.warning("Gemini transcription returned an empty transcript for %s", upload_name)
                else:
                    logger.warning("Gemini transcription failed with HTTP %s", response.status_code)
            except httpx.HTTPError as error:
                logger.warning("Gemini transcription error (%s)", type(error).__name__)

    if not any((
        settings.NVIDIA_API_KEY.strip(),
        settings.GROQ_API_KEY.strip(),
        settings.GEMINI_API_KEY.strip(),
    )):
        raise HTTPException(
            status_code=503,
            detail="Audio transcription is not configured. Set NVIDIA_API_KEY, GROQ_API_KEY, or GEMINI_API_KEY in the backend environment.",
        )
    raise HTTPException(
        status_code=503,
        detail="Configured transcription providers could not transcribe this recording. Check key validity, model access, quota, and backend deployment logs.",
    )

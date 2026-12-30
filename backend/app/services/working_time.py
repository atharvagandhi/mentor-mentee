"""Working-time calculations used by operational follow-up reporting."""
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

INDIA = ZoneInfo("Asia/Kolkata")
WORK_START = time(9, 0)
WORK_END = time(17, 0)


def parse_datetime(value) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(INDIA)


def _next_workday_start(value: datetime) -> datetime:
    next_day = value.date() + timedelta(days=1)
    while next_day.weekday() >= 5:
        next_day += timedelta(days=1)
    return datetime.combine(next_day, WORK_START, INDIA)


def add_working_hours(value, hours: float = 8) -> datetime | None:
    cursor = parse_datetime(value)
    if cursor is None:
        return None
    remaining = max(0.0, float(hours))
    if cursor.weekday() >= 5:
        while cursor.weekday() >= 5:
            cursor = datetime.combine(cursor.date() + timedelta(days=1), WORK_START, INDIA)
    if cursor.time() < WORK_START:
        cursor = datetime.combine(cursor.date(), WORK_START, INDIA)
    elif cursor.time() >= WORK_END:
        cursor = _next_workday_start(cursor)
    while remaining > 0:
        end_of_day = datetime.combine(cursor.date(), WORK_END, INDIA)
        available = max(0.0, (end_of_day - cursor).total_seconds() / 3600)
        if remaining <= available:
            return cursor + timedelta(hours=remaining)
        remaining -= available
        cursor = _next_workday_start(cursor)
    return cursor


def iso_or_none(value: datetime | None) -> str | None:
    return value.isoformat() if value else None

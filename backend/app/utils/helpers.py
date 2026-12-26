from datetime import datetime, timezone
from uuid import uuid4

def get_timestamp() -> str:
    return datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')

def generate_id() -> str:
    return str(uuid4())

def parse_date(date_str: str) -> datetime:
    return datetime.fromisoformat(date_str.replace('Z', '+00:00'))

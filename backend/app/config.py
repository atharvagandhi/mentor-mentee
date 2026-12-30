from urllib.parse import urlparse

from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    DATA_BACKEND: str = 'supabase'
    SUPABASE_DB_URL: str = ''
    SUPABASE_MIGRATION_DB_URL: str = ''
    SUPABASE_PUBLISHABLE_KEY: str = ''
    FIREBASE_CREDENTIALS_PATH: str = 'serviceAccountKey.json'
    FIREBASE_CREDENTIALS_JSON: str = ''
    FIREBASE_PROJECT_ID: str = ''
    # Set this in the backend environment. Never ship the Identity Toolkit key
    # as a backend source-code default.
    FIREBASE_WEB_API_KEY: str = ''
    SESSION_COOKIE_NAME: str = 'lumina_session'
    SESSION_COOKIE_SECURE: bool = True
    LEGACY_SUPER_ADMIN_EMAIL: str = ''
    CORS_ORIGINS: str = 'https://mentormenteemitadt.netlify.app'
    SMTP_HOST: str = 'smtp.gmail.com'
    SMTP_PORT: int = 587
    SMTP_USER: str = ''
    SMTP_PASSWORD: str = ''

    # Google Drive Recording Storage Configuration
    GOOGLE_DRIVE_FOLDER_ID: str = ''
    GOOGLE_DRIVE_API_KEY: str = ''
    GOOGLE_SERVICE_ACCOUNT_JSON: str = ''
    GOOGLE_SERVICE_ACCOUNT_PATH: str = ''
    # Optional private Supabase Storage backend for meeting recordings.
    RECORDING_STORAGE_PROVIDER: str = 'google_drive'
    SUPABASE_URL: str = ''
    SUPABASE_SECRET_KEY: str = ''
    SUPABASE_STORAGE_BUCKET: str = 'meeting-recordings'
    GROQ_API_KEY: str = ''
    GEMINI_API_KEY: str = ''
    GEMINI_MODEL: str = 'gemini-3.8-flash'
    NVIDIA_API_KEY: str = ''
    # Optional coturn-compatible REST credentials or static TURN credentials for WebRTC relay fallback.
    TURN_URLS: str = ''
    TURN_SHARED_SECRET: str = ''
    TURN_USERNAME: str = 'lumina'
    TURN_CREDENTIAL: str = ''
    # Optional Metered Open Relay REST credentials. Keep the API key server-side;
    # /meetings/ice-servers returns only short-lived ICE credentials.
    METERED_TURN_CREDENTIALS_URL: str = ''
    METERED_TURN_API_KEY: str = ''

    class Config:
        env_file = ".env"
        extra = "ignore"

    @property
    def cors_origins_list(self) -> list[str]:
        origins = []
        for configured_origin in self.CORS_ORIGINS.split(','):
            origin = configured_origin.strip().rstrip('/')
            if not origin:
                continue
            # Render configurations sometimes use CORS_ORIGINS=* by habit.
            # Wildcard CORS cannot be combined safely with credentials, so
            # interpret that legacy value as the published portal origin.
            if origin == '*':
                origin = 'https://mentormenteemitadt.netlify.app'
            parsed = urlparse(origin)
            try:
                parsed.port
            except ValueError as error:
                raise ValueError('CORS_ORIGINS contains an invalid port') from error
            if (
                parsed.scheme not in {'http', 'https'}
                or not parsed.netloc
                or parsed.path
                or parsed.params
                or parsed.query
                or parsed.fragment
                or parsed.username
                or parsed.password
            ):
                raise ValueError('CORS_ORIGINS must contain exact HTTP(S) origins; wildcards and paths are not allowed')
            normalized = f'{parsed.scheme.lower()}://{parsed.netloc.lower()}'
            if normalized not in origins:
                origins.append(normalized)
        if not origins:
            raise ValueError('CORS_ORIGINS must contain at least one allowed origin')
        return origins

settings = Settings()

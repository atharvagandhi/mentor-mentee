"""Shared Supabase authentication and database clients."""
from app.config import settings
from app.supabase.auth import SupabaseAuth
from app.supabase.documents import Database

db = Database() if (settings.SUPABASE_DB_URL or settings.SUPABASE_MIGRATION_DB_URL) else None
supabase_auth = SupabaseAuth() if settings.SUPABASE_URL and settings.SUPABASE_SECRET_KEY else None

def initialize_supabase():
    return db is not None and supabase_auth is not None

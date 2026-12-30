"""Compatibility imports for services that use the Lumina data and auth interfaces.

All operations use Supabase. The module path remains for existing service imports.
"""
from app.config import settings
from app.supabase.auth import SupabaseAuth
from app.supabase.documents import Database

db = Database() if (settings.SUPABASE_DB_URL or settings.SUPABASE_MIGRATION_DB_URL) else None
firebase_auth = SupabaseAuth() if settings.SUPABASE_URL and settings.SUPABASE_SECRET_KEY else None


def initialize_firebase():
    return db is not None and firebase_auth is not None

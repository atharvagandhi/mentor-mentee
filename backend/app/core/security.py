"""
Password hashing, bearer token verification, and RBAC helpers
"""
from app.supabase.client import supabase_auth

def verify_supabase_token(token: str) -> dict:
    if not supabase_auth:
        raise RuntimeError("Supabase authentication is not configured")
    return supabase_auth.verify_id_token(token)

def set_custom_claims(uid: str, claims: dict):
    supabase_auth.set_custom_user_claims(uid, claims)

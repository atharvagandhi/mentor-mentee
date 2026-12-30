"""Supabase Auth administration and server-side token verification."""
from types import SimpleNamespace

import httpx

from app.config import settings
from app.core.exceptions import BadRequestException, ServiceUnavailableException


class SupabaseAuth:
    def _request(self, method, path, *, token=None, admin=False, data=None):
        key = settings.SUPABASE_SECRET_KEY if admin else settings.SUPABASE_PUBLISHABLE_KEY
        if not settings.SUPABASE_URL or not key:
            raise RuntimeError("Supabase Auth is not configured")
        headers = {"apikey": key}
        if token:
            headers["Authorization"] = "Bearer " + token
        response = httpx.request(method, settings.SUPABASE_URL.rstrip("/") + "/auth/v1/" + path,
                                 headers=headers, json=data, timeout=20)
        if not response.is_success:
            # Translate known account creation errors without exposing upstream bodies.
            if admin and method == "POST" and path == "admin/users" and response.status_code in (400, 422):
                try:
                    code = response.json().get("code") or response.json().get("error_code")
                except (ValueError, AttributeError):
                    code = None
                if code in {"email_exists", "user_already_exists", "identity_already_exists"}:
                    raise BadRequestException("Email already registered")
                if code in {"weak_password", "password_too_short"}:
                    raise BadRequestException("Password does not meet Supabase password requirements")
                if code in {"email_address_invalid", "validation_failed"}:
                    raise BadRequestException("Supabase rejected the account details. Check the email and password.")
                raise BadRequestException("Supabase rejected the account details. Check the email and password.")
            if response.status_code >= 500 or response.status_code == 429:
                raise ServiceUnavailableException("Supabase Auth is temporarily unavailable. Please retry later.")
            # Do not expose upstream response bodies, which can contain credentials.
            raise RuntimeError("Supabase Auth request failed (" + str(response.status_code) + ")")
        return response.json() if response.content else {}

    def sign_in(self, email, password):
        return self._request("POST", "token?grant_type=password", data={"email": email, "password": password})

    def refresh(self, refresh_token):
        return self._request("POST", "token?grant_type=refresh_token", data={"refresh_token": refresh_token})

    def recover(self, email):
        return self._request("POST", "recover?redirect_to=https%3A%2F%2Fmentormenteemitadt.netlify.app%2F", data={"email": email})

    def create_user(self, email, password=None, display_name=None, email_confirm=True):
        data = {"email": email, "email_confirm": email_confirm,
                "user_metadata": {"name": display_name or ""}}
        if password:
            data["password"] = password
        user = self._request("POST", "admin/users", admin=True, data=data)
        return SimpleNamespace(uid=user["id"], email=user.get("email"))

    def delete_user(self, uid):
        self._request("DELETE", "admin/users/" + str(uid), admin=True)

    def set_custom_user_claims(self, uid, claims):
        self._request("PUT", "admin/users/" + str(uid), admin=True, data={"app_metadata": claims})

    def verify_id_token(self, token, **_):
        user = self._request("GET", "user", token=token)
        return {**(user.get("app_metadata") or {}), "uid": user["id"],
                "email": user.get("email"), "email_verified": bool(user.get("email_confirmed_at")),
                "name": (user.get("user_metadata") or {}).get("name")}

    def verify_phone_proof(self, token, **kwargs):
        import base64
        import json
        user = self._request("GET", "user", token=token)
        payload = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        methods = {item.get("method") for item in claims.get("amr", []) if isinstance(item, dict)}
        if not user.get("phone_confirmed_at") or not methods.intersection({"otp", "phone", "sms"}):
            raise RuntimeError("A verified SMS session is required")
        return {"phone_number": user.get("phone")}

    def verify_session_cookie(self, token, **kwargs):
        return self.verify_id_token(token, **kwargs)

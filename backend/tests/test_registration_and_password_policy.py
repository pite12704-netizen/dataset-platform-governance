"""Tests for 8-64 char 3-of-4 password policy and in-form 6-digit email verification code flow."""
import email as email_lib
import re
from datetime import timedelta
from pathlib import Path

from sqlalchemy import inspect, select

from app.config import Settings
from app.db import Database, now
from app.models import EmailVerificationCode


def test_password_policy_requires_length_and_three_categories(client):
    for idx, bad_pw in enumerate([
        "Aa1!567",
        "Aa1!" + "x" * 61,
        "abcdefgh1234",
        "ABCDEFGH1234",
        "Abcdefghijkl",
        "Abcd 1234!",
    ]):
        resp = client.post("/api/v1/auth/register", json={
            "email": f"badpw{idx}@example.test", "name": "bad", "password": bad_pw,
        })
        assert resp.status_code == 422, (bad_pw, resp.text)

    for idx, good_pw in enumerate([
        "Abcdef12",
        "abcdef1!",
        "ABCDEF1!",
        "Abcdefg!",
        "Aa1!" + "z" * 60,
    ]):
        resp = client.post("/api/v1/auth/register", json={
            "email": f"goodpw{idx}@example.test", "name": "good", "password": good_pw,
        })
        assert resp.status_code == 201, (good_pw, resp.text)

    bad_reset = client.post("/api/v1/auth/reset-password", json={
        "token": "t" * 24, "password": "onlylowercase123",
    })
    assert bad_reset.status_code == 422
    assert "3 类" in bad_reset.json()["message"]


def test_register_with_6digit_email_code_cooldown_lockout_and_autologin(client, app, tmp_path):
    app.state.settings.require_verification = True
    addr = "code-user@example.test"

    r1 = client.post("/api/v1/auth/register/code", json={"email": addr})
    assert r1.status_code == 200, r1.text
    assert r1.json()["cooldown_seconds"] == 60
    r2 = client.post("/api/v1/auth/register/code", json={"email": addr})
    assert r2.status_code == 429
    assert r2.headers.get("retry-after") == "60"

    def _latest_code():
        files = sorted(app.state.settings.mail_spool.glob("*.eml"), key=lambda p: p.stat().st_mtime)
        msg = email_lib.message_from_string(files[-1].read_text(encoding="utf-8"))
        body = msg.get_payload(decode=True).decode("utf-8")
        return re.search(r"(\d{6})", body).group(1)

    first_code = _latest_code()
    wrong_code = "000000" if first_code != "000000" else "999999"

    for _ in range(5):
        bad = client.post("/api/v1/auth/register", json={
            "email": addr, "name": "小李", "password": "ValidPass123!", "code": wrong_code,
        })
        assert bad.status_code == 400
    locked = client.post("/api/v1/auth/register", json={
        "email": addr, "name": "小李", "password": "ValidPass123!", "code": first_code,
    })
    assert locked.status_code == 400

    with app.state.db.Session() as db:
        for row in db.scalars(select(EmailVerificationCode)):
            row.created_at = now() - timedelta(seconds=90)
        db.commit()
    r3 = client.post("/api/v1/auth/register/code", json={"email": addr})
    assert r3.status_code == 200
    second_code = _latest_code()
    reg = client.post("/api/v1/auth/register", json={
        "email": addr, "name": "小李", "password": "ValidPass123!", "code": second_code,
    })
    assert reg.status_code == 201, reg.text
    payload = reg.json()
    assert payload["verified"] is True and payload["access_token"]
    me = client.get("/api/v1/auth/me", headers={"Authorization": "Bearer " + payload["access_token"]})
    assert me.status_code == 200 and me.json()["email"] == addr and me.json()["verified"] is True
    assert client.post("/api/v1/auth/register/code", json={"email": addr}).status_code == 409

    from alembic import command
    from alembic.config import Config
    import app as app_pkg

    db_file = tmp_path / "email_code_mig.db"
    cfg = Config(str(Path(app_pkg.__file__).parents[1] / "alembic.ini"))
    cfg.attributes["settings"] = Settings(
        _env_file=None, secret_key="A" * 40, database_url=f"sqlite:///{db_file.as_posix()}"
    )
    command.upgrade(cfg, "head")
    check_db = Database(f"sqlite:///{db_file.as_posix()}")
    try:
        assert "email_verification_codes" in inspect(check_db.engine).get_table_names()
    finally:
        check_db.engine.dispose()
    command.downgrade(cfg, "e24b7c91d602")
    command.upgrade(cfg, "head")

"""Where FTP comes from: Garmin and Strava, the athlete's choice between them, and a warning (web and
email) when the two disagree."""

import asyncio

from app import mailer, profile_sync
from app.db import Connection, SessionLocal, User
from app.providers import garmin, strava
from app.security import encrypt_json


class _Resp:
    def __init__(self, status, body):
        self.status_code, self._body = status, body

    def json(self):
        return self._body

    def raise_for_status(self):
        pass


class _Client:
    def __init__(self, athlete):
        self.athlete = athlete

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def get(self, url, **kw):
        return _Resp(200, self.athlete if url.endswith("/athlete") else [])


def _strava_sync(monkeypatch, uid, athlete, scope="read,profile:read_all,activity:read_all"):
    monkeypatch.setattr(strava.httpx, "AsyncClient", lambda **kw: _Client(athlete))

    async def token(db, conn, client):
        return "t"

    monkeypatch.setattr(strava, "_access_token", token)
    with SessionLocal() as db:
        conn = Connection(user_id=uid, provider="strava", token_enc=encrypt_json({"scope": scope}))
        db.add(conn)
        db.commit()
        asyncio.run(strava.sync(db, conn))
        db.delete(conn)
        db.commit()


def _garmin_sync(monkeypatch, uid, thresholds):
    monkeypatch.setattr(garmin, "_fetch", lambda *a: ("{}", [], [], None, thresholds if a[4] else None))
    with SessionLocal() as db:
        conn = Connection(user_id=uid, provider="garmin", token_enc=encrypt_json({"tokens": "{}"}))
        db.add(conn)
        db.commit()
        asyncio.run(garmin.sync(db, conn))
        db.delete(conn)
        db.commit()


def _mail(monkeypatch):
    sent = []

    async def fake_send(to, subject, text):
        sent.append((to, subject, text))

    monkeypatch.setattr(mailer, "send", fake_send)
    monkeypatch.setattr(mailer, "configured", lambda: True)
    return sent


def test_strava_ftp_needs_the_profile_permission(make_user, monkeypatch):
    _mail(monkeypatch)
    p = make_user("a@example.com")
    uid = p.get("/api/auth/me").json()["id"]
    _strava_sync(monkeypatch, uid, {"ftp": 230}, scope="read,activity:read_all")  # an older link
    assert p.get("/api/auth/me").json()["ftp_watts"] is None
    _strava_sync(monkeypatch, uid, {"ftp": 230})
    me = p.get("/api/auth/me").json()
    assert me["ftp_watts"] == 230 and me["profile_sources"]["ftp_watts"]["source"] == "strava"
    assert strava.parse_athlete({"ftp": None}) == {} and strava.parse_athlete({"ftp": 9999}) == {}


def test_choice_of_source_and_mismatch_warning(make_user, monkeypatch):
    sent = _mail(monkeypatch)
    p = make_user("a@example.com", "Anna")
    uid = p.get("/api/auth/me").json()["id"]
    _garmin_sync(monkeypatch, uid, {"ftp_watts": 250, "lthr_bpm": 165, "max_hr_bpm": 190})
    _strava_sync(monkeypatch, uid, {"ftp": 230})  # auto: the latest change wins
    me = p.get("/api/auth/me").json()
    assert me["ftp_watts"] == 230
    assert me["threshold_mismatch"] == [{"field": "ftp_watts", "garmin": 250, "strava": 230, "used": 230}]
    assert len(sent) == 1 and "Garmin 250 W, Strava 230 W" in sent[0][2]
    _strava_sync(monkeypatch, uid, {"ftp": 230})
    assert len(sent) == 1  # told once about the same difference

    # Garmin only: its value at once, and Strava's later changes are only shown.
    me = p.request("PATCH", "/api/me", json={"threshold_source": "garmin"}).json()
    assert me["threshold_source"] == "garmin" and me["ftp_watts"] == 250
    _strava_sync(monkeypatch, uid, {"ftp": 240})
    assert p.get("/api/auth/me").json()["ftp_watts"] == 250
    synced = p.get("/api/me/profile/synced").json()["ftp_watts"]["all"]
    assert {(x["provider"], x["value"]) for x in synced} == {("garmin", 250), ("strava", 240)}
    assert len(sent) == 2  # a new difference: a new email

    # Only what's typed in: no app changes it.
    p.request("PATCH", "/api/me", json={"threshold_source": "manual", "ftp_watts": 245})
    _garmin_sync(monkeypatch, uid, {"ftp_watts": 260})
    assert p.get("/api/auth/me").json()["ftp_watts"] == 245
    # Taking Strava's value by hand still works, and stays as typed in.
    r = p.request("POST", "/api/me/profile/use-synced", json={"field": "ftp_watts", "provider": "strava"})
    assert r.json()["ftp_watts"] == 240 and r.json()["profile_sources"]["ftp_watts"]["source"] == "manual"


def test_admin_sets_the_source_for_an_athlete(make_user, monkeypatch):
    from app import runtime

    real_get = runtime.get
    monkeypatch.setattr(runtime, "get", lambda k, *a, **kw: "on" if k == "admin_view_data" else real_get(k, *a, **kw))
    _mail(monkeypatch)
    admin = make_user("admin@example.com", "Admin")
    p = make_user("a@example.com", "Anna")
    uid = p.get("/api/auth/me").json()["id"]
    _garmin_sync(monkeypatch, uid, {"ftp_watts": 250})
    _strava_sync(monkeypatch, uid, {"ftp": 230})
    r = admin.request("PATCH", f"/api/athletes/{uid}/thresholds", json={"threshold_source": "garmin"})
    assert r.status_code == 200, r.text
    out = admin.get(f"/api/athletes/{uid}").json()
    assert out["threshold_source"] == "garmin" and out["ftp_watts"] == 250
    assert out["threshold_mismatch"][0]["strava"] == 230
    with SessionLocal() as db:
        assert profile_sync.follows(db.get(User, uid), "strava", "ftp_watts") is False

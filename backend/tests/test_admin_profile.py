"""An admin (or a coach) sets an athlete's training values: FTP, LTHR, max HR, weight and time zone; and the
Data health page as someone else reads it."""

from datetime import timedelta

from app import runtime
from app.db import AccessLog, Activity, Grant, SessionLocal, User, utcnow


def _admin_on(monkeypatch):
    real_get = runtime.get
    monkeypatch.setattr(runtime, "get", lambda k, *a, **kw: "on" if k == "admin_view_data" else real_get(k, *a, **kw))
    return real_get


def _people(make_user):
    athlete = make_user("michelle@example.com", "Michelle Retief")
    aid = athlete.get("/api/auth/me").json()["id"]
    admin = make_user("admin@example.com", "Admin")
    with SessionLocal() as db:
        db.get(User, admin.get("/api/auth/me").json()["id"]).is_admin = True
        db.commit()
    return athlete, aid, admin


def test_admin_sets_training_values(make_user, monkeypatch):
    athlete, aid, admin = _people(make_user)
    body = {"ftp_watts": 210, "lthr_bpm": 168, "weight_kg": 58.5, "timezone": "Africa/Johannesburg"}
    assert admin.request("PATCH", f"/api/athletes/{aid}/thresholds", json=body).status_code == 404  # setting off
    _admin_on(monkeypatch)
    assert admin.get(f"/api/athletes/{aid}").json()["can_edit_profile"] is True
    r = admin.request("PATCH", f"/api/athletes/{aid}/thresholds", json=body)
    assert r.status_code == 200, r.text
    me = athlete.get("/api/auth/me").json()
    assert (me["ftp_watts"], me["lthr_bpm"], me["weight_kg"], me["timezone"]) == (
        210,
        168,
        58.5,
        "Africa/Johannesburg",
    )
    with SessionLocal() as db:
        logged = db.query(AccessLog).filter_by(athlete_id=aid, resource="profile: training values changed")
        assert logged.count() == 1
    assert admin.request("PATCH", f"/api/athletes/{aid}/thresholds", json={"timezone": "Mars/Base"}).status_code == 422


def test_coach_needs_the_weight_share_for_weight(make_user):
    athlete, aid, _ = _people(make_user)
    coach = make_user("coach@example.com", "Coach")
    cid = coach.get("/api/auth/me").json()["id"]
    with SessionLocal() as db:
        db.add(Grant(athlete_id=aid, coach_id=cid, scopes=["profile"], role="coach", status="active"))
        db.commit()
    assert coach.get(f"/api/athletes/{aid}").json()["can_edit_profile"] is True
    assert coach.request("PATCH", f"/api/athletes/{aid}/thresholds", json={"ftp_watts": 200}).status_code == 200
    assert coach.request("PATCH", f"/api/athletes/{aid}/thresholds", json={"weight_kg": 60}).status_code == 404


def test_data_health_as_someone_else_reads_it(make_user, monkeypatch):
    athlete, aid, admin = _people(make_user)
    now = utcnow()
    with SessionLocal() as db:
        for src in ("strava", "garmin"):  # one session from two sources: "1 copy"
            db.add(
                Activity(user_id=aid, source=src, external_id=f"{src}1", name="Ride", sport="Ride",
                         start_time=now - timedelta(days=2), duration_s=3600, distance_m=30000, tss=50)
            )  # fmt: skip
        db.commit()
    _admin_on(monkeypatch)
    d = admin.get(f"/api/athletes/{aid}/diagnostics").json()
    items = {i["text"]: i for s in d["sections"] for i in s["items"]}
    assert any(t.startswith("1 copy of the same session") for t in items)
    ftp = next(i for t, i in items.items() if t.startswith("FTP not set"))
    assert ftp["link"] == f"/athletes/{aid}" and ftp["fix"].startswith("Set it on Michelle's page")
    connections = [i for t, i in items.items() if "fix" in i and "Connections" in i["fix"]]
    assert all("link" not in i and i["fix"].startswith("For Michelle") for i in connections)
    # The athlete's own view keeps their own Profile link.
    own = athlete.get("/api/athletes/me/diagnostics").json()
    mine = next(i for s in own["sections"] for i in s["items"] if i["text"].startswith("FTP not set"))
    assert mine["link"] == "/profile"

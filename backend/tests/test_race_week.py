"""Five things for race days: the race-week email, time zone at sign-up, merging duplicate calendar events,
and athletes missing training values (Admin → Users)."""

import asyncio
from datetime import date, timedelta

from app import admin_users, mailer, race_jobs, weather
from app.db import EventNote, Race, RaceEvent, Segment, SessionLocal, User
from tests.conftest import Proxy

TODAY = date(2026, 3, 2)
RACE = TODAY + timedelta(days=3)


def _mail(monkeypatch):
    sent = []

    async def fake_send(to, subject, text):
        sent.append((to, subject, text))

    monkeypatch.setattr(mailer, "send", fake_send)
    monkeypatch.setattr(mailer, "configured", lambda: True)
    return sent


def _race_with_course(uid):
    with SessionLocal() as db:
        seg = Segment(athlete_id=uid, strava_id=1, kind="route", name="Argus", polyline="_p~iF~ps|U_ulLnnqC")
        ev = RaceEvent(name="Cape Town Cycle Tour", event_date=RACE)
        db.add_all([seg, ev])
        db.flush()
        db.add(
            EventNote(event_id=ev.id, author_id=uid, body="Water at Chapman's Peak.\nStrong SE wind at Smitswinkel.")
        )
        r = Race(user_id=uid, code="argus", name="Cape Town Cycle Tour", target_date=RACE, start_time="06:40",
                 target_seconds=3 * 3600 + 20 * 60, distance_km=109, segment_id=seg.id, event_id=ev.id)  # fmt: skip
        db.add(r)
        db.commit()
        return r.id


def test_race_week_email_once_with_weather_and_notes(make_user, monkeypatch):
    sent = _mail(monkeypatch)
    p = make_user("rider@example.com", "Rider")
    uid = p.get("/api/auth/me").json()["id"]
    rid = _race_with_course(uid)

    async def fake_forecast(encoded, minutes, start, today):
        assert minutes == 200 and start == "06:40"
        ride = {"date": RACE.isoformat(), "start": "06:40", "finish": "10:00", "icon": "☀️", "label": "Clear",
                "temp_min": 14, "temp_max": 22, "wind_kmh": 25, "wind_from": "SE", "gusts_kmh": 40,
                "rain_chance": 0, "share": {"head": 40}}  # fmt: skip
        return {"days": [{"date": RACE.isoformat(), "ride": ride}]}

    monkeypatch.setattr(weather, "route_forecast", fake_forecast)
    # Too early: four days before.
    with SessionLocal() as db:
        assert asyncio.run(race_jobs.send_week_emails(db, TODAY - timedelta(days=1))) == 0
    assert asyncio.run(race_jobs.run(TODAY))["week"] == 1
    to, subject, text = sent[0]
    assert to == "rider@example.com" and subject == "CoachQuest: Cape Town Cycle Tour in 3 days"
    assert "start 06:40" in text and "your target 3:20" in text
    assert "wind 25 km/h from the SE" in text and "headwind on 40% of the course" in text
    assert "Water at Chapman's Peak. Strong SE wind" in text and f"/races/{rid}/review" in text
    assert asyncio.run(race_jobs.run(TODAY + timedelta(days=1)))["week"] == 0  # once per race


def test_no_race_week_email_when_switched_off(make_user, monkeypatch):
    sent = _mail(monkeypatch)
    p = make_user("rider@example.com", "Rider")
    uid = p.get("/api/auth/me").json()["id"]
    with SessionLocal() as db:
        db.add(Race(user_id=uid, code="x", name="No course", target_date=RACE))
        db.get(User, uid).notify_races = False
        db.commit()
    assert asyncio.run(race_jobs.run(TODAY))["week"] == 0 and not sent
    with SessionLocal() as db:
        db.get(User, uid).notify_races = True
        db.commit()
    assert asyncio.run(race_jobs.run(TODAY))["week"] == 1  # without a course: no weather, still the email
    assert "weather" not in sent[0][2].split("Your race page")[0]


def test_sign_up_keeps_the_browsers_time_zone(client):
    p = Proxy(client)
    r = p.post(
        "/api/auth/register",
        json={
            "email": "a@example.com",
            "password": "correct horse battery",
            "display_name": "A",
            "timezone": "Africa/Johannesburg",
        },  # fmt: skip
    )
    assert r.status_code == 200 and r.json()["timezone"] == "Africa/Johannesburg"
    r = Proxy(client).post(
        "/api/auth/register",
        json={
            "email": "b@example.com",
            "password": "correct horse battery",
            "display_name": "B",
            "timezone": "Not/AZone",
        },  # fmt: skip
    )
    assert r.status_code == 200, r.text
    assert r.json()["timezone"] is None  # a bad one is ignored, not an error


def test_admin_merges_a_duplicate_event(make_user):
    admin = make_user("admin@example.com", "Admin")
    a, b = make_user("a@example.com", "Anna"), make_user("b@example.com", "Ben")
    day = (date.today() + timedelta(days=30)).isoformat()
    keep = a.request("POST", "/api/race-events", json={"name": "Argus", "event_date": day}).json()
    dup = b.request(
        "POST", "/api/race-events", json={"name": "Cape Town Cycle Tour", "event_date": day, "location": "Cape Town"}
    ).json()
    a.request("POST", f"/api/race-events/{dup['id']}/join", json={"show": True})  # Anna is in both
    b.request("POST", f"/api/race-events/{dup['id']}/join", json={"show": True})
    a.request("POST", f"/api/race-events/{keep['id']}/join", json={"show": True})
    b.request("POST", f"/api/race-events/{dup['id']}/notes", json={"body": "Windy at the top"})
    url = f"/api/race-events/{dup['id']}/merge"
    assert b.request("POST", url, json={"into_id": keep["id"]}).status_code == 403
    r = admin.request("POST", url, json={"into_id": keep["id"]})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["entrants_moved"] == 1 and out["kept_apart"] == 1 and out["notes_moved"] == 1
    assert out["event"]["location"] == "Cape Town"  # a blank filled from the duplicate
    assert admin.get(f"/api/race-events/{dup['id']}").status_code == 404
    names = {e["name"] for e in admin.get(f"/api/race-events/{keep['id']}").json()["entrant_list"]}
    assert names == {"Anna", "Ben"}
    with SessionLocal() as db:
        assert db.query(EventNote).one().event_id == keep["id"]
        anna = db.query(User).filter_by(email="a@example.com").one()
        assert db.query(Race).filter_by(user_id=anna.id).count() == 2  # her duplicate race stays hers
    assert (
        admin.request("POST", f"/api/race-events/{keep['id']}/merge", json={"into_id": keep["id"]}).status_code == 422
    )


def test_admin_sees_missing_training_values(make_user):
    admin = make_user("admin@example.com", "Admin")
    p = make_user("a@example.com", "Anna")
    p.request("PATCH", "/api/me", json={"ftp_watts": 250, "timezone": "Africa/Johannesburg"})
    rows = {u["email"]: u for u in admin.get("/api/admin/users").json()}
    assert rows["a@example.com"]["missing"] == ["LTHR", "weight"]
    assert admin_users.missing_values(User(ftp_watts=1, lthr_bpm=1, weight_kg=70, timezone="UTC")) == []

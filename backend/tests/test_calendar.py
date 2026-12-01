"""Races in phone calendars (calendar_ics.py, routers/calendar.py)."""

from datetime import date, timedelta

from app import calendar_ics
from app.db import Race, SessionLocal

SOON = date.today() + timedelta(days=40)


def _race(uid, **kw):
    with SessionLocal() as db:
        r = Race(user_id=uid, code=kw.pop("code", "argus"), name=kw.pop("name", "Cape Town Cycle Tour"),
                 target_date=SOON, **kw)  # fmt: skip
        db.add(r)
        db.commit()
        return r.id


def test_a_race_with_a_start_and_target(make_user):
    p = make_user("a@example.com", "Anna")
    uid = p.get("/api/auth/me").json()["id"]
    rid = _race(uid, start_time="06:40", target_seconds=3 * 3600 + 20 * 60, distance_km=109, elevation_m=1258)
    r = p.get(f"/api/races/{rid}/calendar.ics")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/calendar")
    body = r.text
    assert f"DTSTART:{SOON:%Y%m%d}T064000" in body and f"DTEND:{SOON:%Y%m%d}T100000" in body  # 06:40 + 3:20
    assert "SUMMARY:Cape Town Cycle Tour" in body and "109 km · 1258 m climbing · target 3:20" in body
    assert body.startswith("BEGIN:VCALENDAR\r\n") and body.endswith("END:VCALENDAR\r\n")
    assert make_user("b@example.com").get(f"/api/races/{rid}/calendar.ics").status_code == 404


def test_a_stage_race_is_all_day():
    race = Race(id=7, name="Tour", target_date=SOON, days=3, start_time="07:00")
    lines = calendar_ics.race_event(race, "")
    assert f"DTSTART;VALUE=DATE:{SOON:%Y%m%d}" in lines
    assert f"DTEND;VALUE=DATE:{SOON + timedelta(days=3):%Y%m%d}" in lines


def test_event_has_its_location(make_user):
    p = make_user("a@example.com", "Anna")
    e = p.request(
        "POST",
        "/api/race-events",
        json={
            "name": "Double Century",
            "event_date": SOON.isoformat(),
            "start_time": "05:15",
            "location": "Swellendam",
        },
    ).json()
    body = p.get(f"/api/race-events/{e['id']}/calendar.ics").text
    assert "LOCATION:Swellendam" in body and f"DTSTART:{SOON:%Y%m%d}T051500" in body


def test_feed_needs_no_sign_in_and_can_be_reset(make_user, client):
    p = make_user("a@example.com", "Anna")
    uid = p.get("/api/auth/me").json()["id"]
    _race(uid)
    _race(uid, code="old", name="Last year's race")
    with SessionLocal() as db:
        db.query(Race).filter_by(code="old").one().target_date = date.today() - timedelta(days=400)
        db.commit()
    url = p.get("/api/me/calendar-feed").json()["url"]
    path = url[url.index("/api/") :]
    client.cookies.clear()
    r = client.get(path)  # no session, as a calendar app
    assert r.status_code == 200 and "Cape Town Cycle Tour" in r.text and "Last year" not in r.text
    assert client.get("/api/calendar-feed/not-the-right-secret-at-all.ics").status_code == 404
    new = p.request("POST", "/api/me/calendar-feed/reset").json()["url"]
    assert new != url
    client.cookies.clear()
    assert client.get(path).status_code == 404  # the old address stops working


def test_long_lines_are_folded():
    out = calendar_ics.calendar("x", [calendar_ics.vevent("u", "A" * 200, SOON)])
    assert all(len(line.encode()) <= 75 for line in out.split("\r\n"))

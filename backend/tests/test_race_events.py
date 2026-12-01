"""The race calendar (race_events.py): publishing, entering, fixing an event, entrants, notes and results."""

from datetime import date, timedelta

from app.db import Race, Segment, SessionLocal, User

SOON = (date.today() + timedelta(days=60)).isoformat()
PAST = (date.today() - timedelta(days=3)).isoformat()


def _users(make_user):
    out = {}
    for email, name in (("admin@example.com", "Admin"), ("a@example.com", "Anna"), ("b@example.com", "Ben")):
        p = make_user(email, name)
        out[name] = (p, p.get("/api/auth/me").json()["id"])
    with SessionLocal() as db:
        db.get(User, out["Admin"][1]).is_admin = True
        db.commit()
    return out


def _route(uid, strava_id=555):
    with SessionLocal() as db:
        seg = Segment(athlete_id=uid, strava_id=strava_id, kind="route", name="CTCT course", distance_m=109000,
                      polyline="abc")  # fmt: skip
        db.add(seg)
        db.commit()
        return seg.id


def test_publish_join_and_fix_an_event(make_user):
    u = _users(make_user)
    admin, anna, ben = u["Admin"][0], u["Anna"], u["Ben"]
    rid = _route(u["Admin"][1])
    body = {"name": "Cape Town Cycle Tour", "short_name": "Argus", "event_date": SOON, "start_time": "06:40",
            "distance_km": 109, "elevation_m": 1258, "discipline": "Road", "route_id": rid}  # fmt: skip
    e = admin.request("POST", "/api/race-events", json=body).json()
    assert e["entrants"] == 0 and e["route"]["name"] == "CTCT course"
    assert admin.request("POST", "/api/race-events", json=body).status_code == 409  # once
    race = anna[0].request("POST", f"/api/race-events/{e['id']}/join", json={}).json()
    assert (race["name"], race["distance_km"], race["start_time"], race["code"]) == (
        "Cape Town Cycle Tour", 109, "06:40", "argus"
    )  # fmt: skip
    with SessionLocal() as db:
        seg = db.get(Segment, race["segment_id"])
        assert seg.athlete_id == anna[1] and seg.strava_id == 555  # the course, in her routes
        db.add(Race(user_id=ben[1], code="argus", name="My own"))  # a code Ben already uses
        db.commit()
    bens = ben[0].request("POST", f"/api/race-events/{e['id']}/join", json={"show": False}).json()
    assert bens["code"] == "argus-2"
    # A new start time: every entry follows; their own target stays.
    anna[0].request("PATCH", f"/api/races/{race['id']}", json={"target_time": "3:20"})
    r = admin.request("PATCH", f"/api/race-events/{e['id']}", json={"start_time": "07:00"}).json()
    assert r["races_updated"] == 2
    mine = anna[0].get("/api/athletes/me/races").json()[0]
    assert mine["start_time"] == "07:00" and mine["target_time"] == "3:20" and mine["event_id"] == e["id"]
    assert ben[0].request("PATCH", f"/api/race-events/{e['id']}", json={"name": "X"}).status_code == 403


def test_publish_my_race(make_user):
    u = _users(make_user)
    anna = u["Anna"]
    with SessionLocal() as db:
        db.add(Race(user_id=anna[1], code="dc", name="Double Century", target_date=date.fromisoformat(SOON)))
        db.commit()
        rid = db.query(Race).filter_by(user_id=anna[1]).one().id
    e = anna[0].request("POST", "/api/race-events", json={"from_race_id": rid}).json()
    assert e["entrants"] == 1 and e["my_race_id"] == rid and e["can_manage"] is True
    assert anna[0].request("POST", "/api/race-events", json={"from_race_id": rid}).status_code == 409
    other = u["Ben"][0].request("POST", "/api/race-events", json={"from_race_id": rid})
    assert other.status_code == 404  # not his race


def test_entrants_notes_and_results(make_user):
    u = _users(make_user)
    admin, anna, ben = u["Admin"][0], u["Anna"], u["Ben"]
    e = admin.request("POST", "/api/race-events", json={"name": "Double Century", "event_date": PAST}).json()
    eid = e["id"]
    a_race = anna[0].request("POST", f"/api/race-events/{eid}/join", json={}).json()["id"]
    b_race = ben[0].request("POST", f"/api/race-events/{eid}/join", json={"show": False}).json()["id"]
    # Who's entered: Ben chose not to show.
    names = [x["name"] for x in anna[0].get(f"/api/race-events/{eid}").json()["entrant_list"]]
    assert names == ["Anna"]
    assert [x["name"] for x in ben[0].get(f"/api/race-events/{eid}").json()["entrant_list"]] == ["Ben", "Anna"]
    # Notes: entrants write, everyone reads, authors and admins change.
    stranger = make_user("s@example.com", "Sam")
    assert stranger.request("POST", f"/api/race-events/{eid}/notes", json={"body": "hi"}).status_code == 403
    notes = anna[0].request("POST", f"/api/race-events/{eid}/notes", json={"body": "Water at km 60"}).json()
    nid = notes[0]["id"]
    assert stranger.get(f"/api/race-events/{eid}").json()["notes"][0]["body"] == "Water at km 60"
    assert ben[0].request("PATCH", f"/api/race-events/{eid}/notes/{nid}", json={"body": "x"}).status_code == 403
    assert (
        anna[0]
        .request("PATCH", f"/api/race-events/{eid}/notes/{nid}", json={"body": "Water at km 62"})
        .json()[0]["edited_at"]
    )
    # Results: shared ones only, for entrants and admins.
    anna[0].request("PUT", f"/api/races/{a_race}/result", json={"official_time": "7:52", "went_well": "Pace"})
    ben[0].request("PUT", f"/api/races/{b_race}/result", json={"official_time": "8:10"})
    assert ben[0].get(f"/api/race-events/{eid}").json()["results"] == [
        {**_res("Ben", u["Ben"][1], True, False, "8:10", 29400)}
    ]  # Anna hasn't shared yet; Ben sees his own
    anna[0].request("PATCH", f"/api/race-events/{eid}/entry", json={"share_result": True})
    got = ben[0].get(f"/api/race-events/{eid}").json()["results"]
    assert [(r["name"], r["official_time"]) for r in got] == [("Anna", "7:52"), ("Ben", "8:10")]
    assert got[0]["went_well"] == "Pace"
    assert stranger.get(f"/api/race-events/{eid}").json()["results"] is None
    assert admin.request("DELETE", f"/api/race-events/{eid}/notes/{nid}").json() == []


def _res(name, uid, you, shared, time, secs):
    return {"athlete_id": uid, "name": name, "you": you, "shared": shared, "official_time": time,
            "official_s": secs, "position": None, "field_size": None, "category": None,
            "category_position": None, "feeling": None}  # fmt: skip


def test_removing_and_leaving(make_user):
    u = _users(make_user)
    anna, ben = u["Anna"], u["Ben"]
    e = anna[0].request("POST", "/api/race-events", json={"name": "Local crit", "event_date": SOON}).json()
    ben[0].request("POST", f"/api/race-events/{e['id']}/join", json={})
    assert anna[0].request("DELETE", f"/api/race-events/{e['id']}").status_code == 403  # Ben entered
    ben[0].request("DELETE", f"/api/race-events/{e['id']}/entry")
    assert ben[0].get("/api/athletes/me/races").json()[0]["event_id"] is None  # his race stays
    assert anna[0].request("DELETE", f"/api/race-events/{e['id']}").status_code == 200
    assert anna[0].get("/api/race-events").json() == []

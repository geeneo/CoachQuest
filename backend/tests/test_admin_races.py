"""Admins edit an athlete's races and post-race updates (while they may see athletes' data); the AI actions
stay the athlete's."""

from app.db import AccessLog, Race, SessionLocal, User
from tests.test_admin_profile import _admin_on, _people
from tests.test_race_results import COPIED
from tests.test_race_review import RACE_DAY, _ride


def test_admin_edits_an_athletes_races(make_user, monkeypatch):
    athlete, aid, admin = _people(make_user)
    body = {"code": "dc", "name": "Double Century", "target_date": "2027-11-20", "athlete_id": aid}
    assert admin.request("POST", "/api/races", json=body).status_code == 404  # setting off
    _admin_on(monkeypatch)
    assert admin.get(f"/api/athletes/{aid}").json()["can_edit_races"] is True
    r = admin.request("POST", "/api/races", json={**body, "distance_km": 202, "target_time": "8:30"})
    assert r.status_code == 200, r.text
    rid = r.json()["id"]
    with SessionLocal() as db:
        assert db.get(Race, rid).user_id == aid  # the athlete's, not the admin's
    assert admin.request("PATCH", f"/api/races/{rid}", json={"target_time": "8:15"}).status_code == 200
    stages = {"stages": [{"day": 1, "kind": "stage", "distance_km": 100}, {"day": 2, "kind": "stage"}]}
    assert admin.request("PUT", f"/api/races/{rid}/stages", json=stages).status_code == 200
    mine = athlete.get("/api/athletes/me/races").json()
    assert mine[0]["target_time"] == "8:15" and len(mine[0]["stages"]) == 2
    listed = admin.get(f"/api/athletes/{aid}/races").json()
    assert "estimate" in listed[0]  # worked out with the athlete's weight and FTP
    # The AI coach's target CTL stays the athlete's to ask for.
    assert admin.request("POST", f"/api/races/{rid}/ctl-advice").status_code == 404
    assert admin.request("DELETE", f"/api/races/{rid}").status_code == 200
    with SessionLocal() as db:
        logged = db.query(AccessLog).filter_by(athlete_id=aid, resource="plans: races changed").count()
        assert logged == 4  # added, changed, its days, deleted


def test_others_cant(make_user, monkeypatch):
    athlete, aid, admin = _people(make_user)
    stranger = make_user("x@example.com", "Stranger")
    with SessionLocal() as db:
        db.add(Race(user_id=aid, code="k", name="Knysna", target_date=RACE_DAY))
        db.commit()
        rid = db.query(Race).filter_by(user_id=aid).one().id
    _admin_on(monkeypatch)
    assert stranger.request("PATCH", f"/api/races/{rid}", json={"name": "Mine"}).status_code == 404
    assert stranger.request("POST", "/api/races", json={"code": "x", "name": "X", "athlete_id": aid}).status_code == 404
    assert stranger.request("PUT", f"/api/races/{rid}/result", json={"position": 1}).status_code == 404


def test_admin_writes_the_post_race_update_and_results(make_user, monkeypatch):
    athlete, aid, admin = _people(make_user)
    with SessionLocal() as db:
        db.get(User, aid).display_name = "Rider"  # as in the pasted results
        db.add(Race(user_id=aid, code="k", name="Knysna", target_date=RACE_DAY, distance_km=60))
        db.add(_ride(aid, "me", RACE_DAY))
        db.commit()
        rid = db.query(Race).filter_by(user_id=aid).one().id
    _admin_on(monkeypatch)
    d = admin.get(f"/api/athletes/{aid}/races/{rid}/review").json()
    assert d["own"] is False and d["can_edit"] is True
    r = admin.request("PUT", f"/api/races/{rid}/result", json={"official_time": "2:09:30", "feeling": 4})
    assert r.status_code == 200 and r.json()["official_time"] == "2:09:30"
    s = admin.request("PUT", f"/api/races/{rid}/results", json={"text": COPIED}).json()
    assert s["position"] == 3  # found by the athlete's name, not the admin's
    # The AI debrief stays the athlete's (their allowance).
    assert admin.request("POST", f"/api/races/{rid}/debrief").status_code == 404
    with SessionLocal() as db:
        n = db.query(AccessLog).filter_by(athlete_id=aid, resource="plans: post-race update changed").count()
        assert n == 2
    assert athlete.get(f"/api/athletes/me/races/{rid}/review").json()["result"]["feeling"] == 4

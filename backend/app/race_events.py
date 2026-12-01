"""The race calendar: events published once and entered by many athletes.

- An event (RaceEvent) has what's the same for everyone: name, date, start time, distance, climbing,
  discipline, days and stages, the course (a copy of a saved route), a website and a description. Admins and
  athletes publish events; an athlete can publish one of their own races. The creator and admins edit it.
- "Add to my races" makes the athlete's own race from it (Race.event_id), with the course copied into their
  saved routes; their target time, target CTL, riding style and the rest stay their own. Fixing the event
  (a new start time, a changed course) updates every race entered in it.
- Entrants: the athletes entered who show as entered (Race.share_entry, on when they join, theirs to
  switch off). Course notes (EventNote): everyone reads them; entrants, the creator and admins write; authors
  edit their own, admins any. Results: after the event, entrants who share their result (Race.share_result,
  off until they switch it on) show their official time, positions, how it felt and their post-race notes to
  the other entrants.
"""

import re
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession

from . import race_stages
from .db import EventNote, Race, RaceEvent, Segment, User, utcnow
from .race_estimate import format_time

# What a race takes from its event: event field -> race field.
FIELDS = {
    "name": "name",
    "short_name": "short_name",
    "discipline": "discipline",
    "event_date": "target_date",
    "start_time": "start_time",
    "distance_km": "distance_km",
    "elevation_m": "elevation_m",
    "days": "days",
    "stages": "stages",
}
# A saved route's fields copied into the event, and from it into each entrant's routes (segments.COPIED).
ROUTE_FIELDS = ("strava_id", "kind", "name", "distance_m", "avg_grade", "elevation_m", "city", "est_minutes",
                "sport", "polyline")  # fmt: skip
RESULT_TEXT = ("went_well", "went_badly", "nutrition", "problems", "next_time")


def route_of(seg: Segment | None) -> dict | None:
    return {k: getattr(seg, k) for k in ROUTE_FIELDS} if seg is not None else None


def entrants_q(db: DbSession, event_id: int) -> list[Race]:
    return list(db.scalars(select(Race).where(Race.event_id == event_id)))


def can_manage(event: RaceEvent, user: User) -> bool:
    return bool(user.is_admin) or event.created_by == user.id


def entered(db: DbSession, event: RaceEvent, user: User) -> Race | None:
    return db.scalar(select(Race).where(Race.event_id == event.id, Race.user_id == user.id))


def event_out(db: DbSession, e: RaceEvent, user: User, today: date | None = None) -> dict:
    today = today or date.today()
    races = entrants_q(db, e.id)
    mine = next((r for r in races if r.user_id == user.id), None)
    creator = db.get(User, e.created_by) if e.created_by else None
    return {
        "id": e.id,
        "name": e.name,
        "short_name": e.short_name,
        "discipline": e.discipline,
        "event_date": e.event_date,
        "start_time": e.start_time,
        "distance_km": e.distance_km,
        "elevation_m": e.elevation_m,
        "days": e.days,
        "stages": race_stages.with_dates(e.stages, e.event_date),
        "route": {k: e.route.get(k) for k in ("name", "distance_m", "elevation_m", "strava_id", "kind")}
        if e.route
        else None,
        "website": e.website,
        "location": e.location,
        "description": e.description,
        "created_by": creator.display_name if creator else None,
        "days_to_go": (e.event_date - today).days,
        "entrants": len(races),
        "my_race_id": mine.id if mine else None,
        "can_manage": can_manage(e, user),
    }


def _route_for(db: DbSession, athlete_id: int, route: dict | None, by: User) -> int | None:
    """The athlete's saved route for the event's course: theirs already, else a copy of it."""
    if not route or not route.get("strava_id"):
        return None
    seg = db.scalar(select(Segment).where(Segment.athlete_id == athlete_id, Segment.strava_id == route["strava_id"]))
    if seg is None:
        seg = Segment(athlete_id=athlete_id, added_by=by.id, uses=["race"], **{k: route.get(k) for k in ROUTE_FIELDS})
        seg.kind = route.get("kind") or "route"
        db.add(seg)
        db.flush()
    return seg.id


def _code_for(db: DbSession, user_id: int, e: RaceEvent) -> str:
    """A race code for the athlete that isn't taken: from the event's short name, else its name."""
    base = re.sub(r"[^a-z0-9]+", "-", (e.short_name or e.name).lower()).strip("-")[:16] or f"event-{e.id}"
    taken = {c for (c,) in db.execute(select(Race.code).where(Race.user_id == user_id))}
    code, n = base, 2
    while code in taken:
        code, n = f"{base[:16]}-{n}", n + 1
    return code


def join(db: DbSession, e: RaceEvent, user: User, show: bool = True) -> Race:
    """The athlete's own race from the event (their entry)."""
    race = entered(db, e, user)
    if race is not None:
        return race
    race = Race(user_id=user.id, code=_code_for(db, user.id, e), event_id=e.id, share_entry=show, active=True)
    for ef, rf in FIELDS.items():
        setattr(race, rf, getattr(e, ef))
    race.days = race.days or 1
    race.segment_id = _route_for(db, user.id, e.route, user)
    db.add(race)
    return race


def apply(db: DbSession, e: RaceEvent, changes: dict, by: User) -> int:
    """Change the event, and every race entered in it the same way. Returns how many races changed."""
    old_route = (e.route or {}).get("strava_id")
    for k, v in changes.items():
        setattr(e, k, v)
    e.updated_at = utcnow()
    changed = 0
    for race in entrants_q(db, e.id):
        for ef, rf in FIELDS.items():
            if ef in changes:
                setattr(race, rf, getattr(e, ef))
        if "route" in changes:
            seg = db.get(Segment, race.segment_id) if race.segment_id else None
            if seg is None or seg.strava_id == old_route:  # they rode the event's course: the new one
                race.segment_id = _route_for(db, race.user_id, e.route, by)
        changed += 1
    return changed


def from_race(db: DbSession, race: Race, by: User) -> RaceEvent:
    """Publish one of the athlete's races to the calendar; their race becomes its first entry."""
    seg = db.get(Segment, race.segment_id) if race.segment_id else None
    e = RaceEvent(created_by=by.id, route=route_of(seg))
    for ef, rf in FIELDS.items():
        setattr(e, ef, getattr(race, rf))
    e.days = e.days or 1
    db.add(e)
    db.flush()
    race.event_id = e.id
    return e


def same_event(db: DbSession, name: str, day: date) -> RaceEvent | None:
    """An event already on the calendar with this name on this day (to join instead of publishing twice)."""
    rows = db.scalars(select(RaceEvent).where(RaceEvent.event_date == day))
    return next((e for e in rows if e.name.strip().lower() == name.strip().lower()), None)


def remove(db: DbSession, e: RaceEvent) -> None:
    """Take the event off the calendar: the races entered in it stay, as the athletes' own."""
    for race in entrants_q(db, e.id):
        race.event_id = None
    db.delete(e)


MERGE_FILL = ("short_name", "discipline", "start_time", "distance_km", "elevation_m", "route", "website",
              "location", "description")  # fmt: skip


def merge(db: DbSession, source: RaceEvent, target: RaceEvent) -> dict:
    """A duplicate (source) folded into the event that stays (target): its entrants and course notes move
    over, and what the target leaves blank is taken from it. An athlete entered in both keeps their race
    in the target; their other race stays theirs, off the calendar. The source is then removed."""
    in_target = {r.user_id for r in entrants_q(db, target.id)}
    moved = kept_apart = 0
    for race in entrants_q(db, source.id):
        if race.user_id in in_target:
            race.event_id = None
            kept_apart += 1
        else:
            race.event_id = target.id
            in_target.add(race.user_id)
            moved += 1
    notes_moved = 0
    for note in db.scalars(select(EventNote).where(EventNote.event_id == source.id)):
        note.event_id = target.id
        notes_moved += 1
    for field in MERGE_FILL:
        if not getattr(target, field) and getattr(source, field):
            setattr(target, field, getattr(source, field))
    target.updated_at = utcnow()
    db.flush()
    db.delete(source)
    return {"entrants_moved": moved, "kept_apart": kept_apart, "notes_moved": notes_moved}


def entrants(db: DbSession, e: RaceEvent, viewer: User) -> list[dict]:
    """The athletes entered who show as entered (and the viewer, always)."""
    out = []
    for race in entrants_q(db, e.id):
        if not (race.share_entry or race.user_id == viewer.id):
            continue
        u = db.get(User, race.user_id)
        if u is None or not u.is_active:
            continue
        out.append({"athlete_id": u.id, "name": u.display_name, "riding": race.riding, "you": u.id == viewer.id})
    return sorted(out, key=lambda x: (not x["you"], x["name"].lower()))


def results(db: DbSession, e: RaceEvent, viewer: User) -> list[dict] | None:
    """After the event, for its entrants and admins: the results the entrants chose to share."""
    if e.event_date > date.today() or not (entered(db, e, viewer) or viewer.is_admin):
        return None
    out = []
    for race in entrants_q(db, e.id):
        if not (race.share_result or race.user_id == viewer.id):
            continue
        u = db.get(User, race.user_id)
        res = race.result or {}
        if u is None or not u.is_active or not res:
            continue
        out.append(
            {
                "athlete_id": u.id,
                "name": u.display_name,
                "you": u.id == viewer.id,
                "shared": race.share_result,
                "official_time": format_time(res.get("official_s")),
                "official_s": res.get("official_s"),
                "position": res.get("position"),
                "field_size": res.get("field_size"),
                "category": res.get("category"),
                "category_position": res.get("category_position"),
                "feeling": res.get("feeling"),
                **{k: res[k] for k in RESULT_TEXT if res.get(k)},
            }
        )
    return sorted(out, key=lambda x: (x["official_s"] is None, x["official_s"] or 0))


def notes(db: DbSession, e: RaceEvent, viewer: User) -> list[dict]:
    rows = db.scalars(select(EventNote).where(EventNote.event_id == e.id).order_by(EventNote.created_at))
    out = []
    for n in rows:
        a = db.get(User, n.author_id) if n.author_id else None
        out.append(
            {
                "id": n.id,
                "author": a.display_name if a else "Someone",
                "body": n.body,
                "at": n.created_at,
                "edited_at": n.edited_at,
                "can_edit": viewer.is_admin or n.author_id == viewer.id,
            }
        )
    return out


def may_write_notes(db: DbSession, e: RaceEvent, viewer: User) -> bool:
    return can_manage(e, viewer) or entered(db, e, viewer) is not None

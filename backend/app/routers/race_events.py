"""The race calendar (race_events.py): events, entering them, entrants, course notes and shared results."""

from datetime import date, time, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession

from .. import race_events, race_stages, segments
from ..db import EventNote, Race, RaceEvent, Segment, User, get_db, utcnow
from ..deps import current_user
from .races import DISCIPLINES, race_out

router = APIRouter(prefix="/api/race-events", tags=["race calendar"])


class EventFields(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    short_name: str | None = Field(default=None, max_length=20)
    discipline: str | None = None
    event_date: date | None = None
    start_time: time | None = None
    distance_km: float | None = Field(default=None, ge=0, le=10000)
    elevation_m: float | None = Field(default=None, ge=0, le=100000)
    days: int | None = Field(default=None, ge=1, le=60)
    website: str | None = Field(default=None, max_length=300)
    location: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=3000)
    route_id: int | None = None  # one of the creator's saved routes: the course

    @field_validator("discipline")
    @classmethod
    def _discipline(cls, v):
        if v is not None and v not in DISCIPLINES:
            raise ValueError(f"Discipline must be one of: {', '.join(DISCIPLINES)}")
        return v

    @field_validator("website")
    @classmethod
    def _website(cls, v):
        if v and not v.startswith(("https://", "http://")):
            raise ValueError("The website starts with https://")
        return v


class EventCreate(EventFields):
    from_race_id: int | None = None  # publish one of my races instead of typing it in


def _event(db: DbSession, event_id: int) -> RaceEvent:
    e = db.get(RaceEvent, event_id)
    if e is None:
        raise HTTPException(status_code=404, detail="Event not found")
    return e


def _changes(db: DbSession, user: User, body: EventFields) -> dict:
    f = body.model_dump(exclude_unset=True)
    f.pop("from_race_id", None)
    if "start_time" in f:
        f["start_time"] = f["start_time"].strftime("%H:%M") if f["start_time"] else None
    if "short_name" in f and f["short_name"] is None:
        f["short_name"] = ""
    for k in ("website", "location", "description"):
        if k in f:
            f[k] = (f[k] or "").strip()
    if "route_id" in f:
        rid = f.pop("route_id")
        seg = db.get(Segment, rid) if rid else None
        if rid and (seg is None or seg.athlete_id != user.id):
            raise HTTPException(status_code=422, detail="Pick one of your saved routes")
        f["route"] = race_events.route_of(seg)
    return f


@router.get("")
def calendar(
    past: bool = Query(default=False, description="Events of the last year instead of the coming ones"),
    user: User = Depends(current_user),
    db: DbSession = Depends(get_db),
):
    today = date.today()
    q = select(RaceEvent)
    if past:
        q = q.where(RaceEvent.event_date < today, RaceEvent.event_date >= today - timedelta(days=365))
    else:
        q = q.where(RaceEvent.event_date >= today)
    rows = db.scalars(q.order_by(RaceEvent.event_date.desc() if past else RaceEvent.event_date)).all()
    return [race_events.event_out(db, e, user, today) for e in rows]


@router.post("")
def publish(body: EventCreate, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """Put an event on the calendar: typed in, or one of the user's races (which becomes its first entry)."""
    if body.from_race_id:
        race = db.get(Race, body.from_race_id)
        if race is None or race.user_id != user.id:
            raise HTTPException(status_code=404, detail="Race not found")
        if race.event_id:
            raise HTTPException(status_code=409, detail="That race is on the calendar already")
        if not race.target_date:
            raise HTTPException(status_code=422, detail="Give the race a date first")
        twin = race_events.same_event(db, race.name, race.target_date)
        if twin is not None:
            raise HTTPException(
                status_code=409,
                detail=f"{twin.name} on {twin.event_date} is on the calendar already: add it from there",
            )
        e = race_events.from_race(db, race, user)
    else:
        f = _changes(db, user, body)
        if not f.get("name") or not f.get("event_date"):
            raise HTTPException(status_code=422, detail="An event needs a name and a date")
        if race_events.same_event(db, f["name"], f["event_date"]):
            raise HTTPException(status_code=409, detail="That event is on the calendar already")
        e = RaceEvent(created_by=user.id, **f)
        db.add(e)
    db.commit()
    return race_events.event_out(db, e, user)


@router.get("/{event_id}")
def event(event_id: int, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """The event with its entrants, course notes and (after it, for its entrants) shared results."""
    e = _event(db, event_id)
    mine = race_events.entered(db, e, user)
    return {
        **race_events.event_out(db, e, user),
        "entrant_list": race_events.entrants(db, e, user),
        "notes": race_events.notes(db, e, user),
        "can_write_notes": race_events.may_write_notes(db, e, user),
        "results": race_events.results(db, e, user),
        "my_entry": {
            "race_id": mine.id,
            "share_entry": mine.share_entry,
            "share_result": mine.share_result,
            "has_update": bool(mine.result),
        }
        if mine
        else None,
    }


@router.patch("/{event_id}")
def change(event_id: int, body: EventFields, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """The creator or an admin fixes the event; every race entered in it follows."""
    e = _event(db, event_id)
    if not race_events.can_manage(e, user):
        raise HTTPException(status_code=403, detail="Only who published it, or an admin, can change it")
    f = _changes(db, user, body)
    if "name" in f and not f["name"]:
        raise HTTPException(status_code=422, detail="An event needs a name")
    changed = race_events.apply(db, e, f, user)
    db.commit()
    return {**race_events.event_out(db, e, user), "races_updated": changed}


class Stages(BaseModel):
    stages: list[dict] = Field(default_factory=list, max_length=race_stages.MAX_STAGES)


@router.put("/{event_id}/stages")
def set_stages(event_id: int, body: Stages, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    e = _event(db, event_id)
    if not race_events.can_manage(e, user):
        raise HTTPException(status_code=403, detail="Only who published it, or an admin, can change it")
    try:
        stages = race_stages.clean(body.stages)
    except (ValueError, TypeError, KeyError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    tot = race_stages.totals(stages)
    f = {"stages": stages or None, "days": tot["days"] if tot else 1}
    if tot:
        f.update(distance_km=tot["distance_km"], elevation_m=tot["elevation_m"])
    race_events.apply(db, e, f, user)
    db.commit()
    return race_events.event_out(db, e, user)


@router.delete("/{event_id}")
def delete(event_id: int, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """Off the calendar (admins; the creator while nobody else entered it). Entered races stay theirs."""
    e = _event(db, event_id)
    others = [r for r in race_events.entrants_q(db, e.id) if r.user_id != user.id]
    if not (user.is_admin or (e.created_by == user.id and not others)):
        raise HTTPException(status_code=403, detail="Only an admin can remove an event others have entered")
    race_events.remove(db, e)
    db.commit()
    return {"ok": True}


class Merge(BaseModel):
    into_id: int  # the event that stays


@router.post("/{event_id}/merge")
def merge(event_id: int, body: Merge, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """Admins: fold a duplicate event into another (entrants and course notes move; the duplicate goes)."""
    if not user.is_admin:
        raise HTTPException(status_code=403, detail="Only an admin can merge events")
    source, target = _event(db, event_id), _event(db, body.into_id)
    if source.id == target.id:
        raise HTTPException(status_code=422, detail="Pick another event to merge into")
    out = race_events.merge(db, source, target)
    db.commit()
    return {**out, "event": race_events.event_out(db, target, user)}


class Join(BaseModel):
    show: bool = True  # show me as entered to the others


@router.post("/{event_id}/join")
def join(event_id: int, body: Join, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """Add the event to my races: my own race from it, the course in my saved routes."""
    e = _event(db, event_id)
    race = race_events.join(db, e, user, body.show)
    db.commit()
    return race_out(race)


class Entry(BaseModel):
    share_entry: bool | None = None
    share_result: bool | None = None


@router.patch("/{event_id}/entry")
def my_entry(event_id: int, body: Entry, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """Whether I show as entered, and whether I share my result with the other entrants."""
    e = _event(db, event_id)
    race = race_events.entered(db, e, user)
    if race is None:
        raise HTTPException(status_code=404, detail="You haven't entered this event")
    for k, v in body.model_dump(exclude_unset=True).items():
        if v is not None:
            setattr(race, k, v)
    db.commit()
    return {"share_entry": race.share_entry, "share_result": race.share_result}


@router.delete("/{event_id}/entry")
def leave(event_id: int, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """Not this event any more: my race stays, no longer entered in it."""
    e = _event(db, event_id)
    race = race_events.entered(db, e, user)
    if race is not None:
        race.event_id = None
        db.commit()
    return {"ok": True}


class NoteBody(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


@router.post("/{event_id}/notes")
def add_note(event_id: int, body: NoteBody, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    e = _event(db, event_id)
    if not race_events.may_write_notes(db, e, user):
        raise HTTPException(status_code=403, detail="Add the event to your races to write notes on it")
    db.add(EventNote(event_id=e.id, author_id=user.id, body=body.body.strip()))
    db.commit()
    return race_events.notes(db, e, user)


def _note(db: DbSession, event_id: int, note_id: int, user: User) -> EventNote:
    n = db.get(EventNote, note_id)
    if n is None or n.event_id != event_id:
        raise HTTPException(status_code=404, detail="Note not found")
    if not (user.is_admin or n.author_id == user.id):
        raise HTTPException(status_code=403, detail="Only who wrote it, or an admin, can change it")
    return n


@router.patch("/{event_id}/notes/{note_id}")
def edit_note(
    event_id: int, note_id: int, body: NoteBody, user: User = Depends(current_user), db: DbSession = Depends(get_db)
):
    n = _note(db, event_id, note_id, user)
    n.body, n.edited_at = body.body.strip(), utcnow()
    db.commit()
    return race_events.notes(db, _event(db, event_id), user)


@router.delete("/{event_id}/notes/{note_id}")
def delete_note(event_id: int, note_id: int, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    db.delete(_note(db, event_id, note_id, user))
    db.commit()
    return race_events.notes(db, _event(db, event_id), user)


@router.get("/routes/mine")
def my_routes(user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """My saved routes, to pick an event's course from."""
    return [segments.segment_out(s) for s in segments.for_athlete(db, user.id) if s.kind != "segment"]

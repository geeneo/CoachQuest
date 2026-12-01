"""Races in phone calendars (calendar_ics.py): a race's or an event's .ics, and the athlete's feed.

The feed's address carries a secret (User.calendar_token) instead of a sign-in, as calendar apps can't sign
in; anyone with the address sees the athlete's race names, dates and targets, so it can be reset (a new
address; the old one stops working). nginx serves the feed without a session (default.conf.template)."""

import secrets
from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession

from .. import calendar_ics
from ..config import settings
from ..db import Race, RaceEvent, User, get_db
from ..deps import admin_may_edit, current_user

router = APIRouter(prefix="/api", tags=["calendar"])
FEED_PAST_DAYS = 60  # races this far back stay in the feed


def _ics(body: str, filename: str) -> Response:
    return Response(
        body,
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _location(db: DbSession, race: Race) -> str:
    e = db.get(RaceEvent, race.event_id) if race.event_id else None
    return e.location if e else ""


@router.get("/races/{race_id}/calendar.ics")
def race_ics(race_id: int, user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    race = db.get(Race, race_id)
    if race is None or (race.user_id != user.id and not admin_may_edit(user)) or race.target_date is None:
        raise HTTPException(status_code=404, detail="Race not found")
    ev = calendar_ics.race_event(race, settings.public_base_url, _location(db, race))
    return _ics(calendar_ics.calendar(race.name, [ev]), f"{race.code}.ics")


@router.get("/race-events/{event_id}/calendar.ics")
def event_ics(event_id: int, _: User = Depends(current_user), db: DbSession = Depends(get_db)):
    e = db.get(RaceEvent, event_id)
    if e is None:
        raise HTTPException(status_code=404, detail="Event not found")
    url = f"{settings.public_base_url}/race-events/{e.id}" if settings.public_base_url else ""
    facts = " · ".join(
        f
        for f in (
            f"{e.distance_km:g} km" if e.distance_km else "",
            f"{round(e.elevation_m)} m climbing" if e.elevation_m else "",
            e.website,
        )
        if f
    )
    ev = calendar_ics.vevent(
        f"event-{e.id}@coachquest",
        e.name,
        e.event_date,
        e.days or 1,
        e.start_time,
        calendar_ics.duration_s(None, e.distance_km),
        e.location,
        "\n\n".join(x for x in (facts, e.description, url and f"In CoachQuest: {url}") if x),
        url,
    )
    return _ics(calendar_ics.calendar(e.name, [ev]), f"event-{e.id}.ics")


def _feed_out(user: User) -> dict:
    url = f"{settings.public_base_url}/api/calendar-feed/{user.calendar_token}.ics"
    return {"url": url, "webcal": url.replace("https://", "webcal://", 1).replace("http://", "webcal://", 1)}


@router.get("/me/calendar-feed")
def my_feed(user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """The address of my race calendar feed (made the first time it's asked for)."""
    if not user.calendar_token:
        user.calendar_token = secrets.token_urlsafe(24)
        db.commit()
    return _feed_out(user)


@router.post("/me/calendar-feed/reset")
def reset_feed(user: User = Depends(current_user), db: DbSession = Depends(get_db)):
    """A new address: the old one stops working (calendars subscribed to it get nothing new)."""
    user.calendar_token = secrets.token_urlsafe(24)
    db.commit()
    return _feed_out(user)


@router.get("/calendar-feed/{token}.ics")
def feed(token: str, db: DbSession = Depends(get_db)):
    """The athlete's races, for calendar apps: no sign-in, the secret in the address."""
    if len(token) < 20:
        raise HTTPException(status_code=404, detail="Not found")
    user = db.scalar(select(User).where(User.calendar_token == token))
    if user is None or not user.is_active or not secrets.compare_digest(user.calendar_token, token):
        raise HTTPException(status_code=404, detail="Not found")
    since = date.today() - timedelta(days=FEED_PAST_DAYS)
    races = db.scalars(
        select(Race).where(Race.user_id == user.id, Race.target_date.is_not(None), Race.target_date >= since)
    ).all()
    events = [calendar_ics.race_event(r, settings.public_base_url, _location(db, r)) for r in races]
    return Response(
        calendar_ics.calendar(f"{user.display_name}'s races (CoachQuest)", events),
        media_type="text/calendar; charset=utf-8",
    )

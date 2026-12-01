"""After race days, in the background: fetch what the race review needs, and remind the athlete to write.

Once a day (main.py) for races that ended in the last FETCH_DAYS days:
- Fetch: Strava's detail of the race ride and its earlier years (segments, laps), the race's track (for the
  plan against the race) and the other riders' rides (race_review.py, race_analysis.py), each once, so the
  review opens without waiting on Strava. The rides sync from Strava a few times a day, so a race is tried
  on each of the days until its ride is there. Other riders aren't written to their access logs here:
  nobody looked yet (they are when someone opens the review).
- Race week: WEEK_DAYS days before a race (the athlete's local date), an email with the start, target,
  course notes from the race calendar, the weather forecast along the course, and the link to the race
  review (earlier years), once per race (Race.week_reminded_at); same switch as below.
- Remind: the day after the race (the athlete's local date), an email to write the post-race update while
  it's fresh, once per race (Race.reminded_at), when there's a ride, no update yet, and the athlete hasn't
  switched it off (Profile, notify_races).
"""

import logging
from datetime import date, timedelta

from sqlalchemy import select

from . import localtime, mailer, race_analysis, race_review, race_stages, weather
from .config import settings
from .db import EventNote, Race, RaceEvent, Segment, SessionLocal, User, utcnow
from .race_estimate import format_time

log = logging.getLogger("coachquest.race_jobs")

FETCH_DAYS = 4
WEEK_DAYS = 3  # the race-week email goes this many days before (or later, up to the day before, if missed)
UPDATE_KEYS = ("official_s", "position", "went_well", "went_badly", "nutrition", "problems", "next_time")


def recent_races(db, today: date) -> list[Race]:
    rows = db.scalars(
        select(Race).where(
            Race.target_date.is_not(None),
            Race.target_date <= today,
            Race.target_date >= today - timedelta(days=FETCH_DAYS + 60),  # a stage race ends after its start
        )
    ).all()
    return [r for r in rows if today - timedelta(days=FETCH_DAYS) <= race_stages.last_day(r) < today]


async def prefetch(db, race: Race, owner: User, today: date | None = None) -> bool:
    """Everything the review fetches from Strava, done ahead (each day of a stage race on its own). True
    when a ride of the race was there."""
    today = today or date.today()
    stages = race_review.riding_stages(race)
    views = (
        [race_review.stage_view(race, s["day"]) for s in stages if s.get("date") and s["date"] <= today.isoformat()]
        if stages
        else [race]
    )
    found = False
    for view in views:
        ride = race_review.pick_ride(view, race_review.candidates(db, owner, view))
        if ride is None:
            continue
        found = True
        await race_review.fill_details(db, owner.id, [ride, *race_review.editions(db, owner, view, ride)])
        if view.target_seconds and view.segment_id:
            await race_analysis.fill_track(db, owner.id, race_review.strava_copy(db, ride))
        others = race_review.other_riders(db, owner, owner, view, ride, log_access=False)
        await race_review.fill_rider_details(db, others)
    return found


def needs_reminder(race: Race, owner: User, today_local: date) -> bool:
    res = race.result or {}
    return (
        race.reminded_at is None
        and race_stages.last_day(race) == today_local - timedelta(days=1)
        and not any(res.get(k) for k in UPDATE_KEYS)
        and owner.is_active
        and owner.notify_races
        and not owner.emails_disabled
    )


def reminder_text(race: Race, owner: User) -> tuple[str, str]:
    link = f"{settings.public_base_url}/races/{race.id}/review"
    subject = f"CoachQuest: how did {race.name} go?"
    text = (
        f"Hi {owner.display_name},\n\n"
        f"Well done on {race.name}! While it's fresh, take two minutes for your post-race update: your official "
        "time and position, how it felt, what went well and what didn't, food and drink, and what you'd do "
        "differently next time. The AI coach builds your next plans on it.\n\n"
        f"Your race review (your ride, earlier years, segments and the weather) is ready: {link}\n\n"
        "You can turn these reminders off in CoachQuest under Profile."
    )
    return subject, text


def wants_email(owner: User | None) -> bool:
    return bool(owner and owner.is_active and owner.notify_races and not owner.emails_disabled)


def upcoming_races(db, today: date) -> list[Race]:
    return list(
        db.scalars(
            select(Race).where(
                Race.target_date.is_not(None),
                Race.target_date > today - timedelta(days=1),  # the athlete's day may still be yesterday
                Race.target_date <= today + timedelta(days=WEEK_DAYS + 1),
                Race.week_reminded_at.is_(None),
            )
        )
    )


def needs_week_email(race: Race, owner: User, today_local: date) -> bool:
    return (
        race.week_reminded_at is None and 1 <= (race.target_date - today_local).days <= WEEK_DAYS and wants_email(owner)
    )


async def course_weather(db, race: Race, today: date) -> dict | None:
    """The forecast for riding the race's course from its start, on race day (None: no course or no forecast)."""
    seg = db.get(Segment, race.segment_id) if race.segment_id else None
    if seg is None or not seg.polyline:
        return None
    minutes = round((race.target_seconds or 0) / 60) or seg.est_minutes or 180
    try:
        fc = await weather.route_forecast(seg.polyline, minutes, race.start_time or "07:00", today)
    except Exception as exc:  # the email goes without it
        log.info("Race %s: no course forecast (%r)", race.id, exc)
        return None
    day = next((d for d in fc["days"] if d["date"] == race.target_date.isoformat()), None)
    return day["ride"] if day and day.get("ride") else None


def weather_line(w: dict) -> str:
    share = w.get("share") or {}
    wind = f"wind {w['wind_kmh']} km/h from the {w['wind_from']}"
    if w.get("gusts_kmh"):
        wind += f", gusts {w['gusts_kmh']}"
    parts = [
        f"{w['icon']} {w['label']}".strip(),
        f"{w['temp_min']}–{w['temp_max']} °C" if w.get("temp_min") is not None else "",
        wind,
        f"headwind on {share['head']}% of the course" if share.get("head") else "",
        f"{w['rain_chance']}% chance of rain" if w.get("rain_chance") else "",
    ]
    return f"From {w['start']} to about {w['finish']}: " + ", ".join(p for p in parts if p) + "."


def course_notes(db, race: Race, limit: int = 5) -> list[str]:
    if not race.event_id or db.get(RaceEvent, race.event_id) is None:
        return []
    rows = db.scalars(
        select(EventNote).where(EventNote.event_id == race.event_id).order_by(EventNote.created_at.desc())
    ).all()[:limit]
    out = []
    for n in rows:
        who = db.get(User, n.author_id) if n.author_id else None
        body = " ".join(n.body.split())
        out.append(f"- {body[:300]}{'…' if len(body) > 300 else ''}" + (f" ({who.display_name})" if who else ""))
    return out


def week_text(db, race: Race, owner: User, today_local: date, forecast: dict | None) -> tuple[str, str]:
    days = (race.target_date - today_local).days
    when = "tomorrow" if days == 1 else f"in {days} days"
    link = f"{settings.public_base_url}/races/{race.id}/review"
    facts = [
        f"{race.target_date:%A %d %B}" + (f", start {race.start_time}" if race.start_time else ""),
        f"{race.distance_km:g} km" if race.distance_km else "",
        f"{round(race.elevation_m)} m climbing" if race.elevation_m else "",
        f"your target {format_time(race.target_seconds)}" if race.target_seconds else "",
    ]
    lines = [
        f"Hi {owner.display_name},",
        "",
        f"{race.name} is {when}: " + " · ".join(f for f in facts if f) + ".",
        "",
    ]
    if forecast:
        lines += ["The weather on the course (forecast, it can still change):", weather_line(forecast), ""]
    notes = course_notes(db, race)
    if notes:
        lines += ["Course notes from the race calendar:", *notes, ""]
    lines += [
        f"Your race page, with earlier years of this race, their segments and pacing: {link}",
        "",
        "Keep the last days easy, sleep well, and check your bike and kit the day before. Good luck!",
        "",
        "You can turn race emails off in CoachQuest under Profile.",
    ]
    return f"CoachQuest: {race.name} {when}", "\n".join(lines)


async def send_week_emails(db, today: date | None = None) -> int:
    sent = 0
    for race in upcoming_races(db, today or date.today()):
        owner = db.get(User, race.user_id)
        if not wants_email(owner):
            continue
        local_today = today or localtime.today(owner)
        if not needs_week_email(race, owner, local_today):
            continue
        forecast = await course_weather(db, race, local_today)
        subject, text = week_text(db, race, owner, local_today, forecast)
        try:
            await mailer.send(owner.email, subject, text)
        except mailer.MailError as exc:
            log.warning("Race-week email to user %s not sent: %s", owner.id, exc)
            continue
        race.week_reminded_at = utcnow()
        db.commit()
        sent += 1
    return sent


async def run(today: date | None = None) -> dict:
    """The daily job: prefetch recent races, and send the day-after reminders. Never raises."""
    fetched = reminded = 0
    with SessionLocal() as db:
        for race in recent_races(db, today or date.today()):
            owner = db.get(User, race.user_id)
            if owner is None or not owner.is_active:
                continue
            try:
                had_ride = await prefetch(db, race, owner, today)
                fetched += had_ride
            except Exception as exc:  # one race never stops the others
                log.warning("Race %s prefetch failed: %r", race.id, exc)
                db.rollback()
                had_ride = False
            local_today = today or localtime.today(owner)
            if had_ride and needs_reminder(race, owner, local_today) and mailer.configured():
                subject, text = reminder_text(race, owner)
                try:
                    await mailer.send(owner.email, subject, text)
                except mailer.MailError as exc:
                    log.warning("Race reminder to user %s not sent: %s", owner.id, exc)
                    continue
                race.reminded_at = utcnow()
                db.commit()
                reminded += 1
        week = 0
        if mailer.configured():
            try:
                week = await send_week_emails(db, today)
            except Exception as exc:
                log.warning("Race-week emails failed: %r", exc)
                db.rollback()
    if fetched or reminded or week:
        log.info("Races: %s fetched, %s reminded, %s race-week emails", fetched, reminded, week)
    return {"fetched": fetched, "reminded": reminded, "week": week}

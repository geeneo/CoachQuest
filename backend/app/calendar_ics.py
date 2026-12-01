"""Races as calendar files (iCalendar, .ics): one race or event to add to a phone's calendar, and a personal
feed of all the athlete's races that calendar apps subscribe to (it updates itself).

A one-day race with a start time is timed: from the start for its target time (else its distance at
DEFAULT_KMH, else DEFAULT_HOURS), in the local time of the place (floating time: the calendar shows it as
the clock on the day, wherever the phone is). Without a start time, or over several days, it's all-day.
"""

from datetime import date, datetime, timedelta

from .db import utcnow

DEFAULT_KMH = 25
DEFAULT_HOURS = 4


def _esc(text: str) -> str:
    return (text or "").replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def _fold(line: str) -> str:
    """Lines longer than 75 octets are folded (RFC 5545 3.1)."""
    raw = line.encode("utf-8")
    if len(raw) <= 75:
        return line
    parts, cur = [], b""
    for ch in line:
        b = ch.encode("utf-8")
        if len(cur) + len(b) > (75 if not parts else 74):
            parts.append(cur.decode("utf-8"))
            cur = b""
        cur += b
    parts.append(cur.decode("utf-8"))
    return "\r\n ".join(parts)


def duration_s(target_seconds: int | None, distance_km: float | None) -> int:
    if target_seconds:
        return target_seconds
    if distance_km:
        return round(distance_km / DEFAULT_KMH * 3600)
    return DEFAULT_HOURS * 3600


def vevent(
    uid: str,
    name: str,
    day: date,
    days: int = 1,
    start: str | None = None,
    seconds: int | None = None,
    location: str = "",
    description: str = "",
    url: str = "",
) -> list[str]:
    lines = ["BEGIN:VEVENT", f"UID:{uid}", f"DTSTAMP:{utcnow():%Y%m%dT%H%M%SZ}", f"SUMMARY:{_esc(name)}"]
    if start and (days or 1) == 1:
        h, m = (int(x) for x in start.split(":"))
        begin = datetime.combine(day, datetime.min.time()) + timedelta(hours=h, minutes=m)
        end = begin + timedelta(seconds=seconds or DEFAULT_HOURS * 3600)
        lines += [f"DTSTART:{begin:%Y%m%dT%H%M%S}", f"DTEND:{end:%Y%m%dT%H%M%S}"]
    else:
        lines += [f"DTSTART;VALUE=DATE:{day:%Y%m%d}", f"DTEND;VALUE=DATE:{day + timedelta(days=days or 1):%Y%m%d}"]
    if location:
        lines.append(f"LOCATION:{_esc(location)}")
    if description:
        lines.append(f"DESCRIPTION:{_esc(description)}")
    if url:
        lines.append(f"URL:{url}")
    lines.append("END:VEVENT")
    return lines


def calendar(name: str, events: list[list[str]]) -> str:
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//CoachQuest//Races//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{_esc(name)}",
        "X-PUBLISHED-TTL:PT6H",
        "REFRESH-INTERVAL;VALUE=DURATION:PT6H",
    ]
    for ev in events:
        lines += ev
    lines.append("END:VCALENDAR")
    return "\r\n".join(_fold(line) for line in lines) + "\r\n"


def race_event(race, base_url: str, location: str = "") -> list[str]:
    """A race of the athlete's as a calendar event: its target time and numbers in the description."""
    from .race_estimate import format_time

    facts = [
        f"{race.distance_km:g} km" if race.distance_km else "",
        f"{round(race.elevation_m)} m climbing" if race.elevation_m else "",
        f"target {format_time(race.target_seconds)}" if race.target_seconds else "",
    ]
    desc = " · ".join(f for f in facts if f)
    url = f"{base_url}/races/{race.id}/review" if base_url else ""
    if url:
        desc = f"{desc}\n\nIn CoachQuest: {url}" if desc else f"In CoachQuest: {url}"
    return vevent(
        f"race-{race.id}@coachquest",
        race.name,
        race.target_date,
        race.days or 1,
        race.start_time,
        duration_s(race.target_seconds, race.distance_km),
        location,
        desc,
        url,
    )

"""Profile thresholds (FTP, lactate threshold HR, max HR) and birth date from a provider.

A provider value is applied when it is new: different from the last value
seen from that provider. So a number the athlete typed in stays until the
provider reports a change, and an unchanged provider value never overwrites
a manual edit.
"""

import logging
from datetime import date, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession

from . import localtime, mailer
from .db import Activity, AppSetting, User, WellnessDay, utcnow
from .fitness import THRESHOLD_FIELDS, TSS_VERSION, rescore, threshold_at
from .security import decrypt_json, encrypt_json

log = logging.getLogger("coachquest.profile_sync")

PROVIDERS = ("garmin", "strava")
SOURCE_CHOICES = ("auto", *PROVIDERS, "manual")
MISMATCH_SHARE = 0.03  # Garmin and Strava differ by this much or more: the athlete is told (web and email)

THRESHOLDS = ("ftp_watts", "lthr_bpm", "max_hr_bpm")
FIELDS = (*THRESHOLDS, "birth_date")


def age(birth_date: date | None, today: date | None = None) -> int | None:
    if birth_date is None:
        return None
    today = today or date.today()
    return today.year - birth_date.year - ((today.month, today.day) < (birth_date.month, birth_date.day))


def recalculate_tss(db: DbSession, user: User) -> None:
    """Thresholds changed: score every activity again (hidden sources included), each with the thresholds
    of its own date, so workouts before a change keep their TSS."""
    for a in db.scalars(select(Activity).where(Activity.user_id == user.id)):
        rescore(a, user)


def record_change(user: User, field: str, old, new, day: date | None = None, correct: bool = False) -> None:
    """FTP, run threshold power or LTHR changed: the new value counts from today, earlier workouts keep
    the value they had (the old one, kept as "before" when there was no history yet). `correct`: the old
    value was wrong, so the new one counts for every workout (that value's history is cleared)."""
    if field not in THRESHOLD_FIELDS or (old == new and not correct):
        return
    hist = [dict(h) for h in user.threshold_history or []]
    if correct:
        user.threshold_history = [h for h in hist if h.get("field") != field]
        return
    day = day or localtime.today(user)
    if not any(h.get("field") == field for h in hist) and old is not None:
        hist.append({"field": field, "from": None, "value": old})
    hist = [h for h in hist if not (h.get("field") == field and h.get("from") == day.isoformat())]
    hist.append({"field": field, "from": day.isoformat(), "value": new})
    user.threshold_history = sort_history(hist)


def sort_history(hist: list[dict]) -> list[dict]:
    order = {f: i for i, f in enumerate(THRESHOLD_FIELDS)}
    return sorted(hist, key=lambda h: (order.get(h["field"], 9), h.get("from") or ""))


def set_history(db: DbSession, user: User, hist: list[dict]) -> None:
    """The athlete edited their threshold history: Profile shows the value of today, and every activity
    is scored again with the value of its own date."""
    user.threshold_history = sort_history(hist)
    today = localtime.today(user)
    for field in THRESHOLD_FIELDS:
        if any(h["field"] == field for h in hist):
            setattr(user, field, threshold_at(user, field, today))
    recalculate_tss(db, user)


def rescore_all_once(db: DbSession) -> int:
    """After a change in how TSS is scored (fitness.TSS_VERSION): score everyone's activities again, once.
    TSS comes from the stored power and heart rate, so this only recalculates; nothing else changes."""
    row = db.get(AppSetting, "tss_version")
    done = int(decrypt_json(row.value_enc)["v"]) if row else 0
    if done >= TSS_VERSION:
        return 0
    users = db.scalars(select(User)).all()
    for u in users:
        recalculate_tss(db, u)
    row = row or AppSetting(key="tss_version", value_enc="")
    row.value_enc = encrypt_json({"v": TSS_VERSION})
    db.merge(row)
    db.commit()
    log.info("Training load scored again for %d users (TSS version %d)", len(users), TSS_VERSION)
    return len(users)


def mark_manual(user: User, fields) -> None:
    sources = dict(user.profile_sources or {})
    for field in fields:
        if field in FIELDS:
            sources[field] = {**sources.get(field, {}), "source": "manual", "at": utcnow().isoformat()}
    user.profile_sources = sources


def mark_set_by(athlete: User, fields, by: User) -> None:
    """Values the athlete typed in, or their coach set for them (the athlete's Profile says who)."""
    if by.id == athlete.id:
        return mark_manual(athlete, fields)
    sources = dict(athlete.profile_sources or {})
    for field in fields:
        if field in FIELDS or field == "run_ftp_watts":
            sources[field] = {
                **sources.get(field, {}),
                "source": "coach",
                "by": by.display_name,
                "at": utcnow().isoformat(),
            }
    athlete.profile_sources = sources


def follows(user: User, provider: str, field: str) -> bool:
    """Whether a value from `provider` is applied to the athlete's profile (User.threshold_source); the
    birth date always is. Otherwise it's only kept, to show beside the field (synced_values)."""
    choice = getattr(user, "threshold_source", None) or "auto"
    return field == "birth_date" or choice == "auto" or choice == provider


def apply_from_provider(db: DbSession, user: User, provider: str, values: dict, force: bool = False) -> list[str]:
    """Apply new provider values; returns the fields that changed. `force` applies unchanged values too.
    A provider the athlete didn't choose (threshold_source) only has its value kept."""
    sources = dict(user.profile_sources or {})
    changed = []
    for field, value in values.items():
        if field not in FIELDS or value is None:
            continue
        info = sources.get(field, {})
        seen = value.isoformat() if isinstance(value, date) else value  # stored as JSON
        if seen == info.get(f"{provider}_seen") and not force:
            continue  # nothing new from the provider
        if not follows(user, provider, field):
            sources[field] = {**info, f"{provider}_seen": seen, f"{provider}_at": utcnow().isoformat()}
            continue
        sources[field] = {
            **info,
            "source": provider,
            "at": utcnow().isoformat(),
            f"{provider}_seen": seen,
            f"{provider}_at": utcnow().isoformat(),
        }
        if getattr(user, field) != value:
            record_change(user, field, getattr(user, field), value)
            setattr(user, field, value)
            changed.append(field)
    user.profile_sources = sources
    if {"ftp_watts", "lthr_bpm", "run_ftp_watts"} & set(changed):
        recalculate_tss(db, user)
    return changed


SYNCED_LABEL = {"garmin": "Garmin", "intervals_icu": "Intervals.icu", "strava": "Strava"}


def set_source(db: DbSession, user: User, choice: str) -> list[str]:
    """The athlete chose where their thresholds come from; a provider's last values are taken at once."""
    user.threshold_source = choice
    if choice not in PROVIDERS:
        return []
    values = {}
    for field in THRESHOLDS:
        seen = (user.profile_sources or {}).get(field, {}).get(f"{choice}_seen")
        if seen is not None:
            values[field] = seen
    return apply_from_provider(db, user, choice, values, force=True)


def mismatches(user: User) -> list[dict]:
    """Thresholds where Garmin and Strava report different values (MISMATCH_SHARE or more apart)."""
    out = []
    for field in THRESHOLDS:
        info = (user.profile_sources or {}).get(field, {})
        g, s = info.get("garmin_seen"), info.get("strava_seen")
        if g and s and abs(g - s) >= MISMATCH_SHARE * max(g, s):
            out.append({"field": field, "garmin": g, "strava": s, "used": getattr(user, field)})
    return out


LABELS = {"ftp_watts": ("FTP", "W"), "lthr_bpm": ("Threshold heart rate", "bpm"), "max_hr_bpm": ("Max HR", "bpm")}


async def warn_mismatch(db: DbSession, user: User) -> bool:
    """Email the athlete once per new disagreement between Garmin and Strava (the web shows it always)."""
    found = mismatches(user)
    key = sorted((m["field"], m["garmin"], m["strava"]) for m in found)
    sources = dict(user.profile_sources or {})
    warned = sources.get("_mismatch_warned")
    if not found or key == [tuple(x) for x in (warned or [])]:
        return False
    if user.emails_disabled or not user.is_active or not mailer.configured():
        return False
    from .config import settings

    lines = [
        f"- {LABELS[m['field']][0]}: Garmin {m['garmin']} {LABELS[m['field']][1]}, Strava {m['strava']} "
        f"{LABELS[m['field']][1]} (CoachQuest uses {m['used'] or 'none'})"
        for m in found
    ]
    text = (
        f"Hi {user.display_name},\n\nGarmin and Strava have different training values for you:\n"
        + "\n".join(lines)
        + "\n\nYour training load (TSS, CTL) and zones use one of them, so it's worth setting the right "
        "value in both apps, or choosing in CoachQuest which one to use (Profile → Training values from).\n\n"
        f"{settings.public_base_url}/profile\n"
    )
    try:
        await mailer.send(user.email, "CoachQuest: Garmin and Strava disagree on your FTP", text)
    except mailer.MailError as exc:
        log.warning("Mismatch email to user %s not sent: %s", user.id, exc)
        return False
    sources["_mismatch_warned"] = [list(k) for k in key]
    user.profile_sources = sources
    db.commit()
    return True


def synced_values(db: DbSession, user: User) -> dict[str, dict]:
    """What the synced data says for each Profile field, for "Use this" under the field: the latest
    weigh-in from the wellness data, and the thresholds and birth date Garmin last reported."""
    out: dict[str, dict] = {}
    row = db.scalar(
        select(WellnessDay)
        .where(
            WellnessDay.user_id == user.id,
            WellnessDay.weight_kg.is_not(None),
            WellnessDay.source.in_(tuple(SYNCED_LABEL)),
        )
        .order_by(WellnessDay.day.desc())
        .limit(1)
    )
    if row is not None:
        out["weight_kg"] = {
            "value": row.weight_kg,
            "source": SYNCED_LABEL[row.source],
            "provider": row.source,
            "day": row.day.isoformat(),
        }
    for field, info in (user.profile_sources or {}).items():
        if field not in FIELDS:
            continue
        found = [
            {
                "value": info[f"{p}_seen"],
                "source": SYNCED_LABEL[p],
                "provider": p,
                "day": (info.get(f"{p}_at") or (info.get("at") if info.get("source") == p else "") or "")[:10] or None,
            }
            for p in PROVIDERS
            if info.get(f"{p}_seen") is not None
        ]
        if found:
            out[field] = {**found[0], "all": found}
    return out


def use_synced(db: DbSession, user: User, field: str, provider: str | None = None) -> None:
    """The athlete chose the synced value for a field (raises KeyError when there is none); `provider`
    picks Garmin's or Strava's when both have one."""
    found = synced_values(db, user)[field]
    if provider:
        found = next((x for x in found.get("all", [found]) if x.get("provider") == provider), None)
        if found is None:
            raise KeyError(provider)
    if field == "weight_kg":
        user.weight_kg, user.weight_source = found["value"], found["provider"]
        user.weight_updated_at = datetime.combine(date.fromisoformat(found["day"]), datetime.min.time())
        return
    value = date.fromisoformat(found["value"]) if field == "birth_date" else found["value"]
    source = found.get("provider", "garmin")
    choice = getattr(user, "threshold_source", None) or "auto"
    if field != "birth_date" and choice not in ("auto", source):
        # Taking another app's value by hand: it is kept as typed in, as the choice says.
        record_change(user, field, getattr(user, field), value)
        setattr(user, field, value)
        mark_manual(user, [field])
        if field in ("ftp_watts", "lthr_bpm"):
            recalculate_tss(db, user)
        return
    apply_from_provider(db, user, source, {field: value}, force=True)

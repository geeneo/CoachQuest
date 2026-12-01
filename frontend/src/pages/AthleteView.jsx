import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import Activities from "../components/ActivitiesTable.jsx";
import FitnessChart from "../components/FitnessChart.jsx";
import AiCoach from "../components/AiCoach.jsx";
import ThisWeek from "../components/ThisWeek.jsx";
import AthleteNotes from "../components/AthleteNotes.jsx";
import CoachInstructions from "../components/CoachInstructions.jsx";
import TrainingCalendar from "../components/TrainingCalendar.jsx";
import UpcomingRaces from "../components/UpcomingRaces.jsx";
import AthleteRaces from "../components/AthleteRaces.jsx";
import VolumeStats from "../components/VolumeStats.jsx";
import WellnessPanel, { Stat } from "../components/WellnessPanel.jsx";
import { useApi } from "../hooks/useApi.js";
import { dateTime, formLabel, loadToday } from "../lib/format.js";
import Segments from "../components/Segments.jsx";
import TrainingPreferences from "../components/TrainingPreferences.jsx";
import HealthConditions from "../components/HealthConditions.jsx";
import { ReadOnly } from "../lib/readOnly.js";
import PlansPanel from "./PlansPanel.jsx";
import { DataHealth } from "./Diagnostics.jsx";
import AthleteThresholds from "../components/AthleteThresholds.jsx";

const TABS = [
  { id: "overview", label: "Overview", needs: ["activities", "fitness", "wellness", "plans", "profile"] },
  { id: "activities", label: "Activities", needs: ["activities"] },
  { id: "calendar", label: "Calendar", needs: ["plans"] },
  { id: "coach", label: "AI coach", needs: ["plans"] },
  { id: "plans", label: "Plans", needs: ["plans"] },
  { id: "races", label: "Races", needs: ["plans"] },
  { id: "health", label: "Data health", needs: ["activities"] },
];

export default function AthleteView({ self }) {
  const params = useParams();
  const id = self ? "me" : params.athleteId;
  const summary = useApi(`/api/athletes/${id}`);
  const [search] = useSearchParams();
  const [tab, setTab] = useState(() => search.get("tab") || "overview");

  if (summary.loading) return <p className="muted">Loading…</p>;
  if (summary.error) return <div className="error">{summary.error.message}</div>;

  const s = summary.data;
  const scopes = new Set(s.scopes);
  const tabs = TABS.filter((t) => t.needs.some((n) => scopes.has(n)));
  const current = tabs.find((t) => t.id === tab) ? tab : tabs[0]?.id;

  return (
    <ReadOnly.Provider value={!!(s.view_only || s.admin_view)}>
      <div className="page-head">
        <div>
          <h1>{self ? "My training" : s.display_name}</h1>
          <p className="muted small">
            {s.sources.length
              ? s.sources.map((src) => `${src.provider}: synced ${dateTime(src.last_sync_at)}`).join(" · ")
              : "No data sources connected."}{" "}
            {self && !s.sources.length && <Link to="/connections">Connect Strava or Garmin</Link>}
          </p>
          {s.admin_view ? (
            <p className="small muted">
              Admin view, read only, except their training values (Overview: FTP, threshold HR, weight, time zone)
              and the type, race and note tag of activities (Activities tab). Your looks and changes are shown in
              this athlete's "Who looked at my data" log.
            </p>
          ) : (
            !self && (
              <p className="small muted">
                {s.view_only ? "Shared with you as a friend, view only: " : "Shared with you: "}
                {s.scopes.join(", ")}
              </p>
            )
          )}
        </div>
      </div>
      {self && s.sources_need_confirm && (
        <div className="card flags">
          You've linked more than one app. <Link to="/connections#activity-source">Choose your main activity source</Link>
          , so the same ride isn't counted twice.
        </div>
      )}
      <div className="tabs">
        {tabs.map((t) => (
          <button key={t.id} className={current === t.id ? "active" : ""} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {current === "overview" && <Overview id={id} scopes={scopes} isMe={!!self} />}
      {current === "overview" && !self && scopes.has("profile") && (
        <AthleteThresholds id={id} athlete={s} readOnly={!s.can_edit_profile} />
      )}
      {current === "races" && <AthleteRaces id={id} isMe={!!self} canEdit={!!s.can_edit_races} />}
      {current === "activities" && <Activities id={id} editable={!!self} labels={!!(self || s.can_label)} />}
      {current === "calendar" && <TrainingCalendar id={id} isMe={!!self} />}
      {current === "coach" && (
        <>
          <ThisWeek id={id} openTab={setTab} />
          <CoachInstructions id={id} isMe={!!self} />
          <AthleteNotes id={id} isMe={!!self} />
          <AiCoach id={id} isMe={!!self} />
        </>
      )}
      {current === "plans" && (
        <>
          <CoachInstructions id={id} isMe={!!self} />
          <AthleteNotes id={id} isMe={!!self} />
          {self ? (
            <section className="card">
              <p className="small">
                Your favourite routes and segments, and the ones other athletes share, are on{" "}
                <Link to="/routes">Routes</Link>.
              </p>
            </section>
          ) : (
            <Segments id={id} readOnly={s.view_only || s.admin_view} />
          )}
          {!self && <TrainingPreferences id={id} />}
          {!self && <HealthConditions id={id} />}
          <PlansPanel id={id} athlete={s} />
        </>
      )}
      {current === "health" && <DataHealth athleteId={id} />}
    </ReadOnly.Provider>
  );
}

const PERIODS = [7, 30, 42, 90, 180, 365, 730, 1095, 1825];
// The Overview always opens on 42 days, fitness's own span (CTL is a 42-day average); another period
// picked stays only while the page is open.
const DEFAULT_PERIOD = 42;
const periodLabel = (d) => (d >= 365 ? `${Math.round(d / 365)} year${d > 365 ? "s" : ""}` : `${d} days`);
// "the last 90 days", "the last year"
const lastPeriod = (d) => (d === 365 ? "year" : periodLabel(d));

function Overview({ id, scopes, isMe }) {
  const [days, setDays] = useState(DEFAULT_PERIOD);
  const fitness = useApi(scopes.has("fitness") ? `/api/athletes/${id}/fitness?days=${days}` : null);
  // Where fitness goes if the plan is followed (TrainingPeaks' projection), up to the next race when close.
  const ahead = useApi(scopes.has("fitness") && scopes.has("plans") ? `/api/athletes/${id}/fitness/projection` : null);
  const wellness = useApi(scopes.has("wellness") ? `/api/athletes/${id}/wellness?days=${days}` : null);
  const weight = useApi(scopes.has("wellness") ? `/api/athletes/${id}/weight` : null);
  const today = loadToday(fitness.data);
  const yesterday = today?.asOf === "yesterday" ? "end of yesterday" : null;
  return (
    <>
      {(scopes.has("activities") || scopes.has("fitness") || scopes.has("wellness")) && (
        <div className="row between period-bar">
          <span className="muted small">Training load, volume, elevation and wellness for the last {lastPeriod(days)}</span>
          <div className="chips" role="radiogroup" aria-label="Period">
            {PERIODS.map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={days === d}
                className={`chip ${days === d ? "on" : ""}`}
                onClick={() => setDays(d)}
              >
                {periodLabel(d)}
              </button>
            ))}
          </div>
        </div>
      )}
      {scopes.has("fitness") && (
        <section className="card">
          <h2>Training Load &amp; Fitness Metrics (last {lastPeriod(days)})</h2>
          <div className="stats">
            <Stat label="Fitness (CTL)" value={today?.ctl} sub={yesterday} />
            <Stat label="Fatigue (ATL)" value={today?.atl} sub={yesterday} />
            <Stat label="Form (TSB)" value={today?.tsb} sub="this morning" />
            <Stat label="Status" value={formLabel(today?.tsb)} />
          </div>
          {fitness.error ? <div className="error">{fitness.error.message}</div> : <FitnessChart data={fitness.data} projection={ahead.data} />}
          {scopes.has("activities") && (
            <p className="small muted">
              Different from TrainingPeaks or another app?{" "}
              <Link to={`/load-audit/${id}`}>See how it's calculated and compare →</Link> ·{" "}
              <Link to={`/diagnostics/${id}`}>Data health →</Link>
            </p>
          )}
        </section>
      )}
      {scopes.has("plans") && <UpcomingRaces id={id} isMe={isMe} ctl={today?.ctl} />}
      {scopes.has("activities") && <VolumeStats id={id} days={days} />}
      {scopes.has("wellness") && (
        <section className="card">
          <h2>Wellness (last {lastPeriod(days)})</h2>
          {wellness.error ? <div className="error">{wellness.error.message}</div> : <WellnessPanel rows={wellness.data} weight={weight.data} />}
        </section>
      )}
    </>
  );
}

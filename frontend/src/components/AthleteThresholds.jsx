import { useState } from "react";
import { api } from "../lib/api.js";
import { dateTime } from "../lib/format.js";
import ThresholdHistory from "./ThresholdHistory.jsx";
import { MismatchWarning, SourceSelect } from "./ThresholdSource.jsx";
import TpThresholdImport from "./TpThresholdImport.jsx";
import { ZONES } from "../pages/Profile.jsx";

const FIELDS = [
  ["ftp_watts", "FTP (watts)", "Rides with power are scored by it"],
  ["run_ftp_watts", "Run threshold power (watts)", "Runs with power; heart rate until it's set"],
  ["lthr_bpm", "Lactate threshold HR (bpm)", "Sessions without power, strength and walks"],
  ["max_hr_bpm", "Max HR (bpm)", ""],
];

function source(a, k) {
  const s = a.profile_sources?.[k];
  if (s?.source === "coach") return `Set by ${s.by || "a coach"}, ${dateTime(s.at)}`;
  if (s?.source === "garmin") return `From Garmin, ${dateTime(s.at)}`;
  if (s?.source === "strava") return `From Strava, ${dateTime(s.at)}`;
  if (a[k] != null) return "Entered by the athlete";
  return null;
}

// A coach with the profile share sets an athlete's thresholds (training load and the plan's zones use them).
export default function AthleteThresholds({ id, athlete, readOnly }) {
  const [a, setA] = useState(athlete);
  const [form, setForm] = useState(() => ({
    ...Object.fromEntries(FIELDS.map(([k]) => [k, athlete[k] ?? ""])),
    weight_kg: athlete.weight_kg ?? "",
    timezone: athlete.timezone ?? "",
    threshold_source: athlete.threshold_source || "auto",
  }));
  // Weight only with the weight share (an admin sees it all); the time zone with the profile.
  const hasWeight = athlete.weight_kg !== undefined;
  const [msg, setMsg] = useState(null);
  const [correct, setCorrect] = useState(false);

  const save = async (e) => {
    e.preventDefault();
    setMsg(null);
    const body = {};
    for (const [k] of FIELDS) {
      const v = form[k] === "" ? null : Number(form[k]);
      // A correction sends the thresholds even when unchanged, so they count for every earlier workout.
      if (v !== (a[k] ?? null) || (correct && k !== "max_hr_bpm")) body[k] = v;
    }
    if (hasWeight) {
      const w = form.weight_kg === "" ? null : Number(form.weight_kg);
      if (w !== (a.weight_kg ?? null)) body.weight_kg = w;
    }
    if (form.timezone && form.timezone !== (a.timezone ?? "")) body.timezone = form.timezone;
    if (form.threshold_source !== (a.threshold_source || "auto")) body.threshold_source = form.threshold_source;
    if (!Object.keys(body).length) return setMsg({ ok: "Nothing changed." });
    if (correct) body.correct_history = true;
    try {
      await api(`/api/athletes/${id}/thresholds`, { method: "PATCH", body });
      // The athlete as they are now (a chosen app's values are taken at once).
      const out = await api(`/api/athletes/${id}`);
      setA({ ...a, ...out });
      setForm((f) => ({ ...f, ...Object.fromEntries(FIELDS.map(([k]) => [k, out[k] ?? ""])) }));
      setMsg({
        ok: correct
          ? "Saved for every workout, earlier ones too. Training load was recalculated."
          : "Saved. A change counts from today; earlier workouts keep theirs. Training load was recalculated.",
      });
      setCorrect(false);
    } catch (err) {
      setMsg({ error: err.message });
    }
  };

  return (
    <>
      <form className="card grid-form" onSubmit={save}>
        <h2 className="wide">Training values</h2>
        <p className="small muted wide">
          {a.display_name}'s thresholds for training load (TSS, fitness and fatigue) and the AI coach's zones, their
          weight and time zone. They see in their Profile that you set them.
        </p>
        {FIELDS.map(([k, label, hint]) => (
          <label key={k}>
            {label}
            <input
              type="number"
              value={form[k]}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, [k]: e.target.value })}
            />
            {hint && <span className="hint">{hint}</span>}
            {source(a, k) && <span className="hint source">{source(a, k)}</span>}
          </label>
        ))}
        {hasWeight && (
          <label>
            Weight (kg)
            <input
              type="number"
              step="0.1"
              value={form.weight_kg}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, weight_kg: e.target.value })}
            />
            <span className="hint">W/kg and race estimates</span>
          </label>
        )}
        <MismatchWarning mismatch={a.threshold_mismatch} choice={a.threshold_source} who="their" />
        <SourceSelect
          value={form.threshold_source}
          disabled={readOnly}
          onChange={(threshold_source) => setForm({ ...form, threshold_source })}
        />
        <label>
          Time zone
          <select value={form.timezone} disabled={readOnly} onChange={(e) => setForm({ ...form, timezone: e.target.value })}>
            {!form.timezone && <option value="">Not set (UTC)</option>}
            {ZONES.map((z) => (
              <option key={z} value={z}>
                {z.replaceAll("_", " ")}
              </option>
            ))}
          </select>
          <span className="hint">Which day a ride counts on</span>
        </label>
        {!readOnly && (
          <label className="check wide">
            <input type="checkbox" checked={correct} onChange={(e) => setCorrect(e.target.checked)} />
            Correct earlier workouts too: the old values were wrong (not a change in fitness), so these count for
            every workout
          </label>
        )}
        {msg?.ok && <div className="ok wide">{msg.ok}</div>}
        {msg?.error && <div className="error wide">{msg.error}</div>}
        {!readOnly && <button className="btn primary">Save</button>}
      </form>
      {!readOnly && (
        <TpThresholdImport
          id={id}
          onSaved={(out) => {
            const next = { ...a, ...out };
            setA(next);
            setForm(Object.fromEntries(FIELDS.map(([k]) => [k, next[k] ?? ""])));
          }}
        />
      )}
      <ThresholdHistory
        key={JSON.stringify(a.threshold_history || [])}
        user={a}
        url={`/api/athletes/${id}/threshold-history`}
        readOnly={readOnly}
        onSaved={(out) => {
          const next = { ...a, ...out };
          setA(next);
          setForm(Object.fromEntries(FIELDS.map(([k]) => [k, next[k] ?? ""])));
        }}
      />
    </>
  );
}

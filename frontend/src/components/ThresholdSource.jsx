// Where FTP, threshold HR and max HR come from (profile_sync.py), and the warning when Garmin and Strava
// disagree. Used on the Profile and on an athlete's Overview (coach, admin).
export const SOURCE_CHOICES = [
  ["auto", "Garmin or Strava, whichever changed last"],
  ["garmin", "Garmin only"],
  ["strava", "Strava only"],
  ["manual", "Only what's typed in here"],
];

const LABELS = { ftp_watts: ["FTP", "W"], lthr_bpm: ["Threshold HR", "bpm"], max_hr_bpm: ["Max HR", "bpm"] };
const APP = { garmin: "Garmin", strava: "Strava" };

export function SourceSelect({ value, onChange, disabled }) {
  return (
    <label>
      Training values from
      <select value={value || "auto"} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {SOURCE_CHOICES.map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>
      <span className="hint">
        FTP, threshold HR and max HR. Strava sends only the FTP, and only for links made since it was asked for: connect
        Strava again under Connections if it doesn't show.
      </span>
    </label>
  );
}

export function MismatchWarning({ mismatch, choice, onUse, who = "your" }) {
  if (!mismatch?.length) return null;
  return (
    <div className="warn-box wide">
      <strong>Garmin and Strava don't agree on {who} training values.</strong>
      <ul>
        {mismatch.map((m) => {
          const [label, unit] = LABELS[m.field] || [m.field, ""];
          return (
            <li key={m.field}>
              {label}: Garmin {m.garmin} {unit}, Strava {m.strava} {unit}; CoachQuest uses{" "}
              <b>{m.used != null ? `${m.used} ${unit}` : "none"}</b>
              {onUse &&
                ["garmin", "strava"]
                  .filter((p) => m[p] !== m.used)
                  .map((p) => (
                    <span key={p}>
                      {" · "}
                      <button type="button" className="link-btn small" onClick={() => onUse(m.field, p)}>
                        Use {APP[p]}'s
                      </button>
                    </span>
                  ))}
            </li>
          );
        })}
      </ul>
      <span className="small muted">
        TSS, CTL and zones use one number, so set the right one in both apps, or choose under Training values from which app counts
        {choice && choice !== "auto" ? ` (now: ${APP[choice] || "typed in"})` : ""}.
      </span>
    </div>
  );
}

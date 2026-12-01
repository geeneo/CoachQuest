import { CalendarCheck, Merge, Pencil, Trash2, Users } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { PublishForm } from "../components/RaceCalendar.jsx";
import { useApi } from "../hooks/useApi.js";
import { api, download } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { dateTime, formatDate } from "../lib/format.js";

const FEELING = { 1: "Terrible", 2: "Hard going", 3: "OK", 4: "Good", 5: "Flying" };
const NOTES = [
  ["went_well", "Went well"],
  ["went_badly", "Didn't go well"],
  ["nutrition", "Food and drink"],
  ["problems", "Problems"],
  ["next_time", "Next time"],
];

// One event on the race calendar: its details, who's entered, course notes, and the results entrants share.
export default function RaceEvent() {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const ev = useApi(`/api/race-events/${eventId}`);
  const disciplines = useApi("/api/races/disciplines");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState(null);
  const [show, setShow] = useState(true);
  const [merging, setMerging] = useState(false);
  const { user } = useAuth();
  const e = ev.data;

  const call = async (path, opts, then = ev.reload) => {
    setError(null);
    try {
      const r = await api(path, opts);
      then(r);
    } catch (err) {
      setError(err.message);
    }
  };

  if (ev.loading && !e) return <p className="muted">Loading the event…</p>;
  if (ev.error) return <div className="error">{ev.error.message}</div>;
  if (!e) return null;
  const past = e.days_to_go < 0;
  const mine = e.my_entry;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{e.name}</h1>
          <p className="muted small">
            {formatDate(e.event_date, { weekday: true })}
            {e.start_time ? ` · start ${e.start_time}` : ""}
            {e.distance_km ? ` · ${e.distance_km} km` : ""}
            {e.elevation_m ? ` · ${Math.round(e.elevation_m)} m climbing` : ""}
            {e.discipline ? ` · ${e.discipline}` : ""}
            {e.days > 1 ? ` · ${e.days} days` : ""} · <Link to="/races">Back to Races</Link>
          </p>
        </div>
      </div>
      {error && <div className="error">{error}</div>}

      <section className="card">
        <div className="row between">
          <h2>The event</h2>
          <span className="row tight">
            <button
              className="btn small"
              title="A calendar file for your phone or computer"
              onClick={() => download(`/api/race-events/${e.id}/calendar.ics`).catch((x) => setError(x.message))}
            >
              <CalendarCheck size={14} /> Add to my calendar
            </button>
            {user?.is_admin && (
              <button
                className="btn small"
                title="This is a duplicate of another event"
                onClick={() => setMerging(!merging)}
              >
                <Merge size={14} /> {merging ? "Close" : "Merge into…"}
              </button>
            )}
            {e.can_manage && (
              <button className="btn small" onClick={() => setEditing(!editing)}>
                <Pencil size={14} /> {editing ? "Close" : "Edit"}
              </button>
            )}
            {e.can_manage && (
              <button
                className="btn small"
                onClick={() =>
                  confirm(`Take ${e.name} off the calendar? Entered races stay the athletes' own.`) &&
                  call(`/api/race-events/${e.id}`, { method: "DELETE" }, () => navigate("/races"))
                }
              >
                <Trash2 size={14} /> Remove
              </button>
            )}
          </span>
        </div>
        {merging && (
          <MergeForm
            e={e}
            onMerged={(r) => {
              alert(
                `Merged. ${r.entrants_moved} entr${r.entrants_moved === 1 ? "y" : "ies"} and ${r.notes_moved} note(s) moved` +
                  (r.kept_apart
                    ? `; ${r.kept_apart} athlete(s) were in both, their duplicate race is now just theirs.`
                    : "."),
              );
              navigate(`/race-events/${r.event.id}`);
            }}
            setError={setError}
          />
        )}
        {editing ? (
          <PublishForm
            event={e}
            disciplines={disciplines.data}
            onDone={() => (setEditing(false), ev.reload())}
          />
        ) : (
          <>
            {e.description && <p>{e.description}</p>}
            <p className="small">
              {e.location && <>Start: {e.location}. </>}
              {e.route && <>Course: {e.route.name}. </>}
              {e.website && (
                <a href={e.website} target="_blank" rel="noreferrer">
                  Event website
                </a>
              )}
            </p>
            {e.stages?.length > 0 && (
              <p className="small">
                {e.stages.map((s) => `Day ${s.day}${s.name ? `: ${s.name}` : ""}`).join(" · ")}
              </p>
            )}
            <p className="muted small">
              Published by {e.created_by || "someone"}. {e.can_manage && "Changes reach every race entered in it."}
            </p>
          </>
        )}
      </section>

      <section className="card">
        <h2>My entry</h2>
        {mine ? (
          <>
            <p className="small">
              It's in <Link to="/races">your races</Link>
              {past && (
                <>
                  {" "}
                  · <Link to={`/races/${mine.race_id}/review`}>your race review</Link>
                </>
              )}
              .
            </p>
            <label className="check">
              <input
                type="checkbox"
                checked={mine.share_entry}
                onChange={(x) =>
                  call(`/api/race-events/${e.id}/entry`, { method: "PATCH", body: { share_entry: x.target.checked } })
                }
              />
              Show me as entered to the others in this event
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={mine.share_result}
                onChange={(x) =>
                  call(`/api/race-events/${e.id}/entry`, { method: "PATCH", body: { share_result: x.target.checked } })
                }
              />
              After the race, share my result and post-race update (time, positions, how it went, notes) with the
              others entered
            </label>
            <button
              className="link-btn small"
              onClick={() =>
                confirm("Leave this event? Your race stays in your races, no longer linked to it.") &&
                call(`/api/race-events/${e.id}/entry`, { method: "DELETE" })
              }
            >
              Leave this event
            </button>
          </>
        ) : past ? (
          <p className="muted small">You weren't entered in this one.</p>
        ) : (
          <>
            <label className="check">
              <input type="checkbox" checked={show} onChange={(x) => setShow(x.target.checked)} />
              Show me as entered to the others
            </label>
            <button
              className="btn primary"
              onClick={() => call(`/api/race-events/${e.id}/join`, { method: "POST", body: { show } })}
            >
              Add to my races
            </button>
          </>
        )}
      </section>

      <section className="card">
        <h2>
          <Users size={16} /> Who's racing
        </h2>
        {e.entrant_list.length ? (
          <p>
            {e.entrant_list.map((x) => (x.you ? `${x.name} (you)` : x.name)).join(", ")}
            {e.entrants > e.entrant_list.length && (
              <span className="muted small"> and {e.entrants - e.entrant_list.length} more not shown</span>
            )}
          </p>
        ) : (
          <p className="muted small">{e.entrants ? `${e.entrants} entered, none shown.` : "Nobody entered yet."}</p>
        )}
      </section>

      <Notes e={e} reload={ev.reload} setError={setError} />

      {e.results && (
        <section className="card">
          <h2>Results shared by entrants</h2>
          {e.results.length === 0 ? (
            <p className="muted small">No results shared yet.</p>
          ) : (
            <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Rider</th>
                      <th className="num">Official time</th>
                      <th>Position</th>
                      <th>Category</th>
                      <th>Felt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {e.results.map((r) => (
                      <tr key={r.athlete_id} className={r.you ? "diff" : ""}>
                        <td>
                          {r.name}
                          {r.you && !r.shared && <span className="muted small"> (only you see this)</span>}
                        </td>
                        <td className="num">{r.official_time || "–"}</td>
                        <td>{r.position ? `${r.position}${r.field_size ? ` of ${r.field_size}` : ""}` : "–"}</td>
                        <td>
                          {r.category_position ? `${r.category || "Category"}: ${r.category_position}` : r.category || "–"}
                        </td>
                        <td>{r.feeling ? FEELING[r.feeling] : "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {e.results
                .filter((r) => NOTES.some(([k]) => r[k]))
                .map((r) => (
                  <div key={r.athlete_id} className="other-update">
                    <strong>{r.name}</strong>
                    {NOTES.filter(([k]) => r[k]).map(([k, label]) => (
                      <p key={k} className="small">
                        <span className="muted">{label}:</span> {r[k]}
                      </p>
                    ))}
                  </div>
                ))}
            </>
          )}
        </section>
      )}
    </>
  );
}

function Notes({ e, reload, setError }) {
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState("");
  const send = async (path, opts) => {
    setError(null);
    try {
      await api(path, opts);
      reload();
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    }
  };
  return (
    <section className="card">
      <h2>Course notes</h2>
      <p className="muted small">
        Tips for everyone riding it: climbs, water points, start pens, parking, what the weather usually does.
      </p>
      {e.notes.length === 0 && <p className="muted small">No notes yet.</p>}
      {e.notes.map((n) => (
        <div key={n.id} className="other-update">
          <div className="row between">
            <strong>{n.author}</strong>
            <span className="muted small">
              {dateTime(n.at)}
              {n.edited_at ? " · edited" : ""}
              {n.can_edit && editing !== n.id && (
                <>
                  {" "}
                  <button className="link-btn small" onClick={() => (setEditing(n.id), setDraft(n.body))}>
                    Edit
                  </button>
                  <button
                    className="link-btn small"
                    onClick={() =>
                      confirm("Delete this note?") && send(`/api/race-events/${e.id}/notes/${n.id}`, { method: "DELETE" })
                    }
                  >
                    Delete
                  </button>
                </>
              )}
            </span>
          </div>
          {editing === n.id ? (
            <>
              <textarea rows={3} value={draft} onChange={(x) => setDraft(x.target.value)} maxLength={2000} />
              <span className="row tight">
                <button
                  className="btn small"
                  onClick={async () =>
                    (await send(`/api/race-events/${e.id}/notes/${n.id}`, { method: "PATCH", body: { body: draft } })) &&
                    setEditing(null)
                  }
                >
                  Save
                </button>
                <button className="btn small" onClick={() => setEditing(null)}>
                  Cancel
                </button>
              </span>
            </>
          ) : (
            <p className="small note-body">{n.body}</p>
          )}
        </div>
      ))}
      {e.can_write_notes ? (
        <>
          <textarea
            rows={3}
            value={text}
            onChange={(x) => setText(x.target.value)}
            maxLength={2000}
            placeholder="Add a note for everyone riding it"
            aria-label="New course note"
          />
          <button
            className="btn small"
            disabled={!text.trim()}
            onClick={async () =>
              (await send(`/api/race-events/${e.id}/notes`, { method: "POST", body: { body: text } })) && setText("")
            }
          >
            Add note
          </button>
        </>
      ) : (
        <p className="muted small">Add the event to your races to write notes on it.</p>
      )}
    </section>
  );
}

// Admins: this event is a duplicate of another; its entrants and course notes move there and it goes.
function MergeForm({ e, onMerged, setError }) {
  const soon = useApi("/api/race-events");
  const past = useApi("/api/race-events?past=true");
  const [into, setInto] = useState("");
  const near = (x) => Math.abs(new Date(x.event_date) - new Date(e.event_date));
  const seen = new Set();
  const others = [...(soon.data || []), ...(past.data || [])]
    .filter((x) => x.id !== e.id && !seen.has(x.id) && seen.add(x.id))
    .sort((a, b) => near(a) - near(b));
  const target = others.find((x) => String(x.id) === into);
  const go = () =>
    confirm(
      `Merge "${e.name}" (${e.event_date}) into "${target.name}" (${target.event_date})? ` +
        `Its entrants and course notes move there, blanks there are filled from it, and "${e.name}" is removed.`,
    ) &&
    api(`/api/race-events/${e.id}/merge`, {
      method: "POST",
      body: { into_id: target.id },
    }).then(onMerged, (x) => setError(x.message));
  return (
    <div className="row tight wrap merge-form">
      <label className="inline">
        Keep this event instead
        <select value={into} onChange={(x) => setInto(x.target.value)}>
          <option value="">– pick the one that stays –</option>
          {others.map((x) => (
            <option key={x.id} value={x.id}>
              {x.event_date} · {x.name} ({x.entrants} entered)
            </option>
          ))}
        </select>
      </label>
      <button className="btn small primary" disabled={!target} onClick={go}>
        Merge
      </button>
    </div>
  );
}

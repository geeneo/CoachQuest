import { CalendarPlus, Check, Users } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useApi } from "../hooks/useApi.js";
import { api } from "../lib/api.js";
import { formatDate } from "../lib/format.js";

// The race calendar (race_events.py): events published once, added to your races with one click.
export default function RaceCalendar({ disciplines, onJoined }) {
  const [past, setPast] = useState(false);
  const events = useApi(`/api/race-events${past ? "?past=true" : ""}`);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);

  const join = async (e) => {
    setError(null);
    setBusy(e.id);
    try {
      await api(`/api/race-events/${e.id}/join`, { method: "POST", body: { show: true } });
      events.reload();
      onJoined?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const rows = events.data || [];
  return (
    <section className="card">
      <div className="row between">
        <h2>Race calendar</h2>
        <span className="row tight">
          <button className={`btn small ${past ? "" : "active"}`} onClick={() => setPast(false)}>
            Coming up
          </button>
          <button className={`btn small ${past ? "active" : ""}`} onClick={() => setPast(true)}>
            Last 12 months
          </button>
          <button className="btn small" onClick={() => setAdding(!adding)}>
            <CalendarPlus size={14} /> Publish an event
          </button>
        </span>
      </div>
      <p className="muted small">
        Events published once for everyone: <strong>Add to my races</strong> fills in the date, start, distance, climbing
        and course (into your routes); your target time and CTL stay yours. Open an event for who's racing, course notes,
        and afterwards the results entrants share. You can also publish one of your races below (calendar button).
      </p>
      {adding && <PublishForm disciplines={disciplines} onDone={() => (setAdding(false), events.reload())} />}
      {error && <div className="error">{error}</div>}
      {events.loading && <p className="muted small">Loading…</p>}
      {!events.loading && rows.length === 0 && (
        <p className="muted small">{past ? "No events in the last 12 months." : "No events on the calendar yet."}</p>
      )}
      {rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Event</th>
                <th className="num">km</th>
                <th className="num">Climbing</th>
                <th>Discipline</th>
                <th className="num">Entered</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap">
                    {formatDate(e.event_date)}
                    {e.start_time && <span className="muted small"> {e.start_time}</span>}
                  </td>
                  <td>
                    <Link to={`/race-events/${e.id}`}>{e.name}</Link>
                    {e.days > 1 && <span className="muted small"> · {e.days} days</span>}
                  </td>
                  <td className="num">{e.distance_km ?? "–"}</td>
                  <td className="num">{e.elevation_m != null ? `${Math.round(e.elevation_m)} m` : "–"}</td>
                  <td>{e.discipline || "–"}</td>
                  <td className="num">
                    <Users size={13} /> {e.entrants}
                  </td>
                  <td>
                    {e.my_race_id ? (
                      <span className="ok-text small">
                        <Check size={14} /> In my races
                      </span>
                    ) : (
                      !past && (
                        <button className="btn small" disabled={busy === e.id} onClick={() => join(e)}>
                          Add to my races
                        </button>
                      )
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function PublishForm({ disciplines, onDone, event }) {
  const routes = useApi("/api/race-events/routes/mine");
  const init = event || {};
  const [form, setForm] = useState({
    name: init.name || "",
    short_name: init.short_name || "",
    event_date: init.event_date || "",
    start_time: init.start_time || "",
    distance_km: init.distance_km ?? "",
    elevation_m: init.elevation_m ?? "",
    discipline: init.discipline || "",
    website: init.website || "",
    location: init.location || "",
    description: init.description || "",
    route_id: "",
  });
  const [error, setError] = useState(null);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    const body = {};
    for (const [k, v] of Object.entries(form)) {
      if (k === "route_id") {
        if (v !== "") body.route_id = Number(v);
      } else if (["distance_km", "elevation_m"].includes(k)) {
        if (v !== "" || event) body[k] = v === "" ? null : Number(v);
      } else if (v !== "" || event) {
        body[k] = v === "" ? null : v;
      }
    }
    try {
      await api(event ? `/api/race-events/${event.id}` : "/api/race-events", {
        method: event ? "PATCH" : "POST",
        body,
      });
      onDone();
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <form className="grid-form event-form" onSubmit={submit}>
      <label>
        Name
        <input value={form.name} onChange={set("name")} required maxLength={120} />
      </label>
      <label>
        Short name
        <input value={form.short_name} onChange={set("short_name")} maxLength={20} placeholder="e.g. Argus" />
      </label>
      <label>
        Date
        <input type="date" value={form.event_date} onChange={set("event_date")} required />
      </label>
      <label>
        Start
        <input type="time" value={form.start_time} onChange={set("start_time")} />
      </label>
      <label>
        Distance (km)
        <input type="number" step="any" value={form.distance_km} onChange={set("distance_km")} />
      </label>
      <label>
        Climbing (m)
        <input type="number" step="any" value={form.elevation_m} onChange={set("elevation_m")} />
      </label>
      <label>
        Discipline
        <select value={form.discipline} onChange={set("discipline")}>
          <option value="">–</option>
          {(disciplines || []).map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      </label>
      <label>
        Course
        <select value={form.route_id} onChange={set("route_id")}>
          <option value="">{event?.route ? `Keep: ${event.route.name}` : "– (one of your saved routes)"}</option>
          {(routes.data || []).map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Start location
        <input value={form.location} onChange={set("location")} placeholder="e.g. Swellendam" maxLength={120} />
      </label>
      <label className="wide">
        Website
        <input value={form.website} onChange={set("website")} placeholder="https://…" maxLength={300} />
      </label>
      <label className="wide">
        About the event
        <textarea rows={2} value={form.description} onChange={set("description")} maxLength={3000} />
      </label>
      <button className="btn primary">{event ? "Save for everyone entered" : "Publish"}</button>
      {error && <div className="error wide">{error}</div>}
    </form>
  );
}

import { AlertTriangle, CheckCircle2, KeyRound, XCircle } from "lucide-react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Stat } from "../components/WellnessPanel.jsx";
import { useApi } from "../hooks/useApi.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { dateTime, duration, formatDate } from "../lib/format.js";
import { AdminSignIns } from "../components/SignInLog.jsx";
import NewsEmails from "../components/NewsEmails.jsx";
import DataExport from "../components/DataExport.jsx";
import UpdateCoachQuest from "../components/UpdateCoachQuest.jsx";
import AdminErrors from "../components/AdminErrors.jsx";
import WelcomeAdmin from "../components/WelcomeAdmin.jsx";
import AdminRaceReviews from "../components/AdminRaceReviews.jsx";
import { Backfill } from "./Connections.jsx";

const SOURCE = { web: "set here", env: "from .env", unset: "not set" };

// Admin sections, one per tab, each at its own address (/admin/users, …) so back and bookmarks work.
const ADMIN_TABS = [
  ["overview", "Overview"],
  ["users", "Users"],
  ["settings", "Settings"],
  ["workouts", "Platform workouts"],
  ["info-page", "Information page"],
  ["ai", "AI usage"],
  ["storage", "Storage"],
  ["race-reviews", "Race reviews"],
  ["sign-ins", "Sign-ins"],
  ["errors", "Errors"],
  ["email", "Email users", "super"],
  ["data", "Data", "super"],
  ["update", "Update", "super"],
];

export default function Admin() {
  const { tab } = useParams();
  const navigate = useNavigate();
  const { user: me } = useAuth();
  // Bumped when users change, so Storage and Usage show fresh numbers.
  const [rev, setRev] = useState(0);
  const tabs = ADMIN_TABS.filter(([, , who]) => who !== "super" || me?.is_super_admin);
  const current = tabs.find(([id]) => id === tab)?.[0] || "overview";
  return (
    <>
      <h1>Admin</h1>
      <StorageWarnings go={() => navigate("/admin/storage")} rev={rev} />
      <div className="tabs admin-tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={current === id}
            className={current === id ? "active" : ""}
            onClick={() => navigate(id === "overview" ? "/admin" : `/admin/${id}`)}
          >
            {label}
          </button>
        ))}
      </div>
      {current === "overview" && <Overview rev={rev} go={(id) => navigate(`/admin/${id}`)} />}
      {current === "users" && <Users onChange={() => setRev((r) => r + 1)} />}
      {current === "settings" && <Settings />}
      {current === "workouts" && <PlatformWorkouts />}
      {current === "info-page" && <WelcomeAdmin />}
      {current === "ai" && <AiUsage rev={rev} />}
      {current === "storage" && <Storage rev={rev} />}
      {current === "race-reviews" && <AdminRaceReviews />}
      {current === "sign-ins" && <AdminSignIns />}
      {current === "errors" && <AdminErrors />}
      {current === "update" && <UpdateCoachQuest />}
      {current === "email" && <NewsEmails />}
      {current === "data" && <DataExport />}
    </>
  );
}

// The first tab: the numbers at a glance, the build, and where to go next.
function Overview({ rev, go }) {
  const stats = useApi(`/api/admin/stats?rev=${rev}`);
  const version = useApi("/api/admin/version");
  const s = stats.data;
  return (
    <>
      <section className="card">
        <h2>Usage</h2>
        {stats.error && <div className="error">{stats.error.message}</div>}
        {s && (
          <div className="stats">
            <Stat label="Users" value={s.users} />
            <Stat label="Strava links" value={s.connections.strava || 0} />
            <Stat label="On shared Strava app" value={s.strava_shared} />
            <Stat label="Garmin links" value={s.connections.garmin || 0} />
            <Stat label="Sync errors" value={s.connection_errors} />
            <Stat label="AI plans ok" value={s.ai_calls.ok || 0} />
            <Stat label="AI tokens in / out" value={`${s.ai_tokens.input} / ${s.ai_tokens.output}`} />
          </div>
        )}
        <p className="muted small">
          API build {version.data?.commit} {version.data?.built} · frontend build{" "}
          {import.meta.env.VITE_BUILD_COMMIT || "dev"}
        </p>
        <div className="row wrap">
          {[
            ["users", "Users and sign-ups"],
            ["settings", "Settings"],
            ["storage", "Storage"],
            ["sign-ins", "Sign-in log"],
          ].map(([id, label]) => (
            <button key={id} type="button" className="btn small" onClick={() => go(id)}>
              {label} →
            </button>
          ))}
        </div>
      </section>
    </>
  );
}

function Settings() {
  const { user: me } = useAuth();
  const res = useApi("/api/admin/settings");
  const [draft, setDraft] = useState({});
  const [msg, setMsg] = useState(null);
  const [test, setTest] = useState(null);
  const [mailTest, setMailTest] = useState(null);
  const [icuTest, setIcuTest] = useState(null);
  const [busy, setBusy] = useState(false);
  const [group, setGroup] = useState(null); // null: the first group

  if (res.loading) return <section className="card muted">Loading settings…</section>;
  if (res.error) return <div className="error">{res.error.message}</div>;

  const items = res.data.settings;
  const groups = [...new Set(items.map((i) => i.group))];
  const shownGroup = groups.includes(group) || group === "all" ? group : groups[0];
  const unsaved = (g) => items.some((i) => (g === "all" || i.group === g) && i.key in draft);
  const dirty = Object.keys(draft).length > 0;
  const set = (key, value) => setDraft({ ...draft, [key]: value });

  const save = async (values) => {
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/admin/settings", { method: "PUT", body: { values } });
      setDraft({});
      setMsg({ ok: "Saved. Takes effect immediately, no restart needed." });
      res.reload();
    } catch (err) {
      setMsg({ error: err.message });
    } finally {
      setBusy(false);
    }
  };

  const testKey = async () => {
    setTest({ message: "Testing…" });
    try {
      setTest(await api("/api/admin/settings/test-anthropic", { method: "POST" }));
    } catch (err) {
      setTest({ ok: false, message: err.message });
    }
  };

  const testIntervals = async () => {
    setIcuTest({ message: "Testing…" });
    try {
      setIcuTest(await api("/api/admin/settings/test-intervals", { method: "POST" }));
    } catch (err) {
      setIcuTest({ ok: false, message: err.message });
    }
  };

  const testMail = async () => {
    setMailTest({ message: "Sending…" });
    try {
      setMailTest(await api("/api/admin/settings/test-email", { method: "POST", body: {} }));
    } catch (err) {
      setMailTest({ ok: false, message: err.message });
    }
  };

  return (
    <section className="card">
      <h2>
        <KeyRound size={18} /> Settings
      </h2>
      <p className="muted small">
        Values saved here override <code>.env</code> and are stored encrypted. Saved keys are never shown again, only
        their last 4 characters. Clear a value to fall back to <code>.env</code>.
      </p>
      <div className="chips" role="tablist" aria-label="Settings group">
        {[...groups, "all"].map((g) => (
          <button
            key={g}
            type="button"
            role="tab"
            aria-selected={shownGroup === g}
            className={`chip ${shownGroup === g ? "on" : ""}`}
            onClick={() => setGroup(g)}
          >
            {g === "all" ? "All" : g}
            {unsaved(g) && g !== "all" && " •"}
          </button>
        ))}
      </div>
      {groups
        .filter((g) => shownGroup === "all" || g === shownGroup)
        .map((g) => (
        <fieldset key={g} className="settings-group">
          <legend>{g}</legend>
          {items
            .filter((i) => i.group === g)
            .map((i) => (
              <SettingRow
                key={i.key}
                item={i}
                locked={i.super_only && !me.is_super_admin}
                draft={draft[i.key]}
                onChange={(v) => set(i.key, v)}
                onClear={() => save({ [i.key]: "" })}
              />
            ))}
          {g === "AI coach" && (
            <div className="row">
              <button type="button" className="btn" onClick={testKey} disabled={dirty}>
                Test Anthropic key
              </button>
              {test && (
                <span className={`small ${test.ok ? "text-ok" : test.ok === false ? "text-bad" : "muted"}`}>
                  {test.ok ? <CheckCircle2 size={14} /> : test.ok === false ? <XCircle size={14} /> : null} {test.message}
                </span>
              )}
            </div>
          )}
          {g === "Intervals.icu" && (
            <div className="row wrap">
              <button type="button" className="btn" onClick={testIntervals} disabled={dirty}>
                Test Intervals.icu app
              </button>
              {icuTest && (
                <span className={`small ${icuTest.ok ? "text-ok" : icuTest.ok === false ? "text-bad" : "muted"}`}>
                  {icuTest.ok ? <CheckCircle2 size={14} /> : icuTest.ok === false ? <XCircle size={14} /> : null}{" "}
                  {icuTest.message}
                </span>
              )}
            </div>
          )}
          {g === "Email" && (
            <div className="row">
              <button type="button" className="btn" onClick={testMail} disabled={dirty}>
                Send test email to me
              </button>
              {mailTest && (
                <span className={`small ${mailTest.ok ? "text-ok" : mailTest.ok === false ? "text-bad" : "muted"}`}>
                  {mailTest.ok ? <CheckCircle2 size={14} /> : mailTest.ok === false ? <XCircle size={14} /> : null}{" "}
                  {mailTest.message}
                </span>
              )}
            </div>
          )}
          {g === "Strava" && (
            <p className="hint">
              In your Strava API app, set Authorization Callback Domain to{" "}
              <code>{res.data.env_only.strava_callback_domain}</code>.
            </p>
          )}
        </fieldset>
      ))}
      {msg?.ok && <div className="ok">{msg.ok}</div>}
      {msg?.error && <div className="error">{msg.error}</div>}
      <div className="row">
        <button className="btn primary" disabled={!dirty || busy} onClick={() => save(draft)}>
          Save changes
        </button>
        {dirty && (
          <button className="btn" onClick={() => setDraft({})}>
            Discard
          </button>
        )}
      </div>
      <p className="hint">
        Stay in <code>.env</code> on the server: PUBLIC_BASE_URL ({res.data.env_only.PUBLIC_BASE_URL}),
        PROXY_SHARED_SECRET and TOKEN_ENCRYPTION_KEY.
      </p>
    </section>
  );
}

function SettingRow({ item, locked, draft, onChange, onClear }) {
  const status = (
    <span className="muted small">
      {SOURCE[item.source]}
      {item.secret && item.hint ? ` · ${item.hint}` : ""}
    </span>
  );
  let input;
  if (item.choices.length) {
    input = (
      <select value={draft ?? item.value} disabled={locked} onChange={(e) => onChange(e.target.value)}>
        {!item.value && <option value="">–</option>}
        {item.choices.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
    );
  } else {
    input = (
      <input
        type={item.secret ? "password" : "text"}
        autoComplete="off"
        placeholder={item.secret ? (item.is_set ? "Enter a new value to replace it" : "Paste the key") : ""}
        value={draft ?? (item.secret ? "" : item.value)}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <div className="setting-row">
      <label>
        <span>
          {item.label} {status}
        </span>
        {input}
        {item.help && <span className="hint">{item.help}</span>}
        {locked && <span className="hint">Only a super admin can change this.</span>}
      </label>
      {item.source === "web" && !locked && (
        <button type="button" className="link-btn small" onClick={onClear} title="Use the .env value instead">
          Reset to .env
        </button>
      )}
    </div>
  );
}

const PROVIDERS = [
  ["strava", "Strava"],
  ["garmin", "Garmin"],
  ["intervals_icu", "Intervals.icu"],
];
const USER_SORTS = {
  attention: ["Needs attention", (a, b) => b.attention - a.attention || a.display_name.localeCompare(b.display_name)],
  name: ["Name", (a, b) => a.display_name.localeCompare(b.display_name)],
  seen: ["Last seen", (a, b) => (b.last_seen_at || "").localeCompare(a.last_seen_at || "")],
  activities: ["Activities", (a, b) => b.activities.total - a.activities.total],
  storage: ["Storage", (a, b) => b.storage_bytes - a.storage_bytes],
  joined: ["Joined (newest first)", (a, b) => b.created_at.localeCompare(a.created_at)],
};

function Users({ onChange }) {
  const { user: me } = useAuth();
  const users = useApi("/api/admin/users");
  const [open, setOpen] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("attention");
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const update = (u, body) => {
    setError(null);
    api(`/api/admin/users/${u.id}`, { method: "PATCH", body }).then(users.reload, (e) => setError(e.message));
  };
  const needle = q.trim().toLowerCase();
  const rows = (users.data || [])
    .filter((u) => !needle || `${u.display_name} ${u.email}`.toLowerCase().includes(needle))
    .filter((u) => !onlyFlagged || u.flags.length)
    .filter((u) => !onlyMissing || (u.approved && u.is_active && u.missing?.length))
    // People waiting for approval always come first.
    .sort((a, b) => a.approved - b.approved || USER_SORTS[sort][1](a, b));
  return (
    <section className="card">
      <h2>Users</h2>
      <div className="row wrap dash-controls">
        <input type="search" placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="inline">
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            {Object.entries(USER_SORTS).map(([k, [label]]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} /> Only those
          with flags
        </label>
        <label className="check" title="No FTP, LTHR, weight or time zone: TSS, zones, W/kg or days are off">
          <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /> Missing
          training values
        </label>
        <button className="btn small" onClick={users.reload}>
          Refresh
        </button>
      </div>
      {error && <div className="error">{error}</div>}
      {users.error && <div className="error">{users.error.message}</div>}
      {users.data && (
        <div className="table-wrap">
          <table className="admin-users">
            <thead>
              <tr>
                <th>User</th>
                <th>Last seen</th>
                <th>Activities</th>
                <th>Connections</th>
                <th>Plans &amp; sharing</th>
                <th>AI · storage</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <UserRow
                  key={u.id}
                  u={u}
                  isMe={u.id === me.id}
                  canDecide={!u.super_approval || me.is_super_admin}
                  open={open === u.id}
                  toggle={() => setOpen(open === u.id ? null : u.id)}
                  update={update}
                  reload={() => {
                    users.reload();
                    onChange();
                  }}
                />
              ))}
            </tbody>
          </table>
          {!rows.length && <p className="muted small">No users match.</p>}
        </div>
      )}
      <p className="muted small">
        Storage is an estimate (each table's size split by the user's share of its rows). Opening a user's details is
        shown in their "Who looked at my data" log.
      </p>
    </section>
  );
}

// Which Strava API app holds the link; the shared one has a capped number of athlete slots.
const STRAVA_APP = {
  shared: ["shared app", "Uses one of the shared Strava app's athlete slots"],
  own: ["own app", "Linked through the user's own Strava app"],
  old: ["old app", "Linked through an app that is no longer set up; the user must reconnect"],
};

function ConnState({ c }) {
  if (!c) return <span className="muted">–</span>;
  const app = STRAVA_APP[c.app];
  const state =
    c.status === "error" ? (
      <span className="error-text" title={c.last_error || ""}>
        error
      </span>
    ) : (
      <span className="ok-text">{c.last_sync_at ? formatDate(c.last_sync_at) : "connected"}</span>
    );
  return (
    <>
      {state}
      {app && (
        <span className="muted" title={app[1]}>
          {" "}
          · {app[0]}
        </span>
      )}
    </>
  );
}

function UserRow({ u, isMe, canDecide, open, toggle, update, reload }) {
  const decide = (user, action) =>
    api(`/api/admin/users/${user.id}/${action}`, { method: "POST" }).then(
      (r) => {
        if (r.emailed) alert(`${user.email} approved. ${r.emailed}`);
        reload();
      },
      (e) => alert(e.message),
    );
  const a = u.activities;
  const d = u.delivery;
  return (
    <>
      <tr className={u.attention >= 3 ? "attention" : ""}>
        <td>
          <strong>{u.display_name}</strong>
          {isMe && <span className="muted"> (you)</span>} {u.is_admin && <span className="badge">{u.is_super_admin ? "super admin" : "admin"}</span>}{" "}
          {!u.is_active && <span className="badge bad">{u.disabled_by_self ? "paused by user" : "disabled"}</span>}
          {!u.is_active && (u.disabled_reason || u.disabled_at) && (
            <div className="small muted">
              {u.disabled_reason}
              {u.disabled_at ? ` · since ${formatDate(u.disabled_at)}` : ""}
            </div>
          )}
          <div className="small muted">{u.email}</div>
          <div className="small muted">joined {formatDate(u.created_at)}</div>
          {u.flags.length > 0 && (
            <div className="chips tight">
              {u.flags.map((f) => (
                <span key={f} className={`badge ${f === "disabled" || f.startsWith("no sign-in") ? "" : "bad"}`}>
                  {f}
                </span>
              ))}
            </div>
          )}
          {u.approved && u.is_active && u.missing?.length > 0 && (
            <div className="small warn-text" title="Without these, TSS, zones, W/kg or local days are off">
              No {u.missing.join(", ")}
              {u.can_view_data && !isMe && (
                <>
                  {" · "}
                  <Link to={`/athletes/${u.id}`}>set</Link>
                </>
              )}
              {isMe && (
                <>
                  {" · "}
                  <Link to="/profile">set</Link>
                </>
              )}
            </div>
          )}
          {!u.approved && !canDecide ? (
            <div className="small muted">Waiting for a super admin to approve.</div>
          ) : !u.approved ? (
            <span className="row tight">
              <button className="btn primary" onClick={() => decide(u, "approve")}>
                Approve
              </button>
              <button className="btn danger" onClick={() => confirm(`Reject ${u.email}?`) && decide(u, "reject")}>
                Reject
              </button>
            </span>
          ) : (
            <span className="row tight">
              <button className="link-btn small" onClick={toggle}>
                {open ? "Close details" : "Details"}
              </button>
              {!isMe && u.can_view_data && (
                <Link className="small" to={`/athletes/${u.id}`}>
                  View data
                </Link>
              )}
              {(isMe || u.can_view_data) && (
                <Link className="small" to={`/diagnostics/${isMe ? "me" : u.id}`}>
                  Data health
                </Link>
              )}
            </span>
          )}
        </td>
        <td className="small">
          {u.last_seen_at ? dateTime(u.last_seen_at) : <span className="muted">never</span>}
          {u.failed_sign_ins_7d > 0 && (
            <div className="error-text">{u.failed_sign_ins_7d} failed sign-ins (7 days)</div>
          )}
        </td>
        <td className="small">
          <strong>{a.total}</strong>
          {a.total > 0 && (
            <>
              <div className="muted">
                {Object.entries(a.by_source)
                  .map(([k, n]) => `${PROVIDERS.find((p) => p[0] === k)?.[1] || k} ${n}`)
                  .join(" · ")}
              </div>
              <div className="muted">latest {formatDate(a.last)}</div>
            </>
          )}
          <div className="muted">{u.wellness_days} wellness days</div>
        </td>
        <td className="small">
          <table className="mini">
            <tbody>
              {PROVIDERS.map(([k, label]) => (
                <tr key={k}>
                  <td className="muted">{label}</td>
                  <td>
                    <ConnState c={u.connections[k]} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {(d.failed > 0 || d.blocked > 0 || d.queued > 0) && (
            <div className={d.failed || d.blocked ? "error-text" : "muted"}>
              Workouts: {[d.queued && `${d.queued} queued`, d.failed && `${d.failed} failed`, d.blocked && `${d.blocked} blocked`]
                .filter(Boolean)
                .join(", ")}
            </div>
          )}
        </td>
        <td className="small">
          <div>
            {u.plans} plans · {u.races} races · {u.scheduled_workouts} workouts
          </div>
          <div className="muted">
            {u.coaches} {u.coaches === 1 ? "coach" : "coaches"} · {u.athletes} {u.athletes === 1 ? "athlete" : "athletes"}
          </div>
        </td>
        <td className="small">
          <div>
            {u.ai_disabled ? (
              <span className="badge bad">AI off</span>
            ) : (
              <>
                {u.ai_month.calls}
                {u.ai_limit ? ` / ${u.ai_limit}` : ""} AI calls
              </>
            )}
            {u.ai_month.tokens ? ` · ${Math.round(u.ai_month.tokens / 1000)}k tokens` : ""}
          </div>
          {u.ai_month.for_others > 0 && (
            <div className="muted">{u.ai_month.for_others} for athletes they coach</div>
          )}
          <div className="muted">≈ {bytes(u.storage_bytes)}</div>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6} className="manage-cell">
            <UserDetail u={u} isMe={isMe} update={update} reload={reload} />
          </td>
        </tr>
      )}
    </>
  );
}

function UserDetail({ u, isMe, update, reload }) {
  const { user: me } = useAuth();
  const d = useApi(`/api/admin/users/${u.id}/detail`);
  const [msg, setMsg] = useState(null);
  const syncNow = (provider, force = false) => {
    setMsg(null);
    api(`/api/admin/users/${u.id}/sync/${provider}${force ? "?force=true" : ""}`, { method: "POST" }).then(
      (r) => {
        setMsg({ ok: `Synced: ${r.fetched} new item${r.fetched === 1 ? "" : "s"}.` });
        reload();
      },
      // Blocked by the 5-minute limit: offer the admin override.
      (e) => setMsg({ error: e.message, retry: e.status === 429 ? provider : null }),
    );
  };
  const linked = PROVIDERS.filter(([k]) => u.connections[k]);
  const [busy, setBusy] = useState(false);
  // For the "Import older data" controls: run an admin call, then show the new state.
  const run = async (fn) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      reload();
    } catch (e) {
      setMsg({ error: e.message });
    } finally {
      setBusy(false);
    }
  };
  // Admin override: every connected source, one after another, ignoring the 5-minute limit.
  const syncAll = async () => {
    setMsg({ ok: "Syncing…" });
    const done = [];
    const failed = [];
    for (const [k, label] of linked) {
      try {
        const r = await api(`/api/admin/users/${u.id}/sync/${k}?force=true`, { method: "POST" });
        done.push(`${label} ${r.fetched}`);
      } catch (e) {
        failed.push(`${label}: ${e.message}`);
      }
    }
    setMsg({
      ok: done.length ? `Synced (new items): ${done.join(" · ")}.` : null,
      error: failed.length ? failed.join(" ") : null,
    });
    reload();
  };
  return (
    <div className="manage">
      <div className="user-detail">
        <div>
          <h3>Connections</h3>
          {linked.length > 0 && (
            <button className="btn small" onClick={syncAll} title="Ignores the 5-minute limit">
              Sync all connections
            </button>
          )}
          <table className="mini">
            <tbody>
              {PROVIDERS.map(([k, label]) => {
                const c = u.connections[k];
                return (
                  <tr key={k}>
                    <td>{label}</td>
                    <td>
                      {c ? (
                        <>
                          <span className={c.status === "error" ? "error-text" : "ok-text"}>{c.status}</span>
                          <span className="muted"> · last sync {c.last_sync_at ? dateTime(c.last_sync_at) : "never"}</span>
                          {c.last_error && <div className="error-text">{c.last_error}</div>}
                        </>
                      ) : (
                        <span className="muted">not connected</span>
                      )}
                    </td>
                    <td>
                      {c && (
                        <button className="btn small" onClick={() => syncNow(k)}>
                          Sync now
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {msg?.ok && <div className="ok small">{msg.ok}</div>}
          {msg?.error && (
            <div className="error small">
              {msg.error}
              {msg.retry && (
                <>
                  {" "}
                  <button className="btn small" onClick={() => syncNow(msg.retry, true)}>
                    Sync anyway
                  </button>
                </>
              )}
            </div>
          )}
          <h3>Duplicates</h3>
          <button
            className="btn small"
            disabled={busy}
            onClick={() =>
              confirm(
                `Remove duplicate activities for ${u.display_name}? The extra copies are deleted; ` +
                  "they can undo it under Deleted activities.",
              ) &&
              run(async () => {
                const r = await api(`/api/admin/users/${u.id}/remove-duplicates`, { method: "POST" });
                setMsg({ ok: r.removed ? `Removed ${r.removed} duplicate${r.removed === 1 ? "" : "s"}.` : "No duplicates found." });
              })
            }
          >
            Remove duplicates
          </button>
          {linked
            .filter(([k]) => k !== "intervals_icu")
            .map(([k, label]) => (
              <div key={k}>
                <h3>{label}: older data</h3>
                <Backfill
                  conn={u.connections[k]}
                  provider={k}
                  run={run}
                  busy={busy}
                  urls={{
                    start: `/api/admin/users/${u.id}/backfill/${k}`,
                    cancel: `/api/admin/users/${u.id}/backfill/${k}`,
                    refresh: `/api/admin/users/${u.id}/refresh/${k}`,
                  }}
                />
              </div>
            ))}
          {d.data && (
            <>
              <h3>Activities by sport</h3>
              <p className="small">
                {d.data.sports.length ? d.data.sports.map((s) => `${s.sport} ${s.count}`).join(" · ") : "None yet."}
                {u.activities.first && (
                  <span className="muted">
                    {" "}
                    ({formatDate(u.activities.first)} to {formatDate(u.activities.last)})
                  </span>
                )}
              </p>
              <h3>Sharing</h3>
              <p className="small">
                Coaches: {d.data.coaches.map((g) => g.name).join(", ") || "none"}
                <br />
                Athletes: {d.data.athletes.map((g) => g.name).join(", ") || "none"}
              </p>
            </>
          )}
        </div>
        {d.error && <div className="error small">{d.error.message}</div>}
        {d.data && (
          <div>
            <h3>Recent sign-ins</h3>
            <ul className="plain small">
              {d.data.sign_ins.map((e) => (
                <li key={e.id} className={e.failed ? "error-text" : ""}>
                  {dateTime(e.at)} · {e.label}
                  {e.ip && <span className="muted"> · {e.ip}</span>}
                </li>
              ))}
              {!d.data.sign_ins.length && <li className="muted">None logged.</li>}
            </ul>
            <h3>Recent workout deliveries</h3>
            <ul className="plain small">
              {d.data.deliveries.map((r, i) => (
                <li key={i} className={["failed", "blocked"].includes(r.outcome) ? "error-text" : ""}>
                  {dateTime(r.at)} · {r.workout || "workout"} → {r.provider}: {r.outcome}
                  {r.message && <span className="muted"> · {r.message}</span>}
                </li>
              ))}
              {!d.data.deliveries.length && <li className="muted">None.</li>}
            </ul>
          </div>
        )}
      </div>
      {me.is_super_admin && <Identity u={u} reload={reload} />}
      {d.data && <AiUse u={u} ai={d.data.ai} update={update} />}
      {!isMe && u.is_super_admin && !me.is_super_admin && (
        <p className="muted small">This is a super admin: only another super admin can change their account.</p>
      )}
      {!isMe && (!u.is_super_admin || me.is_super_admin) && (
        <>
          <div className="row wrap">
            <label className="check" title={u.is_super_admin ? "Remove super admin first" : ""}>
              <input
                type="checkbox"
                checked={u.is_admin}
                disabled={u.is_super_admin}
                onChange={(e) => update(u, { is_admin: e.target.checked })}
              />{" "}
              Admin
            </label>
            {me.is_super_admin && (
              <label className="check" title="Super admins approve sign-ups when that setting is on">
                <input
                  type="checkbox"
                  checked={u.is_super_admin}
                  onChange={(e) =>
                    (!e.target.checked || confirm(`Make ${u.display_name} a super admin?`)) &&
                    update(u, { is_super_admin: e.target.checked })
                  }
                />{" "}
                Super admin
              </label>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={u.is_active}
                onChange={(e) =>
                {
                  if (e.target.checked) return update(u, { is_active: true });
                  const reason = prompt(
                    `Disable ${u.display_name}? They are signed out at once and nothing runs for the account.\n\nReason (optional, only admins see it):`,
                    "",
                  );
                  if (reason !== null) update(u, { is_active: false, disabled_reason: reason });
                }
                }
              />{" "}
              Active (can sign in)
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={!u.emails_disabled}
                onChange={(e) =>
                  (e.target.checked || confirm(`Stop all emails to ${u.display_name}? Password reset links still go out.`)) &&
                  update(u, { emails_disabled: !e.target.checked })
                }
              />{" "}
              Emails to this user
              <span className="hint">Off: no sharing, comment, plan or AI note emails. Password resets and approval still sent.</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={u.inactivity_emails}
                disabled={u.emails_disabled}
                onChange={(e) => update(u, { inactivity_emails: e.target.checked })}
              />{" "}
              "We haven't seen you" email
              <span className="hint">
                When they're away longer than Settings → Email says (and that's on).
                {!u.notify_inactivity && " They switched it off in their Profile."}
                {u.inactivity_emailed_at ? ` Last sent ${dateTime(u.inactivity_emailed_at)}.` : " Never sent."}
              </span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={u.keep_account}
                onChange={(e) => update(u, { keep_account: e.target.checked })}
              />{" "}
              Never delete for not being used
              <span className="hint">
                {u.deletion
                  ? `Deleted on ${formatDate(u.deletion.delete_on)} unless they sign in before.` +
                    (u.deletion.warned_at ? ` Warned ${dateTime(u.deletion.warned_at)}` : " Not warned yet") +
                    (u.deletion.final_warned_at ? `, final warning ${dateTime(u.deletion.final_warned_at)}.` : ".")
                  : u.keep_account
                    ? "Kept, however long it's unused."
                    : "Unused accounts are deleted after warnings when Settings → Accounts → Delete unused accounts is on (never admins)."}
              </span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={!u.plan_approval_off}
                onChange={(e) => update(u, { plan_approval_off: !e.target.checked })}
              />{" "}
              Their AI plans need a coach's approval
              <span className="hint">Only matters when they have a coach. Off: their plans and re-plans apply at once.</span>
            </label>
          </div>
          <ManageUser u={u} reload={reload} />
        </>
      )}
    </div>
  );
}

const AI_KINDS = { plan: "Plans", replan: "Re-plans", day: "One-day re-plans", readiness: "Readiness notes", weekly: "Weekly reviews", chat: "Chat", target: "Race target CTL", debrief: "Race debriefs" };

// This month's AI use for one user, and the admin's switch and limit for it.
function AiUse({ u, ai, update }) {
  const [limit, setLimit] = useState(u.ai_monthly_limit ?? "");
  const k = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : n);
  const rows = (obj, label) =>
    Object.entries(obj).map(([key, b]) => (
      <tr key={key}>
        <td>{label(key)}</td>
        <td className="num">
          {b.calls}
          {b.failed ? <span className="error-text"> ({b.failed} failed)</span> : null}
        </td>
        <td className="num">{k(b.input)}</td>
        <td className="num">{k(b.cache_read)}</td>
        <td className="num">{k(b.output)}</td>
      </tr>
    ));
  const head = (first) => (
    <thead>
      <tr>
        <th>{first}</th>
        <th className="num">Calls</th>
        <th className="num">Input</th>
        <th className="num">From cache</th>
        <th className="num">Output</th>
      </tr>
    </thead>
  );
  const empty = !Object.keys(ai.by_kind).length;
  return (
    <div className="ai-use">
      <h3>AI coach this month</h3>
      {empty ? (
        <p className="small muted">No AI calls this month.</p>
      ) : (
        <div className="user-detail">
          <table className="small">
            {head("What for")}
            <tbody>{rows(ai.by_kind, (key) => AI_KINDS[key] || "Earlier calls (type not recorded)")}</tbody>
          </table>
          <table className="small">
            {head("Whose data")}
            <tbody>{rows(ai.by_athlete, (key) => (key === "themselves" ? "Their own" : key))}</tbody>
          </table>
        </div>
      )}
      {ai.recent?.length > 0 && (
        <details>
          <summary className="small">Latest {ai.recent.length} calls</summary>
          <table className="small">
            <thead>
              <tr>
                <th>When</th>
                <th>What for</th>
                <th>Whose data</th>
                <th>Result</th>
                <th className="num">Tokens</th>
              </tr>
            </thead>
            <tbody>
              {ai.recent.map((r, i) => (
                <tr key={i}>
                  <td>{dateTime(r.at)}</td>
                  <td>
                    {AI_KINDS[r.kind] || "Unknown"}
                    {r.guessed && <span className="muted" title="Matched by time to what they created"> (likely)</span>}
                  </td>
                  <td>{r.whose === "themselves" ? "Their own" : r.whose}</td>
                  <td className={["ok", "end_turn", "tool_use"].includes(r.status) ? "" : "error-text"}>{r.status}</td>
                  <td className="num">{k(r.tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {!empty && (
        <p className="small muted">
          Rough cost: ${ai.cost_usd.toFixed(2)}
          {ai.cost_complete ? "" : " (some calls used a model without a price here)"}. Calls count against the person
          who asked, also when it's for an athlete they coach. Cached input costs about a tenth.
        </p>
      )}
      <div className="row wrap">
        <label className="check">
          <input
            type="checkbox"
            checked={!u.ai_disabled}
            onChange={(e) =>
              (e.target.checked || confirm(`Turn the AI coach off for ${u.display_name}? Their AI requests stop at once.`)) &&
              update(u, { ai_disabled: !e.target.checked })
            }
          />{" "}
          AI coach on
        </label>
        <form
          className="row tight"
          onSubmit={(e) => {
            e.preventDefault();
            update(u, { ai_monthly_limit: limit === "" ? null : Number(limit) });
          }}
        >
          <label className="inline small">
            Monthly limit
            <input
              type="number"
              min={0}
              max={100000}
              style={{ width: "7rem" }}
              placeholder="site's limit"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
          </label>
          <button className="btn small">Save</button>
        </form>
        <span className="small muted">
          Now: {u.ai_limit ? `${u.ai_limit} calls` : "no limit"}
          {u.ai_monthly_limit == null ? " (the site's)" : " (set for this user)"}. Empty: the site's limit; 0: no limit.
        </span>
      </div>
    </div>
  );
}

// Super admins fix a user's name (first name and surname) and sign-in email.
function Identity({ u, reload }) {
  const [name, setName] = useState(u.display_name);
  const [email, setEmail] = useState(u.email);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const changed = name.trim() !== u.display_name || email.trim().toLowerCase() !== u.email;
  const save = async (e) => {
    e.preventDefault();
    const body = {};
    if (name.trim() !== u.display_name) body.display_name = name;
    if (email.trim().toLowerCase() !== u.email) {
      if (!confirm(`Change the sign-in email from ${u.email} to ${email.trim().toLowerCase()}? They sign in with the new one from now on.`))
        return;
      body.email = email.trim();
    }
    setBusy(true);
    setMsg(null);
    try {
      const r = await api(`/api/admin/users/${u.id}/identity`, { method: "PATCH", body });
      setName(r.display_name);
      setEmail(r.email);
      setMsg({ ok: `Saved.${r.emailed ? ` ${r.emailed}` : ""}` });
      reload();
    } catch (err) {
      setMsg({ error: err.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="identity" onSubmit={save}>
      <h4>Name and email</h4>
      <div className="row wrap tight">
        <label className="inline">
          Name and surname <input value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="inline">
          Sign-in email <input type="email" value={email} required onChange={(e) => setEmail(e.target.value)} />
        </label>
        <button className="btn" disabled={!changed || busy}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
      <p className="muted small">
        Super admins only. A new email is used to sign in from now on (the password stays); the old and the new
        address are both told. It's logged under Sign-ins.
      </p>
      {msg?.ok && <div className="ok small">{msg.ok}</div>}
      {msg?.error && <div className="error small">{msg.error}</div>}
    </form>
  );
}

function ManageUser({ u, reload }) {
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState(null);
  const [link, setLink] = useState(null);
  const [confirmEmail, setConfirmEmail] = useState("");
  const done = (ok) => setMsg({ ok });
  const fail = (err) => setMsg({ error: err.message });

  const setPw = (e) => {
    e.preventDefault();
    api(`/api/admin/users/${u.id}/password`, { method: "POST", body: { new_password: password } }).then(() => {
      setPassword("");
      done(`Password set. ${u.display_name} has been signed out everywhere; give them the new password.`);
    }, fail);
  };
  const makeLink = () =>
    api(`/api/admin/users/${u.id}/reset-link`, { method: "POST" }).then((r) => {
      setLink(r.link);
      done(`Reset link created (valid 24 hours, works once). ${r.emailed}`);
    }, fail);
  // What deleting removes, shown once the email is typed (GET delete-preview).
  const [preview, setPreview] = useState(null);
  const typed = confirmEmail.trim().toLowerCase() === u.email;
  useEffect(() => {
    if (!typed) return setPreview(null);
    api(`/api/admin/users/${u.id}/delete-preview`).then(setPreview, fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, u.id]);
  const remove = (e) => {
    e.preventDefault();
    if (!confirm(`Delete ${u.display_name} and all their data? This cannot be undone.`)) return;
    api(`/api/admin/users/${u.id}`, { method: "DELETE", body: { confirm_email: confirmEmail } }).then((r) => {
      const n = Object.values(r.deleted || {}).reduce((a, b) => a + b, 0);
      alert(
        `${u.display_name} is deleted: ${n} rows of their data removed.` +
          (r.revoked?.length ? `\n${r.revoked.join("\n")}` : "") +
          `\n${r.emailed}`,
      );
      reload();
    }, fail);
  };

  return (
    <div className="manage">
      <form className="row" onSubmit={setPw}>
        <input
          type="password"
          autoComplete="new-password"
          minLength={12}
          placeholder="New password (12+ characters)"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <button className="btn">Set password</button>
        <button type="button" className="btn" onClick={makeLink}>
          Create reset link
        </button>
      </form>
      {link && (
        <div className="row">
          <input readOnly value={link} onFocus={(e) => e.target.select()} />
          <button type="button" className="btn" onClick={() => navigator.clipboard?.writeText(link)}>
            Copy
          </button>
        </div>
      )}
      <form className="row" onSubmit={remove}>
        <input
          placeholder={`Type ${u.email} to delete`}
          value={confirmEmail}
          onChange={(e) => setConfirmEmail(e.target.value)}
          autoComplete="off"
        />
        <button className="btn danger" disabled={!typed}>
          Delete user and all data
        </button>
      </form>
      {preview && (
        <div className="delete-preview small">
          <strong>This deletes:</strong>{" "}
          {Object.entries(preview.deleted)
            .map(([k, n]) => `${k} ${n}`)
            .join(" · ") || "only the account"}
          {preview.linked_apps.length > 0 && (
            <div>
              CoachQuest's access is revoked at {preview.linked_apps.join(", ")}; upcoming workouts it sent to
              Intervals.icu are removed there.
            </div>
          )}
          {Object.keys(preview.kept_unsigned).length > 0 && (
            <div className="muted">
              Stays for others, without their name:{" "}
              {Object.entries(preview.kept_unsigned)
                .map(([k, n]) => `${k} ${n}`)
                .join(" · ")}
            </div>
          )}
          <div className="muted">
            They're emailed that their account is gone. The sign-in log keeps their email until it's cleared
            (security), and backups until they rotate out (14 days).
          </div>
        </div>
      )}
      {msg?.ok && <div className="ok small">{msg.ok}</div>}
      {msg?.error && <div className="error small">{msg.error}</div>}
    </div>
  );
}

function bytes(n) {
  if (n == null) return "–";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

// Super admins: disk running out, the database growing fast, or no recent backup (storage_watch.py).
function StorageWarnings({ go, rev }) {
  const w = useApi(`/api/admin/storage/warnings?rev=${rev}`);
  const list = w.data?.warnings || [];
  if (!list.length) return null;
  return (
    <div className="storage-warnings" role="alert">
      <AlertTriangle size={18} />
      <div>
        {list.map((x) => (
          <p key={x.code} className="small">
            {x.text}
          </p>
        ))}
        <button type="button" className="link-btn small" onClick={go}>
          Storage →
        </button>
      </div>
    </div>
  );
}

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const chartTip = { background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 8 };

function Storage({ rev }) {
  const s = useApi(`/api/admin/storage?rev=${rev}`);
  if (s.error) return <div className="error">{s.error.message}</div>;
  if (!s.data) return null;
  const { disk, backup, history, warnings, warn_free_gb: warnGb } = s.data;
  const points = history.map((h) => ({
    day: formatDate(h.day, { year: false }),
    db: Math.round((h.database_bytes / MB) * 10) / 10,
    free: Math.round((h.disk_free / GB) * 10) / 10,
  }));
  const first = history[0];
  const grew = first && history.length > 1 ? s.data.database_bytes - first.database_bytes : null;
  return (
    <section className="card">
      <h2>Storage</h2>
      {warnings.map((w) => (
        <p key={w.code} className="small warn-text">
          ⚠ {w.text}
        </p>
      ))}
      <div className="stats">
        <Stat label="Database" value={bytes(s.data.database_bytes)} />
        <Stat label="Disk free" value={bytes(disk.free)} />
        <Stat label="Disk used" value={`${Math.round((disk.used / disk.total) * 100)}%`} />
        <Stat
          label="Last backup"
          value={backup ? (backup.ok ? dateTime(backup.at) : "failed") : "none seen"}
        />
      </div>
      <p className="small muted">
        {backup
          ? backup.ok
            ? `Last backup ${backup.file}${backup.size != null ? ` (${bytes(backup.size)})` : ""}, made ${dateTime(backup.at)}. `
            : `The last backup failed on ${dateTime(backup.at)}: ${backup.error}. `
          : "No backup seen yet: on the server run bash menu.sh, option 7 (now) or 10 (every night). "}
        Super admins get a banner here and an email when free disk is below {warnGb} GB (Settings → Storage), the
        database grows fast, or the last backup is over two days old.
      </p>
      <h3>Growth {grew != null && <span className="muted small">({grew >= 0 ? "+" : "−"}
              {bytes(Math.abs(grew))} since {formatDate(first.day)})</span>}</h3>
      {points.length < 2 ? (
        <p className="small muted">One reading a day: the chart fills in from tomorrow.</p>
      ) : (
        <div className="storage-charts">
          <div>
            <p className="small muted">Database (MB)</p>
            <ResponsiveContainer width="100%" height={160}>
              <LineChart data={points} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="var(--grid)" vertical={false} />
                <XAxis dataKey="day" stroke="var(--muted)" fontSize={11} tickLine={false} minTickGap={24} />
                <YAxis stroke="var(--muted)" fontSize={11} width={44} domain={["auto", "auto"]} />
                <Tooltip contentStyle={chartTip} formatter={(v) => [`${v} MB`, "Database"]} />
                <Line dataKey="db" stroke="var(--c1)" strokeWidth={2} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div>
            <p className="small muted">Free disk (GB)</p>
            <ResponsiveContainer width="100%" height={160}>
              <LineChart data={points} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="var(--grid)" vertical={false} />
                <XAxis dataKey="day" stroke="var(--muted)" fontSize={11} tickLine={false} minTickGap={24} />
                <YAxis stroke="var(--muted)" fontSize={11} width={44} domain={[0, "auto"]} />
                <Tooltip contentStyle={chartTip} formatter={(v) => [`${v} GB`, "Free disk"]} />
                <ReferenceLine y={warnGb} stroke="var(--danger)" strokeDasharray="4 4" />
                <Line dataKey="free" stroke="var(--c3)" strokeWidth={2} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
      <div className="table-wrap">
        <table>
          <tbody>
            {Object.entries(s.data.tables).map(([name, count]) => (
              <tr key={name}>
                <td>{name}</td>
                <td className="num">{count.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">
        Files: {Object.entries(s.data.files).map(([f, n]) => `${f} ${bytes(n)}`).join(" · ")} · in {disk.path}
      </p>
    </section>
  );
}

function AiUsage({ rev }) {
  const u = useApi(`/api/admin/ai-usage?rev=${rev}`);
  if (!u.data) return null;
  return (
    <section className="card">
      <h2>AI use this month</h2>
      <p className="muted small">
        Limit: {u.data.limit ? `${u.data.limit} requests per user` : "none"} (change it under Settings → AI coach).
      </p>
      {u.data.users.length === 0 ? (
        <p className="muted">No AI requests yet this month.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th className="num">Requests</th>
                <th className="num">Tokens in</th>
                <th className="num">Tokens out</th>
              </tr>
            </thead>
            <tbody>
              {u.data.users.map((r) => (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td className="num">
                    {r.calls}
                    {u.data.limit ? ` / ${u.data.limit}` : ""}
                  </td>
                  <td className="num">{r.input_tokens.toLocaleString()}</td>
                  <td className="num">{r.output_tokens.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// The shared Zwift / MyWhoosh catalog that plans' indoor days are matched against.
function PlatformWorkouts() {
  const res = useApi("/api/admin/platform-workouts");
  const [platform, setPlatform] = useState("zwift");
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  // Upload or import, then say what happened (and which files couldn't be read).
  const run = async (fn) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      const more =
        r.error_count > r.errors.length ? ` (first ${r.errors.length} of ${r.error_count} problems shown)` : "";
      setMsg({
        ok: `${r.added} added, ${r.updated} replaced.${more}`,
        errors: r.errors,
      });
      res.reload();
      return true;
    } catch (err) {
      setMsg({ error: err.message });
    } finally {
      setBusy(false);
    }
  };
  const upload = (e) => {
    const picked = [...e.target.files];
    e.target.value = "";
    if (!picked.length) return;
    run(async () => {
      // .zwo files go as text; .zip files as base64.
      const files = await Promise.all(
        picked.map(async (f) =>
          f.name.toLowerCase().endsWith(".zip")
            ? {
                name: f.name,
                content: toBase64(await f.arrayBuffer()),
                base64: true,
              }
            : { name: f.name, content: await f.text() },
        ),
      );
      return api("/api/admin/platform-workouts", {
        method: "POST",
        body: { platform, files },
      });
    });
  };
  const importLink = async (e) => {
    e.preventDefault();
    const ok = await run(() =>
      api("/api/admin/platform-workouts/import-url", {
        method: "POST",
        body: { platform, url: link.trim() },
      }),
    );
    if (ok) setLink("");
  };
  const d = res.data;
  const workouts = d?.workouts || [];
  const counts = Object.entries(d?.platforms || {})
    .map(([k, label]) => [label, workouts.filter((w) => w.platform === k).length])
    .filter(([, n]) => n);
  return (
    <section className="card">
      <h2>Platform workouts</h2>
      <p className="muted small">
        {workouts.length.toLocaleString()} workouts
        {counts.length > 0 && ` (${counts.map(([label, n]) => `${label} ${n.toLocaleString()}`).join(" · ")})`} that
        indoor plan days are matched against. Athletes see only the name and open it on their platform.
      </p>
      {d && !d.enabled && (
        <div className="error small">
          Matching is switched off (Settings → Workouts). The catalog is kept; athletes don't see matches.
        </div>
      )}
      <details className="catalog-add" open={d && !workouts.length}>
        <summary>Add workouts</summary>
        <p className="muted small">
          Upload .zwo files or a .zip full of them (Zwift's own ZIP of its legacy workouts works), or paste a link to
          one; MyWhoosh workouts download as .zwo too. A workout with the same name is replaced. Matching shows for
          athletes who ticked Zwift or MyWhoosh under Connections.
        </p>
        <div className="row wrap">
          <label className="inline">
            Platform
            <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
              {Object.entries(d?.platforms || { zwift: "Zwift", mywhoosh: "MyWhoosh" }).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="btn">
            {busy ? "Working…" : "Upload .zwo or .zip files"}
            <input type="file" accept=".zwo,.zip" multiple hidden disabled={busy} onChange={upload} />
          </label>
        </div>
        <form className="row wrap" onSubmit={importLink}>
          <input
            type="url"
            className="grow"
            placeholder="…or paste a link to a .zwo or .zip file"
            value={link}
            onChange={(e) => setLink(e.target.value)}
          />
          <button className="btn" disabled={busy || !link.trim()}>
            Import from link
          </button>
          <button
            type="button"
            className="link-btn small"
            title="Zwift's ZIP of its legacy workouts, posted on Zwift's forum (Workout Refresh, October 2023)"
            onClick={() => {
              setPlatform("zwift");
              setLink(ZWIFT_LEGACY_ZIP);
            }}
          >
            Use Zwift's official workouts ZIP
          </button>
        </form>
      </details>
      {msg?.ok && <div className="ok small">{msg.ok}</div>}
      {msg?.errors?.length > 0 && (
        <ul className="error small">
          {msg.errors.map((e) => (
            <li key={e.file}>
              {e.file}: {e.error}
            </li>
          ))}
        </ul>
      )}
      {msg?.error && <div className="error">{msg.error}</div>}
      {res.error && <div className="error">{res.error.message}</div>}
      {d && <CatalogBrowser d={d} reload={res.reload} setMsg={setMsg} />}
    </section>
  );
}

const LENGTHS = {
  all: ["Any length", () => true],
  short: ["Under 45 min", (s) => s < 2700],
  mid: ["45–75 min", (s) => s >= 2700 && s <= 4500],
  long: ["Over 75 min", (s) => s > 4500],
};

// A collection's series: "2018 PRL100 Prep • Week 3" is in "2018 PRL100 Prep"; other names are their own.
const SERIES_PART = /^(.*?)[\s•·:|–—-]*\b(?:week|wk|day|part|stage|phase|block)\s*\d+\b.*$/i;
function seriesOf(collection) {
  const m = collection.match(SERIES_PART);
  return m && m[1].trim() ? m[1].trim() : collection;
}
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }); // Week 2 before 10
const SERIES_PAGE = 20;

// The catalog by series and collection (Zwift's plans, e.g. "Gravel Grinder"): closed until browsed or
// searched, 20 series at a time, with search and bulk delete.
function CatalogBrowser({ d, reload, setMsg }) {
  const [browsing, setBrowsing] = useState(false);
  const [limit, setLimit] = useState(SERIES_PAGE);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState("all");
  const [length, setLength] = useState("all");
  const [open, setOpen] = useState(() => new Set());
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const needle = q.trim().toLowerCase();
  const shown = useMemo(
    () =>
      d.workouts.filter(
        (w) =>
          (only === "all" || w.platform === only) &&
          LENGTHS[length][1](w.duration_s) &&
          (!needle || `${w.name} ${w.collection} ${w.description || ""}`.toLowerCase().includes(needle)),
      ),
    [d.workouts, only, length, needle],
  );
  const groups = useMemo(() => {
    const by = new Map();
    for (const w of shown) {
      const key = `${w.platform}|${w.collection || ""}`;
      if (!by.has(key))
        by.set(key, {
          key,
          platform: w.platform,
          name: w.collection || "No collection",
          items: [],
        });
      by.get(key).items.push(w);
    }
    const sorted = [...by.values()].sort((a, b) => a.platform.localeCompare(b.platform) || byName(a.name, b.name));
    // Then the collections of a series together ("2018 PRL100 Prep" with its weeks).
    const series = new Map();
    for (const g of sorted) {
      const key = `${g.platform}|${seriesOf(g.name)}`;
      if (!series.has(key)) series.set(key, { key, platform: g.platform, name: seriesOf(g.name), groups: [] });
      series.get(key).groups.push(g);
    }
    return [...series.values()];
  }, [shown]);
  const showing = browsing || !!needle;
  // While searching, every group with a hit is open; otherwise the ones the admin opened.
  const isOpen = (g) => (needle ? true : open.has(g.key));
  const toggleOpen = (g) =>
    setOpen((s) => {
      const n = new Set(s);
      n.has(g.key) ? n.delete(g.key) : n.add(g.key);
      return n;
    });
  const setMany = (ids, on) =>
    setPicked((s) => {
      const n = new Set(s);
      ids.forEach((id) => (on ? n.add(id) : n.delete(id)));
      return n;
    });
  const remove = async (ids, what) => {
    if (!confirm(`Remove ${what} from the catalog? Plan days already swapped to them keep their workout.`)) return;
    setBusy(true);
    try {
      const r = await api("/api/admin/platform-workouts/delete", {
        method: "POST",
        body: { ids },
      });
      setMsg({
        ok: `Removed ${r.deleted} workout${r.deleted === 1 ? "" : "s"}.`,
      });
      setMany(ids, false);
      reload();
    } catch (err) {
      setMsg({ error: err.message });
    } finally {
      setBusy(false);
    }
  };
  const shownIds = shown.map((w) => w.id);
  const allShownPicked = shownIds.length > 0 && shownIds.every((id) => picked.has(id));
  const pickedIds = [...picked];
  return (
    <>
      <div className="row wrap dash-controls">
        <input
          type="search"
          placeholder="Search name, collection or description"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select value={only} onChange={(e) => setOnly(e.target.value)}>
          <option value="all">All platforms</option>
          {Object.entries(d.platforms).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <select value={length} onChange={(e) => setLength(e.target.value)}>
          {Object.entries(LENGTHS).map(([k, [label]]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        {showing ? (
          <>
            <button
              className="link-btn small"
              onClick={() => setOpen(new Set(groups.flatMap((sr) => [sr.key, ...sr.groups.map((g) => g.key)])))}
            >
              Expand all
            </button>
            <button className="link-btn small" onClick={() => setOpen(new Set())}>
              Collapse all
            </button>
            {browsing && (
              <button
                className="link-btn small"
                onClick={() => {
                  setBrowsing(false);
                  setOpen(new Set());
                  setLimit(SERIES_PAGE);
                }}
              >
                Hide catalog
              </button>
            )}
          </>
        ) : (
          <button className="btn small" onClick={() => setBrowsing(true)}>
            Browse {shown.length.toLocaleString()} workouts in {groups.length.toLocaleString()} series
          </button>
        )}
      </div>
      {showing && (
        <div className="row wrap delete-bar">
          <label className="check small">
            <input type="checkbox" checked={allShownPicked} onChange={(e) => setMany(shownIds, e.target.checked)} />
            Select all {shown.length.toLocaleString()} shown
          </label>
          <button
            className="btn small danger"
            disabled={busy || !pickedIds.length}
            onClick={() => remove(pickedIds, `${pickedIds.length} selected workout${pickedIds.length === 1 ? "" : "s"}`)}
          >
            Delete selected{pickedIds.length ? ` (${pickedIds.length})` : ""}
          </button>
          {pickedIds.length > 0 && (
            <button className="link-btn small" onClick={() => setPicked(new Set())}>
              Clear selection
            </button>
          )}
        </div>
      )}
      {showing && (
        <div className="catalog-groups">
          {groups.slice(0, limit).map((sr) => {
            if (sr.groups.length === 1) return collection(sr.groups[0]);
            const ids = sr.groups.flatMap((g) => g.items.map((w) => w.id));
            const all = ids.every((id) => picked.has(id));
            const some = !all && ids.some((id) => picked.has(id));
            return (
              <div key={sr.key} className="catalog-group">
                <div className="catalog-group-head">
                  <input
                    type="checkbox"
                    checked={all}
                    ref={(el) => el && (el.indeterminate = some)}
                    onChange={(e) => setMany(ids, e.target.checked)}
                    title="Select this series"
                  />
                  <button className="link-btn" onClick={() => toggleOpen(sr)} aria-expanded={isOpen(sr)}>
                    {isOpen(sr) ? "▾" : "▸"} <strong>{sr.name}</strong>
                  </button>
                  <span className="muted small">
                    {d.platforms[sr.platform]} · {sr.groups.length} collections · {ids.length} workouts
                  </span>
                  <button
                    className="link-btn small danger-text"
                    disabled={busy}
                    onClick={() => remove(ids, `the ${ids.length} workouts in the "${sr.name}" series`)}
                  >
                    Delete series
                  </button>
                </div>
                {isOpen(sr) && <div className="catalog-series">{sr.groups.map(collection)}</div>}
              </div>
            );
          })}
          {groups.length > limit && (
            <button className="btn small" onClick={() => setLimit(limit + SERIES_PAGE)}>
              Show more ({(groups.length - limit).toLocaleString()} series left)
            </button>
          )}
          {!groups.length && (
            <p className="muted small">{d.workouts.length ? "No workouts match." : "No workouts yet."}</p>
          )}
        </div>
      )}
    </>
  );

  // One collection: its workouts, closed until opened.
  function collection(g) {
    const ids = g.items.map((w) => w.id);
    const all = ids.every((id) => picked.has(id));
    const some = !all && ids.some((id) => picked.has(id));
    return (
      <div key={g.key} className="catalog-group">
        <div className="catalog-group-head">
          <input
            type="checkbox"
            checked={all}
            ref={(el) => el && (el.indeterminate = some)}
            onChange={(e) => setMany(ids, e.target.checked)}
            title="Select this collection"
          />
          <button className="link-btn" onClick={() => toggleOpen(g)} aria-expanded={isOpen(g)}>
            {isOpen(g) ? "▾" : "▸"} <strong>{g.name}</strong>
          </button>
          <span className="muted small">
            {d.platforms[g.platform]} · {g.items.length} workout
            {g.items.length === 1 ? "" : "s"}
          </span>
          <button
            className="link-btn small danger-text"
            disabled={busy}
            onClick={() => remove(ids, `the ${g.items.length} workouts in "${g.name}"`)}
          >
            Delete collection
          </button>
        </div>
        {isOpen(g) && (
          <div className="table-wrap">
            <table className="catalog-table">
              <tbody>
                {g.items.map((w) => (
                  <tr key={w.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={picked.has(w.id)}
                        onChange={(e) => setMany([w.id], e.target.checked)}
                      />
                    </td>
                    <td title={w.description}>
                      {w.name}
                      {w.description && <div className="small muted clamp">{w.description}</div>}
                    </td>
                    <td className="num nowrap">{duration(w.duration_s)}</td>
                    <td className="num muted nowrap">
                      IF {w.intensity_factor ?? "–"} · {w.tss ?? "–"} TSS
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }
}

// Zwift's own ZIP of its legacy workouts (about 1,300 rides), from its forum thread "Workout Refresh [October 2023]".
const ZWIFT_LEGACY_ZIP = "https://forums.zwift.com/uploads/short-url/kfwBnOg1iFvfNh65haAupeMIuav.zip";

function toBase64(buffer) {
  // In chunks: String.fromCharCode with a whole large file overflows the call stack.
  const bytes = new Uint8Array(buffer);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

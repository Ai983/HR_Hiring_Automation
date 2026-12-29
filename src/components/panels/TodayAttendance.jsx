import { useState, useEffect, useCallback, useMemo } from "react";
import { fetchTodayBoard, fetchDayPunchPlaces, istDate } from "../../services/attendanceService.js";
import { fetchDayLocations } from "../../services/locationService.js";
import AttendanceHistory from "../attendance/AttendanceHistory.jsx";
import { useApp } from "../../context/AppContext.jsx";
import DayStat from "../attendance/DayStat.jsx";

// ─────────────────────────────────────────────────────────────────────────────
// Daily Attendance: everyone on the master list, and whether they checked in.
//
// The punch log can only show people who punched, so anyone missing is
// invisible there. Here every active person has a row: checked in, not checked
// in, on leave, week off, or "does not mark attendance". The rules for who
// lands where are in services/dailyBoard.js — this file only draws them.
//
// The number cards are filters: click "Not Checked In" and only those people
// are listed. The Attendance page opens this page already filtered that way
// (attendanceFocus in AppContext) and gets a Back button to return.
// ─────────────────────────────────────────────────────────────────────────────

// Which of the board's groups each card shows. `only` narrows the rows further.
const VIEWS = {
  all:      { label: "Everyone" },
  punched:  { label: "Checked in",     keys: ["in", "done", "removed"] },
  not_in:   { label: "Not checked in", keys: ["not_in"] },
  late:     { label: "Late",           keys: ["in", "done", "removed"], only: (r) => r.late },
  on_leave: { label: "On leave",       keys: ["on_leave"] },
};

const STATE_META = {
  in:       { label: "Checked in",   bg: "rgba(34,197,94,0.10)",  color: "#16a34a" },
  done:     { label: "Checked out",  bg: "rgba(14,165,233,0.10)", color: "#0369a1" },
  not_in:   { label: "Not checked in", bg: "rgba(239,68,68,0.10)", color: "#dc2626" },
  on_leave: { label: "On leave",     bg: "rgba(168,85,247,0.10)", color: "#7c3aed" },
  off:      { label: "Week off",     bg: "rgba(138,126,114,0.12)", color: "#5a5048" },
  exempt:   { label: "Not required", bg: "rgba(138,126,114,0.12)", color: "#5a5048" },
};

const chip = { marginLeft: 6, padding: "1px 7px", borderRadius: 20, fontSize: 10, fontWeight: 700, whiteSpace: "nowrap" };
const amber = { background: "rgba(245,158,11,0.12)", color: "#b45309" };
const grey  = { background: "rgba(138,126,114,0.14)", color: "#5a5048" };

function hhmm(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
}
function hrs(mins) {
  if (!mins) return "—";
  const h = Math.floor(mins / 60), m = mins % 60;
  return h ? `${h}h ${m ? `${m}m` : ""}`.trim() : `${m}m`;
}
/** "25 Dec", with the year only when it is not the year on screen. */
function dayLabel(ymd, viewedYmd) {
  if (!ymd) return "";
  const d = new Date(`${ymd}T00:00:00Z`);
  const opts = { day: "numeric", month: "short", timeZone: "UTC" };
  if (ymd.slice(0, 4) !== viewedYmd.slice(0, 4)) opts.year = "numeric";
  return d.toLocaleDateString("en-IN", opts);
}

/** What to say about someone who has not checked in: when they last did. */
function lastPunchText(r, date) {
  if (!r.last_punch_date) return "never checked in";
  const via = r.last_punch_source === "import" ? " (Google Form)" : "";
  const n = r.days_since_punch;
  const ago = n === 1 ? "yesterday" : n > 1 ? `${n} days ago` : "";
  return `last attendance ${dayLabel(r.last_punch_date, date)}${via}${ago ? ` · ${ago}` : ""}`;
}

// ── Location, shown on every row ────────────────────────────────────────────
// Two things, one under the other:
//   Marked in / Marked out  where the phone was when the person marked attendance
//   Last seen               today: where the person was last seen (the Hub and the
//                           chat send it while they are open on the phone, and every
//                           attendance punch sends it). A past date: the last place
//                           recorded on that day.
const LOC_COLOR = { site: "#16a34a", outside: "#b45309", off: "#dc2626" };
const IST = { timeZone: "Asia/Kolkata" };
const dayAndTime = (iso) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: true, ...IST });

/** "4 min ago" for today's fresh points, the clock time later in the day, the date for older ones. */
function locWhen(iso, date, isToday) {
  if (istDate(new Date(iso)) !== date) return dayAndTime(iso);
  if (!isToday) return hhmm(iso);
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  return `${hhmm(iso)} (${Math.floor(mins / 60)}h ${mins % 60}m ago)`;
}
const locName = (l) => (l.state === "off" ? "Location off" : l.state === "outside" ? "Outside all sites" : l.site_name);
/** One plain line, for the search box and the download. */
function locText(l, date, isToday) {
  if (!l) return "";
  const last = l.state === "off" && l.place ? `, last place ${l.place.site_name === "Outside" ? "outside all sites" : l.place.site_name}` : "";
  return `${locName(l)}${last} · ${locWhen(l.seen_at, date, isToday)}`;
}

const metres = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
/** Where a punch was made, in a few words, coloured by how far it can be trusted. */
function punchPlace(p) {
  if (!p) return null;
  const site = p.site_name || "the site";
  let text, color = LOC_COLOR.site;
  if (p.site_match === "no_gps" || p.latitude == null) { text = "No location given"; color = LOC_COLOR.off; }
  else if (p.site_match === "mismatch") { text = `Away from ${site}${p.site_distance_m != null ? ` (${metres(p.site_distance_m)})` : ""}`; color = LOC_COLOR.outside; }
  else if (p.site_match === "weak") { text = `${site}, location too vague to confirm`; color = LOC_COLOR.outside; }
  else if (p.site_match === "no_coords") { text = `${site}, no map pin for this site yet`; color = "#5a5048"; }
  else text = p.site_name || "Location recorded";
  return { text, color, map: p.latitude != null ? `https://maps.google.com/?q=${p.latitude},${p.longitude}` : null, address: p.address || "" };
}
/** The last location is the attendance punch itself: nothing has come in since. */
function sameAsPunch(loc, punch) {
  if (!loc || !punch || loc.source === "hub") return null;
  const near = (p) => p && Math.abs(new Date(loc.seen_at).getTime() - new Date(p.recorded_at).getTime()) <= 120000;
  return near(punch.out) ? "check-out" : near(punch.in) ? "check-in" : null;
}
/** One plain line for the search box and the download: where attendance was marked. */
const punchText = (p) => punchPlace(p)?.text || "";

// On a wide screen the location, the times and the status sit in fixed columns, so they
// line up down the list. On a phone each one takes the room it needs and wraps.
const WIDE = "(min-width: 1000px)";
function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const m = window.matchMedia(WIDE);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

const locLine = { display: "grid", gridTemplateColumns: "66px minmax(0, 1fr)", columnGap: 6, alignItems: "baseline" };
const locTag  = { fontSize: 9.5, fontWeight: 800, textTransform: "uppercase", letterSpacing: "0.3px", color: "#b0a898", whiteSpace: "nowrap" };
const noNav   = (e) => e.stopPropagation();   // a tap on the map link must not open the person

function Place({ text, color, map, title }) {
  return (
    <div style={{ fontWeight: 700, color, overflowWrap: "anywhere" }}>
      {map ? (
        <a href={map} target="_blank" rel="noreferrer" title={title || "Open in Google Maps"} onClick={noNav} onKeyDown={noNav}
          style={{ color, textDecoration: "none" }}>📍 {text}</a>
      ) : <>📍 {text}</>}
    </div>
  );
}

function LocationCell({ loc, punch, date, isToday, wide }) {
  const box = wide ? { flex: "0 0 310px", minWidth: 0 } : { flex: "1 1 260px", minWidth: 0 };
  const inAt = punchPlace(punch?.in), outAt = punchPlace(punch?.out);
  if (!loc && !inAt && !outAt) {
    return <div style={{ ...box, fontSize: 11.5, color: "#b0a898" }}>{isToday ? "No location yet" : "No location that day"}</div>;
  }
  const same = sameAsPunch(loc, punch);
  const color = loc ? LOC_COLOR[loc.state] : null;
  const fresh = loc && isToday && loc.state !== "off" && Date.now() - new Date(loc.seen_at).getTime() <= 15 * 60000;
  const map = loc?.place ? `https://maps.google.com/?q=${loc.place.latitude},${loc.place.longitude}` : null;
  return (
    <div style={{ ...box, fontSize: 12, display: "grid", rowGap: 4 }}>
      {inAt && (
        <div style={locLine} data-loc="in">
          <span style={locTag}>Marked in</span>
          <Place text={inAt.text} color={inAt.color} map={inAt.map} title={inAt.address} />
        </div>
      )}
      {outAt && (
        <div style={locLine} data-loc="out">
          <span style={locTag}>Marked out</span>
          <Place text={outAt.text} color={outAt.color} map={outAt.map} title={outAt.address} />
        </div>
      )}
      <div style={locLine} data-loc="last">
        <span style={locTag}>{isToday ? "Last seen" : "Last that day"}</span>
        {!loc ? (
          <div style={{ fontSize: 11.5, color: "#b0a898" }}>{isToday ? "No location yet" : "No location that day"}</div>
        ) : same ? (
          <div style={{ fontSize: 11.5, color: "#8a7e72" }}>Nothing newer than the {same}</div>
        ) : (
          <div style={{ minWidth: 0 }}>
            <Place text={locName(loc)} color={color} map={map} />
            <div style={{ fontSize: 11, color: "#8a7e72", marginTop: 1 }}>
              {fresh && <span style={{ color: "#16a34a", fontWeight: 700 }}>● </span>}
              {locWhen(loc.seen_at, date, isToday)} · {loc.source === "hub" ? "Hub / chat" : "attendance"}
              {loc.accuracy != null ? ` · ±${Math.round(loc.accuracy)} m` : ""}
            </div>
            {loc.state === "off" && loc.place && (
              <div style={{ fontSize: 11, color: "#8a7e72" }}>
                last place: {loc.place.site_name === "Outside" ? "outside all sites" : loc.place.site_name}, {locWhen(loc.place.captured_at, date, false)}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function PersonDrawer({ person, onClose }) {
  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 620, width: "94%" }}>
        <div className="modal-hdr">
          <h3 className="modal-title">{person.full_name}</h3>
          <button className="btn-ghost" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body" style={{ maxHeight: "72vh", overflowY: "auto" }}>
          <AttendanceHistory subjectId={person.subject_id} showName={false} />
        </div>
      </div>
    </div>
  );
}

function PersonRow({ r, date, onOpen, loc, punch, isToday, wide }) {
  const base = STATE_META[r.state] || STATE_META.not_in;
  const meta = r.off_reason === "holiday" ? { ...base, label: "Holiday" } : base;
  const sub = [r.employee_code, r.designation, r.site_name, r.phone].filter(Boolean).join(" · ");
  const leave = r.state === "on_leave"
    ? `${(r.leave_type || "leave").replace("_", " ")} leave${r.leave_pending ? " requested, not yet approved" : ""}`
    : "";
  // A week without a punch is no longer "forgot today".
  const stale = r.state === "not_in" && (r.days_since_punch === null || r.days_since_punch >= 7);

  return (
    <div
      role="button" tabIndex={0}
      onClick={() => onOpen(r)}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(r); } }}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px 12px", padding: "11px 14px", borderTop: "1px solid #f0ece5", cursor: "pointer" }}
      onMouseEnter={(e) => (e.currentTarget.style.background = "#faf8f5")}
      onMouseLeave={(e) => (e.currentTarget.style.background = "")}
    >
      <div style={{ flex: "1 1 200px", minWidth: 0 }}>
        <div style={{ fontWeight: 700, fontSize: 13, color: "#1a1612" }}>
          {r.full_name}
          {r.late && <span style={{ ...chip, ...amber }}>Late</span>}
          {r.flagged && <span style={{ ...chip, ...amber }} title="GPS could not confirm the site">⚠ GPS</span>}
          {r.hr_marked && <span style={{ ...chip, ...grey }} title="This day was corrected in Attendance Fix">HR marked: {r.hr_marked.replace("_", " ")}</span>}
          {r.removed && <span style={{ ...chip, ...grey }}>Removed since</span>}
        </div>
        <div style={{ fontSize: 11, color: "#8a7e72", marginTop: 2, overflowWrap: "anywhere" }}>
          {sub || "—"}{leave ? ` · ${leave}` : ""}
        </div>
      </div>
      <LocationCell loc={loc} punch={punch} date={date} isToday={isToday} wide={wide} />
      <div style={{ textAlign: "right", fontSize: 12, color: "#5a5048", ...(wide ? { flex: "0 0 300px" } : { whiteSpace: "nowrap" }) }}>
        {r.punched ? (
          <>{hhmm(r.in_at)} → {r.out_at ? hhmm(r.out_at) : <span style={{ color: "#b45309" }}>—</span>}</>
        ) : r.state === "not_in" ? (
          <span style={{ color: stale ? "#dc2626" : "#8a7e72", fontWeight: stale ? 700 : 400 }}>{lastPunchText(r, date)}</span>
        ) : (
          <span style={{ color: "#b0a898" }}>no check-in</span>
        )}
        {r.worked_minutes ? <div style={{ fontSize: 11, color: "#b0a898" }}>{hrs(r.worked_minutes)}{r.ot_minutes ? ` · OT ${hrs(r.ot_minutes)}` : ""}</div> : null}
      </div>
      <div style={wide ? { flex: "0 0 108px", textAlign: "right" } : undefined}>
        <span style={{ padding: "3px 9px", borderRadius: 20, fontSize: 10.5, fontWeight: 700, background: meta.bg, color: meta.color, whiteSpace: "nowrap" }}>
          {meta.label}
        </span>
      </div>
    </div>
  );
}

function Section({ title, hint, rows, date, onOpen, locs, places, isToday }) {
  const wide = useWide();
  if (!rows.length) return null;
  return (
    <div className="card" style={{ padding: 0, marginBottom: 16, overflow: "hidden" }}>
      <div style={{ padding: "12px 14px", background: "#faf8f5", borderBottom: "1px solid #e8e2d9" }}>
        <div style={{ fontSize: 12, fontWeight: 800, textTransform: "uppercase", letterSpacing: "0.5px", color: "#8a7e72" }}>
          {title} <span style={{ color: "#b0a898" }}>({rows.length})</span>
        </div>
        {hint && <div style={{ fontSize: 11.5, color: "#b0a898", marginTop: 3 }}>{hint}</div>}
      </div>
      {rows.map((r) => <PersonRow key={r.subject_id} r={r} date={date} onOpen={onOpen} loc={locs.get(r.subject_id)} punch={places.get(r.subject_id)} isToday={isToday} wide={wide} />)}
    </div>
  );
}

const EMPTY = new Map();
const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

export default function TodayAttendance() {
  const { showToast, ctx, setPanel, attendanceFocus, setAttendanceFocus } = useApp();
  // The same answer the database gives (hr.is_hr_admin, via hr.my_context). RLS
  // is what enforces it; without this check a non-admin would get the master
  // list with only their own punch, and everyone else shown as "not punched".
  const isHrAdmin = !!ctx?.is_hr_admin;
  // Opened from a number on the Attendance page: start on that day and that
  // group, and remember where Back goes. Opened from the menu: today, everyone.
  const [date, setDate] = useState(() => attendanceFocus?.date || istDate());
  const [view, setView] = useState(() => (VIEWS[attendanceFocus?.group] ? attendanceFocus.group : "all"));
  const [backTo] = useState(() => attendanceFocus?.back || "dashboard");
  const [board, setBoard] = useState(null);
  const [locs, setLocs] = useState({ date: "", map: new Map() });   // each person's location for the date on screen
  const [places, setPlaces] = useState({ date: "", map: new Map() });   // where each person marked attendance that day
  const [loading, setLoading] = useState(true);
  const [person, setPerson] = useState(null);
  const [search, setSearch] = useState("");

  // Read once, then cleared, so opening this page from the menu later is not
  // still filtered by an old click.
  useEffect(() => { if (attendanceFocus) setAttendanceFocus(null); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    if (!isHrAdmin) { setLoading(false); return; }
    setLoading(true);
    // The locations load beside the board. If they fail, attendance still shows.
    fetchDayLocations(date, { isToday: date === istDate() })
      .then((map) => setLocs({ date, map }))
      .catch(() => setLocs({ date, map: new Map() }));
    fetchDayPunchPlaces(date)
      .then((map) => setPlaces({ date, map }))
      .catch(() => setPlaces({ date, map: new Map() }));
    try { setBoard(await fetchTodayBoard(date)); }
    catch { setBoard(null); showToast("Could not load the attendance board."); }
    finally { setLoading(false); }
  }, [date, isHrAdmin]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);

  // Refresh while HR watches the morning come in.
  useEffect(() => {
    if (!isHrAdmin || date !== istDate()) return;   // only poll when viewing today
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [date, load, isHrAdmin]);

  // A location belongs to the date it was loaded for; while another date loads, show none.
  const locMap = locs.date === date ? locs.map : EMPTY;
  const locOf = (r) => locMap.get(r.subject_id);
  const placeMap = places.date === date ? places.map : EMPTY;
  const placeOf = (r) => placeMap.get(r.subject_id);

  // What is on screen: the board's groups, narrowed by the chosen card and then
  // by the search box. The download gives exactly these rows.
  const groups = useMemo(() => {
    const g = board?.groups;
    if (!g) return null;
    const v = VIEWS[view];
    const q = search.trim().toLowerCase();
    const hit = (r) => !q || [r.full_name, r.employee_code, r.phone, r.designation, r.site_name, locText(locOf(r), date, date === istDate()), punchText(placeOf(r)?.in), punchText(placeOf(r)?.out)]
      .some((x) => String(x || "").toLowerCase().includes(q));
    return Object.fromEntries(Object.entries(g).map(([k, rows]) => [
      k,
      v.keys && !v.keys.includes(k) ? [] : rows.filter((r) => (!v.only || v.only(r)) && hit(r)),
    ]));
  }, [board, search, view, locs, places, date]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back to where this page was opened from. Going back to the Attendance page
  // takes the date along, so it reopens on the day that was being looked at.
  const goBack = () => {
    if (backTo === "attendance") setAttendanceFocus({ date });
    setPanel(backTo);
  };
  const back = <button className="btn-ghost" style={{ marginBottom: 6, marginLeft: -10 }} onClick={goBack}>
    {backTo === "attendance" ? "← Back to Attendance" : "← Back"}
  </button>;

  if (!isHrAdmin) {
    return (
      <div className="fade-in">
        {back}
        <div className="page-title">Daily Attendance</div>
        <div className="card" style={{ padding: 40, textAlign: "center", maxWidth: 560, margin: "24px auto" }}>
          <div style={{ fontSize: 30, marginBottom: 10 }}>🔒</div>
          <div style={{ fontFamily: "'Fraunces',serif", fontWeight: 700, fontSize: 18, color: "#1a1612", marginBottom: 8 }}>
            This board is for HR admins
          </div>
          <p style={{ fontSize: 13, color: "#8a7e72", lineHeight: 1.6, marginBottom: 0 }}>
            You're signed in as <strong>{ctx?.name}</strong>, so the database only returns your own
            attendance.
            <br /><br />
            To see your own record, open the attendance portal and tap <strong>My Attendance</strong>.
            Ask an admin if you need the team view.
          </p>
        </div>
      </div>
    );
  }

  const c = board?.counts;
  const isToday = date === istDate();
  const shown = groups ? Object.values(groups).reduce((n, rows) => n + rows.length, 0) : 0;

  // Click a card to list only those people; click it again to list everyone.
  const pick = (v) => setView((cur) => (cur === v ? "all" : v));
  const ORDER = ["not_in", "in", "done", "on_leave", "off", "exempt", "removed"];

  const exportCSV = () => {
    const out = [["Employee ID", "Name", "Designation", "Phone", "Status", "Late", "In", "Out", "Site", "Last attendance", "Marked in at", "Marked in map", "Marked out at", "Marked out map", isToday ? "Location (last seen)" : "Location (last that day)", "Map"]];
    for (const r of ORDER.flatMap((k) => groups[k])) {
      out.push([
        r.employee_code, r.full_name, r.designation, r.phone,
        (STATE_META[r.state] || STATE_META.not_in).label + (r.removed ? " (removed since)" : ""),
        r.late ? "late" : "", r.in_at ? hhmm(r.in_at) : "", r.out_at ? hhmm(r.out_at) : "",
        r.site_name, r.last_punch_date,
        punchText(placeOf(r)?.in), punchPlace(placeOf(r)?.in)?.map || "",
        punchText(placeOf(r)?.out), punchPlace(placeOf(r)?.out)?.map || "",
        locText(locOf(r), date, isToday),
        locOf(r)?.place ? `https://maps.google.com/?q=${locOf(r).place.latitude},${locOf(r).place.longitude}` : "",
      ]);
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([out.map((r) => r.map(csvCell).join(",")).join("\n")], { type: "text/csv" }));
    a.download = `daily_attendance_${date}${view === "all" ? "" : `_${view}`}.csv`;
    a.click();
  };

  return (
    <div className="fade-in">
      {back}
      <div className="page-title">Daily Attendance</div>
      <div className="page-sub">
        Everyone on the master list, and whether they checked in{isToday ? " today" : " on this date"}. Each row also shows where the person marked attendance and where they {isToday ? "were last seen" : "last were that day"} (tap a place to open the map). Click a number to list only those people; click a person to see their full record.
        {c && (
          <>
            {" "}The master list has <strong>{c.master}</strong> active people, the same as the Hub:
            {" "}<strong>{c.punched}</strong> checked in, <strong>{c.not_in}</strong> not checked in, {c.on_leave} on leave
            {c.off ? <>, {c.off} on week off</> : null}, {c.exempt} who do not mark attendance
            {c.joined_later ? <>, {c.joined_later} added after this date</> : null}.
          </>
        )}
      </div>

      <div className="stat-row" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", marginBottom: 18 }}>
        <DayStat tone="s3" value={c?.punched} label="Checked In" note={c ? `${c.in} still at work · ${c.done} checked out` : ""}
          hint="" active={view === "punched"} onClick={() => pick("punched")} />
        <DayStat tone="s2" value={c?.not_in} label="Not Checked In" note={c ? `of ${c.expected} expected` : ""}
          valueColor={c?.not_in ? "#dc2626" : undefined} hint="" active={view === "not_in"} onClick={() => pick("not_in")} />
        <DayStat tone="s4" value={c?.late} label="Late" hint="" active={view === "late"} onClick={() => pick("late")} />
        <DayStat tone="s1" value={c?.on_leave} label="On Leave" hint="" active={view === "on_leave"} onClick={() => pick("on_leave")} />
        <DayStat tone="s1" value={c?.master} label="Master List" note={c ? `${c.exempt} do not mark attendance` : ""}
          hint="" active={view === "all"} onClick={() => setView("all")} />
      </div>

      <div className="card" style={{ marginBottom: 16, display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
        <div className="form-field">
          <label className="form-label" htmlFor="board-date">Date</label>
          <input id="board-date" className="form-input" type="date" value={date} max={istDate()} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </div>
        <div className="form-field" style={{ flex: 1, minWidth: 200 }}>
          <label className="form-label" htmlFor="board-search">Find a person</label>
          <input id="board-search" className="form-input" placeholder="Name, ID, phone, site or location…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <button className="btn-outline" onClick={load}>↻ Refresh</button>
        {!isToday && <button className="btn-ghost" onClick={() => setDate(istDate())}>Back to today</button>}
        <button className="btn-outline" onClick={exportCSV} disabled={!board}>⬇ Download list</button>
      </div>

      {view !== "all" && groups && (
        <div className="card" style={{ marginBottom: 16, padding: "10px 16px", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 220px", fontSize: 13, color: "#5a5048" }}>
            Showing only: <strong style={{ color: "#1a1612" }}>{VIEWS[view].label}</strong> ({shown - groups.removed.length})
            {groups.removed.length ? ` · plus ${groups.removed.length} removed since, listed at the end` : ""}
          </div>
          <button className="btn-outline" onClick={() => setView("all")}>Show everyone</button>
        </div>
      )}

      {loading && !board ? (
        <div className="card" style={{ padding: 40, textAlign: "center", color: "#8a7e72" }}>Loading…</div>
      ) : !groups ? (
        <div className="card" style={{ padding: 40, textAlign: "center", color: "#8a7e72" }}>
          The attendance board could not be loaded. Press Refresh to try again.
        </div>
      ) : shown === 0 ? (
        <div className="card" style={{ padding: 40, textAlign: "center", color: "#8a7e72" }}>
          {search ? "Nobody on the list matches that search."
            : view !== "all" ? `Nobody is in the "${VIEWS[view].label}" list for this date.`
            : "Nobody is on the master list."}
        </div>
      ) : (
        <>
          <Section locs={locMap} places={placeMap} isToday={isToday} title="Not checked in" date={date} onOpen={setPerson} rows={groups.not_in}
            hint="Expected to check in and has not. Most recent first; a red date means no attendance for a week or more." />
          <Section locs={locMap} places={placeMap} isToday={isToday} title="Still checked in" date={date} onOpen={setPerson} rows={groups.in}
            hint="Checked in, no check-out yet." />
          <Section locs={locMap} places={placeMap} isToday={isToday} title="Checked out" date={date} onOpen={setPerson} rows={groups.done} />
          <Section locs={locMap} places={placeMap} isToday={isToday} title="On leave" date={date} onOpen={setPerson} rows={groups.on_leave} />
          <Section locs={locMap} places={placeMap} isToday={isToday} title="Week off / holiday" date={date} onOpen={setPerson} rows={groups.off} />
          <Section locs={locMap} places={placeMap} isToday={isToday} title="Do not mark attendance" date={date} onOpen={setPerson} rows={groups.exempt}
            hint="On the master list, but not expected to check in: directors, shared office logins, second logins. Change this in Employees → HR Settings." />
          <Section locs={locMap} places={placeMap} isToday={isToday} title="Checked in that day, removed since" date={date} onOpen={setPerson} rows={groups.removed}
            hint="No longer on the master list. Not counted in the numbers above." />
        </>
      )}

      {person && <PersonDrawer person={person} onClose={() => setPerson(null)} />}
    </div>
  );
}

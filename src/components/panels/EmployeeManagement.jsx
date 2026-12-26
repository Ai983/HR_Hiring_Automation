import { useState, useEffect } from "react";
import {
  fetchEmployees, setEmployeePin, setTrackLocation, setEmployeeWorkRules, setEmployeeHomeSite, fetchEmployeeProfile,
  fetchSites, setAccessLevel, setAttendanceRequired, fetchEmployeeProfiles, fetchLastPunches, istDate,
} from "../../services/attendanceService.js";
import { istDateOf } from "../../services/dailyBoard.js";
import { useApp } from "../../context/AppContext.jsx";

// HR settings modal — identity is read-only (synced from the company master);
// only the attendance settings are HireFlow-managed (hr.employee_profile).
function HrSettingsModal({ emp, onSaved, onClose }) {
  const [pin, setPin]     = useState("");
  const [track, setTrack] = useState(!!emp.track_location);
  const [busy, setBusy]   = useState(false);
  const [err, setErr]     = useState("");
  // HSIPL sheet parity: planned days, Sunday working, paid-leave allowance
  const [rules, setRules] = useState({ planned_days_per_week: 6, works_sunday: false, allowed_leaves_per_month: 2 });
  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [sites, setSites] = useState([]);
  const [homeSite, setHomeSite] = useState("");
  const { ctx } = useApp();
  const [accessLevel, setAccessLvl] = useState("employee");
  const [initialLevel, setInitialLevel] = useState("employee");
  // Does this login mark attendance at all? See services/dailyBoard.js.
  const [attRequired, setAttRequired] = useState(true);
  const [initialAttRequired, setInitialAttRequired] = useState(true);

  useEffect(() => {
    let alive = true;
    fetchEmployeeProfile(emp.id).then((p) => {
      if (!alive) return;
      if (p) setHomeSite(p.home_site_id || "");
      if (p) { setAccessLvl(p.access_level || "employee"); setInitialLevel(p.access_level || "employee"); }
      if (p) { setAttRequired(p.attendance_required !== false); setInitialAttRequired(p.attendance_required !== false); }
      if (p) setRules({
        planned_days_per_week:    p.planned_days_per_week ?? 6,
        works_sunday:             !!p.works_sunday,
        allowed_leaves_per_month: p.allowed_leaves_per_month ?? 2,
      });
      setRulesLoaded(true);
    }).catch(() => setRulesLoaded(true));
    return () => { alive = false; };
  }, [emp.id]);

  useEffect(() => { fetchSites({ activeOnly: false }).then(setSites).catch(() => {}); }, []);

  const handleSave = async () => {
    if (pin && (pin.length < 4 || pin.length > 6 || !/^\d+$/.test(pin))) {
      setErr("PIN must be 4–6 digits."); return;
    }
    setBusy(true); setErr("");
    try {
      if (track !== !!emp.track_location) await setTrackLocation(emp.id, track);
      if (pin) await setEmployeePin(emp.id, pin);
      if (rulesLoaded) await setEmployeeWorkRules(emp.id, rules);
      if (rulesLoaded) await setEmployeeHomeSite(emp.id, homeSite);
      if (rulesLoaded && attRequired !== initialAttRequired) await setAttendanceRequired(emp.id, attRequired);
      if (ctx?.is_super_admin && accessLevel !== initialLevel) await setAccessLevel(emp.id, accessLevel);
      onSaved();
    } catch (e) {
      setErr(e.message || "Failed to save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const ro = (label, val) => (
    <div className="form-field">
      <label className="form-label">{label}</label>
      <div style={{ fontSize: 14, color: "#1a1612", padding: "8px 0" }}>{val || "—"}</div>
    </div>
  );

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 520 }}>
        <div className="modal-hdr">
          <h3 className="modal-title">HR Settings — {emp.full_name}</h3>
          <button className="btn-ghost" onClick={onClose}>✕</button>
        </div>

        <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 11, color: "#8a7e72", marginBottom: 6 }}>
            Identity comes from the Hub's employee master (read-only here). HireFlow manages the attendance settings below.
          </div>
          <div className="form-grid">
            {ro("Employee ID", emp.employee_code)}
            {ro("Status", emp.is_active ? "Active" : "Inactive")}
          </div>
          <div className="form-grid">
            {ro("Department", emp.department)}
            {ro("Designation", emp.designation)}
          </div>
          <div className="form-grid">
            {ro("Email", emp.email)}
            {ro("Phone", emp.phone)}
          </div>

          <div style={{ height: 1, background: "#e8e2d9", margin: "8px 0" }} />

          <div className="form-field">
            <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: rulesLoaded ? "pointer" : "default" }}>
              <input type="checkbox" checked={attRequired} disabled={!rulesLoaded}
                onChange={(e) => setAttRequired(e.target.checked)}
                style={{ width: 18, height: 18, accentColor: "#e8a24a" }} />
              <span style={{ fontSize: 13 }}>
                <strong>Marks attendance</strong>
                <div style={{ fontSize: 11, color: "#8a7e72", marginTop: 2 }}>
                  On for everyone who should punch daily. Turn off for a director, a shared office login, or the second
                  login of someone who punches on their personal one — they stay on the master list but are never shown
                  as "Not checked in" on Daily Attendance.
                </div>
              </span>
            </label>
          </div>

          <div style={{ height: 1, background: "#e8e2d9", margin: "8px 0" }} />

          <div className="form-field">
            <label className="form-label">
              {emp.pin ? "Change PIN (leave blank to keep)" : "Set PIN (4–6 digits)"}
            </label>
            <input
              className="form-input" type="password" inputMode="numeric" maxLength={6}
              placeholder={emp.pin ? "••••" : "Enter PIN"}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
            />
            <div style={{ fontSize: 11, color: "#8a7e72", marginTop: 4 }}>
              {emp.pin ? "A PIN is set — the employee can punch attendance." : "No PIN yet — required before this employee can punch attendance."}
            </div>
          </div>

          {ctx?.is_super_admin && (
            <>
              <div style={{ height: 1, background: "#e8e2d9", margin: "8px 0" }} />
              <div className="form-field">
                <label className="form-label">Access level (role)</label>
                <select className="form-input" value={accessLevel} onChange={(e) => setAccessLvl(e.target.value)}>
                  <option value="employee">Employee — self service only</option>
                  <option value="hr_admin">HR Admin — attendance &amp; leave for anyone</option>
                  <option value="super_admin">Super Admin — also change rules &amp; assign roles</option>
                </select>
                <div style={{ fontSize: 11, color: "#8a7e72", marginTop: 4 }}>
                  Only a super admin can set this. Applied when you press Save.
                </div>
              </div>
            </>
          )}

          <div style={{ height: 1, background: "#e8e2d9", margin: "8px 0" }} />
          <div style={{ fontSize: 11, color: "#8a7e72", marginBottom: 6 }}>
            Work rules — these drive the monthly attendance and overtime report.
          </div>
          <div className="form-grid">
            <div className="form-field">
              <label className="form-label">Planned days / week</label>
              <select className="form-input" value={rules.planned_days_per_week}
                onChange={(e) => setRules((r) => ({ ...r, planned_days_per_week: +e.target.value }))}>
                {[5, 6, 7].map((n) => <option key={n} value={n}>{n} days</option>)}
              </select>
            </div>
            <div className="form-field">
              <label className="form-label">Paid leave / month</label>
              <input className="form-input" type="number" step="0.5" min="0" max="10"
                value={rules.allowed_leaves_per_month}
                onChange={(e) => setRules((r) => ({ ...r, allowed_leaves_per_month: e.target.value }))} />
            </div>
          </div>
          <div className="form-field">
            <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
              <input type="checkbox" checked={rules.works_sunday}
                onChange={(e) => setRules((r) => ({ ...r, works_sunday: e.target.checked }))}
                style={{ width: 18, height: 18, accentColor: "#e8a24a" }} />
              <span style={{ fontSize: 13 }}>
                <strong>Works Sundays</strong>
                <div style={{ fontSize: 11, color: "#8a7e72", marginTop: 2 }}>
                  On for site staff who work the weekly day off. Off means Sundays count as a week off, not an absence.
                </div>
              </span>
            </label>
          </div>

          <div className="form-field">
            <label className="form-label">Home site / office</label>
            <select className="form-input" value={homeSite} onChange={(e) => setHomeSite(e.target.value)}>
              <option value="">— none —</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <div style={{ fontSize: 11, color: "#8a7e72", marginTop: 4 }}>
              The site this employee normally reports to — pre-selected on their punch screen and used to flag off-site punches.
            </div>
          </div>

          <div className="form-field">
            <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
              <input type="checkbox" checked={track} onChange={(e) => setTrack(e.target.checked)}
                style={{ width: 18, height: 18, accentColor: "#e8a24a" }} />
              <span style={{ fontSize: 13 }}>
                <strong>Enable location tracking</strong>
                <div style={{ fontSize: 11, color: "#8a7e72", marginTop: 2 }}>
                  Turn on for field/site staff — geofence-checked on punch + live GPS pings. Office staff stay off.
                </div>
              </span>
            </label>
          </div>

          {err && <div style={{ background: "#fff1f0", border: "1px solid #fecaca", borderRadius: 9, padding: "10px 14px", fontSize: 13, color: "#dc2626" }}>{err}</div>}
        </div>

        <div className="modal-footer">
          <button className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-gold" onClick={handleSave} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}

const th = { padding: "12px 14px", textAlign: "left", fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.5px", color: "#8a7e72", whiteSpace: "nowrap" };
const td = { padding: "12px 14px", fontSize: 13, color: "#5a5048" };

function fmtDay(ymd) {
  if (!ymd) return "";
  return new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

// ─────────────────────────────────────────────────────────────────────────────
// The master list.
//
// Nothing is copied into HireFlow: hr.employees is a database view of the Hub's
// employee master, so this page reads the same rows the Hub's Employee
// Management page does. A person added, edited or removed there is added,
// edited or removed here on the next load — there is no sync job that can fall
// behind. The only things stored on the HR side are the attendance settings in
// hr.employee_profile.
// ─────────────────────────────────────────────────────────────────────────────
export default function EmployeeManagement() {
  const { showToast } = useApp();
  const [employees, setEmployees] = useState([]);
  const [profiles, setProfiles]   = useState(new Map());
  const [lastPunch, setLastPunch] = useState(new Map());
  const [loading, setLoading]     = useState(true);
  const [search, setSearch]       = useState("");
  const [tab, setTab]             = useState("active");   // active | removed
  const [modal, setModal]         = useState(null); // emp being managed

  const load = async () => {
    setLoading(true);
    try {
      // The list itself must load; the two attendance extras only decorate it.
      const [emps, profs, last] = await Promise.all([
        fetchEmployees(),
        fetchEmployeeProfiles().catch(() => []),
        fetchLastPunches().catch(() => []),
      ]);
      setEmployees(emps);
      setProfiles(new Map(profs.map((p) => [p.employee_id, p])));
      setLastPunch(new Map(last.map((p) => [p.employee_id, p])));
    } catch { showToast("Failed to load employees."); }
    finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const marks = (e) => profiles.get(e.id)?.attendance_required !== false;
  const activeList  = employees.filter((e) => e.is_active);
  const removedList = employees.filter((e) => !e.is_active);
  const marking     = activeList.filter(marks).length;
  const today = istDate();

  const q = search.trim().toLowerCase();
  const filtered = (tab === "active" ? activeList : removedList).filter((e) =>
    !q || [e.full_name, e.employee_code, e.department, e.designation, e.phone, e.email]
      .some((v) => String(v || "").toLowerCase().includes(q)));

  const exportCSV = () => {
    const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const out = [["Employee ID", "Name", "Email", "Phone", "Department", "Designation", "Status", "Marks attendance", "Last punch"]];
    for (const e of filtered) {
      out.push([e.employee_code, e.full_name, e.email, e.phone, e.department, e.designation,
        e.is_active ? "Active" : "Removed", marks(e) ? "Yes" : "No", istDateOf(lastPunch.get(e.id)?.last_at) || ""]);
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([out.map((r) => r.map(cell).join(",")).join("\n")], { type: "text/csv" }));
    a.download = `master_list_${tab}_${today}.csv`;
    a.click();
  };

  const tabBtn = (id, label, n) => (
    <button
      onClick={() => setTab(id)}
      aria-pressed={tab === id}
      style={{
        padding: "8px 16px", borderRadius: 9, fontSize: 13, fontWeight: 700, cursor: "pointer",
        border: tab === id ? "1px solid #e8a24a" : "1px solid #e8e2d9",
        background: tab === id ? "rgba(232,162,74,0.12)" : "#fff",
        color: tab === id ? "#1a1612" : "#8a7e72",
      }}
    >
      {label} <span style={{ color: tab === id ? "#b45309" : "#b0a898" }}>({n})</span>
    </button>
  );

  return (
    <div className="fade-in">
      <div className="page-title">Employees</div>
      <div className="page-sub">
        This is the master list, read live from the Hub's Employee Management — the same people, the same details. To add,
        edit or remove someone, do it in the Hub and it shows here straight away. HireFlow only adds the attendance settings.
      </div>

      {/* Stats */}
      <div className="stat-row" style={{ gridTemplateColumns: "repeat(4,1fr)", marginBottom: 20 }}>
        <div className="stat-card s3"><div className="stat-val">{activeList.length}</div><div className="stat-lbl">Master List (Active)</div></div>
        <div className="stat-card s1"><div className="stat-val">{marking}</div><div className="stat-lbl">Mark Attendance</div></div>
        <div className="stat-card s4"><div className="stat-val">{activeList.length - marking}</div><div className="stat-lbl">Do Not Mark Attendance</div></div>
        <div className="stat-card s2"><div className="stat-val">{removedList.length}</div><div className="stat-lbl">Removed</div></div>
      </div>

      {/* Toolbar */}
      <div style={{ display: "flex", gap: 10, marginBottom: 16, alignItems: "center", flexWrap: "wrap" }}>
        {tabBtn("active", "Active", activeList.length)}
        {tabBtn("removed", "Removed", removedList.length)}
        <input className="form-input" style={{ flex: 1, minWidth: 200, maxWidth: 340 }}
          placeholder="Search by name, ID, phone or department…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="btn-outline" onClick={load}>↻ Refresh</button>
        <button className="btn-outline" onClick={exportCSV} disabled={!filtered.length}>⬇ Download list</button>
      </div>

      {/* Table */}
      <div className="card" style={{ padding: 0, overflowX: "auto" }}>
        {loading ? (
          <div style={{ padding: 32, textAlign: "center", color: "#8a7e72" }}>Loading…</div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: 40, textAlign: "center", color: "#8a7e72" }}>
            {employees.length === 0 ? "No employees found in the company master."
              : q ? "No results match your search."
              : tab === "removed" ? "Nobody has been removed." : "Nobody is on the master list."}
          </div>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 860 }}>
            <thead>
              <tr style={{ borderBottom: "1px solid #e8e2d9", background: "#faf8f5" }}>
                {["ID", "Name", "Phone", "Department / Designation", "Attendance", "Last punch", "Tracking", "Actions"].map((h) => (
                  <th key={h} style={th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((emp) => {
                const lastDate = istDateOf(lastPunch.get(emp.id)?.last_at);
                const viaForm  = lastPunch.get(emp.id)?.source === "import";
                return (
                  <tr key={emp.id} style={{ borderBottom: "1px solid #f0ece5" }}
                    onMouseEnter={(e) => e.currentTarget.style.background = "#faf8f5"}
                    onMouseLeave={(e) => e.currentTarget.style.background = ""}>
                    <td style={td}>
                      <span style={{ fontFamily: "monospace", fontSize: 13, fontWeight: 700, color: "#e8a24a", background: "rgba(232,162,74,0.1)", padding: "2px 8px", borderRadius: 6, whiteSpace: "nowrap" }}>{emp.employee_code || "—"}</span>
                    </td>
                    <td style={td}>
                      <div style={{ fontWeight: 700, fontSize: 14, color: "#1a1612" }}>{emp.full_name}</div>
                      {emp.email && <div style={{ fontSize: 11, color: "#8a7e72", marginTop: 1, overflowWrap: "anywhere" }}>{emp.email}</div>}
                    </td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{emp.phone || "—"}</td>
                    <td style={td}>
                      <div>{emp.department || "—"}</div>
                      {emp.designation && <div style={{ fontSize: 11, color: "#8a7e72", marginTop: 1 }}>{emp.designation}</div>}
                    </td>
                    <td style={td}>
                      {!emp.is_active
                        ? <span style={{ fontSize: 12, color: "#b0a898" }}>Removed</span>
                        : marks(emp)
                          ? <span style={{ fontSize: 10.5, fontWeight: 700, color: "#16a34a", background: "rgba(34,197,94,0.10)", padding: "2px 8px", borderRadius: 20, whiteSpace: "nowrap" }}>Marks attendance</span>
                          : <span style={{ fontSize: 10.5, fontWeight: 700, color: "#5a5048", background: "rgba(138,126,114,0.14)", padding: "2px 8px", borderRadius: 20, whiteSpace: "nowrap" }}>Not required</span>}
                    </td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      {lastDate
                        ? <>{lastDate === today ? "Today" : fmtDay(lastDate)}{viaForm && <div style={{ fontSize: 11, color: "#b0a898" }}>Google Form</div>}</>
                        : <span style={{ color: "#b0a898" }}>Never</span>}
                    </td>
                    <td style={td}>
                      {emp.track_location
                        ? <span style={{ fontSize: 10, fontWeight: 700, color: "#0369a1", background: "rgba(14,165,233,0.12)", padding: "2px 8px", borderRadius: 20, whiteSpace: "nowrap" }}>📍 On</span>
                        : <span style={{ fontSize: 12, color: "#b0a898" }}>Off</span>}
                    </td>
                    <td style={td}>
                      <button className="btn-ghost" style={{ fontSize: 12, whiteSpace: "nowrap" }} onClick={() => setModal(emp)}>HR Settings</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {modal && (
        <HrSettingsModal
          emp={modal}
          onSaved={() => { setModal(null); load(); showToast("Employee HR settings updated."); }}
          onClose={() => setModal(null)}
        />
      )}
    </div>
  );
}

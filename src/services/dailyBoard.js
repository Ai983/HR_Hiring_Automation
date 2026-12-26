// ─────────────────────────────────────────────────────────────────────────────
// The daily attendance board, as a pure function: no Supabase, no React.
//
// WHO IS ON IT
// Everyone on the master list — every active row of the company employee
// master (the Hub's Employee Management; hr.employees is a view of it). The
// board used to list only "people who punched in the last 14 days", which hid
// exactly the people HR most needs to see: someone who stopped punching dropped
// off the board a fortnight later, and someone who never started was never on
// it. In December 2026 that was 22 of 74 people.
//
// So every active person gets exactly one row and one state, and the states add
// up to the master list:
//
//   in        checked in, no check-out yet
//   done      checked out (or marked present by HR for that day)
//   not_in    expected to punch and has not          ← the list to chase
//   on_leave  approved or requested leave covers the day
//   off       Sunday / holiday for this person
//   exempt    this login does not mark attendance at all (directors, shared
//             office logins, the second login of someone who punches on their
//             personal one). Set per person in Employees → HR Settings.
//
// It lives here, away from attendanceService, so it can be checked without a
// database: `npm run attendance:verify-daily-board`.
// ─────────────────────────────────────────────────────────────────────────────

// hr.attendance_day.day_status values, grouped by what they mean for the board.
// Leave: the leave types of hr.leave_requests (the view copies the type into
// day_status when there is no punch), which are also what HR can set a day to
// in Attendance Fix.
const LEAVE_DAY_STATUS   = new Set(["casual", "emergency", "sick", "half_day", "short_leave", "uninformed"]);
const OFF_DAY_STATUS     = new Set(["week_off", "holiday"]);
// A punch-less day HR set to one of these in Attendance Fix counts as attended.
const ATTENDED_DAY_STATUS = new Set(["present", "late", "half_day", "short_leave"]);

/** Calendar date in IST ("YYYY-MM-DD") of a timestamp. */
export function istDateOf(ts) {
  if (!ts) return null;
  return new Date(new Date(ts).getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const dayDiff = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

/**
 * @param {object}   o
 * @param {string}   o.date         the IST day being looked at, "YYYY-MM-DD"
 * @param {object[]} o.employees    rows of hr.employees (active and removed)
 * @param {object[]} o.profiles     rows of hr.employee_profile: employee_id, attendance_required, works_sunday
 * @param {object[]} o.days         rows of hr.attendance_day for `date`
 * @param {number[]} o.weekendDows  hr.attendance_settings.weekend_dows (0 = Sunday)
 * @param {boolean}  o.isHoliday    `date` is in hr.holidays
 * @param {object[]} o.lastPunches  rows of hr.attendance_last_punch(): employee_id, last_at, source
 */
export function buildDailyBoard({ date, employees = [], profiles = [], days = [], weekendDows = [0], isHoliday = false, lastPunches = [] }) {
  const profileBy = new Map(profiles.map((p) => [p.employee_id, p]));
  const lastBy    = new Map(lastPunches.map((p) => [p.employee_id, p]));
  // Old Google-Form names with no Hub login (subject_kind 'roster') cannot punch
  // and are not on the master list, so they never belong on this board.
  const dayBy = new Map(days.filter((d) => d.subject_kind === "employee").map((d) => [d.subject_id, d]));
  const isWeekend = weekendDows.includes(new Date(`${date}T00:00:00Z`).getUTCDay());

  const toRow = (e, removed) => {
    const d = dayBy.get(e.id) || null;
    const p = profileBy.get(e.id) || null;
    const required = p?.attendance_required !== false;
    const punched  = !!(d?.in_at || d?.out_at);
    // HR overrode the day in Attendance Fix; day_status is then their ruling.
    const hrMarked = d?.source === "regularized" ? d.day_status : null;

    let state;
    if (d?.in_at) state = d.out_at ? "done" : "in";
    // A check-out with no check-in still means they were at work that day.
    else if (d?.out_at) state = "done";
    else if (hrMarked && ATTENDED_DAY_STATUS.has(hrMarked)) state = "done";
    else if (d?.leave_type || LEAVE_DAY_STATUS.has(d?.day_status)) state = "on_leave";
    else if (!required) state = "exempt";
    // People with no row for the day (never punched, or not since their last
    // record) get no day_status from the view, so the week-off test is repeated
    // here with the same two inputs the view uses.
    else if (OFF_DAY_STATUS.has(d?.day_status) || isHoliday || (isWeekend && !p?.works_sunday)) state = "off";
    else state = "not_in";

    const last = lastBy.get(e.id) || null;
    const lastDate = istDateOf(last?.last_at);
    return {
      subject_id: e.id,
      full_name: (e.full_name || "").trim(),
      employee_code: e.employee_code || null,
      designation: e.designation || null,
      department: e.department || null,
      phone: e.phone || null,
      email: e.email || null,
      removed,
      state,
      punched,
      late: d?.day_status === "late",
      hr_marked: hrMarked,
      off_reason: state !== "off" ? null : (d?.day_status === "holiday" || isHoliday) ? "holiday" : "week_off",
      in_at: d?.in_at ?? null,
      out_at: d?.out_at ?? null,
      worked_minutes: d?.worked_minutes ?? null,
      ot_minutes: d?.ot_minutes ?? null,
      site_name: d?.site_name ?? null,
      flagged: d?.any_unverified === true,
      leave_type: d?.leave_type ?? (LEAVE_DAY_STATUS.has(d?.day_status) ? d.day_status : null),
      leave_pending: d?.leave_status === "pending",
      day_status: d?.day_status ?? null,
      last_punch_at: last?.last_at ?? null,
      last_punch_date: lastDate,
      last_punch_source: last?.source ?? null,
      // Whole days between the last punch and the day on screen. Null = never.
      days_since_punch: lastDate ? dayDiff(lastDate, date) : null,
    };
  };

  const master = employees.filter((e) => e.is_active);
  // Someone added to the master list after the day on screen was not there to
  // punch on it. Counting them "not punched" would be wrong; they are left out
  // and reported as a number.
  const joinedLater = master.filter((e) => !dayBy.has(e.id) && istDateOf(e.created_at) > date);
  const later = new Set(joinedLater.map((e) => e.id));

  const rows = master.filter((e) => !later.has(e.id)).map((e) => toRow(e, false));

  // Looking back at an old date: people since removed still punched that day.
  // They are shown (the day's record should not lose them) but kept out of the
  // master-list arithmetic.
  const removedRows = employees
    .filter((e) => !e.is_active && (dayBy.get(e.id)?.in_at || dayBy.get(e.id)?.out_at))
    .map((e) => toRow(e, true));

  const byIn   = (a, b) => (a.in_at || a.out_at || "9").localeCompare(b.in_at || b.out_at || "9") || a.full_name.localeCompare(b.full_name);
  const byName = (a, b) => a.full_name.localeCompare(b.full_name);
  // Not punched: most recent punchers first (they most likely just forgot),
  // then the long-absent, then people who have never punched.
  const byLast = (a, b) => (b.last_punch_at || "").localeCompare(a.last_punch_at || "") || byName(a, b);

  const pick = (state, sort) => rows.filter((r) => r.state === state).sort(sort);
  const groups = {
    not_in:   pick("not_in", byLast),
    in:       pick("in", byIn),
    done:     pick("done", byIn),
    on_leave: pick("on_leave", byName),
    off:      pick("off", byName),
    exempt:   pick("exempt", byName),
    removed:  removedRows.sort(byIn),
  };

  const punched = groups.in.length + groups.done.length;
  return {
    date,
    groups,
    rows: [...groups.not_in, ...groups.in, ...groups.done, ...groups.on_leave, ...groups.off, ...groups.exempt],
    counts: {
      master: master.length,
      // Everyone HR would expect a punch from on this day.
      expected: punched + groups.not_in.length,
      punched,
      in: groups.in.length,
      done: groups.done.length,
      not_in: groups.not_in.length,
      on_leave: groups.on_leave.length,
      off: groups.off.length,
      exempt: groups.exempt.length,
      late: rows.filter((r) => r.late).length,
      flagged: rows.filter((r) => r.flagged).length,
      joined_later: joinedLater.length,
      removed_punched: removedRows.length,
    },
  };
}

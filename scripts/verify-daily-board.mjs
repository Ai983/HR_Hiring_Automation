// ============================================================================
// verify-daily-board.mjs
//
// Acceptance test for the Daily Attendance board. There is no test runner in
// this repo, so this is the thing that gets run:
//
//   npm run attendance:verify-daily-board
//
// It drives the SAME function the panel uses (services/dailyBoard.js) over a
// small made-up company, one person per rule. No database, no real names.
//
// The rule being protected: every active person on the master list lands in
// exactly one group, so the groups add up to the master list and nobody can
// silently fall off the board. That was the bug in the old board, which only
// listed people who had punched in the last 14 days.
// ============================================================================

import { buildDailyBoard, istDateOf } from "../src/services/dailyBoard.js";

let failures = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${ok ? "" : `\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`}`);
}

const DATE = "2026-12-24";            // a Thursday
const emp = (id, full_name, extra = {}) => ({
  id, full_name, employee_code: `T-${id}`, designation: "Tester", department: "QA",
  phone: null, email: `${id}@example.com`, is_active: true, created_at: "2026-01-05T04:00:00Z", ...extra,
});
const day = (subject_id, extra = {}) => ({
  subject_id, subject_kind: "employee", work_date: DATE, in_at: null, out_at: null,
  day_status: "absent", source: "none", leave_type: null, leave_status: null,
  worked_minutes: null, ot_minutes: null, site_name: null, any_unverified: false, ...extra,
});
const IN = "2026-12-24T03:40:00Z";    // 09:10 IST
const OUT = "2026-12-24T12:50:00Z";   // 18:20 IST

const employees = [
  emp("in", "Asha In"),
  emp("done", "Bala Done"),
  emp("late", "Chetan Late"),
  emp("outonly", "Dev OutOnly"),
  emp("forgot", "Esha Forgot"),              // punched yesterday, not today
  emp("gone", "Farid Gone"),                 // last punch three weeks ago: no day row at all
  emp("never", "Gita Never"),                // never punched
  emp("leave", "Hari Leave"),
  emp("pending", "Indu Pending"),
  emp("director", "Jai Director"),           // does not mark attendance
  emp("exemptpunch", "Kiran ExemptPunched"), // exempt, but did punch
  emp("hrpresent", "Lata HrPresent"),        // no punch, HR marked the day present
  emp("new", "Mona New", { created_at: "2026-12-26T05:00:00Z" }),   // added after the day on screen
  emp("left", "Nitin Left", { is_active: false }),                  // removed since, punched that day
  emp("leftquiet", "Omar LeftQuiet", { is_active: false }),         // removed, did not punch that day
];
const profiles = [
  { employee_id: "director", attendance_required: false, works_sunday: false },
  { employee_id: "exemptpunch", attendance_required: false, works_sunday: false },
  { employee_id: "forgot", attendance_required: true, works_sunday: true },
];
const days = [
  day("in", { in_at: IN, day_status: "present", source: "portal", site_name: "Head Office" }),
  day("done", { in_at: IN, out_at: OUT, day_status: "present", source: "portal", worked_minutes: 550, ot_minutes: 10 }),
  day("late", { in_at: "2026-12-24T05:00:00Z", day_status: "late", source: "portal", any_unverified: true }),
  day("outonly", { out_at: OUT, day_status: "present", source: "portal" }),
  day("forgot"),
  day("leave", { day_status: "sick", leave_type: "sick", leave_status: "approved" }),
  day("pending", { day_status: "casual", leave_type: "casual", leave_status: "pending" }),
  day("exemptpunch", { in_at: IN, out_at: OUT, day_status: "present", source: "portal" }),
  day("hrpresent", { day_status: "present", source: "regularized" }),
  day("left", { in_at: IN, out_at: OUT, day_status: "present", source: "portal" }),
  day("leftquiet"),
  // An old Google Form name with no login: must never appear on the board.
  { ...day("roster-1", { in_at: IN, day_status: "present", source: "import" }), subject_kind: "roster" },
];
const lastPunches = [
  { employee_id: "in", last_at: IN, source: "portal" },
  { employee_id: "forgot", last_at: "2026-12-23T04:00:00Z", source: "portal" },
  { employee_id: "gone", last_at: "2026-12-03T04:00:00Z", source: "import" },
];

console.log("\nA working Thursday");
const b = buildDailyBoard({ date: DATE, employees, profiles, days, weekendDows: [0], isHoliday: false, lastPunches });
const names = (rows) => rows.map((r) => r.subject_id);
check("still checked in", names(b.groups.in), ["in", "late"]);
check("completed (out-only and HR-marked count)", names(b.groups.done).sort(), ["done", "exemptpunch", "hrpresent", "outonly"]);
check("not punched, most recent puncher first, never last", names(b.groups.not_in), ["forgot", "gone", "never"]);
check("on leave (approved and requested)", names(b.groups.on_leave), ["leave", "pending"]);
check("requested leave is flagged as not yet approved", b.groups.on_leave.map((r) => r.leave_pending), [false, true]);
check("do not mark attendance", names(b.groups.exempt), ["director"]);
check("nobody on week off", names(b.groups.off), []);
check("removed since, but punched that day", names(b.groups.removed), ["left"]);
check("late count", b.counts.late, 1);
check("GPS-flagged count", b.counts.flagged, 1);
check("HR-marked day carries the ruling", b.groups.done.find((r) => r.subject_id === "hrpresent").hr_marked, "present");
check("last punch: yesterday", b.groups.not_in[0].days_since_punch, 1);
check("last punch: three weeks ago, from the Google Form", [b.groups.not_in[1].days_since_punch, b.groups.not_in[1].last_punch_source], [21, "import"]);
check("last punch: never", b.groups.not_in[2].days_since_punch, null);
check("master list = every active person", b.counts.master, 13);
check("added after this date is left out, and counted", b.counts.joined_later, 1);
check("nobody falls off: groups add up to the master list",
  b.counts.punched + b.counts.not_in + b.counts.on_leave + b.counts.off + b.counts.exempt + b.counts.joined_later, b.counts.master);
check("each master-list person appears once", new Set(names(b.rows)).size, b.rows.length);
check("the roster name and the quiet leaver are nowhere", names([...b.rows, ...b.groups.removed]).filter((x) => x === "roster-1" || x === "leftquiet"), []);

console.log("\nA Sunday (week off unless the person works Sundays)");
const SUN = "2026-12-20";
const s = buildDailyBoard({
  date: SUN, employees, profiles, weekendDows: [0], isHoliday: false, lastPunches: [],
  days: [{ ...day("in", { in_at: "2026-12-20T03:40:00Z", day_status: "week_off", source: "portal" }), work_date: SUN },
         { ...day("done", { day_status: "week_off" }), work_date: SUN }],
});
check("someone who came in on Sunday shows as punched", names(s.groups.in), ["in"]);
check("the Sunday worker who did not punch is chased", names(s.groups.not_in), ["forgot"]);
check("everyone else is on week off, not 'not punched'", s.counts.off, 8);
check("exempt stays exempt", names(s.groups.exempt).sort(), ["director", "exemptpunch"]);
check("Sunday adds up", s.counts.punched + s.counts.not_in + s.counts.on_leave + s.counts.off + s.counts.exempt + s.counts.joined_later, s.counts.master);

console.log("\nA holiday");
const h = buildDailyBoard({ date: DATE, employees, profiles, days: [], weekendDows: [0], isHoliday: true, lastPunches: [] });
check("nobody is 'not punched' on a holiday", h.counts.not_in, 0);
check("they are shown as on holiday", [...new Set(h.groups.off.map((r) => r.off_reason))], ["holiday"]);

console.log("\nDates");
check("a 23:50 IST punch belongs to that IST day", istDateOf("2026-12-24T18:20:00Z"), "2026-12-24");
check("a 00:10 IST punch belongs to the next IST day", istDateOf("2026-12-24T18:40:00Z"), "2026-12-25");

console.log(failures === 0 ? "\nPASS — the daily board accounts for everyone on the master list.\n" : `\nFAIL — ${failures} check(s) failed.\n`);
process.exit(failures === 0 ? 0 : 1);

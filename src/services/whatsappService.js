// ─────────────────────────────────────────────────────────────────────────────
// WHATSAPP NOTIFICATIONS (PlumbLine in-house gateway, via the Hub function)
// Sends automated WhatsApp messages for attendance check-in/out and leave
// requests. The browser never talks to the gateway: it calls the Hub edge
// function `hr-wa-notify` with the employee id + message, and the function looks
// up the number and holds the gateway key (it used to sit in this file, public).
// ─────────────────────────────────────────────────────────────────────────────

import { LEAVE_TYPES, APPROVERS } from "../leaveConfig.js";
import { supabase } from "../supabaseClient.js";

// Low-level send. Never throws — notifications must never break the core flow.
// Returns { success, error?, msgId? }. The server allows a normal employee to
// notify only themselves; HR admins may notify any active employee.
export async function sendWhatsApp(employeeId, message) {
  if (!employeeId) return { success: false, error: "no employee id" };
  if (!supabase) return { success: false, error: "not connected" };
  try {
    const { data, error } = await supabase.functions.invoke("hr-wa-notify", {
      body: { employee_id: employeeId, message },
    });
    if (error) return { success: false, error: error.message || String(error) };
    if (!data?.success) return { success: false, error: data?.error || "send failed" };
    return { success: true, msgId: data.msgId };
  } catch (e) {
    return { success: false, error: e?.message || String(e) };
  }
}

// ─── formatting helpers ──────────────────────────────────────────────────────

function fmtTime(date) {
  return date.toLocaleTimeString("en-IN", {
    hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata",
  });
}
function fmtDateHuman(iso) {
  if (!iso) return "—";
  const d = new Date(iso + "T00:00:00");
  if (isNaN(d)) return iso;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}
function leaveTypeLabel(value) {
  return LEAVE_TYPES.find((t) => t.value === value)?.label || value;
}
function approver(value) {
  return APPROVERS.find((a) => a.value === value) || null;
}
function dayWord(n) {
  return Number(n) === 1 ? "day" : "days";
}

// ─── ATTENDANCE ──────────────────────────────────────────────────────────────

// Fire-and-forget confirmation to the employee after a check-in / check-out.
//   type: "check_in" | "check_out"
export async function notifyAttendance(employee, { type, time, status, address }) {
  if (!employee?.phone) return { success: false, error: "employee has no phone" };
  const isIn = type === "check_in";
  const when = fmtTime(time instanceof Date ? time : new Date(time));
  const statusLine = isIn
    ? `Status: ${status === "late" ? "⚠️ Late" : "✅ Present"}`
    : "Have a great day! 👋";

  const message =
    `${isIn ? "✅ *Attendance — Checked IN*" : "🏁 *Attendance — Checked OUT*"}\n\n` +
    `Hi ${employee.full_name}, your ${isIn ? "check-in" : "check-out"} has been recorded.\n\n` +
    `🕒 Time: ${when}\n` +
    (address ? `📍 Location: ${address}\n` : "") +
    `${statusLine}\n\n` +
    `— Hagerstone HR`;

  return sendWhatsApp(employee.id, message);
}

// ─── LEAVE ───────────────────────────────────────────────────────────────────

// Confirm to the EMPLOYEE that their leave request was submitted.
//
// Approvers are deliberately NOT messaged on WhatsApp. Leave requests reach
// management through the email trail instead (notify-leave-email → ea@, hr@
// and systems@, every request, no routing), so Dhruv and Bhaskar are not pinged
// personally each time someone applies. Do not re-add an approver send here
// without checking that decision still holds.
//   req: { request_to, leave_type, reason, start_date, end_date,
//          total_days, paid_days, unpaid_days }
export async function notifyLeaveRequest(employee, req) {
  const appr = approver(req.request_to);
  const typeLabel = leaveTypeLabel(req.leave_type);
  const dateRange =
    req.start_date === req.end_date
      ? fmtDateHuman(req.start_date)
      : `${fmtDateHuman(req.start_date)} → ${fmtDateHuman(req.end_date)}`;
  const total = req.total_days;

  // Confirmation to the employee.
  const employeeMsg =
    `📨 *Leave Request Submitted*\n\n` +
    `Hi ${employee.full_name}, your leave request has been sent to ` +
    `${appr ? appr.label : "your approver"} for approval.\n\n` +
    `📝 Type: ${typeLabel}\n` +
    `📅 Dates: ${dateRange}\n` +
    `⏳ Duration: ${total} ${dayWord(total)}\n\n` +
    `You'll be informed once it's reviewed.\n` +
    `— Hagerstone HR`;

  const tasks = [];
  if (employee?.phone) tasks.push(sendWhatsApp(employee.id, employeeMsg));

  const results = await Promise.all(tasks);
  return results;
}

// Tell the EMPLOYEE their leave was approved or rejected — the other half of the
// promise notifyLeaveRequest makes ("You'll be informed once it's reviewed").
// Fired from the admin panel the moment EA saves a decision.
//
// `employee` here is the joined employees row off the leave record, so `phone`
// comes from the database rather than client auth state — the apply path reads
// it from a context that back-fills asynchronously and can still be empty.
//   req:      the leave_requests row (leave_type, start_date, end_date, total_days)
//   decision: { status: "approved" | "rejected", admin_notes, reviewed_by }
export async function notifyLeaveDecision(employee, req, { status, admin_notes, reviewed_by }) {
  if (!employee?.phone) return { success: false, error: "employee has no phone" };

  const approved = status === "approved";
  const typeLabel = leaveTypeLabel(req.leave_type);
  const dateRange =
    req.start_date === req.end_date
      ? fmtDateHuman(req.start_date)
      : `${fmtDateHuman(req.start_date)} → ${fmtDateHuman(req.end_date)}`;
  const total = req.total_days;
  const note = String(admin_notes || "").trim();

  const message =
    `${approved ? "✅ *Leave Approved*" : "❌ *Leave Rejected*"}\n\n` +
    `Hi ${employee.full_name}, your leave request has been ` +
    `${approved ? "approved" : "rejected"}.\n\n` +
    `📝 Type: ${typeLabel}\n` +
    `📅 Dates: ${dateRange}\n` +
    `⏳ Duration: ${total} ${dayWord(total)}\n` +
    (reviewed_by ? `👤 Reviewed by: ${reviewed_by}\n` : "") +
    (note ? `🗒️ Note: ${note}\n` : "") +
    `\n— Hagerstone HR`;

  return sendWhatsApp(req.employee_id, message);
}

// ─────────────────────────────────────────────────────────────────────
// Daily Progress Report (DPR) — form shape and validation.
//
// Pure functions, no network and no React, so the portal and a Node script
// can both run them. This is what makes the popup helpful; it is NOT the
// control. hr.dpr_checkout() validates every field again on the server
// (migration 20261229120000) and is the only thing that can save a report.
// ─────────────────────────────────────────────────────────────────────

export const DPR_TEXT_MAX = 4000;
export const DPR_COUNT_MAX = 100000;

/** A blank form. Manpower starts at "0": inputs hold text so that "2.5" or
 *  "-1" can be shown back to the person with an error instead of silently
 *  becoming a different number. */
export function emptyDprForm(type) {
  return type === "office"
    ? { office_work: "" }
    : {
        on_roll_manpower: "0",
        off_roll_manpower: "0",
        todays_target: "",
        todays_achievement: "",
        downfall: "",
        procurement: "",
      };
}

function countError(raw) {
  const s = String(raw ?? "").trim();
  if (s === "") return "Enter a number (0 if none).";
  if (!/^\d+$/.test(s)) return "Whole numbers only — no decimals or negative values.";
  if (Number(s) > DPR_COUNT_MAX) return "That number is too large.";
  return null;
}

function textError(raw) {
  const s = String(raw ?? "").trim();
  if (s === "") return "This is required.";
  if (s.length > DPR_TEXT_MAX) return `Keep this under ${DPR_TEXT_MAX} characters.`;
  return null;
}

/**
 * Check a form. Returns { ok, errors, payload }:
 *   errors  — { field: message } for every invalid field
 *   payload — what attendance-punch sends on as `dpr` (only when ok)
 */
export function validateDprForm(type, form) {
  const f = form || {};
  const errors = {};

  if (type === "office") {
    const e = textError(f.office_work);
    if (e) errors.office_work = e;
    const ok = Object.keys(errors).length === 0;
    return { ok, errors, payload: ok ? { type: "office", office_work: f.office_work.trim() } : null };
  }

  for (const k of ["on_roll_manpower", "off_roll_manpower"]) {
    const e = countError(f[k]);
    if (e) errors[k] = e;
  }
  for (const k of ["todays_target", "todays_achievement", "downfall"]) {
    const e = textError(f[k]);
    if (e) errors[k] = e;
  }
  // Procurement is optional; only its length is checked.
  if (String(f.procurement ?? "").trim().length > DPR_TEXT_MAX) {
    errors.procurement = `Keep this under ${DPR_TEXT_MAX} characters.`;
  }

  const ok = Object.keys(errors).length === 0;
  return {
    ok,
    errors,
    payload: ok
      ? {
          type: "site",
          on_roll_manpower: Number(String(f.on_roll_manpower).trim()),
          off_roll_manpower: Number(String(f.off_roll_manpower).trim()),
          todays_target: f.todays_target.trim(),
          todays_achievement: f.todays_achievement.trim(),
          downfall: f.downfall.trim(),
          procurement: String(f.procurement ?? "").trim(),
        }
      : null,
  };
}

/**
 * What the check-out button needs to know.
 *   status — { state: "loading" | "error" | "ready", enabled, type, submitted }
 * A status that is not "ready" BLOCKS check-out: if we could not find out
 * whether a report is due, we never assume it is not.
 */
export function dprGate({ nextAction, status, confirmed, form }) {
  if (nextAction !== "check_out") return { applies: false, blocked: false, needed: false, complete: false };
  if (!status || status.state !== "ready") {
    return { applies: true, blocked: true, needed: false, complete: false, unknown: true };
  }
  const needed = !!status.enabled && !status.submitted;
  const complete = needed && !!confirmed && validateDprForm(status.type, form).ok;
  return { applies: !!status.enabled, blocked: needed && !complete, needed, complete };
}

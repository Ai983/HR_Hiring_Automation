import { supabase } from "../supabaseClient.js";

// ─────────────────────────────────────────────────────────────────────
// Daily Progress Report (DPR) — what the attendance portal asks the server.
//
// There is deliberately no "save DPR" call here. A report is saved only
// together with the check-out, inside the attendance-punch function
// (hr.dpr_checkout), so there is never a report without a check-out or a
// check-out without its report.
// ─────────────────────────────────────────────────────────────────────

/**
 * Is a DPR due from me today?  → { dpr_enabled, dpr_type, report_date, submitted }
 * THROWS when the answer could not be fetched. Callers must treat that as
 * "unknown" and keep check-out blocked — never as "not required". (A server
 * without the DPR function answers "not enabled"; see below.)
 */
export async function fetchDprStatus() {
  const { data, error } = await supabase.rpc("dpr_my_status");
  // The one failure that is an answer: the function does not exist, so the DPR
  // module is not installed (before the SQL, or after a rollback). Where the
  // module is installed the server enforces it, whatever this screen decides.
  if (error && (error.code === "PGRST202" || error.code === "42883")) {
    return { dpr_enabled: false, dpr_type: null, submitted: false };
  }
  if (error) throw new Error(error.message || "Could not check your DPR status.");
  if (!data || typeof data.dpr_enabled !== "boolean") throw new Error("Could not check your DPR status.");
  return data;
}

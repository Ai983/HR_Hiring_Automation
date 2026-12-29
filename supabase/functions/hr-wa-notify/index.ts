// ============================================================
// hr-wa-notify — send one HireFlow WhatsApp notification (attendance check-in/out,
// leave submitted, leave decided) through the company WhatsApp gateway.
//
// Why: the browser used to call the gateway itself, so the gateway key sat in the
// public JavaScript. Now the key lives only in this function's env (WA_GATEWAY_KEY).
//
// Body: { employee_id, message }. The phone number is looked up HERE, never sent by
// the browser. Rules:
//   - caller must be signed in and be an HR employee (hr.my_employee_id()) or an HR admin
//   - a normal employee may only notify themselves
//   - an HR admin (hr.is_hr_admin()) may notify any active employee
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, WA_GATEWAY_URL,
//      WA_GATEWAY_KEY, optional WA_GATEWAY_SESSION (default "hagerstone-biz").
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const MAX_MESSAGE = 2000;

// Indian mobile → "91XXXXXXXXXX" (the gateway's form). Same rules as the old browser code.
function normalizeNumber(raw: unknown): string | null {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (!d) return null;
  if (d.length === 10) d = "91" + d;
  else if (d.length === 11 && d.startsWith("0")) d = "91" + d.slice(1);
  else if (d.length === 13 && d.startsWith("91")) d = d.slice(0, 12);
  return d.length === 12 && d.startsWith("91") ? d : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ success: false, error: "POST only" }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const gateway = (Deno.env.get("WA_GATEWAY_URL") ?? "").replace(/\/+$/, "");
    const gatewayKey = Deno.env.get("WA_GATEWAY_KEY") ?? "";
    const session = Deno.env.get("WA_GATEWAY_SESSION") || "hagerstone-biz";
    if (!gateway || !gatewayKey) return json({ success: false, error: "WhatsApp gateway not configured" }, 500);

    // ── Who is calling ──
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) return json({ success: false, error: "Not signed in." }, 401);
    const asUser = createClient(url, anonKey, {
      global: { headers: { Authorization: authHeader } },
      db: { schema: "hr" },
      auth: { persistSession: false },
    });
    const { data: { user } } = await asUser.auth.getUser();
    if (!user) return json({ success: false, error: "Not signed in." }, 401);

    // ── What to send ──
    const body = await req.json().catch(() => ({}));
    const employeeId = String(body?.employee_id ?? "").trim();
    const message = typeof body?.message === "string" ? body.message.trim() : "";
    if (!employeeId || !message) return json({ success: false, error: "employee_id and message are required." }, 400);
    if (message.length > MAX_MESSAGE) return json({ success: false, error: "Message too long." }, 400);

    // ── May this caller notify that employee? ──
    const [mine, admin] = await Promise.all([asUser.rpc("my_employee_id"), asUser.rpc("is_hr_admin")]);
    const myId = mine.data == null ? "" : String(mine.data);
    const isAdmin = admin.data === true;
    if (!isAdmin && (!myId || myId !== employeeId)) {
      return json({ success: false, error: "You can only send notifications to yourself." }, 403);
    }

    // ── Look up the number on the server ──
    const svc = createClient(url, serviceKey, { db: { schema: "hr" }, auth: { persistSession: false } });
    const { data: emp, error } = await svc
      .from("employees")
      .select("phone, is_active")
      .eq("id", employeeId)
      .maybeSingle();
    if (error) return json({ success: false, error: error.message }, 500);
    if (!emp || emp.is_active === false) return json({ success: false, error: "Employee not found or inactive." }, 404);
    const to = normalizeNumber(emp.phone);
    if (!to) return json({ success: false, error: "Employee has no valid phone number." }, 422);

    // ── Send ──
    const res = await fetch(`${gateway}/maytapi/hagerstone/${session}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-maytapi-key": gatewayKey },
      body: JSON.stringify({ to_number: to, type: "text", message }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || out?.success === false) {
      console.error("[hr-wa-notify] gateway refused", { status: res.status, message: out?.message });
      return json({ success: false, error: out?.message || `gateway HTTP ${res.status}` }, 502);
    }
    return json({ success: true, msgId: out?.data?.msgId ?? null });
  } catch (e) {
    console.error("[hr-wa-notify]", e);
    return json({ success: false, error: e instanceof Error ? e.message : String(e) }, 500);
  }
});

import { supabase } from "../supabaseClient.js";
import { haversine } from "../lib/geofence.js";

// ─── GEOFENCE SITES (admin CRUD) ─────────────────────────────────────────────

export async function fetchGeofences({ activeOnly = false } = {}) {
  let q = supabase.from("geofence_settings").select("*").order("site_name", { ascending: true });
  if (activeOnly) q = q.eq("active", true);
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
}

export async function createGeofence(site) {
  const { data, error } = await supabase
    .from("geofence_settings")
    .insert({
      site_id:       site.site_id?.trim() || null,
      site_name:     site.site_name.trim(),
      latitude:      Number(site.latitude),
      longitude:     Number(site.longitude),
      radius_meters: Number(site.radius_meters) || 200,
      active:        site.active ?? true,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateGeofence(id, updates) {
  const patch = {};
  if (updates.site_id       !== undefined) patch.site_id       = updates.site_id?.trim() || null;
  if (updates.site_name     !== undefined) patch.site_name     = updates.site_name.trim();
  if (updates.latitude      !== undefined) patch.latitude      = Number(updates.latitude);
  if (updates.longitude     !== undefined) patch.longitude     = Number(updates.longitude);
  if (updates.radius_meters !== undefined) patch.radius_meters = Number(updates.radius_meters);
  if (updates.active        !== undefined) patch.active        = updates.active;

  const { data, error } = await supabase
    .from("geofence_settings")
    .update(patch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function deleteGeofence(id) {
  const { error } = await supabase.from("geofence_settings").delete().eq("id", id);
  if (error) throw error;
}

// ─── PINGS (client insert — advisory tracking data, §2a) ─────────────────────

export async function insertPing({ employee_id, latitude, longitude, accuracy, address, site_name }) {
  if (!supabase) return;
  const { error } = await supabase.from("location_tracking").insert({
    employee_id,
    latitude:  latitude ?? null,
    longitude: longitude ?? null,
    accuracy:  accuracy ?? null,
    address:   address ?? null,
    site_name: site_name ?? null,
  });
  if (error) throw error;
}

// ─── LIVE: latest ping per tracked employee within N minutes ─────────────────

export async function fetchLive({ staleMinutes = 30 } = {}) {
  const since = new Date(Date.now() - staleMinutes * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from("location_tracking")
    .select("*, employees ( employee_code, full_name, department, designation, track_location )")
    .gte("captured_at", since)
    .order("captured_at", { ascending: false });
  if (error) throw error;

  // Keep only the newest ping per employee, and only tracked employees.
  const seen = new Map();
  for (const row of data || []) {
    if (!seen.has(row.employee_id)) {
      seen.set(row.employee_id, {
        ...row,
        minutes_ago: Math.round((Date.now() - new Date(row.captured_at).getTime()) / 60000),
      });
    }
  }
  // Order: GPS_OFF first, then Outside, then on-site.
  const rank = (s) => (s === "GPS_OFF" ? 0 : s === "Outside" ? 1 : 2);
  return [...seen.values()].sort((a, b) => rank(a.site_name) - rank(b.site_name));
}

// ─── LATEST: last-known ping per tracked employee within horizon (team map) ──

export async function fetchLatest({ horizonDays = 7, staleMinutes = 15 } = {}) {
  // The database returns one row per person (hr.location_latest, see
  // supabase/location-latest.sql). Downloading every row and picking the newest
  // here stops working once there are more than 1000 rows in the window, because
  // the API never returns more than 1000 rows per request.
  const { data, error } = await supabase
    .rpc("location_latest", { p_days: horizonDays, p_with_position: true })
    .select("*, employees ( employee_code, full_name, department, designation, track_location )")
    .order("captured_at", { ascending: false });
  if (error) throw error;

  const seen = new Map();
  for (const row of data || []) {
    if (!seen.has(row.employee_id)) {
      const ageMs = Date.now() - new Date(row.captured_at).getTime();
      seen.set(row.employee_id, { ...row, live: ageMs <= staleMinutes * 60 * 1000 });
    }
  }
  return [...seen.values()];
}

// ─── EVERYONE: one row per active person, with or without a location ─────────
//
// The other screens only show people who sent a point lately. This one starts from
// the staff list, so a person whose location is off, or who never opened the Hub,
// is on the page too and cannot be missed.

export async function fetchEveryone({ days = 30 } = {}) {
  const [emps, last, lastPlace] = await Promise.all([
    supabase.from("employees").select("id, employee_code, full_name, department, designation").eq("is_active", true).order("full_name", { ascending: true }),
    // newest row per person, including "location off" rows
    supabase.rpc("location_latest", { p_days: days, p_with_position: false }),
    // newest row per person that has a real position
    supabase.rpc("location_latest", { p_days: days, p_with_position: true }),
  ]);
  if (emps.error) throw emps.error;
  if (last.error) throw last.error;
  if (lastPlace.error) throw lastPlace.error;

  const newest = new Map((last.data || []).map((r) => [r.employee_id, r]));
  const placed = new Map((lastPlace.data || []).map((r) => [r.employee_id, r]));
  const now = Date.now();
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);

  return (emps.data || []).map((e) => {
    const n = newest.get(e.id) || null;
    const p = placed.get(e.id) || null;
    const off = !!n && (n.site_name === "GPS_OFF" || n.latitude == null);
    const seenAt = n ? new Date(n.captured_at).getTime() : null;
    return {
      ...e,
      // "never" = nothing in the window, "off" = the phone has location switched off for the Hub,
      // "outside" = away from every company site, "site" = at a company site
      state: !n ? "never" : off ? "off" : n.site_name === "Outside" ? "outside" : "site",
      seen_at: n ? n.captured_at : null,
      minutes_ago: seenAt == null ? null : Math.max(0, Math.round((now - seenAt) / 60000)),
      today: seenAt != null && seenAt >= dayStart.getTime(),
      site_name: n ? n.site_name : null,
      source: n ? n.source || "attendance" : null,
      accuracy: !off && n ? n.accuracy : null,
      // where the person was last really seen (for a person whose location is off now, this is older)
      place: p ? { latitude: p.latitude, longitude: p.longitude, site_name: p.site_name, captured_at: p.captured_at, address: p.address } : null,
    };
  });
}

// ─── DAY: each person's location for the Daily Attendance page ───────────────
//
// Returns a Map: employee id -> { state, site_name, seen_at, source, accuracy, place }.
//   today      -> the last known location of each person (looks back 30 days)
//   a past day -> the last location recorded on that day (India time)
// A person with nothing is simply not in the Map.

const describe = (n, p) => {
  const off = n.site_name === "GPS_OFF" || n.latitude == null;
  return {
    state: off ? "off" : n.site_name === "Outside" ? "outside" : "site",
    site_name: n.site_name,
    seen_at: n.captured_at,
    source: n.source || "attendance",
    accuracy: off ? null : n.accuracy,
    place: p ? { latitude: p.latitude, longitude: p.longitude, site_name: p.site_name, captured_at: p.captured_at } : null,
  };
};

export async function fetchDayLocations(date, { isToday = false } = {}) {
  const out = new Map();
  if (!supabase) return out;

  if (isToday) {
    const [last, lastPlace] = await Promise.all([
      supabase.rpc("location_latest", { p_days: 30, p_with_position: false }),
      supabase.rpc("location_latest", { p_days: 30, p_with_position: true }),
    ]);
    if (last.error) throw last.error;
    if (lastPlace.error) throw lastPlace.error;
    const placed = new Map((lastPlace.data || []).map((r) => [r.employee_id, r]));
    for (const n of last.data || []) out.set(n.employee_id, describe(n, placed.get(n.employee_id) || null));
    return out;
  }

  // A past day: read that day's rows newest first, a page at a time (the API gives
  // at most 1000 rows per request), and keep the newest row per person.
  const newest = new Map();
  const placed = new Map();
  for (let page = 0; page < 10; page++) {
    const { data, error } = await supabase
      .from("location_tracking")
      .select("employee_id, captured_at, latitude, longitude, accuracy, site_name, source")
      .gte("captured_at", `${date}T00:00:00+05:30`)
      .lte("captured_at", `${date}T23:59:59.999+05:30`)
      .order("captured_at", { ascending: false })
      .range(page * 1000, page * 1000 + 999);
    if (error) throw error;
    for (const r of data || []) {
      if (!newest.has(r.employee_id)) newest.set(r.employee_id, r);
      if (r.latitude != null && !placed.has(r.employee_id)) placed.set(r.employee_id, r);
    }
    if (!data || data.length < 1000) break;
  }
  for (const [id, n] of newest) out.set(id, describe(n, placed.get(id) || null));
  return out;
}

// ─── TIMELINE: one employee's day + teleport/spoof detector ──────────────────

const SUSPICIOUS_KMH = 120;

export async function fetchTimeline({ employeeId, date }) {
  const start = new Date(date + "T00:00:00").toISOString();
  const end   = new Date(date + "T23:59:59").toISOString();

  const [{ data: pingsRaw, error: pErr }, { data: att, error: aErr }] = await Promise.all([
    supabase
      .from("location_tracking")
      .select("*")
      .eq("employee_id", employeeId)
      .gte("captured_at", start)
      .lte("captured_at", end)
      .order("captured_at", { ascending: true }),
    supabase
      .from("attendance")
      .select("type, recorded_at, address, status")
      .eq("employee_id", employeeId)
      .gte("recorded_at", start)
      .lte("recorded_at", end)
      .order("recorded_at", { ascending: true }),
  ]);
  if (pErr) throw pErr;
  if (aErr) throw aErr;

  const checkIn  = (att || []).find((r) => r.type === "check_in")?.recorded_at || null;
  const checkOut = (att || []).find((r) => r.type === "check_out")?.recorded_at || null;

  let totalDistance = 0;
  let suspiciousCount = 0;
  let lastTrusted = null; // { lat, lng, t }

  const pings = (pingsRaw || []).map((p) => {
    const out = { ...p, suspicious: false, distance_from_prev_m: 0, speed_kmh: 0 };

    // relation to punches
    const t = new Date(p.captured_at).getTime();
    if (checkIn && t < new Date(checkIn).getTime())       out.phase = "before";
    else if (checkOut && t > new Date(checkOut).getTime()) out.phase = "after";
    else                                                   out.phase = "during";

    if (p.latitude != null && p.longitude != null) {
      if (lastTrusted) {
        const d = haversine(lastTrusted.lat, lastTrusted.lng, p.latitude, p.longitude);
        const dtHr = (t - lastTrusted.t) / 3_600_000;
        const kmh = dtHr > 0 ? (d / 1000) / dtHr : 0;
        out.distance_from_prev_m = Math.round(d);
        out.speed_kmh = Math.round(kmh);
        if (kmh > SUSPICIOUS_KMH) {
          out.suspicious = true;
          suspiciousCount++;
          // exclude from total; don't advance the trusted pointer
          return out;
        }
        totalDistance += d;
      }
      lastTrusted = { lat: p.latitude, lng: p.longitude, t };
    }
    return out;
  });

  return {
    pings,
    total_distance_m: Math.round(totalDistance),
    suspicious_count: suspiciousCount,
    attendance: { check_in: checkIn, check_out: checkOut, records: att || [] },
  };
}

// Employees to offer in the timeline picker: tracked field staff PLUS anyone
// who has any recorded location point (e.g. from a punch).
export async function fetchTrackedEmployees() {
  // One row per person from the database (see fetchLatest): a plain read of the
  // table is cut off at 1000 rows and would miss people.
  const { data: pinged } = await supabase.rpc("location_latest", { p_days: 90, p_with_position: false }).select("employee_id");
  const ids = [...new Set((pinged || []).map((r) => r.employee_id))];
  const orFilter = ids.length ? `track_location.eq.true,id.in.(${ids.join(",")})` : "track_location.eq.true";
  const { data, error } = await supabase
    .from("employees")
    .select("id, employee_code, full_name, department, track_location")
    .eq("is_active", true)
    .or(orFilter)
    .order("full_name", { ascending: true });
  if (error) throw error;
  return data || [];
}

// ─── SITE RINGS: active sites that have coordinates (team-map geofence overlay) ─
export async function fetchSiteRings() {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("sites")
    .select("id, name, latitude, longitude, radius_meters, geocode_confidence")
    .eq("active", true)
    .not("latitude", "is", null);
  if (error) throw error;
  return (data || []).map((s) => ({
    id: s.id,
    site_name: s.name,
    latitude: s.latitude,
    longitude: s.longitude,
    radius_meters: s.radius_meters ?? 200,
    verified: s.geocode_confidence === "verified",
  }));
}

// ─── DWELL: minutes each employee spent at each site, from check_in→check_out ──
export async function fetchSiteDwell({ from, to } = {}) {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc("site_dwell", { p_from: from, p_to: to });
  if (error) throw error;
  return data || [];
}

// ============================================================
// Client-side geofence mirror — DISPLAY ONLY.
// Same rule as supabase/functions/_shared/geofence.ts, used to drive the
// live green/amber/red status pill in AttendancePortal. Never trusted for the
// actual write — the Edge Function re-runs the real decision server-side.
// ============================================================

export const DEFAULT_GEO_SETTINGS = { floor: 50, ceiling: 3000, trust: 200, blockBuffer: 300 };

export function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function evaluateGeofence(lat, lng, accuracy, geofences, settings = DEFAULT_GEO_SETTINGS) {
  geofences = (geofences || []).filter(
    (g) => typeof g.latitude === "number" && typeof g.longitude === "number",
  );
  if (geofences.length === 0) {
    return { allow: true, verified: false, decision: "no_sites", matchedSite: null, nearestSite: null, nearestDist: null, accuracyUsed: 0 };
  }

  const rawAcc = typeof accuracy === "number" && accuracy > 0 ? accuracy : settings.ceiling;
  const acc = Math.min(Math.max(rawAcc, settings.floor), settings.ceiling);

  let nearestSite = null;
  let nearestDist = Infinity;
  let matched = null;

  for (const g of geofences) {
    const dist = haversine(lat, lng, g.latitude, g.longitude);
    if (dist < nearestDist) { nearestDist = dist; nearestSite = g.site_name; }
    if (dist - acc <= g.radius_meters && (!matched || dist < nearestDist)) matched = g;
  }

  const goodFix = rawAcc <= settings.trust;

  if (matched) {
    return { allow: true, verified: goodFix, decision: "inside", matchedSite: matched.site_name, nearestSite, nearestDist: Math.round(nearestDist), accuracyUsed: Math.round(acc) };
  }
  if (!goodFix) {
    return { allow: true, verified: false, decision: "coarse_allow", matchedSite: null, nearestSite, nearestDist: Math.round(nearestDist), accuracyUsed: Math.round(acc) };
  }

  const nearest = geofences.reduce((best, g) => {
    const d = haversine(lat, lng, g.latitude, g.longitude);
    return d < best.d ? { g, d } : best;
  }, { g: geofences[0], d: Infinity });

  const edgeDist = nearest.d - nearest.g.radius_meters;
  if (edgeDist <= settings.blockBuffer) {
    return { allow: true, verified: false, decision: "coarse_allow", matchedSite: null, nearestSite, nearestDist: Math.round(nearestDist), accuracyUsed: Math.round(acc) };
  }

  return { allow: false, verified: false, decision: "outside", matchedSite: null, nearestSite, nearestDist: Math.round(nearestDist), accuracyUsed: Math.round(acc) };
}

// Maps a decision to the status-pill UI state.
export function pillState(decision) {
  switch (decision) {
    case "inside":       return { key: "inside",  label: "On site",       color: "#16a34a", bg: "rgba(34,197,94,0.12)" };
    case "coarse_allow": return { key: "weak",    label: "Weak GPS",      color: "#b45309", bg: "rgba(245,158,11,0.12)" };
    case "outside":      return { key: "outside", label: "Away from site", color: "#dc2626", bg: "rgba(239,68,68,0.12)" };
    case "no_sites":     return { key: "no_sites", label: "No sites set",  color: "#8a7e72", bg: "rgba(138,126,114,0.12)" };
    default:             return { key: "locating", label: "Locating…",    color: "#8a7e72", bg: "rgba(138,126,114,0.12)" };
  }
}

// ─── Which company site is this phone at? (attendance rule since 28 Dec 2026) ───
//
// People work at different sites on different days, so a punch is never refused
// and never flagged only because the person chose another site than usual.
//
//   - phone at the site the person chose            -> "ok"
//   - phone at ANOTHER company site                 -> "ok", saved against that site (moved = true)
//   - phone at no company site, precise fix          -> "mismatch"  (the only real flag)
//   - phone at no company site, vague fix            -> "weak"
//   - the chosen site has no map pin yet             -> "no_coords" (the caller may set the pin from this punch)
//   - the phone gave no location                     -> "no_gps"
//
// The chosen site gets the full benefit of a vague fix (as before). Another site is
// only accepted on a tighter check, so a vague fix cannot land on a neighbour by accident.
// Mirror of resolveSite in supabase/functions/_shared/geofence.ts. The server decides;
// this copy only lets the attendance screen show the same answer before the punch.
export function resolveSite(lat, lng, accuracy, picked, sites, settings = DEFAULT_GEO_SETTINGS) {
  if (typeof lat !== "number" || typeof lng !== "number") {
    return { match: "no_gps", site: picked, moved: false, distance: null, goodFix: false };
  }
  const rawAcc = typeof accuracy === "number" && accuracy > 0 ? accuracy : settings.ceiling;
  const slack = Math.min(Math.max(rawAcc, settings.floor), settings.ceiling);
  const goodFix = rawAcc <= settings.trust;
  const hasPin = (s) => !!s && typeof s.latitude === "number" && typeof s.longitude === "number";
  const metres = (s) => haversine(lat, lng, s.latitude, s.longitude);
  const ring = (s) => s.radius_meters ?? 200;

  // 1. At the site the person chose?
  let pickedDistance = null;
  if (hasPin(picked)) {
    pickedDistance = Math.round(metres(picked));
    if (pickedDistance - slack - ring(picked) <= 0) {
      return { match: "ok", site: picked, moved: false, distance: pickedDistance, goodFix };
    }
  }

  // 2. At another company site? The nearest one whose ring the phone is in.
  const tight = Math.min(slack, settings.trust);
  let other = null;
  let otherDistance = Infinity;
  for (const s of sites || []) {
    if (!hasPin(s) || (picked && s.id === picked.id)) continue;
    const d = metres(s);
    if (d - tight - ring(s) <= 0 && d < otherDistance) { other = s; otherDistance = d; }
  }
  if (other) {
    return { match: "ok", site: other, moved: true, distance: Math.round(otherDistance), goodFix };
  }

  // 3. At no company site.
  if (picked && !hasPin(picked)) {
    return { match: "no_coords", site: picked, moved: false, distance: null, goodFix };
  }
  return { match: goodFix ? "mismatch" : "weak", site: picked, moved: false, distance: pickedDistance, goodFix };
}

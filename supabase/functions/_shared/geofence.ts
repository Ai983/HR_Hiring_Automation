// ============================================================
// Shared geofence math — server-authoritative decision.
// Direct port of the SEPL rule (LOCATION-TRACKING-SYSTEM.md §3).
// Pure math, no DB deps. Used by the attendance-punch Edge Function.
// A JS mirror lives at src/lib/geofence.js for the client status pill.
// ============================================================

export interface Geofence {
  site_id?: string | null;
  site_name: string;
  latitude: number;
  longitude: number;
  radius_meters: number;
}

export interface GeoSettings {
  floor: number;    // min slack every fix gets (ignore jitter)
  ceiling: number;  // max benefit-of-the-doubt
  trust: number;    // a fix this precise is a real lock we can block on
  blockBuffer: number; // extra slack past the radius edge before we ever block
}

export const DEFAULT_GEO_SETTINGS: GeoSettings = {
  floor: 50,
  ceiling: 3000,
  trust: 200,
  blockBuffer: 300,
};

export interface GeoDecision {
  allow: boolean;
  verified: boolean;
  decision: "inside" | "coarse_allow" | "outside" | "no_sites";
  matchedSite: string | null;
  matchedSiteId: string | null;
  nearestSite: string | null;
  nearestDist: number | null;
  accuracyUsed: number;
}

// Great-circle distance between two GPS points, in metres.
export function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// The "uncertainty-honest" rule.
// A weak GPS fix can never block an on-site person. You are only ever rejected
// when your phone has a precise lock placing you clearly far from every site.
export function evaluateGeofence(
  lat: number,
  lng: number,
  accuracy: number | null | undefined,
  geofences: Geofence[],
  settings: GeoSettings = DEFAULT_GEO_SETTINGS,
): GeoDecision {
  const valid = (geofences ?? []).filter(
    (g) => typeof g.latitude === "number" && typeof g.longitude === "number",
  );
  if (valid.length === 0) {
    return {
      allow: true,
      verified: false,
      decision: "no_sites",
      matchedSite: null,
      matchedSiteId: null,
      nearestSite: null,
      nearestDist: null,
      accuracyUsed: 0,
    };
  }
  geofences = valid;

  // 1. Clamp accuracy: a coarse fix earns more slack, a jittery fix a 50m floor.
  const rawAcc = typeof accuracy === "number" && accuracy > 0 ? accuracy : settings.ceiling;
  const acc = Math.min(Math.max(rawAcc, settings.floor), settings.ceiling);

  // 2. Find nearest + matched site (uncertainty circle overlaps the site).
  let nearestSite: string | null = null;
  let nearestDist = Infinity;
  let matched: Geofence | null = null;

  for (const g of geofences) {
    const dist = haversine(lat, lng, g.latitude, g.longitude);
    if (dist < nearestDist) {
      nearestDist = dist;
      nearestSite = g.site_name;
    }
    if (dist - acc <= g.radius_meters && (!matched || dist < nearestDist)) {
      matched = g;
    }
  }

  // 3. goodFix = the RAW accuracy was precise enough to trust.
  const goodFix = rawAcc <= settings.trust;

  // 4. Decide.
  if (matched) {
    return {
      allow: true,
      verified: goodFix,               // coarse overlap is allowed but flagged
      decision: "inside",
      matchedSite: matched.site_name,
      matchedSiteId: matched.site_id ?? null,
      nearestSite,
      nearestDist: Math.round(nearestDist),
      accuracyUsed: Math.round(acc),
    };
  }

  // Not matched + weak fix → we can never prove an indoor person is away.
  if (!goodFix) {
    return {
      allow: true,
      verified: false,
      decision: "coarse_allow",
      matchedSite: null,
      matchedSiteId: null,
      nearestSite,
      nearestDist: Math.round(nearestDist),
      accuracyUsed: Math.round(acc),
    };
  }

  // Not matched + good fix → the only path that CAN block, but still forgive
  // anyone within radius + blockBuffer of the nearest edge.
  const nearest = geofences.reduce((best, g) => {
    const d = haversine(lat, lng, g.latitude, g.longitude);
    return d < best.d ? { g, d } : best;
  }, { g: geofences[0], d: Infinity });

  const edgeDist = nearest.d - nearest.g.radius_meters;
  if (edgeDist <= settings.blockBuffer) {
    return {
      allow: true,
      verified: false,
      decision: "coarse_allow",
      matchedSite: null,
      matchedSiteId: null,
      nearestSite,
      nearestDist: Math.round(nearestDist),
      accuracyUsed: Math.round(acc),
    };
  }

  // Precise lock, confidently far from every site → block.
  return {
    allow: false,
    verified: false,
    decision: "outside",
    matchedSite: null,
    matchedSiteId: null,
    nearestSite,
    nearestDist: Math.round(nearestDist),
    accuracyUsed: Math.round(acc),
  };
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

export interface SitePin {
  id: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  radius_meters: number | null;
}

export interface SiteDecision {
  match: "ok" | "mismatch" | "weak" | "no_coords" | "no_gps";
  /** The site the punch belongs to: where the phone is, else the one chosen. */
  site: SitePin | null;
  /** True when the phone is at a company site other than the one chosen. */
  moved: boolean;
  /** Metres from the centre of `site`. Null without a location or a pin. */
  distance: number | null;
  /** True when the fix was precise enough to trust. */
  goodFix: boolean;
}

export function resolveSite(
  lat: number | null | undefined,
  lng: number | null | undefined,
  accuracy: number | null | undefined,
  picked: SitePin | null,
  sites: SitePin[],
  settings: GeoSettings = DEFAULT_GEO_SETTINGS,
): SiteDecision {
  if (typeof lat !== "number" || typeof lng !== "number") {
    return { match: "no_gps", site: picked, moved: false, distance: null, goodFix: false };
  }
  const rawAcc = typeof accuracy === "number" && accuracy > 0 ? accuracy : settings.ceiling;
  const slack = Math.min(Math.max(rawAcc, settings.floor), settings.ceiling);
  const goodFix = rawAcc <= settings.trust;
  const hasPin = (s: SitePin | null): s is SitePin =>
    !!s && typeof s.latitude === "number" && typeof s.longitude === "number";
  const metres = (s: SitePin) => haversine(lat, lng, s.latitude as number, s.longitude as number);
  const ring = (s: SitePin) => s.radius_meters ?? 200;

  // 1. At the site the person chose?
  let pickedDistance: number | null = null;
  if (hasPin(picked)) {
    pickedDistance = Math.round(metres(picked));
    if (pickedDistance - slack - ring(picked) <= 0) {
      return { match: "ok", site: picked, moved: false, distance: pickedDistance, goodFix };
    }
  }

  // 2. At another company site? The nearest one whose ring the phone is in.
  const tight = Math.min(slack, settings.trust);
  let other: SitePin | null = null;
  let otherDistance = Infinity;
  for (const s of sites ?? []) {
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

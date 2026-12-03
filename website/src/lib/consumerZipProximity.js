/** Consumer ZIP search — matches original feature specs. */
export const CONSUMER_SEARCH_RADIUS_MILES = 25;
/** When nobody is within the radius, show this many closest participants. */
export const CLOSEST_FALLBACK_COUNT = 3;
/** Wider radius used only to rank the closest fallback when the 25-mile set is empty. */
export const CLOSEST_FALLBACK_RADIUS_MILES = 250;

export function getClaimedZipsFromEntity(entity) {
  const claimed = entity?.claimedZipCodes;
  if (Array.isArray(claimed)) {
    return claimed
      .map((z) => (typeof z === 'string' ? z : z?.zipCode || z?.postalCode || z?.zipcode || ''))
      .map((z) => String(z).trim())
      .filter(Boolean);
  }
  const zips = entity?.zipCodes;
  if (Array.isArray(zips)) {
    return zips
      .map((z) => z?.zipCode || z?.postalCode || z?.zipcode || '')
      .map((z) => String(z).trim())
      .filter(Boolean);
  }
  return [];
}

function minDistanceForZips(zips, zipMap) {
  if (!zipMap || !zips?.length) return Infinity;
  let best = Infinity;
  for (const z of zips) {
    const d = zipMap[String(z).trim()];
    if (Number.isFinite(d) && d < best) best = d;
  }
  return best;
}

/**
 * Filter + sort professionals by ZIP proximity.
 * Primary: anyone with a claimed ZIP inside `radiusZipMap` (25 miles).
 * Fallback: if none, take the N closest using `fallbackZipMap` (wider radius).
 */
export function selectByZipProximity(rows, {
  radiusZipMap = {},
  fallbackZipMap = null,
  exactZip = '',
  getZips,
  fallbackCount = CLOSEST_FALLBACK_COUNT,
} = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const getCandidateZips = getZips || ((row) => getClaimedZipsFromEntity(row?.raw ?? row));
  const exact = String(exactZip || '').trim();

  const scoredInRadius = rows
    .map((row, idx) => {
      const zips = getCandidateZips(row) || [];
      const distance = minDistanceForZips(zips, radiusZipMap);
      if (!Number.isFinite(distance) || distance === Infinity) return null;
      const isExact = exact ? zips.some((z) => String(z).trim() === exact) : false;
      return { row, idx, distance, isExact };
    })
    .filter(Boolean);

  const sortScored = (list) =>
    list
      .sort((a, b) => {
        if (a.isExact !== b.isExact) return a.isExact ? -1 : 1;
        if (a.distance !== b.distance) return a.distance - b.distance;
        return a.idx - b.idx;
      })
      .map((e) => e.row);

  if (scoredInRadius.length > 0) return sortScored(scoredInRadius);

  const mapForFallback = fallbackZipMap && Object.keys(fallbackZipMap).length > 0
    ? fallbackZipMap
    : radiusZipMap;

  const scoredFallback = rows
    .map((row, idx) => {
      const zips = getCandidateZips(row) || [];
      const distance = minDistanceForZips(zips, mapForFallback);
      if (!Number.isFinite(distance) || distance === Infinity) return null;
      const isExact = exact ? zips.some((z) => String(z).trim() === exact) : false;
      return { row, idx, distance, isExact };
    })
    .filter(Boolean);

  return sortScored(scoredFallback).slice(0, Math.max(0, fallbackCount));
}

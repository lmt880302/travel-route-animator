/* TRA.geo — geographic primitives. Vanilla JS, browser + Node. */
(function (global) {
  'use strict';
  var TRA = global.TRA = global.TRA || {};

  var EARTH_R = 6371000; // meters
  var TILE = 256;
  var MAX_LAT = 85.05112878;

  function toRad(d) { return d * Math.PI / 180; }
  function toDeg(r) { return r * 180 / Math.PI; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function isPoint(p) {
    return !!p && typeof p.lat === 'number' && typeof p.lng === 'number' &&
      isFinite(p.lat) && isFinite(p.lng);
  }
  function clone(p) { return { lat: p.lat, lng: p.lng }; }

  /* ---- Web Mercator ---- */
  // project({lat,lng}, zoom) -> {x, y} world pixels at zoom (origin NW corner)
  function project(point, zoom) {
    var z = (typeof zoom === 'number' && isFinite(zoom)) ? zoom : 0;
    var scale = TILE * Math.pow(2, z);
    var lat = clamp(point.lat, -MAX_LAT, MAX_LAT);
    var sin = Math.sin(toRad(lat));
    return {
      x: (point.lng + 180) / 360 * scale,
      y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale
    };
  }
  // unproject({x,y}, zoom) -> {lat,lng}
  function unproject(px, zoom) {
    var z = (typeof zoom === 'number' && isFinite(zoom)) ? zoom : 0;
    var scale = TILE * Math.pow(2, z);
    var lng = px.x / scale * 360 - 180;
    var n = Math.PI - 2 * Math.PI * px.y / scale;
    var lat = toDeg(Math.atan(Math.sinh(n)));
    return { lat: lat, lng: lng };
  }

  /* ---- Distance / bearing ---- */
  function haversine(a, b) {
    if (!isPoint(a) || !isPoint(b)) return 0;
    var dLat = toRad(b.lat - a.lat);
    var dLng = toRad(b.lng - a.lng);
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * EARTH_R * Math.asin(clamp(Math.sqrt(s), 0, 1));
  }
  // Initial bearing a->b, degrees clockwise from north, [0,360)
  function bearing(a, b) {
    if (!isPoint(a) || !isPoint(b)) return 0;
    var dLng = toRad(b.lng - a.lng);
    var y = Math.sin(dLng) * Math.cos(toRad(b.lat));
    var x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
      Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(dLng);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  /* ---- Great circle (slerp) ---- */
  function toVec(p) {
    var la = toRad(p.lat), lo = toRad(p.lng);
    return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  }
  function fromVec(v) {
    return {
      lat: toDeg(Math.asin(clamp(v[2], -1, 1))),
      lng: toDeg(Math.atan2(v[1], v[0]))
    };
  }
  // n = number of segments (points returned = n+1), endpoints exact.
  function greatCirclePoints(a, b, n) {
    if (!isPoint(a) || !isPoint(b)) return [];
    var seg = Math.max(1, Math.floor(n) || 1);
    var va = toVec(a), vb = toVec(b);
    var dot = clamp(va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2], -1, 1);
    var omega = Math.acos(dot);
    var out = [];
    if (omega < 1e-9) { // same point
      for (var i = 0; i <= seg; i++) out.push(clone(a));
      return out;
    }
    var sinO = Math.sin(omega);
    for (var k = 0; k <= seg; k++) {
      if (k === 0) { out.push(clone(a)); continue; }
      if (k === seg) { out.push(clone(b)); continue; }
      var t = k / seg;
      var ka = Math.sin((1 - t) * omega) / sinO;
      var kb = Math.sin(t * omega) / sinO;
      out.push(fromVec([
        ka * va[0] + kb * vb[0],
        ka * va[1] + kb * vb[1],
        ka * va[2] + kb * vb[2]
      ]));
    }
    return out;
  }

  /* ---- Paths ---- */
  function pathLength(points) {
    if (!Array.isArray(points) || points.length < 2) return 0;
    var total = 0;
    for (var i = 1; i < points.length; i++) total += haversine(points[i - 1], points[i]);
    return total;
  }

  // Cumulative distances helper (exported for renderer convenience)
  function cumulativeDistances(points) {
    var out = [0];
    if (!Array.isArray(points)) return out;
    for (var i = 1; i < points.length; i++) {
      out.push(out[i - 1] + haversine(points[i - 1], points[i]));
    }
    return out;
  }

  // Point at distMeters along path (clamped). Linear interp in lat/lng per leg
  // (legs are short after densification); bearing = leg bearing.
  function interpolateAlongPath(points, distMeters) {
    if (!Array.isArray(points) || points.length === 0) return null;
    if (points.length === 1) {
      return { lat: points[0].lat, lng: points[0].lng, bearing: 0 };
    }
    var total = pathLength(points);
    var d = clamp(typeof distMeters === 'number' ? distMeters : 0, 0, total);
    var acc = 0;
    for (var i = 1; i < points.length; i++) {
      var leg = haversine(points[i - 1], points[i]);
      if (acc + leg >= d || i === points.length - 1) {
        var t = leg > 0 ? clamp((d - acc) / leg, 0, 1) : 0;
        var a = points[i - 1], b = points[i];
        return {
          lat: a.lat + (b.lat - a.lat) * t,
          lng: a.lng + (b.lng - a.lng) * t,
          bearing: leg > 0 ? bearing(a, b) : 0
        };
      }
      acc += leg;
    }
    var last = points[points.length - 1];
    return { lat: last.lat, lng: last.lng, bearing: bearing(points[points.length - 2], last) };
  }

  // Point at fraction t in [0,1] of path length. Convenience for animation.
  function pointAtFraction(points, t) {
    return interpolateAlongPath(points, clamp(t || 0, 0, 1) * pathLength(points));
  }

  /* ---- Douglas-Peucker (tolerance in meters) ---- */
  // Local equirectangular projection around path centroid for meter distances.
  function makeLocalProj(ref) {
    var cosLat = Math.cos(toRad(ref.lat));
    return function (p) {
      return {
        x: toRad(p.lng - ref.lng) * EARTH_R * cosLat,
        y: toRad(p.lat - ref.lat) * EARTH_R
      };
    };
  }
  function perpDistM(p, a, b, proj) {
    var pp = proj(p), pa = proj(a), pb = proj(b);
    var dx = pb.x - pa.x, dy = pb.y - pa.y;
    var len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(pp.x - pa.x, pp.y - pa.y);
    var t = clamp(((pp.x - pa.x) * dx + (pp.y - pa.y) * dy) / len2, 0, 1);
    return Math.hypot(pp.x - (pa.x + t * dx), pp.y - (pa.y + t * dy));
  }
  function simplifyPath(points, toleranceM) {
    if (!Array.isArray(points) || points.length <= 2) {
      return Array.isArray(points) ? points.map(clone) : [];
    }
    var tol = (typeof toleranceM === 'number' && toleranceM > 0) ? toleranceM : 10;
    var proj = makeLocalProj(points[0]);
    var keep = new Array(points.length).fill(false);
    keep[0] = keep[points.length - 1] = true;
    var stack = [[0, points.length - 1]];
    while (stack.length) {
      var range = stack.pop(), lo = range[0], hi = range[1];
      var maxD = 0, maxI = -1;
      for (var i = lo + 1; i < hi; i++) {
        var d = perpDistM(points[i], points[lo], points[hi], proj);
        if (d > maxD) { maxD = d; maxI = i; }
      }
      if (maxI !== -1 && maxD > tol) {
        keep[maxI] = true;
        stack.push([lo, maxI], [maxI, hi]);
      }
    }
    return points.filter(function (_, idx) { return keep[idx]; }).map(clone);
  }

  /* ---- Nearest point on path ---- */
  // Returns {point, index (segment start index), distanceM, distAlongM, t}
  function nearestPointOnPath(points, target) {
    if (!Array.isArray(points) || points.length === 0 || !isPoint(target)) return null;
    if (points.length === 1) {
      return {
        point: clone(points[0]), index: 0,
        distanceM: haversine(points[0], target), distAlongM: 0, t: 0
      };
    }
    var proj = makeLocalProj(target);
    var tp = proj(target);
    var best = null, acc = 0;
    for (var i = 1; i < points.length; i++) {
      var a = points[i - 1], b = points[i];
      var pa = proj(a), pb = proj(b);
      var dx = pb.x - pa.x, dy = pb.y - pa.y;
      var len2 = dx * dx + dy * dy;
      var t = len2 > 0 ? clamp(((tp.x - pa.x) * dx + (tp.y - pa.y) * dy) / len2, 0, 1) : 0;
      var snapped = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
      var d = haversine(snapped, target);
      var leg = haversine(a, b);
      if (!best || d < best.distanceM) {
        best = {
          point: snapped, index: i - 1, distanceM: d,
          distAlongM: acc + leg * t, t: t
        };
      }
      acc += leg;
    }
    return best;
  }

  /* ---- Slice path between two snap points ---- */
  // Snaps a and b onto path, returns sub-path from a to b (direction follows
  // path order; if b snaps before a, result is reversed so it runs a->b).
  function slicePathBetween(points, a, b) {
    if (!Array.isArray(points) || points.length < 2) return [];
    var na = nearestPointOnPath(points, a);
    var nb = nearestPointOnPath(points, b);
    if (!na || !nb) return [];
    var reversed = false, start = na, end = nb;
    if (nb.distAlongM < na.distAlongM) { start = nb; end = na; reversed = true; }
    var out = [clone(start.point)];
    // interior vertices strictly between the snap positions
    var cum = cumulativeDistances(points);
    for (var i = 0; i < points.length; i++) {
      if (cum[i] > start.distAlongM + 0.01 && cum[i] < end.distAlongM - 0.01) {
        out.push(clone(points[i]));
      }
    }
    out.push(clone(end.point));
    // drop near-duplicates
    var dedup = out.filter(function (p, idx) {
      return idx === 0 || haversine(p, out[idx - 1]) > 0.01;
    });
    if (dedup.length === 1) dedup.push(clone(end.point));
    if (reversed) dedup.reverse();
    return dedup;
  }

  /* ---- Bounds / fit ---- */
  function boundsOf(points) {
    if (!Array.isArray(points) || points.length === 0) return null;
    var minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    points.forEach(function (p) {
      if (!isPoint(p)) return;
      minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
      minLng = Math.min(minLng, p.lng); maxLng = Math.max(maxLng, p.lng);
    });
    if (minLat === Infinity) return null;
    return {
      minLat: minLat, maxLat: maxLat, minLng: minLng, maxLng: maxLng,
      center: { lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2 }
    };
  }

  // Largest integer zoom so bounds fit w x h px with padding (each side).
  function fitZoom(bounds, width, height, padding) {
    if (!bounds || !width || !height) return 2;
    var pad = (typeof padding === 'number' && padding >= 0) ? padding : 0;
    var availW = Math.max(1, width - pad * 2);
    var availH = Math.max(1, height - pad * 2);
    var nw = project({ lat: bounds.maxLat, lng: bounds.minLng }, 0);
    var se = project({ lat: bounds.minLat, lng: bounds.maxLng }, 0);
    var dx = Math.abs(se.x - nw.x), dy = Math.abs(se.y - nw.y);
    if (dx < 1e-9 && dy < 1e-9) return 15; // single point
    var zx = dx > 1e-9 ? Math.log2(availW / dx) : Infinity;
    var zy = dy > 1e-9 ? Math.log2(availH / dy) : Infinity;
    return clamp(Math.floor(Math.min(zx, zy)), 1, 18);
  }

  TRA.geo = {
    EARTH_R: EARTH_R,
    project: project,
    unproject: unproject,
    haversine: haversine,
    distance: haversine,
    bearing: bearing,
    greatCirclePoints: greatCirclePoints,
    interpolateAlongPath: interpolateAlongPath,
    pointAtFraction: pointAtFraction,
    pathLength: pathLength,
    cumulativeDistances: cumulativeDistances,
    simplifyPath: simplifyPath,
    nearestPointOnPath: nearestPointOnPath,
    slicePathBetween: slicePathBetween,
    boundsOf: boundsOf,
    fitZoom: fitZoom,
    isPoint: isPoint
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = TRA.geo;
  }
})(typeof window !== 'undefined' ? window : globalThis);

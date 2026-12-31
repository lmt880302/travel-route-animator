/* Multi-Modal Transportation Route Animator — timeline, easing, camera keyframes.
   Pure logic: no DOM access, safe to require() in Node.
   Browser: window.TRA.animation. Node: module.exports. */
(function (root) {
  'use strict';

  var TRA = root.TRA || (root.TRA = {});

  /* ---------------- math helpers ---------------- */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
  function easeInOutCubic(t) {
    t = clamp(t, 0, 1);
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }
  function easeOutCubic(t) { t = clamp(t, 0, 1); return 1 - Math.pow(1 - t, 3); }
  function easeInCubic(t) { t = clamp(t, 0, 1); return t * t * t; }
  function easeInOutSine(t) { t = clamp(t, 0, 1); return (1 - Math.cos(Math.PI * t)) / 2; }
  function easeOutBack(t) {
    t = clamp(t, 0, 1);
    if (t === 0 || t === 1) return t;
    var c = 1.70158, u = t - 1;
    return 1 + (c + 1) * u * u * u + c * u * u;
  }
  var EASINGS = {
    linear: function (t) { return clamp(t, 0, 1); },
    smoothstep: smoothstep,
    easeInOutCubic: easeInOutCubic,
    easeOutCubic: easeOutCubic,
    easeInCubic: easeInCubic,
    easeInOutSine: easeInOutSine,
    easeOutBack: easeOutBack
  };

  /* Shortest-path angle interpolation (degrees). */
  function lerpAngle(a, b, t) {
    var d = ((b - a) % 360 + 540) % 360 - 180;
    return a + d * t;
  }
  function wrapLng(lng) { return ((lng + 540) % 360) - 180; }
  /* Interpolate longitude the short way across the antimeridian. */
  function lerpLng(a, b, t) {
    var d = wrapLng(b - a);
    return wrapLng(a + d * t);
  }
  function lerpLatLng(a, b, t) {
    return { lat: lerp(a.lat, b.lat, t), lng: lerpLng(a.lng, b.lng, t) };
  }

  /* ---------------- geo fallbacks (used when TRA.geo is absent) ---------------- */
  var EARTH_R = 6371000;
  function toRad(d) { return d * Math.PI / 180; }
  function haversine(a, b) {
    var dLat = toRad(b.lat - a.lat), dLng = toRad(wrapLng(b.lng - a.lng));
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function geo() { return (TRA.geo && typeof TRA.geo.haversine === 'function') ? TRA.geo : null; }
  function dist(a, b) { var g = geo(); return g ? g.haversine(a, b) : haversine(a, b); }
  function pathLength(points) {
    var g = geo();
    if (g && typeof g.pathLength === 'function') return g.pathLength(points);
    var total = 0;
    for (var i = 1; i < points.length; i++) total += haversine(points[i - 1], points[i]);
    return total;
  }
  function bearingOf(a, b) {
    var y = Math.sin(toRad(wrapLng(b.lng - a.lng))) * Math.cos(toRad(b.lat));
    var x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
      Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(wrapLng(b.lng - a.lng)));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  function interpolateAlongPath(points, distM) {
    var g = geo();
    if (g && typeof g.interpolateAlongPath === 'function') return g.interpolateAlongPath(points, distM);
    if (!points || !points.length) return { lat: 0, lng: 0, bearing: 0 };
    if (points.length === 1) return { lat: points[0].lat, lng: points[0].lng, bearing: 0 };
    var remaining = Math.max(0, distM);
    for (var i = 1; i < points.length; i++) {
      var segLen = haversine(points[i - 1], points[i]);
      if (remaining <= segLen || i === points.length - 1) {
        var t = segLen > 0 ? clamp(remaining / segLen, 0, 1) : 0;
        var p = lerpLatLng(points[i - 1], points[i], t);
        p.bearing = bearingOf(points[i - 1], points[i]);
        return p;
      }
      remaining -= segLen;
    }
    var last = points[points.length - 1];
    return { lat: last.lat, lng: last.lng, bearing: bearingOf(points[points.length - 2], last) };
  }

  /* ---------------- mode handling ---------------- */
  var MODE_ALIASES = {
    plane: 'airplane', flight: 'airplane', air: 'airplane', airplane: 'airplane',
    metro: 'subway', underground: 'subway', subway: 'subway',
    rail: 'train', train: 'train',
    hsr: 'highspeed', 'high-speed': 'highspeed', high_speed: 'highspeed',
    highspeedrail: 'highspeed', highspeed: 'highspeed',
    streetcar: 'tram', tram: 'tram',
    boat: 'ferry', ship: 'ferry', ferry: 'ferry',
    bus: 'bus', car: 'car', taxi: 'taxi',
    walk: 'walking', foot: 'walking', walking: 'walking',
    bike: 'bicycle', cycling: 'bicycle', bicycle: 'bicycle',
    'cable-car': 'cablecar', cable_car: 'cablecar', gondola: 'cablecar', cablecar: 'cablecar'
  };
  function normalizeMode(mode) {
    if (!mode) return 'car';
    var key = String(mode).toLowerCase().trim();
    return MODE_ALIASES[key] || key;
  }
  /* Follow-camera zoom per mode (map zoom levels). */
  var FOLLOW_ZOOM = {
    airplane: 2.2, subway: 14, train: 11, highspeed: 9, tram: 15,
    ferry: 12, bus: 14, car: 13.5, taxi: 14.5, walking: 16.5,
    bicycle: 15.5, cablecar: 15
  };

  function segmentPoints(segment) {
    if (segment.geometry && segment.geometry.length >= 2) return segment.geometry;
    var pts = [];
    if (segment.from) pts.push({ lat: segment.from.lat, lng: segment.from.lng });
    (segment.waypoints || []).forEach(function (w) { pts.push({ lat: w.lat, lng: w.lng }); });
    if (segment.to) pts.push({ lat: segment.to.lat, lng: segment.to.lng });
    return pts.length ? pts : [{ lat: 0, lng: 0 }, { lat: 0, lng: 0 }];
  }
  function segmentDistance(segment) {
    if (segment.distanceM && segment.distanceM > 0) return segment.distanceM;
    return pathLength(segmentPoints(segment));
  }

  /* Bounds with longitudes unwrapped relative to the first point,
     so a route crossing the antimeridian gets a small span, not ~360°. */
  function boundsOf(points) {
    var ref = points[0].lng;
    var minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    points.forEach(function (p) {
      var lng = ref + wrapLng(p.lng - ref);
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    });
    return { minLat: minLat, maxLat: maxLat, minLng: minLng, maxLng: maxLng };
  }
  /* Approximate fit zoom for a 1280x720-ish viewport. */
  function fitZoomForBounds(b, mode) {
    var spanLng = Math.max(0.0005, b.maxLng - b.minLng);
    var spanLat = Math.max(0.0005, b.maxLat - b.minLat);
    var zLng = Math.log2(360 / spanLng) - 0.6;
    var zLat = Math.log2(180 / spanLat) - 0.6;
    var z = Math.min(zLng, zLat);
    var follow = FOLLOW_ZOOM[mode] || 13;
    return clamp(z, 2, Math.max(follow, 16.5));
  }
  function fitCamera(segment) {
    var mode = normalizeMode(segment.mode);
    var pts = segmentPoints(segment);
    var b = boundsOf(pts);
    var center = {
      lat: (b.minLat + b.maxLat) / 2,
      lng: wrapLng((b.minLng + b.maxLng) / 2)
    };
    if (mode === 'airplane') return { mode: 'globe', center: center, zoom: 2.2 };
    if (mode === 'subway') return { mode: 'schematic', center: center, zoom: fitZoomForBounds(b, mode) };
    return { mode: 'fit', center: center, zoom: fitZoomForBounds(b, mode) };
  }

  /* Camera for a segment at raw progress p (0..1):
     start = fit whole segment, middle = follow vehicle, end = push into destination. */
  function cameraForSegment(segment, p, vehiclePos) {
    var mode = normalizeMode(segment.mode);
    var fit = fitCamera(segment);
    if (mode === 'airplane') {
      /* Globe camera rides with the plane, easing in/out at the ends. */
      var c = vehiclePos ? { lat: vehiclePos.lat, lng: vehiclePos.lng } : fit.center;
      return { mode: 'globe', center: c, zoom: 2.2 };
    }
    if (mode === 'subway') {
      return { mode: 'schematic', center: fit.center, zoom: fit.zoom };
    }
    var followZoom = FOLLOW_ZOOM[mode] || 13;
    /* Never follow from farther out than the fit view by much. */
    followZoom = Math.max(followZoom, Math.min(fit.zoom + 1.5, followZoom + 2));
    var dest = segment.to ? { lat: segment.to.lat, lng: segment.to.lng } : fit.center;
    var veh = vehiclePos ? { lat: vehiclePos.lat, lng: vehiclePos.lng } : fit.center;

    if (p < 0.18) {
      var t1 = smoothstep(p / 0.18);
      return {
        mode: 'follow',
        center: lerpLatLng(fit.center, veh, t1),
        zoom: lerp(fit.zoom, followZoom, t1)
      };
    }
    if (p > 0.82) {
      var t2 = smoothstep((p - 0.82) / 0.18);
      return {
        mode: 'follow',
        center: lerpLatLng(veh, dest, t2),
        zoom: lerp(followZoom, followZoom + 0.8, t2)
      };
    }
    return { mode: 'follow', center: veh, zoom: followZoom };
  }

  function blendCamera(a, b, t) {
    var s = smoothstep(t);
    /* Prefer the incoming view type once past the midpoint so the
       renderer can crossfade globe/schematic/map sensibly. */
    return {
      mode: s < 0.5 ? a.mode : b.mode,
      center: lerpLatLng(a.center, b.center, s),
      zoom: lerp(a.zoom, b.zoom, s)
    };
  }

  /* ---------------- timeline ---------------- */
  function segmentsOf(journey) {
    if (!journey) return [];
    if (Array.isArray(journey)) return journey;
    return journey.segments || [];
  }

  function createTimeline(journey, opts) {
    opts = opts || {};
    var transitionSec = (opts.transitionSec != null) ? opts.transitionSec : 1.0;
    var segments = segmentsOf(journey);
    var windows = [];
    var cursor = 0;
    segments.forEach(function (segment, i) {
      var dur = (segment.durationSec && segment.durationSec > 0) ? segment.durationSec : 6;
      windows.push({
        segment: segment, index: i,
        start: cursor, end: cursor + dur, durationSec: dur,
        distanceM: segmentDistance(segment)
      });
      cursor += dur;
    });
    var total = segments.length ? windows[windows.length - 1].end : 0;

    function stateAt(t) {
      t = clamp(t || 0, 0, total);
      if (!windows.length) {
        return {
          segment: null, index: -1, localT: 0, progress: 0, rawProgress: 0,
          vehicleDistM: 0, vehiclePos: null, phase: 'segment',
          transitionProgress: 0, timeSec: t, totalDuration: total,
          cameraHint: { mode: 'fit', center: { lat: 0, lng: 0 }, zoom: 2 }
        };
      }
      for (var i = 0; i < windows.length; i++) {
        var w = windows[i];
        if (t < w.end || i === windows.length - 1) {
          var raw = w.durationSec > 0 ? clamp((t - w.start) / w.durationSec, 0, 1) : 1;
          var eased = easeInOutSine(raw);
          var pts = segmentPoints(w.segment);
          var vehicleDistM = eased * w.distanceM;
          var geomLen = pathLength(pts);
          var pos = interpolateAlongPath(pts, geomLen > 0 ? eased * geomLen : 0);
          var localT = clamp(t - w.start, 0, w.durationSec);
          /* Transition overlaps the head of the incoming segment so the
             timeline total stays equal to the sum of segment durations
             (matching TRA.segments.totalDuration). */
          var inTransition = i > 0 && transitionSec > 0 && localT < transitionSec &&
            t < total;
          var cameraHint = cameraForSegment(w.segment, raw, pos);
          var prev = i > 0 ? windows[i - 1] : null;
          if (inTransition && prev) {
            var prevPts = segmentPoints(prev.segment);
            var prevEndPos = interpolateAlongPath(prevPts, pathLength(prevPts));
            var camA = cameraForSegment(prev.segment, 1, prevEndPos);
            cameraHint = blendCamera(camA, cameraHint, localT / transitionSec);
          }
          return {
            segment: w.segment, prevSegment: prev ? prev.segment : null,
            index: i, prevIndex: i - 1,
            localT: localT, progress: eased, rawProgress: raw,
            vehicleDistM: vehicleDistM, vehiclePos: pos,
            phase: inTransition ? 'transition' : 'segment',
            transitionProgress: inTransition ? clamp(localT / transitionSec, 0, 1) : 0,
            timeSec: t, totalDuration: total,
            cameraHint: cameraHint
          };
        }
      }
      /* Unreachable given clamping, kept for safety. */
      var lastW = windows[windows.length - 1];
      return {
        segment: lastW.segment, index: lastW.index, localT: lastW.durationSec,
        progress: 1, rawProgress: 1, vehicleDistM: lastW.distanceM,
        vehiclePos: null, phase: 'segment', transitionProgress: 0,
        timeSec: t, totalDuration: total,
        cameraHint: cameraForSegment(lastW.segment, 1, null)
      };
    }

    return {
      journey: journey,
      segments: segments,
      windows: windows,
      transitionSec: transitionSec,
      totalDuration: total,
      stateAt: stateAt,
      /* Convenience: window containing t (segment phase only). */
      windowAt: function (t) {
        var s = stateAt(t);
        return s.index >= 0 ? windows[s.index] : null;
      }
    };
  }

  TRA.animation = {
    clamp: clamp, lerp: lerp, smoothstep: smoothstep,
    easeInOutCubic: easeInOutCubic, easeOutCubic: easeOutCubic,
    easeInCubic: easeInCubic, easeInOutSine: easeInOutSine, easeOutBack: easeOutBack,
    EASINGS: EASINGS,
    lerpAngle: lerpAngle, wrapLng: wrapLng, lerpLng: lerpLng, lerpLatLng: lerpLatLng,
    normalizeMode: normalizeMode, FOLLOW_ZOOM: FOLLOW_ZOOM,
    haversine: haversine, pathLength: pathLength,
    interpolateAlongPath: interpolateAlongPath, bearingOf: bearingOf,
    boundsOf: boundsOf, fitCamera: fitCamera, cameraForSegment: cameraForSegment,
    blendCamera: blendCamera, segmentPoints: segmentPoints, segmentDistance: segmentDistance,
    createTimeline: createTimeline
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = TRA.animation;
})(typeof window !== 'undefined' ? window : globalThis);

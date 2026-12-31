/* Multi-Modal Transportation Route Animator — canvas renderer.
   Map tiles (OSM), route drawing, vector vehicle icons, globe view for
   flights, schematic view for subway, title cards, hit testing.
   Browser: window.TRA.renderer. Node: module.exports (pure helpers only;
   DOM is touched only inside createRenderer when a canvas is supplied). */
(function (root) {
  'use strict';

  var TRA = root.TRA || (root.TRA = {});
  var anim = function () { return TRA.animation || null; };

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function wrapLng(lng) { return ((lng + 540) % 360) - 180; }
  function toRad(d) { return d * Math.PI / 180; }
  function toDeg(r) { return r * 180 / Math.PI; }

  /* ---------------- local geo fallback (TRA.geo preferred when present) ---------------- */
  var EARTH_R = 6371000;
  var localGeo = {
    project: function (lat, lng, zoom) {
      var scale = 256 * Math.pow(2, zoom);
      var s = Math.sin(toRad(clamp(lat, -85.0511, 85.0511)));
      return {
        x: (wrapLng(lng) + 180) / 360 * scale,
        y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale
      };
    },
    unproject: function (x, y, zoom) {
      var scale = 256 * Math.pow(2, zoom);
      var lng = x / scale * 360 - 180;
      var n = Math.PI - 2 * Math.PI * y / scale;
      var lat = toDeg(Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))));
      return { lat: lat, lng: wrapLng(lng) };
    },
    haversine: function (a, b) {
      var dLat = toRad(b.lat - a.lat), dLng = toRad(wrapLng(b.lng - a.lng));
      var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
      return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
    },
    pathLength: function (points) {
      var total = 0;
      for (var i = 1; i < points.length; i++) total += localGeo.haversine(points[i - 1], points[i]);
      return total;
    },
    bearing: function (a, b) {
      var y = Math.sin(toRad(wrapLng(b.lng - a.lng))) * Math.cos(toRad(b.lat));
      var x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
        Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(wrapLng(b.lng - a.lng)));
      return (toDeg(Math.atan2(y, x)) + 360) % 360;
    },
    interpolateAlongPath: function (points, distM) {
      if (!points || !points.length) return { lat: 0, lng: 0, bearing: 0 };
      if (points.length === 1) return { lat: points[0].lat, lng: points[0].lng, bearing: 0 };
      var remaining = Math.max(0, distM);
      for (var i = 1; i < points.length; i++) {
        var segLen = localGeo.haversine(points[i - 1], points[i]);
        if (remaining <= segLen || i === points.length - 1) {
          var t = segLen > 0 ? clamp(remaining / segLen, 0, 1) : 0;
          return {
            lat: lerp(points[i - 1].lat, points[i].lat, t),
            lng: wrapLng(points[i - 1].lng + wrapLng(points[i].lng - points[i - 1].lng) * t),
            bearing: localGeo.bearing(points[i - 1], points[i])
          };
        }
        remaining -= segLen;
      }
      var last = points[points.length - 1];
      return { lat: last.lat, lng: last.lng, bearing: 0 };
    },
    boundsOf: function (points) {
      var ref = points[0].lng;
      var b = { minLat: Infinity, maxLat: -Infinity, minLng: Infinity, maxLng: -Infinity };
      points.forEach(function (p) {
        var lng = ref + wrapLng(p.lng - ref);
        b.minLat = Math.min(b.minLat, p.lat); b.maxLat = Math.max(b.maxLat, p.lat);
        b.minLng = Math.min(b.minLng, lng); b.maxLng = Math.max(b.maxLng, lng);
      });
      return b;
    },
    fitZoom: function (bounds, w, h, pad) {
      pad = pad || 40;
      var spanLng = Math.max(0.0005, bounds.maxLng - bounds.minLng);
      var spanLat = Math.max(0.0005, bounds.maxLat - bounds.minLat);
      var zLng = Math.log2(Math.max(50, w - pad * 2) / 256 * 360 / spanLng);
      var zLat = Math.log2(Math.max(50, h - pad * 2) / 256 * 180 / spanLat);
      return clamp(Math.min(zLng, zLat), 2, 18);
    },
    greatCirclePoints: function (a, b, n) {
      n = n || 64;
      var va = latLngToVec(a), vb = latLngToVec(b);
      var dot = clamp(va.x * vb.x + va.y * vb.y + va.z * vb.z, -1, 1);
      var omega = Math.acos(dot);
      var pts = [];
      if (omega < 1e-6) return [ { lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng } ];
      var so = Math.sin(omega);
      for (var i = 0; i <= n; i++) {
        var t = i / n;
        var ka = Math.sin((1 - t) * omega) / so, kb = Math.sin(t * omega) / so;
        pts.push(vecToLatLng({
          x: va.x * ka + vb.x * kb, y: va.y * ka + vb.y * kb, z: va.z * ka + vb.z * kb
        }));
      }
      return pts;
    }
  };
  function latLngToVec(p) {
    var la = toRad(p.lat), lo = toRad(p.lng);
    return { x: Math.cos(la) * Math.cos(lo), y: Math.cos(la) * Math.sin(lo), z: Math.sin(la) };
  }
  function vecToLatLng(v) {
    return { lat: toDeg(Math.asin(clamp(v.z, -1, 1))), lng: toDeg(Math.atan2(v.y, v.x)) };
  }
  /* Merge: teammate TRA.geo wins per-function, local fills the gaps. */
  function geo() {
    var g = TRA.geo || {};
    var merged = {};
    Object.keys(localGeo).forEach(function (k) {
      merged[k] = typeof g[k] === 'function' ? g[k] : localGeo[k];
    });
    /* TRA.geo may use point-form signatures project({lat,lng},zoom) /
       unproject({x,y},zoom); adapt to this module's (lat,lng,zoom) form. */
    if (typeof g.project === 'function' && g.project.length <= 2) {
      merged.project = function (lat, lng, zoom) { return g.project({ lat: lat, lng: lng }, zoom); };
    }
    if (typeof g.unproject === 'function' && g.unproject.length <= 2) {
      merged.unproject = function (x, y, zoom) { return g.unproject({ x: x, y: y }, zoom); };
    }
    /* boundsOf may return null for empty input; never let that propagate. */
    var boundsOf = merged.boundsOf;
    merged.boundsOf = function (points) {
      return boundsOf(points) || localGeo.boundsOf(points);
    };
    return merged;
  }

  /* ---------------- modes ---------------- */
  var MODE_ALIASES = {
    plane: 'airplane', flight: 'airplane', air: 'airplane',
    metro: 'subway', underground: 'subway',
    rail: 'train', hsr: 'highspeed', 'high-speed': 'highspeed',
    high_speed: 'highspeed', highspeedrail: 'highspeed',
    streetcar: 'tram', boat: 'ferry', ship: 'ferry',
    walk: 'walking', foot: 'walking', bike: 'bicycle', cycling: 'bicycle',
    'cable-car': 'cablecar', cable_car: 'cablecar', gondola: 'cablecar'
  };
  var CANONICAL_MODES = ['airplane', 'subway', 'train', 'highspeed', 'tram', 'ferry',
    'bus', 'car', 'taxi', 'walking', 'bicycle', 'cablecar'];
  function normalizeMode(mode) {
    if (!mode) return 'car';
    var a = anim();
    if (a && a.normalizeMode) return a.normalizeMode(mode);
    var key = String(mode).toLowerCase().trim();
    return MODE_ALIASES[key] || key;
  }
  var FALLBACK_MODES = {
    airplane:  { label: '飛機',   vehicleStyle: 'plane',   defaultColor: '#38bdf8' },
    subway:    { label: '地下鐵', vehicleStyle: 'subway',  defaultColor: '#f43f5e' },
    train:     { label: '火車',   vehicleStyle: 'train',   defaultColor: '#f59e0b' },
    highspeed: { label: '高鐵',   vehicleStyle: 'highspeed', defaultColor: '#fb923c' },
    tram:      { label: '路面電車', vehicleStyle: 'tram',  defaultColor: '#34d399' },
    ferry:     { label: '渡輪',   vehicleStyle: 'ferry',   defaultColor: '#22d3ee' },
    bus:       { label: '巴士',   vehicleStyle: 'bus',     defaultColor: '#a78bfa' },
    car:       { label: '汽車',   vehicleStyle: 'car',     defaultColor: '#60a5fa' },
    taxi:      { label: '計程車', vehicleStyle: 'taxi',    defaultColor: '#facc15' },
    walking:   { label: '步行',   vehicleStyle: 'walking', defaultColor: '#4ade80' },
    bicycle:   { label: '自行車', vehicleStyle: 'bicycle', defaultColor: '#2dd4bf' },
    cablecar:  { label: '纜車',   vehicleStyle: 'cablecar', defaultColor: '#e879f9' }
  };
  function modeInfo(mode) {
    var canonical = normalizeMode(mode);
    var table = (TRA.segments && TRA.segments.MODES) || {};
    var info = table[mode] || table[canonical] || {};
    var fb = FALLBACK_MODES[canonical] || { label: String(mode || ''), defaultColor: '#60a5fa' };
    return {
      key: canonical,
      label: info.label || info.zhTW || fb.label,
      vehicleStyle: info.vehicleStyle || fb.vehicleStyle || canonical,
      defaultColor: info.defaultColor || fb.defaultColor
    };
  }
  function segmentColor(segment) {
    return segment.color || modeInfo(segment.mode).defaultColor;
  }
  var STATUS = {
    verified:  { label: '已驗證', color: '#34d399' },
    estimated: { label: '估計',   color: '#fbbf24' },
    manual:    { label: '手動',   color: '#c084fc' }
  };

  function segmentPoints(segment) {
    var a = anim();
    if (segment.geometry && segment.geometry.length >= 2) return segment.geometry;
    if (normalizeMode(segment.mode) === 'airplane' && segment.from && segment.to) {
      return geo().greatCirclePoints(segment.from, segment.to, 72);
    }
    if (a && a.segmentPoints) return a.segmentPoints(segment);
    var pts = [];
    if (segment.from) pts.push({ lat: segment.from.lat, lng: segment.from.lng });
    (segment.waypoints || []).forEach(function (w) { pts.push({ lat: w.lat, lng: w.lng }); });
    if (segment.to) pts.push({ lat: segment.to.lat, lng: segment.to.lng });
    return pts.length ? pts : [{ lat: 0, lng: 0 }, { lat: 0, lng: 0 }];
  }
  function segmentsOf(journey) {
    if (!journey) return [];
    return Array.isArray(journey) ? journey : (journey.segments || []);
  }

  /* ---------------- canvas helpers ---------------- */
  var FONT = '"Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif';
  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }
  function label(ctx, text, x, y, opts) {
    opts = opts || {};
    ctx.save();
    ctx.font = (opts.weight || 600) + ' ' + (opts.size || 13) + 'px ' + FONT;
    ctx.textAlign = opts.align || 'left';
    ctx.textBaseline = 'middle';
    if (opts.halo !== false) {
      ctx.lineWidth = 3.5; ctx.strokeStyle = opts.haloColor || 'rgba(8,12,20,0.75)';
      ctx.lineJoin = 'round';
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = opts.color || '#f8fafc';
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  /* ---------------- vehicle icons ----------------
     Each icon is drawn centred on (0,0), facing up (north), inside a
     box of roughly `s` px. drawVehicle rotates to bearing. */
  function body(ctx, w, h, r, fill) {
    roundRectPath(ctx, -w / 2, -h / 2, w, h, r);
    ctx.fillStyle = fill; ctx.fill();
    ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(8,12,20,0.45)'; ctx.stroke();
  }
  function windshield(ctx, w, y, h) {
    roundRectPath(ctx, -w / 2, y, w, h, h / 2.4);
    ctx.fillStyle = 'rgba(15,23,42,0.85)'; ctx.fill();
  }
  function wheels(ctx, w, h, s) {
    ctx.fillStyle = '#0f172a';
    [[-w / 2, -h * 0.3], [w / 2, -h * 0.3], [-w / 2, h * 0.3], [w / 2, h * 0.3]]
      .forEach(function (p) {
        roundRectPath(ctx, p[0] - s * 0.045, p[1] - s * 0.09, s * 0.09, s * 0.18, s * 0.04);
        ctx.fill();
      });
  }
  function trainIcon(variant) {
    return function (ctx, s, color) {
      var w = s * 0.52, h = s * (variant === 'tram' ? 0.92 : 1.05);
      if (variant === 'tram') { /* pantograph */
        ctx.strokeStyle = 'rgba(15,23,42,0.8)'; ctx.lineWidth = s * 0.045;
        ctx.beginPath();
        ctx.moveTo(-w * 0.3, -h * 0.08); ctx.lineTo(0, -h * 0.3); ctx.lineTo(w * 0.3, -h * 0.08);
        ctx.moveTo(-w * 0.34, -h * 0.34); ctx.lineTo(w * 0.34, -h * 0.34);
        ctx.stroke();
      }
      if (variant === 'highspeed') { /* pointed nose */
        ctx.beginPath();
        ctx.moveTo(0, -h / 2);
        ctx.quadraticCurveTo(w / 2, -h * 0.28, w / 2, -h * 0.05);
        ctx.lineTo(w / 2, h / 2 - s * 0.08);
        ctx.quadraticCurveTo(w / 2, h / 2, w / 2 - s * 0.08, h / 2);
        ctx.lineTo(-w / 2 + s * 0.08, h / 2);
        ctx.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - s * 0.08);
        ctx.lineTo(-w / 2, -h * 0.05);
        ctx.quadraticCurveTo(-w / 2, -h * 0.28, 0, -h / 2);
        ctx.closePath();
        ctx.fillStyle = '#f8fafc'; ctx.fill();
        ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(8,12,20,0.45)'; ctx.stroke();
      } else {
        body(ctx, w, h, s * 0.16, '#f8fafc');
      }
      /* colour stripe along the body */
      ctx.fillStyle = color;
      roundRectPath(ctx, -w / 2 + s * 0.03, -h * 0.16, w - s * 0.06, s * 0.13, s * 0.05);
      ctx.fill();
      windshield(ctx, w * 0.72, -h / 2 + s * (variant === 'highspeed' ? 0.2 : 0.09), s * 0.16);
      /* side windows */
      ctx.fillStyle = 'rgba(15,23,42,0.55)';
      for (var i = 0; i < 3; i++) {
        var y = h * 0.02 + i * h * 0.16;
        roundRectPath(ctx, -w / 2 + s * 0.05, y, s * 0.09, h * 0.1, s * 0.03); ctx.fill();
        roundRectPath(ctx, w / 2 - s * 0.14, y, s * 0.09, h * 0.1, s * 0.03); ctx.fill();
      }
      /* headlights */
      ctx.fillStyle = '#fde68a';
      [-1, 1].forEach(function (side) {
        ctx.beginPath();
        ctx.arc(side * w * 0.3, -h / 2 + s * 0.055, s * 0.045, 0, Math.PI * 2);
        ctx.fill();
      });
    };
  }
  function roadIcon(variant) {
    return function (ctx, s, color) {
      var isBus = variant === 'bus';
      var w = s * (isBus ? 0.56 : 0.5), h = s * (isBus ? 1.05 : 0.92);
      wheels(ctx, w, h, s);
      body(ctx, w, h, s * (isBus ? 0.12 : 0.17), variant === 'taxi' ? '#facc15' : color);
      windshield(ctx, w * 0.74, -h * 0.34, s * 0.17);
      windshield(ctx, w * 0.7, h * 0.24, s * 0.13);
      if (isBus) {
        ctx.fillStyle = 'rgba(15,23,42,0.55)';
        for (var i = 0; i < 3; i++) {
          var y = -h * 0.1 + i * h * 0.14;
          roundRectPath(ctx, -w / 2 + s * 0.045, y, s * 0.09, h * 0.09, s * 0.03); ctx.fill();
          roundRectPath(ctx, w / 2 - s * 0.135, y, s * 0.09, h * 0.09, s * 0.03); ctx.fill();
        }
        ctx.fillStyle = 'rgba(248,250,252,0.9)';
        roundRectPath(ctx, -w * 0.32, -h / 2 + s * 0.045, w * 0.64, s * 0.09, s * 0.04); ctx.fill();
      } else {
        /* roof */
        roundRectPath(ctx, -w * 0.36, -h * 0.13, w * 0.72, h * 0.34, s * 0.09);
        ctx.fillStyle = 'rgba(255,255,255,0.28)'; ctx.fill();
      }
      if (variant === 'taxi') {
        roundRectPath(ctx, -s * 0.2, -s * 0.09, s * 0.4, s * 0.18, s * 0.05);
        ctx.fillStyle = '#0f172a'; ctx.fill();
        ctx.fillStyle = '#facc15';
        ctx.font = '700 ' + Math.max(6, s * 0.13) + 'px ' + FONT;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('TAXI', 0, s * 0.005);
      }
      ctx.fillStyle = '#fef9c3';
      [-1, 1].forEach(function (side) {
        ctx.beginPath();
        ctx.arc(side * w * 0.32, -h / 2 + s * 0.05, s * 0.04, 0, Math.PI * 2);
        ctx.fill();
      });
    };
  }

  var VEHICLE_ICONS = {
    airplane: function (ctx, s, color) {
      /* swept-wing jet, nose up */
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.55);
      ctx.quadraticCurveTo(s * 0.09, -s * 0.34, s * 0.1, -s * 0.08);
      ctx.lineTo(s * 0.52, s * 0.22);            /* right wing */
      ctx.lineTo(s * 0.52, s * 0.34);
      ctx.lineTo(s * 0.11, s * 0.2);
      ctx.lineTo(s * 0.1, s * 0.36);
      ctx.lineTo(s * 0.26, s * 0.5);             /* right tailplane */
      ctx.lineTo(s * 0.26, s * 0.56);
      ctx.lineTo(s * 0.05, s * 0.48);
      ctx.lineTo(-s * 0.05, s * 0.48);
      ctx.lineTo(-s * 0.26, s * 0.56);
      ctx.lineTo(-s * 0.26, s * 0.5);
      ctx.lineTo(-s * 0.1, s * 0.36);
      ctx.lineTo(-s * 0.11, s * 0.2);
      ctx.lineTo(-s * 0.52, s * 0.34);
      ctx.lineTo(-s * 0.52, s * 0.22);
      ctx.lineTo(-s * 0.1, -s * 0.08);
      ctx.quadraticCurveTo(-s * 0.09, -s * 0.34, 0, -s * 0.55);
      ctx.closePath();
      ctx.fillStyle = '#f8fafc'; ctx.fill();
      ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(8,12,20,0.45)'; ctx.stroke();
      ctx.fillStyle = color;
      roundRectPath(ctx, -s * 0.045, -s * 0.42, s * 0.09, s * 0.8, s * 0.045); ctx.fill();
      ctx.fillStyle = 'rgba(15,23,42,0.85)';
      ctx.beginPath(); ctx.arc(0, -s * 0.4, s * 0.045, 0, Math.PI * 2); ctx.fill();
    },
    subway: trainIcon('subway'),
    train: trainIcon('train'),
    highspeed: trainIcon('highspeed'),
    tram: trainIcon('tram'),
    ferry: function (ctx, s, color) {
      /* hull, bow up, with wake-friendly taper */
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.56);
      ctx.quadraticCurveTo(s * 0.3, -s * 0.3, s * 0.3, s * 0.1);
      ctx.lineTo(s * 0.26, s * 0.48);
      ctx.quadraticCurveTo(s * 0.24, s * 0.56, s * 0.14, s * 0.56);
      ctx.lineTo(-s * 0.14, s * 0.56);
      ctx.quadraticCurveTo(-s * 0.24, s * 0.56, -s * 0.26, s * 0.48);
      ctx.lineTo(-s * 0.3, s * 0.1);
      ctx.quadraticCurveTo(-s * 0.3, -s * 0.3, 0, -s * 0.56);
      ctx.closePath();
      ctx.fillStyle = '#f8fafc'; ctx.fill();
      ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(8,12,20,0.45)'; ctx.stroke();
      ctx.fillStyle = color;
      roundRectPath(ctx, -s * 0.2, -s * 0.12, s * 0.4, s * 0.42, s * 0.07); ctx.fill();
      ctx.fillStyle = 'rgba(15,23,42,0.8)';
      for (var i = 0; i < 3; i++) {
        roundRectPath(ctx, -s * 0.14, -s * 0.04 + i * s * 0.13, s * 0.28, s * 0.07, s * 0.03);
        ctx.fill();
      }
      ctx.fillStyle = '#0f172a';
      ctx.beginPath(); ctx.arc(0, s * 0.42, s * 0.07, 0, Math.PI * 2); ctx.fill();
    },
    bus: roadIcon('bus'),
    car: roadIcon('car'),
    taxi: roadIcon('taxi'),
    walking: function (ctx, s, color, timeSec) {
      var swing = Math.sin((timeSec || 0) * 7) * s * 0.16;
      ctx.strokeStyle = '#0f172a'; ctx.lineCap = 'round';
      /* legs */
      ctx.lineWidth = s * 0.11;
      ctx.beginPath();
      ctx.moveTo(0, s * 0.08); ctx.lineTo(swing, s * 0.52);
      ctx.moveTo(0, s * 0.08); ctx.lineTo(-swing, s * 0.52);
      ctx.stroke();
      /* torso */
      ctx.strokeStyle = color; ctx.lineWidth = s * 0.17;
      ctx.beginPath(); ctx.moveTo(0, -s * 0.24); ctx.lineTo(0, s * 0.1); ctx.stroke();
      /* arms */
      ctx.lineWidth = s * 0.09;
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.18); ctx.lineTo(-swing * 0.9, s * 0.14);
      ctx.moveTo(0, -s * 0.18); ctx.lineTo(swing * 0.9, s * 0.14);
      ctx.stroke();
      /* head */
      ctx.beginPath(); ctx.arc(0, -s * 0.4, s * 0.16, 0, Math.PI * 2);
      ctx.fillStyle = '#fde68a'; ctx.fill();
      ctx.lineWidth = 1.3; ctx.strokeStyle = 'rgba(8,12,20,0.45)'; ctx.stroke();
    },
    bicycle: function (ctx, s, color, timeSec) {
      var spin = (timeSec || 0) * 6;
      ctx.strokeStyle = '#0f172a'; ctx.lineWidth = s * 0.055; ctx.lineCap = 'round';
      [-0.34, 0.34].forEach(function (fx) {
        ctx.beginPath(); ctx.arc(s * fx, s * 0.26, s * 0.21, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(s * fx, s * 0.26);
        ctx.lineTo(s * fx + Math.cos(spin) * s * 0.19, s * 0.26 + Math.sin(spin) * s * 0.19);
        ctx.moveTo(s * fx, s * 0.26);
        ctx.lineTo(s * fx - Math.cos(spin) * s * 0.19, s * 0.26 - Math.sin(spin) * s * 0.19);
        ctx.stroke();
      });
      /* frame */
      ctx.strokeStyle = color; ctx.lineWidth = s * 0.07;
      ctx.beginPath();
      ctx.moveTo(-s * 0.34, s * 0.26); ctx.lineTo(-s * 0.12, -s * 0.14);
      ctx.lineTo(s * 0.22, -s * 0.1); ctx.lineTo(s * 0.34, s * 0.26);
      ctx.moveTo(-s * 0.12, -s * 0.14); ctx.lineTo(s * 0.02, s * 0.26);
      ctx.lineTo(s * 0.22, -s * 0.1);
      ctx.stroke();
      /* seat + handlebar */
      ctx.strokeStyle = '#0f172a'; ctx.lineWidth = s * 0.06;
      ctx.beginPath();
      ctx.moveTo(-s * 0.2, -s * 0.2); ctx.lineTo(-s * 0.04, -s * 0.2);
      ctx.moveTo(s * 0.16, -s * 0.24); ctx.lineTo(s * 0.3, -s * 0.2);
      ctx.stroke();
      /* rider hint */
      ctx.beginPath(); ctx.arc(s * 0.02, -s * 0.42, s * 0.13, 0, Math.PI * 2);
      ctx.fillStyle = '#fde68a'; ctx.fill();
      ctx.strokeStyle = color; ctx.lineWidth = s * 0.11;
      ctx.beginPath(); ctx.moveTo(-s * 0.08, -s * 0.2); ctx.lineTo(s * 0.02, -s * 0.3); ctx.stroke();
    },
    cablecar: function (ctx, s, color) {
      /* cable */
      ctx.strokeStyle = 'rgba(15,23,42,0.75)'; ctx.lineWidth = s * 0.045;
      ctx.beginPath(); ctx.moveTo(-s * 0.62, -s * 0.62); ctx.lineTo(s * 0.62, -s * 0.34); ctx.stroke();
      /* hanger arm */
      ctx.lineWidth = s * 0.07;
      ctx.beginPath(); ctx.moveTo(s * 0.02, -s * 0.47); ctx.lineTo(0, -s * 0.14); ctx.stroke();
      ctx.beginPath(); ctx.arc(s * 0.02, -s * 0.48, s * 0.07, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a'; ctx.fill();
      /* gondola cabin */
      body(ctx, s * 0.72, s * 0.62, s * 0.16, color);
      roundRectPath(ctx, -s * 0.29, -s * 0.06, s * 0.58, s * 0.3, s * 0.08);
      ctx.fillStyle = 'rgba(15,23,42,0.85)'; ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      roundRectPath(ctx, -s * 0.29, -s * 0.06, s * 0.16, s * 0.3, s * 0.08); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      roundRectPath(ctx, -s * 0.36, s * 0.3, s * 0.72, s * 0.09, s * 0.04); ctx.fill();
    }
  };
  /* Aliases share the canonical drawing. */
  Object.keys(MODE_ALIASES).forEach(function (alias) {
    if (!VEHICLE_ICONS[alias]) VEHICLE_ICONS[alias] = VEHICLE_ICONS[MODE_ALIASES[alias]];
  });

  var UPRIGHT = { walking: true, bicycle: true, cablecar: true };
  function drawVehicle(ctx, mode, x, y, size, color, bearingDeg, timeSec) {
    var canonical = normalizeMode(mode);
    var draw = VEHICLE_ICONS[canonical] || VEHICLE_ICONS.car;
    ctx.save();
    ctx.translate(x, y);
    /* soft shadow */
    ctx.save();
    ctx.translate(size * 0.06, size * 0.14);
    ctx.scale(1, 0.42);
    ctx.beginPath(); ctx.arc(0, 0, size * 0.42, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(2,6,16,0.32)'; ctx.fill();
    ctx.restore();
    /* pulse ring */
    var phase = ((timeSec || 0) % 1.6) / 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, size * (0.55 + phase * 0.55), 0, Math.PI * 2);
    ctx.strokeStyle = hexWithAlpha(color || '#60a5fa', 0.45 * (1 - phase));
    ctx.lineWidth = 2.5;
    ctx.stroke();
    /* white disc backing for legibility on busy tiles */
    ctx.beginPath(); ctx.arc(0, 0, size * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(248,250,252,0.92)'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = color || '#60a5fa'; ctx.stroke();
    if (!UPRIGHT[canonical] && bearingDeg != null && isFinite(bearingDeg)) {
      ctx.rotate(toRad(bearingDeg));
    }
    draw(ctx, size, color || '#60a5fa', timeSec || 0);
    ctx.restore();
  }
  function hexWithAlpha(hex, alpha) {
    if (!hex || hex[0] !== '#' || hex.length < 7) return 'rgba(96,165,250,' + alpha + ')';
    var r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16),
        b = parseInt(hex.slice(5, 7), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + clamp(alpha, 0, 1) + ')';
  }

  /* ---------------- coarse land map for the globe (72 x 36, 5° cells) ----------------
     Row 0 = 87.5°N, col 0 = 177.5°W. '#' = land. Deliberately coarse:
     rendered as a dotted grid it reads as a premium stylised earth. */
  var LAND_MAP = [
    '                    #      ##                                           ',
    '                  ###     ####        #       #       #                 ',
    '              ##  ####   ######              ##     ###   ##            ',
    '     ##      ########   #######             #################   #       ',
    '    ####   ##########  ######      #       ######################      ',
    '   #####  ###########  ####        ##     ########################     ',
    '    ##################             ##    #########################     ',
    '     #################            ####  ##########################  #  ',
    '      ################            ###############################     ',
    '       ###############           #################################    ',
    '        #############     #     ##################################     ',
    '         ###########          #################################        ',
    '          #########          ###############################           ',
    '           ########         ############################               ',
    '            ######         ##########################                  ',
    '             #####        ########################                     ',
    '              #####      #######################                       ',
    '               ######    #####################                         ',
    '                ######   ###################                           ',
    '                #######  #################          #                  ',
    '                 ######  ################        ######                ',
    '                 #####   ###############        ########               ',
    '                  ####   ##############  #     ##########              ',
    '                  ####    ############         ##########              ',
    '                  ###      ##########          ########                ',
    '                  ###       ########            ######          #      ',
    '                   ##        ######              ####          ##      ',
    '                   ##         ####                            ##       ',
    '                    #          ##                              #        ',
    '                    #                                                  ',
    '                                                                       ',
    '          #####################################################        ',
    '      ################################################################ ',
    '    ################################################################## ',
    '  #################################################################### ',
    '########################################################################'
  ];

  /* Orthographic projection. Returns {x,y,visible} in unit-disc space. */
  function orthoProject(lat, lng, centerLat, centerLng) {
    var la = toRad(lat), lo = toRad(wrapLng(lng - centerLng));
    var la0 = toRad(centerLat);
    var cosc = Math.sin(la0) * Math.sin(la) + Math.cos(la0) * Math.cos(la) * Math.cos(lo);
    return {
      x: Math.cos(la) * Math.sin(lo),
      y: Math.cos(la0) * Math.sin(la) - Math.sin(la0) * Math.cos(la) * Math.cos(lo),
      visible: cosc > 0.02,
      cosc: cosc
    };
  }

  /* Octilinear straightening for the schematic view: quantise each step's
     direction to a multiple of 45° while preserving step lengths. */
  function straightenSchematic(points) {
    if (!points || points.length < 2) return (points || []).slice();
    var out = [{ x: points[0].x, y: points[0].y }];
    for (var i = 1; i < points.length; i++) {
      var dx = points[i].x - points[i - 1].x;
      var dy = points[i].y - points[i - 1].y;
      var len = Math.hypot(dx, dy);
      if (len < 0.5) continue;
      var step = Math.PI / 4;
      var ang = Math.round(Math.atan2(dy, dx) / step) * step;
      var prev = out[out.length - 1];
      out.push({ x: prev.x + Math.cos(ang) * len, y: prev.y + Math.sin(ang) * len });
    }
    return out;
  }
  function polylineLength(points) {
    var total = 0;
    for (var i = 1; i < points.length; i++) {
      total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    return total;
  }
  function pointAlongPolyline(points, dist) {
    if (!points.length) return { x: 0, y: 0, angle: 0 };
    var remaining = Math.max(0, dist);
    for (var i = 1; i < points.length; i++) {
      var dx = points[i].x - points[i - 1].x, dy = points[i].y - points[i - 1].y;
      var len = Math.hypot(dx, dy);
      if (remaining <= len || i === points.length - 1) {
        var t = len > 0 ? clamp(remaining / len, 0, 1) : 0;
        return {
          x: points[i - 1].x + dx * t, y: points[i - 1].y + dy * t,
          angle: Math.atan2(dy, dx)
        };
      }
      remaining -= len;
    }
    var last = points[points.length - 1];
    return { x: last.x, y: last.y, angle: 0 };
  }
  function nearestOnPolyline(points, p) {
    var best = null, bestD = Infinity, travelled = 0, bestAlong = 0;
    for (var i = 1; i < points.length; i++) {
      var a = points[i - 1], b = points[i];
      var dx = b.x - a.x, dy = b.y - a.y;
      var len2 = dx * dx + dy * dy;
      var t = len2 > 0 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1) : 0;
      var q = { x: a.x + dx * t, y: a.y + dy * t };
      var d = Math.hypot(p.x - q.x, p.y - q.y);
      if (d < bestD) { bestD = d; best = q; bestAlong = travelled + Math.sqrt(len2) * t; }
      travelled += Math.sqrt(len2);
    }
    return { point: best || p, distance: bestD, along: bestAlong };
  }

  /* ---------------- renderer ---------------- */
  var TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var ATTRIBUTION = '© OpenStreetMap contributors';

  function createRenderer(canvas, opts) {
    opts = opts || {};
    if (!canvas || typeof canvas.getContext !== 'function') {
      throw new Error('createRenderer 需要 canvas 元素');
    }
    var ctx = canvas.getContext('2d');
    var dpr = opts.dpr || opts.devicePixelRatio ||
      (typeof root.devicePixelRatio === 'number' ? root.devicePixelRatio : 1);
    var viewW = opts.width || canvas.width || 960;
    var viewH = opts.height || canvas.height || 540;
    var tileUrl = opts.tileUrl || TILE_URL;
    var tileCache = new Map();
    var MAX_TILES = 512;

    var camera = { centerLat: 23.7, centerLng: 121, zoom: 7 };
    var target = { centerLat: camera.centerLat, centerLng: camera.centerLng, zoom: camera.zoom };
    if (opts.center) {
      camera.centerLat = target.centerLat = opts.center.lat;
      camera.centerLng = target.centerLng = opts.center.lng;
    }
    if (opts.zoom != null) camera.zoom = target.zoom = opts.zoom;

    var timelineCache = { journey: null, timeline: null };
    var lastState = null;
    var lastRenderTs = null;
    var cameraSnapped = false;

    function resize(w, h, newDpr) {
      viewW = w; viewH = h;
      if (newDpr) dpr = newDpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      if (canvas.style) {
        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
      }
    }
    if (opts.width && opts.height) resize(viewW, viewH, dpr);

    function setCamera(lat, lng, zoom) {
      camera.centerLat = target.centerLat = lat;
      camera.centerLng = target.centerLng = wrapLng(lng);
      if (zoom != null) camera.zoom = target.zoom = zoom;
    }
    function flyTo(lat, lng, zoom) {
      target.centerLat = lat;
      target.centerLng = wrapLng(lng);
      if (zoom != null) target.zoom = zoom;
    }
    /* Exponential smoothing toward target; call once per frame with dt seconds. */
    function update(dt) {
      var k = 1 - Math.exp(-Math.max(0, dt || 0) * 3.2);
      camera.centerLat = lerp(camera.centerLat, target.centerLat, k);
      camera.centerLng = wrapLng(camera.centerLng +
        wrapLng(target.centerLng - camera.centerLng) * k);
      camera.zoom = lerp(camera.zoom, target.zoom, k);
      if (Math.abs(camera.zoom - target.zoom) < 0.001) camera.zoom = target.zoom;
      return camera;
    }

    function latLngToScreen(lat, lng) {
      if (lat && typeof lat === 'object') { lng = lat.lng; lat = lat.lat; }
      var g = geo();
      var c = g.project(camera.centerLat, camera.centerLng, camera.zoom);
      var p = g.project(lat, lng, camera.zoom);
      /* Pick the world copy nearest the camera (antimeridian-safe). */
      var world = 256 * Math.pow(2, camera.zoom);
      var dx = p.x - c.x;
      if (dx > world / 2) dx -= world;
      if (dx < -world / 2) dx += world;
      return { x: viewW / 2 + dx, y: viewH / 2 + (p.y - c.y) };
    }
    function screenToLatLng(x, y) {
      if (x && typeof x === 'object') { y = x.y; x = x.x; }
      var g = geo();
      var c = g.project(camera.centerLat, camera.centerLng, camera.zoom);
      return g.unproject(c.x + (x - viewW / 2), c.y + (y - viewH / 2), camera.zoom);
    }

    function getTile(z, x, y) {
      var key = z + '/' + x + '/' + y;
      var entry = tileCache.get(key);
      if (entry) return entry;
      entry = { img: null, loaded: false, failed: false };
      if (tileCache.size >= MAX_TILES) {
        var firstKey = tileCache.keys().next().value;
        tileCache.delete(firstKey);
      }
      tileCache.set(key, entry);
      var ImageCtor = opts.Image || root.Image;
      if (typeof ImageCtor === 'function') {
        var img = new ImageCtor();
        img.crossOrigin = 'anonymous';
        img.onload = function () {
          entry.loaded = true;
          if (typeof opts.onTileLoad === 'function') opts.onTileLoad();
        };
        img.onerror = function () { entry.failed = true; };
        img.src = tileUrl.replace('{z}', z).replace('{x}', x).replace('{y}', y);
        entry.img = img;
      } else {
        entry.failed = true;
      }
      return entry;
    }

    function drawTiles() {
      var g = geo();
      var z = clamp(Math.round(camera.zoom), 0, 19);
      var scale = Math.pow(2, camera.zoom - z);
      var center = g.project(camera.centerLat, camera.centerLng, z);
      var halfW = viewW / 2 / scale, halfH = viewH / 2 / scale;
      var tilesPerRow = Math.pow(2, z);
      var x0 = Math.floor((center.x - halfW) / 256), x1 = Math.floor((center.x + halfW) / 256);
      var y0 = Math.floor((center.y - halfH) / 256), y1 = Math.floor((center.y + halfH) / 256);
      ctx.fillStyle = '#dbe7dd';
      ctx.fillRect(0, 0, viewW, viewH);
      for (var ty = y0; ty <= y1; ty++) {
        if (ty < 0 || ty >= tilesPerRow) continue;
        for (var tx = x0; tx <= x1; tx++) {
          var wrappedX = ((tx % tilesPerRow) + tilesPerRow) % tilesPerRow;
          var sx = viewW / 2 + (tx * 256 - center.x) * scale;
          var sy = viewH / 2 + (ty * 256 - center.y) * scale;
          var size = 256 * scale + 1;
          var tile = getTile(z, wrappedX, ty);
          if (tile.loaded && tile.img) {
            ctx.drawImage(tile.img, sx, sy, size, size);
          } else {
            ctx.fillStyle = (tx + ty) % 2 === 0 ? '#e2ece4' : '#d7e4da';
            ctx.fillRect(sx, sy, size, size);
          }
        }
      }
      /* Gentle darkening so vivid routes and white labels stay legible. */
      ctx.fillStyle = 'rgba(10,16,28,0.14)';
      ctx.fillRect(0, 0, viewW, viewH);
    }

    function strokePath(screenPts, style) {
      if (screenPts.length < 2) return;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(screenPts[0].x, screenPts[0].y);
      for (var i = 1; i < screenPts.length; i++) ctx.lineTo(screenPts[i].x, screenPts[i].y);
      ctx.strokeStyle = style.color;
      ctx.lineWidth = style.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = style.alpha != null ? style.alpha : 1;
      ctx.setLineDash(style.dash || []);
      ctx.stroke();
      ctx.restore();
    }
    function dashFor(segment) {
      if (segment.dataStatus === 'estimated') return [11, 9];
      if (segment.dataStatus === 'manual') return [2, 8];
      return [];
    }
    function toScreenPoints(points) {
      return points.map(function (p) { return latLngToScreen(p.lat, p.lng); });
    }
    /* Split a geometry into travelled / remaining screen polylines. */
    function splitGeometry(points, progress) {
      var g = geo();
      var total = g.pathLength(points);
      var cut = total * clamp(progress, 0, 1);
      var done = [], rest = [];
      var travelled = 0;
      for (var i = 0; i < points.length; i++) {
        if (i === 0) { done.push(points[0]); continue; }
        var segLen = g.haversine(points[i - 1], points[i]);
        if (travelled + segLen <= cut) {
          done.push(points[i]);
        } else if (travelled >= cut) {
          if (!rest.length) rest.push(done[done.length - 1] || points[i - 1]);
          rest.push(points[i]);
        } else {
          var mid = g.interpolateAlongPath(points, cut);
          done.push({ lat: mid.lat, lng: mid.lng });
          rest.push({ lat: mid.lat, lng: mid.lng }, points[i]);
        }
        travelled += segLen;
      }
      if (!rest.length && done.length) rest = [done[done.length - 1]];
      return { done: done, rest: rest };
    }

    function drawPin(p, name, color, isStart) {
      var s = latLngToScreen(p.lat, p.lng);
      ctx.save();
      ctx.beginPath(); ctx.arc(s.x, s.y, 9, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = '#f8fafc'; ctx.stroke();
      ctx.beginPath(); ctx.arc(s.x, s.y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = '#f8fafc'; ctx.fill();
      ctx.restore();
      if (name) {
        label(ctx, (isStart ? '起點 ' : '終點 ') + name, s.x + 14, s.y, { size: 13.5 });
      }
    }

    function drawRoute(state, tl) {
      var segments = segmentsOf(state.journey);
      var currentIndex = tl ? tl.index : -1;
      segments.forEach(function (segment, i) {
        var pts = segmentPoints(segment);
        var color = segmentColor(segment);
        var dash = dashFor(segment);
        var isCurrent = i === currentIndex;
        var isDone = currentIndex >= 0 && i < currentIndex;
        if (isCurrent) {
          var split = splitGeometry(pts, tl.progress);
          strokePath(toScreenPoints(split.rest),
            { color: color, width: 5, alpha: 0.35, dash: dash });
          strokePath(toScreenPoints(split.done),
            { color: 'rgba(248,250,252,0.9)', width: 9, alpha: 0.85, dash: [] });
          strokePath(toScreenPoints(split.done),
            { color: color, width: 5.5, alpha: 1, dash: dash });
        } else {
          var alpha = isDone ? 0.95 : 0.38;
          if (isDone) {
            strokePath(toScreenPoints(pts),
              { color: 'rgba(248,250,252,0.85)', width: 8.5, alpha: 0.8, dash: [] });
          }
          strokePath(toScreenPoints(pts),
            { color: color, width: isDone ? 5.5 : 4.5, alpha: alpha, dash: dash });
        }
        /* stations */
        (segment.stations || []).forEach(function (st) {
          var p = latLngToScreen(st.lat, st.lng);
          ctx.save();
          ctx.beginPath(); ctx.arc(p.x, p.y, isCurrent ? 5 : 3.6, 0, Math.PI * 2);
          ctx.fillStyle = '#f8fafc'; ctx.fill();
          ctx.lineWidth = 2.4; ctx.strokeStyle = color; ctx.stroke();
          ctx.restore();
          if (state.showLabels !== false && isCurrent && st.name) {
            label(ctx, st.name, p.x + 9, p.y - 8, { size: 12, weight: 500 });
          }
        });
        /* manual-editing waypoint handles */
        if (state.editingSegmentId && segment.id === state.editingSegmentId) {
          (segment.waypoints || []).forEach(function (w) {
            var p = latLngToScreen(w.lat, w.lng);
            ctx.save();
            ctx.beginPath(); ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
            ctx.fillStyle = '#f8fafc'; ctx.fill();
            ctx.lineWidth = 3; ctx.strokeStyle = color; ctx.stroke();
            ctx.restore();
          });
        }
      });
      if (segments.length) {
        var first = segments[0], last = segments[segments.length - 1];
        if (first.from) drawPin(first.from, first.from.name, '#22c55e', true);
        if (last.to) drawPin(last.to, last.to.name, '#ef4444', false);
      }
    }

    /* ---------------- globe view (airplane) ---------------- */
    function drawGlobe(state, tl) {
      var segment = tl.segment;
      var color = segmentColor(segment);
      var cx = viewW / 2, cy = viewH / 2;
      var R = Math.min(viewW, viewH) * 0.42;

      var bg = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, Math.max(viewW, viewH) * 0.75);
      bg.addColorStop(0, '#12233f'); bg.addColorStop(0.55, '#0a1526'); bg.addColorStop(1, '#050a14');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, viewW, viewH);
      /* deterministic starfield */
      ctx.save();
      for (var i = 0; i < 140; i++) {
        var sx = ((i * 7919) % 1000) / 1000 * viewW;
        var sy = ((i * 104729) % 1000) / 1000 * viewH;
        if (Math.hypot(sx - cx, sy - cy) < R * 1.06) continue;
        ctx.globalAlpha = 0.25 + ((i * 31) % 10) / 14;
        ctx.fillStyle = '#e2e8f0';
        ctx.beginPath(); ctx.arc(sx, sy, (i % 3) * 0.5 + 0.6, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();

      /* atmosphere glow + ocean disc */
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R * 1.045, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(56,189,248,0.16)'; ctx.fill();
      var ocean = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
      ocean.addColorStop(0, '#1d4e79'); ocean.addColorStop(0.6, '#123a63'); ocean.addColorStop(1, '#0a2748');
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fillStyle = ocean; ctx.fill();
      ctx.clip();

      /* Globe camera rides with the plane so the arc sweeps beneath it;
         this matches the animation cameraHint (globe centre = vehicle). */
      var cLat = tl.vehiclePos ? tl.vehiclePos.lat : camera.centerLat;
      var cLng = tl.vehiclePos ? tl.vehiclePos.lng : camera.centerLng;
      function proj(lat, lng) {
        var p = orthoProject(lat, lng, cLat, cLng);
        return { x: cx + p.x * R, y: cy - p.y * R, visible: p.visible, cosc: p.cosc };
      }
      /* graticule */
      ctx.strokeStyle = 'rgba(148,197,255,0.18)';
      ctx.lineWidth = 1;
      var latLine, lngLine, a, b;
      for (latLine = -60; latLine <= 60; latLine += 20) {
        ctx.beginPath();
        var started = false;
        for (lngLine = -180; lngLine <= 180; lngLine += 3) {
          var p1 = proj(latLine, lngLine);
          if (!p1.visible) { started = false; continue; }
          if (!started) { ctx.moveTo(p1.x, p1.y); started = true; } else ctx.lineTo(p1.x, p1.y);
        }
        ctx.stroke();
      }
      for (lngLine = -180; lngLine < 180; lngLine += 20) {
        ctx.beginPath();
        var started2 = false;
        for (latLine = -85; latLine <= 85; latLine += 3) {
          var p2 = proj(latLine, lngLine);
          if (!p2.visible) { started2 = false; continue; }
          if (!started2) { ctx.moveTo(p2.x, p2.y); started2 = true; } else ctx.lineTo(p2.x, p2.y);
        }
        ctx.stroke();
      }
      /* dotted landmass */
      var dotR = Math.max(1.4, R * 0.0085);
      for (var row = 0; row < LAND_MAP.length; row++) {
        var line = LAND_MAP[row];
        var cellLat = 87.5 - row * 5;
        for (var col = 0; col < 72 && col < line.length; col++) {
          if (line[col] !== '#') continue;
          var cellLng = -177.5 + col * 5;
          var dp = proj(cellLat, cellLng);
          if (!dp.visible) continue;
          ctx.globalAlpha = 0.35 + 0.65 * clamp(dp.cosc, 0, 1);
          ctx.fillStyle = '#7dd3a8';
          ctx.beginPath(); ctx.arc(dp.x, dp.y, dotR, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      ctx.restore();

      /* rim light */
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(125,211,252,0.55)'; ctx.stroke();
      ctx.restore();

      /* great-circle arc with altitude lift */
      var g = geo();
      var arcPts = (segment.geometry && segment.geometry.length >= 2)
        ? segment.geometry
        : g.greatCirclePoints(segment.from, segment.to, 96);
      var progress = tl.progress;
      var liftMax = R * 0.16;
      function lifted(p, tAlong) {
        var base = proj(p.lat, p.lng);
        var lift = Math.sin(Math.PI * clamp(tAlong, 0, 1)) * liftMax;
        var dx = base.x - cx, dy = base.y - cy;
        var d = Math.hypot(dx, dy) || 1;
        return {
          x: base.x + dx / d * lift, y: base.y + dy / d * lift,
          groundX: base.x, groundY: base.y, visible: base.visible
        };
      }
      var screenArc = arcPts.map(function (p, i) {
        return lifted(p, arcPts.length > 1 ? i / (arcPts.length - 1) : 0);
      });
      function strokeArc(pts, alpha, width, dash) {
        ctx.save();
        ctx.beginPath();
        var pen = false;
        pts.forEach(function (p) {
          if (!p.visible) { pen = false; return; }
          if (!pen) { ctx.moveTo(p.x, p.y); pen = true; } else ctx.lineTo(p.x, p.y);
        });
        ctx.strokeStyle = color; ctx.globalAlpha = alpha;
        ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.setLineDash(dash || []);
        ctx.stroke();
        ctx.restore();
      }
      var splitAt = Math.floor(progress * (screenArc.length - 1));
      strokeArc(screenArc, 0.35, 3, dashFor(segment));
      strokeArc(screenArc.slice(0, splitAt + 2), 1, 4, dashFor(segment));

      /* endpoints */
      [[segment.from, '#22c55e'], [segment.to, '#ef4444']].forEach(function (pair) {
        var place = pair[0];
        if (!place) return;
        var p = proj(place.lat, place.lng);
        if (!p.visible) return;
        ctx.save();
        ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = pair[1]; ctx.fill();
        ctx.lineWidth = 2.5; ctx.strokeStyle = '#f8fafc'; ctx.stroke();
        ctx.restore();
        if (place.name && state.showLabels !== false) {
          label(ctx, place.name, p.x + 11, p.y, { size: 13.5 });
        }
      });

      /* plane + ground shadow */
      var pos = tl.vehiclePos || segment.from;
      if (pos) {
        var planePt = lifted(pos, progress);
        if (planePt.visible) {
          ctx.save();
          ctx.beginPath();
          ctx.ellipse(planePt.groundX, planePt.groundY, 13, 5, 0, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(2,6,16,0.4)'; ctx.fill();
          ctx.restore();
          var ahead = screenArc[Math.min(screenArc.length - 1, splitAt + 2)] || planePt;
          var behind = screenArc[Math.max(0, splitAt - 1)] || planePt;
          var screenBearing = toDeg(Math.atan2(ahead.x - behind.x, -(ahead.y - behind.y)));
          drawVehicle(ctx, 'airplane', planePt.x, planePt.y, 46, color,
            screenBearing, state.timeSec || 0);
        }
      }
    }

    /* ---------------- schematic view (subway) ---------------- */
    function drawSchematic(state, tl) {
      var segment = tl.segment;
      var color = segmentColor(segment);
      ctx.fillStyle = '#0b1220';
      ctx.fillRect(0, 0, viewW, viewH);
      /* grid dots */
      ctx.save();
      ctx.fillStyle = 'rgba(148,163,184,0.16)';
      for (var gx = 24; gx < viewW; gx += 34) {
        for (var gy = 24; gy < viewH; gy += 34) {
          ctx.beginPath(); ctx.arc(gx, gy, 1.4, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.restore();

      var pts = segmentPoints(segment);
      var g = geo();
      var bounds = g.boundsOf(pts);
      var padX = Math.max(90, viewW * 0.12), padY = Math.max(110, viewH * 0.2);
      var spanLng = Math.max(0.001, bounds.maxLng - bounds.minLng);
      var spanLat = Math.max(0.001, bounds.maxLat - bounds.minLat);
      var scale = Math.min((viewW - padX * 2) / spanLng, (viewH - padY * 2) / spanLat);
      var midLng = (bounds.minLng + bounds.maxLng) / 2;
      var midLat = (bounds.minLat + bounds.maxLat) / 2;
      function projectSchematic(p) {
        var lng = midLng + wrapLng(p.lng - midLng);
        return {
          x: viewW / 2 + (lng - midLng) * scale,
          y: viewH / 2 - (p.lat - midLat) * scale
        };
      }
      var raw = pts.map(projectSchematic);
      /* Resample long straight runs so octilinear steps stay even. */
      var schematic = straightenSchematic(raw);
      /* Re-centre the straightened line in the viewport. */
      var xs = schematic.map(function (p) { return p.x; });
      var ys = schematic.map(function (p) { return p.y; });
      var offX = viewW / 2 - (Math.min.apply(null, xs) + Math.max.apply(null, xs)) / 2;
      var offY = viewH / 2 - (Math.min.apply(null, ys) + Math.max.apply(null, ys)) / 2;
      schematic = schematic.map(function (p) { return { x: p.x + offX, y: p.y + offY }; });

      var progress = tl.progress;
      var totalLen = polylineLength(schematic);
      /* upcoming (faded) then travelled (full colour, draw-on) */
      strokePath(schematic, { color: color, width: 13, alpha: 0.28, dash: dashFor(segment) });
      var donePts = [];
      var remaining = totalLen * progress;
      for (var i = 0; i < schematic.length; i++) {
        if (i === 0) { donePts.push(schematic[0]); continue; }
        var segLen = Math.hypot(schematic[i].x - schematic[i - 1].x,
                                schematic[i].y - schematic[i - 1].y);
        if (remaining >= segLen) { donePts.push(schematic[i]); remaining -= segLen; }
        else {
          donePts.push(pointAlongPolyline([schematic[i - 1], schematic[i]], remaining));
          break;
        }
      }
      strokePath(donePts, { color: color, width: 13, alpha: 1, dash: dashFor(segment) });

      /* stations snapped onto the schematic line */
      var stations = (segment.stations && segment.stations.length)
        ? segment.stations
        : [segment.from, segment.to].filter(Boolean);
      stations.forEach(function (st, i) {
        var near = nearestOnPolyline(schematic, projectSchematic(st));
        var p = near.point;
        var reached = totalLen > 0 && near.along / totalLen <= progress + 0.001;
        ctx.save();
        ctx.beginPath(); ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
        ctx.fillStyle = '#0b1220'; ctx.fill();
        ctx.lineWidth = 4.5;
        ctx.strokeStyle = reached ? color : 'rgba(226,232,240,0.65)';
        ctx.stroke();
        ctx.beginPath(); ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2);
        ctx.fillStyle = '#f8fafc'; ctx.fill();
        ctx.restore();
        if (st.name && state.showLabels !== false) {
          var above = i % 2 === 0;
          label(ctx, st.name, p.x, p.y + (above ? -24 : 24),
            { size: 14, align: 'center', haloColor: 'rgba(5,10,20,0.85)' });
        }
      });

      /* line badge + heading */
      var info = modeInfo(segment.mode);
      var badgeText = segment.lineName || info.label;
      ctx.save();
      ctx.font = '700 15px ' + FONT;
      var badgeW = ctx.measureText(badgeText).width + 34;
      var badgeY = viewH - 104;
      roundRectPath(ctx, 28, badgeY, badgeW, 34, 17);
      ctx.fillStyle = color; ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, 28 + badgeW / 2, badgeY + 17.5);
      ctx.restore();
      label(ctx, '地下鐵路線圖', 28, viewH - 132, { size: 21, weight: 700, halo: false, color: '#f1f5f9' });
      if (segment.from && segment.to) {
        label(ctx, segment.from.name + ' → ' + segment.to.name, 28, viewH - 48,
          { size: 13.5, weight: 500, halo: false, color: 'rgba(226,232,240,0.75)' });
      }

      /* vehicle on the line */
      var vp = pointAlongPolyline(schematic, totalLen * progress);
      var bearing = toDeg(Math.atan2(Math.cos(vp.angle), -Math.sin(vp.angle))) ;
      drawVehicle(ctx, segment.mode, vp.x, vp.y, 42, color, bearing, state.timeSec || 0);
    }

    /* ---------------- title card + chrome ---------------- */
    function drawTitleCard(state, tl) {
      var segment = tl.segment;
      if (!segment) return;
      var localT = tl.localT || 0;
      if (localT > 1.6) return;
      var alpha = localT < 0.3 ? localT / 0.3
        : (localT > 1.2 ? clamp(1 - (localT - 1.2) / 0.4, 0, 1) : 1);
      if (alpha <= 0) return;
      var info = modeInfo(segment.mode);
      var color = segmentColor(segment);
      var status = STATUS[segment.dataStatus] || STATUS.estimated;
      var g = geo();
      var distM = segment.distanceM || g.pathLength(segmentPoints(segment));
      var distText = distM >= 1000
        ? (Math.round(distM / 100) / 10) + ' 公里'
        : Math.round(distM) + ' 公尺';
      var title = (segment.from ? segment.from.name : '') + ' → ' +
                  (segment.to ? segment.to.name : '');
      var sub = info.label + (segment.lineName ? ' ' + segment.lineName : '') + ' · ' + distText;

      ctx.save();
      ctx.globalAlpha = alpha;
      var slide = (1 - alpha) * 14;
      var x = 28, y = 28 + slide;
      ctx.font = '700 21px ' + FONT;
      var w = Math.max(ctx.measureText(title).width, 240) + 108;
      w = Math.min(w, viewW - 56);
      var h = 86;
      ctx.shadowColor = 'rgba(2,6,16,0.45)';
      ctx.shadowBlur = 22; ctx.shadowOffsetY = 8;
      roundRectPath(ctx, x, y, w, h, 18);
      ctx.fillStyle = 'rgba(10,17,30,0.88)'; ctx.fill();
      ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      /* colour bar */
      roundRectPath(ctx, x, y + 14, 5, h - 28, 2.5);
      ctx.fillStyle = color; ctx.fill();
      /* mini vehicle icon */
      drawVehicle(ctx, segment.mode, x + 42, y + h / 2, 34, color, 90, state.timeSec || 0);
      label(ctx, title, x + 82, y + 32, { size: 21, weight: 700, halo: false });
      label(ctx, sub, x + 82, y + 60,
        { size: 13.5, weight: 500, halo: false, color: 'rgba(226,232,240,0.8)' });
      /* status badge */
      ctx.font = '600 12px ' + FONT;
      var badgeW = ctx.measureText(status.label).width + 22;
      roundRectPath(ctx, x + w - badgeW - 16, y + 16, badgeW, 24, 12);
      ctx.fillStyle = hexWithAlpha(status.color, 0.2); ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = hexWithAlpha(status.color, 0.7); ctx.stroke();
      ctx.fillStyle = status.color;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(status.label, x + w - badgeW / 2 - 16, y + 28.5);
      ctx.restore();
    }

    function drawChrome(state, tl) {
      /* journey progress hairline */
      if (state.showProgressBar !== false && tl && tl.totalDuration > 0) {
        var p = clamp((state.timeSec || 0) / tl.totalDuration, 0, 1);
        ctx.save();
        ctx.fillStyle = 'rgba(15,23,42,0.35)';
        ctx.fillRect(0, viewH - 4, viewW, 4);
        var grad = ctx.createLinearGradient(0, 0, viewW, 0);
        grad.addColorStop(0, '#38bdf8'); grad.addColorStop(1, '#f43f5e');
        ctx.fillStyle = grad;
        ctx.fillRect(0, viewH - 4, viewW * p, 4);
        ctx.restore();
      }
      /* OSM attribution (required by tile licence) */
      ctx.save();
      ctx.font = '500 11px ' + FONT;
      var tw = ctx.measureText(ATTRIBUTION).width;
      ctx.fillStyle = 'rgba(248,250,252,0.82)';
      ctx.fillRect(viewW - tw - 16, viewH - 26, tw + 16, 22);
      ctx.fillStyle = '#334155';
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(ATTRIBUTION, viewW - 8, viewH - 14.5);
      ctx.restore();
    }

    function timelineFor(journey) {
      var a = anim();
      if (a && a.createTimeline) {
        if (timelineCache.journey !== journey) {
          timelineCache = { journey: journey, timeline: a.createTimeline(journey) };
        }
        return timelineCache.timeline;
      }
      /* Standalone fallback: sequential segments, no transitions. */
      var segments = segmentsOf(journey);
      var total = segments.reduce(function (s, seg) { return s + (seg.durationSec || 6); }, 0);
      return {
        totalDuration: total,
        stateAt: function (t) {
          var cursor = 0;
          for (var i = 0; i < segments.length; i++) {
            var dur = segments[i].durationSec || 6;
            if (t <= cursor + dur || i === segments.length - 1) {
              var raw = clamp((t - cursor) / dur, 0, 1);
              var pts = segmentPoints(segments[i]);
              var eased = raw * raw * (3 - 2 * raw);
              return {
                segment: segments[i], index: i, localT: t - cursor,
                progress: eased, rawProgress: raw, phase: 'segment',
                transitionProgress: 0, totalDuration: total,
                vehiclePos: geo().interpolateAlongPath(pts, eased * geo().pathLength(pts)),
                cameraHint: null
              };
            }
            cursor += dur;
          }
          return { segment: null, index: -1, localT: 0, progress: 0, phase: 'segment',
                   transitionProgress: 0, totalDuration: total, vehiclePos: null };
        }
      };
    }

    function render(state) {
      state = state || {};
      lastState = state;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var journey = state.journey;
      var tl = state.timelineState || null;
      if (!tl && journey) {
        tl = timelineFor(journey).stateAt(state.timeSec || 0);
      }
      if (!tl || !tl.segment) {
        drawTiles();
        drawChrome(state, tl);
        return;
      }
      /* Camera follows the timeline hint by default (the host UI does not
         drive it); pass autoCamera:false to control the camera manually. */
      var nowTs = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
      var dtSec = state.dtSec != null ? state.dtSec
        : (lastRenderTs == null ? 0.016 : clamp((nowTs - lastRenderTs) / 1000, 0, 0.1));
      lastRenderTs = nowTs;
      if (state.autoCamera !== false && tl.cameraHint && tl.cameraHint.center) {
        if (!cameraSnapped) {
          setCamera(tl.cameraHint.center.lat, tl.cameraHint.center.lng, tl.cameraHint.zoom);
          cameraSnapped = true;
        } else {
          flyTo(tl.cameraHint.center.lat, tl.cameraHint.center.lng, tl.cameraHint.zoom);
          update(dtSec);
        }
      }
      var mode = normalizeMode(tl.segment.mode);
      var useGlobe = mode === 'airplane' && state.globe !== false;
      var useSchematic = !useGlobe && !!state.schematicSubway &&
        (mode === 'subway' || !!state.forceSchematic);

      if (useGlobe) {
        drawGlobe(state, tl);
      } else if (useSchematic) {
        drawSchematic(state, tl);
      } else {
        drawTiles();
        drawRoute(state, tl);
        if (tl.vehiclePos) {
          var p = latLngToScreen(tl.vehiclePos.lat, tl.vehiclePos.lng);
          drawVehicle(ctx, tl.segment.mode, p.x, p.y, 44,
            segmentColor(tl.segment), tl.vehiclePos.bearing, state.timeSec || 0);
        }
      }
      drawTitleCard(state, tl);
      drawChrome(state, tl);
    }

    /* ---------------- hit testing (manual editing UI) ---------------- */
    function nearestWaypointHandle(x, y, segment, thresholdPx) {
      if (!segment) return null;
      var threshold = thresholdPx || 26;
      var best = null;
      function consider(point, type, index) {
        if (!point || point.lat == null || point.lng == null) return;
        var s = latLngToScreen(point.lat, point.lng);
        var d = Math.hypot(s.x - x, s.y - y);
        if (d <= threshold && (!best || d < best.distancePx)) {
          best = { type: type, index: index, point: point, distancePx: d, screen: s };
        }
      }
      consider(segment.from, 'from', -1);
      (segment.waypoints || []).forEach(function (w, i) { consider(w, 'waypoint', i); });
      consider(segment.to, 'to', -1);
      return best;
    }

    return {
      canvas: canvas,
      camera: camera,
      target: target,
      resize: resize,
      setCamera: setCamera,
      flyTo: flyTo,
      update: update,
      render: render,
      latLngToScreen: latLngToScreen,
      screenToLatLng: screenToLatLng,
      nearestWaypointHandle: nearestWaypointHandle,
      getSize: function () { return { width: viewW, height: viewH, dpr: dpr }; },
      getLastState: function () { return lastState; },
      clearTileCache: function () { tileCache.clear(); }
    };
  }

  TRA.renderer = {
    createRenderer: createRenderer,
    VEHICLE_ICONS: VEHICLE_ICONS,
    CANONICAL_MODES: CANONICAL_MODES,
    FALLBACK_MODES: FALLBACK_MODES,
    STATUS: STATUS,
    LAND_MAP: LAND_MAP,
    TILE_URL: TILE_URL,
    ATTRIBUTION: ATTRIBUTION,
    normalizeMode: normalizeMode,
    modeInfo: modeInfo,
    segmentColor: segmentColor,
    drawVehicle: drawVehicle,
    orthoProject: orthoProject,
    straightenSchematic: straightenSchematic,
    localGeo: localGeo,
    geo: geo
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = TRA.renderer;
})(typeof window !== 'undefined' ? window : globalThis);

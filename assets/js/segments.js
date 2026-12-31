/* TRA.segments — modes registry, segment/journey model, accuracy logic.
   Vanilla JS, browser (window.TRA.segments) + Node (module.exports). */
(function (global) {
  'use strict';
  var TRA = global.TRA = global.TRA || {};
  var geo = TRA.geo || null;
  if (!geo && typeof require !== 'undefined') {
    try { geo = require('./geo.js'); } catch (e) { geo = null; }
  }
  // Minimal fallbacks if geo.js not loaded first (browser load order issue).
  function hav(a, b) {
    if (geo) return geo.haversine(a, b);
    var R = 6371000, r = Math.PI / 180;
    var dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r;
    var s = Math.sin(dLa / 2) * Math.sin(dLa / 2) +
      Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) * Math.sin(dLo / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function pathLen(points) {
    if (geo) return geo.pathLength(points);
    var t = 0;
    for (var i = 1; i < (points || []).length; i++) t += hav(points[i - 1], points[i]);
    return t;
  }

  /* ---------------- Modes ---------------- */
  // vehicleStyle: how renderer draws/moves the vehicle.
  // routingKind:  which router resolves real geometry.
  var MODES = {
    airplane:  { id: 'airplane',  zhTW: '飛機',     en: 'Airplane',   defaultColor: '#e74c3c', defaultDurationSec: 6, vehicleStyle: 'fly',   routingKind: 'greatcircle', overpassRoute: null },
    subway:    { id: 'subway',    zhTW: '地鐵',     en: 'Subway',     defaultColor: '#8e44ad', defaultDurationSec: 5, vehicleStyle: 'rail',  routingKind: 'overpass',    overpassRoute: 'subway' },
    train:     { id: 'train',     zhTW: '火車',     en: 'Train',      defaultColor: '#2471a3', defaultDurationSec: 6, vehicleStyle: 'rail',  routingKind: 'overpass',    overpassRoute: 'train' },
    highspeed: { id: 'highspeed', zhTW: '高鐵',     en: 'High-Speed Rail', defaultColor: '#f39c12', defaultDurationSec: 6, vehicleStyle: 'rail', routingKind: 'overpass', overpassRoute: 'train' },
    ferry:     { id: 'ferry',     zhTW: '渡輪',     en: 'Ferry',      defaultColor: '#16a085', defaultDurationSec: 6, vehicleStyle: 'sail',  routingKind: 'overpass',    overpassRoute: 'ferry' },
    tram:      { id: 'tram',      zhTW: '路面電車', en: 'Tram',       defaultColor: '#27ae60', defaultDurationSec: 5, vehicleStyle: 'rail',  routingKind: 'overpass',    overpassRoute: 'tram' },
    bus:       { id: 'bus',       zhTW: '巴士',     en: 'Bus',        defaultColor: '#d35400', defaultDurationSec: 5, vehicleStyle: 'drive', routingKind: 'overpass',    overpassRoute: 'bus' },
    car:       { id: 'car',       zhTW: '汽車',     en: 'Car',        defaultColor: '#2c3e50', defaultDurationSec: 5, vehicleStyle: 'drive', routingKind: 'osrm-car',    overpassRoute: null },
    taxi:      { id: 'taxi',      zhTW: '計程車',   en: 'Taxi',       defaultColor: '#f1c40f', defaultDurationSec: 5, vehicleStyle: 'drive', routingKind: 'osrm-car',    overpassRoute: null },
    walking:   { id: 'walking',   zhTW: '步行',     en: 'Walking',    defaultColor: '#7f8c8d', defaultDurationSec: 4, vehicleStyle: 'walk',  routingKind: 'osrm-foot',   overpassRoute: null },
    bicycle:   { id: 'bicycle',   zhTW: '自行車',   en: 'Bicycle',    defaultColor: '#1abc9c', defaultDurationSec: 4, vehicleStyle: 'ride',  routingKind: 'osrm-bike',   overpassRoute: null },
    cablecar:  { id: 'cablecar',  zhTW: '纜車',     en: 'Cable Car',  defaultColor: '#c0392b', defaultDurationSec: 5, vehicleStyle: 'ride',  routingKind: 'overpass',    overpassRoute: 'aerialway' }
  };
  var MODE_LIST = Object.keys(MODES).map(function (k) { return MODES[k]; });

  function getMode(id) { return MODES[id] || MODES.car; }

  /* ---------------- Accuracy ---------------- */
  var STATUS_LABELS = {
    verified: '已驗證路線',
    estimated: '估計路線',
    manual: '手動調整'
  };
  function statusLabel(status) { return STATUS_LABELS[status] || STATUS_LABELS.estimated; }
  function isVerified(segment) { return !!segment && segment.dataStatus === 'verified'; }

  /* ---------------- IDs ---------------- */
  var _counter = 0;
  function uid(prefix) {
    _counter += 1;
    return (prefix || 'seg') + '-' + Date.now().toString(36) + '-' +
      _counter.toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function normPlace(p) {
    if (!p || typeof p.lat !== 'number' || typeof p.lng !== 'number') return null;
    return { name: (typeof p.name === 'string' ? p.name : ''), lat: p.lat, lng: p.lng };
  }
  function normPoints(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.filter(function (p) {
      return p && typeof p.lat === 'number' && typeof p.lng === 'number' &&
        isFinite(p.lat) && isFinite(p.lng);
    }).map(function (p) { return { lat: p.lat, lng: p.lng }; });
  }

  /* ---------------- Geometry helpers ---------------- */
  // Densified straight/great-circle-ish line between from and to.
  // Used for estimated fallbacks — never labelled verified.
  function estimatedGeometry(from, to, segments) {
    if (!from || !to) return [];
    var dist = hav(from, to);
    var n = segments || Math.max(2, Math.min(200, Math.ceil(dist / 50000)));
    if (geo && geo.greatCirclePoints) return geo.greatCirclePoints(from, to, n);
    var out = [];
    for (var i = 0; i <= n; i++) {
      var t = i / n;
      out.push({ lat: from.lat + (to.lat - from.lat) * t, lng: from.lng + (to.lng - from.lng) * t });
    }
    return out;
  }

  // Catmull-Rom spline through control points (in lat/lng space), densified.
  function catmullRom(points, perLeg) {
    if (!points || points.length < 3) return densifyStraight(points || [], perLeg);
    var out = [];
    var ext = [points[0]].concat(points, [points[points.length - 1]]);
    for (var i = 1; i < ext.length - 2; i++) {
      var p0 = ext[i - 1], p1 = ext[i], p2 = ext[i + 1], p3 = ext[i + 2];
      var steps = perLeg || 16;
      for (var s = 0; s < steps; s++) {
        var t = s / steps, t2 = t * t, t3 = t2 * t;
        out.push({
          lat: 0.5 * ((2 * p1.lat) + (-p0.lat + p2.lat) * t +
            (2 * p0.lat - 5 * p1.lat + 4 * p2.lat - p3.lat) * t2 +
            (-p0.lat + 3 * p1.lat - 3 * p2.lat + p3.lat) * t3),
          lng: 0.5 * ((2 * p1.lng) + (-p0.lng + p2.lng) * t +
            (2 * p0.lng - 5 * p1.lng + 4 * p2.lng - p3.lng) * t2 +
            (-p0.lng + 3 * p1.lng - 3 * p2.lng + p3.lng) * t3)
        });
      }
    }
    out.push({ lat: points[points.length - 1].lat, lng: points[points.length - 1].lng });
    return out;
  }
  function densifyStraight(points, perLeg) {
    if (!points || points.length < 2) return normPoints(points);
    var out = [];
    for (var i = 1; i < points.length; i++) {
      var a = points[i - 1], b = points[i];
      var steps = perLeg || Math.max(2, Math.min(50, Math.ceil(hav(a, b) / 2000)));
      for (var s = (i === 1 ? 0 : 1); s <= steps; s++) {
        var t = s / steps;
        out.push({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
      }
    }
    return out;
  }

  // Apply user-dragged waypoints: geometry runs from -> waypoints -> to,
  // status becomes 'manual' (never 'verified').
  function applyManualWaypoints(segment, waypoints) {
    if (!segment) return segment;
    var wps = normPoints(waypoints);
    segment.waypoints = wps;
    var control = [];
    if (segment.from) control.push({ lat: segment.from.lat, lng: segment.from.lng });
    control = control.concat(wps);
    if (segment.to) control.push({ lat: segment.to.lat, lng: segment.to.lng });
    segment.geometry = control.length >= 3 ? catmullRom(control, 16)
      : densifyStraight(control);
    segment.dataStatus = 'manual';
    segment.source = 'manual';
    segment.distanceM = pathLen(segment.geometry);
    return segment;
  }

  /* ---------------- Segment ---------------- */
  function createSegment(partial) {
    partial = partial || {};
    var mode = MODES[partial.mode] ? partial.mode : 'car';
    var def = MODES[mode];
    var from = normPlace(partial.from);
    var to = normPlace(partial.to);
    var geometry = normPoints(partial.geometry);
    var status = ['verified', 'estimated', 'manual'].indexOf(partial.dataStatus) >= 0
      ? partial.dataStatus : 'estimated';
    if (geometry.length < 2 && from && to) {
      geometry = estimatedGeometry(from, to);
      if (status === 'verified') status = 'estimated'; // no real geometry yet
    }
    var seg = {
      id: (typeof partial.id === 'string' && partial.id) ? partial.id : uid('seg'),
      mode: mode,
      from: from,
      to: to,
      color: (typeof partial.color === 'string' && partial.color) ? partial.color : def.defaultColor,
      durationSec: (typeof partial.durationSec === 'number' && partial.durationSec > 0)
        ? partial.durationSec : def.defaultDurationSec,
      dataStatus: status,
      geometry: geometry,
      waypoints: normPoints(partial.waypoints),
      distanceM: (typeof partial.distanceM === 'number' && partial.distanceM >= 0)
        ? partial.distanceM : pathLen(geometry),
      lineName: (typeof partial.lineName === 'string') ? partial.lineName : '',
      stations: Array.isArray(partial.stations) ? partial.stations.slice() : [],
      warnings: Array.isArray(partial.warnings) ? partial.warnings.slice() : [],
      source: (typeof partial.source === 'string') ? partial.source : ''
    };
    return seg;
  }

  /* ---------------- Journey ---------------- */
  function createJourney(partial) {
    partial = partial || {};
    return {
      id: (typeof partial.id === 'string' && partial.id) ? partial.id : uid('journey'),
      title: (typeof partial.title === 'string') ? partial.title : '',
      segments: Array.isArray(partial.segments)
        ? partial.segments.map(createSegment) : []
    };
  }
  function addSegment(journey, segment, index) {
    var seg = (segment && segment.id && segment.mode) ? segment : createSegment(segment);
    if (typeof index === 'number' && index >= 0 && index <= journey.segments.length) {
      journey.segments.splice(index, 0, seg);
    } else {
      journey.segments.push(seg);
    }
    return seg;
  }
  function findIndex(journey, id) {
    for (var i = 0; i < journey.segments.length; i++) {
      if (journey.segments[i].id === id) return i;
    }
    return -1;
  }
  function removeSegment(journey, id) {
    var i = findIndex(journey, id);
    if (i === -1) return null;
    return journey.segments.splice(i, 1)[0];
  }
  // dir: -1 (earlier) or +1 (later). Returns true if moved.
  function moveSegment(journey, id, dir) {
    var i = findIndex(journey, id);
    if (i === -1) return false;
    var j = i + (dir < 0 ? -1 : 1);
    if (j < 0 || j >= journey.segments.length) return false;
    var tmp = journey.segments[i];
    journey.segments[i] = journey.segments[j];
    journey.segments[j] = tmp;
    return true;
  }
  function duplicateSegment(journey, id) {
    var i = findIndex(journey, id);
    if (i === -1) return null;
    var copy = createSegment(JSON.parse(JSON.stringify(journey.segments[i])));
    copy.id = uid('seg');
    journey.segments.splice(i + 1, 0, copy);
    return copy;
  }
  function totalDuration(journey) {
    if (!journey || !Array.isArray(journey.segments)) return 0;
    return journey.segments.reduce(function (sum, s) {
      return sum + (s.durationSec || 0);
    }, 0);
  }
  // t in seconds from journey start. Returns null for empty journey.
  // localT = seconds into the segment; progress = localT/durationSec [0,1].
  function segmentAtTime(journey, t) {
    if (!journey || !journey.segments || journey.segments.length === 0) return null;
    var total = totalDuration(journey);
    var clamped = Math.max(0, Math.min(typeof t === 'number' ? t : 0, total));
    var acc = 0;
    for (var i = 0; i < journey.segments.length; i++) {
      var seg = journey.segments[i];
      var dur = seg.durationSec || 0;
      var isLast = i === journey.segments.length - 1;
      if (clamped < acc + dur || isLast) {
        var localT = Math.max(0, Math.min(clamped - acc, dur));
        return {
          segment: seg, index: i, localT: localT,
          progress: dur > 0 ? localT / dur : 1
        };
      }
      acc += dur;
    }
    return null; // unreachable
  }

  /* ---------------- Places, presets, quick create ---------------- */
  var PLACES = {
    tpe: { code: 'TPE', name: '桃園國際機場 TPE', short: '台北 TPE', lat: 25.0797, lng: 121.2342 },
    vie: { code: 'VIE', name: '維也納國際機場 VIE', short: '維也納 VIE', lat: 48.1103, lng: 16.5697 },
    wienMitte: { code: '', name: 'Wien Mitte 維也納市中心', short: 'Wien Mitte', lat: 48.2064, lng: 16.3847 },
    stephansplatz: { code: '', name: 'Stephansplatz 聖史蒂芬廣場', short: 'Stephansplatz', lat: 48.2082, lng: 16.3738 },
    hkg: { code: 'HKG', name: '香港國際機場 HKG', short: '香港 HKG', lat: 22.3080, lng: 114.9185 },
    hongKongStation: { code: '', name: '香港站', short: '香港站', lat: 22.2849, lng: 114.1588 },
    centralStation: { code: '', name: '中環站', short: '中環站', lat: 22.2819, lng: 114.1580 },
    hkHotel: { code: '', name: '文華東方酒店', short: '酒店', lat: 22.2823, lng: 114.1596 },
    tstHotel: { code: '', name: '尖沙咀酒店', short: '尖沙咀酒店', lat: 22.2976, lng: 114.1722 }
  };
  function place(p) { return { name: p.name, lat: p.lat, lng: p.lng }; }

  var PRESETS = {
    tpeVie: {
      title: '台北到維也納 TPE → VIE',
      segments: [
        { mode: 'airplane', from: place(PLACES.tpe), to: place(PLACES.vie) },
        { mode: 'train', lineName: 'CAT / S-Bahn', from: place(PLACES.vie), to: place(PLACES.wienMitte) },
        { mode: 'walking', from: place(PLACES.wienMitte), to: place(PLACES.stephansplatz) }
      ]
    },
    hk: {
      title: '香港機場到酒店',
      segments: [
        { mode: 'subway', lineName: 'Airport Express', from: place(PLACES.hkg), to: place(PLACES.hongKongStation) },
        { mode: 'subway', from: place(PLACES.hongKongStation), to: place(PLACES.centralStation) },
        { mode: 'walking', from: place(PLACES.centralStation), to: place(PLACES.hkHotel) }
      ]
    },
    tpeHk: {
      title: '桃園機場到香港',
      segments: [
        { mode: 'airplane', from: place(PLACES.tpe), to: place(PLACES.hkg) },
        { mode: 'bus', from: place(PLACES.hkg), to: place(PLACES.tstHotel) }
      ]
    }
  };
  var DEFAULT_PRESET_KEY = 'tpeVie';

  /* Pace choices scale every segment duration. */
  var PACES = {
    fast: { id: 'fast', label: '快', factor: 0.6 },
    standard: { id: 'standard', label: '標準', factor: 1 },
    slow: { id: 'slow', label: '慢', factor: 1.6 }
  };
  function paceDuration(modeId, paceId) {
    var base = getMode(modeId).defaultDurationSec;
    var factor = (PACES[paceId] || PACES.standard).factor;
    return Math.max(2, Math.round(base * factor));
  }

  var TEMPLATES = [
    { id: 'flight', label: '直飛旅程', hint: '飛機一段完成', modes: ['airplane'] },
    { id: 'airportCity', label: '機場到市區', hint: '飛機 火車 步行', modes: ['airplane', 'train', 'walking'] },
    { id: 'cityWalk', label: '城市散步', hint: '步行一段完成', modes: ['walking'] },
    { id: 'custom', label: '自選交通', hint: '自己挑一種', modes: null }
  ];

  /* One-click journey: sensible colors/durations filled in, geometry starts
     estimated until real routing resolves it (never labelled verified). */
  function buildQuickJourney(opts) {
    opts = opts || {};
    var from = normPlace(opts.from) || place(PLACES.tpe);
    var to = normPlace(opts.to) || place(PLACES.vie);
    var pace = PACES[opts.pace] ? opts.pace : 'standard';
    var template = TEMPLATES.filter(function (t) { return t.id === opts.template; })[0];
    var modes;
    if (template && template.modes && template.id === 'airportCity') {
      /* Flight to destination airport, then rail + walk into its city when the
         destination is a known airport; otherwise a single flight segment. */
      var city = null;
      if (Math.abs(to.lat - PLACES.vie.lat) < 0.01 && Math.abs(to.lng - PLACES.vie.lng) < 0.01) {
        city = [PLACES.wienMitte, PLACES.stephansplatz];
      } else if (Math.abs(to.lat - PLACES.hkg.lat) < 0.01 && Math.abs(to.lng - PLACES.hkg.lng) < 0.01) {
        city = [PLACES.hongKongStation, PLACES.hkHotel];
      }
      modes = city
        ? [{ mode: 'airplane', from: from, to: to },
           { mode: 'train', from: to, to: place(city[0]) },
           { mode: 'walking', from: place(city[0]), to: place(city[1]) }]
        : [{ mode: 'airplane', from: from, to: to }];
    } else if (template && template.modes) {
      modes = [{ mode: template.modes[0], from: from, to: to }];
    } else {
      modes = [{ mode: MODES[opts.mode] ? opts.mode : 'airplane', from: from, to: to }];
    }
    var segments = modes.map(function (s) {
      return createSegment({
        mode: s.mode, from: s.from, to: s.to,
        color: getMode(s.mode).defaultColor,
        durationSec: paceDuration(s.mode, pace),
        dataStatus: 'estimated', geometry: []
      });
    });
    var title = opts.title || ((from.name || '出發地') + ' → ' + (to.name || '目的地'));
    return createJourney({ title: title, segments: segments });
  }

  /* ---------------- Serialize ---------------- */
  function serialize(journey) {
    return JSON.stringify({
      version: 1,
      id: journey.id,
      title: journey.title || '',
      segments: (journey.segments || []).map(function (s) {
        return {
          id: s.id, mode: s.mode, from: s.from, to: s.to, color: s.color,
          durationSec: s.durationSec, dataStatus: s.dataStatus,
          geometry: s.geometry, waypoints: s.waypoints,
          distanceM: s.distanceM, lineName: s.lineName,
          stations: s.stations, warnings: s.warnings, source: s.source || ''
        };
      })
    });
  }
  // Accepts JSON string or object. Throws Error with zh-TW message on invalid.
  function deserialize(input) {
    var data = input;
    if (typeof input === 'string') {
      try { data = JSON.parse(input); }
      catch (e) { throw new Error('旅程資料格式錯誤：不是有效的 JSON'); }
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.segments)) {
      throw new Error('旅程資料格式錯誤：缺少 segments 陣列');
    }
    data.segments.forEach(function (s, idx) {
      if (!s || typeof s !== 'object') {
        throw new Error('旅程資料格式錯誤：第 ' + (idx + 1) + ' 段不是物件');
      }
      if (!MODES[s.mode]) {
        throw new Error('旅程資料格式錯誤：第 ' + (idx + 1) + ' 段模式不支援（' + s.mode + '）');
      }
      ['from', 'to'].forEach(function (key) {
        var p = s[key];
        if (p != null && (typeof p.lat !== 'number' || typeof p.lng !== 'number' ||
            p.lat < -90 || p.lat > 90 || p.lng < -180 || p.lng > 180)) {
          throw new Error('旅程資料格式錯誤：第 ' + (idx + 1) + ' 段 ' + key + ' 座標無效');
        }
      });
      if (s.dataStatus != null &&
          ['verified', 'estimated', 'manual'].indexOf(s.dataStatus) < 0) {
        throw new Error('旅程資料格式錯誤：第 ' + (idx + 1) + ' 段 dataStatus 無效');
      }
    });
    return createJourney(data);
  }

  TRA.segments = {
    MODES: MODES,
    MODE_LIST: MODE_LIST,
    getMode: getMode,
    STATUS_LABELS: STATUS_LABELS,
    statusLabel: statusLabel,
    isVerified: isVerified,
    createSegment: createSegment,
    createJourney: createJourney,
    addSegment: addSegment,
    removeSegment: removeSegment,
    moveSegment: moveSegment,
    duplicateSegment: duplicateSegment,
    totalDuration: totalDuration,
    segmentAtTime: segmentAtTime,
    serialize: serialize,
    deserialize: deserialize,
    applyManualWaypoints: applyManualWaypoints,
    PLACES: PLACES,
    PRESETS: PRESETS,
    DEFAULT_PRESET_KEY: DEFAULT_PRESET_KEY,
    PACES: PACES,
    paceDuration: paceDuration,
    TEMPLATES: TEMPLATES,
    buildQuickJourney: buildQuickJourney,
    estimatedGeometry: estimatedGeometry,
    catmullRom: catmullRom,
    uid: uid
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = TRA.segments;
  }
})(typeof window !== 'undefined' ? window : globalThis);

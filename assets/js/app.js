/* 交通路線動畫 UI shell
   Codes against the TRA.* contract and degrades gracefully when a teammate
   module is missing: the shell still renders, a banner names what is absent,
   and local fallbacks cover segment bookkeeping plus a plain canvas map. */
(function () {
  'use strict';

  var TRA = window.TRA || (window.TRA = {});
  var STORAGE_KEY = 'travel-route-animator:journey:v1';

  /* ---------------- small helpers ---------------- */
  function $(id) { return document.getElementById(id); }
  function isFn(f) { return typeof f === 'function'; }
  function num(v, fallback) { var n = Number(v); return isFinite(n) ? n : (fallback || 0); }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function uid() { return 'seg-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function debounce(fn, ms) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  }
  function fmtTime(sec) {
    sec = Math.max(0, Math.round(num(sec)));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function fmtDistance(m) {
    m = num(m);
    if (!m) return '';
    if (m < 1000) return Math.round(m) + ' m';
    return (m / 1000).toFixed(m < 10000 ? 2 : 1) + ' km';
  }
  function setStatus(el, text, kind) {
    if (!el) return;
    el.textContent = text || '';
    el.className = 'status-text' + (kind ? ' is-' + kind : '');
  }
  function pointOf(p) {
    if (!p) return null;
    var lat = num(p.lat != null ? p.lat : (p.latitude != null ? p.latitude : p.shape_pt_lat), NaN);
    var lng = num(p.lng != null ? p.lng : (p.lon != null ? p.lon : (p.longitude != null ? p.longitude : p.shape_pt_lon)), NaN);
    if (!isFinite(lat) || !isFinite(lng)) return null;
    var out = { lat: lat, lng: lng };
    if (p.name || p.displayName || p.display_name) out.name = p.name || p.displayName || p.display_name;
    return out;
  }
  function haversineM(a, b) {
    if (TRA.geo && isFn(TRA.geo.haversine)) {
      try { return num(TRA.geo.haversine(a, b)); } catch (e) { /* fall through */ }
    }
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function pathLengthM(points) {
    if (!points || points.length < 2) return 0;
    if (TRA.geo && isFn(TRA.geo.pathLength)) {
      try { return num(TRA.geo.pathLength(points)); } catch (e) { /* fall through */ }
    }
    var total = 0;
    for (var i = 1; i < points.length; i++) total += haversineM(points[i - 1], points[i]);
    return total;
  }

  /* ---------------- modes ---------------- */
  var FALLBACK_MODES = [
    { id: 'airplane', label: '飛機', icon: '✈', defaultColor: '#38bdf8', defaultDurationSec: 8, vehicleStyle: 'fly' },
    { id: 'highSpeedRail', label: '高鐵', icon: '🚄', defaultColor: '#a78bfa', defaultDurationSec: 7, vehicleStyle: 'rail' },
    { id: 'train', label: '火車', icon: '🚆', defaultColor: '#818cf8', defaultDurationSec: 7, vehicleStyle: 'rail' },
    { id: 'subway', label: '地鐵', icon: '🚇', defaultColor: '#34d399', defaultDurationSec: 6, vehicleStyle: 'rail' },
    { id: 'tram', label: '電車', icon: '🚊', defaultColor: '#2dd4bf', defaultDurationSec: 5, vehicleStyle: 'rail' },
    { id: 'bus', label: '巴士', icon: '🚌', defaultColor: '#fbbf24', defaultDurationSec: 6, vehicleStyle: 'drive' },
    { id: 'car', label: '汽車', icon: '🚗', defaultColor: '#fb923c', defaultDurationSec: 6, vehicleStyle: 'drive' },
    { id: 'taxi', label: '計程車', icon: '🚕', defaultColor: '#facc15', defaultDurationSec: 5, vehicleStyle: 'drive' },
    { id: 'ferry', label: '渡輪', icon: '⛴', defaultColor: '#22d3ee', defaultDurationSec: 7, vehicleStyle: 'sail' },
    { id: 'cableCar', label: '纜車', icon: '🚠', defaultColor: '#f472b6', defaultDurationSec: 5, vehicleStyle: 'fly' },
    { id: 'walking', label: '步行', icon: '🚶', defaultColor: '#4ade80', defaultDurationSec: 5, vehicleStyle: 'walk' },
    { id: 'cycling', label: '單車', icon: '🚲', defaultColor: '#a3e635', defaultDurationSec: 5, vehicleStyle: 'ride' }
  ];
  var MODE_ICONS = {};
  FALLBACK_MODES.forEach(function (m) { MODE_ICONS[m.id] = m.icon; });
  Object.assign(MODE_ICONS, {
    flight: '✈', plane: '✈', metro: '🚇', mrt: '🚇', rail: '🚆', coach: '🚌',
    ship: '⛴', boat: '⛴', walk: '🚶', bike: '🚲', bicycle: '🚲', drive: '🚗',
    lightRail: '🚊', gondola: '🚠', hsr: '🚄', shuttle: '🚌', motorcycle: '🏍'
  });

  function normalizeModes() {
    var raw = TRA.segments && TRA.segments.MODES;
    var list = [];
    try {
      if (Array.isArray(raw)) {
        raw.forEach(function (m) {
          if (!m) return;
          if (typeof m === 'string') { list.push({ id: m }); return; }
          list.push(Object.assign({}, m, { id: m.id || m.key || m.mode || m.value }));
        });
      } else if (raw && typeof raw === 'object') {
        Object.keys(raw).forEach(function (key) {
          var m = raw[key];
          if (typeof m === 'string') list.push({ id: key, label: m });
          else if (m) list.push(Object.assign({}, m, { id: m.id || key }));
        });
      }
    } catch (e) { list = []; }
    list = list.filter(function (m) { return m.id; }).map(function (m) {
      var fb = FALLBACK_MODES.filter(function (f) { return f.id === m.id; })[0] || {};
      return {
        id: m.id,
        label: m.zhTW || m.label || m.name || m.title || fb.label || m.id,
        icon: m.icon || MODE_ICONS[m.id] || fb.icon || '●',
        defaultColor: m.defaultColor || m.color || fb.defaultColor || '#38bdf8',
        defaultDurationSec: num(m.defaultDurationSec || m.durationSec || m.defaultDuration, fb.defaultDurationSec || 6),
        vehicleStyle: m.vehicleStyle || fb.vehicleStyle || 'auto'
      };
    });
    return list.length ? list : FALLBACK_MODES.slice();
  }
  var MODES = normalizeModes();
  function modeById(id) {
    return MODES.filter(function (m) { return m.id === id; })[0] ||
      FALLBACK_MODES.filter(function (m) { return m.id === id; })[0] ||
      { id: id || 'car', label: id || '汽車', icon: MODE_ICONS[id] || '●', defaultColor: '#38bdf8', defaultDurationSec: 6, vehicleStyle: 'auto' };
  }

  /* ---------------- segment / journey shape ----------------
     Canonical shape used by this shell (teammate factories are preferred and
     their output is normalized into this shape for display):
     segment { id, mode, from{name,lat,lng}, to{name,lat,lng}, durationSec,
               color, vehicleStyle, geometry[{lat,lng}], dataStatus,
               distanceM, lineName, stations, warnings[], source,
               manualWaypoints[{lat,lng}] }
     journey { title, segments[] }                                  */
  function normalizeStatus(s) {
    var v = String(s || '').toLowerCase();
    if (v === 'verified' || v === 'real' || v === 'gtfs' || v.indexOf('驗證') >= 0) return 'verified';
    if (v === 'manual' || v === 'edited' || v.indexOf('手動') >= 0) return 'manual';
    if (v === 'estimated' || v === 'estimate' || v === 'fallback' || v.indexOf('估計') >= 0) return 'estimated';
    return v ? v : 'estimated';
  }
  function statusInfo(seg) {
    var status = normalizeStatus(seg && seg.dataStatus);
    var label = null;
    if (TRA.segments && isFn(TRA.segments.statusLabel)) {
      try { label = TRA.segments.statusLabel(seg) || TRA.segments.statusLabel(status); } catch (e) { label = null; }
    }
    var map = {
      verified: { label: '已驗證路線', cls: 'badge-verified' },
      estimated: { label: '估計路線', cls: 'badge-estimated' },
      manual: { label: '手動調整', cls: 'badge-manual' }
    };
    var info = map[status] || { label: String(status), cls: 'badge-unknown' };
    if (label && typeof label === 'string') info.label = label;
    info.status = status;
    return info;
  }
  function normalizeSegment(raw, fallbackMode) {
    raw = raw || {};
    var mode = raw.mode || raw.modeId || raw.type || fallbackMode || 'car';
    var m = modeById(mode);
    var from = pointOf(raw.from || raw.origin || raw.start) || { name: '', lat: 0, lng: 0 };
    var to = pointOf(raw.to || raw.destination || raw.end) || { name: '', lat: 0, lng: 0 };
    if (!from.name) from.name = raw.fromName || '';
    if (!to.name) to.name = raw.toName || '';
    var geometry = (raw.geometry || raw.path || raw.points || raw.shape || [])
      .map(pointOf).filter(Boolean);
    var waypoints = (raw.manualWaypoints || raw.waypoints || []).map(pointOf).filter(Boolean);
    var seg = Object.assign({}, raw, {
      id: raw.id || uid(),
      mode: mode,
      from: from,
      to: to,
      durationSec: Math.max(1, num(raw.durationSec != null ? raw.durationSec : raw.duration, m.defaultDurationSec)),
      color: raw.color || m.defaultColor,
      vehicleStyle: raw.vehicleStyle || 'auto',
      geometry: geometry,
      dataStatus: normalizeStatus(raw.dataStatus || raw.status),
      distanceM: num(raw.distanceM != null ? raw.distanceM : raw.distance),
      lineName: raw.lineName || raw.line || '',
      stations: Array.isArray(raw.stations) ? raw.stations : [],
      warnings: Array.isArray(raw.warnings) ? raw.warnings.slice() : (raw.warning ? [String(raw.warning)] : []),
      source: raw.source || '',
      manualWaypoints: waypoints
    });
    if (!seg.distanceM && seg.geometry.length > 1) seg.distanceM = pathLengthM(seg.geometry);
    return seg;
  }
  function makeSegment(partial) {
    var seg = null;
    if (TRA.segments && isFn(TRA.segments.createSegment)) {
      try { seg = TRA.segments.createSegment(partial || {}); } catch (e) { seg = null; }
      if (!seg) {
        try { seg = TRA.segments.createSegment((partial || {}).mode || 'car', partial || {}); } catch (e) { seg = null; }
      }
    }
    /* Merge factory defaults under our explicit fields so presets keep coords. */
    return normalizeSegment(Object.assign({}, seg || {}, partial || {}, {
      from: (partial && partial.from) || (seg && seg.from),
      to: (partial && partial.to) || (seg && seg.to),
      id: (partial && partial.id) || (seg && seg.id)
    }), partial && partial.mode);
  }
  function makeJourney(title, segments) {
    var j = null;
    if (TRA.segments && isFn(TRA.segments.createJourney)) {
      try { j = TRA.segments.createJourney({ title: title, segments: segments }); } catch (e) { j = null; }
      if (!j || !Array.isArray(j.segments)) {
        try { j = TRA.segments.createJourney(title); } catch (e) { j = null; }
      }
    }
    j = (j && typeof j === 'object') ? j : {};
    j.title = title || j.title || j.name || '我的旅程';
    j.segments = (segments || j.segments || []).map(function (s) { return normalizeSegment(s); });
    return j;
  }
  function totalDurationSec() {
    if (TRA.segments && isFn(TRA.segments.totalDuration)) {
      try {
        var v = num(TRA.segments.totalDuration(state.journey), NaN);
        if (isFinite(v) && v > 0) return v;
      } catch (e) { /* fall through */ }
    }
    if (state.timeline) {
      var tv = num(state.timeline.totalDuration != null ? state.timeline.totalDuration : state.timeline.duration, NaN);
      if (isFinite(tv) && tv > 0) return tv;
    }
    return state.journey.segments.reduce(function (sum, s) { return sum + num(s.durationSec, 0); }, 0);
  }
  function segmentStartTimes() {
    var starts = [], acc = 0;
    state.journey.segments.forEach(function (s) { starts.push(acc); acc += num(s.durationSec, 0); });
    return starts;
  }
  function activeSegmentIndexAt(t) {
    if (TRA.segments && isFn(TRA.segments.segmentAtTime)) {
      try {
        var hit = TRA.segments.segmentAtTime(state.journey, t);
        if (hit) {
          var id = typeof hit === 'object' ? (hit.id || (hit.segment && hit.segment.id)) : null;
          var idx = typeof hit === 'number' ? hit
            : state.journey.segments.findIndex(function (s) { return s.id === id; });
          if (idx >= 0) return idx;
          if (typeof hit.index === 'number') return hit.index;
        }
      } catch (e) { /* fall through */ }
    }
    var starts = segmentStartTimes();
    for (var i = state.journey.segments.length - 1; i >= 0; i--) {
      if (t >= starts[i]) return i;
    }
    return state.journey.segments.length ? 0 : -1;
  }

  /* ---------------- state ---------------- */
  var state = {
    journey: makeJourney('我的旅程', []),
    selectedId: null,
    timeSec: 0,
    playing: false,
    speed: 1,
    schematicSubway: false,
    showLabels: true,
    editingSegmentId: null,   /* waypoint edit mode */
    pickTarget: null,         /* 'from' | 'to' | null */
    renderer: null,
    timeline: null,
    gtfsFeed: null,
    fetching: false
  };
  function selectedSegment() {
    return state.journey.segments.filter(function (s) { return s.id === state.selectedId; })[0] || null;
  }
  function segmentById(id) {
    return state.journey.segments.filter(function (s) { return s.id === id; })[0] || null;
  }

  /* ---------------- DOM refs ---------------- */
  var els = {};
  ['journeyTitle', 'journeySummary', 'saveState', 'segmentList', 'emptySegments',
   'addSegmentBtn', 'presetTpeVie', 'presetHk', 'presetTpeHk', 'presetStatus', 'editorHint',
   'templateChips', 'quickFrom', 'quickTo', 'quickFromResults', 'quickToResults',
   'quickFromChips', 'quickToChips', 'quickSwapBtn', 'quickModeGrid', 'paceGroup',
   'quickGenerateBtn', 'quickStatus', 'editorModeGrid', 'colorSwatches', 'editorPaceGroup',
   'estimatedBanner', 'manualEditBtn', 'manualEditBtn2', 'editorForm', 'modeSelect',
   'fromName', 'toName', 'fromLat', 'fromLng', 'toLat', 'toLng', 'fromResults', 'toResults',
   'pickFromBtn', 'pickToBtn', 'swapBtn', 'segmentColor', 'segmentDuration', 'vehicleStyle',
   'editorWarnings', 'fetchRouteBtn', 'editorStatus', 'gtfsFiles', 'gtfsRouteName',
   'gtfsApplyBtn', 'gtfsStatus', 'exportJsonBtn', 'importJsonFile', 'clearJourneyBtn',
   'ioStatus', 'mapWrap', 'mapCanvas', 'mapNotice', 'waypointBar', 'waypointUndoBtn',
   'waypointDoneBtn', 'waypointCancelBtn', 'pickBar', 'pickText', 'pickCancelBtn',
   'playBtn', 'restartBtn', 'timeline', 'timelineBlocks', 'currentTime', 'totalTime',
   'speedSelect', 'schematicToggle', 'labelsToggle', 'exportVideoBtn', 'exportModal',
   'exportFormat', 'exportDuration', 'exportProgressBar', 'exportStatus',
   'exportStartBtn', 'exportCancelBtn', 'exportDismissBtn', 'exportCloseBtn',
   'exportDownload', 'missingBanner', 'missingBannerText', 'missingBannerClose',
   'panelToggle', 'leftPanel'
  ].forEach(function (id) { els[id] = $(id); });

  /* ---------------- missing modules ---------------- */
  function missingModules() {
    var checks = [
      ['geo', TRA.geo], ['segments', TRA.segments], ['routing', TRA.routing],
      ['gtfs', TRA.gtfs], ['renderer', TRA.renderer], ['animation', TRA.animation],
      ['export', TRA.exporter]
    ];
    return checks.filter(function (c) { return !c[1]; }).map(function (c) { return c[0] + '.js'; });
  }
  function refreshMissingBanner() {
    var missing = missingModules();
    if (!missing.length) { els.missingBanner.hidden = true; return; }
    els.missingBannerText.textContent =
      '部分模組尚未載入：' + missing.join('、') + '　介面仍可操作 相關功能會以估計或停用方式呈現';
    els.missingBanner.hidden = false;
  }

  /* ---------------- persistence ---------------- */
  function serializeJourney() {
    if (TRA.segments && isFn(TRA.segments.serialize)) {
      try {
        var out = TRA.segments.serialize(state.journey);
        if (out) return typeof out === 'string' ? out : JSON.stringify(out, null, 2);
      } catch (e) { /* fall through */ }
    }
    return JSON.stringify(state.journey, null, 2);
  }
  function deserializeJourney(text) {
    var data = null;
    if (TRA.segments && isFn(TRA.segments.deserialize)) {
      try { data = TRA.segments.deserialize(text); } catch (e) { data = null; }
      if (!data) {
        try { data = TRA.segments.deserialize(JSON.parse(text)); } catch (e) { data = null; }
      }
    }
    if (!data) data = JSON.parse(text);
    if (Array.isArray(data)) data = { title: '匯入的旅程', segments: data };
    if (data && data.journey) data = data.journey;
    if (!data || !Array.isArray(data.segments)) throw new Error('JSON 格式不符 找不到 segments');
    return makeJourney(data.title || data.name || '匯入的旅程', data.segments);
  }
  var saveTimer = null;
  function autosave() {
    els.saveState.textContent = '儲存中…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try {
        localStorage.setItem(STORAGE_KEY, serializeJourney());
        els.saveState.textContent = '已自動儲存';
      } catch (e) {
        els.saveState.textContent = '自動儲存失敗';
      }
    }, 350);
  }
  function loadAutosave() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      state.journey = deserializeJourney(raw);
      return state.journey.segments.length > 0;
    } catch (e) { return false; }
  }

  /* ---------------- timeline object ---------------- */
  function rebuildTimeline() {
    state.timeline = null;
    if (TRA.animation && isFn(TRA.animation.createTimeline)) {
      try { state.timeline = TRA.animation.createTimeline(state.journey); } catch (e) { state.timeline = null; }
    }
  }

  /* ---------------- rendering: segment list ---------------- */
  function renderJourneyMeta() {
    var segs = state.journey.segments;
    var dist = segs.reduce(function (a, s) { return a + num(s.distanceM); }, 0);
    els.journeySummary.textContent = segs.length
      ? segs.length + ' 個路段 · 動畫 ' + fmtTime(totalDurationSec()) + (dist ? ' · 約 ' + fmtDistance(dist) : '')
      : '尚無路段';
    els.emptySegments.hidden = segs.length > 0;
  }
  function renderSegmentList() {
    var activeIdx = activeSegmentIndexAt(state.timeSec);
    els.segmentList.innerHTML = state.journey.segments.map(function (seg, i) {
      var m = modeById(seg.mode);
      var info = statusInfo(seg);
      var dist = fmtDistance(seg.distanceM);
      var warnings = (seg.warnings || []).map(function (w) {
        return '<li>' + esc(typeof w === 'string' ? w : (w.message || JSON.stringify(w))) + '</li>';
      }).join('');
      return '' +
      '<article class="segment-card' + (seg.id === state.selectedId ? ' is-selected' : '') +
        (i === activeIdx && state.journey.segments.length ? ' is-active' : '') +
        '" data-id="' + esc(seg.id) + '" style="--seg-color:' + esc(seg.color || m.defaultColor) + '" tabindex="0" role="button" aria-label="選取路段 ' + (i + 1) + '">' +
        '<div class="seg-head">' +
          '<span class="seg-icon" aria-hidden="true">' + esc(m.icon) + '</span>' +
          '<span class="seg-mode">' + esc(m.label) + '</span>' +
          (seg.lineName ? '<span class="seg-line">' + esc(seg.lineName) + '</span>' : '') +
          '<span style="flex:1"></span>' +
          '<span class="badge ' + info.cls + '">' + esc(info.label) + '</span>' +
        '</div>' +
        '<div class="seg-route"><span>' + esc(seg.from.name || '起點') + '</span>' +
          '<span class="arrow">→</span><span>' + esc(seg.to.name || '終點') + '</span></div>' +
        '<div class="seg-meta">' +
          (dist ? '<span>' + esc(dist) + '</span>' : '') +
          '<label class="seg-duration">秒數 <input type="number" min="1" max="600" step="1" value="' +
            Math.round(num(seg.durationSec, 6)) + '" data-action="duration" aria-label="動畫秒數"></label>' +
          '<input class="seg-color" type="color" value="' + esc(seg.color || m.defaultColor) + '" data-action="color" aria-label="路線顏色">' +
          (seg.source ? '<span>來源 ' + esc(seg.source) + '</span>' : '') +
        '</div>' +
        (warnings ? '<ul class="seg-warnings">' + warnings + '</ul>' : '') +
        '<div class="seg-actions">' +
          '<button class="btn" type="button" data-action="edit">編輯</button>' +
          '<button class="btn" type="button" data-action="refetch">重新取得路線</button>' +
          '<span class="spacer"></span>' +
          '<button class="btn" type="button" data-action="up" title="上移" ' + (i === 0 ? 'disabled' : '') + '>↑</button>' +
          '<button class="btn" type="button" data-action="down" title="下移" ' + (i === state.journey.segments.length - 1 ? 'disabled' : '') + '>↓</button>' +
          '<button class="btn" type="button" data-action="duplicate">複製</button>' +
          '<button class="btn" type="button" data-action="delete">刪除</button>' +
        '</div>' +
      '</article>';
    }).join('');
    renderJourneyMeta();
    renderTimelineBlocks();
  }
  function renderTimelineBlocks() {
    var total = totalDurationSec();
    var activeIdx = activeSegmentIndexAt(state.timeSec);
    els.timelineBlocks.innerHTML = state.journey.segments.map(function (seg, i) {
      var pct = total > 0 ? (num(seg.durationSec) / total) * 100 : 0;
      return '<div class="timeline-block' + (i === activeIdx ? ' is-active' : '') +
        '" style="width:' + pct + '%;background:' + esc(seg.color || modeById(seg.mode).defaultColor) + '"></div>';
    }).join('');
    els.timeline.max = String(Math.max(0, total));
    els.totalTime.textContent = fmtTime(total);
  }

  /* ---------------- rendering: editor ---------------- */
  function fillModeSelect() {
    els.modeSelect.innerHTML = MODES.map(function (m) {
      return '<option value="' + esc(m.id) + '">' + esc(m.icon + ' ' + m.label) + '</option>';
    }).join('');
  }
  function renderEditor() {
    var seg = selectedSegment();
    var disabled = !seg;
    [els.modeSelect, els.fromName, els.toName, els.fromLat, els.fromLng, els.toLat, els.toLng,
     els.pickFromBtn, els.pickToBtn, els.swapBtn, els.segmentColor, els.segmentDuration,
     els.vehicleStyle, els.fetchRouteBtn, els.manualEditBtn2].forEach(function (el) { el.disabled = disabled; });
    if (!seg) {
      if (els.editorModeGrid) els.editorModeGrid.innerHTML = '';
      if (els.colorSwatches) els.colorSwatches.innerHTML = '';
      if (els.editorPaceGroup) els.editorPaceGroup.innerHTML = '';
      els.editorHint.textContent = '未選取路段';
      els.estimatedBanner.hidden = true;
      els.editorWarnings.innerHTML = '';
      return;
    }
    var idx = state.journey.segments.indexOf(seg);
    els.editorHint.textContent = '第 ' + (idx + 1) + ' 段 · ' + statusInfo(seg).label;
    if (document.activeElement !== els.modeSelect) els.modeSelect.value = seg.mode;
    setIfNotFocused(els.fromName, seg.from.name || '');
    setIfNotFocused(els.toName, seg.to.name || '');
    setIfNotFocused(els.fromLat, seg.from.lat);
    setIfNotFocused(els.fromLng, seg.from.lng);
    setIfNotFocused(els.toLat, seg.to.lat);
    setIfNotFocused(els.toLng, seg.to.lng);
    els.segmentColor.value = seg.color || modeById(seg.mode).defaultColor;
    setIfNotFocused(els.segmentDuration, Math.round(num(seg.durationSec, 6)));
    els.vehicleStyle.value = seg.vehicleStyle || 'auto';
    renderModeGrid(els.editorModeGrid, seg.mode, function (modeId) {
      els.modeSelect.value = modeId;
      els.modeSelect.dispatchEvent(new Event('change'));
    });
    var swatches = ['#38bdf8', '#e74c3c', '#f39c12', '#27ae60', '#8e44ad', '#16a085', '#f1c40f', '#ecf0f1'];
    els.colorSwatches.innerHTML = swatches.map(function (c) {
      return '<button type="button" class="swatch' +
        ((seg.color || '').toLowerCase() === c ? ' is-active' : '') +
        '" data-color="' + c + '" style="background:' + c + '" aria-label="顏色 ' + c + '"></button>';
    }).join('');
    Array.prototype.forEach.call(els.colorSwatches.querySelectorAll('[data-color]'), function (btn) {
      btn.addEventListener('click', function () {
        seg.color = btn.getAttribute('data-color');
        els.segmentColor.value = seg.color;
        commit();
      });
    });
    var activePace = PACE_OPTIONS.filter(function (p) {
      return paceSeconds(seg.mode, p.id) === Math.round(num(seg.durationSec));
    })[0];
    renderPaceGroup(els.editorPaceGroup, activePace ? activePace.id : '', function (paceId) {
      seg.durationSec = paceSeconds(seg.mode, paceId);
      commit();
    });
    els.estimatedBanner.hidden = normalizeStatus(seg.dataStatus) !== 'estimated';
    var warnings = seg.warnings || [];
    els.editorWarnings.innerHTML = warnings.length
      ? '<ul>' + warnings.map(function (w) {
          return '<li>' + esc(typeof w === 'string' ? w : (w.message || JSON.stringify(w))) + '</li>';
        }).join('') + '</ul>'
      : '';
  }
  function setIfNotFocused(el, value) {
    if (document.activeElement !== el) el.value = value == null ? '' : value;
  }
  function refreshUI() {
    els.journeyTitle.value = state.journey.title || '';
    renderSegmentList();
    renderEditor();
    syncPlaybackUI();
  }
  function commit() {
    rebuildTimeline();
    refreshUI();
    autosave();
  }

  /* ---------------- map renderer integration ---------------- */
  function initRenderer() {
    state.renderer = null;
    if (TRA.renderer && isFn(TRA.renderer.createRenderer)) {
      try {
        state.renderer = TRA.renderer.createRenderer(els.mapCanvas, {
          schematicSubway: state.schematicSubway,
          showLabels: state.showLabels,
          devicePixelRatio: window.devicePixelRatio || 1
        });
      } catch (e) {
        state.renderer = null;
        showMapNotice('地圖渲染模組初始化失敗 已改用簡易地圖', 5000);
      }
    }
  }
  function rendererState() {
    return {
      journey: state.journey,
      timeSec: state.timeSec,
      playing: state.playing,
      schematicSubway: state.schematicSubway,
      showLabels: state.showLabels,
      editingSegmentId: state.editingSegmentId,
      selectedSegmentId: state.selectedId,
      timeline: state.timeline,
      timelineState: timelineStateAt(state.timeSec)
    };
  }
  function timelineStateAt(t) {
    if (state.timeline && isFn(state.timeline.stateAt)) {
      try { return state.timeline.stateAt(t); } catch (e) { return null; }
    }
    return null;
  }
  function renderMap() {
    if (state.renderer && isFn(state.renderer.render)) {
      try { state.renderer.render(rendererState()); return; }
      catch (e) { /* fall through to fallback once */ state.renderer = null; refreshMissingBanner(); }
    }
    renderFallbackMap();
  }
  function resizeCanvas() {
    var wrap = els.mapWrap;
    var w = wrap.clientWidth, h = wrap.clientHeight;
    if (!w || !h) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var cw = Math.round(w * dpr), ch = Math.round(h * dpr);
    if (els.mapCanvas.width !== cw || els.mapCanvas.height !== ch) {
      els.mapCanvas.width = cw;
      els.mapCanvas.height = ch;
    }
    if (state.renderer && isFn(state.renderer.resize)) {
      try { state.renderer.resize(w, h, dpr); } catch (e) { /* renderer may self-size */ }
    }
  }

  /* Plain fallback map so the shell is usable before renderer.js lands. */
  var fallbackView = null;
  function computeFallbackView() {
    var pts = [];
    state.journey.segments.forEach(function (s) {
      (s.geometry && s.geometry.length ? s.geometry : [s.from, s.to]).forEach(function (p) {
        if (p && isFinite(p.lat) && isFinite(p.lng) && (p.lat || p.lng)) pts.push(p);
      });
    });
    if (!pts.length) pts = [{ lat: 22.32, lng: 114.17 }, { lat: 25.08, lng: 121.23 }];
    var minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
    pts.forEach(function (p) {
      minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
      minLng = Math.min(minLng, p.lng); maxLng = Math.max(maxLng, p.lng);
    });
    var padLat = Math.max(0.02, (maxLat - minLat) * 0.18);
    var padLng = Math.max(0.02, (maxLng - minLng) * 0.18);
    return { minLat: minLat - padLat, maxLat: maxLat + padLat, minLng: minLng - padLng, maxLng: maxLng + padLng };
  }
  function fallbackProject(p, w, h) {
    var v = fallbackView || computeFallbackView();
    var x = (p.lng - v.minLng) / Math.max(1e-9, v.maxLng - v.minLng) * w;
    var y = h - (p.lat - v.minLat) / Math.max(1e-9, v.maxLat - v.minLat) * h;
    return { x: x, y: y };
  }
  function fallbackUnproject(x, y, w, h) {
    var v = fallbackView || computeFallbackView();
    return {
      lng: v.minLng + (x / Math.max(1, w)) * (v.maxLng - v.minLng),
      lat: v.minLat + (1 - y / Math.max(1, h)) * (v.maxLat - v.minLat)
    };
  }
  function interpolateGeometry(points, frac) {
    if (!points || !points.length) return null;
    if (points.length === 1) return points[0];
    if (TRA.geo && isFn(TRA.geo.interpolateAlongPath)) {
      try {
        var hit = TRA.geo.interpolateAlongPath(points, clamp(frac, 0, 1));
        var p = pointOf(hit && (hit.point || hit.position || hit));
        if (p) return p;
      } catch (e) { /* fall through */ }
    }
    var total = pathLengthM(points), target = total * clamp(frac, 0, 1), acc = 0;
    for (var i = 1; i < points.length; i++) {
      var d = haversineM(points[i - 1], points[i]);
      if (acc + d >= target && d > 0) {
        var f = (target - acc) / d;
        return {
          lat: points[i - 1].lat + (points[i].lat - points[i - 1].lat) * f,
          lng: points[i - 1].lng + (points[i].lng - points[i - 1].lng) * f
        };
      }
      acc += d;
    }
    return points[points.length - 1];
  }
  function renderFallbackMap() {
    var canvas = els.mapCanvas, ctx = canvas.getContext('2d');
    if (!ctx) return;
    var w = canvas.width, h = canvas.height;
    if (!w || !h) return;
    fallbackView = computeFallbackView();
    var grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#0d1622'); grad.addColorStop(1, '#0a1018');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(56,189,248,0.07)'; ctx.lineWidth = 1;
    var step = Math.max(48, w / 18);
    ctx.beginPath();
    for (var gx = 0; gx < w; gx += step) { ctx.moveTo(gx, 0); ctx.lineTo(gx, h); }
    for (var gy = 0; gy < h; gy += step) { ctx.moveTo(0, gy); ctx.lineTo(w, gy); }
    ctx.stroke();

    var starts = segmentStartTimes();
    state.journey.segments.forEach(function (seg, i) {
      var pts = (seg.geometry && seg.geometry.length > 1) ? seg.geometry : [seg.from, seg.to];
      var status = normalizeStatus(seg.dataStatus);
      ctx.beginPath();
      pts.forEach(function (p, j) {
        var s = fallbackProject(p, w, h);
        if (j === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
      });
      ctx.strokeStyle = seg.color || '#38bdf8';
      ctx.lineWidth = Math.max(3, w / 420);
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.setLineDash(status === 'estimated' ? [10, 8] : []);
      ctx.globalAlpha = 0.9; ctx.stroke(); ctx.globalAlpha = 1; ctx.setLineDash([]);
      [seg.from, seg.to].forEach(function (p) {
        var s = fallbackProject(p, w, h);
        ctx.beginPath(); ctx.arc(s.x, s.y, Math.max(4, w / 320), 0, Math.PI * 2);
        ctx.fillStyle = '#0b0f14'; ctx.fill();
        ctx.strokeStyle = seg.color || '#38bdf8'; ctx.lineWidth = 2.5; ctx.stroke();
      });
      if (state.showLabels) {
        ctx.fillStyle = 'rgba(232,238,245,0.92)';
        ctx.font = '600 ' + Math.max(12, w / 110) + 'px "PingFang TC","Noto Sans TC",sans-serif';
        [seg.from, seg.to].forEach(function (p) {
          if (!p.name) return;
          var s = fallbackProject(p, w, h);
          ctx.fillText(p.name, s.x + 10, s.y - 8);
        });
      }
      /* vehicle dot for the active segment */
      var dur = num(seg.durationSec, 0);
      if (dur > 0 && state.timeSec >= starts[i] && state.timeSec <= starts[i] + dur) {
        var pos = interpolateGeometry(pts, (state.timeSec - starts[i]) / dur);
        if (pos) {
          var vs = fallbackProject(pos, w, h), r = Math.max(9, w / 130);
          ctx.beginPath(); ctx.arc(vs.x, vs.y, r, 0, Math.PI * 2);
          ctx.fillStyle = seg.color || '#38bdf8'; ctx.fill();
          ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
          ctx.font = Math.round(r * 1.15) + 'px sans-serif';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(modeById(seg.mode).icon, vs.x, vs.y + 1);
          ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
        }
      }
      if (state.editingSegmentId === seg.id) {
        (seg.manualWaypoints || []).forEach(function (p) {
          var s = fallbackProject(p, w, h);
          ctx.beginPath(); ctx.arc(s.x, s.y, Math.max(7, w / 200), 0, Math.PI * 2);
          ctx.fillStyle = '#60a5fa'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
        });
      }
    });
    if (!state.journey.segments.length) {
      ctx.fillStyle = 'rgba(147,164,184,0.9)';
      ctx.font = '500 ' + Math.max(15, w / 70) + 'px "PingFang TC","Noto Sans TC",sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('選好出發地與目的地 點生成動畫開始', w / 2, h / 2);
      ctx.textAlign = 'left';
    }
  }

  /* Coordinate conversion through the renderer when available. */
  function screenToLatLng(x, y) {
    var rect = els.mapCanvas.getBoundingClientRect();
    if (state.renderer && isFn(state.renderer.screenToLatLng)) {
      var attempts = [
        function () { return state.renderer.screenToLatLng(x, y); },
        function () { return state.renderer.screenToLatLng({ x: x, y: y }); }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var p = pointOf(attempts[i]());
          if (p) return p;
        } catch (e) { /* try next signature */ }
      }
    }
    var dprX = els.mapCanvas.width / Math.max(1, rect.width);
    var dprY = els.mapCanvas.height / Math.max(1, rect.height);
    return fallbackUnproject(x * dprX, y * dprY, els.mapCanvas.width, els.mapCanvas.height);
  }
  function latLngToScreen(p) {
    var rect = els.mapCanvas.getBoundingClientRect();
    if (state.renderer && isFn(state.renderer.latLngToScreen)) {
      var attempts = [
        function () { return state.renderer.latLngToScreen(p); },
        function () { return state.renderer.latLngToScreen(p.lat, p.lng); }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var s = attempts[i]();
          if (s && isFinite(s.x) && isFinite(s.y)) return { x: num(s.x), y: num(s.y) };
        } catch (e) { /* try next signature */ }
      }
    }
    var dprX = els.mapCanvas.width / Math.max(1, rect.width);
    var s2 = fallbackProject(p, els.mapCanvas.width, els.mapCanvas.height);
    return { x: s2.x / dprX, y: s2.y / (els.mapCanvas.height / Math.max(1, rect.height)) };
  }
  function nearestWaypointIndex(seg, x, y) {
    if (state.renderer && isFn(state.renderer.nearestWaypointHandle)) {
      var attempts = [
        function () { return state.renderer.nearestWaypointHandle(x, y, seg); },
        function () { return state.renderer.nearestWaypointHandle({ x: x, y: y }, seg); },
        function () { return state.renderer.nearestWaypointHandle(x, y); }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var hit = attempts[i]();
          if (hit == null) continue;
          if (typeof hit === 'number' && hit >= 0) return hit;
          if (typeof hit === 'object') {
            if (typeof hit.index === 'number') return hit.index;
            var hp = pointOf(hit.point || hit.waypoint || hit);
            if (hp) {
              var best = -1, bestD = Infinity;
              (seg.manualWaypoints || []).forEach(function (wp, j) {
                var d = haversineM(wp, hp);
                if (d < bestD) { bestD = d; best = j; }
              });
              if (best >= 0) return best;
            }
          }
        } catch (e) { /* try next signature */ }
      }
    }
    var bestIdx = -1, bestDist = 22; /* px hit radius */
    (seg.manualWaypoints || []).forEach(function (wp, j) {
      var s = latLngToScreen(wp);
      var d = Math.hypot(s.x - x, s.y - y);
      if (d < bestDist) { bestDist = d; bestIdx = j; }
    });
    return bestIdx;
  }

  var noticeTimer = null;
  function showMapNotice(text, ms) {
    els.mapNotice.textContent = text;
    els.mapNotice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () { els.mapNotice.hidden = true; }, ms || 3200);
  }

  /* ---------------- segment operations ----------------
     Prefer TRA.segments helpers; accept either a mutated journey, a returned
     journey, or a returned segment, then re-normalize for display. */
  function adoptJourneyResult(result) {
    if (result && Array.isArray(result.segments)) {
      state.journey = makeJourney(result.title || state.journey.title, result.segments);
      return true;
    }
    return false;
  }
  function addSegment(seg) {
    var done = false;
    if (TRA.segments && isFn(TRA.segments.addSegment)) {
      try {
        var r = TRA.segments.addSegment(state.journey, seg);
        done = adoptJourneyResult(r) || state.journey.segments.some(function (s) { return s.id === seg.id; });
        if (done && !state.journey.segments.some(function (s) { return s.id === seg.id; })) {
          state.journey.segments.push(normalizeSegment(seg));
        }
      } catch (e) { done = false; }
    }
    if (!done) state.journey.segments.push(normalizeSegment(seg));
    state.selectedId = seg.id;
  }
  function removeSegmentById(id) {
    var done = false;
    if (TRA.segments && isFn(TRA.segments.removeSegment)) {
      try {
        var r = TRA.segments.removeSegment(state.journey, id);
        done = adoptJourneyResult(r) || !state.journey.segments.some(function (s) { return s.id === id; });
      } catch (e) { done = false; }
    }
    if (!done) state.journey.segments = state.journey.segments.filter(function (s) { return s.id !== id; });
    if (state.selectedId === id) {
      state.selectedId = state.journey.segments.length ? state.journey.segments[0].id : null;
    }
    if (state.editingSegmentId === id) exitWaypointEdit(false);
  }
  function moveSegmentById(id, dir) {
    var idx = state.journey.segments.findIndex(function (s) { return s.id === id; });
    var target = idx + dir;
    if (idx < 0 || target < 0 || target >= state.journey.segments.length) return;
    var done = false;
    if (TRA.segments && isFn(TRA.segments.moveSegment)) {
      var attempts = [
        function () { return TRA.segments.moveSegment(state.journey, id, target); },
        function () { return TRA.segments.moveSegment(state.journey, idx, target); },
        function () { return TRA.segments.moveSegment(state.journey, id, dir); }
      ];
      for (var i = 0; i < attempts.length && !done; i++) {
        try {
          var before = state.journey.segments.map(function (s) { return s.id; }).join(',');
          var r = attempts[i]();
          if (adoptJourneyResult(r)) { done = state.journey.segments[target] && state.journey.segments[target].id === id; }
          else done = state.journey.segments.map(function (s) { return s.id; }).join(',') !== before &&
                      state.journey.segments[target] && state.journey.segments[target].id === id;
        } catch (e) { done = false; }
      }
    }
    if (!done) {
      var item = state.journey.segments.splice(idx, 1)[0];
      state.journey.segments.splice(target, 0, item);
    }
  }
  function duplicateSegmentById(id) {
    var src = segmentById(id);
    if (!src) return;
    var copy = null, done = false;
    if (TRA.segments && isFn(TRA.segments.duplicateSegment)) {
      try {
        var r = TRA.segments.duplicateSegment(state.journey, id);
        if (adoptJourneyResult(r)) done = true;
        else if (r && typeof r === 'object' && (r.mode || r.from)) copy = r;
        else done = state.journey.segments.length > 0 &&
          state.journey.segments.filter(function (s) { return s.mode === src.mode; }).length > 1;
      } catch (e) { done = false; }
    }
    if (!done) {
      copy = JSON.parse(JSON.stringify(copy || src));
      copy.id = uid();
      var idx = state.journey.segments.findIndex(function (s) { return s.id === id; });
      state.journey.segments.splice(idx + 1, 0, normalizeSegment(copy));
    } else {
      state.journey.segments = state.journey.segments.map(function (s) { return normalizeSegment(s); });
      /* ensure unique ids after a helper-side duplicate */
      var seen = {};
      state.journey.segments.forEach(function (s) {
        if (seen[s.id]) s.id = uid();
        seen[s.id] = true;
      });
    }
    var idx2 = state.journey.segments.findIndex(function (s) { return s.id === id; });
    if (state.journey.segments[idx2 + 1]) state.selectedId = state.journey.segments[idx2 + 1].id;
  }
  function applyManualWaypoints(seg, waypoints) {
    var applied = false;
    if (TRA.segments && isFn(TRA.segments.applyManualWaypoints)) {
      var attempts = [
        function () { return TRA.segments.applyManualWaypoints(seg, waypoints); },
        function () { return TRA.segments.applyManualWaypoints(state.journey, seg.id, waypoints); }
      ];
      for (var i = 0; i < attempts.length && !applied; i++) {
        try {
          var r = attempts[i]();
          if (adoptJourneyResult(r)) applied = true;
          else if (r && typeof r === 'object' && (r.geometry || r.dataStatus)) {
            Object.assign(seg, normalizeSegment(Object.assign({}, seg, r)));
            applied = true;
          } else if (normalizeStatus(seg.dataStatus) === 'manual') applied = true;
        } catch (e) { applied = false; }
      }
    }
    var current = segmentById(seg.id) || seg;
    current.manualWaypoints = waypoints.slice();
    if (!applied) {
      current.geometry = [current.from].concat(waypoints, [current.to]);
    }
    current.dataStatus = 'manual';
    current.source = current.source && current.source !== '估計' ? current.source : '手動調整';
    current.distanceM = pathLengthM(current.geometry);
    current.warnings = (current.warnings || []).filter(function (w) {
      return String(w).indexOf('估計') < 0;
    });
  }

  /* ---------------- routing ---------------- */
  function estimatedGeometry(seg) {
    if (seg.mode === 'airplane' && TRA.geo && isFn(TRA.geo.greatCirclePoints)) {
      try {
        var pts = TRA.geo.greatCirclePoints(seg.from, seg.to, 64);
        var clean = (pts || []).map(pointOf).filter(Boolean);
        if (clean.length > 1) return clean;
      } catch (e) { /* fall through */ }
    }
    return [Object.assign({}, seg.from), Object.assign({}, seg.to)];
  }
  function markEstimated(seg, warning) {
    seg.geometry = estimatedGeometry(seg);
    seg.dataStatus = 'estimated';
    seg.distanceM = pathLengthM(seg.geometry);
    seg.lineName = seg.lineName || '';
    seg.source = seg.source || '估計';
    seg.warnings = [warning || '找不到真實路線資料 目前顯示估計路線'];
  }
  function applyRouteResult(seg, result) {
    result = result || {};
    var geometry = (result.geometry || result.path || result.points || []).map(pointOf).filter(Boolean);
    seg.geometry = geometry.length > 1 ? geometry : estimatedGeometry(seg);
    seg.dataStatus = normalizeStatus(result.dataStatus || result.status ||
      (geometry.length > 1 ? 'verified' : 'estimated'));
    seg.distanceM = num(result.distanceM != null ? result.distanceM : result.distance) || pathLengthM(seg.geometry);
    seg.lineName = result.lineName || result.line || seg.lineName || '';
    seg.stations = Array.isArray(result.stations) ? result.stations : (seg.stations || []);
    seg.warnings = Array.isArray(result.warnings) ? result.warnings.slice() : [];
    seg.source = result.source || seg.source || '';
    if (seg.dataStatus === 'estimated' && !seg.warnings.length) {
      seg.warnings = ['找不到真實路線資料 目前顯示估計路線'];
    }
  }
  function fetchRoute(seg) {
    if (!TRA.routing || !isFn(TRA.routing.routeSegment)) {
      markEstimated(seg, 'routing 模組尚未載入 目前顯示估計路線');
      return Promise.resolve(seg);
    }
    return Promise.resolve()
      .then(function () { return TRA.routing.routeSegment(seg); })
      .then(function (result) { applyRouteResult(seg, result); return seg; })
      .catch(function (err) {
        markEstimated(seg, '取得路線失敗 目前顯示估計路線' + (err && err.message ? '（' + err.message + '）' : ''));
        return seg;
      });
  }
  function setFetchLoading(loading, label) {
    state.fetching = loading;
    els.fetchRouteBtn.disabled = loading || !selectedSegment();
    els.fetchRouteBtn.innerHTML = loading
      ? '<span class="spinner" aria-hidden="true"></span>' + esc(label || '取得路線中…')
      : '取得路線';
  }


  /* ---------------- quick create ---------------- */
  /* Simple line icons drawn as SVG (no emoji). */
  var MODE_SVG = {
    airplane: '<path d="M3 12l18-7-6 14-3.5-5.5L6 15l-1-4z"/><path d="M11.5 13.5L21 5"/>',
    subway: '<rect x="6" y="4" width="12" height="13" rx="3"/><path d="M6 11h12M9 20l-2 2M15 20l2 2"/><circle cx="9.5" cy="14" r=".6"/><circle cx="14.5" cy="14" r=".6"/>',
    train: '<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 10h14M8 21l2-4M16 21l-2-4"/><circle cx="9" cy="13.5" r=".6"/><circle cx="15" cy="13.5" r=".6"/>',
    highspeed: '<path d="M4 17c6 0 12-4 14-10l2-3v13"/><path d="M3 21h18M7 13H3M9 9H5"/>',
    ferry: '<path d="M4 15h16l-2.5 5h-11z"/><path d="M7 15v-4h7l3 4M10 11V7h4"/>',
    tram: '<rect x="6" y="7" width="12" height="10" rx="2"/><path d="M12 7L8 3h8M6 12h12M8 21l1.5-4M16 21l-1.5-4"/>',
    bus: '<rect x="5" y="4" width="14" height="14" rx="2"/><path d="M5 11h14"/><circle cx="8.5" cy="19.5" r="1.6"/><circle cx="15.5" cy="19.5" r="1.6"/>',
    car: '<path d="M4 16l1.5-6A2 2 0 0 1 7.4 8.5h9.2A2 2 0 0 1 18.5 10L20 16"/><path d="M3 16h18v4h-2.5M3 20h2.5"/><circle cx="7.5" cy="18" r="1.4"/><circle cx="16.5" cy="18" r="1.4"/>',
    taxi: '<path d="M4 16l1.5-6A2 2 0 0 1 7.4 8.5h9.2A2 2 0 0 1 18.5 10L20 16"/><path d="M9.5 5.5h5v3h-5zM3 16h18v4h-2.5M3 20h2.5"/><circle cx="7.5" cy="18" r="1.4"/><circle cx="16.5" cy="18" r="1.4"/>',
    walking: '<circle cx="13" cy="4" r="1.8"/><path d="M12 7l-2.5 5L7 15M9.5 12l3 2 1 6M12.5 14L10 20M12 7l3 3 3 1"/>',
    bicycle: '<circle cx="6" cy="17" r="3.5"/><circle cx="18" cy="17" r="3.5"/><path d="M6 17l4-7h5l3 7M10 10L8.5 6H6M15 10l-1.5-4H16"/>',
    cablecar: '<path d="M2 5l20-2M12 4v4"/><rect x="7" y="8" width="10" height="9" rx="2"/><path d="M7 12.5h10"/>'
  };
  function modeSvg(id) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      (MODE_SVG[id] || '<circle cx="12" cy="12" r="7"/>') + '</svg>';
  }
  var QUICK_PLACES = [
    { name: '桃園國際機場 TPE', short: '台北 TPE', lat: 25.0797, lng: 121.2342 },
    { name: '維也納國際機場 VIE', short: '維也納 VIE', lat: 48.1103, lng: 16.5697 },
    { name: '香港國際機場 HKG', short: '香港 HKG', lat: 22.3080, lng: 114.9185 },
    { name: 'Wien Mitte 維也納市中心', short: 'Wien Mitte', lat: 48.2064, lng: 16.3847 },
    { name: 'Stephansplatz 聖史蒂芬廣場', short: 'Stephansplatz', lat: 48.2082, lng: 16.3738 }
  ];
  var quick = {
    template: 'airportCity',
    mode: 'airplane',
    pace: 'standard',
    from: Object.assign({}, QUICK_PLACES[0]),
    to: Object.assign({}, QUICK_PLACES[1])
  };
  var PACE_OPTIONS = [
    { id: 'fast', label: '快' }, { id: 'standard', label: '標準' }, { id: 'slow', label: '慢' }
  ];
  function paceSeconds(modeId, paceId) {
    if (TRA.segments && isFn(TRA.segments.paceDuration)) {
      return TRA.segments.paceDuration(modeId, paceId);
    }
    var factor = paceId === 'fast' ? 0.6 : (paceId === 'slow' ? 1.6 : 1);
    return Math.max(2, Math.round(modeById(modeId).defaultDurationSec * factor));
  }
  function renderModeGrid(el, activeId, onPick) {
    if (!el) return;
    el.innerHTML = MODES.map(function (m) {
      return '<button type="button" class="mode-btn' + (m.id === activeId ? ' is-active' : '') +
        '" data-mode="' + esc(m.id) + '" aria-pressed="' + (m.id === activeId) + '">' +
        modeSvg(m.id) + '<span>' + esc(m.label) + '</span></button>';
    }).join('');
    Array.prototype.forEach.call(el.querySelectorAll('[data-mode]'), function (btn) {
      btn.addEventListener('click', function () { onPick(btn.getAttribute('data-mode')); });
    });
  }
  function renderPaceGroup(el, activeId, onPick) {
    if (!el) return;
    el.innerHTML = PACE_OPTIONS.map(function (p) {
      return '<button type="button" class="' + (p.id === activeId ? 'is-active' : '') +
        '" data-pace="' + p.id + '" aria-pressed="' + (p.id === activeId) + '">' + p.label + '</button>';
    }).join('');
    Array.prototype.forEach.call(el.querySelectorAll('[data-pace]'), function (btn) {
      btn.addEventListener('click', function () { onPick(btn.getAttribute('data-pace')); });
    });
  }
  function renderQuick() {
    var templates = (TRA.segments && TRA.segments.TEMPLATES) || [
      { id: 'flight', label: '直飛旅程', hint: '飛機一段完成' },
      { id: 'airportCity', label: '機場到市區', hint: '飛機 火車 步行' },
      { id: 'cityWalk', label: '城市散步', hint: '步行一段完成' },
      { id: 'custom', label: '自選交通', hint: '自己挑一種' }
    ];
    els.templateChips.innerHTML = templates.map(function (t) {
      return '<button type="button" class="chip' + (t.id === quick.template ? ' is-active' : '') +
        '" data-template="' + esc(t.id) + '">' + esc(t.label) +
        (t.hint ? '<small>' + esc(t.hint) + '</small>' : '') + '</button>';
    }).join('');
    Array.prototype.forEach.call(els.templateChips.querySelectorAll('[data-template]'), function (btn) {
      btn.addEventListener('click', function () {
        quick.template = btn.getAttribute('data-template');
        if (quick.template === 'flight' || quick.template === 'airportCity') quick.mode = 'airplane';
        if (quick.template === 'cityWalk') quick.mode = 'walking';
        renderQuick();
      });
    });
    [['quickFromChips', 'from'], ['quickToChips', 'to']].forEach(function (cfg) {
      els[cfg[0]].innerHTML = QUICK_PLACES.map(function (p, i) {
        var active = quick[cfg[1]] && Math.abs(quick[cfg[1]].lat - p.lat) < 1e-6 &&
          Math.abs(quick[cfg[1]].lng - p.lng) < 1e-6;
        return '<button type="button" class="chip' + (active ? ' is-active' : '') +
          '" data-place="' + i + '">' + esc(p.short) + '</button>';
      }).join('');
      Array.prototype.forEach.call(els[cfg[0]].querySelectorAll('[data-place]'), function (btn) {
        btn.addEventListener('click', function () {
          var p = QUICK_PLACES[Number(btn.getAttribute('data-place'))];
          quick[cfg[1]] = { name: p.name, lat: p.lat, lng: p.lng };
          els[cfg[1] === 'from' ? 'quickFrom' : 'quickTo'].value = p.name;
          renderQuick();
        });
      });
    });
    renderModeGrid(els.quickModeGrid, quick.mode, function (modeId) {
      quick.mode = modeId;
      quick.template = 'custom';
      renderQuick();
    });
    renderPaceGroup(els.paceGroup, quick.pace, function (paceId) {
      quick.pace = paceId;
      renderQuick();
    });
  }
  function bindQuickGeocode(input, resultsEl, key) {
    var token = 0;
    var search = debounce(function () {
      var q = input.value.trim();
      var my = ++token;
      if (q.length < 2) { resultsEl.hidden = true; return; }
      if (!TRA.routing || !isFn(TRA.routing.geocode)) {
        resultsEl.innerHTML = '<div class="result-empty">搜尋暫時無法使用 請改點上方地點</div>';
        resultsEl.hidden = false;
        return;
      }
      resultsEl.innerHTML = '<div class="result-empty">搜尋中…</div>';
      resultsEl.hidden = false;
      Promise.resolve()
        .then(function () { return TRA.routing.geocode(q); })
        .then(function (results) {
          if (my !== token) return;
          var list = (Array.isArray(results) ? results : []).map(function (r) {
            var p = pointOf(r);
            if (!p) return null;
            return { name: r.name || r.displayName || r.display_name || p.name || q, lat: p.lat, lng: p.lng };
          }).filter(Boolean);
          if (!list.length) {
            resultsEl.innerHTML = '<div class="result-empty">找不到相符地點</div>';
            return;
          }
          resultsEl.innerHTML = list.map(function (r, i) {
            return '<button type="button" data-idx="' + i + '">' + esc(r.name) + '</button>';
          }).join('');
          Array.prototype.forEach.call(resultsEl.querySelectorAll('button'), function (btn) {
            btn.addEventListener('click', function () {
              var r = list[Number(btn.getAttribute('data-idx'))];
              if (!r) return;
              quick[key] = { name: r.name, lat: r.lat, lng: r.lng };
              input.value = r.name;
              resultsEl.hidden = true;
              renderQuick();
            });
          });
        })
        .catch(function () {
          if (my !== token) return;
          resultsEl.innerHTML = '<div class="result-empty">搜尋失敗 請稍後再試</div>';
        });
    }, 450);
    input.addEventListener('input', search);
  }
  function generateQuick() {
    if (state.fetching) return;
    if (!quick.from || !quick.to) {
      setStatus(els.quickStatus, '請先選出發地與目的地', 'error');
      return;
    }
    exitWaypointEdit(false);
    cancelPick();
    var journey = null;
    if (TRA.segments && isFn(TRA.segments.buildQuickJourney)) {
      try {
        journey = TRA.segments.buildQuickJourney({
          from: quick.from, to: quick.to, mode: quick.mode,
          template: quick.template, pace: quick.pace
        });
      } catch (e) { journey = null; }
    }
    if (!journey || !journey.segments || !journey.segments.length) {
      var m = modeById(quick.mode);
      journey = makeJourney(quick.from.name + ' → ' + quick.to.name, [makeSegment({
        mode: quick.mode, from: quick.from, to: quick.to,
        durationSec: paceSeconds(quick.mode, quick.pace),
        color: m.defaultColor, vehicleStyle: 'auto',
        dataStatus: 'estimated', geometry: []
      })]);
    }
    state.journey = makeJourney(journey.title, journey.segments);
    var segments = state.journey.segments;
    state.selectedId = segments.length ? segments[0].id : null;
    state.timeSec = 0;
    setPlaying(false);
    commit();
    els.quickGenerateBtn.disabled = true;
    els.quickGenerateBtn.innerHTML = '<span class="spinner" aria-hidden="true"></span>生成中…';
    var chain = Promise.resolve();
    segments.forEach(function (seg, i) {
      chain = chain.then(function () {
        setStatus(els.quickStatus, '取得路線中 ' + (i + 1) + ' / ' + segments.length +
          ' ' + modeById(seg.mode).label);
        return fetchRoute(seg).then(function () { commit(); });
      });
    });
    chain.then(function () {
      var estimated = segments.filter(function (seg) {
        return normalizeStatus(seg.dataStatus) === 'estimated';
      }).length;
      setStatus(els.quickStatus, estimated
        ? '動畫已生成 其中 ' + estimated + ' 段為估計路線 可在進階客製化調整'
        : '動畫已生成 全部為已驗證路線', estimated ? '' : 'ok');
      state.timeSec = 0;
      setPlaying(true);
    }).catch(function () {
      setStatus(els.quickStatus, '生成時發生問題 已保留估計路線', 'error');
    }).then(function () {
      els.quickGenerateBtn.disabled = false;
      els.quickGenerateBtn.textContent = '生成動畫';
      commit();
    });
  }
  function bindQuickCreate() {
    els.quickFrom.value = quick.from.name;
    els.quickTo.value = quick.to.name;
    renderQuick();
    bindQuickGeocode(els.quickFrom, els.quickFromResults, 'from');
    bindQuickGeocode(els.quickTo, els.quickToResults, 'to');
    document.addEventListener('click', function (ev) {
      if (!ev.target.closest('.search-wrap')) {
        els.quickFromResults.hidden = true;
        els.quickToResults.hidden = true;
      }
    });
    els.quickSwapBtn.addEventListener('click', function () {
      var tmp = quick.from; quick.from = quick.to; quick.to = tmp;
      els.quickFrom.value = quick.from.name;
      els.quickTo.value = quick.to.name;
      renderQuick();
    });
    els.quickGenerateBtn.addEventListener('click', generateQuick);
  }

  /* ---------------- presets ---------------- */
  var PRESETS = (TRA.segments && TRA.segments.PRESETS) || {
    tpeVie: {
      title: '台北到維也納 TPE → VIE',
      segments: [
        { mode: 'airplane',
          from: { name: '桃園國際機場 TPE', lat: 25.0797, lng: 121.2342 },
          to: { name: '維也納國際機場 VIE', lat: 48.1103, lng: 16.5697 } },
        { mode: 'train', lineName: 'CAT / S-Bahn',
          from: { name: '維也納國際機場 VIE', lat: 48.1103, lng: 16.5697 },
          to: { name: 'Wien Mitte 維也納市中心', lat: 48.2064, lng: 16.3847 } },
        { mode: 'walking',
          from: { name: 'Wien Mitte 維也納市中心', lat: 48.2064, lng: 16.3847 },
          to: { name: 'Stephansplatz 聖史蒂芬廣場', lat: 48.2082, lng: 16.3738 } }
      ]
    },
    hk: {
      title: '香港機場到酒店',
      segments: [
        { mode: 'subway', lineName: 'Airport Express',
          from: { name: '香港國際機場 HKG', lat: 22.3080, lng: 114.9185 },
          to: { name: '香港站', lat: 22.2849, lng: 114.1588 } },
        { mode: 'subway',
          from: { name: '香港站', lat: 22.2849, lng: 114.1588 },
          to: { name: '中環站', lat: 22.2819, lng: 114.1580 } },
        { mode: 'walking',
          from: { name: '中環站', lat: 22.2819, lng: 114.1580 },
          to: { name: '文華東方酒店', lat: 22.2823, lng: 114.1596 } }
      ]
    },
    tpeHk: {
      title: '桃園機場到香港',
      segments: [
        { mode: 'airplane',
          from: { name: '桃園國際機場 TPE', lat: 25.0797, lng: 121.2342 },
          to: { name: '香港國際機場 HKG', lat: 22.3080, lng: 114.9185 } },
        { mode: 'bus',
          from: { name: '香港國際機場 HKG', lat: 22.3080, lng: 114.9185 },
          to: { name: '尖沙咀酒店', lat: 22.2976, lng: 114.1722 } }
      ]
    }
  };
  var DEFAULT_PRESET_KEY = (TRA.segments && TRA.segments.DEFAULT_PRESET_KEY) || 'tpeVie';
  function presetButtons() {
    return [els.presetTpeVie, els.presetHk, els.presetTpeHk].filter(Boolean);
  }
  function loadPreset(key) {
    var preset = PRESETS[key];
    if (!preset || state.fetching) return;
    exitWaypointEdit(false);
    cancelPick();
    var segments = preset.segments.map(function (s) {
      var m = modeById(s.mode);
      return makeSegment(Object.assign({}, s, {
        durationSec: m.defaultDurationSec,
        color: m.defaultColor,
        vehicleStyle: 'auto',
        dataStatus: 'estimated',
        geometry: []
      }));
    });
    state.journey = makeJourney(preset.title, segments);
    state.selectedId = segments.length ? segments[0].id : null;
    state.timeSec = 0;
    setPlaying(false);
    commit();

    setFetchLoading(true, '載入範例中…');
    presetButtons().forEach(function (b) { b.disabled = true; });
    var chain = Promise.resolve();
    segments.forEach(function (seg, i) {
      chain = chain.then(function () {
        setStatus(els.presetStatus,
          '取得路線中 ' + (i + 1) + ' / ' + segments.length + '：' +
          modeById(seg.mode).label + ' ' + seg.from.name + ' → ' + seg.to.name);
        return fetchRoute(seg).then(function () { commit(); });
      });
    });
    chain.then(function () {
      var estimated = segments.filter(function (s) {
        return normalizeStatus(s.dataStatus) === 'estimated';
      }).length;
      setStatus(els.presetStatus,
        estimated
          ? '範例已載入 其中 ' + estimated + ' 段為估計路線 可手動調整'
          : '範例已載入 全部為已驗證路線',
        estimated ? '' : 'ok');
      state.timeSec = 0;
      setPlaying(true);
    }).catch(function () {
      setStatus(els.presetStatus, '範例載入時發生問題 已保留估計路線', 'error');
    }).then(function () {
      setFetchLoading(false);
      presetButtons().forEach(function (b) { b.disabled = false; });
      commit();
    });
  }

  /* ---------------- editor wiring ---------------- */
  function readEditorIntoSegment() {
    var seg = selectedSegment();
    if (!seg) return null;
    var modeChanged = seg.mode !== els.modeSelect.value;
    seg.mode = els.modeSelect.value;
    seg.from = { name: els.fromName.value.trim(), lat: num(els.fromLat.value), lng: num(els.fromLng.value) };
    seg.to = { name: els.toName.value.trim(), lat: num(els.toLat.value), lng: num(els.toLng.value) };
    seg.color = els.segmentColor.value;
    seg.durationSec = clamp(num(els.segmentDuration.value, 6), 1, 600);
    seg.vehicleStyle = els.vehicleStyle.value;
    if (modeChanged) {
      var m = modeById(seg.mode);
      if (!seg.color) seg.color = m.defaultColor;
    }
    return seg;
  }
  function bindEditor() {
    els.modeSelect.addEventListener('change', function () {
      var seg = selectedSegment();
      if (!seg) return;
      var m = modeById(els.modeSelect.value);
      seg.mode = m.id;
      seg.color = m.defaultColor;
      els.segmentColor.value = m.defaultColor;
      if (els.vehicleStyle.value === 'auto') seg.vehicleStyle = 'auto';
      commit();
    });
    [['fromName', 'from', 'name'], ['toName', 'to', 'name']].forEach(function (cfg) {
      els[cfg[0]].addEventListener('input', function () {
        var seg = selectedSegment();
        if (seg) { seg[cfg[1]].name = els[cfg[0]].value; renderSegmentList(); autosave(); }
      });
    });
    [['fromLat', 'from', 'lat'], ['fromLng', 'from', 'lng'],
     ['toLat', 'to', 'lat'], ['toLng', 'to', 'lng']].forEach(function (cfg) {
      els[cfg[0]].addEventListener('change', function () {
        var seg = selectedSegment();
        if (seg) { seg[cfg[1]][cfg[2]] = num(els[cfg[0]].value); commit(); }
      });
    });
    els.segmentColor.addEventListener('input', function () {
      var seg = selectedSegment();
      if (seg) { seg.color = els.segmentColor.value; renderSegmentList(); renderTimelineBlocks(); autosave(); }
    });
    els.segmentDuration.addEventListener('change', function () {
      var seg = selectedSegment();
      if (seg) { seg.durationSec = clamp(num(els.segmentDuration.value, 6), 1, 600); commit(); }
    });
    els.vehicleStyle.addEventListener('change', function () {
      var seg = selectedSegment();
      if (seg) { seg.vehicleStyle = els.vehicleStyle.value; autosave(); }
    });
    els.swapBtn.addEventListener('click', function () {
      var seg = readEditorIntoSegment();
      if (!seg) return;
      var tmp = seg.from; seg.from = seg.to; seg.to = tmp;
      seg.geometry = (seg.geometry || []).slice().reverse();
      seg.manualWaypoints = (seg.manualWaypoints || []).slice().reverse();
      commit();
    });
    els.editorForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var seg = readEditorIntoSegment();
      if (!seg || state.fetching) return;
      if (!isFinite(seg.from.lat) || !isFinite(seg.to.lat) || (!seg.from.lat && !seg.from.lng)) {
        setStatus(els.editorStatus, '請先填寫起訖點座標 或用搜尋與地圖點選設定', 'error');
        return;
      }
      setFetchLoading(true);
      setStatus(els.editorStatus, '取得路線中…');
      fetchRoute(seg).then(function () {
        setFetchLoading(false);
        var info = statusInfo(seg);
        setStatus(els.editorStatus, '完成 目前為' + info.label, info.status === 'verified' ? 'ok' : '');
        commit();
      });
    });
    els.manualEditBtn.addEventListener('click', function () { enterWaypointEdit(); });
    els.manualEditBtn2.addEventListener('click', function () { enterWaypointEdit(); });
    els.pickFromBtn.addEventListener('click', function () { startPick('from'); });
    els.pickToBtn.addEventListener('click', function () { startPick('to'); });
    bindGeocode(els.fromName, els.fromResults, 'from');
    bindGeocode(els.toName, els.toResults, 'to');
    document.addEventListener('click', function (ev) {
      if (!ev.target.closest('.search-wrap')) {
        els.fromResults.hidden = true;
        els.toResults.hidden = true;
      }
    });
  }
  function bindGeocode(input, resultsEl, target) {
    var token = 0;
    var search = debounce(function () {
      var q = input.value.trim();
      var my = ++token;
      if (q.length < 2) { resultsEl.hidden = true; return; }
      if (!TRA.routing || !isFn(TRA.routing.geocode)) {
        resultsEl.innerHTML = '<div class="result-empty">地點搜尋模組尚未載入 請直接填座標或在地圖點選</div>';
        resultsEl.hidden = false;
        return;
      }
      resultsEl.innerHTML = '<div class="result-empty">搜尋中…</div>';
      resultsEl.hidden = false;
      Promise.resolve()
        .then(function () { return TRA.routing.geocode(q); })
        .then(function (results) {
          if (my !== token) return;
          var list = (Array.isArray(results) ? results : []).map(function (r) {
            var p = pointOf(r);
            if (!p) return null;
            return {
              name: r.name || r.displayName || r.display_name || p.name || q,
              sub: r.address || r.display_name || r.type || '',
              lat: p.lat, lng: p.lng
            };
          }).filter(Boolean);
          if (!list.length) {
            resultsEl.innerHTML = '<div class="result-empty">找不到相符地點</div>';
            return;
          }
          resultsEl.innerHTML = list.map(function (r, i) {
            return '<button type="button" data-idx="' + i + '">' + esc(r.name) +
              (r.sub && r.sub !== r.name ? '<span class="result-sub">' + esc(r.sub) + '</span>' : '') +
              '<span class="result-sub">' + r.lat.toFixed(5) + ', ' + r.lng.toFixed(5) + '</span></button>';
          }).join('');
          Array.prototype.forEach.call(resultsEl.querySelectorAll('button'), function (btn) {
            btn.addEventListener('click', function () {
              var r = list[Number(btn.getAttribute('data-idx'))];
              var seg = selectedSegment();
              if (!seg || !r) return;
              seg[target] = { name: r.name, lat: r.lat, lng: r.lng };
              resultsEl.hidden = true;
              commit();
            });
          });
        })
        .catch(function () {
          if (my !== token) return;
          resultsEl.innerHTML = '<div class="result-empty">搜尋失敗 請稍後再試或直接填座標</div>';
        });
    }, 450);
    input.addEventListener('input', search);
    input.addEventListener('focus', function () {
      if (input.value.trim().length >= 2 && resultsEl.innerHTML) resultsEl.hidden = false;
    });
  }

  /* ---------------- segment list wiring ---------------- */
  function selectSegment(id, seek) {
    state.selectedId = id;
    if (seek) {
      var idx = state.journey.segments.findIndex(function (s) { return s.id === id; });
      if (idx >= 0) state.timeSec = segmentStartTimes()[idx] || 0;
    }
    refreshUI();
  }
  function bindSegmentList() {
    els.segmentList.addEventListener('click', function (ev) {
      var card = ev.target.closest('.segment-card');
      if (!card) return;
      var id = card.getAttribute('data-id');
      var actionEl = ev.target.closest('[data-action]');
      var action = actionEl && actionEl.getAttribute('data-action');
      if (action === 'duration' || action === 'color') return; /* handled on change/input */
      if (!action) { selectSegment(id, true); return; }
      ev.stopPropagation();
      var seg = segmentById(id);
      if (action === 'edit') {
        selectSegment(id, true);
        document.body.classList.add('panel-open');
        els.modeSelect.focus();
      } else if (action === 'delete') {
        removeSegmentById(id);
        commit();
      } else if (action === 'duplicate') {
        duplicateSegmentById(id);
        commit();
      } else if (action === 'up') {
        moveSegmentById(id, -1);
        commit();
      } else if (action === 'down') {
        moveSegmentById(id, 1);
        commit();
      } else if (action === 'refetch' && seg && !state.fetching) {
        selectSegment(id, true);
        setFetchLoading(true);
        setStatus(els.editorStatus, '重新取得路線中…');
        fetchRoute(seg).then(function () {
          setFetchLoading(false);
          setStatus(els.editorStatus, '完成 目前為' + statusInfo(seg).label,
            normalizeStatus(seg.dataStatus) === 'verified' ? 'ok' : '');
          commit();
        });
      }
    });
    els.segmentList.addEventListener('keydown', function (ev) {
      var card = ev.target.closest('.segment-card');
      if (card && (ev.key === 'Enter' || ev.key === ' ') && ev.target === card) {
        ev.preventDefault();
        selectSegment(card.getAttribute('data-id'), true);
      }
    });
    els.segmentList.addEventListener('change', function (ev) {
      var card = ev.target.closest('.segment-card');
      if (!card) return;
      var seg = segmentById(card.getAttribute('data-id'));
      if (!seg) return;
      var action = ev.target.getAttribute('data-action');
      if (action === 'duration') {
        seg.durationSec = clamp(num(ev.target.value, 6), 1, 600);
        commit();
      } else if (action === 'color') {
        seg.color = ev.target.value;
        commit();
      }
    });
    els.segmentList.addEventListener('input', function (ev) {
      if (ev.target.getAttribute('data-action') !== 'color') return;
      var card = ev.target.closest('.segment-card');
      var seg = card && segmentById(card.getAttribute('data-id'));
      if (seg) { seg.color = ev.target.value; renderTimelineBlocks(); autosave(); }
    });
    els.addSegmentBtn.addEventListener('click', function () {
      var last = state.journey.segments[state.journey.segments.length - 1];
      var from = last ? Object.assign({}, last.to)
        : { name: '桃園國際機場 TPE', lat: 25.0797, lng: 121.2342 };
      var m = modeById('subway');
      var seg = makeSegment({
        mode: 'subway',
        from: from,
        to: { name: '', lat: from.lat + 0.02, lng: from.lng + 0.02 },
        durationSec: m.defaultDurationSec,
        color: m.defaultColor,
        vehicleStyle: 'auto',
        dataStatus: 'estimated',
        geometry: [],
        warnings: ['尚未取得路線 請填寫終點後點取得路線']
      });
      seg.geometry = estimatedGeometry(seg);
      seg.distanceM = pathLengthM(seg.geometry);
      addSegment(seg);
      commit();
      els.toName.focus();
    });
    els.journeyTitle.addEventListener('input', function () {
      state.journey.title = els.journeyTitle.value;
      autosave();
    });
  }

  /* ---------------- map interaction: pick + waypoints ---------------- */
  var waypointDraft = null;   /* snapshot for cancel */
  var dragWaypointIdx = -1;
  function startPick(target) {
    if (!selectedSegment()) return;
    exitWaypointEdit(false);
    state.pickTarget = target;
    els.pickText.textContent = target === 'from' ? '點地圖設定起點位置' : '點地圖設定終點位置';
    els.pickBar.hidden = false;
    els.mapCanvas.classList.add('is-picking');
    els.pickFromBtn.classList.toggle('is-picking', target === 'from');
    els.pickToBtn.classList.toggle('is-picking', target === 'to');
  }
  function cancelPick() {
    state.pickTarget = null;
    els.pickBar.hidden = true;
    els.mapCanvas.classList.remove('is-picking');
    els.pickFromBtn.classList.remove('is-picking');
    els.pickToBtn.classList.remove('is-picking');
  }
  function enterWaypointEdit() {
    var seg = selectedSegment();
    if (!seg) return;
    cancelPick();
    if (!Array.isArray(seg.manualWaypoints) || !seg.manualWaypoints.length) {
      /* seed from interior geometry points so dragging starts from current path */
      var interior = (seg.geometry || []).slice(1, -1);
      seg.manualWaypoints = interior.length > 12
        ? interior.filter(function (_, i) { return i % Math.ceil(interior.length / 12) === 0; })
        : interior.slice();
    }
    waypointDraft = JSON.parse(JSON.stringify({
      manualWaypoints: seg.manualWaypoints, geometry: seg.geometry,
      dataStatus: seg.dataStatus, distanceM: seg.distanceM,
      warnings: seg.warnings, source: seg.source
    }));
    state.editingSegmentId = seg.id;
    els.waypointBar.hidden = false;
    els.mapCanvas.classList.add('is-editing');
    showMapNotice('手動調整中 點地圖新增控制點 拖曳移動 Alt 點選或右鍵刪除', 4200);
    refreshUI();
  }
  function exitWaypointEdit(apply) {
    var seg = segmentById(state.editingSegmentId);
    if (seg && apply) {
      applyManualWaypoints(seg, (seg.manualWaypoints || []).slice());
      setStatus(els.editorStatus, '已套用手動調整路線', 'ok');
    } else if (seg && !apply && waypointDraft) {
      Object.assign(seg, waypointDraft);
    }
    state.editingSegmentId = null;
    waypointDraft = null;
    dragWaypointIdx = -1;
    els.waypointBar.hidden = true;
    els.mapCanvas.classList.remove('is-editing');
    if (seg) commit();
  }
  function canvasPos(ev) {
    var rect = els.mapCanvas.getBoundingClientRect();
    var src = ev.touches && ev.touches[0] ? ev.touches[0] : ev;
    return { x: src.clientX - rect.left, y: src.clientY - rect.top };
  }
  function bindMap() {
    els.pickCancelBtn.addEventListener('click', cancelPick);
    els.waypointDoneBtn.addEventListener('click', function () { exitWaypointEdit(true); });
    els.waypointCancelBtn.addEventListener('click', function () { exitWaypointEdit(false); });
    els.waypointUndoBtn.addEventListener('click', function () {
      var seg = segmentById(state.editingSegmentId);
      if (seg && seg.manualWaypoints.length) {
        seg.manualWaypoints.pop();
        previewWaypointGeometry(seg);
      }
    });
    els.mapCanvas.addEventListener('contextmenu', function (ev) {
      if (!state.editingSegmentId) return;
      ev.preventDefault();
      var seg = segmentById(state.editingSegmentId);
      var pos = canvasPos(ev);
      var idx = seg ? nearestWaypointIndex(seg, pos.x, pos.y) : -1;
      if (seg && idx >= 0) {
        seg.manualWaypoints.splice(idx, 1);
        previewWaypointGeometry(seg);
      }
    });
    els.mapCanvas.addEventListener('pointerdown', function (ev) {
      var pos = canvasPos(ev);
      if (state.pickTarget) {
        var segPick = selectedSegment();
        if (segPick) {
          var p = screenToLatLng(pos.x, pos.y);
          if (p) {
            var keepName = segPick[state.pickTarget].name;
            segPick[state.pickTarget] = { name: keepName, lat: p.lat, lng: p.lng };
            showMapNotice('已設定' + (state.pickTarget === 'from' ? '起點' : '終點') +
              ' ' + p.lat.toFixed(5) + ', ' + p.lng.toFixed(5));
          }
        }
        cancelPick();
        commit();
        return;
      }
      if (!state.editingSegmentId) return;
      var seg = segmentById(state.editingSegmentId);
      if (!seg) return;
      var idx = nearestWaypointIndex(seg, pos.x, pos.y);
      if (idx >= 0 && (ev.altKey || ev.button === 2)) {
        seg.manualWaypoints.splice(idx, 1);
        previewWaypointGeometry(seg);
        return;
      }
      if (idx >= 0) {
        dragWaypointIdx = idx;
        els.mapCanvas.setPointerCapture(ev.pointerId);
        return;
      }
      if (ev.button === 0) {
        var np = screenToLatLng(pos.x, pos.y);
        if (np) {
          seg.manualWaypoints.push({ lat: np.lat, lng: np.lng });
          dragWaypointIdx = seg.manualWaypoints.length - 1;
          els.mapCanvas.setPointerCapture(ev.pointerId);
          previewWaypointGeometry(seg);
        }
      }
    });
    els.mapCanvas.addEventListener('pointermove', function (ev) {
      if (dragWaypointIdx < 0 || !state.editingSegmentId) return;
      var seg = segmentById(state.editingSegmentId);
      if (!seg || !seg.manualWaypoints[dragWaypointIdx]) return;
      var pos = canvasPos(ev);
      var p = screenToLatLng(pos.x, pos.y);
      if (p) {
        seg.manualWaypoints[dragWaypointIdx] = { lat: p.lat, lng: p.lng };
        previewWaypointGeometry(seg);
      }
    });
    ['pointerup', 'pointercancel'].forEach(function (type) {
      els.mapCanvas.addEventListener(type, function () { dragWaypointIdx = -1; });
    });
  }
  function previewWaypointGeometry(seg) {
    seg.geometry = [seg.from].concat(seg.manualWaypoints || [], [seg.to]);
    seg.distanceM = pathLengthM(seg.geometry);
    renderSegmentList();
  }

  /* ---------------- playback ---------------- */
  function syncPlaybackUI() {
    var total = totalDurationSec();
    state.timeSec = clamp(state.timeSec, 0, Math.max(0, total));
    if (document.activeElement !== els.timeline) els.timeline.value = String(state.timeSec);
    els.currentTime.textContent = fmtTime(state.timeSec);
    els.totalTime.textContent = fmtTime(total);
    els.playBtn.textContent = state.playing ? '❚❚' : '▶';
    els.playBtn.setAttribute('aria-label', state.playing ? '暫停' : '播放');
  }
  function setPlaying(playing) {
    if (playing && state.timeSec >= totalDurationSec() - 0.001) state.timeSec = 0;
    state.playing = playing && totalDurationSec() > 0;
    syncPlaybackUI();
  }
  function bindPlayback() {
    els.playBtn.addEventListener('click', function () {
      if (!state.journey.segments.length) {
        showMapNotice('尚無路段 先載入範例或新增路段');
        return;
      }
      setPlaying(!state.playing);
    });
    els.restartBtn.addEventListener('click', function () {
      state.timeSec = 0;
      syncPlaybackUI();
      renderTimelineBlocks();
    });
    els.timeline.addEventListener('input', function () {
      state.timeSec = num(els.timeline.value);
      els.currentTime.textContent = fmtTime(state.timeSec);
      renderTimelineBlocks();
      highlightActiveCard();
    });
    els.speedSelect.addEventListener('change', function () {
      state.speed = num(els.speedSelect.value, 1) || 1;
    });
    els.schematicToggle.addEventListener('change', function () {
      state.schematicSubway = els.schematicToggle.checked;
    });
    els.labelsToggle.addEventListener('change', function () {
      state.showLabels = els.labelsToggle.checked;
    });
  }
  var lastActiveIdx = -2;
  function highlightActiveCard() {
    var idx = activeSegmentIndexAt(state.timeSec);
    if (idx === lastActiveIdx) return;
    lastActiveIdx = idx;
    Array.prototype.forEach.call(els.segmentList.children, function (card, i) {
      card.classList.toggle('is-active', i === idx);
    });
    Array.prototype.forEach.call(els.timelineBlocks.children, function (block, i) {
      block.classList.toggle('is-active', i === idx);
    });
  }
  var lastFrameTs = null;
  function frameLoop(ts) {
    requestAnimationFrame(frameLoop);
    if (lastFrameTs == null) lastFrameTs = ts;
    var dt = Math.min(0.1, Math.max(0, (ts - lastFrameTs) / 1000));
    lastFrameTs = ts;
    if (state.playing) {
      state.timeSec += dt * state.speed;
      var total = totalDurationSec();
      if (state.timeSec >= total) {
        state.timeSec = total;
        state.playing = false;
      }
      syncPlaybackUI();
      highlightActiveCard();
    }
    renderMap();
  }

  /* ---------------- GTFS ---------------- */
  function normalizeShapePoints(shape) {
    if (!shape) return [];
    var list = Array.isArray(shape) ? shape
      : (shape.points || shape.geometry || shape.shape || shape.coordinates || []);
    return (list || []).map(function (p) {
      if (Array.isArray(p)) {
        /* GeoJSON order [lng, lat] */
        return pointOf({ lng: p[0], lat: p[1] });
      }
      return pointOf(p);
    }).filter(Boolean);
  }
  function sliceShapeBetween(points, from, to) {
    if (points.length < 3) return points;
    function nearestIdx(target) {
      var best = 0, bestD = Infinity;
      points.forEach(function (p, i) {
        var d = haversineM(p, target);
        if (d < bestD) { bestD = d; best = i; }
      });
      return best;
    }
    var a = nearestIdx(from), b = nearestIdx(to);
    if (a === b) return points;
    var sliced = points.slice(Math.min(a, b), Math.max(a, b) + 1);
    if (a > b) sliced.reverse();
    return sliced.length > 1 ? sliced : points;
  }
  function loadGtfsFeed(files) {
    if (!TRA.gtfs) return Promise.reject(new Error('gtfs 模組尚未載入'));
    if (isFn(TRA.gtfs.loadGTFSFiles)) {
      return Promise.resolve().then(function () { return TRA.gtfs.loadGTFSFiles(files); });
    }
    if (isFn(TRA.gtfs.parseGTFS)) {
      var texts = {};
      var reads = Array.prototype.map.call(files, function (file) {
        return file.text().then(function (text) { texts[file.name] = text; });
      });
      return Promise.all(reads).then(function () {
        try { return TRA.gtfs.parseGTFS(texts); }
        catch (e) { return TRA.gtfs.parseGTFS(Object.keys(texts).map(function (k) {
          return { name: k, text: texts[k] };
        })); }
      });
    }
    return Promise.reject(new Error('gtfs 模組缺少 loadGTFSFiles 與 parseGTFS'));
  }
  function findGtfsShape(feed, routeName) {
    if (!TRA.gtfs || !isFn(TRA.gtfs.findShapeForRoute)) {
      throw new Error('gtfs 模組缺少 findShapeForRoute');
    }
    var attempts = [
      function () { return TRA.gtfs.findShapeForRoute(feed, routeName); },
      function () { return TRA.gtfs.findShapeForRoute(routeName, feed); },
      function () { return TRA.gtfs.findShapeForRoute(feed, { routeName: routeName, routeId: routeName }); }
    ];
    var lastErr = null;
    for (var i = 0; i < attempts.length; i++) {
      try {
        var shape = attempts[i]();
        if (normalizeShapePoints(shape).length > 1) return shape;
        if (shape) lastErr = new Error('找到路線但形狀點不足');
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('找不到路線「' + routeName + '」的形狀資料');
  }
  function bindGtfs() {
    els.gtfsApplyBtn.addEventListener('click', function () {
      var seg = selectedSegment();
      var files = els.gtfsFiles.files;
      var routeName = els.gtfsRouteName.value.trim();
      if (!seg) { setStatus(els.gtfsStatus, '請先選取要套用的路段', 'error'); return; }
      if (!files || !files.length) { setStatus(els.gtfsStatus, '請先選擇 GTFS .txt 檔案', 'error'); return; }
      if (!routeName) { setStatus(els.gtfsStatus, '請輸入路線名稱或編號', 'error'); return; }
      els.gtfsApplyBtn.disabled = true;
      setStatus(els.gtfsStatus, '讀取 GTFS 中…');
      loadGtfsFeed(files)
        .then(function (feed) {
          state.gtfsFeed = feed;
          var shape = findGtfsShape(feed, routeName);
          var points = normalizeShapePoints(shape);
          var sliced = sliceShapeBetween(points, seg.from, seg.to);
          seg.geometry = sliced;
          seg.dataStatus = 'verified';
          seg.source = 'GTFS';
          seg.lineName = (shape && (shape.routeName || shape.lineName || shape.routeShortName)) || routeName;
          if (shape && Array.isArray(shape.stations)) seg.stations = shape.stations;
          seg.distanceM = pathLengthM(sliced);
          seg.warnings = [];
          setStatus(els.gtfsStatus,
            '已套用 GTFS 路線「' + seg.lineName + '」共 ' + sliced.length + ' 個形狀點 標示為已驗證路線', 'ok');
          commit();
        })
        .catch(function (err) {
          setStatus(els.gtfsStatus, 'GTFS 套用失敗：' + (err && err.message ? err.message : err), 'error');
        })
        .then(function () { els.gtfsApplyBtn.disabled = false; });
    });
  }

  /* ---------------- JSON import / export ---------------- */
  function downloadText(filename, text, mime) {
    if (TRA.exporter && isFn(TRA.exporter.downloadBlob)) {
      try {
        TRA.exporter.downloadBlob(new Blob([text], { type: mime || 'application/json' }), filename);
        return;
      } catch (e) { /* fall through */ }
    }
    var url = URL.createObjectURL(new Blob([text], { type: mime || 'application/json' }));
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function bindIo() {
    els.exportJsonBtn.addEventListener('click', function () {
      var name = (state.journey.title || 'journey').replace(/[\\/:*?"<>|]/g, '_');
      downloadText(name + '.json', serializeJourney());
      setStatus(els.ioStatus, '已匯出旅程 JSON', 'ok');
    });
    els.importJsonFile.addEventListener('change', function () {
      var file = els.importJsonFile.files && els.importJsonFile.files[0];
      if (!file) return;
      file.text().then(function (text) {
        state.journey = deserializeJourney(text);
        state.selectedId = state.journey.segments.length ? state.journey.segments[0].id : null;
        state.timeSec = 0;
        setPlaying(false);
        exitWaypointEdit(false);
        commit();
        setStatus(els.ioStatus, '已匯入旅程 共 ' + state.journey.segments.length + ' 個路段', 'ok');
      }).catch(function (err) {
        setStatus(els.ioStatus, '匯入失敗：' + (err && err.message ? err.message : err), 'error');
      }).then(function () { els.importJsonFile.value = ''; });
    });
    els.clearJourneyBtn.addEventListener('click', function () {
      if (!window.confirm('確定要清空目前旅程嗎')) return;
      exitWaypointEdit(false);
      cancelPick();
      state.journey = makeJourney('我的旅程', []);
      state.selectedId = null;
      state.timeSec = 0;
      setPlaying(false);
      commit();
      setStatus(els.ioStatus, '已清空旅程');
    });
  }

  /* ---------------- video export ---------------- */
  var exportAbort = null;
  var exportObjectUrl = null;
  function detectExportFormat() {
    if (!TRA.exporter || !isFn(TRA.exporter.detectSupport)) {
      return { supported: false, label: 'export 模組尚未載入' };
    }
    try {
      var s = TRA.exporter.detectSupport();
      if (s === true) return { supported: true, label: '瀏覽器支援錄製' };
      if (s === false || s == null) return { supported: false, label: '此瀏覽器不支援影片錄製' };
      if (typeof s === 'string') return { supported: true, label: s.toUpperCase(), ext: s.toLowerCase() };
      var ext = s.ext || s.format || (s.mp4 ? 'mp4' : (s.webm ? 'webm' : ''));
      var supported = s.supported != null ? !!s.supported : !!(ext || s.mime || s.mp4 || s.webm);
      return {
        supported: supported,
        label: supported ? ((ext ? ext.toUpperCase() : '影片') + (s.mime ? '（' + s.mime + '）' : '')) : '此瀏覽器不支援影片錄製',
        ext: ext, mime: s.mime || ''
      };
    } catch (e) {
      return { supported: false, label: '格式偵測失敗' };
    }
  }
  function openExportModal() {
    var fmt = detectExportFormat();
    els.exportFormat.textContent = fmt.label;
    els.exportDuration.textContent = fmtTime(totalDurationSec()) +
      (state.speed !== 1 ? '（以 ' + state.speed + '× 速度約 ' + fmtTime(totalDurationSec() / state.speed) + '）' : '');
    els.exportProgressBar.style.width = '0%';
    setStatus(els.exportStatus, state.journey.segments.length ? '' : '尚無路段 請先建立旅程', state.journey.segments.length ? '' : 'error');
    els.exportStartBtn.disabled = !fmt.supported || !state.journey.segments.length;
    els.exportStartBtn.hidden = false;
    els.exportCancelBtn.hidden = true;
    els.exportDownload.hidden = true;
    els.exportModal.hidden = false;
  }
  function closeExportModal() {
    if (exportAbort) return; /* must cancel first */
    els.exportModal.hidden = true;
  }
  function bindExport() {
    els.exportVideoBtn.addEventListener('click', openExportModal);
    els.exportCloseBtn.addEventListener('click', closeExportModal);
    els.exportDismissBtn.addEventListener('click', closeExportModal);
    els.exportModal.addEventListener('click', function (ev) {
      if (ev.target === els.exportModal) closeExportModal();
    });
    els.exportCancelBtn.addEventListener('click', function () {
      if (exportAbort) {
        exportAbort.aborted = true;
        if (exportAbort.controller) exportAbort.controller.abort();
        setStatus(els.exportStatus, '取消中…');
      }
    });
    els.exportStartBtn.addEventListener('click', function () {
      if (!TRA.exporter || !isFn(TRA.exporter.exportVideo)) {
        setStatus(els.exportStatus, 'export 模組尚未載入 無法匯出', 'error');
        return;
      }
      var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      exportAbort = { aborted: false, controller: controller };
      els.exportStartBtn.hidden = true;
      els.exportCancelBtn.hidden = false;
      els.exportDownload.hidden = true;
      els.exportProgressBar.style.width = '0%';
      setStatus(els.exportStatus, '錄製中 請保持此分頁在前景…');
      var wasPlaying = state.playing;
      setPlaying(false);

      function onProgress(p) {
        var frac = null;
        if (typeof p === 'number') frac = p > 1 ? p / 100 : p;
        else if (p && typeof p === 'object') {
          if (typeof p.percent === 'number') frac = p.percent / 100;
          else if (typeof p.progress === 'number') frac = p.progress > 1 ? p.progress / 100 : p.progress;
          else if (typeof p.fraction === 'number') frac = p.fraction;
          else if (typeof p.currentTime === 'number' && typeof p.totalTime === 'number' && p.totalTime > 0) {
            frac = p.currentTime / p.totalTime;
          }
          if (p.message) setStatus(els.exportStatus, p.message);
        }
        if (frac != null && isFinite(frac)) {
          var pct = Math.round(clamp(frac, 0, 1) * 100);
          els.exportProgressBar.style.width = pct + '%';
          if (!(p && p.message)) setStatus(els.exportStatus, '錄製中 ' + pct + '%');
        }
      }
      var request = {
        journey: state.journey,
        canvas: els.mapCanvas,
        renderer: state.renderer,
        timeline: state.timeline,
        width: 1920, height: 1080, fps: 30,
        speed: state.speed,
        schematicSubway: state.schematicSubway,
        showLabels: state.showLabels,
        signal: controller ? controller.signal : undefined,
        isCancelled: function () { return !!(exportAbort && exportAbort.aborted); },
        onProgress: onProgress,
        renderFrame: function (timeSec) {
          state.timeSec = clamp(num(timeSec), 0, totalDurationSec());
          renderMap();
          syncPlaybackUI();
        }
      };
      Promise.resolve()
        .then(function () { return TRA.exporter.exportVideo(request); })
        .then(function (result) {
          if (exportAbort && exportAbort.aborted) throw new Error('已取消匯出');
          var blob = result && (result.blob || result);
          if (!(blob instanceof Blob)) throw new Error('匯出模組未回傳影片檔案');
          var ext = (result && result.ext) || (blob.type.indexOf('mp4') >= 0 ? 'mp4' : 'webm');
          var filename = (state.journey.title || '交通路線動畫').replace(/[\\/:*?"<>|]/g, '_') + '.' + ext;
          if (exportObjectUrl) URL.revokeObjectURL(exportObjectUrl);
          exportObjectUrl = URL.createObjectURL(blob);
          els.exportDownload.href = exportObjectUrl;
          els.exportDownload.download = filename;
          els.exportDownload.textContent = '下載影片（' + ext.toUpperCase() + ' ' +
            (blob.size / 1024 / 1024).toFixed(1) + ' MB）';
          els.exportDownload.hidden = false;
          els.exportProgressBar.style.width = '100%';
          setStatus(els.exportStatus, '匯出完成 點下方按鈕下載', 'ok');
          if (TRA.exporter && isFn(TRA.exporter.downloadBlob)) {
            /* leave the download to the explicit link so nothing downloads twice */
          }
        })
        .catch(function (err) {
          var cancelled = (exportAbort && exportAbort.aborted) ||
            (err && (err.name === 'AbortError' || /cancel|abort|取消/i.test(err.message || '')));
          setStatus(els.exportStatus,
            cancelled ? '已取消匯出' : '匯出失敗：' + (err && err.message ? err.message : err),
            cancelled ? '' : 'error');
          els.exportProgressBar.style.width = '0%';
        })
        .then(function () {
          exportAbort = null;
          els.exportStartBtn.hidden = false;
          els.exportCancelBtn.hidden = true;
          if (wasPlaying) setPlaying(true);
        });
    });
  }

  /* ---------------- init ---------------- */
  function init() {
    fillModeSelect();
    refreshMissingBanner();
    els.missingBannerClose.addEventListener('click', function () { els.missingBanner.hidden = true; });
    els.panelToggle.addEventListener('click', function () {
      document.body.classList.toggle('panel-open');
    });
    if (els.presetTpeVie) els.presetTpeVie.addEventListener('click', function () { loadPreset('tpeVie'); });
    els.presetHk.addEventListener('click', function () { loadPreset('hk'); });
    els.presetTpeHk.addEventListener('click', function () { loadPreset('tpeHk'); });

    var restored = loadAutosave();
    if (restored && state.journey.title === '香港機場到酒店' &&
        state.journey.segments.every(function (seg) {
          return normalizeStatus(seg.dataStatus) === 'estimated';
        })) {
      restored = false; /* old untouched default preview: switch to TPE → VIE */
    }
    if (!restored) {
      /* First visit: seed the TPE → VIE preset as estimated so the map is
         alive immediately, without firing network requests. */
      var preset = PRESETS[DEFAULT_PRESET_KEY] || PRESETS.tpeVie;
      var segments = preset.segments.map(function (s) {
        var m = modeById(s.mode);
        var seg = makeSegment(Object.assign({}, s, {
          durationSec: m.defaultDurationSec, color: m.defaultColor,
          vehicleStyle: 'auto', dataStatus: 'estimated', geometry: []
        }));
        markEstimated(seg, '範例預覽 點生成動畫可取得真實路線');
        return seg;
      });
      state.journey = makeJourney(preset.title, segments);
    }
    state.journey.segments = state.journey.segments.map(function (s) { return normalizeSegment(s); });
    state.selectedId = state.journey.segments.length ? state.journey.segments[0].id : null;

    bindQuickCreate();
    bindSegmentList();
    bindEditor();
    bindMap();
    bindPlayback();
    bindGtfs();
    bindIo();
    bindExport();

    resizeCanvas();
    initRenderer();
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(function () { resizeCanvas(); }).observe(els.mapWrap);
    }
    window.addEventListener('resize', resizeCanvas);
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        if (!els.exportModal.hidden) closeExportModal();
        else if (state.editingSegmentId) exitWaypointEdit(false);
        else if (state.pickTarget) cancelPick();
      }
      var tag = (document.activeElement || {}).tagName;
      if (ev.code === 'Space' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA' && tag !== 'BUTTON') {
        ev.preventDefault();
        if (state.journey.segments.length) setPlaying(!state.playing);
      }
    });

    commit();
    requestAnimationFrame(frameLoop);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

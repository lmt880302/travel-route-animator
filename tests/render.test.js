/* Node tests for renderer / animation / export pure logic.
   Run: node --test tests/render.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const animation = require('../assets/js/animation.js');
const renderer = require('../assets/js/renderer.js');
const exporter = require('../assets/js/export.js');

function seg(overrides) {
  return Object.assign({
    id: 's1', mode: 'car',
    from: { name: '台北', lat: 25.033, lng: 121.565 },
    to: { name: '桃園', lat: 25.08, lng: 121.22 },
    color: '#60a5fa', durationSec: 10, dataStatus: 'verified',
    geometry: [
      { lat: 25.033, lng: 121.565 },
      { lat: 25.06, lng: 121.4 },
      { lat: 25.08, lng: 121.22 }
    ],
    waypoints: [], distanceM: 35000, lineName: '', stations: [], warnings: []
  }, overrides || {});
}

/* ---------- easing & math ---------- */
test('easing functions hit endpoints and stay in range', () => {
  for (const [name, fn] of Object.entries(animation.EASINGS)) {
    assert.equal(fn(0), 0, name + '(0)');
    assert.ok(Math.abs(fn(1) - 1) < 1e-9, name + '(1)');
    assert.equal(fn(-1), 0, name + ' clamps low');
    assert.equal(fn(2), 1, name + ' clamps high');
  }
  assert.ok(animation.easeInOutSine(0.25) < 0.25, 'slow start');
  assert.ok(animation.easeInOutSine(0.75) > 0.75, 'slow end');
  assert.equal(animation.smoothstep(0.5), 0.5);
});

test('lerpAngle and lerpLng take the short way around', () => {
  assert.equal(animation.lerpAngle(350, 10, 0.5), 360);
  assert.equal(animation.lerpAngle(10, 350, 0.5), 0);
  const mid = animation.lerpLng(179, -179, 0.5);
  assert.ok(Math.abs(Math.abs(mid) - 180) < 1e-9, 'midpoint on antimeridian, got ' + mid);
  assert.equal(animation.wrapLng(190), -170);
  assert.equal(animation.wrapLng(-190), 170);
});

/* ---------- timeline ---------- */
test('timeline total equals sum of durations, transitions overlap segment heads', () => {
  const journey = { segments: [seg({ id: 'a', durationSec: 10 }),
                               seg({ id: 'b', durationSec: 8 }),
                               seg({ id: 'c', durationSec: 6 })] };
  const tl = animation.createTimeline(journey, { transitionSec: 1 });
  assert.equal(tl.totalDuration, 24, 'matches TRA.segments.totalDuration');
  assert.deepEqual(tl.windows.map(w => [w.start, w.end]),
    [[0, 10], [10, 18], [18, 24]]);
  const noTransition = animation.createTimeline(journey, { transitionSec: 0 });
  assert.equal(noTransition.totalDuration, 24);
  const single = animation.createTimeline({ segments: [seg({ durationSec: 5 })] });
  assert.equal(single.totalDuration, 5);
  assert.equal(animation.createTimeline({ segments: [] }).totalDuration, 0);
});

test('stateAt boundaries: start, segment, transition, end, beyond', () => {
  const journey = { segments: [seg({ id: 'a', durationSec: 10 }),
                               seg({ id: 'b', durationSec: 10, mode: 'walking' })] };
  const tl = animation.createTimeline(journey, { transitionSec: 2 });
  assert.equal(tl.totalDuration, 20);

  const start = tl.stateAt(0);
  assert.equal(start.index, 0);
  assert.equal(start.phase, 'segment');
  assert.equal(start.progress, 0);
  assert.equal(start.vehicleDistM, 0);

  const mid = tl.stateAt(5);
  assert.equal(mid.index, 0);
  assert.ok(Math.abs(mid.rawProgress - 0.5) < 1e-9);
  assert.ok(Math.abs(mid.progress - 0.5) < 1e-9, 'sine easing symmetric at midpoint');
  assert.ok(Math.abs(mid.vehicleDistM - 17500) < 1e-6);
  assert.ok(mid.vehiclePos.lat > 25 && mid.vehiclePos.lng < 121.565);

  const trans = tl.stateAt(11);
  assert.equal(trans.phase, 'transition', 'first transitionSec of segment 2');
  assert.equal(trans.index, 1);
  assert.equal(trans.prevSegment.id, 'a');
  assert.ok(Math.abs(trans.transitionProgress - 0.5) < 1e-9);
  assert.ok(trans.progress > 0, 'vehicle already moving during transition');

  const boundary = tl.stateAt(10);
  assert.equal(boundary.index, 1, 'boundary belongs to incoming segment');
  assert.equal(boundary.localT, 0);

  const second = tl.stateAt(12.5);
  assert.equal(second.phase, 'segment');
  assert.equal(second.index, 1);
  assert.equal(second.localT, 2.5);

  const end = tl.stateAt(tl.totalDuration);
  assert.equal(end.index, 1);
  assert.equal(end.progress, 1);
  assert.equal(end.vehicleDistM, 35000);

  const beyond = tl.stateAt(9999);
  assert.equal(beyond.progress, 1);
  assert.equal(tl.stateAt(-5).progress, 0);
  assert.equal(tl.stateAt(-5).index, 0);
});

test('stateAt handles empty journey without crashing', () => {
  const st = animation.createTimeline({ segments: [] }).stateAt(3);
  assert.equal(st.segment, null);
  assert.equal(st.cameraHint.mode, 'fit');
});

test('missing durationSec and distanceM fall back gracefully', () => {
  const bare = seg({ durationSec: undefined, distanceM: undefined });
  const tl = animation.createTimeline({ segments: [bare] });
  assert.equal(tl.totalDuration, 6);
  assert.ok(tl.windows[0].distanceM > 30000 && tl.windows[0].distanceM < 40000);
});

/* ---------- camera keyframes ---------- */
test('camera hint mode per transport mode', () => {
  const mk = mode => animation.createTimeline(
    { segments: [seg({ mode, durationSec: 10 })] }).stateAt(5).cameraHint;
  assert.equal(mk('airplane').mode, 'globe');
  assert.equal(mk('plane').mode, 'globe', 'alias plane');
  assert.equal(mk('subway').mode, 'schematic');
  assert.equal(mk('metro').mode, 'schematic', 'alias metro');
  assert.equal(mk('car').mode, 'follow');
  assert.ok(mk('walking').zoom > mk('car').zoom, 'walking closer than car');
  assert.ok(mk('bicycle').zoom > mk('train').zoom, 'bicycle closer than train');
  assert.ok(mk('highspeed').zoom < mk('train').zoom, 'highspeed farther than train');
});

test('camera starts at fit view and pushes into destination', () => {
  const tl = animation.createTimeline({ segments: [seg({ durationSec: 10 })] });
  const atStart = tl.stateAt(0).cameraHint;
  const fit = animation.fitCamera(seg());
  assert.ok(Math.abs(atStart.center.lat - fit.center.lat) < 1e-9);
  assert.ok(Math.abs(atStart.zoom - fit.zoom) < 1e-9);
  const atEnd = tl.stateAt(10).cameraHint;
  assert.ok(Math.abs(atEnd.center.lat - 25.08) < 0.01, 'ends near destination');
  assert.ok(atEnd.zoom > tl.stateAt(5).cameraHint.zoom, 'final push-in');
});

test('camera interpolation wraps longitude across the antimeridian', () => {
  const flight = seg({
    mode: 'airplane', durationSec: 10,
    from: { name: '東京', lat: 35.7, lng: 179 },
    to: { name: '舊金山', lat: 37.6, lng: -179 },
    geometry: [{ lat: 35.7, lng: 179 }, { lat: 37.6, lng: -179 }]
  });
  const tl = animation.createTimeline({ segments: [flight] });
  const mid = tl.stateAt(5);
  assert.ok(Math.abs(mid.vehiclePos.lng) > 179, 'vehicle near antimeridian: ' + mid.vehiclePos.lng);
  assert.ok(Math.abs(mid.cameraHint.center.lng) > 179, 'camera near antimeridian');
  const bounds = animation.boundsOf(flight.geometry);
  assert.ok(bounds.maxLng - bounds.minLng < 5, 'small wrapped span');
  const blended = animation.blendCamera(
    { mode: 'follow', center: { lat: 0, lng: 179 }, zoom: 5 },
    { mode: 'follow', center: { lat: 0, lng: -179 }, zoom: 5 }, 0.5);
  assert.ok(Math.abs(Math.abs(blended.center.lng) - 180) < 1e-9);
});

/* ---------- export support detection ---------- */
test('detectSupport returns false gracefully in Node', () => {
  const support = exporter.detectSupport();
  assert.deepEqual(Object.keys(support).sort(),
    ['captureStream', 'ext', 'mediaRecorder', 'mime', 'mp4', 'mp4Mime',
     'supported', 'webm', 'webmMime']);
  assert.equal(support.ext, '');
  assert.equal(support.mediaRecorder, false);
  assert.equal(support.mp4, false);
  assert.equal(support.webm, false);
  assert.equal(support.captureStream, false);
  assert.equal(support.supported, false);
  assert.equal(typeof exporter.EXPORT_NOTE, 'string');
  assert.ok(exporter.EXPORT_NOTE.length > 5);
});

test('detectSupport prefers mp4 when the browser offers it', () => {
  function FakeRecorder() {}
  FakeRecorder.isTypeSupported = t => t.startsWith('video/mp4') || t.includes('vp9');
  function FakeCanvas() {}
  FakeCanvas.prototype.captureStream = function () {};
  const support = exporter.detectSupport(
    { MediaRecorder: FakeRecorder, HTMLCanvasElement: FakeCanvas });
  assert.equal(support.mp4, true);
  assert.equal(support.webm, true);
  assert.equal(support.captureStream, true);
  assert.equal(support.supported, true);
  assert.ok(support.mp4Mime.startsWith('video/mp4'));
  assert.equal(support.ext, 'mp4');

  FakeRecorder.isTypeSupported = t => t.includes('webm');
  const webmOnly = exporter.detectSupport(
    { MediaRecorder: FakeRecorder, HTMLCanvasElement: FakeCanvas });
  assert.equal(webmOnly.mp4, false);
  assert.equal(webmOnly.webm, true);
});

/* ---------- vehicle icon registry ---------- */
test('vehicle registry covers all 12 canonical modes plus aliases', () => {
  assert.equal(renderer.CANONICAL_MODES.length, 12);
  for (const mode of renderer.CANONICAL_MODES) {
    assert.equal(typeof renderer.VEHICLE_ICONS[mode], 'function', mode);
    assert.ok(renderer.FALLBACK_MODES[mode].label, mode + ' label');
    assert.ok(renderer.FALLBACK_MODES[mode].defaultColor, mode + ' colour');
  }
  for (const alias of ['plane', 'metro', 'walk', 'bike', 'gondola', 'boat']) {
    assert.equal(typeof renderer.VEHICLE_ICONS[alias], 'function', alias);
  }
  assert.equal(renderer.normalizeMode('plane'), 'airplane');
  assert.equal(renderer.normalizeMode('cable-car'), 'cablecar');
  assert.equal(renderer.modeInfo('subway').label, '地下鐵');
});

/* ---------- renderer pure helpers ---------- */
test('fallback geo: mercator round-trip and distances', () => {
  const g = renderer.localGeo;
  const p = g.project(25.033, 121.565, 12);
  const back = g.unproject(p.x, p.y, 12);
  assert.ok(Math.abs(back.lat - 25.033) < 1e-6);
  assert.ok(Math.abs(back.lng - 121.565) < 1e-6);
  const d = g.haversine({ lat: 25.033, lng: 121.565 }, { lat: 25.08, lng: 121.22 });
  assert.ok(d > 34000 && d < 36500, 'Taipei-Taoyuan ~35km, got ' + d);
  const mid = g.interpolateAlongPath(
    [{ lat: 0, lng: 179 }, { lat: 0, lng: -179 }], g.haversine({ lat: 0, lng: 179 }, { lat: 0, lng: -179 }) / 2);
  assert.ok(Math.abs(Math.abs(mid.lng) - 180) < 0.01, 'crosses antimeridian');
  assert.ok(Math.abs(mid.bearing - 90) < 1, 'heading east');
});

test('great circle points bow toward the pole', () => {
  const pts = renderer.localGeo.greatCirclePoints(
    { lat: 35.7, lng: 139.7 }, { lat: 37.6, lng: -122.4 }, 64);
  assert.equal(pts.length, 65);
  const maxLat = Math.max(...pts.map(p => p.lat));
  assert.ok(maxLat > 45, 'Tokyo-SF great circle goes far north, max ' + maxLat);
});

test('orthographic projection hides the far hemisphere', () => {
  const near = renderer.orthoProject(25, 121, 25, 121);
  assert.equal(near.visible, true);
  assert.ok(Math.abs(near.x) < 1e-9 && Math.abs(near.y) < 1e-9);
  const far = renderer.orthoProject(-25, -59, 25, 121);
  assert.equal(far.visible, false);
});

test('schematic straightening quantises angles to 45 degrees', () => {
  const pts = [{ x: 0, y: 0 }, { x: 100, y: 12 }, { x: 190, y: 80 }, { x: 300, y: 84 }];
  const out = renderer.straightenSchematic(pts);
  assert.equal(out.length, pts.length);
  for (let i = 1; i < out.length; i++) {
    const ang = Math.atan2(out[i].y - out[i - 1].y, out[i].x - out[i - 1].x);
    const steps = ang / (Math.PI / 4);
    assert.ok(Math.abs(steps - Math.round(steps)) < 1e-9, 'angle multiple of 45°');
  }
});

test('land map is a 72x36 grid', () => {
  assert.equal(renderer.LAND_MAP.length, 36);
  for (const row of renderer.LAND_MAP) assert.ok(row.length <= 72);
  const landCells = renderer.LAND_MAP.join('').split('').filter(c => c === '#').length;
  assert.ok(landCells > 400 && landCells < 1400, 'plausible land coverage: ' + landCells);
});

/* ---------- renderer smoke test with a stub canvas ---------- */
function makeCtx() {
  const gradient = { addColorStop() {} };
  const target = {
    canvas: null,
    measureText: t => ({ width: String(t).length * 10 }),
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient
  };
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop];
      return function () {};
    },
    set(obj, prop, value) { obj[prop] = value; return true; }
  });
}
function makeCanvas() {
  const ctx = makeCtx();
  return {
    width: 0, height: 0, style: {},
    getContext: () => ctx
  };
}

test('renderer draws every mode without a DOM', () => {
  const canvas = makeCanvas();
  const r = renderer.createRenderer(canvas, { width: 1280, height: 720, dpr: 2 });
  assert.equal(canvas.width, 2560, 'DPR applied');
  assert.deepEqual(r.getSize(), { width: 1280, height: 720, dpr: 2 });

  for (const mode of renderer.CANONICAL_MODES) {
    const journey = { segments: [seg({
      mode, durationSec: 10,
      lineName: mode === 'subway' ? '板南線' : '',
      stations: mode === 'subway'
        ? [{ name: '台北車站', lat: 25.047, lng: 121.517 },
           { name: '西門', lat: 25.042, lng: 121.508 }]
        : []
    })] };
    r.setCamera(25.05, 121.4, 12);
    for (const t of [0.4, 5, 9.8]) {
      r.render({ journey, timeSec: t, playing: true,
                 schematicSubway: true, showLabels: true });
    }
  }
  /* schematic forced on a non-subway segment, and globe disabled */
  r.render({ journey: { segments: [seg({ mode: 'train' })] }, timeSec: 5,
             schematicSubway: true, forceSchematic: true });
  r.render({ journey: { segments: [seg({ mode: 'airplane' })] }, timeSec: 5, globe: false });
  /* empty journey + editing handles */
  r.render({ journey: { segments: [] }, timeSec: 0 });
  const editing = seg({ waypoints: [{ lat: 25.06, lng: 121.4 }] });
  r.render({ journey: { segments: [editing] }, timeSec: 5,
             editingSegmentId: editing.id });
});

test('camera easing converges and hit testing finds handles', () => {
  const r = renderer.createRenderer(makeCanvas(), { width: 1000, height: 600, dpr: 1 });
  r.setCamera(25.033, 121.565, 12);
  r.flyTo(25.08, 121.22, 14);
  for (let i = 0; i < 240; i++) r.update(1 / 60);
  assert.ok(Math.abs(r.camera.centerLat - 25.08) < 0.001);
  assert.ok(Math.abs(r.camera.zoom - 14) < 0.01);

  const centre = r.latLngToScreen(r.camera.centerLat, r.camera.centerLng);
  assert.ok(Math.abs(centre.x - 500) < 1e-6 && Math.abs(centre.y - 300) < 1e-6);
  const back = r.screenToLatLng(centre.x, centre.y);
  assert.ok(Math.abs(back.lat - r.camera.centerLat) < 1e-6);

  const segment = seg({ waypoints: [{ lat: 25.06, lng: 121.4 }] });
  const wp = r.latLngToScreen(25.06, 121.4);
  const hit = r.nearestWaypointHandle(wp.x + 3, wp.y - 2, segment);
  assert.equal(hit.type, 'waypoint');
  assert.equal(hit.index, 0);
  assert.equal(r.nearestWaypointHandle(0, 0, segment, 5), null);
  const from = r.latLngToScreen(segment.from.lat, segment.from.lng);
  assert.equal(r.nearestWaypointHandle(from.x, from.y, segment).type, 'from');
});

test('renderer geo adapter accepts point-form TRA.geo signatures', () => {
  globalThis.TRA = globalThis.TRA || {};
  globalThis.TRA.geo = {
    project: (p, zoom) => renderer.localGeo.project(p.lat, p.lng, zoom),
    unproject: (px, zoom) => renderer.localGeo.unproject(px.x, px.y, zoom),
    boundsOf: () => null
  };
  try {
    const g = renderer.geo();
    const p = g.project(25.033, 121.565, 12);
    const back = g.unproject(p.x, p.y, 12);
    assert.ok(Math.abs(back.lat - 25.033) < 1e-6);
    assert.ok(g.boundsOf([{ lat: 1, lng: 2 }]).minLat === 1, 'null bounds replaced');
  } finally {
    delete globalThis.TRA.geo;
  }
});

test('latLngToScreen and screenToLatLng accept object arguments', () => {
  const r = renderer.createRenderer(makeCanvas(), { width: 800, height: 600, dpr: 1 });
  r.setCamera(25.033, 121.565, 12);
  const a = r.latLngToScreen({ lat: 25.033, lng: 121.565 });
  assert.ok(Math.abs(a.x - 400) < 1e-6 && Math.abs(a.y - 300) < 1e-6);
  const b = r.screenToLatLng({ x: 400, y: 300 });
  assert.ok(Math.abs(b.lat - 25.033) < 1e-6);
});

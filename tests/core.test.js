/* Core tests: node tests/core.test.js */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const geo = require('../assets/js/geo.js');
const segments = require('../assets/js/segments.js');
const gtfs = require('../assets/js/gtfs.js');
const routing = require('../assets/js/routing.js');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}
function approx(actual, expected, tol, msg) {
  assert.ok(Math.abs(actual - expected) <= tol,
    (msg || '') + ' expected ~' + expected + ' ±' + tol + ', got ' + actual);
}

const TAIPEI101 = { lat: 25.0339, lng: 121.5645 };
const TAOYUAN = { lat: 25.0797, lng: 121.2342 };

async function main() {
  console.log('geo');
  check('mercator round-trip', () => {
    [0, 3, 10, 15].forEach(z => {
      const px = geo.project(TAIPEI101, z);
      const back = geo.unproject(px, z);
      approx(back.lat, TAIPEI101.lat, 1e-9, 'lat z' + z);
      approx(back.lng, TAIPEI101.lng, 1e-9, 'lng z' + z);
    });
    const origin = geo.project({ lat: 0, lng: 0 }, 0);
    approx(origin.x, 128, 1e-9); approx(origin.y, 128, 1e-9);
  });

  check('haversine Taipei101 -> Taoyuan Airport ~33.7km', () => {
    const d = geo.haversine(TAIPEI101, TAOYUAN);
    assert.ok(d > 30000 && d < 38000, 'distance ' + d);
    approx(geo.haversine(TAIPEI101, TAIPEI101), 0, 1e-6);
    approx(geo.haversine(TAIPEI101, TAOYUAN), geo.haversine(TAOYUAN, TAIPEI101), 1e-6);
  });

  check('bearing cardinal directions', () => {
    approx(geo.bearing({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }), 0, 1e-6);
    approx(geo.bearing({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }), 90, 1e-6);
    approx(geo.bearing({ lat: 0, lng: 0 }, { lat: -1, lng: 0 }), 180, 1e-6);
    const b = geo.bearing(TAIPEI101, TAOYUAN); // west-northwest
    assert.ok(b > 260 && b < 300, 'bearing ' + b);
  });

  check('great-circle endpoints, count, midpoint', () => {
    const pts = geo.greatCirclePoints(TAIPEI101, { lat: 35.6762, lng: 139.6503 }, 20);
    assert.strictEqual(pts.length, 21);
    assert.deepStrictEqual(pts[0], TAIPEI101);
    approx(pts[20].lat, 35.6762, 1e-9); approx(pts[20].lng, 139.6503, 1e-9);
    // equator midpoint
    const eq = geo.greatCirclePoints({ lat: 0, lng: 0 }, { lat: 0, lng: 90 }, 2);
    approx(eq[1].lat, 0, 1e-9); approx(eq[1].lng, 45, 1e-9);
    // midpoint equidistant from both ends
    const mid = pts[10];
    approx(geo.haversine(TAIPEI101, mid), geo.haversine(mid, pts[20]), 1000);
  });

  check('pathLength + interpolateAlongPath', () => {
    const pathPts = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }];
    const total = geo.pathLength(pathPts);
    approx(total, 2 * 111195, 500);
    const start = geo.interpolateAlongPath(pathPts, 0);
    approx(start.lat, 0, 1e-9); approx(start.lng, 0, 1e-9); approx(start.bearing, 90, 1e-6);
    const mid = geo.interpolateAlongPath(pathPts, total / 2);
    approx(mid.lat, 0, 1e-6); approx(mid.lng, 1, 1e-6);
    const end = geo.interpolateAlongPath(pathPts, total + 99999); // clamped
    approx(end.lat, 1, 1e-9); approx(end.lng, 1, 1e-9); approx(end.bearing, 0, 1e-6);
    assert.strictEqual(geo.interpolateAlongPath([], 10), null);
  });

  check('simplifyPath removes collinear points, keeps deviation', () => {
    const line = [];
    for (let i = 0; i <= 10; i++) line.push({ lat: 25 + i * 0.001, lng: 121.5 });
    assert.strictEqual(geo.simplifyPath(line, 10).length, 2);
    const bump = line.map(p => ({ ...p }));
    bump[5] = { lat: bump[5].lat, lng: 121.51 }; // ~1km east
    const simplified = geo.simplifyPath(bump, 10);
    assert.ok(simplified.length >= 3 && simplified.length < bump.length);
    assert.ok(simplified.some(p => p.lng === 121.51));
  });

  check('nearestPointOnPath + slicePathBetween', () => {
    const pathPts = [
      { lat: 22.2819, lng: 114.1588 }, { lat: 22.2796, lng: 114.1647 },
      { lat: 22.2770, lng: 114.1733 }, { lat: 22.2800, lng: 114.1850 }
    ];
    const near = geo.nearestPointOnPath(pathPts, { lat: 22.2772, lng: 114.1730 });
    assert.ok(near.distanceM < 100, 'snap ' + near.distanceM);
    const sliced = geo.slicePathBetween(pathPts, pathPts[0], pathPts[2]);
    assert.ok(sliced.length >= 3);
    approx(sliced[0].lat, pathPts[0].lat, 1e-9);
    approx(sliced[sliced.length - 1].lng, pathPts[2].lng, 1e-9);
    // reversed direction runs b -> a
    const rev = geo.slicePathBetween(pathPts, pathPts[2], pathPts[0]);
    approx(rev[0].lng, pathPts[2].lng, 1e-9);
    approx(rev[rev.length - 1].lng, pathPts[0].lng, 1e-9);
    assert.ok(geo.pathLength(sliced) < geo.pathLength(pathPts));
  });

  check('boundsOf + fitZoom', () => {
    const b = geo.boundsOf([TAIPEI101, TAOYUAN]);
    approx(b.minLng, TAOYUAN.lng, 1e-9); approx(b.maxLat, TAOYUAN.lat, 1e-9);
    const z = geo.fitZoom(b, 800, 600, 40);
    assert.ok(z >= 8 && z <= 13, 'zoom ' + z);
    // wider viewport / smaller bounds -> higher zoom
    assert.ok(geo.fitZoom(b, 1600, 1200, 40) >= z);
    assert.strictEqual(geo.boundsOf([]), null);
  });

  console.log('segments');
  check('MODES has 12 modes with zhTW labels', () => {
    assert.strictEqual(Object.keys(segments.MODES).length, 12);
    assert.strictEqual(segments.MODE_LIST.length, 12);
    const expected = {
      airplane: '飛機', subway: '地鐵', train: '火車', highspeed: '高鐵',
      ferry: '渡輪', tram: '路面電車', bus: '巴士', car: '汽車',
      taxi: '計程車', walking: '步行', bicycle: '自行車', cablecar: '纜車'
    };
    Object.keys(expected).forEach(id => {
      const m = segments.MODES[id];
      assert.ok(m, id);
      assert.strictEqual(m.zhTW, expected[id], id);
      assert.ok(m.en && m.defaultColor && m.defaultDurationSec > 0, id);
      assert.ok(['fly', 'rail', 'sail', 'drive', 'walk', 'ride'].includes(m.vehicleStyle), id);
      assert.ok(['greatcircle', 'osrm-car', 'osrm-foot', 'osrm-bike', 'overpass']
        .includes(m.routingKind), id);
    });
    assert.strictEqual(segments.MODES.subway.overpassRoute, 'subway');
    assert.strictEqual(segments.MODES.cablecar.overpassRoute, 'aerialway');
  });

  check('createSegment defaults + estimated geometry', () => {
    const s = segments.createSegment({
      mode: 'subway',
      from: { name: 'Central', lat: 22.2819, lng: 114.1588 },
      to: { name: 'Causeway Bay', lat: 22.28, lng: 114.185 }
    });
    assert.ok(s.id);
    assert.strictEqual(s.dataStatus, 'estimated');
    assert.strictEqual(s.color, segments.MODES.subway.defaultColor);
    assert.ok(s.geometry.length >= 2 && s.distanceM > 2000);
    assert.deepStrictEqual(s.warnings, []);
    // unknown mode falls back to car; verified without geometry downgrades
    const bad = segments.createSegment({ mode: 'rocket', dataStatus: 'verified',
      from: { lat: 0, lng: 0 }, to: { lat: 0, lng: 1 } });
    assert.strictEqual(bad.mode, 'car');
    assert.strictEqual(bad.dataStatus, 'estimated');
  });

  check('journey CRUD / reorder / duplicate', () => {
    const j = segments.createJourney({ title: 'HK' });
    const a = segments.addSegment(j, { mode: 'airplane',
      from: { name: 'TPE', ...TAOYUAN }, to: { name: 'HKG', lat: 22.308, lng: 113.9185 } });
    const b = segments.addSegment(j, { mode: 'subway',
      from: { lat: 22.2819, lng: 114.1588 }, to: { lat: 22.28, lng: 114.185 } });
    const c = segments.addSegment(j, { mode: 'walking',
      from: { lat: 22.28, lng: 114.185 }, to: { lat: 22.281, lng: 114.186 } });
    assert.strictEqual(j.segments.length, 3);
    assert.strictEqual(segments.moveSegment(j, c.id, -1), true);
    assert.deepStrictEqual(j.segments.map(s => s.id), [a.id, c.id, b.id]);
    assert.strictEqual(segments.moveSegment(j, a.id, -1), false); // at start
    const dup = segments.duplicateSegment(j, b.id);
    assert.ok(dup && dup.id !== b.id && dup.mode === 'subway');
    assert.strictEqual(j.segments.length, 4);
    assert.strictEqual(j.segments[3].id, dup.id);
    const removed = segments.removeSegment(j, dup.id);
    assert.strictEqual(removed.id, dup.id);
    assert.strictEqual(segments.removeSegment(j, 'nope'), null);
    assert.strictEqual(j.segments.length, 3);
  });

  check('totalDuration + segmentAtTime boundaries', () => {
    const j = segments.createJourney();
    segments.addSegment(j, { mode: 'car', durationSec: 5,
      from: { lat: 0, lng: 0 }, to: { lat: 0, lng: 1 } });
    segments.addSegment(j, { mode: 'walking', durationSec: 3,
      from: { lat: 0, lng: 1 }, to: { lat: 1, lng: 1 } });
    assert.strictEqual(segments.totalDuration(j), 8);
    let at = segments.segmentAtTime(j, 0);
    assert.strictEqual(at.index, 0); approx(at.localT, 0, 1e-9); approx(at.progress, 0, 1e-9);
    at = segments.segmentAtTime(j, 2.5);
    assert.strictEqual(at.index, 0); approx(at.progress, 0.5, 1e-9);
    at = segments.segmentAtTime(j, 5); // boundary -> second segment
    assert.strictEqual(at.index, 1); approx(at.localT, 0, 1e-9);
    at = segments.segmentAtTime(j, 8);
    assert.strictEqual(at.index, 1); approx(at.progress, 1, 1e-9);
    at = segments.segmentAtTime(j, 999); // clamped
    assert.strictEqual(at.index, 1); approx(at.progress, 1, 1e-9);
    at = segments.segmentAtTime(j, -5);
    assert.strictEqual(at.index, 0); approx(at.progress, 0, 1e-9);
    assert.strictEqual(segments.segmentAtTime(segments.createJourney(), 0), null);
  });

  check('serialize / deserialize round-trip + validation', () => {
    const j = segments.createJourney({ title: '測試旅程' });
    segments.addSegment(j, { mode: 'highspeed', lineName: 'THSR', dataStatus: 'verified',
      from: { name: '台北', lat: 25.0478, lng: 121.517 }, to: { name: '台中', lat: 24.1119, lng: 120.6156 },
      geometry: [{ lat: 25.0478, lng: 121.517 }, { lat: 24.6, lng: 121.0 }, { lat: 24.1119, lng: 120.6156 }],
      stations: [{ name: '台北', lat: 25.0478, lng: 121.517 }], warnings: [] });
    const json = segments.serialize(j);
    const restored = segments.deserialize(json);
    assert.strictEqual(restored.title, '測試旅程');
    assert.strictEqual(restored.segments.length, 1);
    assert.strictEqual(restored.segments[0].id, j.segments[0].id);
    assert.strictEqual(restored.segments[0].dataStatus, 'verified');
    assert.strictEqual(restored.segments[0].geometry.length, 3);
    assert.strictEqual(restored.segments[0].stations[0].name, '台北');
    assert.throws(() => segments.deserialize('not json'), /格式錯誤/);
    assert.throws(() => segments.deserialize('{"segments":[{"mode":"rocket"}]}'), /模式不支援/);
    assert.throws(() => segments.deserialize({ segments: [{ mode: 'car',
      from: { lat: 999, lng: 0 } }] }), /座標無效/);
    assert.throws(() => segments.deserialize({}), /segments/);
  });

  check('accuracy: status labels + estimated -> manual transition', () => {
    assert.strictEqual(segments.statusLabel('verified'), '已驗證路線');
    assert.strictEqual(segments.statusLabel('estimated'), '估計路線');
    assert.strictEqual(segments.statusLabel('manual'), '手動調整');
    const s = segments.createSegment({ mode: 'ferry',
      from: { lat: 22.293, lng: 114.169 }, to: { lat: 22.247, lng: 114.175 } });
    assert.strictEqual(segments.isVerified(s), false);
    const straightLen = s.distanceM;
    segments.applyManualWaypoints(s, [{ lat: 22.27, lng: 114.14 }]);
    assert.strictEqual(s.dataStatus, 'manual');
    assert.strictEqual(segments.isVerified(s), false);
    assert.strictEqual(s.waypoints.length, 1);
    assert.ok(s.geometry.length > 10);
    approx(s.geometry[0].lat, 22.293, 1e-9);
    approx(s.geometry[s.geometry.length - 1].lat, 22.247, 1e-9);
    assert.ok(s.distanceM > straightLen, 'detour longer than straight');
    // geometry passes near the waypoint
    const near = geo.nearestPointOnPath(s.geometry, { lat: 22.27, lng: 114.14 });
    assert.ok(near.distanceM < 200, 'waypoint snap ' + near.distanceM);
  });

  console.log('gtfs');
  const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
  check('parseCSV quotes/commas/CRLF', () => {
    const rows = gtfs.parseCSV('a,b\r\n"hello, world","say ""hi"""\r\n1,2\r\n');
    assert.strictEqual(rows.length, 2);
    assert.strictEqual(rows[0].a, 'hello, world');
    assert.strictEqual(rows[0].b, 'say "hi"');
    assert.deepStrictEqual(gtfs.parseCSV(''), []);
  });

  check('GTFS fixture parsing + shape lookup + nearest stops', () => {
    const feed = gtfs.parseGTFS({
      stops: fixture('gtfs-stops.txt'),
      shapes: fixture('gtfs-shapes.txt'),
      routes: fixture('gtfs-routes.txt'),
      trips: fixture('gtfs-trips.txt')
    });
    assert.strictEqual(Object.keys(feed.stopsById).length, 4);
    assert.strictEqual(feed.stopsById.CEN.name, 'Central, Hong Kong');
    assert.strictEqual(feed.routesById.ISL.color, '#007DC5');
    assert.strictEqual(feed.shapesById.ISL_SHAPE.length, 7);
    approx(feed.shapesById.ISL_SHAPE[0].lat, 22.2819, 1e-9);
    // lookup by short name, route id, and long name
    ['Island Line', 'ISL', 'island line'].forEach(key => {
      const shape = gtfs.findShapeForRoute(feed, key);
      assert.ok(shape && shape.length === 7, key);
    });
    assert.strictEqual(gtfs.findShapeForRoute(feed, 'No Such Line'), null);
    const near = gtfs.nearestStops(feed, { lat: 22.2796, lng: 114.1647 }, 1500);
    assert.ok(near.length >= 2);
    assert.strictEqual(near[0].id, 'ADM');
    assert.ok(near[0].distanceM < 10);
    assert.ok(near.every((s, i) => i === 0 || s.distanceM >= near[i - 1].distanceM));
  });

  console.log('routing builders');
  check('_osrmUrl profiles + waypoints + fallback', () => {
    const a = { lat: 25.0339, lng: 121.5645 }, b = { lat: 25.0478, lng: 121.517 };
    assert.ok(routing._osrmUrl('car', a, b).startsWith(
      'https://routing.openstreetmap.de/routed-car/route/v1/driving/121.5645,25.0339;121.517,25.0478'));
    assert.ok(routing._osrmUrl('foot', a, b).includes('routed-foot/route/v1/foot/'));
    assert.ok(routing._osrmUrl('bike', a, b).includes('routed-bike/route/v1/bike/'));
    assert.ok(routing._osrmUrl('car', a, b, [{ lat: 25.04, lng: 121.54 }])
      .includes('121.5645,25.0339;121.54,25.04;121.517,25.0478'));
    assert.ok(routing._osrmUrl('car', a, b, [], true)
      .startsWith('https://router.project-osrm.org/route/v1/driving/'));
    assert.ok(routing._osrmUrl('car', a, b).includes('geometries=geojson'));
  });

  check('_buildOverpassQuery per mode', () => {
    const a = { lat: 22.2819, lng: 114.1588 }, b = { lat: 22.28, lng: 114.185 };
    assert.ok(routing._buildOverpassQuery('subway', a, b).includes('"route"="subway"'));
    assert.ok(routing._buildOverpassQuery('train', a, b).includes('"route"="train"'));
    const hs = routing._buildOverpassQuery('highspeed', a, b);
    assert.ok(hs.includes('"railway"="high_speed"') && hs.includes('"route"="railway"'));
    assert.ok(routing._buildOverpassQuery('tram', a, b).includes('"route"="tram"'));
    assert.ok(routing._buildOverpassQuery('ferry', a, b).includes('"route"="ferry"'));
    assert.ok(routing._buildOverpassQuery('bus', a, b).includes('"route"="bus"'));
    const cc = routing._buildOverpassQuery('cablecar', a, b);
    assert.ok(cc.includes('"route"="aerialway"') && cc.includes('cable_car|gondola'));
    assert.ok(routing._buildOverpassQuery('subway', a, b).includes('out geom;'));
    // bbox contains both endpoints
    const bb = routing._bboxFor(a, b);
    assert.ok(bb.south < a.lat && bb.north > a.lat && bb.west < a.lng && bb.east > b.lng);
  });

  check('_assembleWays chains reversed/shuffled ways', () => {
    const p = [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]]
      .map(([lat, lng]) => ({ lat: 22 + lat * 0.01, lng: 114 + lng * 0.01 }));
    const ways = [
      [p[2], p[3]],               // middle
      [p[4], p[3]],               // reversed tail
      [p[0], p[1], p[2]]          // head
    ];
    const chains = routing._assembleWays(ways);
    assert.strictEqual(chains.length, 1);
    assert.strictEqual(chains[0].length, 5);
    approx(chains[0][0].lng, p[0].lng, 1e-9);
    approx(chains[0][4].lng, p[4].lng, 1e-9);
  });

  check('_parseOverpass relation with stops', () => {
    const data = { elements: [
      { type: 'node', id: 11, lat: 22.2819, lon: 114.1588, tags: { name: 'Central' } },
      { type: 'node', id: 12, lat: 22.28, lon: 114.185, tags: { name: 'Causeway Bay' } },
      { type: 'relation', id: 99,
        tags: { name: 'Island Line', ref: 'ISL', colour: '#007DC5', route: 'subway' },
        members: [
          { type: 'node', ref: 11, role: 'stop', lat: 22.2819, lon: 114.1588 },
          { type: 'way', ref: 1, role: '', geometry: [
            { lat: 22.2819, lon: 114.1588 }, { lat: 22.2796, lon: 114.1647 }] },
          { type: 'way', ref: 2, role: '', geometry: [
            { lat: 22.2796, lon: 114.1647 }, { lat: 22.28, lon: 114.185 }] },
          { type: 'node', ref: 12, role: 'stop', lat: 22.28, lon: 114.185 }
        ] }
    ] };
    const cands = routing._parseOverpass(data,
      { lat: 22.2819, lng: 114.1588 }, { lat: 22.28, lng: 114.185 }, 'subway');
    assert.strictEqual(cands.length, 1);
    assert.strictEqual(cands[0].lineName, 'Island Line');
    assert.strictEqual(cands[0].geometry.length, 3);
    assert.deepStrictEqual(cands[0].stationsRaw.map(s => s.name),
      ['Central', 'Causeway Bay']);
  });

  console.log('routing dispatcher (offline paths)');
  // airplane: pure great-circle, no network
  const flight = segments.createSegment({ mode: 'airplane',
    from: { name: 'TPE', ...TAOYUAN }, to: { name: 'HKG', lat: 22.308, lng: 113.9185 } });
  const flightResult = await routing.routeSegment(flight);
  check('routeSegment airplane = verified great-circle', () => {
    assert.strictEqual(flightResult.ok, true);
    assert.strictEqual(flightResult.dataStatus, 'verified');
    assert.strictEqual(flightResult.source, 'great-circle');
    assert.ok(flightResult.geometry.length > 10);
    assert.ok(flightResult.distanceM > 700000 && flightResult.distanceM < 900000);
    assert.deepStrictEqual(flightResult.warnings, []);
  });

  // transit endpoints >150km: fails fast without network, never verified
  const far = await routing.overpassRoute('subway', TAIPEI101, { lat: 22.28, lng: 114.185 });
  check('overpassRoute rejects >150km transit', () => {
    assert.strictEqual(far.ok, false);
    assert.strictEqual(far.error, '距離過遠');
  });

  const missing = await routing.routeSegment({ mode: 'car' });
  check('routeSegment missing endpoints never throws', () => {
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.dataStatus, 'estimated');
    assert.ok(missing.warnings.length > 0);
  });

  console.log('\nPASS ' + passed + ' tests');
}

main().catch(err => {
  console.error('FAIL:', err && err.stack || err);
  process.exit(1);
});

/* TRA.gtfs — minimal GTFS static feed parsing (stops/shapes/routes/trips).
   Vanilla JS, browser (window.TRA.gtfs) + Node (module.exports). */
(function (global) {
  'use strict';
  var TRA = global.TRA = global.TRA || {};
  var geo = TRA.geo || null;
  if (!geo && typeof require !== 'undefined') {
    try { geo = require('./geo.js'); } catch (e) { geo = null; }
  }

  /* ---------------- CSV ---------------- */
  // Robust CSV: quoted fields, embedded commas/newlines, "" escapes, CRLF, BOM.
  // Returns array of row objects keyed by header names (trimmed).
  function parseCSV(text) {
    if (typeof text !== 'string' || text.trim() === '') return [];
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var rows = [], row = [], field = '', inQuotes = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += c;
      } else if (c === '"') {
        inQuotes = true;
      } else if (c === ',') {
        row.push(field); field = '';
      } else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        rows.push(row); row = [];
      } else field += c;
    }
    if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
    rows = rows.filter(function (r) {
      return r.length > 1 || (r[0] != null && String(r[0]).trim() !== '');
    });
    if (rows.length === 0) return [];
    var headers = rows[0].map(function (h) { return String(h).trim(); });
    return rows.slice(1).map(function (r) {
      var obj = {};
      headers.forEach(function (h, idx) {
        obj[h] = (r[idx] != null ? String(r[idx]).trim() : '');
      });
      return obj;
    });
  }

  function num(v) {
    var n = parseFloat(v);
    return isFinite(n) ? n : NaN;
  }

  /* ---------------- Parse feed ---------------- */
  // input: {stops, shapes, routes, trips} raw CSV texts (any may be missing)
  function parseGTFS(input) {
    input = input || {};
    var stopsById = {}, shapesById = {}, routesById = {}, tripsById = {};

    parseCSV(input.stops || '').forEach(function (r) {
      if (!r.stop_id) return;
      stopsById[r.stop_id] = {
        id: r.stop_id,
        name: r.stop_name || '',
        lat: num(r.stop_lat),
        lng: num(r.stop_lon),
        raw: r
      };
    });

    var shapePts = {};
    parseCSV(input.shapes || '').forEach(function (r) {
      if (!r.shape_id) return;
      var lat = num(r.shape_pt_lat), lng = num(r.shape_pt_lon);
      if (!isFinite(lat) || !isFinite(lng)) return;
      (shapePts[r.shape_id] = shapePts[r.shape_id] || []).push({
        lat: lat, lng: lng,
        seq: num(r.shape_pt_sequence),
        dist: num(r.shape_dist_traveled)
      });
    });
    Object.keys(shapePts).forEach(function (id) {
      var pts = shapePts[id].sort(function (a, b) {
        var sa = isFinite(a.seq) ? a.seq : 0, sb = isFinite(b.seq) ? b.seq : 0;
        return sa - sb;
      });
      shapesById[id] = pts.map(function (p) { return { lat: p.lat, lng: p.lng }; });
    });

    parseCSV(input.routes || '').forEach(function (r) {
      if (!r.route_id) return;
      routesById[r.route_id] = {
        id: r.route_id,
        shortName: r.route_short_name || '',
        longName: r.route_long_name || '',
        type: r.route_type || '',
        color: r.route_color ? ('#' + String(r.route_color).replace(/^#/, '')) : '',
        raw: r
      };
    });

    parseCSV(input.trips || '').forEach(function (r) {
      if (!r.trip_id) return;
      tripsById[r.trip_id] = {
        id: r.trip_id,
        routeId: r.route_id || '',
        serviceId: r.service_id || '',
        shapeId: r.shape_id || '',
        headsign: r.trip_headsign || '',
        directionId: r.direction_id || '',
        raw: r
      };
    });

    return {
      stopsById: stopsById,
      shapesById: shapesById,
      routesById: routesById,
      tripsById: tripsById
    };
  }

  /* ---------------- Lookups ---------------- */
  // Accepts route_id, route_short_name, or route_long_name (case-insensitive).
  // Returns geometry points [{lat,lng}] of the longest shape for that route,
  // or null if route/shape not found.
  function findShapeForRoute(gtfs, routeShortNameOrId) {
    if (!gtfs || routeShortNameOrId == null) return null;
    var key = String(routeShortNameOrId);
    var route = gtfs.routesById[key] || null;
    if (!route) {
      var lower = key.toLowerCase();
      var ids = Object.keys(gtfs.routesById);
      for (var i = 0; i < ids.length; i++) {
        var r = gtfs.routesById[ids[i]];
        if (r.shortName.toLowerCase() === lower || r.longName.toLowerCase() === lower) {
          route = r; break;
        }
      }
    }
    if (!route) return null;
    var best = null;
    Object.keys(gtfs.tripsById).forEach(function (tid) {
      var trip = gtfs.tripsById[tid];
      if (trip.routeId !== route.id || !trip.shapeId) return;
      var shape = gtfs.shapesById[trip.shapeId];
      if (shape && shape.length >= 2 && (!best || shape.length > best.length)) {
        best = shape;
      }
    });
    return best ? best.map(function (p) { return { lat: p.lat, lng: p.lng }; }) : null;
  }

  function hav(a, b) {
    if (geo) return geo.haversine(a, b);
    var R = 6371000, r = Math.PI / 180;
    var dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r;
    var s = Math.sin(dLa / 2) * Math.sin(dLa / 2) +
      Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) * Math.sin(dLo / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  // Stops within radiusM of point, nearest first, each with distanceM.
  function nearestStops(gtfs, point, radiusM) {
    if (!gtfs || !point) return [];
    var radius = (typeof radiusM === 'number' && radiusM > 0) ? radiusM : 1000;
    var out = [];
    Object.keys(gtfs.stopsById).forEach(function (id) {
      var s = gtfs.stopsById[id];
      if (!isFinite(s.lat) || !isFinite(s.lng)) return;
      var d = hav(point, s);
      if (d <= radius) {
        out.push({ id: s.id, name: s.name, lat: s.lat, lng: s.lng, distanceM: d });
      }
    });
    out.sort(function (a, b) { return a.distanceM - b.distanceM; });
    return out;
  }

  /* ---------------- Browser file loading ---------------- */
  var WANTED = ['stops.txt', 'shapes.txt', 'routes.txt', 'trips.txt'];

  function readFileText(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(reader.error || new Error('讀取檔案失敗')); };
      reader.readAsText(file);
    });
  }

  // Best-effort minimal ZIP reader: stored (0) + deflate (8) via
  // DecompressionStream('deflate-raw'). Returns {filename: text}.
  function unzipTexts(arrayBuffer) {
    var view = new DataView(arrayBuffer);
    var bytes = new Uint8Array(arrayBuffer);
    // Find End Of Central Directory (scan backwards for signature 0x06054b50)
    var eocd = -1;
    for (var i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65536; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd === -1) return Promise.reject(new Error('不是有效的 ZIP 檔案'));
    var count = view.getUint16(eocd + 10, true);
    var cdOffset = view.getUint32(eocd + 16, true);
    var entries = [];
    var p = cdOffset;
    var decoder = new TextDecoder('utf-8');
    for (var n = 0; n < count; n++) {
      if (view.getUint32(p, true) !== 0x02014b50) break;
      var method = view.getUint16(p + 10, true);
      var compSize = view.getUint32(p + 20, true);
      var nameLen = view.getUint16(p + 28, true);
      var extraLen = view.getUint16(p + 30, true);
      var commentLen = view.getUint16(p + 32, true);
      var localOffset = view.getUint32(p + 42, true);
      var name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
      entries.push({ name: name, method: method, compSize: compSize, localOffset: localOffset });
      p += 46 + nameLen + extraLen + commentLen;
    }
    var wanted = entries.filter(function (e) {
      var base = e.name.split('/').pop().toLowerCase();
      return WANTED.indexOf(base) >= 0;
    });
    if (wanted.length === 0) {
      return Promise.reject(new Error('ZIP 內找不到 GTFS 檔案（stops.txt / shapes.txt / routes.txt / trips.txt）'));
    }
    var out = {};
    var chain = Promise.resolve();
    wanted.forEach(function (e) {
      chain = chain.then(function () {
        var lp = e.localOffset;
        if (view.getUint32(lp, true) !== 0x04034b50) throw new Error('ZIP 本地檔頭損壞：' + e.name);
        var lNameLen = view.getUint16(lp + 26, true);
        var lExtraLen = view.getUint16(lp + 28, true);
        var dataStart = lp + 30 + lNameLen + lExtraLen;
        var comp = bytes.subarray(dataStart, dataStart + e.compSize);
        var base = e.name.split('/').pop().toLowerCase();
        if (e.method === 0) {
          out[base] = decoder.decode(comp);
          return null;
        }
        if (e.method === 8) {
          if (typeof DecompressionStream === 'undefined') {
            throw new Error('此瀏覽器不支援 ZIP 解壓，請先解壓後上傳 stops.txt、shapes.txt、routes.txt、trips.txt');
          }
          var stream = new Blob([comp]).stream()
            .pipeThrough(new DecompressionStream('deflate-raw'));
          return new Response(stream).text().then(function (text) { out[base] = text; });
        }
        throw new Error('不支援的 ZIP 壓縮方式（method ' + e.method + '），請先解壓後上傳 .txt 檔案');
      });
    });
    return chain.then(function () { return out; });
  }

  // fileList: FileList or array of File. Accepts the four .txt files and/or
  // one .zip containing them. Resolves to parseGTFS() result.
  function loadGTFSFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (files.length === 0) {
      return Promise.reject(new Error('未選擇任何 GTFS 檔案'));
    }
    var texts = {};
    var jobs = files.map(function (file) {
      var name = String(file.name || '').toLowerCase();
      if (name.endsWith('.zip')) {
        return file.arrayBuffer().then(unzipTexts).then(function (unzipped) {
          Object.keys(unzipped).forEach(function (k) { texts[k] = unzipped[k]; });
        });
      }
      if (WANTED.indexOf(name) >= 0) {
        return readFileText(file).then(function (text) { texts[name] = text; });
      }
      return Promise.resolve(); // ignore unrelated files
    });
    return Promise.all(jobs).then(function () {
      if (!texts['stops.txt'] && !texts['shapes.txt'] &&
          !texts['routes.txt'] && !texts['trips.txt']) {
        throw new Error('找不到 GTFS 檔案，請上傳 stops.txt、shapes.txt、routes.txt、trips.txt 或包含它們的 .zip');
      }
      return parseGTFS({
        stops: texts['stops.txt'] || '',
        shapes: texts['shapes.txt'] || '',
        routes: texts['routes.txt'] || '',
        trips: texts['trips.txt'] || ''
      });
    });
  }

  TRA.gtfs = {
    parseCSV: parseCSV,
    parseGTFS: parseGTFS,
    findShapeForRoute: findShapeForRoute,
    nearestStops: nearestStops,
    loadGTFSFiles: loadGTFSFiles,
    _unzipTexts: unzipTexts
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = TRA.gtfs;
  }
})(typeof window !== 'undefined' ? window : globalThis);

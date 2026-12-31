/* TRA.routing — geocoding + real-geometry routing (OSRM / Overpass / great-circle).
   Vanilla JS, browser (window.TRA.routing) + Node (module.exports).
   All async functions resolve, never reject: failures are {ok:false, error}. */
(function (global) {
  'use strict';
  var TRA = global.TRA = global.TRA || {};
  var geo = TRA.geo || null;
  var segments = TRA.segments || null;
  if (typeof require !== 'undefined') {
    if (!geo) { try { geo = require('./geo.js'); } catch (e) { /* ignore */ } }
    if (!segments) { try { segments = require('./segments.js'); } catch (e) { /* ignore */ } }
  }

  var TIMEOUT_MS = 12000;
  var TRANSIT_MAX_M = 150000;
  var SNAP_MAX_M = 5000;

  var OSRM_BASES = {
    car: 'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
    foot: 'https://routing.openstreetmap.de/routed-foot/route/v1/foot/',
    bike: 'https://routing.openstreetmap.de/routed-bike/route/v1/bike/'
  };
  var OSRM_FALLBACK_CAR = 'https://router.project-osrm.org/route/v1/driving/';
  var OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
  var NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';

  function hav(a, b) { return geo ? geo.haversine(a, b) : 0; }
  function pathLen(p) { return geo ? geo.pathLength(p) : 0; }

  /* ---------------- cache (localStorage, guarded) ---------------- */
  var CACHE_PREFIX = 'tra-cache-v1:';
  var CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
  function cacheGet(key) {
    try {
      if (typeof localStorage === 'undefined') return null;
      var raw = localStorage.getItem(CACHE_PREFIX + key);
      if (!raw) return null;
      var entry = JSON.parse(raw);
      if (!entry || Date.now() - entry.t > CACHE_TTL_MS) return null;
      return entry.v;
    } catch (e) { return null; }
  }
  function cacheSet(key, value) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(CACHE_PREFIX + key,
        JSON.stringify({ t: Date.now(), v: value }));
    } catch (e) { /* quota / private mode: ignore */ }
  }
  function coordKey(p) { return p.lat.toFixed(5) + ',' + p.lng.toFixed(5); }

  /* ---------------- fetch with timeout ---------------- */
  function fetchWithTimeout(url, options) {
    if (typeof fetch === 'undefined') {
      return Promise.reject(new Error('此環境不支援 fetch'));
    }
    var controller = (typeof AbortController !== 'undefined')
      ? new AbortController() : null;
    var timer = null;
    var opts = {};
    options = options || {};
    Object.keys(options).forEach(function (k) { opts[k] = options[k]; });
    if (controller) {
      opts.signal = controller.signal;
      timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
    }
    return fetch(url, opts).then(function (res) {
      if (timer) clearTimeout(timer);
      return res;
    }, function (err) {
      if (timer) clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new Error('查詢逾時');
      throw err;
    });
  }
  function fetchJSON(url, options) {
    return fetchWithTimeout(url, options).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }
  function errMsg(e) { return (e && e.message) ? e.message : String(e); }

  /* ---------------- Geocoding (Nominatim) ---------------- */
  // Resolves to [{name, lat, lng, type}] ([] = no match),
  // or {ok:false, error} on network/HTTP failure. Never throws.
  function geocode(query) {
    var q = String(query || '').trim();
    if (!q) return Promise.resolve([]);
    var cached = cacheGet('geo:' + q.toLowerCase());
    if (cached) return Promise.resolve(cached);
    var url = NOMINATIM_URL + '?format=jsonv2&limit=5&accept-language=zh-TW,en&q=' +
      encodeURIComponent(q);
    return fetchJSON(url, { headers: { 'Accept': 'application/json', 'User-Agent': 'TravelRouteAnimator/1.0' } })
      .then(function (data) {
        if (!Array.isArray(data)) return { ok: false, error: '地理編碼回應格式錯誤' };
        var results = data.map(function (r) {
          return {
            name: r.display_name || r.name || q,
            lat: parseFloat(r.lat),
            lng: parseFloat(r.lon),
            type: r.type || r.class || ''
          };
        }).filter(function (r) { return isFinite(r.lat) && isFinite(r.lng); });
        cacheSet('geo:' + q.toLowerCase(), results);
        return results;
      })
      .catch(function (e) { return { ok: false, error: '地點查詢失敗：' + errMsg(e) }; });
  }

  /* ---------------- OSRM ---------------- */
  function _osrmUrl(profile, from, to, waypoints, useFallback) {
    var base = useFallback ? OSRM_FALLBACK_CAR : (OSRM_BASES[profile] || OSRM_BASES.car);
    var pts = [from].concat(waypoints || [], [to]);
    var coords = pts.map(function (p) { return p.lng + ',' + p.lat; }).join(';');
    return base + coords + '?overview=full&geometries=geojson';
  }

  function parseOsrm(data) {
    if (!data || data.code !== 'Ok' || !data.routes || !data.routes[0]) return null;
    var route = data.routes[0];
    var coords = (route.geometry && route.geometry.coordinates) || [];
    var geometry = coords.map(function (c) { return { lat: c[1], lng: c[0] }; })
      .filter(function (p) { return isFinite(p.lat) && isFinite(p.lng); });
    if (geometry.length < 2) return null;
    if (geometry.length > 3000 && geo && geo.simplifyPath) {
      geometry = geo.simplifyPath(geometry, 3);
    }
    return {
      geometry: geometry,
      distanceM: (typeof route.distance === 'number') ? route.distance : pathLen(geometry),
      durationSec: (typeof route.duration === 'number') ? route.duration : null
    };
  }

  // profile: 'car' | 'foot' | 'bike'
  function osrmRoute(profile, from, to, waypoints) {
    waypoints = waypoints || [];
    if (!from || !to) return Promise.resolve({ ok: false, error: '缺少起訖點座標' });
    var prof = OSRM_BASES[profile] ? profile : 'car';
    var cacheKey = 'osrm:' + prof + ':' + coordKey(from) + '>' + coordKey(to) +
      (waypoints.length ? ':' + waypoints.map(coordKey).join(';') : '');
    var cached = cacheGet(cacheKey);
    if (cached) return Promise.resolve(cached);

    function attempt(useFallback) {
      return fetchJSON(_osrmUrl(prof, from, to, waypoints, useFallback))
        .then(function (data) {
          var parsed = parseOsrm(data);
          if (!parsed) throw new Error('找不到道路路線');
          return {
            ok: true,
            geometry: parsed.geometry,
            distanceM: parsed.distanceM,
            durationSec: parsed.durationSec,
            dataStatus: 'verified',
            source: 'osrm-' + prof
          };
        });
    }
    var promise = attempt(false);
    if (prof === 'car') {
      promise = promise.catch(function () { return attempt(true); });
    }
    return promise.then(function (result) {
      cacheSet(cacheKey, result);
      return result;
    }).catch(function (e) {
      return { ok: false, error: '道路路線查詢失敗：' + errMsg(e) };
    });
  }

  /* ---------------- Overpass (transit route relations) ---------------- */
  function bboxFor(from, to) {
    var spanLat = Math.abs(to.lat - from.lat);
    var spanLng = Math.abs(to.lng - from.lng);
    // Pad ~2km+ or 15% of span, capped so the query stays bounded.
    var padLat = Math.min(0.05, Math.max(0.02, spanLat * 0.15));
    var padLng = Math.min(0.05, Math.max(0.02, spanLng * 0.15));
    return {
      south: Math.min(from.lat, to.lat) - padLat,
      west: Math.min(from.lng, to.lng) - padLng,
      north: Math.max(from.lat, to.lat) + padLat,
      east: Math.max(from.lng, to.lng) + padLng
    };
  }
  function bboxStr(b) {
    return '(' + b.south.toFixed(6) + ',' + b.west.toFixed(6) + ',' +
      b.north.toFixed(6) + ',' + b.east.toFixed(6) + ')';
  }

  function _buildOverpassQuery(mode, from, to) {
    var bb = bboxStr(bboxFor(from, to));
    var selectors;
    switch (mode) {
      case 'subway':
        selectors = ['relation["type"="route"]["route"="subway"]' + bb + ';'];
        break;
      case 'train':
        selectors = ['relation["type"="route"]["route"="train"]' + bb + ';'];
        break;
      case 'highspeed':
        // Prefer explicit high-speed tagging; also accept route=railway and
        // plain route=train relations (scoring prefers high-speed ones).
        selectors = [
          'relation["type"="route"]["route"="train"]["railway"="high_speed"]' + bb + ';',
          'relation["type"="route"]["route"="railway"]' + bb + ';',
          'relation["type"="route"]["route"="train"]' + bb + ';'
        ];
        break;
      case 'tram':
        selectors = ['relation["type"="route"]["route"="tram"]' + bb + ';'];
        break;
      case 'ferry':
        selectors = ['relation["type"="route"]["route"="ferry"]' + bb + ';'];
        break;
      case 'bus':
        selectors = ['relation["type"="route"]["route"="bus"]' + bb + ';'];
        break;
      case 'cablecar':
        selectors = [
          'relation["type"="route"]["route"="aerialway"]' + bb + ';',
          'way["aerialway"~"^(cable_car|gondola)$"]' + bb + ';'
        ];
        break;
      default:
        selectors = ['relation["type"="route"]["route"="' + mode + '"]' + bb + ';'];
    }
    return '[out:json][timeout:11];\n(\n  ' + selectors.join('\n  ') +
      '\n)->.routes;\n(\n  .routes;\n  node(r.routes);\n);\nout geom;';
  }

  // Greedily chain way geometries (arrays of points) into ordered paths.
  // Ways sharing/near endpoints are joined (reversed as needed).
  function assembleWays(ways) {
    var remaining = ways.filter(function (w) { return w && w.length >= 2; })
      .map(function (w) { return w.slice(); });
    var chains = [];
    var JOIN_TOL_M = 100;
    while (remaining.length) {
      var chain = remaining.shift();
      var grew = true;
      while (grew && remaining.length) {
        grew = false;
        var head = chain[0], tail = chain[chain.length - 1];
        var bestIdx = -1, bestDist = Infinity, bestMode = null;
        for (var i = 0; i < remaining.length; i++) {
          var w = remaining[i];
          var cands = [
            { d: hav(tail, w[0]), mode: 'append' },
            { d: hav(tail, w[w.length - 1]), mode: 'appendRev' },
            { d: hav(head, w[w.length - 1]), mode: 'prepend' },
            { d: hav(head, w[0]), mode: 'prependRev' }
          ];
          for (var c = 0; c < cands.length; c++) {
            if (cands[c].d < bestDist) {
              bestDist = cands[c].d; bestIdx = i; bestMode = cands[c].mode;
            }
          }
        }
        if (bestIdx >= 0 && bestDist <= JOIN_TOL_M) {
          var way = remaining.splice(bestIdx, 1)[0];
          if (bestMode === 'append') chain = chain.concat(way.slice(1));
          else if (bestMode === 'appendRev') chain = chain.concat(way.slice().reverse().slice(1));
          else if (bestMode === 'prepend') chain = way.slice(0, -1).concat(chain);
          else chain = way.slice().reverse().slice(0, -1).concat(chain);
          grew = true;
        }
      }
      chains.push(chain);
    }
    return chains;
  }

  function isHighSpeed(tags) {
    if (!tags) return false;
    if (tags.railway === 'high_speed' || tags.highspeed === 'yes') return true;
    var text = ((tags.name || '') + ' ' + (tags.ref || '') + ' ' +
      (tags.operator || '') + ' ' + (tags.network || '')).toLowerCase();
    return /high.?speed|高速|高鐵|thsr|shinkansen|新幹線|ktx|tgv|ice\b/.test(text);
  }

  // Parse Overpass JSON -> candidate lines:
  // [{geometry (best chain), lineName, ref, color, stationsRaw, tags}]
  function parseOverpass(data, from, to, mode) {
    var elements = (data && data.elements) || [];
    var nodeTags = {};
    elements.forEach(function (el) {
      if (el.type === 'node' && el.tags) nodeTags[el.id] = el.tags;
    });
    var candidates = [];

    elements.forEach(function (el) {
      if (el.type === 'relation' && Array.isArray(el.members)) {
        var ways = [], stops = [];
        el.members.forEach(function (m) {
          var role = m.role || '';
          if (m.type === 'way' && Array.isArray(m.geometry)) {
            if (/platform|stop/.test(role)) return; // station platforms, not track
            ways.push(m.geometry.map(function (g) { return { lat: g.lat, lng: g.lon }; }));
          } else if (m.type === 'node' && typeof m.lat === 'number') {
            if (/stop|station|platform/.test(role) || role === '') {
              var tags = nodeTags[m.ref] || {};
              stops.push({
                name: tags.name || tags['name:zh'] || '',
                lat: m.lat, lng: m.lon
              });
            }
          }
        });
        if (ways.length === 0) return;
        var chains = assembleWays(ways);
        // Best chain = the one both endpoints snap closest to.
        var bestChain = null, bestScore = Infinity;
        chains.forEach(function (chain) {
          if (chain.length < 2 || !geo) return;
          var na = geo.nearestPointOnPath(chain, from);
          var nb = geo.nearestPointOnPath(chain, to);
          if (!na || !nb) return;
          var score = na.distanceM + nb.distanceM;
          if (score < bestScore) { bestScore = score; bestChain = chain; }
        });
        if (!bestChain) return;
        var t = el.tags || {};
        candidates.push({
          geometry: bestChain,
          lineName: t.name || t.ref || '',
          ref: t.ref || '',
          color: t.colour || t.color || '',
          stationsRaw: stops,
          tags: t
        });
      } else if (el.type === 'way' && Array.isArray(el.geometry)) {
        // Standalone aerialway way (cablecar).
        var pts = el.geometry.map(function (g) { return { lat: g.lat, lng: g.lon }; });
        if (pts.length < 2) return;
        var wt = el.tags || {};
        candidates.push({
          geometry: pts,
          lineName: wt.name || wt.ref || '',
          ref: wt.ref || '',
          color: wt.colour || wt.color || '',
          stationsRaw: [
            { name: '', lat: pts[0].lat, lng: pts[0].lng },
            { name: '', lat: pts[pts.length - 1].lat, lng: pts[pts.length - 1].lng }
          ],
          tags: wt
        });
      }
    });
    return candidates;
  }

  function stationsAlongPath(stationsRaw, path) {
    if (!geo || !path || path.length < 2) return [];
    var seen = {}, out = [];
    (stationsRaw || []).forEach(function (s) {
      var near = geo.nearestPointOnPath(path, s);
      if (!near || near.distanceM > 600) return;
      var key = (s.name || '') + '@' + s.lat.toFixed(4) + ',' + s.lng.toFixed(4);
      if (seen[key]) return;
      seen[key] = true;
      out.push({ name: s.name || '', lat: s.lat, lng: s.lng, _along: near.distAlongM });
    });
    out.sort(function (a, b) { return a._along - b._along; });
    return out.map(function (s) { return { name: s.name, lat: s.lat, lng: s.lng }; });
  }

  function overpassRoute(mode, from, to) {
    if (!from || !to) return Promise.resolve({ ok: false, error: '缺少起訖點座標' });
    if (hav(from, to) > TRANSIT_MAX_M) {
      return Promise.resolve({ ok: false, error: '距離過遠' });
    }
    var cacheKey = 'ovp:' + mode + ':' + coordKey(from) + '>' + coordKey(to);
    var cached = cacheGet(cacheKey);
    if (cached) return Promise.resolve(cached);

    var query = _buildOverpassQuery(mode, from, to);
    return fetchJSON(OVERPASS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'TravelRouteAnimator/1.0' },
      body: 'data=' + encodeURIComponent(query)
    }).then(function (data) {
      var candidates = parseOverpass(data, from, to, mode);
      if (candidates.length === 0) {
        return { ok: false, error: '附近找不到對應路線' };
      }
      var best = null;
      candidates.forEach(function (cand) {
        var na = geo.nearestPointOnPath(cand.geometry, from);
        var nb = geo.nearestPointOnPath(cand.geometry, to);
        if (!na || !nb) return;
        var score = na.distanceM + nb.distanceM;
        // High-speed preference: strongly favour genuinely high-speed lines.
        if (mode === 'highspeed' && !isHighSpeed(cand.tags)) score += 20000;
        if (mode === 'train' && isHighSpeed(cand.tags)) score += 5000;
        if (!best || score < best.score) {
          best = { cand: cand, score: score, na: na, nb: nb };
        }
      });
      if (!best) return { ok: false, error: '附近找不到對應路線' };
      if (best.na.distanceM > SNAP_MAX_M || best.nb.distanceM > SNAP_MAX_M) {
        return { ok: false, error: '附近找不到對應路線（起訖點離路線太遠）' };
      }
      if (Math.abs(best.na.distAlongM - best.nb.distAlongM) < 50) {
        return { ok: false, error: '起訖點在同一站附近，無法組成路線' };
      }
      var sliced = geo.slicePathBetween(best.cand.geometry, from, to);
      if (!sliced || sliced.length < 2) {
        return { ok: false, error: '路線切割失敗' };
      }
      if (sliced.length > 3000 && geo.simplifyPath) {
        sliced = geo.simplifyPath(sliced, 3);
      }
      var result = {
        ok: true,
        geometry: sliced,
        lineName: best.cand.lineName || '',
        ref: best.cand.ref || '',
        color: best.cand.color || '',
        stations: stationsAlongPath(best.cand.stationsRaw, sliced),
        distanceM: pathLen(sliced),
        dataStatus: 'verified',
        source: 'overpass-' + mode
      };
      cacheSet(cacheKey, result);
      return result;
    }).catch(function (e) {
      return { ok: false, error: '大眾運輸路線查詢失敗：' + errMsg(e) };
    });
  }

  /* ---------------- Segment dispatcher ---------------- */
  function estimatedResult(segment, warnings, source) {
    var geometry = segments
      ? segments.estimatedGeometry(segment.from, segment.to)
      : (geo ? geo.greatCirclePoints(segment.from, segment.to, 32) : []);
    return {
      ok: false,
      geometry: geometry,
      dataStatus: 'estimated',
      distanceM: pathLen(geometry),
      lineName: segment.lineName || '',
      stations: [],
      warnings: warnings,
      source: source || 'estimated'
    };
  }

  // Always resolves to {ok, geometry, dataStatus, distanceM, lineName,
  // stations, warnings, source}. Fallbacks are NEVER 'verified'.
  function routeSegment(segment) {
    if (!segment || !segment.from || !segment.to) {
      return Promise.resolve({
        ok: false, geometry: [], dataStatus: 'estimated', distanceM: 0,
        lineName: '', stations: [], warnings: ['缺少起訖點座標'], source: 'none'
      });
    }
    // Preserve manual adjustments.
    if (segment.dataStatus === 'manual' &&
        Array.isArray(segment.waypoints) && segment.waypoints.length > 0 &&
        Array.isArray(segment.geometry) && segment.geometry.length >= 2) {
      return Promise.resolve({
        ok: true, geometry: segment.geometry, dataStatus: 'manual',
        distanceM: segment.distanceM || pathLen(segment.geometry),
        lineName: segment.lineName || '', stations: segment.stations || [],
        warnings: [], source: 'manual'
      });
    }

    var mode = segment.mode || 'car';
    var def = segments ? segments.getMode(mode) : null;
    var kind = def ? def.routingKind : 'osrm-car';
    var from = segment.from, to = segment.to;

    try {
      if (kind === 'greatcircle') {
        var dist = hav(from, to);
        var n = Math.max(16, Math.min(256, Math.ceil(dist / 50000)));
        var gc = geo ? geo.greatCirclePoints(from, to, n) : [from, to];
        return Promise.resolve({
          ok: true, geometry: gc, dataStatus: 'verified',
          distanceM: pathLen(gc), lineName: segment.lineName || '',
          stations: [], warnings: [], source: 'great-circle'
        });
      }

      if (kind === 'osrm-car' || kind === 'osrm-foot' || kind === 'osrm-bike') {
        var profile = kind === 'osrm-car' ? 'car' : (kind === 'osrm-foot' ? 'foot' : 'bike');
        return osrmRoute(profile, from, to, segment.waypoints || [])
          .then(function (r) {
            if (r.ok) {
              return {
                ok: true, geometry: r.geometry, dataStatus: 'verified',
                distanceM: r.distanceM, lineName: segment.lineName || '',
                stations: [], warnings: [], source: r.source
              };
            }
            return estimatedResult(segment,
              ['道路路線查詢失敗，改用估計直線（' + r.error + '）'], 'estimated');
          });
      }

      // overpass transit modes (bus gets a road fallback)
      return overpassRoute(mode, from, to).then(function (r) {
        if (r.ok) {
          return {
            ok: true, geometry: r.geometry, dataStatus: 'verified',
            distanceM: r.distanceM, lineName: r.lineName || segment.lineName || '',
            stations: r.stations || [], warnings: [], source: r.source,
            color: r.color || ''
          };
        }
        if (mode === 'bus') {
          return osrmRoute('car', from, to).then(function (road) {
            if (road.ok) {
              // Real road geometry, but NOT the actual bus line:
              // labelled estimated, never verified.
              return {
                ok: true, geometry: road.geometry, dataStatus: 'estimated',
                distanceM: road.distanceM, lineName: segment.lineName || '',
                stations: [],
                warnings: ['巴士改用道路路線 非實際巴士線路'],
                source: 'osrm-car-fallback'
              };
            }
            return estimatedResult(segment,
              ['找不到巴士路線，改用估計直線（' + r.error + '）'], 'estimated');
          });
        }
        return estimatedResult(segment,
          ['找不到實際路線，改用估計直線（' + r.error + '）'], 'estimated');
      });
    } catch (e) {
      return Promise.resolve(estimatedResult(segment,
        ['路線查詢失敗，改用估計直線（' + errMsg(e) + '）'], 'estimated'));
    }
  }

  TRA.routing = {
    geocode: geocode,
    osrmRoute: osrmRoute,
    overpassRoute: overpassRoute,
    routeSegment: routeSegment,
    _buildOverpassQuery: _buildOverpassQuery,
    _osrmUrl: _osrmUrl,
    _bboxFor: bboxFor,
    _assembleWays: assembleWays,
    _parseOverpass: parseOverpass
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = TRA.routing;
  }
})(typeof window !== 'undefined' ? window : globalThis);

/* Multi-Modal Transportation Route Animator — video export (MediaRecorder).
   Browser: window.TRA.exporter. Node: module.exports (detection degrades gracefully). */
(function (root) {
  'use strict';

  var TRA = root.TRA || (root.TRA = {});

  var EXPORT_NOTE = '影片以即時錄製方式匯出 匯出時間與動畫長度相同 請保持此分頁在前景';

  var MP4_TYPES = [
    'video/mp4;codecs="avc1.640028,mp4a.40.2"',
    'video/mp4;codecs=avc1',
    'video/mp4'
  ];
  var WEBM_TYPES = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm'
  ];

  function pickMime(types, isSupported) {
    for (var i = 0; i < types.length; i++) {
      try { if (isSupported(types[i])) return types[i]; } catch (e) { /* keep looking */ }
    }
    return null;
  }

  /* env is injectable for tests; defaults to the real globals. */
  function detectSupport(env) {
    env = env || root;
    var MR = env.MediaRecorder;
    var hasRecorder = typeof MR === 'function';
    var isSupported = hasRecorder && typeof MR.isTypeSupported === 'function'
      ? function (t) { return MR.isTypeSupported(t); }
      : function () { return false; };
    var captureStream = false;
    if (typeof env.HTMLCanvasElement === 'function' &&
        env.HTMLCanvasElement.prototype &&
        typeof env.HTMLCanvasElement.prototype.captureStream === 'function') {
      captureStream = true;
    }
    var mp4Mime = hasRecorder ? pickMime(MP4_TYPES, isSupported) : null;
    var webmMime = hasRecorder ? pickMime(WEBM_TYPES, isSupported) : null;
    return {
      mediaRecorder: hasRecorder,
      captureStream: captureStream,
      mp4: !!mp4Mime,
      webm: !!webmMime,
      mp4Mime: mp4Mime,
      webmMime: webmMime,
      supported: hasRecorder && captureStream && !!(mp4Mime || webmMime),
      ext: mp4Mime ? 'mp4' : (webmMime ? 'webm' : ''),
      mime: mp4Mime || webmMime || ''
    };
  }

  function downloadBlob(blob, filename) {
    if (typeof document === 'undefined' || typeof URL === 'undefined' ||
        typeof URL.createObjectURL !== 'function') {
      throw new Error('downloadBlob 需要瀏覽器環境');
    }
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename || 'route-animation.webm';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    return url;
  }

  /* exportVideo({
       journey, rendererFactory(canvas)->renderer | canvas | renderer,
       width=1920, height=1080, fps=30, transitionSec, schematicSubway,
       warmupMs=600, onProgress({phase,timeSec,totalDuration,percent}), signal
     }) -> Promise<{blob, mime, ext, width, height, durationSec}> with .cancel()
     Renders in real time onto an offscreen canvas and records it.
     MP4 is preferred when the browser supports it, otherwise WebM. */
  function exportVideo(opts) {
    opts = opts || {};
    var width = opts.width || 1920;
    var height = opts.height || 1080;
    var fps = opts.fps || 30;
    var warmupMs = opts.warmupMs != null ? opts.warmupMs : 600;
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : function () {};

    var cancelled = false;
    var recorder = null;
    var rafId = null;

    var promise = new Promise(function (resolve, reject) {
      var support = detectSupport();
      if (!support.supported) {
        reject(new Error('此瀏覽器不支援影片匯出 請改用最新版 Chrome 或 Edge'));
        return;
      }
      if (!opts.journey) { reject(new Error('缺少 journey')); return; }
      if (!TRA.animation || typeof TRA.animation.createTimeline !== 'function') {
        reject(new Error('TRA.animation 尚未載入'));
        return;
      }

      /* Always record an offscreen canvas when possible: the host may pass
         its live canvas/renderer, and resizing those would wreck the UI.
         A provided canvas is only used when explicitly requested or when
         no renderer factory / TRA.renderer is available. */
      var canOffscreen = typeof opts.rendererFactory === 'function' ||
        (TRA.renderer && typeof TRA.renderer.createRenderer === 'function');
      var canvas = (opts.canvas && (opts.useProvidedCanvas || !canOffscreen))
        ? opts.canvas
        : document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;

      var renderer = null;
      if (typeof opts.rendererFactory === 'function') {
        renderer = opts.rendererFactory(canvas);
      } else if (canvas !== opts.canvas &&
                 TRA.renderer && typeof TRA.renderer.createRenderer === 'function') {
        renderer = TRA.renderer.createRenderer(canvas, { width: width, height: height, dpr: 1 });
      } else {
        renderer = opts.renderer || null;
        if (!renderer && TRA.renderer && typeof TRA.renderer.createRenderer === 'function') {
          renderer = TRA.renderer.createRenderer(canvas, { width: width, height: height, dpr: 1 });
        }
      }
      if (!renderer || typeof renderer.render !== 'function') {
        reject(new Error('缺少 renderer 請提供 rendererFactory 或先載入 renderer.js'));
        return;
      }
      if (typeof renderer.resize === 'function') renderer.resize(width, height, 1);

      var timeline = (opts.timeline && typeof opts.timeline.stateAt === 'function')
        ? opts.timeline
        : TRA.animation.createTimeline(opts.journey, {
            transitionSec: opts.transitionSec != null ? opts.transitionSec : 1.0
          });
      var speed = (opts.speed && opts.speed > 0) ? opts.speed : 1;
      var total = Math.max(0.1, timeline.totalDuration);

      var mime = support.mp4Mime || support.webmMime;
      var ext = support.mp4Mime ? 'mp4' : 'webm';

      function renderAt(t) {
        var st = timeline.stateAt(t);
        var hint = st.cameraHint || {};
        if (hint.center && typeof renderer.setCamera === 'function') {
          renderer.setCamera(hint.center.lat, hint.center.lng, hint.zoom);
        }
        renderer.render({
          journey: opts.journey,
          timeSec: t,
          playing: true,
          schematicSubway: opts.schematicSubway !== false,
          forceSchematic: !!opts.forceSchematic,
          showLabels: opts.showLabels !== false,
          timelineState: st
        });
        if (typeof opts.renderFrame === 'function') {
          try { opts.renderFrame(t); } catch (e) { /* host preview is best-effort */ }
        }
        return st;
      }

      function fail(err) {
        if (rafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
        if (recorder && recorder.state !== 'inactive') {
          try { recorder.stop(); } catch (e) { /* already stopping */ }
        }
        reject(err);
      }

      if (opts.signal) {
        if (opts.signal.aborted) { reject(cancelError()); return; }
        opts.signal.addEventListener('abort', function () {
          cancelled = true;
          fail(cancelError());
        }, { once: true });
      }

      var stream;
      try {
        stream = canvas.captureStream(fps);
        recorder = new MediaRecorder(stream, {
          mimeType: mime,
          videoBitsPerSecond: opts.videoBitsPerSecond || 12000000
        });
      } catch (err) { reject(err); return; }

      var chunks = [];
      recorder.ondataavailable = function (e) {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.onerror = function (e) {
        fail((e && e.error) || new Error('錄製失敗'));
      };
      recorder.onstop = function () {
        if (cancelled) return; /* rejection already issued */
        var blob = new Blob(chunks, { type: mime.split(';')[0] });
        onProgress({ phase: 'done', timeSec: total, totalDuration: total, percent: 100 });
        resolve({
          blob: blob, mime: mime, ext: ext,
          width: width, height: height, durationSec: total
        });
      };

      /* Warmup: render the opening frame for a moment so map tiles can
         load before recording starts, otherwise the first seconds of
         the video would show empty tile placeholders. */
      var warmupStart = null;
      function warmup(now) {
        if (cancelled) return;
        if (warmupStart == null) warmupStart = now;
        renderAt(0);
        onProgress({ phase: 'warmup', timeSec: 0, totalDuration: total, percent: 0 });
        if (now - warmupStart < warmupMs) {
          rafId = requestAnimationFrame(warmup);
        } else {
          startRecording();
        }
      }

      function startRecording() {
        if (cancelled) return;
        recorder.start(250);
        var start = null;
        var lastT = 0;
        function frame(now) {
          if (cancelled) return;
          if (typeof opts.isCancelled === 'function' && opts.isCancelled()) {
            cancelled = true;
            fail(cancelError());
            return;
          }
          if (start == null) start = now;
          var t = (now - start) / 1000 * speed;
          if (t >= total) {
            renderAt(total);
            onProgress({ phase: 'recording', timeSec: total, totalDuration: total, percent: 100 });
            /* Give the recorder one beat to capture the final frame. */
            setTimeout(function () {
              if (recorder.state !== 'inactive') recorder.stop();
            }, 120);
            return;
          }
          renderAt(t);
          lastT = t;
          onProgress({
            phase: 'recording', timeSec: t, totalDuration: total,
            percent: Math.round(t / total * 1000) / 10
          });
          rafId = requestAnimationFrame(frame);
        }
        rafId = requestAnimationFrame(frame);
      }

      rafId = requestAnimationFrame(warmup);
    });

    function cancelError() {
      var err = new Error('匯出已取消');
      err.code = 'EXPORT_CANCELLED';
      return err;
    }

    promise.cancel = function () {
      cancelled = true;
      if (rafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      if (recorder && recorder.state !== 'inactive') {
        try { recorder.stop(); } catch (e) { /* ignore */ }
      }
      /* The promise itself rejects via the abort path only when a signal
         was supplied; cancel() also needs to settle it, so we route
         through a stored rejector below. */
      if (promise._reject) promise._reject(cancelError());
    };
    /* Capture rejector for cancel(): wrap once. */
    var original = promise;
    var wrapped = new Promise(function (resolve, reject) {
      promise._reject = reject;
      original.then(resolve, reject);
    });
    wrapped.cancel = promise.cancel;
    return wrapped;
  }

  TRA.exporter = {
    EXPORT_NOTE: EXPORT_NOTE,
    MP4_TYPES: MP4_TYPES,
    WEBM_TYPES: WEBM_TYPES,
    detectSupport: detectSupport,
    exportVideo: exportVideo,
    downloadBlob: downloadBlob
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = TRA.exporter;
})(typeof window !== 'undefined' ? window : globalThis);

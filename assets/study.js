/* Browser study runner: form -> instructions -> (ACR calibration) -> trials -> CSV.
   Mirrors app/acr_study.py + app/pairwise_study.py + export_csv.py. */
(function () {
  "use strict";

  var C = window.StudyCore;
  var CSV = window.StudyCsv;
  var $ = function (id) { return document.getElementById(id); };

  // ------------------------------------------------------------------ config
  var params = new URLSearchParams(window.location.search);
  var MODE = params.get("mode") === "pairwise" ? "pairwise" : "acr";
  var SET = params.get("set") === "demo" ? "demo" : "full";
  // Both demo and formal use the follow-cursor 1.5x loupe (no fixed panes).
  var USE_LOUPE = true;
  var SESSION_ID = (MODE === "acr" && SET === "full") ? (params.get("session") === "2" ? 2 : 1) : null;
  var MANIFEST_URL =
    MODE === "acr"
      ? (SET === "demo" ? "demo_manifest.json" : "manifest_session" + SESSION_ID + ".json")
      : (SET === "demo" ? "demo_pairs_manifest.json" : "manifest.json");
  var REPEAT_FRAC = SET === "demo" ? 0 : 0.1;
  var PRACTICE_N = SET === "demo" ? 0 : 3;
  var BREAK_EVERY = 40;
  var MIN_VIEW_MS = 500;
  var BACKUP_KEY = "iqs_backup_v1_" + MODE + "_" + SET + (SESSION_ID ? "_s" + SESSION_ID : "");
  var seedParam = params.get("seed");
  var URL_SEED = seedParam !== null && seedParam !== "" && isFinite(Number(seedParam)) ? Number(seedParam) : null;

  var INSPECT_LINE_ACR = USE_LOUPE
    ? "· 主图按窗口自动缩放；鼠标移到图上任意位置，会弹出跟随鼠标的 1.5× 放大窗（取 480×480 原像素，显示为 720×720；屏幕放不下时自动缩小），被查看区域在主图上用方框标出"
    : "· 主图按窗口自动缩放；右侧有 1.5× 检查窗：鼠标移到图上任意位置，可查看该区域细节";
  var INSPECT_LINE_PAIR = USE_LOUPE
    ? "· 主图按窗口自动缩放；鼠标移到任一张图上，会弹出跟随鼠标的 1.5× 放大窗（取 300×300 原像素，原图/左图/右图各 450×450 并排、同一区域；屏幕放不下时自动缩小），被查看区域在主图上用方框标出"
    : "· 主图按窗口自动缩放；三张图下方各有 1.5× 检查窗：鼠标移到任一图上，可查看该区域细节（三图同步）";

  var ACR_INSTRUCTIONS = [
    "本实验会逐张展示图片，请为每张图的「整体质量」打分。",
    "",
    "1 = 很差    2 = 较差    3 = 一般    4 = 较好    5 = 很好",
    "",
    "· 键盘 1–5 评分，也可以点下方按钮",
    "· Backspace 返回上一张（可改分）",
    INSPECT_LINE_ACR,
    "· 正式开始前会先展示两张基准图（原图 / 压缩最严重）",
    "· 每 40 张会提示休息",
    "",
    "请按正常观看距离、屏幕亮度评价；检查窗可用可不用。",
  ];
  var PAIR_INSTRUCTIONS = [
    "本实验每次并排展示三张图：最左侧是「左图」，中间是「原图（参考）」（橙色边框 +「原图 · 参考」角标），右侧是「右图」。",
    "请判断左图与右图哪一张的「整体画质更好」（你可以参考原图）。",
    "",
    "1 = 左图更好    2 = 差不多（看不出差别）    3 = 右图更好",
    "",
    "· 键盘 1 / 2 / 3 选择，也可以点下方按钮",
    "· Backspace 返回上一张（可改选）",
    "· 中间的原图始终可见；只评左图与右图，不要给原图打分",
    INSPECT_LINE_PAIR,
    "· 每 40 次会提示休息",
    "",
    "请按正常观看距离、屏幕亮度评价；检查窗可用可不用。",
  ];
  var ACR_CAPTIONS = ["1 很差", "2 较差", "3 一般", "4 较好", "5 很好"];
  var PAIR_SPECS = [
    ["1  左图更好", "left"],
    ["2  差不多", "tie"],
    ["3  右图更好", "right"],
  ];

  // ------------------------------------------------------------------- state
  var state = {
    manifest: null,
    trials: [],
    seed: 0,
    events: [],
    shown: {},
    responses: {},
    index: 0,
    t0: 0,
    busy: false,
    phase: "form",
    meta: null,
    calibration: [],
    overlayAction: null,
    overlayAltAction: null,
    overlayNoKey: false,
    doneCsv: null,
    doneName: null,
    doneLog: null,
    doneLogName: null,
    preload: { done: false, prefixReady: false, total: 0, prefix: 0, failed: [], prefixFailed: [] },
    inspect: { nx: 0.5, ny: 0.5, px: 0, py: 0, used: false, active: false },
  };

  var formView = $("form-view");
  var studyView = $("study-view");
  var doneView = $("done-view");
  var overlay = $("overlay");

  // -------------------------------------------------------------------- time
  function pad(n, len) {
    return String(n).padStart(len || 2, "0");
  }
  function isoNow() {
    var d = new Date();
    return (
      d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      "T" + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()) +
      "." + pad(d.getMilliseconds(), 3)
    );
  }

  // ----------------------------------------------------------------- logging
  function saveBackup() {
    try {
      localStorage.setItem(BACKUP_KEY, JSON.stringify({
        mode: MODE,
        set: SET,
        seed: state.seed,
        meta: state.meta,
        events: state.events,
      }));
    } catch (e) { /* storage full/unavailable: ignore */ }
  }

  function log(event, fields) {
    var rec = Object.assign({ ts: isoNow(), event: event }, fields || {});
    state.events.push(rec);
    saveBackup();
    return rec;
  }

  // ------------------------------------------------------------------ overlay
  var overlayTitle = $("overlay-title");
  var overlayLines = $("overlay-lines");
  var overlayImage = $("overlay-image");
  var overlayHint = $("overlay-hint");
  var overlayBtn = $("overlay-btn");
  var overlayBtn2 = $("overlay-btn2");

  function showOverlay(opts) {
    state.overlayAction = opts.action || null;
    state.overlayAltAction = opts.altAction || null;
    state.overlayNoKey = !!opts.noKey;
    overlayTitle.textContent = opts.title || "";
    overlayLines.innerHTML = "";
    (opts.lines || []).forEach(function (line) {
      var p = document.createElement("p");
      p.textContent = line;
      if (!line) p.className = "blank";
      overlayLines.appendChild(p);
    });
    if (opts.image) {
      overlayImage.src = opts.image;
      overlayImage.classList.remove("hidden");
    } else {
      overlayImage.classList.add("hidden");
      overlayImage.removeAttribute("src");
    }
    overlayBtn.textContent = opts.button || "继续";
    overlayBtn.classList.toggle("hidden", !opts.action);
    overlayBtn2.textContent = opts.altButton || "返回上一题";
    overlayBtn2.classList.toggle("hidden", !opts.altAction);
    overlayHint.textContent = opts.hint || "按空格继续";
    overlay.classList.remove("hidden");
    state.phase = "overlay";
  }

  function closeOverlay() {
    overlay.classList.add("hidden");
    overlayImage.classList.add("hidden");
    var action = state.overlayAction;
    state.overlayAction = null;
    state.overlayAltAction = null;
    state.overlayNoKey = false;
    if (action) action();
  }

  function closeOverlayAlt() {
    overlay.classList.add("hidden");
    overlayImage.classList.add("hidden");
    var action = state.overlayAltAction;
    state.overlayAction = null;
    state.overlayAltAction = null;
    state.overlayNoKey = false;
    if (action) action();
  }

  // ------------------------------------------------------------------ helpers
  function waitImage(img) {
    return new Promise(function (resolve) {
      var done = false;
      function fin() {
        if (done) return;
        done = true;
        resolve();
      }
      if (img.complete && img.naturalWidth > 0) { fin(); return; }
      img.addEventListener("load", fin, { once: true });
      img.addEventListener("error", fin, { once: true });
      setTimeout(fin, 15000);
    });
  }

  // ------------------------------------------------------------- preloading
  // Fetch every stimulus image up-front so a trial never waits on the network.
  // The calibration pair and the first few trials are loaded first: once they
  // are ready the session can start, and the rest keep loading in the
  // background while the participant fills in the form / answers.
  var PRELOAD_CONCURRENCY = 6;
  var PRELOAD_READY_TRIALS = 8;
  var preloadCache = {};

  function preloadOne(path) {
    return new Promise(function (resolve) {
      var cached = preloadCache[path];
      if (cached && cached.complete && cached.naturalWidth > 0) { resolve(true); return; }
      var img = new Image();
      preloadCache[path] = img;
      var settled = false;
      function fin(ok) {
        if (settled) return;
        settled = true;
        img.onload = img.onerror = null;
        clearTimeout(timer);
        if (ok && img.decode) { img.decode().catch(function () {}); }
        resolve(ok);
      }
      var timer = setTimeout(function () { fin(false); }, 60000);
      var retried = false;
      img.onload = function () { fin(true); };
      img.onerror = function () {
        if (!retried) {
          retried = true;
          setTimeout(function () { img.src = path; }, 800);
          return;
        }
        fin(false);
      };
      img.src = path;
    });
  }

  function preloadImages(paths, onProgress) {
    var queue = paths.slice();
    var failed = [];
    var loaded = 0;
    function worker() {
      if (!queue.length) return Promise.resolve();
      var p = queue.shift();
      return preloadOne(p).then(function (ok) {
        if (ok) loaded += 1; else failed.push(p);
        if (onProgress) onProgress(loaded, paths.length, failed.length);
        return worker();
      });
    }
    var workers = [];
    for (var i = 0; i < Math.min(PRELOAD_CONCURRENCY, queue.length); i++) workers.push(worker());
    return Promise.all(workers).then(function () { return failed; });
  }

  function calibrationPaths() {
    if (MODE !== "acr") return [];
    var refs = state.manifest.stimuli().filter(function (s) { return s.isReference; });
    var paths = [];
    if (refs.length) paths.push(refs[0].path);
    var candidates = state.manifest.stimuli().filter(function (s) {
      return !s.isReference && !s.isAnchor;
    });
    if (!candidates.length) return paths;
    var withBpp = candidates.filter(function (s) { return s.bpp !== null && isFinite(s.bpp); });
    if (withBpp.length) {
      withBpp.sort(function (a, b) { return a.bpp - b.bpp; });
      paths.push(withBpp[0].path);
    } else {
      var sized = candidates.filter(function (s) {
        return s.size !== null && isFinite(s.size) && s.size > 0;
      });
      if (sized.length) {
        sized.sort(function (a, b) { return a.size - b.size; });
        paths.push(sized[0].path);
      }
    }
    return paths;
  }

  function prefixPaths() {
    var seen = {};
    var paths = [];
    function add(p) { if (p && !seen[p]) { seen[p] = true; paths.push(p); } }
    var refs = pairRefMap();
    calibrationPaths().forEach(add);
    state.trials.slice(0, PRELOAD_READY_TRIALS).forEach(function (t) {
      if (MODE === "acr") add(t.stimulus.path);
      else { add(t.a.path); add(t.b.path); add(refs[t.content]); }
    });
    return paths;
  }

  function pairRefMap() {
    var map = {};
    state.manifest.contents.forEach(function (c) { if (c.reference) map[c.id] = c.reference; });
    return map;
  }

  function preloadPaths() {
    var seen = {};
    var paths = [];
    function add(p) { if (p && !seen[p]) { seen[p] = true; paths.push(p); } }
    var refs = pairRefMap();
    calibrationPaths().forEach(add);
    state.trials.forEach(function (t) {
      if (MODE === "acr") add(t.stimulus.path);
      else { add(t.a.path); add(t.b.path); add(refs[t.content]); }
    });
    return paths;
  }

  function startPreload() {
    var status = $("preload-status");
    var prefix = prefixPaths();
    var paths = preloadPaths();
    var seen = {};
    prefix.forEach(function (p) { seen[p] = true; });
    var rest = paths.filter(function (p) { return !seen[p]; });
    state.preload = {
      done: false, prefixReady: false, total: paths.length,
      prefix: prefix.length, failed: [], prefixFailed: [],
    };
    function setStatus(text, isError) {
      if (!status) return;
      status.textContent = text;
      status.classList.toggle("hint-error", !!isError);
    }
    // 网络抖动/慢速时，失败的图片是整组一起失败（超时或连接重置）；
    // 自动分批重试，避免让被试手动刷新。
    function preloadWithRetry(list, rounds, label, onProgress) {
      return preloadImages(list, onProgress).then(function (failed) {
        var current = failed;
        var attempt = 0;
        function next() {
          if (!current.length || attempt >= rounds) return Promise.resolve(current);
          attempt += 1;
          setStatus(label + "：" + current.length + " 张加载失败，正在重试（" + attempt + "/" + rounds + "）…", true);
          return new Promise(function (resolve) { setTimeout(resolve, 1500); }).then(function () {
            return preloadImages(current, onProgress).then(function (still) {
              current = still;
              return next();
            });
          });
        }
        return next();
      });
    }
    $("btn-start").disabled = true;
    $("btn-restore").disabled = true;
    setStatus("正在预加载前 " + Math.min(PRELOAD_READY_TRIALS, state.trials.length) +
      " 题图片 0/" + prefix.length + "…（可以同时填写上方信息）");
    preloadWithRetry(prefix, 2, "前 " + Math.min(PRELOAD_READY_TRIALS, state.trials.length) + " 题图片", function (loaded, total) {
      if (state.preload.done || state.preload.prefixReady) return;
      setStatus("正在预加载前 " + Math.min(PRELOAD_READY_TRIALS, state.trials.length) +
        " 题图片 " + loaded + "/" + total + "…（可以同时填写上方信息）");
    }).then(function (prefixFailed) {
      state.preload.prefixFailed = prefixFailed;
      state.preload.prefixReady = true;
      if (prefixFailed.length) {
        state.preload.done = true;
        state.preload.failed = prefixFailed;
        setStatus("有 " + prefixFailed.length + " 张图片预加载失败，请检查网络后刷新页面重试。", true);
        return;
      }
      $("btn-start").disabled = false;
      $("btn-restore").disabled = false;
      if (rest.length) {
        setStatus("前 " + Math.min(PRELOAD_READY_TRIALS, state.trials.length) +
          " 题图片已就绪，可以开始；其余 " + rest.length + " 张继续在后台加载…");
      }
      return preloadWithRetry(rest, 1, "后续图片", function (loaded) {
        if (state.preload.done) return;
        setStatus("前 " + Math.min(PRELOAD_READY_TRIALS, state.trials.length) +
          " 题图片已就绪，可以开始；后台继续加载 " + (prefix.length + loaded) + "/" + paths.length + "…");
      }).then(function (failed) {
        state.preload.done = true;
        state.preload.failed = failed;
        if (failed.length) {
          setStatus("有 " + failed.length + " 张图片加载失败，做到对应题目时会自动重试；若题目长时间加载不动，请检查网络后刷新页面。", true);
        } else {
          setStatus("图片已全部就绪（" + paths.length + "/" + paths.length + "），可以开始。");
          $("btn-start").disabled = false;
          $("btn-restore").disabled = false;
        }
      });
    });
  }

  function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(function () {});
      } else {
        document.exitFullscreen().catch(function () {});
      }
    } catch (e) { /* unsupported */ }
  }

  function highlight(chip) {
    if (!chip) return;
    chip.classList.add("selected");
    setTimeout(function () { chip.classList.remove("selected"); }, 160);
  }

  // ----------------------------------------------------------------- trials UI
  var acrChips = [];
  var pairChips = {};

  function buildChips() {
    var acrBox = $("controls-acr");
    var pairBox = $("controls-pair");
    acrBox.innerHTML = "";
    pairBox.innerHTML = "";
    acrChips = [];
    pairChips = {};
    ACR_CAPTIONS.forEach(function (caption, i) {
      var chip = document.createElement("div");
      chip.className = "chip";
      chip.textContent = caption;
      chip.addEventListener("click", function () { rate(i + 1); });
      acrBox.appendChild(chip);
      acrChips.push(chip);
    });
    PAIR_SPECS.forEach(function (spec) {
      var chip = document.createElement("div");
      chip.className = "chip";
      chip.textContent = spec[0];
      chip.addEventListener("click", function () { choose(spec[1]); });
      pairBox.appendChild(chip);
      pairChips[spec[1]] = chip;
    });
  }

  // ------------------------------------------------------- 1:1 / 1:2 inspection
  // Follow-cursor loupe: on pointer move over the image, show a floating
  // 1.5x (1 image px = 1.5 CSS px) crop around the cursor; the same region is
  // marked on the main image. Used in both demo and formal modes.
  var ACR_CROP = 480;
  var PAIR_CROP = 300;
  var LOUPE_SCALE = 1.5;
  var INSPECT_SCALE = 1.5;
  var LOUPE_GAP = 8;
  var LOUPE_CHROME = 20;
  var ACR_PANE_CROP = 360;
  var PAIR_PANE_CROP = 200;
  var LOUPE = $("inspect-loupe");
  var LOUPE_OFFSET = 26;

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  function normFromEvent(img, e) {
    var r = img.getBoundingClientRect();
    if (!r.width || !r.height) return { nx: 0.5, ny: 0.5 };
    return { nx: clamp01((e.clientX - r.left) / r.width), ny: clamp01((e.clientY - r.top) / r.height) };
  }

  function cropWindow(img, nx, ny, crop) {
    var W = img.naturalWidth, H = img.naturalHeight;
    var cw = Math.min(crop, W), ch = Math.min(crop, H);
    var sx = Math.round(nx * W - cw / 2);
    var sy = Math.round(ny * H - ch / 2);
    sx = Math.max(0, Math.min(W - cw, sx));
    sy = Math.max(0, Math.min(H - ch, sy));
    return { sx: sx, sy: sy, cw: cw, ch: ch, W: W, H: H };
  }

  function drawInspect(img, canvas, nx, ny, crop, scale) {
    if (!img || !img.naturalWidth || !canvas) return;
    var s = scale || 1;
    var w = cropWindow(img, nx, ny, crop);
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(w.cw * dpr * s);
    canvas.height = Math.round(w.ch * dpr * s);
    canvas.style.width = (w.cw * s) + "px";
    canvas.style.height = (w.ch * s) + "px";
    var ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, w.sx, w.sy, w.cw, w.ch, 0, 0, canvas.width, canvas.height);
  }

  function drawMarker(marker, img, nx, ny, crop) {
    if (!marker || !img || !img.naturalWidth) return;
    var w = cropWindow(img, nx, ny, crop);
    var pane = img.parentElement.getBoundingClientRect();
    var r = img.getBoundingClientRect();
    marker.style.left = (r.left - pane.left + (w.sx / w.W) * r.width) + "px";
    marker.style.top = (r.top - pane.top + (w.sy / w.H) * r.height) + "px";
    marker.style.width = ((w.cw / w.W) * r.width) + "px";
    marker.style.height = ((w.ch / w.H) * r.height) + "px";
    marker.classList.remove("hidden");
  }

  // 1:2 zoom requested (scale 2), but shrink the loupe so it always fits the
  // viewport; columns = 1 for ACR, 2 for Pairwise.
  function loupeEffectiveScale(crop, columns) {
    var pad = 20;
    var availW = window.innerWidth - pad;
    var availH = window.innerHeight - pad;
    var maxByH = (availH - LOUPE_CHROME) / crop;
    var maxByW = (availW - LOUPE_CHROME - (columns - 1) * LOUPE_GAP) / (crop * columns);
    return Math.max(1, Math.min(LOUPE_SCALE, maxByH, maxByW));
  }

  function placeLoupe(x, y) {
    if (!LOUPE) return;
    var w = LOUPE.offsetWidth, h = LOUPE.offsetHeight;
    var pad = 10;
    var lx = x + LOUPE_OFFSET;
    var ly = y + LOUPE_OFFSET;
    if (lx + w > window.innerWidth - pad) lx = x - LOUPE_OFFSET - w;
    if (ly + h > window.innerHeight - pad) ly = y - LOUPE_OFFSET - h;
    lx = Math.max(pad, Math.min(window.innerWidth - w - pad, lx));
    ly = Math.max(pad, Math.min(window.innerHeight - h - pad, ly));
    LOUPE.style.left = lx + "px";
    LOUPE.style.top = ly + "px";
  }

  function showLoupe() {
    if (!LOUPE || !state.inspect.active) return;
    LOUPE.classList.remove("hidden");
    placeLoupe(state.inspect.px, state.inspect.py);
  }

  function hideLoupe() {
    if (LOUPE) LOUPE.classList.add("hidden");
  }

  function updateInspect() {
    if (USE_LOUPE) {
      if (!state.inspect.active) return;
      if (MODE === "acr") {
        var img = $("acr-image");
        if (!img || !img.naturalWidth) return;
        drawInspect(img, $("loupe-acr"), state.inspect.nx, state.inspect.ny, ACR_CROP, loupeEffectiveScale(ACR_CROP, 1));
        drawMarker($("acr-marker"), img, state.inspect.nx, state.inspect.ny, ACR_CROP);
      } else {
        var li = $("left-image"), ri = $("right-image"), gi = $("ref-image");
        var ps = loupeEffectiveScale(PAIR_CROP, 3);
        if (gi && gi.naturalWidth) {
          drawInspect(gi, $("loupe-ref"), state.inspect.nx, state.inspect.ny, PAIR_CROP, ps);
          drawMarker($("ref-marker"), gi, state.inspect.nx, state.inspect.ny, PAIR_CROP);
        }
        if (li && li.naturalWidth) {
          drawInspect(li, $("loupe-left"), state.inspect.nx, state.inspect.ny, PAIR_CROP, ps);
          drawMarker($("left-marker"), li, state.inspect.nx, state.inspect.ny, PAIR_CROP);
        }
        if (ri && ri.naturalWidth) {
          drawInspect(ri, $("loupe-right"), state.inspect.nx, state.inspect.ny, PAIR_CROP, ps);
          drawMarker($("right-marker"), ri, state.inspect.nx, state.inspect.ny, PAIR_CROP);
        }
      }
      showLoupe();
      return;
    }
    // full (formal) mode: fixed 1.5x inspection panes
    if (MODE === "acr") {
      var img = $("acr-image");
      if (!img || !img.naturalWidth) return;
      drawInspect(img, $("acr-inspect"), state.inspect.nx, state.inspect.ny, ACR_PANE_CROP, INSPECT_SCALE);
      drawMarker($("acr-marker"), img, state.inspect.nx, state.inspect.ny, ACR_PANE_CROP);
    } else {
      var li = $("left-image"), ri = $("right-image"), gi = $("ref-image");
      if (gi && gi.naturalWidth) {
        drawInspect(gi, $("ref-inspect"), state.inspect.nx, state.inspect.ny, PAIR_PANE_CROP, INSPECT_SCALE);
        drawMarker($("ref-marker"), gi, state.inspect.nx, state.inspect.ny, PAIR_PANE_CROP);
      }
      if (li && li.naturalWidth) {
        drawInspect(li, $("left-inspect"), state.inspect.nx, state.inspect.ny, PAIR_PANE_CROP, INSPECT_SCALE);
        drawMarker($("left-marker"), li, state.inspect.nx, state.inspect.ny, PAIR_PANE_CROP);
      }
      if (ri && ri.naturalWidth) {
        drawInspect(ri, $("right-inspect"), state.inspect.nx, state.inspect.ny, PAIR_PANE_CROP, INSPECT_SCALE);
        drawMarker($("right-marker"), ri, state.inspect.nx, state.inspect.ny, PAIR_PANE_CROP);
      }
    }
  }

  function onInspectMove(img, e) {
    if (state.phase !== "trial") return;
    var p = normFromEvent(img, e);
    state.inspect.nx = p.nx;
    state.inspect.ny = p.ny;
    state.inspect.px = e.clientX;
    state.inspect.py = e.clientY;
    state.inspect.active = true;
    state.inspect.used = true;
    updateInspect();
  }

  function onInspectLeave() {
    if (!USE_LOUPE) return;
    state.inspect.active = false;
    hideLoupe();
    ["acr-marker", "ref-marker", "left-marker", "right-marker"].forEach(function (id) {
      var m = $(id);
      if (m) m.classList.add("hidden");
    });
  }

  function resetInspect() {
    state.inspect = { nx: 0.5, ny: 0.5, px: 0, py: 0, used: false, active: false };
    hideLoupe();
    ["acr-marker", "ref-marker", "left-marker", "right-marker"].forEach(function (id) {
      var m = $(id);
      if (m) m.classList.add("hidden");
    });
  }

  function showTrial() {
    if (state.index >= state.trials.length) { confirmFinish(); return; }
    var t = state.trials[state.index];
    state.phase = "loading";
    state.busy = false;
    resetInspect();
    $("status").textContent = "正在加载图片…";
    $("progress").textContent = (state.index + 1) + " / " + state.trials.length;

    var acrStage = $("acr-stage");
    var pairStage = $("pair-stage");
    var acrBox = $("controls-acr");
    var pairBox = $("controls-pair");
    var prompt = $("prompt");

    var ready;
    if (MODE === "acr") {
      acrStage.classList.remove("hidden");
      pairStage.classList.add("hidden");
      acrBox.classList.remove("hidden");
      pairBox.classList.add("hidden");
      prompt.textContent = "请为下面这张图的整体质量打分（1 = 很差 … 5 = 很好）";
      var img = $("acr-image");
      img.src = t.stimulus.path;
      ready = waitImage(img);
    } else {
      acrStage.classList.add("hidden");
      pairStage.classList.remove("hidden");
      acrBox.classList.add("hidden");
      pairBox.classList.remove("hidden");
      prompt.textContent = "中间（橙色框）为原图（参考）；请比较左图与右图，哪一张的整体画质更好？（1 = 左图，2 = 差不多，3 = 右图）";
      var byId = state.manifest.byId();
      var leftImg = $("left-image");
      var rightImg = $("right-image");
      var refMap = pairRefMap();
      var refUrl = refMap[t.content] || "";
      var refImg = $("ref-image");
      var refCol = $("ref-col");
      if (refUrl) {
        refImg.src = refUrl;
        refCol.classList.remove("hidden");
      } else {
        refImg.removeAttribute("src");
        refCol.classList.add("hidden");
      }
      leftImg.src = byId[t.left].path;
      rightImg.src = byId[t.right].path;
      ready = Promise.all([
        refUrl ? waitImage(refImg) : Promise.resolve(),
        waitImage(leftImg),
        waitImage(rightImg),
      ]);
    }

    Promise.resolve(ready).then(function () {
      // guard: ignore a stale load if the user navigated away meanwhile
      if (state.trials[state.index] !== t) return;
      var rec;
      if (MODE === "acr") {
        rec = log("trial_shown", {
          trial: t.index,
          stimulus: t.stimulus.id,
          content: t.stimulus.content,
          codec: t.stimulus.codec,
          rate: t.stimulus.rate,
          practice: t.practice,
          repeat: t.repeat,
        });
      } else {
        rec = log("trial_shown", {
          trial: t.index,
          content: t.content,
          rate: t.rate,
          a: t.a.id,
          b: t.b.id,
          ref: refUrl || "",
          a_codec: t.a.codec,
          b_codec: t.b.codec,
          a_rate: t.a.rate,
          b_rate: t.b.rate,
          left: t.left,
          right: t.right,
          practice: t.practice,
          repeat: t.repeat,
        });
      }
      state.shown[t.index] = rec;
      $("status").textContent = t.practice ? "练习（不计入分析）" : "";
      state.t0 = performance.now();
      state.busy = false;
      state.phase = "trial";
      updateInspect();
    });
  }

  function rate(value) {
    if (state.phase !== "trial" || state.busy) return;
    var t = state.trials[state.index];
    var elapsed = performance.now() - state.t0;
    if (elapsed < MIN_VIEW_MS) {
      $("status").textContent = "请先观察图片，再打分";
      return;
    }
    state.responses[t.index] = value;
    log("response", {
      trial: t.index,
      stimulus: t.stimulus.id,
      rating: value,
      rt_ms: Math.round(elapsed),
      inspect_used: state.inspect.used,
    });
    state.busy = true;
    highlight(acrChips[value - 1]);
    setTimeout(advance, 150);
  }

  function choose(choice) {
    if (state.phase !== "trial" || state.busy) return;
    var t = state.trials[state.index];
    var elapsed = performance.now() - state.t0;
    if (elapsed < MIN_VIEW_MS) {
      $("status").textContent = "请先比较两张图，再选择";
      return;
    }
    state.responses[t.index] = choice;
    log("response", {
      trial: t.index,
      choice: choice,
      winner: C.pairWinner(t, choice),
      rt_ms: Math.round(elapsed),
      inspect_used: state.inspect.used,
    });
    state.busy = true;
    highlight(pairChips[choice]);
    setTimeout(advance, 150);
  }

  function advance() {
    state.busy = false;
    state.index += 1;
    if (state.index >= state.trials.length) { confirmFinish(); return; }
    if (state.index % BREAK_EVERY === 0) {
      showOverlay({
        title: "休息一下",
        lines: ["已完成一部分，可以活动一下眼睛。", "", "准备好后按空格继续。"],
        button: "继续",
        hint: "按空格 / 回车继续",
        action: showTrial,
      });
      return;
    }
    showTrial();
  }

  function confirmFinish() {
    state.phase = "confirm";
    state.busy = false;
    showOverlay({
      title: "确认完成",
      lines: [
        "你已完成全部 " + state.trials.length + " 题。",
        "",
        "点击「确认提交」后，结果 CSV 会自动下载；如果还想检查最后一题，点「返回上一题」。",
      ],
      button: "确认提交",
      altButton: "返回上一题",
      noKey: true,
      hint: "请点击「确认提交」完成；或点「返回上一题」检查最后一题（Esc）",
      action: finishSession,
      altAction: function () {
        state.index = state.trials.length - 1;
        showTrial();
      },
    });
  }

  function back() {
    if (state.phase !== "trial" || state.busy || state.index === 0) return;
    log("revisit", { trial: state.index });
    state.index -= 1;
    showTrial();
  }

  // ---------------------------------------------------------------- ACR start
  function buildCalibration() {
    var refs = state.manifest.stimuli().filter(function (s) { return s.isReference; });
    if (!refs.length) return Promise.resolve([]);
    var items = [{
      path: refs[0].path,
      title: "先看两张基准图（1/2）：原图",
      lines: ["这是原始无损图，代表「很好 5 分」的一端。", "", "接下来的评分都请以它为参照。"],
    }];
    var candidates = state.manifest.stimuli().filter(function (s) {
      return !s.isReference && !s.isAnchor;
    });
    if (!candidates.length) return Promise.resolve(items);
    var withBpp = candidates.filter(function (s) { return s.bpp !== null && isFinite(s.bpp); });
    if (withBpp.length) {
      withBpp.sort(function (a, b) { return a.bpp - b.bpp; });
      items.push({
        path: withBpp[0].path,
        title: "先看两张基准图（2/2）：压缩最明显",
        lines: ["这是本场码率最低的一张，代表「很差 1 分」的一端。", "", "正式开始时图片会随机出现，不会标注哪张是原图。"],
      });
      return Promise.resolve(items);
    }
    var sizes = candidates.map(function (s) {
      if (s.size !== null && isFinite(s.size) && s.size > 0) {
        return Promise.resolve({ s: s, size: s.size });
      }
      return fetch(s.path, { method: "HEAD", cache: "force-cache" })
        .then(function (r) {
          var len = Number(r.headers.get("content-length"));
          return { s: s, size: isFinite(len) && len > 0 ? len : Infinity };
        })
        .catch(function () { return { s: s, size: Infinity }; });
    });
    return Promise.all(sizes).then(function (list) {
      list.sort(function (a, b) { return a.size - b.size; });
      var worst = list[0].s;
      items.push({
        path: worst.path,
        title: "先看两张基准图（2/2）：压缩最明显",
        lines: ["这是压缩最严重的一张，代表「很差 1 分」的一端。", "", "正式开始时图片会随机出现，不会标注哪张是原图。"],
      });
      return items;
    });
  }

  function showCalibration(i) {
    if (i >= state.calibration.length) { showTrial(); return; }
    var item = state.calibration[i];
    log("calibration_shown", { stage: i + 1, image: item.path });
    showOverlay({
      title: item.title,
      lines: item.lines,
      image: item.path,
      button: "继续",
      hint: "看完后按空格 / 回车继续",
      action: function () { showCalibration(i + 1); },
    });
  }

  function startFlow() {
    if (MODE === "acr") {
      state.phase = "loading";
      buildCalibration().then(function (items) {
        state.calibration = items;
        if (items.length) showCalibration(0);
        else showTrial();
      });
    } else {
      showTrial();
    }
  }

  // ------------------------------------------------------------ form / session
  function showForm() {
    formView.classList.remove("hidden");
    studyView.classList.add("hidden");
    doneView.classList.add("hidden");
    state.phase = "form";
  }

  function submitForm() {
    var subject = $("subject-input").value.trim();
    if (!subject) {
      $("form-hint").textContent = "请先填写被试编号（用代号即可，例如 P01）。";
      $("subject-input").focus();
      return;
    }
    if (!$("consent-check").checked) {
      $("form-hint").textContent = "请先勾选「我了解…」这一项。";
      return;
    }
    try {
      var rawBk = localStorage.getItem(BACKUP_KEY);
      if (rawBk) {
        var bk = JSON.parse(rawBk);
        var whoBk = bk && bk.meta && bk.meta.subject ? String(bk.meta.subject) : "";
        var cntBk = countUniqueAnswers(bk && bk.events);
        if (cntBk > 0 && whoBk && whoBk !== subject) {
          $("form-hint").textContent =
            "本机还有被试「" + whoBk + "」的未完成进度（已完成 " + cntBk + " 题）。" +
            "请让 TA 点「继续上次」完成，或点「清除旧进度」后再用新编号开始。";
          return;
        }
      }
    } catch (e) { /* ignore */ }
    if (!state.preload.prefixReady || state.preload.prefixFailed.length) {
      $("form-hint").textContent = "前几题的图片还在预加载，请稍候再开始…";
      return;
    }
    var meta = {
      subject: subject,
      age: $("age-select").value,
      gender: $("gender-select").value,
      color_vision: $("color-select").value,
      vision: "",
      display: screen.width + "x" + screen.height + "@" + (window.devicePixelRatio || 1),
      notes: "consent=yes",
    };
    state.meta = meta;
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(function () {});
      }
    } catch (e) { /* ignore */ }

    formView.classList.add("hidden");
    studyView.classList.remove("hidden");
    doneView.classList.add("hidden");
    $("study-title").textContent =
      (MODE === "acr" ? "图像质量评分" : "图像画质对比") + (SESSION_ID ? " · 第 " + SESSION_ID + " 场" : "");
    $("hint").textContent =
      (MODE === "acr"
        ? "键盘 1–5 打分 · Backspace 返回 · "
        : "键盘 1 左图 / 2 差不多 / 3 右图 · Backspace 返回 · ") +
      (USE_LOUPE
        ? "鼠标移到图上弹出跟随的 1.5× 放大窗" + (MODE === "acr" ? "" : "（原图/左图/右图同步）")
        : "鼠标移到图上查看" + (MODE === "acr" ? "右侧" : "下方") + " 1.5× 检查窗") +
      " · F 全屏";

    log("session_start", {
      protocol: MODE,
      set: SET,
      session: SESSION_ID,
      subject: subject,
      meta: meta,
      manifest: MANIFEST_URL,
      manifest_sha256: null,
      n_trials: state.trials.length,
      repeat_frac: REPEAT_FRAC,
      practice_n: PRACTICE_N,
      seed: state.seed,
      screen: [screen.width, screen.height],
      fullscreen: document.fullscreenElement != null,
      viewport: [window.innerWidth, window.innerHeight],
      dpr: window.devicePixelRatio || 1,
    });

    showOverlay({
      title: "开始前",
      lines: MODE === "acr" ? ACR_INSTRUCTIONS : PAIR_INSTRUCTIONS,
      button: "开始",
      hint: "按空格 / 回车开始",
      action: startFlow,
    });
  }

  function restoreBackup(backup) {
    state.events = backup.events || [];
    state.meta = backup.meta || null;
    state.seed = Number(backup.seed) || state.seed;
    state.shown = {};
    state.responses = {};
    for (var i = 0; i < state.events.length; i++) {
      var rec = state.events[i];
      if (rec.event === "trial_shown") state.shown[Number(rec.trial)] = rec;
      else if (rec.event === "response") state.responses[Number(rec.trial)] = rec;
    }
    var lastShown = -1;
    Object.keys(state.shown).forEach(function (k) {
      lastShown = Math.max(lastShown, Number(k));
    });
    var resume = lastShown < 0 ? 0 : (state.responses[lastShown] !== undefined ? lastShown + 1 : lastShown);
    state.index = Math.min(resume, state.trials.length);
    formView.classList.add("hidden");
    studyView.classList.remove("hidden");
    doneView.classList.add("hidden");
    if (state.index >= state.trials.length) { confirmFinish(); return; }
    // re-show the current (or next) trial; overlay is hidden already
    showTrial();
  }

  function countUniqueAnswers(events) {
    var seen = {}, n = 0;
    (events || []).forEach(function (rec) {
      if (rec.event === "response") {
        var k = Number(rec.trial);
        if (!seen[k]) { seen[k] = true; n += 1; }
      }
    });
    return n;
  }

  function finishSession() {
    state.phase = "done";
    log("session_end", {
      completed: true,
      responses: Object.keys(state.responses).length,
      trials: state.trials.length,
    });
    try { localStorage.removeItem(BACKUP_KEY); } catch (e) { /* ignore */ }

    var result = CSV.sessionRows(state.events);
    state.doneCsv = CSV.rowsToCsv(result.rows);
    state.doneName = CSV.csvFileName(result.session);
    state.doneLog = CSV.jsonlText(state.events);
    state.doneLogName = "log_" + CSV.safeName(state.meta ? state.meta.subject : "anon") +
      "_" + MODE + "_" + CSV.stampFromIso(result.session.startedAt) + ".jsonl";

    CSV.download(state.doneName, "\ufeff" + state.doneCsv, "text/csv;charset=utf-8");

    studyView.classList.add("hidden");
    doneView.classList.remove("hidden");
    $("done-summary").textContent = "感谢参与！共完成 " + Object.keys(state.responses).length +
      " 个" + (MODE === "acr" ? "评分" : "比较") + "。结果文件已自动下载：";
    $("done-filename").textContent = state.doneName;
  }

  // --------------------------------------------------------------- keyboard
  document.addEventListener("keydown", function (e) {
    if (state.phase === "form") {
      if (e.key === "Enter" && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT")) {
        e.preventDefault();
        submitForm();
      }
      return;
    }
    if (!overlay.classList.contains("hidden")) {
      if (e.key === "Escape" && state.overlayAltAction) {
        e.preventDefault();
        closeOverlayAlt();
        return;
      }
      if (!state.overlayNoKey && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        if (state.overlayAction) closeOverlay();
      }
      return;
    }
    if (e.key === "f" || e.key === "F") {
      toggleFullscreen();
      return;
    }
    if (state.phase !== "trial") return;
    if (e.key === "Backspace") {
      e.preventDefault();
      back();
      return;
    }
    if (MODE === "acr") {
      if (/^[1-5]$/.test(e.key)) {
        e.preventDefault();
        rate(Number(e.key));
      }
    } else {
      if (e.key === "1") { e.preventDefault(); choose("left"); }
      else if (e.key === "2") { e.preventDefault(); choose("tie"); }
      else if (e.key === "3") { e.preventDefault(); choose("right"); }
    }
  });

  // ---------------------------------------------------------------- wiring
  $("overlay-btn").addEventListener("click", function () {
    if (state.overlayAction) closeOverlay();
  });
  $("overlay-btn2").addEventListener("click", function () {
    if (state.overlayAltAction) closeOverlayAlt();
  });
  ["acr-image", "ref-image", "left-image", "right-image"].forEach(function (id) {
    var el = $(id);
    if (!el) return;
    el.addEventListener("pointermove", function (e) { onInspectMove(el, e); });
    el.addEventListener("pointerleave", onInspectLeave);
  });
  window.addEventListener("resize", function () { if (state.phase === "trial") updateInspect(); });
  $("btn-start").addEventListener("click", submitForm);
  $("btn-cancel-form").addEventListener("click", function () {
    if (window.history.length > 1) window.history.back();
    else window.location.href = "index.html";
  });
  $("btn-download-csv").addEventListener("click", function () {
    if (state.doneCsv) CSV.download(state.doneName, "\ufeff" + state.doneCsv, "text/csv;charset=utf-8");
  });
  $("btn-download-log").addEventListener("click", function () {
    if (state.doneLog) CSV.download(state.doneLogName, state.doneLog, "application/x-ndjson;charset=utf-8");
  });
  $("btn-restore").addEventListener("click", function () {
    try {
      var raw = localStorage.getItem(BACKUP_KEY);
      if (!raw) return;
      var backup = JSON.parse(raw);
      var who = backup && backup.meta && backup.meta.subject ? String(backup.meta.subject) : "";
      var typed = $("subject-input").value.trim();
      if (who && typed !== who) {
        $("form-hint").textContent =
          "上次进度属于被试「" + who + "」。请先在编号栏填写相同的编号，再点「继续上次」；" +
          "如果是另一个人要测，请点「清除旧进度」后再开始。";
        $("subject-input").focus();
        return;
      }
      $("form-hint").textContent = "";
      restoreBackup(backup);
    } catch (e) {
      $("form-hint").textContent = "无法恢复上次进度，请重新开始。";
    }
  });
  $("btn-clear-restore").addEventListener("click", function () {
    try {
      var raw = localStorage.getItem(BACKUP_KEY);
      var who = "";
      if (raw) {
        var backup = JSON.parse(raw);
        who = backup && backup.meta && backup.meta.subject ? String(backup.meta.subject) : "";
      }
      var msg = "确定清除本机未完成的测试进度" + (who ? "（被试 " + who + "）" : "") + "？清除后无法恢复。";
      if (!window.confirm(msg)) return;
      localStorage.removeItem(BACKUP_KEY);
    } catch (e) { /* ignore */ }
    $("restore-box").classList.add("hidden");
    $("form-hint").textContent = "";
  });

  // ------------------------------------------------------------------- init
  async function init() {
    buildChips();
    if (USE_LOUPE && LOUPE) LOUPE.classList.add(MODE === "acr" ? "mode-acr" : "mode-pair");
    document.body.classList.toggle("loupe-mode", USE_LOUPE);
    $("form-title").textContent = MODE === "acr"
      ? "图像质量评分（ACR）" + (SESSION_ID ? " · 第 " + SESSION_ID + " 场 / 共 2 场" : "")
      : "图像画质对比（Pairwise）";
    var lead;
    if (SET === "demo") {
      lead = "演示模式：" + (MODE === "acr"
        ? "逐张展示图片，按 1–5 打分（整体质量）。"
        : "两张图并排，选择整体画质更好的一张（可判平局）。") +
        "共 6 " + (MODE === "acr" ? "题" : "组") + "，约 2 分钟。";
    } else if (MODE === "acr") {
      lead = "正式实验（第 " + SESSION_ID + " 场 / 共 2 场）：逐张展示图片，按 1–5 打分（整体质量）。本场 124 题，约 20–25 分钟。";
    } else {
      lead = "正式实验：两张图并排，选择整体画质更好的一张（可判平局）。共 113 组，约 15–18 分钟。";
    }
    $("form-lead").textContent = lead + " 请用电脑浏览器并保持全屏。";

    try {
      state.manifest = await C.loadManifest(MANIFEST_URL);
    } catch (err) {
      $("form-hint").textContent = "加载刺激清单失败：" + (err && err.message ? err.message : err);
      return;
    }
    if (SESSION_ID) {
      state.manifest.contents = state.manifest.contents.filter(function (c) { return c.session === SESSION_ID; });
      if (!state.manifest.contents.length) {
        $("form-hint").textContent = "该场次没有内容，请检查链接。";
        return;
      }
    }
    state.seed = URL_SEED !== null ? URL_SEED : C.pickSeed();
    console.log("[IQS] seed =", state.seed, "（复现时在 URL 加 ?seed=" + state.seed + "）");
    try {
      var rng = C.makeRng(state.seed);
      state.trials = MODE === "acr"
        ? C.buildAcrTrials(state.manifest, rng, { repeatFrac: REPEAT_FRAC, practiceN: PRACTICE_N })
        : C.buildPairwiseTrials(state.manifest, rng, { repeatFrac: REPEAT_FRAC, practiceN: PRACTICE_N });
    } catch (err) {
      $("form-hint").textContent = "生成试次失败：" + (err && err.message ? err.message : err);
      return;
    }

    startPreload();

    // restore offer
    try {
      var raw = localStorage.getItem(BACKUP_KEY);
      if (raw) {
        var backup = JSON.parse(raw);
        if (backup && backup.events && backup.events.length) {
          var answered = countUniqueAnswers(backup.events);
          if (answered > 0) {
            var who = backup.meta && backup.meta.subject ? backup.meta.subject : "未知";
            $("restore-text").textContent =
              "发现上次未完成的测试（被试 " + who + "，已完成 " + answered + " 题）。" +
              "继续请在编号栏填写相同编号后点「继续上次」。";
            $("restore-box").classList.remove("hidden");
          } else {
            localStorage.removeItem(BACKUP_KEY);
          }
        }
      }
    } catch (e) { /* ignore */ }

    showForm();
  }

  init();
})();

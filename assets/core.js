/* Core logic for the web study: manifest loading, seedable RNG, trial builders.
   Mirrors app/study_core.py: ACR (1-5, hidden references), pairwise (with ties,
   left/right randomised), hidden repeats and practice previews. No DOM access. */
(function (global) {
  "use strict";

  // Seedable PRNG (mulberry32). Same seed -> same trial order and L/R placement.
  function makeRng(seed) {
    let a = (seed >>> 0) || 1;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pickSeed() {
    if (global.crypto && global.crypto.getRandomValues) {
      const buf = new Uint32Array(1);
      global.crypto.getRandomValues(buf);
      const v = 1 + (buf[0] % 2147483645);
      return v;
    }
    return 1 + Math.floor(Math.random() * 2147483645);
  }

  function shuffle(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function sample(arr, n, rng) {
    const copy = arr.slice();
    shuffle(copy, rng);
    return copy.slice(0, Math.max(0, Math.min(n, copy.length)));
  }

  function normalizeManifest(raw, manifestUrl) {
    const base = manifestUrl.replace(/[^/]*$/, "");
    const contents = (raw.contents || []).map((entry) => {
      const contentId = String(entry.id);
      const stimuli = (entry.stimuli || []).map((item) => ({
        id: String(item.id),
        content: contentId,
        codec: String(item.codec),
        rate: String(item.rate === undefined ? "single" : item.rate),
        path: base + String(item.path),
        bpp: item.bpp === undefined || item.bpp === null ? null : Number(item.bpp),
        size: item.size === undefined || item.size === null ? null : Number(item.size),
        isAnchor: Boolean(item.is_anchor),
        isReference: Boolean(item.is_reference),
      }));
      return {
        id: contentId,
        session: entry.session === undefined || entry.session === null ? null : Number(entry.session),
        reference: entry.reference ? base + String(entry.reference) : null,
        stimuli: stimuli,
      };
    });
    return {
      url: manifestUrl,
      name: String(raw.name || manifestUrl.replace(/\.[^.]*$/, "")),
      protocol: String(raw.protocol || "any"),
      seed: Number(raw.seed || 0),
      notes: String(raw.notes || ""),
      contents: contents,
      stimuli: function () {
        return this.contents.flatMap(function (c) { return c.stimuli; });
      },
      byId: function () {
        const map = {};
        for (const s of this.stimuli()) map[s.id] = s;
        return map;
      },
    };
  }

  async function loadManifest(url) {
    const resp = await fetch(url, { cache: "no-cache" });
    if (!resp.ok) throw new Error("无法读取 manifest：" + url + "（HTTP " + resp.status + "）");
    const raw = await resp.json();
    return normalizeManifest(raw, url);
  }

  function buildAcrTrials(manifest, rng, opts) {
    opts = opts || {};
    const repeatFrac = opts.repeatFrac === undefined ? 0.1 : opts.repeatFrac;
    const practiceN = opts.practiceN === undefined ? 3 : opts.practiceN;
    const pool = manifest.stimuli().filter(function (s) { return !s.isAnchor; });
    if (!pool.length) throw new Error("manifest 中没有可评分的刺激");
    shuffle(pool, rng);
    const main = pool.slice();
    const nPractice = Math.max(0, Math.min(practiceN, main.length));
    const practice = nPractice ? sample(main, nPractice, rng) : [];
    const nRepeat = Math.min(Math.round(main.length * Math.max(0, repeatFrac)), main.length);
    const repeated = nRepeat ? sample(main, nRepeat, rng) : [];
    const entries = main.map(function (s) { return [s, false]; })
      .concat(repeated.map(function (s) { return [s, true]; }));
    shuffle(entries, rng);
    const trials = practice.map(function (s, i) {
      return { index: i, stimulus: s, practice: true, repeat: false };
    });
    const offset = trials.length;
    entries.forEach(function (pair, i) {
      trials.push({ index: offset + i, stimulus: pair[0], practice: false, repeat: pair[1] });
    });
    return trials;
  }

  function buildPairwiseTrials(manifest, rng, opts) {
    opts = opts || {};
    const repeatFrac = opts.repeatFrac === undefined ? 0.1 : opts.repeatFrac;
    const practiceN = opts.practiceN === undefined ? 3 : opts.practiceN;
    const crossRate = Boolean(opts.crossRate);
    const groups = {};
    for (const content of manifest.contents) {
      for (const s of content.stimuli) {
        if (s.isAnchor || s.isReference) continue;
        const keyRate = crossRate ? "*" : s.rate;
        const key = content.id + "\u0000" + keyRate;
        if (!groups[key]) groups[key] = { contentId: content.id, rate: keyRate, stimuli: [] };
        groups[key].stimuli.push(s);
      }
    }
    const pairs = [];
    const keys = Object.keys(groups).sort(function (x, y) { return x < y ? -1 : x > y ? 1 : 0; });
    for (const key of keys) {
      const g = groups[key];
      const ordered = g.stimuli.slice().sort(function (x, y) { return x.id < y.id ? -1 : x.id > y.id ? 1 : 0; });
      for (let i = 0; i < ordered.length; i++) {
        for (let j = i + 1; j < ordered.length; j++) {
          pairs.push({
            content: g.contentId,
            rate: crossRate ? "mixed" : g.rate,
            a: ordered[i],
            b: ordered[j],
          });
        }
      }
    }
    if (!pairs.length) throw new Error("manifest 中没有可比较的成对刺激（每个 content/rate 至少需要 2 个 codec）");
    shuffle(pairs, rng);
    const nPractice = Math.max(0, Math.min(practiceN, pairs.length));
    const practice = nPractice ? sample(pairs, nPractice, rng) : [];
    const main = pairs.slice();
    const nRepeat = Math.min(Math.round(main.length * Math.max(0, repeatFrac)), main.length);
    const repeated = nRepeat ? sample(main, nRepeat, rng) : [];
    const entries = main.map(function (p) { return [p, false]; })
      .concat(repeated.map(function (p) { return [p, true]; }));
    shuffle(entries, rng);
    function make(index, p, isPractice, isRepeat) {
      let left, right;
      if (rng() < 0.5) { left = p.a.id; right = p.b.id; } else { left = p.b.id; right = p.a.id; }
      return {
        index: index, content: p.content, rate: p.rate, a: p.a, b: p.b,
        left: left, right: right, practice: isPractice, repeat: isRepeat,
      };
    }
    const trials = practice.map(function (p, i) { return make(i, p, true, false); });
    const offset = trials.length;
    entries.forEach(function (pair, i) { trials.push(make(offset + i, pair[0], false, pair[1])); });
    return trials;
  }

  function pairWinner(trial, choice) {
    if (choice === "left") return trial.left;
    if (choice === "right") return trial.right;
    return null;
  }

  global.StudyCore = {
    makeRng: makeRng,
    pickSeed: pickSeed,
    shuffle: shuffle,
    sample: sample,
    loadManifest: loadManifest,
    normalizeManifest: normalizeManifest,
    buildAcrTrials: buildAcrTrials,
    buildPairwiseTrials: buildPairwiseTrials,
    pairWinner: pairWinner,
  };
})(window);

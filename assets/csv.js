/* CSV / JSONL export for the web study.
   Column set and row semantics mirror app/export_csv.py exactly, so the same
   merge_results.py / summarize.py analysis pipeline consumes web exports. */
(function (global) {
  "use strict";

  const COLUMNS = [
    "subject", "protocol", "age", "gender", "vision", "color_vision",
    "display", "notes", "completed", "n_trials", "n_responses", "started_at",
    "trial", "stimulus", "content", "codec", "rate", "repeat", "rating",
    "rt_ms", "a", "b", "a_codec", "b_codec", "left", "right", "choice", "winner",
  ];

  function escapeCell(value) {
    if (value === undefined || value === null) return "";
    const text = String(value);
    if (/[",\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  function rowsToCsv(rows) {
    const lines = [COLUMNS.join(",")];
    for (const row of rows) {
      lines.push(COLUMNS.map(function (c) { return escapeCell(row[c]); }).join(","));
    }
    return lines.join("\n") + "\n";
  }

  function readSession(events) {
    let meta = {};
    let protocol = "";
    let subject = "";
    let nTrials = 0;
    let startedAt = "";
    let completed = null;
    const shown = {};
    const responses = {};
    for (const rec of events || []) {
      const event = rec && rec.event;
      if (event === "session_start") {
        protocol = String(rec.protocol || "");
        subject = String(rec.subject || "");
        meta = rec.meta || {};
        nTrials = Number(rec.n_trials || 0) || 0;
        startedAt = String(rec.ts || "");
      } else if (event === "trial_shown") {
        shown[Number(rec.trial)] = rec;
      } else if (event === "response") {
        responses[Number(rec.trial)] = rec; // last answer wins
      } else if (event === "session_end") {
        completed = Boolean(rec.completed);
      }
    }
    return {
      protocol: protocol, subject: subject, meta: meta, nTrials: nTrials,
      startedAt: startedAt, completed: completed, shown: shown, responses: responses,
    };
  }

  function sessionRows(events) {
    const session = readSession(events);
    const meta = session.meta || {};
    const base = {
      subject: session.subject || meta.subject || "",
      protocol: session.protocol,
      age: meta.age || "",
      gender: meta.gender || "",
      vision: meta.vision || "",
      color_vision: meta.color_vision || "",
      display: meta.display || "",
      notes: meta.notes || "",
      completed: session.completed === null ? "" : (session.completed ? 1 : 0),
      n_trials: session.nTrials,
      n_responses: Object.keys(session.responses).length,
      started_at: session.startedAt,
    };
    const rows = [];
    const trialIds = Object.keys(session.responses).map(Number).sort(function (a, b) { return a - b; });
    for (const trial of trialIds) {
      const response = session.responses[trial];
      const shown = session.shown[trial];
      if (!shown || shown.practice) continue;
      const row = Object.assign({}, base, {
        trial: trial,
        stimulus: shown.stimulus || "",
        content: shown.content || "",
        codec: shown.codec || "",
        rate: shown.rate || "",
        repeat: shown.repeat ? 1 : 0,
        rt_ms: response.rt_ms === undefined ? "" : response.rt_ms,
      });
      if (session.protocol === "acr") {
        row.rating = response.rating === undefined ? "" : response.rating;
      } else {
        row.a = shown.a || "";
        row.b = shown.b || "";
        row.a_codec = shown.a_codec || "";
        row.b_codec = shown.b_codec || "";
        row.left = shown.left || "";
        row.right = shown.right || "";
        row.choice = response.choice || "";
        row.winner = response.winner || "";
      }
      rows.push(row);
    }
    return { rows: rows, info: base, session: session };
  }

  function safeName(text) {
    let cleaned = String(text || "").trim()
      .replace(/[^\p{L}\p{N}_.\-]+/gu, "_")
      .replace(/^[._]+|[._]+$/g, "");
    return cleaned || "anon";
  }

  function stampFromIso(iso) {
    const stamp = String(iso || "").slice(0, 19).replace(/[:T ]/g, "-");
    return stamp || "session";
  }

  function csvFileName(session) {
    const subject = safeName(session.subject || (session.meta && session.meta.subject) || "anon");
    const protocol = session.protocol || "study";
    return "result_" + subject + "_" + protocol + "_" + stampFromIso(session.startedAt) + ".csv";
  }

  function jsonlText(events) {
    return (events || []).map(function (e) { return JSON.stringify(e); }).join("\n") + "\n";
  }

  function download(filename, text, mime) {
    const blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  }

  global.StudyCsv = {
    COLUMNS: COLUMNS,
    rowsToCsv: rowsToCsv,
    sessionRows: sessionRows,
    readSession: readSession,
    safeName: safeName,
    stampFromIso: stampFromIso,
    csvFileName: csvFileName,
    jsonlText: jsonlText,
    download: download,
  };
})(window);

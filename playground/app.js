const $ = (id) => document.getElementById(id);

const els = {
  source: $("source"),
  example: $("example"),
  run: $("run"),
  exec: $("exec"),
  emit: $("emit"),
  check: $("check"),
  publish: $("publish"),
  status: $("status"),
  stamp: $("stamp"),
  error: $("error"),
  summary: $("summary"),
  health: $("health"),
  sourceHash: $("source-hash"),
  hashKind: $("hash-kind"),
  hashCopy: $("hash-copy"),
  seats: $("seats"),
  contractsCount: $("contracts-count"),
  contractsList: $("contracts-list"),
  contractsRefresh: $("contracts-refresh"),
  riderLink: $("rider-link"),
  notelogList: $("notelog-list"),
  criticList: $("critic-list"),
  notelogForm: $("notelog-form"),
  notelogInput: $("notelog-input"),
  criticForm: $("critic-form"),
  criticInput: $("critic-input"),
  criticSeverity: $("critic-severity"),
  criticCategory: $("critic-category"),
  bookRefresh: $("book-refresh"),
  agentSkill: $("agent-skill"),
  agentMessage: $("agent-message"),
  agentHost: $("agent-host"),
  agentRun: $("agent-run"),
  agentPropose: $("agent-propose"),
  agentAdopt: $("agent-adopt"),
  modePlay: $("mode-play"),
  modeBank: $("mode-bank"),
  modeAgent: $("mode-agent"),
  bankFrom: $("bank-from"),
  bankTo: $("bank-to"),
  bankPaste: $("bank-paste"),
  out: {
    py: $("out-py"),
    go: $("out-go"),
    js: $("out-js"),
    interp: $("out-interp"),
    lang: $("out-lang"),
    stdout: $("out-stdout"),
  },
  seatState: {
    py: $("seat-py-state"),
    go: $("seat-go-state"),
    js: $("seat-js-state"),
    interp: $("seat-interp-state"),
  },
  langPick: $("lang-pick"),
};

const GATE = ["py", "go", "js"];
const EMPTY = {
  py: "",
  go: "",
  js: "",
  interp: "",
  lang: "Emit or Run exactness to fill the catalog artifact.",
  log: "Check log appears after Check or Run exactness.",
};

let lastLangs = {};
let catalog = [];
let examples = [];
let running = false;
let mode = "play";
let lastProposeSource = "";
let liveHash = "";
let checkedHash = "";
let hashTimer = 0;
let lastStdout = { py: undefined, go: undefined, js: undefined, interp: undefined };
let lastErrors = {};
let lastExactness = "";

const DEFAULT_SOURCE = `# Compare three runtimes
def double(n: int) -> int do
    ret n * 2
end

say("Hello, CuNi")
say(double(21))
say(1 + 2 * 3)
`;

const BANK_SOURCE =
  "def add(a, b):\n    return a + b\n\nprint(add(2, 3))\n";


function actionButtons() {
  return [els.run, els.emit, els.check, els.exec, els.publish].filter(Boolean);
}

function setStatus(kind, text) {
  els.status.className = `badge ${kind}`;
  els.status.textContent = text;
}

function setStamp(kind, k, v) {
  if (!els.stamp) return;
  const prev = els.stamp.dataset.k;
  els.stamp.className = `stamp ${kind}`;
  els.stamp.dataset.k = k;
  els.stamp.innerHTML =
    `<span class="stamp-k">${esc(k)}</span>` +
    `<span class="stamp-v">${esc(v || "")}</span>`;
  if (prev !== k && (kind === "pass" || kind === "fail")) {
    els.stamp.classList.add("ink");
    window.setTimeout(() => els.stamp && els.stamp.classList.remove("ink"), 320);
  }
}

function setSummary(text, kind) {
  els.summary.textContent = text || "";
  els.summary.className = `summary mono${kind ? " " + kind : ""}`;
}

/** Concrete fix-its for type + exactness refusals. Never suggests approximate mode. */
function polishFixIt(msg) {
  const s = String(msg || "");
  if (!s) return s;
  if (/fix-it:/i.test(s)) return s;
  const hints = [];
  if (/undefined variable/i.test(s)) {
    hints.push("fix-it: declare it with `let name = …` or `mut name = …` before use (SPEC.md §6)");
  } else if (/undefined function/i.test(s)) {
    hints.push("fix-it: define `def name(...) -> T do … end` above the call, or check spelling");
  } else if (/unknown type/i.test(s)) {
    hints.push("fix-it: use a known type (`int`, `str`, `bool`, `float`, `list<T>`, `map<K,V>`, `opt<T>`) or a declared `typ`/`enum`");
  } else if (/expects \d+ argument/i.test(s)) {
    hints.push("fix-it: pass exactly the declared arity — no extra/missing args (exactness refuses silent coercion)");
  } else if (/declares `->|ret` value has type/i.test(s)) {
    hints.push("fix-it: change the `ret` expression or the `-> T` annotation so they match");
  } else if (/fallible/i.test(s) && /\?\?/.test(s) === false && /unwrap/i.test(s)) {
    hints.push("fix-it: unwrap with `??` or handle failure explicitly — bare fallible results are refused");
  } else if (/fallible/i.test(s)) {
    hints.push("fix-it: unwrap with `let x = f(…) ?? fallback` (SPEC.md §12) — bare fallible results are refused");
  } else if (/immutable|let`-bound|cannot assign/i.test(s)) {
    hints.push("fix-it: declare the binding `mut` if mutation is intended");
  } else if (/stdout diverged|exactness:\s*FAIL|exactness failed|catalog language/i.test(s)) {
    hints.push(
      "fix-it: remove `ext` host differences, avoid non-portable float printing, and keep integer/`say` paths identical — CuNi has no approximate mode"
    );
  } else if (/type error/i.test(s)) {
    hints.push("fix-it: resolve the type error above; exactness never runs on a refused program");
  }
  if (!hints.length) return s;
  return s.replace(/\s*$/, "") + "\n\n" + hints.join("\n");
}

function showError(msg) {
  if (!msg) {
    els.error.classList.add("hidden");
    els.error.textContent = "";
    return;
  }
  els.error.classList.remove("hidden");
  els.error.textContent = polishFixIt(msg);
}

function shortHash(h) {
  const s = (h || "").toString();
  return s.length > 16 ? s.slice(0, 12) + "…" : s || "—";
}

function hexHash(buf) {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256(text) {
  if (!window.crypto || !crypto.subtle) return "";
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return hexHash(buf);
}

function renderHash(h, kind) {
  liveHash = h || liveHash;
  if (els.sourceHash) {
    els.sourceHash.textContent = h || "—";
    els.sourceHash.title = h || "";
  }
  if (els.hashKind) {
    els.hashKind.textContent = kind || "live";
    els.hashKind.dataset.kind = kind || "live";
  }
}

async function refreshLiveHash() {
  const source = els.source.value;
  const h = await sha256(source);
  if (source !== els.source.value) return;
  if (!h) {
    renderHash("—", "live");
    return;
  }
  const kind =
    checkedHash && h === checkedHash
      ? "checked"
      : checkedHash
        ? "edited"
        : "live";
  renderHash(h, kind);
  if (checkedHash && h !== checkedHash && !running) {
    const k = (els.stamp && els.stamp.dataset.k) || "";
    if (k === "PASS" || k === "FAIL") {
      setStamp("stale", "STALE", "source edited");
      setStatus("idle", "edited");
    }
  }
}

function riderUrlFromHealth(j) {
  const u =
    (j && j.rider && (j.rider.remote_url || (j.rider.contracts && j.rider.contracts.url))) ||
    "";
  if (typeof u === "string" && u.startsWith("http")) {
    return u.replace(/\/api\/v0\/contracts\/?$/, "") || "https://agentrider.fly.dev";
  }
  return "https://agentrider.fly.dev";
}

function renderContracts(reg, health) {
  const countEl = els.contractsCount;
  const listEl = els.contractsList;
  const linkEl = els.riderLink;
  if (!listEl) return;
  const riderBase = riderUrlFromHealth(health);
  if (linkEl) {
    linkEl.href = riderBase;
    linkEl.title = `Open Agent-Rider (${riderBase})`;
  }
  const count = reg && typeof reg.count === "number" ? reg.count : 0;
  const contracts = (reg && Array.isArray(reg.contracts) && reg.contracts) || [];
  if (countEl) countEl.textContent = `(${count})`;
  if (!count || contracts.length === 0) {
    listEl.innerHTML =
      `<div class="book-empty">No registered contracts. Run exactness → <strong>Publish</strong> to register into Rider (local stub always; remote when healthy).</div>`;
    return;
  }
  const recent = contracts.slice(0, 8);
  listEl.innerHTML = recent
    .map((c) => {
      const id = (c && c.id) || "—";
      const hash = shortHash(c && c.sourceHash);
      const when = (c && c.registeredAt) || "—";
      const st = (c && c.status) || "registered";
      return (
        `<div class="contract-row" title="${esc(hash)}">` +
        `<span class="cid">${esc(id)}</span>` +
        `<span class="hash">${esc(hash)}</span>` +
        `<span class="when">${esc(when)}</span>` +
        `<span class="st">${esc(st)}</span>` +
        `</div>`
      );
    })
    .join("");
}

function fillLangPick(langs) {
  lastLangs = langs || {};
  const pick = els.langPick;
  if (!pick) return;
  const prev = pick.value;
  const emitted = Object.keys(lastLangs);
  const rows =
    catalog.length > 0
      ? catalog
      : emitted.sort().map((file) => ({ file, name: file, id: file.split(".")[0] }));
  if (rows.length === 0) return;
  pick.innerHTML = "";
  const gateIds = new Set(GATE);
  for (const row of rows) {
    const o = document.createElement("option");
    o.value = row.file;
    const gate = gateIds.has(row.id) ? " · gate" : "";
    o.textContent = `${row.name} (${row.id})${gate}`;
    pick.appendChild(o);
  }
  const files = rows.map((r) => r.file);
  pick.value = files.includes(prev)
    ? prev
    : files.find((n) => n === "py.py" || n.endsWith(".py")) || files[0];
  showPickedLang();
}

function showPickedLang() {
  if (mode === "bank") return;
  const key = els.langPick && els.langPick.value;
  const text =
    (key && lastLangs[key]) || lastLangs["py.py"] || lastLangs["out.py"] || "";
  if (els.out.lang) {
    els.out.lang.textContent = text || "";
    els.out.lang.dataset.empty = EMPTY.lang;
  }
}

async function loadLangCatalog() {
  try {
    const r = await fetch("/api/langs");
    const j = await r.json();
    catalog = j.langs || [];
    fillLangPick(lastLangs);
  } catch (e) {
    console.warn("langs catalog", e);
  }
}

function seatEl(id) {
  return document.getElementById(`seat-${id}`);
}

function fillSeatBody(id, text, fallback) {
  const el = els.out[id];
  if (!el) return;
  if (text === undefined || text === null) {
    el.textContent = "";
    el.dataset.empty = fallback;
    return;
  }
  el.textContent = text === "" ? "(empty)" : text;
}

function setSeatState(id, state, label) {
  const art = seatEl(id);
  if (art) art.dataset.state = state || "";
  if (els.seatState[id]) els.seatState[id].textContent = label;
}

function renderSeats(data) {
  const stdout = lastStdout;
  const errs = lastErrors;
  const present = GATE.map((k) => stdout[k]).filter((v) => v !== undefined);
  const allMatch =
    present.length === 3 && present.every((v) => v === present[0]);
  const anyDiverge =
    present.length >= 2 && present.some((v) => v !== present[0]);

  if (els.seats) {
    els.seats.classList.toggle("match", allMatch);
    els.seats.classList.toggle("diverge", Boolean(anyDiverge && !allMatch));
  }

  for (const k of GATE) {
    if (errs[k]) {
      fillSeatBody(k, `ERROR: ${errs[k]}`, EMPTY[k]);
      setSeatState(k, "error", "error");
    } else if (stdout[k] !== undefined) {
      fillSeatBody(k, stdout[k], EMPTY[k]);
      if (allMatch) setSeatState(k, "match", "match");
      else if (anyDiverge) setSeatState(k, "diverge", "diverge");
      else setSeatState(k, "ok", "stdout");
    } else {
      fillSeatBody(k, undefined, EMPTY[k]);
      setSeatState(k, "", "Waiting");
    }
  }

  if (errs.interp) {
    fillSeatBody("interp", `ERROR: ${errs.interp}`, EMPTY.interp);
    setSeatState("interp", "error", "fail");
  } else if (stdout.interp !== undefined) {
    fillSeatBody("interp", stdout.interp, EMPTY.interp);
    const matchesGate =
      allMatch && present[0] !== undefined && stdout.interp === present[0];
    setSeatState(
      "interp",
      "ok",
      matchesGate ? "matches seats" : "same answer, instant"
    );
  } else {
    fillSeatBody("interp", undefined, EMPTY.interp);
    setSeatState("interp", "", "Waiting");
  }

  if (els.out.stdout) {
    const parts = [];
    if (data && data.check_log) {
      parts.push("--- cuni check ---");
      parts.push(String(data.check_log).trim());
    } else if (data && data.phase === "exec" && data.check_log) {
      parts.push("--- cuni run ---");
      parts.push(String(data.check_log).trim());
    }
    els.out.stdout.textContent = parts.join("\n");
    els.out.stdout.dataset.empty = EMPTY.log;
  }
}

function setOutputs(data) {
  const phase = data.phase;
  if (phase !== "exec") {
    // Keep last emit artifacts when interpreter-only.
  }
  fillLangPick(data.langs || lastLangs);
  if (!data.langs || !Object.keys(data.langs).length) {
    if (els.out.lang && data.py) els.out.lang.textContent = data.py;
  }

  const stdout = data.stdout || {};
  const runErrs = data.run_errors || {};

  if (phase === "exec") {
    const interpOut =
      stdout.interp !== undefined
        ? stdout.interp
        : stdout.py !== undefined
          ? stdout.py
          : undefined;
    if (interpOut !== undefined) lastStdout.interp = interpOut;
    lastErrors.interp = runErrs.interp || runErrs.py || (data.ok ? "" : data.error || "");
    if (!lastErrors.interp) delete lastErrors.interp;
  } else if (phase === "run" || phase === "check" || stdout.py !== undefined || stdout.go !== undefined || stdout.js !== undefined) {
    for (const k of GATE) {
      if (stdout[k] !== undefined) lastStdout[k] = stdout[k];
      if (runErrs[k]) lastErrors[k] = runErrs[k];
      else if (stdout[k] !== undefined) delete lastErrors[k];
    }
    if (stdout.interp !== undefined) lastStdout.interp = stdout.interp;
  }

  if (data.source_hash) {
    checkedHash = data.source_hash;
    renderHash(data.source_hash, data.exactness === "PASS" || data.exactness === "FAIL" ? "checked" : "live");
  }

  lastExactness = data.exactness || lastExactness;
  renderSeats(data);
  showPickedLang();
}

function selectTab(name) {
  document.querySelectorAll(".tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.tab === name);
    t.setAttribute("aria-pressed", String(t.dataset.tab === name));
  });
  document.querySelectorAll(".code").forEach((p) => p.classList.remove("active"));
  if (name === "stdout") {
    $("out-stdout").classList.add("active");
  } else {
    $("out-lang").classList.add("active");
  }
}

function selectBook(name) {
  document.querySelectorAll(".book-tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.book === name);
    t.setAttribute("aria-pressed", String(t.dataset.book === name));
  });
  document.querySelectorAll(".book-panel").forEach((p) => p.classList.remove("active"));
  $(name === "notelog" ? "panel-notelog" : "panel-critic").classList.add("active");
}

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderNotelog(entries) {
  const list = [...(entries || [])].reverse();
  if (!list.length) {
    els.notelogList.innerHTML = `<div class="book-empty">No notes yet. Run exactness, Run, or add a note.</div>`;
    return;
  }
  els.notelogList.innerHTML = list
    .map(
      (e) => `
    <article class="book-entry kind-${esc(e.kind || "manual")}">
      <header>
        <time>${esc(e.ts || "")}</time>
        <span class="pill">${esc(e.kind || "manual")}</span>
      </header>
      <pre class="book-body">${esc(e.body || "")}</pre>
    </article>`
    )
    .join("");
}

function renderCritic(entries) {
  const list = [...(entries || [])].reverse();
  if (!list.length) {
    els.criticList.innerHTML = `<div class="book-empty">No critiques yet. Failures auto-log; add design notes anytime.</div>`;
    return;
  }
  els.criticList.innerHTML = list
    .map((e) => {
      const loc =
        e.line != null
          ? `main.cuni:${e.line}${e.col != null ? ":" + e.col : ""}`
          : "";
      return `
    <article class="book-entry sev-${esc(e.severity || "note")}">
      <header>
        <time>${esc(e.ts || "")}</time>
        <span class="pill sev">${esc(e.severity || "note")}</span>
        <span class="pill cat">${esc(e.category || "")}</span>
        <span class="pill src">${esc(e.source || "")}</span>
        ${loc ? `<span class="pill loc mono">${esc(loc)}</span>` : ""}
      </header>
      <pre class="book-body">${esc(e.body || "")}</pre>
    </article>`;
    })
    .join("");
}

async function refreshBooks() {
  try {
    const [n, c] = await Promise.all([
      fetch("/api/notelog").then((r) => r.json()),
      fetch("/api/criticbook").then((r) => r.json()),
    ]);
    renderNotelog(n.entries);
    renderCritic(c.entries);
  } catch (e) {
    console.warn("books refresh", e);
  }
}

async function loadHealth() {
  try {
    const [r, regR] = await Promise.all([
      fetch("/api/health"),
      fetch("/api/rider/registered").catch(() => null),
    ]);
    const j = await r.json();
    let reg = null;
    let regCount = null;
    if (regR && regR.ok) {
      try {
        reg = await regR.json();
        if (reg && typeof reg.count === "number") regCount = reg.count;
      } catch (_) {
        /* ignore */
      }
    }
    if (!j.ok) {
      els.health.textContent = `toolchain: cuni missing — ${j.error || "build with cargo"}`;
      renderContracts(reg || { count: 0, contracts: [] }, j);
      return;
    }
    const riderBase = riderUrlFromHealth(j);
    const remoteBit =
      j.rider && j.rider.remote
        ? `rider remote: on`
        : j.rider
          ? `rider remote: off`
          : null;
    const gate = Array.isArray(j.exactness_gate) ? j.exactness_gate.join("/") : "py/go/js";
    const parts = [
      `cuni: ok`,
      `gate: ${gate}`,
      `py: ${j.python ? "ok" : "missing"}`,
      `go: ${j.go ? "ok" : "missing"}`,
      `js: ${j.node ? "ok" : "missing"}`,
      `notes: ${j.books?.notelog ?? 0}`,
      `critiques: ${j.books?.critic ?? 0}`,
    ];
    if (regCount != null) parts.push(`registered: ${regCount}`);
    else if (j.rider) parts.push(`rider: ${j.rider.register ? "ok" : "off"}`);
    if (remoteBit) parts.push(remoteBit);
    parts.push(`langs: ${j.lang_count ?? 53}`);
    els.health.textContent = parts.join(" · ");
    if (els.riderLink) {
      els.riderLink.href = riderBase;
    }
    renderContracts(reg || { count: 0, contracts: [] }, j);
  } catch (e) {
    els.health.textContent = `health check failed: ${e}`;
    renderContracts({ count: 0, contracts: [] }, null);
  }
}

async function loadExamples() {
  const r = await fetch("/api/examples");
  const j = await r.json();
  examples = j.examples || [];
  els.example.innerHTML = "";
  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = "Starter program";
  els.example.appendChild(blank);
  for (const ex of examples) {
    const o = document.createElement("option");
    o.value = ex.id;
    o.textContent = ex.name;
    els.example.appendChild(o);
  }
  paintSource();
  void refreshLiveHash();
}

function applyVerdict(data) {
  const phase = data.phase;
  const hashBit = data.source_hash ? ` · ${shortHash(data.source_hash)}` : "";

  if (phase === "emit" && data.ok) {
    setStamp("pass", "EMIT", "catalog");
    setStatus("pass", "emit ok");
    showError("");
    setSummary((data.summary || "emit: ok") + hashBit, "pass");
    selectTab("lang");
    return;
  }
  if (phase === "exec") {
    if (data.ok) {
      setStamp("run", "RUN", "interpreter");
      setStatus("pass", "run ok");
      showError("");
      setSummary(
        (data.summary || "run: ok (interpreter, same stdout)") +
          " — not a substitute for exactness" +
          hashBit,
        "run"
      );
      selectTab("stdout");
    } else {
      setStamp("fail", "RUN", "fail");
      setStatus("fail", "run fail");
      showError(data.error || data.summary || "cuni run failed");
      setSummary((data.summary || "run: fail (interpreter)") + hashBit, "fail");
      selectTab("stdout");
      selectBook("critic");
    }
    return;
  }
  if (phase === "emit" || phase === "compile") {
    setStamp("fail", "FAIL", "emit");
    setStatus("fail", "emit error");
    showError(data.error || data.summary || "emit failed");
    setSummary((data.summary || "emit failed") + hashBit, "fail");
    selectTab("stdout");
    selectBook("critic");
    return;
  }
  if (data.exactness === "PASS") {
    setStamp("pass", "PASS", "exactness");
    setStatus("pass", "exactness PASS");
    showError("");
    setSummary((data.summary || "exactness: PASS") + hashBit, "pass");
    return;
  }
  if (data.exactness === "FAIL") {
    setStamp("fail", "FAIL", "exactness");
    setStatus("fail", "exactness FAIL");
    showError(data.error || data.summary || "exactness failed");
    setSummary((data.summary || "exactness: FAIL") + hashBit, "fail");
    selectTab("stdout");
    selectBook("critic");
    return;
  }
  setStamp("idle", "IDLE", "no verdict");
  setStatus(data.ok ? "pass" : "fail", data.ok ? "ok" : "error");
  setSummary(data.summary || "", data.ok ? "pass" : "fail");
}

async function invoke(path, label) {
  const revision = viewRevision;
  if (running) return;
  running = true;
  actionButtons().forEach((b) => {
    b.disabled = true;
  });
  setStatus("run", `${label}…`);
  setStamp("run", "…", label);
  showError("");
  setSummary("");
  if (path === "/api/run" || path === "/api/check") {
    lastStdout.py = lastStdout.go = lastStdout.js = undefined;
    lastErrors = { ...lastErrors };
    delete lastErrors.py;
    delete lastErrors.go;
    delete lastErrors.js;
    renderSeats({});
  } else if (path === "/api/exec") {
    lastStdout.interp = undefined;
    delete lastErrors.interp;
    renderSeats({});
  }

  try {
    const r = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: els.source.value }),
    });
    const data = await r.json();
    if (revision !== viewRevision) return;
    if (!r.ok && !data.phase) throw new Error(data.error || `HTTP ${r.status}`);
    setOutputs(data);
    applyVerdict(data);
    await refreshBooks();
    void loadHealth();
  } catch (e) {
    if (revision !== viewRevision) return;
    setStatus("fail", "error");
    setStamp("fail", "FAIL", "request");
    showError(String(e));
    setSummary("request failed", "fail");
  } finally {
    running = false;
    actionButtons().forEach((b) => {
      b.disabled = false;
    });
    void refreshLiveHash();
  }
}

function setMode(next) {
  if (mode !== next) {
    viewRevision++;
    drafts[mode] = els.source.value;
    els.source.value = drafts[next];
    els.source.setSelectionRange(0,0);
    mode = next;
    checkedHash = "";
    lastLangs = {};
    lastStdout = {};
    lastErrors = {};
    lastExactness = "";
    els.out.lang.textContent = els.out.stdout.textContent = "";
    renderSeats({});
    setStamp("idle","IDLE","no check");
    setStatus("idle","idle");
    setSummary("");
    showError("");
    selectTab("lang");
    paintSource();
    void refreshLiveHash();
  }
  document.querySelector(".tab-lang").hidden = mode === "bank";
  els.modePlay.classList.toggle("hidden", next !== "play");
  if (els.modeBank) els.modeBank.classList.toggle("hidden", next !== "bank");
  els.modeAgent.classList.toggle("hidden", next !== "agent");
}

async function bankPaste() {
  const revision = viewRevision;
  if (running) return;
  running = true;
  actionButtons().forEach((b) => {
    b.disabled = true;
  });
  if (els.bankPaste) els.bankPaste.disabled = true;
  setStatus("run", "bank…");
  setStamp("run", "…", "bank");
  showError("");
  try {
    const r = await fetch("/api/bank", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: els.source.value,
        from: (els.bankFrom && els.bankFrom.value) || "py",
        to: (els.bankTo && els.bankTo.value) || "js",
      }),
    });
    const data = await r.json();
    if (revision !== viewRevision) return;
    setSummary(data.summary || data.error || "", data.ok ? "pass" : "fail");
    if (els.out.lang) els.out.lang.textContent = data.artifact || "";
    selectTab("lang");
    if (data.ok) {
      setStamp("pass", "PASS", "bank");
      setStatus("pass", "bank PASS");
      if (data.source_hash) renderHash(data.source_hash, "checked");
    } else {
      setStamp("fail", "FAIL", "bank");
      setStatus("fail", "bank refuse");
      showError(data.error || "bank refuse");
    }
  } catch (e) {
    if (revision !== viewRevision) return;
    setStamp("fail", "FAIL", "bank");
    showError(String(e));
  } finally {
    running = false;
    actionButtons().forEach((b) => {
      b.disabled = false;
    });
    if (els.bankPaste) els.bankPaste.disabled = false;
  }
}

async function loadAgentSkills() {
  try {
    const r = await fetch("/api/agent/skills");
    const j = await r.json();
    if (!j.ok && !j.skills) {
      els.agentSkill.innerHTML = `<option value="">(agent pack offline)</option>`;
      return;
    }
    els.agentSkill.innerHTML = "";
    for (const s of j.skills || []) {
      const o = document.createElement("option");
      o.value = s.id;
      o.textContent = `${s.id} — ${s.description || s.entry}`;
      els.agentSkill.appendChild(o);
    }
  } catch (e) {
    els.agentSkill.innerHTML = `<option value="">(failed to load)</option>`;
  }
}

async function agentRun() {
  const revision = viewRevision;
  if (running) return;
  running = true;
  els.agentRun.disabled = true;
  setStatus("run", "agent…");
  setStamp("run", "…", "agent");
  showError("");
  try {
    const r = await fetch("/api/agent/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        skill: els.agentSkill.value || undefined,
        message: els.agentMessage.value || "",
        host: els.agentHost.value || "py",
      }),
    });
    const data = await r.json();
    if (revision !== viewRevision) return;
    if (data.source && mode === "agent") { els.source.value = data.source; paintSource(); }
    setOutputs({
      phase: "run",
      py: data.py,
      go: data.go,
      js: data.js,
      stdout: { py: data.stdout, go: data.stdout, js: data.stdout },
      exactness: data.exactness,
      source_hash: data.source_hash,
      check_log:
        (data.check_log || "") +
        (data.host_tool
          ? "\n--- host tool ---\n" + JSON.stringify(data.host_tool, null, 2)
          : "") +
        (data.run_error ? "\n--- run error ---\n" + data.run_error : ""),
    });
    await refreshBooks();
    void refreshLiveHash();
    if (data.ok && data.exactness === "PASS") {
      setStamp("pass", "PASS", `skill ${data.skill || ""}`.trim());
      setStatus("pass", `agent ${data.skill}`);
      setSummary(data.summary || "skill PASS", "pass");
      selectTab("stdout");
    } else {
      setStamp("fail", "FAIL", "agent");
      setStatus("fail", "agent refused");
      {
        const raw = data.error || data.summary || "agent refused";
        const hint = /busy|concurrent/i.test(String(raw))
          ? " — server busy (soft limit: max concurrent runs); retry shortly"
          : /timeout/i.test(String(raw))
            ? " — timed out; try a shorter speech or retry"
            : /exactness|FAIL/i.test(String(raw))
              ? " — exactness gate refused the generated law"
              : "";
        showError(String(raw) + hint);
      }
      setSummary(data.summary || "FAIL", "fail");
      selectTab("stdout");
      selectBook("critic");
    }
  } catch (e) {
    if (revision !== viewRevision) return;
    setStatus("fail", "error");
    setStamp("fail", "FAIL", "request");
    showError(String(e));
  } finally {
    running = false;
    els.agentRun.disabled = false;
    void loadHealth();
  }
}

async function agentPropose() {
  const revision = viewRevision;
  if (running) return;
  running = true;
  setStatus("run", "propose…");
  setStamp("run", "…", "propose");
  showError("");
  lastProposeSource = els.source.value;
  try {
    const r = await fetch("/api/agent/propose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: els.source.value }),
    });
    const data = await r.json();
    if (revision !== viewRevision) return;
    await refreshBooks();
    if (revision !== viewRevision) return;
    setOutputs({
      phase: "check",
      py: "",
      go: "",
      js: "",
      stdout: {},
      exactness: data.ok ? "PASS" : "FAIL",
      check_log: data.check_log || data.error || "",
    });
    if (data.ok) {
      setStamp("pass", "PASS", "propose");
      setStatus("pass", "propose PASS");
      setSummary(
        `quarantine ${data.quarantine_id} — exactness PASS (adopt optional)`,
        "pass"
      );
    } else {
      setStamp("fail", "FAIL", "propose");
      setStatus("fail", "propose FAIL");
      showError(data.error || data.summary || "exactness FAIL — not a citizen");
      setSummary(data.summary || "refuse", "fail");
      selectBook("critic");
    }
    selectTab("stdout");
  } catch (e) {
    if (revision !== viewRevision) return;
    setStatus("fail", "error");
    setStamp("fail", "FAIL", "request");
    showError(String(e));
  } finally {
    running = false;
    void loadHealth();
  }
}

async function agentAdopt() {
  const revision = viewRevision;
  if (running) return;
  const source = els.source.value || lastProposeSource;
  const name = prompt("Adopt skill name (alnum/_):", "my_skill");
  if (!name) return;
  running = true;
  setStatus("run", "adopt…");
  try {
    const r = await fetch("/api/agent/adopt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, name }),
    });
    const data = await r.json();
    if (revision !== viewRevision) return;
    await refreshBooks();
    if (revision !== viewRevision) return;
    if (data.adopted) {
      setStamp("pass", "PASS", "adopted");
      setStatus("pass", "adopted");
      setSummary(`adopted ${data.meta?.name} — citizen`, "pass");
    } else {
      setStamp("fail", "FAIL", "not adopted");
      setStatus("fail", "not adopted");
      showError(data.error || "exactness FAIL — refuse adopt");
      setSummary(data.error || "refuse adopt", "fail");
    }
  } catch (e) {
    showError(String(e));
  } finally {
    running = false;
    void loadHealth();
  }
}

/** Trigger browser download of publish metadata (.publish.json). */
function downloadPublishJson(meta, storedName) {
  if (!meta || typeof meta !== "object") return;
  const name =
    (typeof storedName === "string" && storedName.endsWith(".publish.json") && storedName) ||
    `${(meta.sourceHash || "meta").toString().slice(0, 16)}.publish.json`;
  const blob = new Blob([JSON.stringify(meta, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function publishToRider() {
  const revision = viewRevision;
  if (running) return;
  running = true;
  actionButtons().forEach((b) => {
    b.disabled = true;
  });
  setStatus("run", "publishing");
  setStamp("run", "…", "publish");
  showError("");
  try {
    const r = await fetch("/api/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: els.source.value }),
    });
    const data = await r.json();
    if (revision !== viewRevision) return;
    if (!r.ok || !data.ok) {
      setStamp("fail", "FAIL", "publish");
      setStatus("fail", "publish refused");
      showError(data.error || data.exactness || "publish failed");
      setSummary(data.exactness || data.error || "FAIL", "fail");
      return;
    }
    setStamp("pass", "PASS", "published");
    setStatus("pass", "published");
    const h = (data.meta && data.meta.sourceHash) || "";
    if (h) {
      checkedHash = h;
      renderHash(h, "checked");
    }
    const reg = data.registration || {};
    const regBit = reg.id
      ? ` · registered ${reg.id}${reg.idempotent ? " (idempotent)" : ""}`
      : "";
    setSummary(
      `publish OK · ${shortHash(h)} · ${data.stored || "meta"}${regBit} · download started`,
      "pass"
    );
    showError("");
    if (data.meta) downloadPublishJson(data.meta, data.stored);
    if (els.out.lang) {
      els.out.lang.textContent = data.meta ? JSON.stringify(data.meta, null, 2) : "";
    }
    if (els.out.stdout) {
      els.out.stdout.textContent =
        (h ? `source_hash ${h}\n` : "") +
        (reg.id
          ? `rider stub registered id=${reg.id} — GET /api/rider/registered`
          : data.next || "publish metadata downloaded");
    }
    selectTab("lang");
    await refreshBooks();
  } catch (e) {
    if (revision !== viewRevision) return;
    setStatus("fail", "error");
    setStamp("fail", "FAIL", "request");
    showError(String(e));
  } finally {
    running = false;
    actionButtons().forEach((b) => {
      b.disabled = false;
    });
    void loadHealth();
  }
}

function wire() {
  if (els.bankPaste) {
    els.bankPaste.addEventListener("click", () => void bankPaste());
  }
  els.run.addEventListener("click", () => void invoke("/api/run", "exactness"));
  if (els.exec) {
    els.exec.addEventListener("click", () => void invoke("/api/exec", "interpreter"));
  }
  els.emit.addEventListener("click", () => void invoke("/api/emit", "emitting"));
  els.check.addEventListener("click", () => void invoke("/api/check", "checking"));
  if (els.publish) {
    els.publish.addEventListener("click", () => void publishToRider());
  }
  els.source.addEventListener("keydown", (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
      ev.preventDefault();
      if (mode === "agent") void agentRun();
      else if (mode === "bank") void bankPaste();
      else void invoke("/api/run", "exactness");
    }
  });
  els.source.addEventListener("input", () => {
    window.clearTimeout(hashTimer);
    hashTimer = window.setTimeout(() => void refreshLiveHash(), 280);
  });
  els.example.addEventListener("change", () => {
    const id = els.example.value;
    if (!id) {
      els.source.value = DEFAULT_SOURCE;
    } else {
      const ex = examples.find((e) => e.id === id);
      if (ex) els.source.value = ex.source;
    }
    els.source.setSelectionRange(0,0);
    void refreshLiveHash();
  });
  document.querySelectorAll(".tab").forEach((t) => {
    t.addEventListener("click", () => selectTab(t.dataset.tab));
  });
  if (els.langPick) {
    els.langPick.addEventListener("change", () => {
      showPickedLang();
      selectTab("lang");
    });
  }
  document.querySelectorAll(".book-tab").forEach((t) => {
    t.addEventListener("click", () => selectBook(t.dataset.book));
  });
  els.bookRefresh.addEventListener("click", () => void refreshBooks());
  if (els.contractsRefresh) {
    els.contractsRefresh.addEventListener("click", () => void loadHealth());
  }
  if (els.hashCopy) {
    els.hashCopy.addEventListener("click", async () => {
      const h = await sha256(els.source.value);
      if (!h || h === "—") return;
      try {
        await navigator.clipboard.writeText(h);
        els.hashCopy.textContent = "Copied";
        window.setTimeout(() => {
          els.hashCopy.textContent = "Copy";
        }, 1200);
      } catch (_) {
        notifyUser("Clipboard unavailable. Select the source hash to copy it.");
      }
    });
  }

  els.agentRun.addEventListener("click", () => void agentRun());
  els.agentPropose.addEventListener("click", () => void agentPropose());
  els.agentAdopt.addEventListener("click", () => void agentAdopt());
  els.agentMessage.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      void agentRun();
    }
  });

  els.notelogForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = els.notelogInput.value.trim();
    if (!body) return;
    await fetch("/api/notelog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    els.notelogInput.value = "";
    await refreshBooks();
    void loadHealth();
  });

  els.criticForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = els.criticInput.value.trim();
    if (!body) return;
    await fetch("/api/criticbook", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        body,
        severity: els.criticSeverity.value,
        category: els.criticCategory.value,
      }),
    });
    els.criticInput.value = "";
    await refreshBooks();
    void loadHealth();
    selectBook("critic");
  });
}

function initEmpty() {
  fillSeatBody("py", undefined, EMPTY.py);
  fillSeatBody("go", undefined, EMPTY.go);
  fillSeatBody("js", undefined, EMPTY.js);
  fillSeatBody("interp", undefined, EMPTY.interp);
  if (els.out.lang) els.out.lang.dataset.empty = EMPTY.lang;
  if (els.out.stdout) els.out.stdout.dataset.empty = EMPTY.log;
  setStamp("idle", "IDLE", "no check");
}

// Each arm has its own address. Studio and Bank share the hosted editor.
const repo = "https://github.com/Slid-Phi-Labs/CuNIverse/blob/master/";
const arms = {
  studio: ["Studio", "Write CuNi and compare the output across Python, Go and JavaScript.", "playground/README.md"],
  bank: ["Bank", "Translate Python or CuNi and verify the result against the original.", "docs/BANK.md"],
  in: ["Kingdom / In", "Import a program into CuNi and check its behavior.", "docs/KINGDOM.md",
    "Import source", "Pick the source language and put your file in the current directory.", "",
    "The compiler accepts supported language subsets and refuses unsupported constructs. Check the resulting main.cuni before using it.", "exactness"],
  agent: ["Agent", "Run a skill or propose a law for exactness review.", "examples/agent/README.md"],
  audit: ["Audit", "Check an implementation against a financial law and file a signed receipt.", "docs/FINANCIAL.md",
    "Prepare an audit", "Download your Studio law as main.cuni. Put it beside the implementation and use your existing local signing key.",
    "cuni audit main.cuni --against implementation.py --signer auditor-name.key --out receipt.json",
    "Run the command in your project directory. A pass or a refusal produces a receipt. Keep the signing key on your machine.", "transparency"],
  onchain: ["Onchain", "Generate a contract and its runnable logic reference.", "docs/ONCHAIN.md",
    "Choose a chain profile", "Download your Studio source, then run these commands with the CuNi CLI.",
    "", "The first command emits the contract shell. The second emits the reference for the logic core. Check the shell separately with the chain’s toolchain before deployment.", "exactness"],
  exactness: ["Exactness", "Check whether each runtime produces identical output.", "exactness/README.md",
    "Compare runtime output", "Select runtimes installed on your computer and download the current Studio source.",
    "", "Review the output for each runtime. A missing toolchain cannot establish agreement. For a hosted comparison, return to Studio and choose Run exactness.", "studio"],
  transparency: ["Transparency", "Verify that a signed receipt appears in the public log.", "transparency/README.md",
    "Verify a receipt", "From a CuNIverse checkout, place receipt.json in the transparency directory and run the verifier locally.",
    "cd transparency\n./verify.sh receipt.json",
    "The verifier checks the signature and inclusion proof. Inclusion confirms that the receipt was recorded. It does not establish the truth of its claim.", "audit"],
  tap: ["Tap", "Install the CuNi compiler and use the same tools from your terminal.", "homebrew/README.md",
    "Install CuNi", "Choose the package manager you use locally.",
    "", "Run the version check to confirm that your shell can find the compiler. You can then check a file downloaded from Studio.", "exactness"],
};
const profiles = {
  "ink! · Polkadot": ["ink","rs","rs"], "Move · Aptos / Sui": ["move","move","py"],
  "Vyper · EVM": ["vyper","vy","py"], "Cairo · Starknet": ["cairo","cairo","py"],
  "Clarity · Stacks": ["clarity","clar","py"], "Cadence · Flow": ["cadence","cdc","py"],
};
function buildTool(key) {
  const [, , doc, title, intro, command, notes, next] = arms[key];
  $("tool-title").textContent = title;
  $("tool-intro").textContent = intro;
  $("tool-notes").textContent = notes;
  $("tool-doc").href = repo + doc;
  $("tool-next").href = "#" + next;
  $("tool-next").textContent = "Open " + arms[next][0] + " →";
  $("save-source").hidden = !["audit","exactness","onchain"].includes(key);
  const opts = $("tool-options"), code = $("tool-command");
  opts.replaceChildren();
  code.textContent = command;
  function choose(name, values, makeCommand) {
    const select = document.createElement("select");
    select.setAttribute("aria-label",name);
    for (const value of values) select.add(new Option(value,value));
    opts.append(select);
    const update = () => { code.textContent = makeCommand(select.value); };
    select.addEventListener("change",update);
    update();
  }
  if (key === "onchain") choose("Chain profile",Object.keys(profiles),value => {
    const [flag,ext,ref] = profiles[value];
    return `cuni main.cuni --emit-${flag} contract.${ext}\ncuni main.cuni --emit-${flag}-ref reference.${ref}`;
  });
  if (key === "in") choose("Source file extension",["py","go","js","ts","c","cpp","rs","awk","pl","sh","sql","wat"],
    ext => `cuni ingest source.${ext} -o main.cuni\ncuni check main.cuni --only py,go,js`);
  if (key === "tap") choose("Install method",["Homebrew","Cargo"],value =>
    (value === "Homebrew" ? "brew install ceedot-rock/cuni/cuni" : "cargo install cuni") + "\ncuni version");
  if (key === "exactness") {
    const update = () => {
      const ids = [...opts.querySelectorAll("input:checked")].map(el => el.value);
      code.textContent = ids.length ? "cuni check main.cuni --only " + ids.join(",") : "Select a runtime.";
      $("copy-command").disabled = !ids.length;
    };
    for (const [id,name] of Object.entries({py:"Python",go:"Go",js:"JavaScript",rs:"Rust",c:"C",cpp:"C++"})) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = id;
      box.checked = GATE.includes(id);
      box.addEventListener("change",update);
      label.append(box,name);
      opts.append(label);
    }
    update();
  } else $("copy-command").disabled = false;
}

const paths = {
  studio:"M3 4h18v16H3z M3 9h18M7 6.5h.1M10 6.5h.1M7 13l2.5 2-2.5 2M12 17h4",
  bank:"M2 9l10-6 10 6H2zm2 11h16M6 12v5m6-5v5m6-5v5",
  audit:"M6 5H4v16h16V5h-3 M9 3h6v4H9z M8 14l3 3 5-6",
  onchain:"M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  exactness:"M12 2l8 3v6c0 5-3 8-8 11-5-3-8-6-8-11V5z M8.5 11.5l2.5 2.5 5-5",
  transparency:"M2 12Q12-4 22 12Q12 28 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  tap:"M3 4h18v16H3z M7 9l3 3-3 3m6 0h4",
  in:"M3 12h12m-5-5 5 5-5 5M15 4h5v16h-5",
  agent:"M4 8h16v12H4zM12 4v4M10 4h4M8 13v2m8-2v2M2 12v4m20-4v4",
  book:"M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  file:"M5 3h9l5 5v13H5z M14 3v6h5M9 13h6m-6 4h5",
  external:"M6 18 18 6M7 6h11v11", code:"M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  grid:"M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  copy:"M8 8h12v13H8zM4 16V3h11", download:"M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
  upload:"M12 16V3M7 8l5-5 5 5M4 16v5h16v-5", play:"M6 4l13 8-13 8z",
  check:"M4 12l5 5L20 6",menu:"M3 6h18M3 12h18M3 18h18",
};
function drawIcons() {
  document.querySelectorAll("[data-icon]").forEach(el => {
    el.setAttribute("aria-hidden","true");
    el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[el.dataset.icon]}"/></svg>`;
  });
}

let viewRevision = 0;
const drafts = { play: DEFAULT_SOURCE, bank: BANK_SOURCE, agent: DEFAULT_SOURCE };

const menuButton = document.querySelector(".mobile-nav");
function openMenu(open) {
  menuButton.setAttribute("aria-expanded", String(open));
  $("navigation").classList.toggle("open",open);
}
function showArm(focus = false) {
  const hash = location.hash.slice(1);
  const jump = hash === "notelog" || hash === "registered-contracts";
  const key = Object.hasOwn(arms,hash) ? hash : "studio";
  const [title,desc,doc] = arms[key];
  const tool = arms[key].length > 3;
  document.title = "CuNi " + title + " · Slid Phi Labs";
  $("crumb").textContent = $("arm-title").textContent = title;
  $("arm-description").textContent = desc;
  $("guide").href = repo + doc;
  $("arm-tool").hidden = !tool;
  $("desk").hidden = tool;
  document.querySelectorAll("[data-arm]").forEach(a => {
    if (a.dataset.arm === (jump ? hash : key)) a.setAttribute("aria-current","page");
    else a.removeAttribute("aria-current");
  });
  if (tool) buildTool(key);
  else setMode(key === "studio" ? "play" : key);
  openMenu(false);
  if (jump) {
    if (hash === "notelog") selectBook("notelog");
    const target = hash === "notelog" ? $("books") : $("registered-contracts");
    target.scrollIntoView({block:"start"});
    target.querySelector("button").focus({preventScroll:true});
  } else if (focus) {
    window.scrollTo(0,0);
    $("workspace").focus({preventScroll:true});
  }
}

function syncScroll() {
  $("lines").scrollTop = els.source.scrollTop;
  $("highlight").scrollTop = els.source.scrollTop;
  $("highlight").scrollLeft = els.source.scrollLeft;
}
function updateCursor() {
  const s = els.source.value.slice(0,els.source.selectionStart);
  $("cursor").textContent = "Ln " + s.split("\n").length + ", Col " + (s.length-s.lastIndexOf("\n"));
}
function paintSource() {
  const text = els.source.value;
  const tokens = /#[^\n]*|"(?:\\.|[^"\\\n])*"|\x60[^\x60\n]*\x60|\b(?:def|ret|return|do|end|if|else|let|and|or|not|true|false|fn|link)\b|\b(?:int|str|bool|dec|float)\b|\b\d+(?:\.\d+)?\b|\b\w+(?=\()/g;
  let html = "",offset = 0;
  for (const m of text.matchAll(tokens)) {
    const t = m[0];
    const kind = t[0]==="#" ? "comment" : /^["\x60]/.test(t) ? "string" :
      /^\d/.test(t) ? "number" : /^(int|str|bool|dec|float)$/.test(t) ? "type" :
      text[m.index+t.length]==="(" ? "func" : "keyword";
    html += esc(text.slice(offset,m.index)) + '<span class="tok-'+kind+'">'+esc(t)+'</span>';
    offset = m.index + t.length;
  }
  $("highlight").innerHTML = html + esc(text.slice(offset)) + "\n";
  $("lines").textContent = text.split("\n").map((_,i) => i+1).join("\n") + "\n";
  $("source-name").textContent = mode === "play" ? "main.cuni" :
    mode === "agent" ? "skill.cuni" : "source." + els.bankFrom.value;
  updateCursor();
  syncScroll();
}
function notifyUser(text) {
  $("notice").textContent = text;
  clearTimeout(notifyUser.timer);
  notifyUser.timer = setTimeout(() => { $("notice").textContent = ""; },2200);
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); notifyUser("Copied to clipboard"); }
  catch { notifyUser("Clipboard unavailable. Select and copy the text manually."); }
}
function downloadText(text,name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text],{type:"text/plain;charset=utf-8"}));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href),1500);
}
function wireWorkspace() {
  drawIcons();
  els.source.value = drafts.play;
  els.source.setSelectionRange(0,0);
  menuButton.addEventListener("click",() => openMenu(menuButton.getAttribute("aria-expanded") !== "true"));
  document.addEventListener("keydown",e => {
    if (e.key === "Escape" && $("navigation").classList.contains("open")) {
      openMenu(false);
      menuButton.focus();
    }
  });
  document.querySelectorAll("[data-arm]").forEach(a => a.addEventListener("click",() => {
    if (a.hash === location.hash) showArm(true);
  }));
  window.addEventListener("hashchange",() => showArm(true));
  els.source.addEventListener("input",() => {
    paintSource();
  });
  els.source.addEventListener("scroll",syncScroll);
  document.addEventListener("selectionchange",() => {
    if (document.activeElement === els.source) updateCursor();
  });
  [els.example,els.bankFrom].forEach(el => el.addEventListener("change",paintSource));
  $("copy-command").onclick = () => copyText($("tool-command").textContent);
  $("copy-source").onclick = () => copyText(els.source.value);
  $("download-source").onclick = () => downloadText(els.source.value,$("source-name").textContent);
  $("save-source").onclick = () => downloadText(mode==="play" ? els.source.value : drafts.play,"main.cuni");
  if (/Mac/.test(navigator.platform)) document.querySelector("kbd").textContent = "⌘ ↵";
  selectTab("lang");
  selectBook("notelog");
  showArm();
  paintSource();
}

wire();
initEmpty();
wireWorkspace();
void loadHealth();
void loadExamples().catch(() => { els.example.add(new Option("main.cuni","")); paintSource(); });
void loadLangCatalog();
void refreshBooks();
void loadAgentSkills();
void refreshLiveHash();

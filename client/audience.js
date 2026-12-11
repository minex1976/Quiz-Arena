const params = new URLSearchParams(location.search);
const competitionId = params.get("id");
const API = (params.get("api") || location.origin).replace(/\/+$/, "");
let tick = null, socket = null, refreshTimer = null, latestState = null, lastQuestionSnapshot = null;
let contestantPage = 0, contestantRotationTimer = null, lastContestantList = [];
const $ = id => document.getElementById(id);
const letters = ["A", "B", "C", "D", "E", "F"];

function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = text;
  return el;
}
function formatTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
function renderQuestionBoard(s) {
  const grid = $("grid");
  grid.replaceChildren();
  const list = s.questions || [];
  const byNumber = new Map(list.map(q => [Number(q.number), q]));
  const boardSize = Math.max(40, Number(s.settings?.columns || 10) * Number(s.settings?.rows || 4));
  for (let number = 1; number <= boardSize; number++) {
    const q = byNumber.get(number);
    const tile = make("div", "question-tile" + (q?.attempted ? " completed" : "") + (s.activeQuestion?.id === q?.id && q ? " active" : "") + (!q ? " unavailable" : ""), number);
    grid.appendChild(tile);
  }
  grid.style.setProperty("--columns", 10);
  const current = s.activeQuestion?.number || s.lastResult?.questionNumber || (list.length ? "READY" : "--");
  $("qnumber").textContent = `${current} / ${list.length || "--"}`;
}
function contestantPageCapacity() {
  const portrait = window.matchMedia("(orientation: portrait)").matches;
  const smallLandscape = window.innerWidth <= 760 && !portrait;
  const shortScreen = window.innerHeight < 520;
  if (portrait) return shortScreen ? 4 : 6;
  if (smallLandscape) return shortScreen ? 6 : 8;
  return shortScreen ? 8 : 12;
}
function renderPlayers(s) {
  const players = $("players");
  players.replaceChildren();
  const list = [...(s.rankings?.length ? s.rankings : (s.contestants || []))]
    .sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  lastContestantList = list;
  const capacity = contestantPageCapacity();
  const pageCount = Math.max(1, Math.ceil(list.length / capacity));
  contestantPage = contestantPage % pageCount;
  const start = contestantPage * capacity;
  const visible = list.slice(start, start + capacity);
  $("contestant-count").textContent = list.length > capacity
    ? `${list.length} PARTICIPANTS · SHOWING ${start + 1}–${Math.min(start + capacity, list.length)}`
    : `${list.length} PARTICIPANT${list.length === 1 ? "" : "S"}`;
  visible.forEach((p, index) => {
    const overallIndex = start + index;
    const card = make("article", "contestant-card" + (overallIndex === 0 && Number(p.score || 0) > 0 ? " leader" : ""));
    const avatar = make("div", "contestant-avatar", (p.name || "?").trim().split(/\s+/).slice(0, 2).map(x => x[0]).join("").toUpperCase());
    const info = make("div", "contestant-info");
    info.append(make("strong", "contestant-name", p.name || "Contestant"));
    const score = make("div", "contestant-score", String(Number(p.score || 0)));
    score.append(make("small", "score-label", "POINTS"));
    info.append(score);
    info.append(make("span", "contestant-meta", `${Number(p.correct || 0)} correct answers`));
    card.append(avatar, info);
    if (overallIndex === 0 && Number(p.score || 0) > 0) card.append(make("span", "leader-crown", "★"));
    players.appendChild(card);
  });
  players.dataset.page = String(contestantPage + 1);
  players.dataset.pages = String(pageCount);
}
function scheduleContestantRotation() {
  clearInterval(contestantRotationTimer);
  contestantRotationTimer = setInterval(() => {
    if (!latestState) return;
    const capacity = contestantPageCapacity();
    const pages = Math.ceil(lastContestantList.length / capacity);
    if (pages <= 1) return;
    contestantPage = (contestantPage + 1) % pages;
    renderPlayers(latestState);
  }, 8000);
}

function renderOptions(q, result) {
  const options = $("options");
  options.replaceChildren();
  const entries = Object.entries(q?.options || {});
  entries.forEach(([key, value], index) => {
    const correct = result && String(result.correctAnswer || "").toUpperCase() === String(key).toUpperCase();
    const chosen = result && String(result.answer || "").toUpperCase() === String(key).toUpperCase();
    const option = make("div", "answer-option" + (correct ? " correct" : "") + (chosen && !correct ? " chosen-wrong" : ""));
    option.append(make("span", "answer-letter", `${key || letters[index]}.`));
    option.append(make("span", "answer-text", value));
    if (correct) option.append(make("span", "answer-mark", "✓"));
    options.appendChild(option);
  });
}
function showResult(result) {
  const banner = $("feedback");
  banner.className = "result-banner";
  if (!result) { banner.textContent = "Welcome to QuizArena"; return; }
  if (result.timedOut) {
    banner.classList.add("neutral");
    banner.textContent = `TIME EXPIRED  ·  CORRECT ANSWER: ${result.correctAnswer || "--"}`;
  } else if (result.correct) {
    banner.classList.add("good");
    banner.textContent = `✓  CORRECT ANSWER: ${result.correctAnswer}  ·  ${result.contestantName || "Contestant"}`;
  } else {
    banner.classList.add("bad");
    banner.textContent = `CORRECT ANSWER: ${result.correctAnswer || "--"}  ·  ${result.contestantName || "Contestant"} ANSWERED INCORRECTLY`;
  }
}
function startClock(deadline) {
  clearInterval(tick);
  const update = () => {
    const seconds = Math.ceil((Number(deadline) - Date.now()) / 1000);
    $("timer").textContent = formatTime(seconds);
    $("timer").classList.toggle("urgent", seconds <= 10);
  };
  update();
  tick = setInterval(update, 250);
}
function fitQuestionCard(q) {
  const card = document.querySelector(".question-card");
  if (!card) return;
  const questionLength = String(q?.text || "").length;
  const optionLength = Object.values(q?.options || {}).reduce((sum, value) => sum + String(value || "").length, 0);
  const totalLength = questionLength + optionLength;
  const shortViewport = window.innerHeight < 620;
  card.dataset.density = (totalLength > 430 || (shortViewport && totalLength > 220))
    ? "ultra"
    : (totalLength > 210 || shortViewport ? "compact" : "normal");
}

function render(s) {
  if (!s) return;
  latestState = s;
  $("event").textContent = s.name || "QuizArena";
  $("school").textContent = s.school || "SCHOOL ACADEMIC COMPETITION";
  $("subject").textContent = s.subject?.name || "Waiting for subject";
  renderQuestionBoard(s);
  renderPlayers(s);

  const q = s.activeQuestion;
  if (q) lastQuestionSnapshot = q;
  const result = s.lastResult && (!q || String(s.lastResult.questionId) === String(q.id)) ? s.lastResult : null;
  const overlay = $("question-overlay");
  overlay.hidden = !(q || result || s.status === "paused" || s.status === "finished");
  if (q) {
    $("question-status").textContent = s.status === "paused" ? "COMPETITION PAUSED" : "LIVE QUESTION";
    $("question-player").textContent = q.contestantName || s.currentContestant?.name || "";
    $("qtext").textContent = q.text || "";
    fitQuestionCard(q);
    renderOptions(q, null);
    showResult(null);
    if (s.status === "paused") {
      clearInterval(tick);
      $("timer").textContent = `PAUSED · ${Math.ceil(Number(s.pausedRemainingMs || 0) / 1000)}s`;
      $("timer").classList.remove("urgent");
    } else startClock(q.deadline);
  } else {
    const card = document.querySelector(".question-card");
    if (card) card.dataset.density = window.innerHeight < 620 ? "compact" : "normal";
    clearInterval(tick);
    $("question-player").textContent = "";
    $("timer").classList.remove("urgent");
    $("timer").textContent = "--:--";
    if (s.status === "finished") {
      $("question-status").textContent = "COMPETITION FINISHED";
      $("qtext").textContent = "COMPETITION FINISHED";
    } else if (s.status === "paused") {
      $("question-status").textContent = "PAUSED";
      $("qtext").textContent = "The competition is temporarily paused";
    } else if (result) {
      $("question-status").textContent = "QUESTION RESULT";
      $("qtext").textContent = `Question ${result.questionNumber} completed`;
    } else {
      $("question-status").textContent = "GET READY";
      $("qtext").textContent = "Get ready for the next question";
    }
    const resultOptions = result?.options || (lastQuestionSnapshot && String(lastQuestionSnapshot.id) === String(result?.questionId) ? lastQuestionSnapshot.options : null);
    renderOptions(resultOptions ? { options: resultOptions } : null, result);
    showResult(result);
  }
  const imageBox = $("question-image");
  imageBox.hidden = !(q && q.imageUrl);
  imageBox.replaceChildren();
  if (q?.imageUrl) {
    const img = document.createElement("img");
    img.src = q.imageUrl; img.alt = "Question illustration"; img.loading = "eager";
    imageBox.appendChild(img);
  }
}
async function fetchState() {
  if (!competitionId) return;
  try {
    const r = await fetch(`${API}/api/public/competitions/${encodeURIComponent(competitionId)}/state`, { cache: "no-store" });
    if (!r.ok) throw new Error(`State request failed (${r.status})`);
    const d = await r.json();
    const state = d.state || d;
    if (state.competitionType === "individual") {
      const portal = new URL("student.html", location.href);
      portal.searchParams.set("id", competitionId);
      portal.searchParams.set("api", API);
      location.replace(portal.href);
      return;
    }
    render(state);
  } catch (_) {
    if (!latestState) $("feedback").textContent = "Connecting to the live competition…";
  }
}
// Full-screen presentation controls. The browser's native Escape handling exits fullscreen.
const fullscreenButton = $("fullscreen-toggle");
let fullscreenHideTimer = null;
function isAudienceFullscreen() {
  return document.fullscreenElement === document.documentElement;
}
function revealFullscreenButton() {
  if (!fullscreenButton) return;
  fullscreenButton.classList.remove("is-hidden");
  if (fullscreenHideTimer) clearTimeout(fullscreenHideTimer);
  if (isAudienceFullscreen()) {
    fullscreenHideTimer = setTimeout(() => {
      if (isAudienceFullscreen()) fullscreenButton.classList.add("is-hidden");
    }, 3000);
  }
}
async function toggleAudienceFullscreen() {
  try {
    if (!isAudienceFullscreen()) {
      await document.documentElement.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  } catch (error) {
    // Fullscreen may be unavailable in embedded or restricted browsers.
    fullscreenButton?.classList.remove("is-hidden");
    fullscreenButton?.setAttribute("title", "Full screen is not available in this browser. Try opening the page directly.");
  }
}
if (fullscreenButton) {
  fullscreenButton.addEventListener("click", toggleAudienceFullscreen);
  document.addEventListener("fullscreenchange", () => {
    const active = isAudienceFullscreen();
    fullscreenButton.textContent = active ? "⛶ Exit Full Screen" : "⛶ Full Screen";
    fullscreenButton.setAttribute("aria-label", active ? "Exit full screen" : "Enter full screen");
    fullscreenButton.classList.remove("is-hidden");
    if (fullscreenHideTimer) clearTimeout(fullscreenHideTimer);
    if (active) revealFullscreenButton();
  });
  ["pointermove", "pointerdown", "touchstart"].forEach(eventName => {
    document.addEventListener(eventName, () => {
      if (isAudienceFullscreen()) revealFullscreenButton();
    }, { passive: true });
  });
}

if (!competitionId) {
  $("feedback").textContent = "Missing competition ID in the page link.";
  throw new Error("Missing competition ID");
}
fetchState();
if (window.io) {
  socket = io(API, { transports: ["websocket", "polling"], reconnection: true });
  socket.on("connect", () => { socket.emit("competition:join", { competitionId }); fetchState(); });
  socket.on("competition:state", render);
  ["competition:started", "competition:paused", "competition:resumed", "competition:details", "question:opened", "result:cleared", "subject:changed", "turn:changed", "contestant:added", "competition:finished"].forEach(ev => socket.on(ev, fetchState));
  socket.on("answer:result", result => { if (lastQuestionSnapshot) lastQuestionSnapshot = { ...lastQuestionSnapshot, options: result.options || lastQuestionSnapshot.options }; fetchState(); });
  socket.on("connect_error", () => { if (!latestState) $("feedback").textContent = "Live connection unavailable. Reconnecting…"; });
}
refreshTimer = setInterval(fetchState, 15000);
window.addEventListener("resize", () => { if (latestState) renderPlayers(latestState); if (latestState?.activeQuestion) fitQuestionCard(latestState.activeQuestion); });
scheduleContestantRotation();
window.addEventListener("beforeunload", () => { clearInterval(tick); clearInterval(refreshTimer); clearInterval(contestantRotationTimer); if (socket) socket.disconnect(); });

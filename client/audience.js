const params = new URLSearchParams(location.search);
const competitionId = params.get("id");
const API = (params.get("api") || location.origin).replace(/\/+$/, "");
let tick = null, socket = null, refreshTimer = null, latestState = null, lastQuestionSnapshot = null;
const $ = id => document.getElementById(id);
const letters = ["A", "B", "C", "D", "E", "F"];

const closeResultsButton = document.getElementById("closePublishedResults");
if (closeResultsButton) closeResultsButton.addEventListener("click", () => {
  const resultsPanel = document.getElementById("publishedResults");
  if (resultsPanel) resultsPanel.hidden = true;
});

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
    const isActive = !!(s.activeQuestion?.id === q?.id && q);
    const tile = make("div", "question-tile" + (q?.attempted ? " picked" : " available") + (isActive ? " active" : "") + (!q ? " unavailable" : ""), number);
    grid.appendChild(tile);
  }
  grid.style.setProperty("--columns", 10);
  const current = s.activeQuestion?.number || s.lastResult?.questionNumber || (list.length ? "READY" : "--");
  $("qnumber").textContent = `${current} / ${list.length || "--"}`;
}
function renderPlayers(s) {
  const players = $("players");
  players.replaceChildren();
  const list = [...(s.rankings?.length ? s.rankings : (s.contestants || []))]
    .sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  $("contestant-count").textContent = `${list.length} PARTICIPANT${list.length === 1 ? "" : "S"}`;
  list.forEach((p, index) => {
    const card = make("article", "contestant-card" + (index === 0 && Number(p.score || 0) > 0 ? " leader" : ""));
    const avatar = p.profilePicture ? document.createElement("img") : make("div", "contestant-avatar");
    if (p.profilePicture) {
      avatar.className = "contestant-avatar contestant-photo";
      avatar.src = p.profilePicture;
      avatar.alt = `${p.name || "Contestant"} profile photo`;
      avatar.loading = "lazy";
      avatar.onerror = () => { const fallback = make("div", "contestant-avatar", (p.name || "?").trim().split(/\s+/).slice(0, 2).map(x => x[0]).join("").toUpperCase()); avatar.replaceWith(fallback); };
    } else {
      avatar.textContent = (p.name || "?").trim().split(/\s+/).slice(0, 2).map(x => x[0]).join("").toUpperCase();
    }
    const name = make("strong", "contestant-name", p.name || "Contestant");
    const score = make("div", "contestant-score", String(Number(p.score || 0)));
    score.append(make("small", "score-label", "POINTS"));
    const correct = Number(p.correct || 0), attempts = Number(p.attempts || 0);
    const percent = attempts > 0 ? Math.max(0, Math.min(100, correct / attempts * 100)) : 0;
    const progress = make("div", "contestant-progress");
    progress.setAttribute("role", "progressbar");
    progress.setAttribute("aria-label", `${correct} correct answers out of ${attempts} attempts`);
    progress.setAttribute("aria-valuemin", "0"); progress.setAttribute("aria-valuemax", "100"); progress.setAttribute("aria-valuenow", String(Math.round(percent)));
    const fill = make("span", "contestant-progress-fill"); fill.style.width = `${percent}%`; progress.appendChild(fill);
    card.append(avatar, name, score, progress);
    if (index === 0 && Number(p.score || 0) > 0) card.append(make("span", "leader-crown", "★"));
    players.appendChild(card);
  });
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


function renderPublishedResults(s) {
  const panel = $("publishedResults");
  const published = s.publishedResults;
  panel.hidden = !(published && published.published && Array.isArray(published.results));
  if (panel.hidden) return;
  $("results-event-name").textContent = s.name || "QuizArena";
  const list = $("published-results-list");
  list.replaceChildren();
  const medals = {1:"🥇", 2:"🥈", 3:"🥉"};
  const total = published.results.length;
  const columns = total > 24 ? 3 : total > 8 ? 2 : 1;
  const rows = Math.ceil(total / columns);
  list.style.setProperty("--result-rows", Math.max(1, rows));
  list.style.setProperty("--result-columns", columns);
  published.results.forEach((person, index) => {
    const row = make("div", "published-result-row" + (person.rank <= 3 ? ` medal-place place-${person.rank}` : ""));
    const rank = make("div", "published-result-rank", medals[person.rank] || String(person.rank));
    const details = make("div", "published-result-person");
    details.append(make("strong", "published-result-name", person.name || "Contestant"));
    if (person.school) details.append(make("small", "published-result-school", person.school));
    const score = make("strong", "published-result-score", `${Number(person.score || 0)} pts`);
    row.append(rank, details, score);
    row.style.gridColumn = String(Math.floor(index / rows) + 1);
    row.style.gridRow = String((index % rows) + 1);
    list.appendChild(row);
  });
}

function render(s) {
  if (!s) return;
  latestState = s;
  $("event").textContent = s.name || "QuizArena";
  $("school").textContent = s.school || "SCHOOL ACADEMIC COMPETITION";
  $("subject").textContent = s.subject?.name || "Waiting for subject";
  renderQuestionBoard(s);
  renderPlayers(s);
  renderPublishedResults(s);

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
if (!competitionId) {
  $("feedback").textContent = "Missing competition ID in the page link.";
  throw new Error("Missing competition ID");
}
fetchState();
if (window.io) {
  socket = io(API, { transports: ["websocket", "polling"], reconnection: true });
  socket.on("connect", () => { socket.emit("competition:join", { competitionId }); fetchState(); });
  socket.on("competition:state", render);
  ["competition:started", "competition:paused", "competition:resumed", "competition:details", "question:opened", "result:cleared", "subject:changed", "turn:changed", "contestant:added", "competition:finished", "results:published", "results:unpublished"].forEach(ev => socket.on(ev, fetchState));
  socket.on("answer:result", result => { if (lastQuestionSnapshot) lastQuestionSnapshot = { ...lastQuestionSnapshot, options: result.options || lastQuestionSnapshot.options }; fetchState(); });
  socket.on("connect_error", () => { if (!latestState) $("feedback").textContent = "Live connection unavailable. Reconnecting…"; });
}
refreshTimer = setInterval(fetchState, 15000);
window.addEventListener("resize", () => { if (latestState?.activeQuestion) fitQuestionCard(latestState.activeQuestion); });
window.addEventListener("beforeunload", () => { clearInterval(tick); clearInterval(refreshTimer); if (socket) socket.disconnect(); });

(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const competitionId = params.get("id");
  let API = (params.get("api") || localStorage.getItem("qa_operator_api") || "").replace(/\/+$/, "");
  const handoffToken = new URLSearchParams(location.hash.replace(/^#/, "")).get("operatorToken");
  let token = handoffToken || sessionStorage.getItem("qa_operator_token") || sessionStorage.getItem("qa_token") || "";
  if (token) sessionStorage.setItem("qa_operator_token", token);
  if (handoffToken) history.replaceState(null, "", location.pathname + location.search);
  let comp = null, state = null, socket = null, timerHandle = null, toastHandle = null;
  let busy = false;

  function toast(message) {
    $("toast").textContent = message;
    $("toast").classList.add("show");
    clearTimeout(toastHandle);
    toastHandle = setTimeout(() => $("toast").classList.remove("show"), 3200);
  }
  function setConnection(ok, label) {
    $("connection").classList.toggle("online", !!ok);
    $("connection").innerHTML = `<i></i> ${label}`;
  }
  async function request(path, options = {}) {
    const headers = new Headers(options.headers || {});
    headers.set("Authorization", `Bearer ${token}`);
    if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
    const response = await fetch(API + path, {...options, headers});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }
  async function login(username, password) {
    const r = await fetch(API + "/api/auth/login", {
      method: "POST", headers: {"Content-Type":"application/json"},
      body: JSON.stringify({username, password})
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "Login failed.");
    token = d.token;
    sessionStorage.setItem("qa_operator_token", token);
    localStorage.setItem("qa_operator_api", API);
    sessionStorage.setItem("qa_token", token);
  }
  function showApp() { $("loginView").classList.add("hidden"); $("appView").classList.remove("hidden"); }
  function showLogin(message = "") {
    $("appView").classList.add("hidden"); $("loginView").classList.remove("hidden");
    if (message) { $("loginError").textContent = message; $("loginError").classList.remove("hidden"); }
  }
  function statusLabel(s) {
    const v = (s || "unknown").toLowerCase();
    $("statusBadge").textContent = v.toUpperCase();
    $("statusBadge").className = "status " + v;
  }
  function render() {
    if (!comp || !state) return;
    $("eventName").textContent = comp.name || state.name || "QuizArena";
    $("schoolName").textContent = comp.school || state.school || "School competition";
    $("subjectName").textContent = state.subject?.name || "No active subject";
    statusLabel(state.status);
    const contestantDriven = state.competitionType === "contestant_driven";
    document.querySelector(".board-panel")?.classList.toggle("hidden", contestantDriven);
    if (contestantDriven) $("questionText").textContent = state.activeQuestion ? "The selected contestant is answering from their own device. Use Time out / Reveal answer only if the timer expires." : "Select the contestant whose turn it is. They will choose a question card and answer on their own device.";
    const contestantRecords = comp.contestants || {};
    const savedOrder = Array.isArray(comp.contestantOrder) ? comp.contestantOrder : [];
    // Use Firebase record keys as stable IDs, keep saved registration order,
    // and append any records missing from an older/incomplete order array.
    const contestantIds = [...new Set([
      ...savedOrder.filter(id => Object.prototype.hasOwnProperty.call(contestantRecords, id)),
      ...Object.keys(contestantRecords)
    ])];
    const contestants = contestantIds.map(recordId => ({ ...contestantRecords[recordId], id: recordId }));
    const selectedId = state.currentContestantId || "";
    $("contestantSelect").innerHTML = `<option value="">Choose the next contestant</option>` + contestants.map((p,i) =>
      `<option value="${esc(p.id)}" ${p.id === selectedId ? "selected" : ""}>${i+1}. ${esc(p.name)}${p.school ? " · "+esc(p.school) : ""}${p.id === selectedId ? " · CURRENT":""}</option>`
    ).join("");
    const current = contestants.find(p => p.id === selectedId);
    $("currentContestant").textContent = current ? `NOW PLAYING: ${current.name}` : "No contestant selected. Select the first contestant to begin.";
    $("turnCounter").textContent = `${contestants.length} contestant${contestants.length===1?"":"s"} registered`;
    renderQuestionGrid();
    renderLiveQuestion();
    renderScores();
    const active = !!state.activeQuestion;
    const running = state.status === "running";
    $("setContestantBtn").disabled = !["running","paused"].includes(state.status) || !contestants.length || active;
    $("pauseBtn").disabled = !running;
    $("resumeBtn").disabled = state.status !== "paused";
    $("nextSubjectBtn").disabled = state.status !== "running" || active;
    $("finishBtn").disabled = !["running","paused"].includes(state.status) || active;
    $("closeQuestionBtn").disabled = !active || state.status !== "running";
    const published = !!state.publishedResults?.published;
    $("publishResultsBtn").textContent = published ? "Hide Published Results" : "🏆 Publish Results";
    $("publishResultsBtn").disabled = state.status !== "finished" && !published;
  }
  function renderQuestionGrid() {
    const questions = state.questions || [];
    const attempted = questions.filter(q => q.attempted).length;
    $("questionProgress").textContent = `${attempted} / ${questions.length} attempted`;
    $("questionGrid").innerHTML = questions.length ? questions.map(q => {
      const active = state.activeQuestion?.id === q.id;
      return `<button class="q-card ${q.attempted?"used":""} ${active?"active":""}" data-question="${esc(q.id)}" ${q.attempted || state.activeQuestion || state.status!=="running" || !state.currentContestantId ? "disabled":""} title="${q.attempted?"Already attempted":`Open question ${q.number}`}">${q.number}</button>`;
    }).join("") : `<div class="empty">No questions are available in this subject.</div>`;
    document.querySelectorAll("[data-question]").forEach(b => b.addEventListener("click", () => openQuestion(b.dataset.question)));
  }
  function renderLiveQuestion() {
    const q = state.activeQuestion;
    clearInterval(timerHandle);
    $("resultBox").classList.add("hidden");
    if (!q) {
      $("questionTitle").textContent = "No question open";
      $("questionText").textContent = state.lastResult
        ? `Question ${state.lastResult.questionNumber} completed by ${state.lastResult.contestantName}.`
        : state.competitionType === "contestant_driven"
          ? "Select the contestant whose turn it is. They will choose a question card and answer on their own device."
          : "Select a question card when the contestant is ready.";
      $("answerOptions").innerHTML = "";
      $("timer").textContent = "--";
      if (state.lastResult) showResult(state.lastResult);
      return;
    }
    $("questionTitle").textContent = `QUESTION ${q.number}`;
    $("questionText").textContent = q.text;
    if (state.competitionType === "contestant_driven") {
      $("answerOptions").innerHTML = '<p class="hint">The contestant is answering on their own device. Answers cannot be submitted from this panel.</p>';
    } else {
      $("answerOptions").innerHTML = Object.entries(q.options || {}).map(([key,value]) =>
        `<button class="answer-btn" data-answer="${key}"><b>${key}</b><span>${esc(value)}</span></button>`
      ).join("");
      document.querySelectorAll("[data-answer]").forEach(b => b.addEventListener("click", () => submitAnswer(b.dataset.answer)));
    }
    const update = () => {
      if (state.status === "paused") {
        const seconds = Math.max(0, Math.ceil(Number(state.pausedRemainingMs || 0)/1000));
        $("timer").textContent = `PAUSED · ${seconds}s`;
        $("timer").classList.remove("urgent");
        return;
      }
      const seconds = Math.max(0, Math.ceil((Number(q.deadline)-Date.now())/1000));
      $("timer").textContent = `${seconds}s`;
      $("timer").classList.toggle("urgent", seconds <= 5);
    };
    update(); if (state.status !== "paused") timerHandle = setInterval(update, 250);
  }
  function showResult(result) {
    if (!result) return;
    const box = $("resultBox");
    box.classList.remove("hidden");
    box.classList.toggle("bad", !result.correct);
    const status = result.timedOut ? "TIME EXPIRED" : result.correct ? "CORRECT ANSWER" : "INCORRECT ANSWER";
    box.textContent = `${status} · ${result.contestantName || "Contestant"} · Correct answer: ${result.correctAnswer}${result.points > 0 ? ` · +${result.points} points` : ""}`;
  }
  function renderScores() {
    const rows = [...Object.values(comp.contestants || {})].sort((a,b) =>
      (Number(b.score)||0)-(Number(a.score)||0) || (Number(b.correct)||0)-(Number(a.correct)||0)
    );
    $("scoreRows").innerHTML = rows.length ? rows.map((p,i) =>
      `<tr><td>${i+1}</td><td><strong>${esc(p.name)}</strong><br><small class="muted">${esc(p.school||"")}</small></td><td>${Number(p.score)||0}</td><td>${Number(p.correct)||0}</td><td>${Number(p.missed)||0}</td><td>${Number(p.attempts)||0}</td></tr>`
    ).join("") : `<tr><td colspan="6" class="empty">No contestants registered.</td></tr>`;
  }
  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
  }
  async function refresh() {
    const [full, pub] = await Promise.all([
      request(`/api/competitions/${encodeURIComponent(competitionId)}`),
      fetch(`${API}/api/public/competitions/${encodeURIComponent(competitionId)}/state`).then(async r => {
        const d = await r.json().catch(()=>({}));
        if (!r.ok) throw new Error(d.error || "Could not load public competition state.");
        return d.state;
      })
    ]);
    comp = full.competition;
    state = pub;
    render();
  }
  async function act(path, body = {}) {
    if (busy) return false;
    busy = true;
    try {
      await request(`/api/competitions/${encodeURIComponent(competitionId)}/${path}`, {
        method:"POST", body:JSON.stringify(body)
      });
      await refresh();
      return true;
    } catch (e) { toast(e.message); return false; }
    finally { busy = false; }
  }
  async function openQuestion(questionId) {
    if (!state?.currentContestantId) return toast("Select the contestant first.");
    const opened = await act("open-question", {questionId});
    if (opened) toast("Question opened on the audience display.");
  }
  async function submitAnswer(answer) {
    if (!confirm(`Submit answer ${answer}? This will close the question and record the result.`)) return;
    await act("submit-answer", {answer});
  }
  async function syncAfterEvent() {
    try { await refresh(); } catch (e) { toast(e.message); }
  }
  function connectSocket() {
    if (!window.io) return;
    socket = io(API);
    socket.on("connect", () => {
      setConnection(true, "Live connection");
      socket.emit("competition:join", {competitionId});
    });
    socket.on("disconnect", () => setConnection(false, "Reconnecting"));
    socket.on("connect_error", () => setConnection(false, "Offline"));
    ["competition:state","competition:started","competition:paused","competition:resumed","competition:settings",
     "question:opened","answer:result","result:cleared","subject:changed","turn:changed","contestant:added","competition:finished","results:published","results:unpublished"]
      .forEach(event => socket.on(event, syncAfterEvent));
  }
  async function boot() {
    if (!competitionId) {
      showLogin("Missing competition ID. Open this page with ?id=YOUR_COMPETITION_ID&api=https://YOUR_SERVER_URL");
      return;
    }
    if (!token) return showLogin();
    showApp();
    try {
      await refresh();
      if (comp?.competitionType === "individual") {
        const portal = new URL("student.html", location.href);
        portal.searchParams.set("id", competitionId);
        portal.searchParams.set("api", API);
        location.replace(portal.href);
        return;
      }
      connectSocket();
    } catch (e) {
      sessionStorage.removeItem("qa_operator_token"); token = "";
      showLogin(e.message);
    }
  }

  $("apiInput").value = API;
  const audienceLink = $("audienceLink");
  if (audienceLink && competitionId) audienceLink.href = `audience.html?id=${encodeURIComponent(competitionId)}&api=${encodeURIComponent(API)}`;
  $("loginForm").addEventListener("submit", async e => {
    e.preventDefault();
    API = $("apiInput").value.trim().replace(/\/+$/, "");
    if (!API) return;
    $("loginError").classList.add("hidden");
    try { await login($("username").value.trim(), $("password").value); await boot(); }
    catch (err) { $("loginError").textContent = err.message; $("loginError").classList.remove("hidden"); }
  });
  $("refreshBtn").onclick = () => syncAfterEvent();
  $("logoutBtn").onclick = () => { token="";sessionStorage.removeItem("qa_operator_token");if(socket)socket.disconnect();showLogin(); };
  $("setContestantBtn").onclick = async () => {
    const contestantId = $("contestantSelect").value;
    if (!contestantId) return toast("Choose a contestant.");
    if (busy) return toast("Please wait for the previous action to finish.");
    busy = true;
    try {
      const data = await request(`/api/competitions/${encodeURIComponent(competitionId)}/select-contestant`, {
        method: "POST", body: JSON.stringify({ contestantId })
      });
      if (!data?.contestant?.id || String(data.contestant.id) !== String(contestantId)) {
        throw new Error("The server did not confirm the contestant you selected. Refresh and try again.");
      }
      await refresh();
      if (String(state?.currentContestantId || "") !== String(contestantId)) {
        throw new Error("The server accepted the request but the active contestant did not update. Refresh the page and try again.");
      }
      toast(`${data.contestant.name || "Contestant"} selected. The admin's choice is now active.`);
    } catch (e) {
      toast(e.message || "Could not select this contestant.");
      try { await refresh(); } catch (_) {}
    } finally {
      busy = false;
    }
  };
  $("closeQuestionBtn").onclick = async () => {
    if (!confirm("End this question as a timeout and reveal the correct answer?")) return;
    await act("close-question");
  };
  $("pauseBtn").onclick = () => act("pause");
  $("resumeBtn").onclick = () => act("resume");
  $("nextSubjectBtn").onclick = async () => {
    if (confirm("Move to the next subject?")) await act("next-subject");
  };
  $("finishBtn").onclick = async () => {
    if (confirm("Finish this competition now? This cannot be undone.")) await act("finish");
  };
  $("publishResultsBtn").onclick = async () => {
    const isPublished = !!state?.publishedResults?.published;
    const action = isPublished ? "unpublish-results" : "publish-results";
    const message = isPublished
      ? "Hide the published results from the audience? The saved scores will remain unchanged."
      : "Publish the final ranking and medals to the audience display?";
    if (confirm(message)) await act(action);
  };
  boot();
})();

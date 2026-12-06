const params = new URLSearchParams(location.search);
const competitionId = params.get("id");
const API = (params.get("api") || location.origin).replace(/\/+$/, "");
let state = null, tick = null, socket = null, refreshTimer = null;
const $ = id => document.getElementById(id);

function render(s) {
  if (!s) return;
  state = s;
  $("event").textContent = s.name || "QuizArena";
  $("school").textContent = s.school || "SCHOOL ACADEMIC COMPETITION";
  $("subject").textContent = s.subject?.name || "Waiting";
  $("grid").innerHTML = "";
  (s.questions || []).forEach(q => {
    const d = document.createElement("div");
    d.className = "tile" + (q.attempted ? " used" : "") + (s.activeQuestion?.id === q.id ? " active" : "");
    d.textContent = q.number;
    $("grid").appendChild(d);
  });
  $("players").innerHTML = "";
  (s.contestants || []).forEach(p => {
    const d = document.createElement("div"), name = document.createElement("strong"), score = document.createElement("span");
    d.className = "player"; name.textContent = p.name;
    score.textContent = `${p.score || 0} points · ${p.correct || 0} correct`;
    d.append(name, score); $("players").appendChild(d);
  });
  const q = s.activeQuestion;
  clearInterval(tick);
  if (q) {
    $("qnumber").textContent = `QUESTION ${q.number}`;
    $("qtext").textContent = q.text || "";
    $("options").innerHTML = "";
    Object.entries(q.options || {}).forEach(([k,v]) => {
      const d=document.createElement("div"), b=document.createElement("b");
      d.className="option"; b.textContent=k+"."; d.append(b,document.createTextNode(v)); $("options").appendChild(d);
    });
    $("feedback").textContent = `Contestant: ${q.contestantName || s.currentContestant?.name || ""}`;
    $("feedback").className = "feedback";
    if (s.status === "paused") {
      const remaining = Number(s.pausedRemainingMs || 0);
      $("timer").textContent = `PAUSED · ${Math.ceil(remaining/1000)}s`;
    } else startClock(q.deadline);
  } else {
    $("qnumber").textContent = s.status === "paused" ? "PAUSED" : s.status === "finished" ? "FINISHED" : "READY";
    $("timer").textContent = "--";
    $("qtext").textContent = s.status === "finished" ? "COMPETITION FINISHED" : s.status === "paused" ? "Competition is paused" : s.lastResult ? `Question completed by ${s.lastResult.contestantName}` : "Waiting for the next question";
    $("options").innerHTML = "";
    if (s.lastResult) {
      $("feedback").textContent = s.lastResult.timedOut ? `TIME EXPIRED · Correct answer: ${s.lastResult.correctAnswer}` : s.lastResult.correct ? `CORRECT · ${s.lastResult.contestantName}` : `INCORRECT · Correct answer: ${s.lastResult.correctAnswer}`;
      $("feedback").className = "feedback " + (s.lastResult.correct ? "good" : "bad");
    } else {
      $("feedback").textContent = s.status === "finished" ? "Congratulations to all contestants!" : "Welcome to QuizArena";
      $("feedback").className = "feedback";
    }
  }
}
function startClock(deadline) {
  const update=()=>{ const sec=Math.max(0,Math.ceil((Number(deadline)-Date.now())/1000)); $("timer").textContent=sec+"s"; };
  update(); tick=setInterval(update,250);
}
async function fetchState() {
  if (!competitionId) return;
  try {
    const r=await fetch(`${API}/api/public/competitions/${encodeURIComponent(competitionId)}/state`,{cache:"no-store"});
    if (!r.ok) throw new Error(`State request failed (${r.status})`);
    const d=await r.json(); render(d.state || d);
  } catch (e) { $("feedback").textContent="Connecting to competition…"; }
}
if (!competitionId) {
  $("feedback").textContent="Missing competition ID in the page link.";
  throw new Error("Missing competition ID");
}
fetchState();
if (window.io) {
  socket=io(API,{transports:["websocket","polling"],reconnection:true});
  socket.on("connect",()=>{socket.emit("competition:join",{competitionId});fetchState();});
  socket.on("competition:state",render);
  ["competition:started","competition:paused","competition:resumed","competition:details","question:opened","answer:result","subject:changed","turn:changed","contestant:added","competition:finished"].forEach(ev=>socket.on(ev,fetchState));
  socket.on("connect_error",()=>{ $("feedback").textContent="Live connection unavailable. Reconnecting…"; });
}
refreshTimer=setInterval(fetchState,15000);

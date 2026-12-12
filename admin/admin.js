(()=>{
  "use strict";
  const $ = id => document.getElementById(id);
  const S = {
    api: localStorage.getItem("qa_api") || "https://winzo.app.aletcloud.com",
    token: sessionStorage.getItem("qa_token") || "",
    all: [], c: null, sid: null, draft: [], socket: null
  };
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const url = p => S.api.replace(/\/+$/, "") + p;
  const cid = () => encodeURIComponent(S.c?.id || "");
  function msg(t, k="info") { const n=$("notice"); n.className="notice "+k; n.textContent=t; n.classList.remove("hidden"); window.scrollTo({top:0,behavior:"smooth"}); }
  async function api(p, o={}) {
    const h = new Headers(o.headers || {});
    if (S.token) h.set("Authorization", "Bearer " + S.token);
    if (o.body && !(o.body instanceof FormData)) h.set("Content-Type", "application/json");
    const r = await fetch(url(p), {...o, headers:h});
    const d = await r.json().catch(()=>({error:"Invalid server response"}));
    if (!r.ok) throw Error(d.error || `Request failed (${r.status})`);
    return d;
  }
  function enter(){ $("login").classList.add("hidden"); $("app").classList.remove("hidden"); }
  function go(v){
    document.querySelectorAll(".view").forEach(x=>x.classList.toggle("active",x.id==="view-"+v));
    document.querySelectorAll(".nav").forEach(x=>x.classList.toggle("active",x.dataset.view===v));
    $("title").textContent=({overview:"Overview",competition:"Competition setup",contestants:"Contestants",subjects:"Subjects & Questions",results:"Results",students:"Student accounts & progress"})[v]||v;
    $("notice").classList.add("hidden");
  }
  function inferredStage(c){
    if (c?.status !== "draft") return "results";
    if (c?.setupStage) return c.setupStage;
    if (Object.values(c?.subjects||{}).some(s=>(s.questionIds||[]).length)) return "subjects";
    if (Object.keys(c?.contestants||{}).length) return "subjects";
    return "contestants";
  }
  function head(){
    $("activeName").textContent=S.c?.name||"No competition selected";
    $("status").textContent=S.c?.status||"No selection";
    $("status").className="badge "+(S.c?.status||"");
  }
  async function loadAll(){
    const d=await api("/api/competitions"); S.all=d.competitions||[];
    if(S.c) S.c=S.all.find(x=>x.id===S.c.id)||null;
    else { const remembered=localStorage.getItem("qa_active_competition_id"); if(remembered) S.c=S.all.find(x=>x.id===remembered)||null; }
    renderList(); stats(); head();
    if(S.c) { await loadC(S.c.id); if(S.c.status==="draft") go(inferredStage(S.c)); }
  }
  function stats(){
    $("statC").textContent=S.all.length;
    $("statP").textContent=Object.keys(S.c?.contestants||{}).length;
    $("statS").textContent=Object.keys(S.c?.subjects||{}).length;
    $("statQ").textContent=Object.keys(S.c?.questions||{}).length;
  }
  function renderList(){
    const root=$("competitionList");
    root.innerHTML=S.all.length ? [...S.all].sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)).map(c=>{
      const id=esc(c.id), status=esc(c.status||"draft"), paused=c.status==="paused", running=c.status==="running", finished=c.status==="finished";
      return `<article class="competition"><div class="competition-info"><h4>${esc(c.name)}</h4><p>${esc(c.school||"No organizer")} · ${Object.keys(c.contestants||{}).length} contestants · ${Object.keys(c.subjects||{}).length} subjects · ${(c.competitionType||"admin_controlled").replaceAll("_"," ")}</p><small class="muted">${status.toUpperCase()} · ${esc(c.id)}</small></div><div class="rowactions"><span class="badge">${status}</span><button class="btn secondary" data-pick="${id}">Manage</button><button class="btn ghost" data-edit="${id}">Edit</button>${running?`<button class="btn secondary" data-pause="${id}">Pause</button>`:""}${paused?`<button class="btn secondary" data-resume="${id}">Resume</button>`:""}${(running||paused)?`<button class="btn danger" data-finish="${id}">Finish</button>`:""}${finished?`<button class="btn primary" data-restart="${id}">Restart</button>`:""}<button class="btn danger" data-delete="${id}" ${running?'disabled title="Pause or finish before deleting"':""}>Delete</button></div></article>`;
    }).join("") : '<div class="empty">No competitions yet. Create your first event.</div>';
    root.querySelectorAll("[data-pick]").forEach(b=>b.onclick=()=>loadC(b.dataset.pick).then(()=>go(S.c.status==="draft"?inferredStage(S.c):"results")).catch(e=>msg(e.message,"error")));
    root.querySelectorAll("[data-edit]").forEach(b=>b.onclick=async()=>{try{await loadC(b.dataset.edit);go("competition");$("cEditName").focus()}catch(e){msg(e.message,"error")}});
    root.querySelectorAll("[data-pause]").forEach(b=>b.onclick=()=>overviewAction(b.dataset.pause,"pause"));
    root.querySelectorAll("[data-resume]").forEach(b=>b.onclick=()=>overviewAction(b.dataset.resume,"resume"));
    root.querySelectorAll("[data-finish]").forEach(b=>b.onclick=()=>overviewAction(b.dataset.finish,"finish"));
    root.querySelectorAll("[data-restart]").forEach(b=>b.onclick=()=>overviewAction(b.dataset.restart,"restart"));
    root.querySelectorAll("[data-delete]").forEach(b=>b.onclick=()=>overviewAction(b.dataset.delete,"delete"));
  }
  async function overviewAction(id, action){
    const c=S.all.find(x=>x.id===id); if(!c)return;
    localStorage.setItem("qa_active_competition_id",id);
    const prompts={pause:`Pause “${c.name}”? Current progress and timer time will be preserved.`,resume:`Resume “${c.name}”?`,finish:`Finish “${c.name}”? This will end the competition and preserve its records. Any currently open question will be recorded as a timeout.`,restart:`Start a new run of “${c.name}”? The current scores and attempts will first be archived in its history.`,delete:`Permanently delete “${c.name}” and all its stored records? This cannot be undone.`};
    if(!confirm(prompts[action]))return;
    let opTab=null, audTab=null, studentTab=null;
    const individual = c.competitionType === "individual";
    if(action==="restart"){
      if(individual) {
        studentTab=window.open("about:blank","quizarena_student_portal");
      } else {
        opTab=window.open("about:blank","quizarena_operator");
        audTab=window.open("about:blank","quizarena_audience");
      }
    }
    try{
      if(action==="delete"){
        await api(`/api/competitions/${encodeURIComponent(id)}`,{method:"DELETE"});
        if(S.c?.id===id)S.c=null;
      } else {
        await api(`/api/competitions/${encodeURIComponent(id)}/${action}`,{method:"POST",body:"{}"});
      }
      if(action==="restart"){
        if(individual) {
          const portal=new URL(`../client/student.html?id=${encodeURIComponent(id)}&api=${encodeURIComponent(S.api)}`,location.href);
          if(studentTab) studentTab.location.href=portal.href;
        } else {
          const opUrl=new URL(`../client/operator.html?id=${encodeURIComponent(id)}&api=${encodeURIComponent(S.api)}`,location.href);
          const audUrl=new URL(`../client/audience.html?id=${encodeURIComponent(id)}&api=${encodeURIComponent(S.api)}`,location.href).href;
          // A restarted run needs a fresh scoped token. The previous run's token
          // may have expired or belong to a different browser tab.
          const access=await api(`/api/competitions/${encodeURIComponent(id)}/operator-token`,{method:"POST",body:"{}"});
          opUrl.hash=`operatorToken=${encodeURIComponent(access.token)}`;
          if(opTab) opTab.location.href=opUrl.href;
          if(audTab) audTab.location.href=audUrl;
        }
      }
      await loadAll(); msg(action==="restart"?"A new run has started. Previous scores were archived.":`Competition ${action} completed.`,"success");
    }catch(e){if(opTab)opTab.close();if(audTab)audTab.close();if(studentTab)studentTab.close();msg(e.message,"error")}
  }
  async function loadC(id){
    const d=await api("/api/competitions/"+encodeURIComponent(id)); S.c=d.competition; S.sid=null; S.draft=[];
    localStorage.setItem("qa_active_competition_id",S.c.id);
    renderSettings(); renderPeople(); renderSubjects(); renderResults(); stats(); head(); renderStageControls();
  }
  function renderSettings(){
    const s=S.c?.settings||{};
    if(!S.c){$("settings").textContent="Select a competition from Overview.";return;}
    $("settings").innerHTML=`<div class="grid"><label>Competition name<input id="cEditName" value="${esc(S.c.name)}"></label><label>School / Organizer<input id="cEditSchool" value="${esc(S.c.school||"")}"></label><label>Grid columns<input id="eCols" type="number" min="1" max="20" value="${s.columns||10}"></label><label>Grid rows<input id="eRows" type="number" min="1" max="20" value="${s.rows||4}"></label><label>Correct points<input id="eCor" type="number" value="${s.correctPoints??10}"></label><label>Incorrect points<input id="eInc" type="number" value="${s.incorrectPoints??0}"></label><label>Transition seconds<input id="eTrans" type="number" value="${s.transitionSeconds??10}"></label><div class="span actions"><button id="saveDetails" class="btn secondary">Save name & school</button><button id="saveSettings" class="btn primary">Save settings</button></div></div>`;
    $("saveDetails").onclick=async()=>{try{await api(`/api/competitions/${cid()}/details`,{method:"PATCH",body:JSON.stringify({name:$("cEditName").value.trim(),school:$("cEditSchool").value.trim()})});await loadAll();msg("Competition details updated.","success")}catch(e){msg(e.message,"error")}};
    $("saveSettings").onclick=async()=>{try{await api(`/api/competitions/${cid()}/settings`,{method:"PATCH",body:JSON.stringify({columns:+$("eCols").value,rows:+$("eRows").value,correctPoints:+$("eCor").value,incorrectPoints:+$("eInc").value,transitionSeconds:+$("eTrans").value})});await loadC(S.c.id);msg("Settings saved.","success")}catch(e){msg(e.message,"error")}};
  }
  function renderPeople(){
    const ids=Array.isArray(S.c?.contestantOrder)?S.c.contestantOrder:Object.keys(S.c?.contestants||{});
    const a=ids.map(id=>S.c?.contestants?.[id]).filter(Boolean);
    $("contestants").innerHTML=a.length?`<table><thead><tr><th>#</th><th>Name</th><th>School</th><th>Score</th><th>Access</th><th></th></tr></thead><tbody>${a.map((p,i)=>`<tr><td>${i+1}</td><td><div class="contestant-person">${p.profilePicture?`<img class="contestant-avatar" src="${esc(p.profilePicture)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:`<span class="contestant-avatar avatar-fallback">${esc((p.name||"?").trim().charAt(0).toUpperCase())}</span>`}<b>${esc(p.name)}</b></div></td><td>${esc(p.school||"—")}</td><td>${p.score||0}</td><td>${S.c.competitionType==="contestant_driven"?`<button class="btn secondary" data-resetpin="${esc(p.id)}">Reset PIN</button>`:"—"}</td><td>${S.c.status==="draft"?`<button class="remove" data-delperson="${esc(p.id)}">Remove</button>`:""}</td></tr>` ).join("")}</tbody></table>`:'<div class="empty">No contestants registered.</div>';
    document.querySelectorAll("[data-delperson]").forEach(b=>b.onclick=async()=>{if(!confirm("Remove this contestant?"))return;try{await api(`/api/competitions/${cid()}/contestants/${encodeURIComponent(b.dataset.delperson)}`,{method:"DELETE"});await loadC(S.c.id)}catch(e){msg(e.message,"error")}});
    document.querySelectorAll("[data-resetpin]").forEach(b=>b.onclick=async()=>{if(!confirm("Generate a new PIN? The old PIN will stop working."))return;try{const d=await api(`/api/competitions/${cid()}/contestants/${encodeURIComponent(b.dataset.resetpin)}/reset-pin`,{method:"POST",body:"{}"});alert(`New PIN for ${d.contestant.name}: ${d.pin}\n\nGive this PIN to the contestant. It will not be displayed again.`)}catch(e){msg(e.message,"error")}});
    $("submitContestants").disabled=!S.c || S.c.status!=="draft" || (S.c.competitionType!=="individual" && !a.length);
  }
  function renderSubjects(){
    const order=S.c?.subjectOrder||[],map=S.c?.subjects||{};
    $("subjects").innerHTML=order.length?order.map((id,i)=>{const s=map[id];return s?`<div class="subject ${id===S.sid?"selected":""}"><button data-sel="${esc(id)}">${i+1}. ${esc(s.name)}<br><small>${(s.questionIds||[]).length} questions · ${s.timerSeconds}s</small></button><span class="badge">${s.published?"Ready":"Draft"}</span></div>`:""}).join(""):'<div class="empty">Add your first subject.</div>';
    document.querySelectorAll("[data-sel]").forEach(b=>b.onclick=()=>{S.sid=b.dataset.sel;S.draft=[];renderSubjects();renderEditor()});
    const s=map[S.sid]; $("subjectHint").textContent=s?`Selected: ${s.name} · ${(s.questionIds||[]).length} published questions`:"Select a subject to manage its questions.";
    validate(); renderStageControls();
  }
  function validate(){ $("publish").disabled=!S.sid||!S.draft.length||S.draft.some(q=>!q.text||!["A","B","C","D"].every(k=>q.options?.[k])||!["A","B","C","D"].includes(q.answer)); }
  function renderEditor(){
    const root=$("questionEditor");
    root.innerHTML=S.draft.map((q,i)=>`<div class="question"><div class="qhead"><b>Question ${i+1}</b><button class="remove" data-rmq="${i}">Remove</button></div><label>Question text<textarea data-qtext="${i}">${esc(q.text)}</textarea></label><div class="options">${["A","B","C","D"].map(k=>`<label class="option">${k}<input data-qopt="${i}" data-key="${k}" value="${esc(q.options?.[k]||"")}" placeholder="Alternative ${k}"></label>`).join("")}</div><div class="answer"><label>Answer key<select data-answer="${i}"><option value="">Choose</option>${["A","B","C","D"].map(k=>`<option value="${k}" ${q.answer===k?"selected":""}>${k}</option>`).join("")}</select></label><label>Points<input data-points="${i}" type="number" value="${q.points||10}"></label></div></div>`).join("");
    root.querySelectorAll("[data-qtext]").forEach(e=>e.oninput=()=>S.draft[+e.dataset.qtext].text=e.value);
    root.querySelectorAll("[data-qopt]").forEach(e=>e.oninput=()=>S.draft[+e.dataset.qopt].options[e.dataset.key]=e.value);
    root.querySelectorAll("[data-answer]").forEach(e=>e.onchange=()=>{S.draft[+e.dataset.answer].answer=e.value;validate()});
    root.querySelectorAll("[data-points]").forEach(e=>e.oninput=()=>S.draft[+e.dataset.points].points=+e.value);
    root.querySelectorAll("[data-rmq]").forEach(e=>e.onclick=()=>{S.draft.splice(+e.dataset.rmq,1);renderEditor()}); validate();
  }
  function allSubjectsReady(){
    const order=S.c?.subjectOrder||[], map=S.c?.subjects||{};
    return order.length>0 && order.every(id=>{const s=map[id];return !!s && !!s.published && Array.isArray(s.questionIds) && s.questionIds.length>0 && s.questionIds.every(qid=>S.c.questions?.[qid]);});
  }
  function renderStageControls(){
    const stage=inferredStage(S.c);
    if($("submitContestants")) $("submitContestants").disabled=!S.c||S.c.status!=="draft"||(S.c.competitionType!=="individual"&&!Object.keys(S.c.contestants||{}).length);
    if($("completeSetup")) $("completeSetup").disabled=!S.c||S.c.status!=="draft"||!allSubjectsReady();
    if($("start")) $("start").disabled=!S.c||!allSubjectsReady()||(S.c.competitionType!=="individual"&&!Object.keys(S.c.contestants||{}).length)||S.c.status!=="draft";
    if($("finish")) $("finish").disabled=!S.c||!["running","paused"].includes(S.c.status);
    if($("pauseCurrent")) $("pauseCurrent").disabled=!S.c||S.c.status!=="running";
    if($("resumeCurrent")) $("resumeCurrent").disabled=!S.c||S.c.status!=="paused";
    const individual=!!S.c&&S.c.competitionType==="individual";
    const audienceUrl=S.c?`../client/audience.html?id=${encodeURIComponent(S.c.id)}&api=${encodeURIComponent(S.api)}`:"#";
    const studentUrl=S.c?`../client/student.html?id=${encodeURIComponent(S.c.id)}&api=${encodeURIComponent(S.api)}`:"#";
    if($("audienceOpen")) $("audienceOpen").href=audienceUrl;
    if($("operatorOpen")){$("operatorOpen").href=S.c?`../client/operator.html?id=${encodeURIComponent(S.c.id)}&api=${encodeURIComponent(S.api)}`:"#";$("operatorOpen").classList.toggle("hidden",individual);}
    if($("studentOpen")){$("studentOpen").href=studentUrl;$("studentOpen").classList.toggle("hidden",!individual);}
    if($("studentPortalOpen"))$("studentPortalOpen").href=studentUrl;
    if($("contestantOpen")){const enabled=!!S.c&&S.c.competitionType==="contestant_driven";$("contestantOpen").classList.toggle("hidden",!enabled);$("contestantOpen").href=enabled?`../client/contestant.html?id=${encodeURIComponent(S.c.id)}&api=${encodeURIComponent(S.api)}`:"#";}
    if($("stageNote")) $("stageNote").textContent=stage==="contestants"?(S.c?.competitionType==="individual"?"Step 1 of 3: contestant registration is optional for individual quizzes. Submit to continue.":"Step 1 of 3: register contestants, then submit to continue."):stage==="subjects"?"Step 2 of 3: publish questions for every subject, then complete setup.":"Step 3 of 3: review the results area and start the competition when ready.";
  }
  function renderResults(){
    const a=Object.values(S.c?.contestants||{}).sort((x,y)=>(y.score||0)-(x.score||0));
    $("results").innerHTML=a.length?`<table><thead><tr><th>Rank</th><th>Name</th><th>School</th><th>Score</th><th>Correct</th><th>Missed</th><th>Attempts</th></tr></thead><tbody>${a.map((p,i)=>`<tr><td>${i+1}</td><td><div class="contestant-person">${p.profilePicture?`<img class="contestant-avatar" src="${esc(p.profilePicture)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:`<span class="contestant-avatar avatar-fallback">${esc((p.name||"?").trim().charAt(0).toUpperCase())}</span>`}<b>${esc(p.name)}</b></div></td><td>${esc(p.school||"—")}</td><td>${p.score||0}</td><td>${p.correct||0}</td><td>${p.missed||0}</td><td>${p.attempts||0}</td></tr>`).join("")}</tbody></table>`:'<div class="empty">No contestant results yet.</div>';
    const runs=Object.values(S.c?.history||{}).sort((x,y)=>(y.archivedAt||0)-(x.archivedAt||0));
    $("runHistory").innerHTML=runs.length?runs.map((run,i)=>`<div class="competition"><div><b>Previous run ${runs.length-i}</b><p>${run.finishedAt?new Date(run.finishedAt).toLocaleString():"Completion date unavailable"} · ${run.rankings?.length||0} contestants · ${run.attempts?Object.keys(run.attempts).length:0} recorded attempts</p></div><span class="badge">Archived</span></div>`).join(""):'<div class="empty">No previous runs archived.</div>';
    renderStageControls();
  }
  $("loginForm").onsubmit=async e=>{e.preventDefault();$("loginError").classList.add("hidden");S.api=$("api").value.trim().replace(/\/+$/,"");localStorage.setItem("qa_api",S.api);try{const d=await api("/api/auth/login",{method:"POST",body:JSON.stringify({username:$("username").value.trim(),password:$("password").value})});S.token=d.token;sessionStorage.setItem("qa_token",S.token);enter();connectAdminSocket();await loadAll()}catch(x){$("loginError").textContent=x.message;$("loginError").classList.remove("hidden")}};
  function progress(show, percent, label){
    const box=$("importProgress"); if(!box)return;
    box.classList.toggle("hidden",!show);
    $("importProgressText").textContent=label||"Processing document…";
    $("importProgressPercent").textContent=`${Math.round(percent||0)}%`;
    $("importProgressBar").style.width=`${Math.max(0,Math.min(100,percent||0))}%`;
  }
  function connectAdminSocket(){
    if(!window.io||!S.token)return;
    if(S.socket)S.socket.disconnect();
    S.socket=io(S.api,{transports:["websocket","polling"],reconnection:true});
    S.socket.on("connect",()=>S.socket.emit("admin:join",S.token));
    S.socket.on("docx:extraction",e=>{
      if(e.stage==="started") progress(true,68,`Uploading ${e.fileName||"Word document"}…`);
      if(e.stage==="parsing") progress(true,82,"Server is extracting questions and answer keys…");
      if(e.stage==="completed") {progress(true,100,`Extraction completed: ${e.valid} valid of ${e.detected} questions.`);}
      if(e.stage==="failed") {progress(true,100,`Extraction failed: ${e.error||"Unknown error"}`);}
    });
  }
  function uploadDocx(path,file){
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest(); xhr.open("POST",url(path));
      xhr.setRequestHeader("Authorization","Bearer "+S.token);
      xhr.upload.onprogress=e=>{if(e.lengthComputable)progress(true,Math.min(65,Math.round(e.loaded/e.total*65)),"Uploading Word document…");};
      xhr.onload=()=>{let d={};try{d=JSON.parse(xhr.responseText||"{}")}catch{};if(xhr.status>=200&&xhr.status<300)resolve(d);else reject(new Error(d.error||`Import failed (${xhr.status})`));};
      xhr.onerror=()=>reject(new Error("Network error while uploading the Word document."));
      const form=new FormData();form.append("document",file);xhr.send(form);
    });
  }
  $("api").value=S.api;
  async function renderStudents(){
    const [a,p]=await Promise.all([api("/api/students"),api("/api/admin/student-progress")]);
    $("studentAccounts").innerHTML=(a.students||[]).map(s=>`<div class="competition"><div><b>${esc(s.name)}</b><p>${esc(s.id)} · ${s.disabled?"Disabled":"Active"}</p></div><button class="btn secondary" data-student-toggle="${esc(s.id)}" data-disabled="${!s.disabled}">${s.disabled?"Enable":"Disable"}</button></div>`).join("")||'<div class="empty">No student accounts.</div>';
    $("studentAccounts").querySelectorAll("[data-student-toggle]").forEach(b=>b.onclick=async()=>{await api(`/api/students/${encodeURIComponent(b.dataset.studentToggle)}`,{method:"PATCH",body:JSON.stringify({disabled:b.dataset.disabled==="true"})});renderStudents()});
    $("studentProgress").innerHTML=(p.students||[]).map(s=>`<details class="progress-student"><summary><b>${esc(s.name)} (${esc(s.studentId)})</b><span>${(s.sessions||[]).length} attempt(s)</span></summary><div class="progress-attempts">${(s.sessions||[]).map((x,i)=>`<details class="progress-attempt"><summary><b>${esc(x.competitionName)} · Attempt ${s.sessions.length-i}</b><small>${new Date(x.startedAt).toLocaleString()} · ${x.status} · ${x.correctCount||0}/${x.answeredCount||0} correct · ${x.answeredCount||0}/${x.totalQuestions||0} answered</small></summary><div class="tablewrap"><table><thead><tr><th>Question</th><th>Answer</th><th>Result</th><th>Date</th></tr></thead><tbody>${(x.answers||[]).map(v=>`<tr><td>${esc(v.questionNumber)}</td><td>${esc(v.answer)}</td><td>${v.correct?"Correct":"Incorrect"}</td><td>${new Date(v.submittedAt).toLocaleString()}</td></tr>`).join("")}</tbody></table></div></details>`).join("")||'<p class="muted">No attempts recorded.</p>'}</div></details>`).join("")||'<div class="empty">No student attempts recorded yet.</div>';
  }
  $("studentForm").onsubmit=async e=>{e.preventDefault();try{await api("/api/students",{method:"POST",body:JSON.stringify({username:$("studentUsername").value,name:$("studentName").value,password:$("studentPassword").value})});e.target.reset();await renderStudents();msg("Student account created.","success")}catch(x){msg(x.message,"error")}};
  const oldGo=go; go=function(v){oldGo(v);if(v==="students")renderStudents().catch(e=>msg(e.message,"error"));};
  $("logout").onclick=()=>{S.token="";sessionStorage.removeItem("qa_token");if(S.socket)S.socket.disconnect();$("app").classList.add("hidden");$("login").classList.remove("hidden")};
  document.querySelector("nav").onclick=e=>{const b=e.target.closest("[data-view]");if(b)go(b.dataset.view)};
  document.querySelectorAll("[data-go]").forEach(b=>b.onclick=()=>go(b.dataset.go));
  $("refresh").onclick=()=>loadAll().then(()=>msg("Workspace refreshed.","success")).catch(e=>msg(e.message,"error"));
  $("createForm").onsubmit=async e=>{
    e.preventDefault();try{const d=await api("/api/competitions",{method:"POST",body:JSON.stringify({name:$("cName").value.trim(),school:$("school").value.trim(),columns:+$("columns").value,rows:+$("rows").value,correctPoints:+$("correct").value,incorrectPoints:+$("incorrect").value,transitionSeconds:+$("transition").value,competitionType:$("competitionType").value})});
      e.target.reset();await loadAll();await loadC(d.competition.id);go("contestants");msg(S.c?.competitionType==="individual"?"Competition created. You can skip contestant registration and continue to subjects.":"Competition created. Register contestants, then submit to continue.","success");
    }catch(x){msg(x.message,"error")}
  };
  async function photoAsDataUrl(file){
    if(!file)return "";
    if(!file.type.startsWith("image/"))throw Error("Choose an image file.");
    if(file.size>12*1024*1024)throw Error("Choose an image smaller than 12 MB.");
    const source=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error("Could not read the selected image."));reader.readAsDataURL(file)});
    const image=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(Error("The selected image could not be opened."));img.src=source});
    const scale=Math.min(1,640/Math.max(image.width,image.height));
    const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
    canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);
    return canvas.toDataURL("image/jpeg",.78);
  }
  $("contestantForm").onsubmit=async e=>{e.preventDefault();if(!S.c)return msg("Select a competition first.","error");try{const profilePicture=await photoAsDataUrl($("pPhotoFile").files[0]);const added=await api(`/api/competitions/${cid()}/contestants`,{method:"POST",body:JSON.stringify({name:$("pName").value.trim(),school:$("pSchool").value.trim(),profilePicture})});e.target.reset();await loadC(S.c.id);if(added.contestant?.pin)alert(`Contestant PIN for ${added.contestant.name}: ${added.contestant.pin}\n\nGive this PIN to the contestant now. It is stored securely and cannot be viewed again.`);msg("Contestant added.","success")}catch(x){msg(x.message,"error")}};
  $("submitContestants").onclick=async()=>{if(!S.c)return msg("Select a competition first.","error");try{await api(`/api/competitions/${cid()}/setup/submit-contestants`,{method:"POST",body:"{}"});await loadC(S.c.id);go("subjects");msg(S.c?.competitionType==="individual"?"Contestant registration skipped. Add subjects and publish questions.":"Contestants confirmed. Add subjects and publish their questions.","success")}catch(e){msg(e.message,"error")}};
  $("subjectForm").onsubmit=async e=>{e.preventDefault();if(!S.c)return msg("Select a competition first.","error");try{const d=await api(`/api/competitions/${cid()}/subjects`,{method:"POST",body:JSON.stringify({name:$("sName").value.trim(),timerSeconds:+$("sTimer").value})});e.target.reset();await loadC(S.c.id);S.sid=d.subject.id;renderSubjects();renderEditor();msg("Subject added. Import or enter its questions.","success")}catch(x){msg(x.message,"error")}};
  $("preview").onclick=async()=>{
    const f=$("docx").files[0];
    if(!S.c||!S.sid)return msg("Select a competition and subject first.","error");
    if(!f)return msg("Choose a .docx file first.","error");
    if(!/\.docx$/i.test(f.name))return msg("Only .docx Word documents are supported.","error");
    $("preview").disabled=true;progress(true,0,"Preparing document upload…");
    try{
      const d=await uploadDocx(`/api/competitions/${cid()}/subjects/${encodeURIComponent(S.sid)}/import-docx`,f);
      S.draft=(d.questions||[]).map(q=>({...q,points:q.points||10,options:{A:q.options?.A||"",B:q.options?.B||"",C:q.options?.C||"",D:q.options?.D||""}}));
      $("importSummary").textContent=`Detected ${d.detected}; complete ${d.valid}; invalid ${d.invalid?.length||0}. Review all questions and answer keys.`;
      progress(true,100,`Extraction completed: ${d.valid} valid of ${d.detected} questions.`);
      renderEditor();msg("Document extracted. Review every question and answer key before publishing.","success");
    }catch(x){progress(true,100,`Extraction failed: ${x.message}`);msg(x.message,"error");}
    finally{$("preview").disabled=false;}
  };
  $("manual").onclick=()=>{if(!S.sid)return msg("Select a subject first.","error");S.draft.push({text:"",options:{A:"",B:"",C:"",D:""},answer:"",points:10});renderEditor()};
  $("publish").onclick=async()=>{if(!S.c||!S.sid)return;try{const d=await api(`/api/competitions/${cid()}/subjects/${encodeURIComponent(S.sid)}/questions`,{method:"POST",body:JSON.stringify({questions:S.draft})});S.draft=[];$("docx").value="";$("importSummary").textContent=`Published ${d.imported} questions.`;const keep=S.sid;await loadC(S.c.id);S.sid=keep;renderSubjects();renderEditor();msg(`${d.imported} questions published.`,"success")}catch(x){msg(x.message,"error")}};
  $("completeSetup").onclick=async()=>{if(!S.c)return;try{await api(`/api/competitions/${cid()}/setup/complete`,{method:"POST",body:"{}"});await loadC(S.c.id);go("results");msg("Setup complete. Review the results tab and start when ready.","success")}catch(e){msg(e.message,"error")}};
  async function lifecycle(action){
    if(!S.c)return msg("Select a competition first.","error");
    const individual=S.c.competitionType==="individual";
    const prompts={start:individual?"Start this individual quiz? The student login portal will open.":"Start this competition? The Operator Panel and Audience Display will open in separate tabs.",pause:"Pause this competition? Progress and remaining timer time will be preserved.",resume:"Resume this competition?",finish:"Finish this competition? Existing scores and records will be preserved. Any currently open question will be recorded as a timeout."};
    if(!confirm(prompts[action]))return;
    let opTab=null, audTab=null;
    if(action==="start"){
      const audUrl=new URL(`../client/audience.html?id=${encodeURIComponent(S.c.id)}&api=${encodeURIComponent(S.api)}`,location.href).href;
      const opUrl=new URL(`../client/operator.html?id=${encodeURIComponent(S.c.id)}&api=${encodeURIComponent(S.api)}`,location.href).href;
      // Individual quizzes are student-led: do not launch an unnecessary operator console.
      if(individual) audTab=window.open("about:blank","quizarena_student_portal");
      else {opTab=window.open("about:blank","quizarena_operator");audTab=window.open("about:blank","quizarena_audience");}
      localStorage.setItem("qa_active_competition_id",S.c.id);
      localStorage.setItem("qa_active_competition_api",S.api);
      try{
        await api(`/api/competitions/${cid()}/start`,{method:"POST",body:"{}"});
        if(opTab){
          const access=await api(`/api/competitions/${cid()}/operator-token`,{method:"POST",body:"{}"});
          opTab.location.href=opUrl+`#operatorToken=${encodeURIComponent(access.token)}`;
        }
        if(audTab)audTab.location.href=audUrl;
      } catch(e){if(opTab)opTab.close();if(audTab)audTab.close();throw e;}
    } else await api(`/api/competitions/${cid()}/${action}`,{method:"POST",body:"{}"});
    await loadAll();
    if(action==="start"){
      go("results");
      if(individual)msg(audTab?"Individual quiz started. Student login and sign-up are ready in the opened portal.":"Individual quiz started. Use Open Student Portal below if the tab was blocked.","success");
      else if(!opTab||!audTab)msg("Competition started. If a tab was blocked, use the Operator and Audience links below.","info");
      else msg("Competition started. Operator and Audience displays opened.","success");
    } else msg(`Competition ${action}d successfully.`,"success");
  }
  if($("operatorOpen")) $("operatorOpen").addEventListener("click",async e=>{
    if(!S.c||S.c.competitionType==="individual")return;
    e.preventDefault();
    const tab=window.open("about:blank","quizarena_operator");
    if(!tab)return msg("Allow pop-ups for this site, then open the Operator Panel again.","error");
    try{
      const access=await api(`/api/competitions/${cid()}/operator-token`,{method:"POST",body:"{}"});
      const target=new URL(`../client/operator.html?id=${encodeURIComponent(S.c.id)}&api=${encodeURIComponent(S.api)}`,location.href);
      target.hash=`operatorToken=${encodeURIComponent(access.token)}`;
      tab.location.href=target.href;
    }catch(err){tab.close();msg(err.message,"error")}
  });
  $("start").onclick=()=>lifecycle("start").catch(e=>msg(e.message,"error"));
  $("pauseCurrent").onclick=()=>lifecycle("pause").catch(e=>msg(e.message,"error"));
  $("resumeCurrent").onclick=()=>lifecycle("resume").catch(e=>msg(e.message,"error"));
  $("finish").onclick=()=>lifecycle("finish").catch(e=>msg(e.message,"error"));
  $("export").onclick=()=>{if(!S.c)return;const a=Object.values(S.c.contestants||{}).sort((x,y)=>(y.score||0)-(x.score||0));const rows=[["Rank","Name","School","Score","Correct","Missed","Attempts"],...a.map((p,i)=>[i+1,p.name,p.school||"",p.score||0,p.correct||0,p.missed||0,p.attempts||0])];const csv=rows.map(r=>r.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(",")).join("\n");const blob=URL.createObjectURL(new Blob([csv],{type:"text/csv"}));const ael=document.createElement("a");ael.href=blob;ael.download="quizarena-results.csv";ael.click();URL.revokeObjectURL(blob)};
  if(S.token){enter();connectAdminSocket();loadAll().catch(()=>{S.token="";sessionStorage.removeItem("qa_token");if(S.socket)S.socket.disconnect();$("app").classList.add("hidden");$("login").classList.remove("hidden")})}
})();

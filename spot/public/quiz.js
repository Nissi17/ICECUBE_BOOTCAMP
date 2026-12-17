(function () {
  "use strict";

  const SHAPES = ["▲", "◆", "●", "■", "★"];
  const params = new URLSearchParams(location.search);

  const TAB_SESSION_KEY = "spot_tab_session_v1";

  function readTabSession() {
    try {
      const raw = sessionStorage.getItem(TAB_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function saveTabSession(patch) {
    try {
      const next = { ...(readTabSession() || {}), ...patch };
      sessionStorage.setItem(TAB_SESSION_KEY, JSON.stringify(next));
    } catch (_) {}
  }

  function clearTabSession() {
    try {
      sessionStorage.removeItem(TAB_SESSION_KEY);
    } catch (_) {}
  }

  function getClientId() {
    try {
      let id = sessionStorage.getItem("spot_client_id");
      if (!id) {
        id = Math.random().toString(36).slice(2) + Date.now().toString(36);
        sessionStorage.setItem("spot_client_id", id);
      }
      return id;
    } catch (_) {
      return "q" + Math.random().toString(36).slice(2);
    }
  }

  const state = {
    role: (params.get("role") || "student").toLowerCase() === "faculty" ? "faculty" : "student",
    roomCode: (params.get("room") || "").trim().toUpperCase(),
    facultyToken: "",
    facultyName: "",
    studentToken: "",
    rollNo: "",
    clientId: getClientId(),
    quiz: null,
    quizFile: null,
    lastQuestionId: null,
    multiSelected: new Set(),
    sessionOnlineCount: 0,
    quizLiveCount: 0,
    quizLiveRolls: [],
    targetManuallySet: false,
    es: null,
    sseAbort: null,
    pollTimer: null,
    timerRaf: null
  };

  // Elements
  const quizRoomBadge = document.getElementById("quiz-room-badge");
  const quizRoleBadge = document.getElementById("quiz-role-badge");
  const quizAiPill = document.getElementById("quiz-ai-pill");
  const btnBackClass = document.getElementById("btn-back-class");
  const toastEl = document.getElementById("toast");

  const quizAuthCard = document.getElementById("quiz-auth-card");
  const quizAuthTitle = document.getElementById("quiz-auth-title");
  const quizAuthSub = document.getElementById("quiz-auth-sub");
  const quizAuthForm = document.getElementById("quiz-auth-form");
  const quizAuthRoom = document.getElementById("quiz-auth-room");
  const quizAuthUser = document.getElementById("quiz-auth-user");
  const quizAuthPass = document.getElementById("quiz-auth-pass");
  const quizAuthError = document.getElementById("quiz-auth-error");

  const facArena = document.getElementById("fac-arena");
  const facGenCard = document.getElementById("fac-gen-card");
  const facHostStage = document.getElementById("fac-host-stage");
  const quizGenForm = document.getElementById("quiz-gen-form");
  const quizDropzone = document.getElementById("quiz-dropzone");
  const quizPdfInput = document.getElementById("quiz-pdf-input");
  const quizPdfLabel = document.getElementById("quiz-pdf-label");
  const quizTitleInput = document.getElementById("quiz-title-input");
  const quizDifficulty = document.getElementById("quiz-difficulty");
  const quizCount = document.getElementById("quiz-count");
  const quizModel = document.getElementById("quiz-model");
  const quizSeconds = document.getElementById("quiz-seconds");
  const quizTopicText = document.getElementById("quiz-topic-text");
  const quizGenStatus = document.getElementById("quiz-gen-status");
  const btnGenerateQuiz = document.getElementById("btn-generate-quiz");
  const facGenOnlinePill = document.getElementById("fac-gen-online-pill");

  const facStageMeta = document.getElementById("fac-stage-meta");
  const facStageTitle = document.getElementById("fac-stage-title");
  const facTimerPill = document.getElementById("fac-timer-pill");
  const facAnsweredPill = document.getElementById("fac-answered-pill");
  const facProgressFill = document.getElementById("fac-progress-fill");
  const facLobbyPanel = document.getElementById("fac-lobby-panel");
  const facLobbySessionCount = document.getElementById("fac-lobby-session-count");
  const facLobbyQuizCount = document.getElementById("fac-lobby-quiz-count");
  const facTargetStudents = document.getElementById("fac-target-students");
  const btnSyncSessionCount = document.getElementById("btn-sync-session-count");
  const facLobbyStatusNote = document.getElementById("fac-lobby-status-note");
  const facLobbyRolls = document.getElementById("fac-lobby-rolls");
  const facStageBody = document.getElementById("fac-stage-body");
  const facStageControls = document.getElementById("fac-stage-controls");
  const btnFacNewQuiz = document.getElementById("btn-fac-new-quiz");
  const facLeaderboardBox = document.getElementById("fac-leaderboard-box");
  const facLeaderboardList = document.getElementById("fac-leaderboard-list");

  const stuArena = document.getElementById("stu-arena");
  const stuStageMeta = document.getElementById("stu-stage-meta");
  const stuStageTitle = document.getElementById("stu-stage-title");
  const stuPointsPill = document.getElementById("stu-points-pill");
  const stuTimerPill = document.getElementById("stu-timer-pill");
  const stuProgressFill = document.getElementById("stu-progress-fill");
  const stuStageBody = document.getElementById("stu-stage-body");

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2500);
  }

  function esc(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getQuizRoleHeaders() {
    const headers = {};
    if (state.role === "faculty" && state.facultyToken) headers["X-Faculty-Token"] = state.facultyToken;
    else if (state.role === "student" && state.studentToken) headers["X-Student-Token"] = state.studentToken;
    return headers;
  }

  function handleQuizSessionExpired(msg) {
    closeQuizLiveStream();
    state.facultyToken = "";
    state.studentToken = "";
    clearTabSession();
    showQuizAuthPrompt();
    if (quizAuthError) {
      quizAuthError.textContent = msg || "Your session expired or was logged in elsewhere. Please sign in again.";
      quizAuthError.classList.remove("hidden");
    }
  }

  async function apiPost(url, body) {
    const headers = { "Content-Type": "application/json", ...getQuizRoleHeaders() };
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), cache: "no-store" });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const isAuthCall = url.includes("/api/faculty/auth") || url.includes("/api/student/login");
      if (!isAuthCall && res.status === 401) {
        handleQuizSessionExpired((data && data.error) || "Session expired. Please sign in again.");
      }
      throw new Error((data && data.error) || `Request failed (${res.status})`);
    }
    return data;
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Could not read PDF file."));
      reader.readAsDataURL(file);
    });
  }

  btnBackClass.addEventListener("click", () => {
    const qs = state.roomCode ? `/?room=${encodeURIComponent(state.roomCode)}` : "/";
    window.location.href = qs;
  });

  function stopQuizPollingFallback() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function closeQuizLiveStream() {
    stopQuizPollingFallback();
    if (state.sseAbort) {
      try { state.sseAbort.abort(); } catch (_) {}
      state.sseAbort = null;
    }
    if (state.es) {
      try { state.es.close(); } catch (_) {}
      state.es = null;
    }
  }

  function startQuizPollingFallback(queryString) {
    if (state.pollTimer) return;
    const poll = async () => {
      try {
        const res = await fetch(`/api/snapshot?${queryString}`, { headers: getQuizRoleHeaders() });
        if (res.status === 401 || res.status === 403 || res.status === 410 || res.status === 404) {
          stopQuizPollingFallback();
          const payload = await res.json().catch(() => ({}));
          if (res.status === 401) {
            handleQuizSessionExpired(payload.error || "Session expired. Please sign in again.");
            return;
          }
          alert(payload.error || (res.status === 403
            ? "You do not have access to this class session."
            : "This class session has been closed by faculty."));
          window.location.href = "/";
          return;
        }
        if (res.ok) {
          const snap = await res.json();
          state.sessionOnlineCount = snap.connectedCount || 0;
          state.quiz = snap.quiz || null;
          if (state.quiz) {
            state.quizLiveCount = state.quiz.quizLiveCount || 0;
            state.quizLiveRolls = state.quiz.quizLiveRolls || [];
          }
          renderArena();
        }
      } catch (_) {}
    };
    poll();
    state.pollTimer = setInterval(poll, 2500);
  }

  function handleQuizStreamEvent(evName, rawData) {
    if (evName === "snapshot") {
      stopQuizPollingFallback();
      const snap = JSON.parse(rawData);
      state.sessionOnlineCount = snap.connectedCount || 0;
      state.quiz = snap.quiz || null;
      if (state.quiz) {
        state.quizLiveCount = state.quiz.quizLiveCount || 0;
        state.quizLiveRolls = state.quiz.quizLiveRolls || [];
      }
      renderArena();
    } else if (evName === "presence") {
      stopQuizPollingFallback();
      const data = JSON.parse(rawData);
      state.sessionOnlineCount = data.connectedCount || 0;
      state.quizLiveCount = data.quizLiveCount || 0;
      if (Array.isArray(data.quizLiveRolls)) state.quizLiveRolls = data.quizLiveRolls;
      if (state.quiz) {
        state.quiz.sessionOnlineCount = state.sessionOnlineCount;
        state.quiz.quizLiveCount = state.quizLiveCount;
        if (Array.isArray(data.quizLiveRolls)) state.quiz.quizLiveRolls = data.quizLiveRolls;
      }
      if (state.role === "faculty") {
        updateLobbyUiOnly();
      } else if (!state.quiz || !state.quiz.launched || state.quiz.phase === "lobby") {
        renderStudentArena();
      }
    } else if (evName === "kicked") {
      closeQuizLiveStream();
      alert("You were removed from this class session by the faculty.");
      window.location.href = "/";
    } else if (evName === "session_closed") {
      closeQuizLiveStream();
      const data = JSON.parse(rawData || "{}");
      alert(data.reason || "This class session has been closed by faculty.");
      window.location.href = "/";
    }
  }

  function connectQuizStream() {
    closeQuizLiveStream();
    const qs = new URLSearchParams({
      room: state.roomCode,
      role: state.role === "faculty" ? "faculty" : "student",
      clientId: state.clientId,
      inQuiz: "1"
    });
    const queryString = qs.toString();

    if (typeof AbortController === "function" && window.TextDecoder) {
      const controller = new AbortController();
      state.sseAbort = controller;
      (async () => {
        try {
          const resp = await fetch(`/api/stream?${queryString}`, {
            headers: getQuizRoleHeaders(),
            signal: controller.signal
          });
          if (!resp.ok || !resp.body) {
            if (resp.status === 401) {
              showQuizAuthPrompt();
              return;
            }
            if (resp.status === 403 || resp.status === 410 || resp.status === 404) {
              const payload = await resp.json().catch(() => ({}));
              alert(payload.error || "Access denied for this room.");
              window.location.href = "/";
              return;
            }
            startQuizPollingFallback(queryString);
            return;
          }
          const reader = resp.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split("\n\n");
            buffer = frames.pop() || "";
            for (const frame of frames) {
              if (!frame.trim() || frame.startsWith(":")) continue;
              let ev = "message";
              const dataLines = [];
              for (const line of frame.split("\n")) {
                if (line.startsWith("event:")) ev = line.slice(6).trim();
                else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
              }
              if (dataLines.length > 0) {
                handleQuizStreamEvent(ev, dataLines.join("\n"));
              }
            }
          }
          if (!controller.signal.aborted) {
            startQuizPollingFallback(queryString);
          }
        } catch (_) {
          if (!controller.signal.aborted) {
            startQuizPollingFallback(queryString);
          }
        }
      })();
      return;
    }

    const es = new EventSource(`/api/stream?${queryString}`);
    state.es = es;
    es.addEventListener("snapshot", (e) => handleQuizStreamEvent("snapshot", e.data));
    es.addEventListener("presence", (e) => handleQuizStreamEvent("presence", e.data));
    es.addEventListener("kicked", (e) => handleQuizStreamEvent("kicked", e.data));
    es.addEventListener("session_closed", (e) => handleQuizStreamEvent("session_closed", e.data));
    es.onerror = () => {
      startQuizPollingFallback(queryString);
    };
  }

  function updateTimers() {
    const qz = state.quiz;
    const updatePair = (pill, bar) => {
      if (!qz || !qz.launched || qz.phase !== "question" || !qz.questionEndsAt) {
        pill.textContent = qz && qz.phase === "reveal" ? "Reveal" : (qz && qz.phase === "finished" ? "Done" : `${qz?.timePerQuestion || 20}s`);
        pill.classList.remove("urgent");
        bar.style.width = qz && qz.phase === "reveal" ? "0%" : "100%";
        return;
      }
      const totalMs = (qz.timePerQuestion || 20) * 1000;
      const remainMs = Math.max(0, qz.questionEndsAt - Date.now());
      const remainSec = Math.ceil(remainMs / 1000);
      const pct = Math.max(0, Math.min(100, (remainMs / totalMs) * 100));
      pill.textContent = remainSec > 0 ? `${remainSec}s` : "Time Up!";
      pill.classList.toggle("urgent", remainSec <= 5);
      bar.style.width = `${pct}%`;
    };

    if (state.role === "faculty") updatePair(facTimerPill, facProgressFill);
    else updatePair(stuTimerPill, stuProgressFill);
  }

  function ensureTimerLoop() {
    if (state.timerRaf) clearInterval(state.timerRaf);
    updateTimers();
    state.timerRaf = setInterval(updateTimers, 200);
  }

  function renderLeaderboardRows(list) {
    if (!list || list.length === 0) return `<div class="empty-box">No scores recorded yet.</div>`;
    return list.map((r, idx) => `
      <div class="rt-podium-row ${idx < 3 ? `top-${idx + 1}` : ""}">
        <span>${idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `#${idx + 1}`} &nbsp; <strong class="mono">${esc(r.rollNo)}</strong></span>
        <span class="mono">${r.points} pts · ${r.correctCount}/${r.answeredCount}</span>
      </div>
    `).join("");
  }

  function getTargetStudentsCount() {
    const raw = parseInt(facTargetStudents?.value || "1", 10);
    return Math.max(1, Number.isFinite(raw) ? raw : 1);
  }

  function updateLobbyUiOnly() {
    const online = state.sessionOnlineCount || 0;
    const quizLive = state.quiz?.quizLiveCount ?? state.quizLiveCount ?? 0;
    const rolls = state.quiz?.quizLiveRolls || state.quizLiveRolls || [];
    if (facGenOnlinePill) {
      facGenOnlinePill.textContent = `${online} in session`;
    }
    if (!state.quiz) return;
    if (facLobbySessionCount) facLobbySessionCount.textContent = String(online);
    if (facLobbyQuizCount) facLobbyQuizCount.textContent = String(quizLive);
    if (btnSyncSessionCount) btnSyncSessionCount.textContent = `Match Session (${online})`;
    if (facTargetStudents && !state.targetManuallySet && document.activeElement !== facTargetStudents) {
      const autoVal = Math.max(1, online || state.quiz.minStudents || 1);
      facTargetStudents.value = String(autoVal);
    }
    const target = getTargetStudentsCount();
    if (facLobbyRolls) {
      facLobbyRolls.innerHTML = rolls.length > 0
        ? rolls.map((r) => `<span class="lobby-roll-badge">● ${esc(r)}</span>`).join("")
        : `<span class="muted">No students in quiz lobby yet.</span>`;
    }
    if (facLobbyStatusNote) {
      if (!state.quiz.launched) {
        facLobbyStatusNote.textContent = `Session has ${online} live student${online === 1 ? "" : "s"}. Open the waiting room so everyone can enter before Question 1 starts.`;
      } else if (state.quiz.phase === "lobby") {
        facLobbyStatusNote.textContent = quizLive >= target
          ? `All ${quizLive}/${target} students are in the live quiz lobby — ready to start together!`
          : `Waiting for students to join: ${quizLive} of ${target} in live quiz lobby.`;
      }
    }
    if (state.quiz.phase === "lobby") {
      const startBtn = facStageControls.querySelector('[data-qctrl="start"]');
      if (startBtn) {
        const ready = quizLive >= target;
        startBtn.disabled = !ready;
        startBtn.textContent = ready
          ? `🚀 Start Question 1 Together (${quizLive} Ready)`
          : `⏳ Waiting for Students (${quizLive}/${target})`;
      }
      const lobbyTitleEl = facStageBody.querySelector(".rt-question-banner h2");
      if (lobbyTitleEl) {
        lobbyTitleEl.textContent = `Waiting Room Open: ${quizLive} / ${target} Students Joined`;
      }
    }
  }

  function renderFacultyArena() {
    const qz = state.quiz;
    if (!qz) {
      facGenCard.classList.remove("hidden");
      facHostStage.classList.add("hidden");
      updateLobbyUiOnly();
      return;
    }

    facGenCard.classList.add("hidden");
    facHostStage.classList.remove("hidden");

    const idx = qz.currentIndex || 0;
    const total = qz.questionCount || qz.questions.length;
    const q = qz.questions[idx];
    const counts = qz.currentOptionCounts || [];
    const showLobbyPanel = !qz.launched || qz.phase === "lobby";
    if (facLobbyPanel) facLobbyPanel.classList.toggle("hidden", !showLobbyPanel);

    updateLobbyUiOnly();
    const quizLive = qz.quizLiveCount ?? state.quizLiveCount ?? 0;
    const target = getTargetStudentsCount();

    facStageTitle.textContent = qz.title;
    facAnsweredPill.textContent = showLobbyPanel
      ? `${quizLive} in quiz`
      : `${qz.currentAnsweredCount || 0} answered`;

    if (!qz.launched) {
      facStageMeta.textContent = `Draft Ready · ${total} Questions · ${qz.timePerQuestion}s/Q · ${qz.difficulty.toUpperCase()}`;
    } else if (qz.phase === "lobby") {
      facStageMeta.textContent = `Live Waiting Room · ${total} Questions · ${qz.timePerQuestion}s/Q`;
    } else if (qz.phase === "finished") {
      facStageMeta.textContent = `Quiz Finished · Final Podium`;
    } else {
      facStageMeta.textContent = `Question ${idx + 1} of ${total} · ${qz.phase === "reveal" ? "Answer Revealed" : "Live Countdown"}`;
    }

    if (qz.phase === "lobby") {
      facStageBody.innerHTML = `
        <div class="rt-question-banner ai-card-pulse">
          <div class="role-kicker">Waiting Room Live · Synchronized Start</div>
          <h2>Waiting Room Open: ${quizLive} / ${target} Students Joined</h2>
          <p class="muted" style="margin-top: 8px;">Students now see "Join Live Quiz Lobby" on their screen. Once the target students join, start Question 1 together for everyone.</p>
        </div>
      `;
    } else if (qz.phase === "finished") {
      facStageBody.innerHTML = `
        <div class="rt-question-banner">
          <h2>🎉 Quiz Complete! Final Standings</h2>
          <p class="muted" style="margin-top: 6px;">Top performers based on accuracy + answer speed.</p>
        </div>
      `;
    } else if (q) {
      const showCorrect = qz.phase === "reveal" || !qz.launched;
      facStageBody.innerHTML = `
        <div class="rt-question-banner">
          <div class="muted" style="margin-bottom: 6px;">${q.type === "multiple" ? "MULTI-SELECT (Select all correct)" : q.type === "truefalse" ? "TRUE OR FALSE" : "SINGLE CORRECT"}</div>
          <h2>${esc(q.prompt)}</h2>
        </div>
        <div class="rt-tiles">
          ${q.options.map((opt, oi) => {
            const isCorrect = Array.isArray(q.correctIndices) && q.correctIndices.includes(oi);
            const cls = showCorrect ? (isCorrect ? "is-correct" : (qz.launched ? "dimmed" : "")) : "";
            return `
              <div class="rt-tile rt-tile-${oi % 4} ${cls}" style="cursor: default;">
                <span class="rt-shape">${SHAPES[oi % 5]}</span>
                <span>${esc(opt)}</span>
                <span class="rt-tile-count">${counts[oi] || 0}</span>
              </div>
            `;
          }).join("")}
        </div>
        ${showCorrect && q.explanation ? `<div class="quiz-q-explain" style="margin-top: 12px;">💡 ${esc(q.explanation)}</div>` : ""}
      `;
    }

    const ctrlBtns = [];
    if (!qz.launched) {
      ctrlBtns.push(`<button type="button" class="btn btn-lav" data-qctrl="open_lobby">📢 Open Quiz Waiting Room</button>`);
    } else if (qz.phase === "lobby") {
      const ready = quizLive >= target;
      ctrlBtns.push(`<button type="button" class="btn btn-lav" data-qctrl="start" ${ready ? "" : "disabled"}>${ready ? `🚀 Start Question 1 Together (${quizLive} Ready)` : `⏳ Waiting for Students (${quizLive}/${target})`}</button>`);
    } else if (qz.phase === "question") {
      ctrlBtns.push(`<button type="button" class="btn btn-mint" data-qctrl="reveal">Show Answer &amp; Podium</button>`);
      ctrlBtns.push(`<button type="button" class="btn btn-soft" data-qctrl="finish">End Quiz</button>`);
    } else if (qz.phase === "reveal") {
      if (idx + 1 < total) {
        ctrlBtns.push(`<button type="button" class="btn btn-lav" data-qctrl="next">Next Question (${idx + 2}/${total}) →</button>`);
      } else {
        ctrlBtns.push(`<button type="button" class="btn btn-mint" data-qctrl="finish">🏆 Show Final Podium</button>`);
      }
    } else if (qz.phase === "finished") {
      ctrlBtns.push(`<button type="button" class="btn btn-lav" data-qctrl="restart">↻ Replay From Q1</button>`);
    }
    facStageControls.innerHTML = ctrlBtns.join("");

    facStageControls.querySelectorAll("[data-qctrl]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const act = btn.dataset.qctrl;
        btn.disabled = true;
        try {
          if (act === "restart") {
            const res = await apiPost("/api/quiz/launch", { roomCode: state.roomCode, reset: true, launched: true, openLobby: true, minStudents: getTargetStudentsCount() });
            state.quiz = res.quiz;
          } else {
            const payload = { roomCode: state.roomCode, action: act };
            if (act === "open_lobby" || act === "start") {
              payload.minStudents = getTargetStudentsCount();
            }
            const res = await apiPost("/api/quiz/control", payload);
            state.quiz = res.quiz;
          }
          renderArena();
        } catch (err) {
          showToast(err.message);
        } finally {
          updateLobbyUiOnly();
        }
      });
    });

    const lb = qz.leaderboard || [];
    if (lb.length > 0 && (qz.phase === "reveal" || qz.phase === "finished" || (qz.launched && qz.phase !== "lobby"))) {
      facLeaderboardBox.classList.remove("hidden");
      facLeaderboardList.innerHTML = renderLeaderboardRows(lb);
    } else {
      facLeaderboardBox.classList.add("hidden");
    }

    ensureTimerLoop();
  }

  function renderStudentArena() {
    const qz = state.quiz;
    stuPointsPill.textContent = `${qz?.myPoints || 0} pts`;

    if (!qz || !qz.launched || qz.phase === "lobby") {
      const lobbyCount = qz?.quizLiveCount || state.quizLiveCount || 1;
      stuStageMeta.textContent = `Room ${state.roomCode} · Roll ${state.rollNo}`;
      stuStageTitle.textContent = qz && qz.phase === "lobby"
        ? (qz.title || "Quiz Waiting Room")
        : "Waiting for Faculty to Open Quiz...";
      stuStageBody.innerHTML = `
        <div class="rt-question-banner ai-card-pulse">
          <div class="role-kicker">${qz && qz.phase === "lobby" ? `Live Lobby · ${lobbyCount} Student${lobbyCount === 1 ? "" : "s"} Ready` : "Stand By"}</div>
          <h2>✦ ${qz && qz.phase === "lobby" ? "You're In! Get Ready" : "Get Ready!"}</h2>
          <p class="muted" style="margin-top: 8px;">As soon as everyone joins and faculty clicks Start, Question 1 will begin for all students at the exact same time.</p>
        </div>
      `;
      ensureTimerLoop();
      return;
    }

    const idx = qz.currentIndex || 0;
    const total = qz.questionCount || qz.questions.length;
    const q = qz.questions[idx];
    if (q && state.lastQuestionId !== q.id) {
      state.lastQuestionId = q.id;
      state.multiSelected.clear();
    }

    stuStageTitle.textContent = qz.title;

    if (qz.phase === "finished") {
      stuStageMeta.textContent = `Quiz Complete · Rank ${qz.myRank ? `#${qz.myRank}` : "-"}`;
      stuStageBody.innerHTML = `
        <div class="rt-question-banner">
          <h2>🏆 Final Score: ${qz.myPoints || 0} pts</h2>
          <p class="muted" style="margin-top: 6px;">${qz.myRank ? `You finished #${qz.myRank} in ${esc(state.roomCode)}!` : "Thanks for playing!"}</p>
        </div>
        <h3 style="font-size: 0.96rem; margin-bottom: 8px;">Top Leaderboard</h3>
        <div class="rt-podium">${renderLeaderboardRows(qz.leaderboard || [])}</div>
      `;
      ensureTimerLoop();
      return;
    }

    if (!q) return;

    const myAns = qz.myQuestionAnswer;
    const isReveal = qz.phase === "reveal";
    stuStageMeta.textContent = `Question ${idx + 1} of ${total} · ${qz.timePerQuestion}s Timer`;

    if (isReveal) {
      const bannerMsg = myAns
        ? (myAns.isCorrect ? `✅ Correct! +${myAns.points} pts` : "❌ Missed this round — check the highlighted answer!")
        : "⌛ Time's up!";
      stuStageBody.innerHTML = `
        <div class="rt-question-banner">
          <div class="role-kicker">${bannerMsg}</div>
          <h2>${esc(q.prompt)}</h2>
        </div>
        <div class="rt-tiles">
          ${q.options.map((opt, oi) => {
            const isCorrect = Array.isArray(q.correctIndices) && q.correctIndices.includes(oi);
            const wasPicked = myAns && myAns.selectedIndices.includes(oi);
            return `
              <div class="rt-tile rt-tile-${oi % 4} ${isCorrect ? "is-correct" : "dimmed"} ${wasPicked ? "selected" : ""}" style="cursor: default;">
                <span class="rt-shape">${isCorrect ? "✓" : SHAPES[oi % 5]}</span>
                <span>${esc(opt)}</span>
              </div>
            `;
          }).join("")}
        </div>
        ${q.explanation ? `<div class="quiz-q-explain" style="margin-top: 12px;">💡 ${esc(q.explanation)}</div>` : ""}
        <div style="margin-top: 16px;">
          <h3 style="font-size: 0.92rem; margin-bottom: 8px;">Live Standings ${qz.myRank ? `(Your Rank: #${qz.myRank})` : ""}</h3>
          <div class="rt-podium">${renderLeaderboardRows((qz.leaderboard || []).slice(0, 5))}</div>
        </div>
      `;
      ensureTimerLoop();
      return;
    }

    // Active Question phase (choices recorded now, decision & points wait until timer ends)
    const isMulti = q.type === "multiple";
    const pendingPicked = myAns ? myAns.selectedIndices : [];
    if (myAns && !isMulti) {
      stuStageBody.innerHTML = `
        <div class="rt-question-banner ai-card-pulse">
          <div class="role-kicker">Selection Recorded · Awaiting Timer</div>
          <h2>Decision &amp; points will be calculated once the timer finishes!</h2>
          <p class="muted" style="margin-top: 8px;">Tap any option below if you want to change your choice before 0s.</p>
        </div>
        <div class="rt-tiles">
          ${q.options.map((opt, oi) => `
            <button type="button" class="rt-tile rt-tile-${oi % 4} ${pendingPicked.includes(oi) ? "selected" : ""}" data-stu-opt="${oi}">
              <span class="rt-shape">${SHAPES[oi % 5]}</span>
              <span>${esc(opt)}</span>
            </button>
          `).join("")}
        </div>
      `;
    } else {
      stuStageBody.innerHTML = `
        <div class="rt-question-banner">
          <div class="muted" style="margin-bottom: 6px;">${isMulti ? "MULTI-SELECT · Select options & save before timer ends" : "SELECT YOUR ANSWER BEFORE THE TIMER FINISHES"}</div>
          <h2>${esc(q.prompt)}</h2>
        </div>
        <div class="rt-tiles">
          ${q.options.map((opt, oi) => {
            const picked = isMulti ? (state.multiSelected.size ? state.multiSelected.has(oi) : pendingPicked.includes(oi)) : pendingPicked.includes(oi);
            return `
              <button type="button" class="rt-tile rt-tile-${oi % 4} ${picked ? "selected" : ""}" data-stu-opt="${oi}">
                <span class="rt-shape">${SHAPES[oi % 5]}</span>
                <span>${esc(opt)}</span>
              </button>
            `;
          }).join("")}
        </div>
        ${isMulti ? `
          <div style="display: flex; justify-content: center; margin-top: 16px;">
            <button type="button" class="btn btn-lav" id="btn-stu-lock-multi">${myAns ? "Update Saved Selection" : `Save Selection (${state.multiSelected.size} selected)`}</button>
          </div>
        ` : ""}
      `;
    }

    async function submitStudentAnswer(selectedIndices) {
      try {
        const res = await apiPost("/api/quiz/answer", {
          roomCode: state.roomCode,
          rollNo: state.rollNo,
          questionId: q.id,
          selectedIndices
        });
        state.quiz = res.quiz;
        renderStudentArena();
      } catch (err) {
        showToast(err.message);
      }
    }

    stuStageBody.querySelectorAll("[data-stu-opt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const oi = Number(btn.dataset.stuOpt);
        if (isMulti) {
          if (state.multiSelected.has(oi)) state.multiSelected.delete(oi);
          else state.multiSelected.add(oi);
          renderStudentArena();
        } else {
          submitStudentAnswer([oi]);
        }
      });
    });

    if (isMulti) {
      const lockBtn = document.getElementById("btn-stu-lock-multi");
      lockBtn.addEventListener("click", () => {
        if (state.multiSelected.size === 0) {
          showToast("Tap at least one option first!");
          return;
        }
        submitStudentAnswer(Array.from(state.multiSelected).sort((a, b) => a - b));
      });
    }

    ensureTimerLoop();
  }

  function renderArena() {
    quizRoomBadge.textContent = `Room ${state.roomCode || "----"}`;
    quizRoleBadge.textContent = state.role === "faculty" ? "Faculty Host" : `Student · ${state.rollNo}`;

    if (state.role === "faculty") {
      if (quizAiPill) quizAiPill.classList.remove("hidden");
      facArena.classList.remove("hidden");
      stuArena.classList.add("hidden");
      renderFacultyArena();
    } else {
      document.title = "Spot — Real Timed Quiz";
      if (quizAiPill) quizAiPill.classList.add("hidden");
      stuArena.classList.remove("hidden");
      facArena.classList.add("hidden");
      renderStudentArena();
    }
  }

  // Faculty Generator Form
  function setQuizPdfFile(file) {
    if (!file) {
      state.quizFile = null;
      quizPdfLabel.textContent = "Drop lecture PDF here or click to browse (max 5MB)";
      return;
    }
    if (!file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
      quizGenStatus.textContent = "Please select a PDF file.";
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      quizGenStatus.textContent = "PDF must be 5 MB or smaller.";
      return;
    }
    quizGenStatus.textContent = "";
    state.quizFile = file;
    quizPdfLabel.textContent = `${file.name}`;
  }

  quizPdfInput.addEventListener("change", () => setQuizPdfFile(quizPdfInput.files[0] || null));
  quizDropzone.addEventListener("dragover", (e) => { e.preventDefault(); quizDropzone.classList.add("dragover"); });
  quizDropzone.addEventListener("dragleave", () => quizDropzone.classList.remove("dragover"));
  quizDropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    quizDropzone.classList.remove("dragover");
    if (e.dataTransfer?.files?.[0]) setQuizPdfFile(e.dataTransfer.files[0]);
  });

  quizGenForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    quizGenStatus.textContent = "";
    const file = state.quizFile || quizPdfInput.files[0] || null;
    const topicText = quizTopicText.value.trim();
    if (!file && topicText.length < 3) {
      quizGenStatus.textContent = "Drop a PDF or enter a topic / notes first.";
      return;
    }
    btnGenerateQuiz.disabled = true;
    btnGenerateQuiz.textContent = "✦ Generating with Gemini...";
    try {
      let dataBase64 = "";
      let fileName = "";
      if (file) {
        dataBase64 = await readFileAsBase64(file);
        fileName = file.name;
      }
      const res = await apiPost("/api/quiz/generate", {
        roomCode: state.roomCode,
        title: quizTitleInput.value.trim(),
        topicText,
        fileName,
        dataBase64,
        difficulty: quizDifficulty.value,
        count: Number(quizCount.value),
        questionModel: quizModel.value,
        timePerQuestion: Number(quizSeconds.value),
        autoLaunch: false
      });
      state.quiz = res.quiz;
      renderArena();
      showToast("Quiz generated! Ready to host live.");
    } catch (err) {
      quizGenStatus.textContent = err.message;
    } finally {
      btnGenerateQuiz.disabled = false;
      btnGenerateQuiz.textContent = "✦ Generate AI Quiz";
    }
  });

  if (facTargetStudents) {
    facTargetStudents.addEventListener("input", () => {
      state.targetManuallySet = true;
      updateLobbyUiOnly();
    });
  }

  if (btnSyncSessionCount) {
    btnSyncSessionCount.addEventListener("click", () => {
      state.targetManuallySet = false;
      if (facTargetStudents) {
        facTargetStudents.value = String(Math.max(1, state.sessionOnlineCount || 1));
      }
      updateLobbyUiOnly();
    });
  }

  btnFacNewQuiz.addEventListener("click", async () => {
    try {
      await apiPost("/api/quiz/close", { roomCode: state.roomCode });
      state.quiz = null;
      state.targetManuallySet = false;
      renderArena();
    } catch (err) {
      showToast(err.message);
    }
  });

  function showQuizAuthPrompt() {
    quizAuthCard.classList.remove("hidden");
    facArena.classList.add("hidden");
    stuArena.classList.add("hidden");
    quizAuthRoom.value = state.roomCode;
    if (state.role === "faculty") {
      quizAuthTitle.textContent = "Faculty Quiz Studio Login";
      quizAuthSub.textContent = "Sign in with your Room Code, Faculty Username/Email, and Password.";
    } else {
      quizAuthTitle.textContent = "Join Timed Quiz Arena";
      quizAuthSub.textContent = "Sign in with your Room Code, Student Username/Email, and Password.";
    }
  }

  // Direct link Auth fallback
  quizAuthForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    quizAuthError.classList.add("hidden");
    const submitBtn = quizAuthForm.querySelector('button[type="submit"]');
    const prevText = submitBtn ? submitBtn.textContent : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Entering Arena...";
    }
    const room = quizAuthRoom.value.trim().toUpperCase();
    const username = quizAuthUser.value.trim();
    const password = quizAuthPass.value;
    try {
      if (state.role === "faculty") {
        const res = await apiPost("/api/faculty/auth", { roomCode: room, username, password });
        state.roomCode = res.roomCode;
        state.facultyToken = res.token;
        state.studentToken = "";
        state.facultyName = res.facultyName || "Faculty";
        saveTabSession({ role: "faculty", token: res.token, userId: res.faculty?.id || "", roomCode: state.roomCode });
      } else {
        const res = await apiPost("/api/student/login", { roomCode: room, username, password });
        state.roomCode = res.roomCode;
        state.studentToken = res.token;
        state.facultyToken = "";
        state.rollNo = res.rollNo;
        saveTabSession({ role: "student", token: res.token, userId: res.student?.id || "", rollNo: res.rollNo, roomCode: state.roomCode });
      }
      quizAuthPass.value = "";
      quizAuthCard.classList.add("hidden");
      connectQuizStream();
    } catch (err) {
      quizAuthError.textContent = err.message;
      quizAuthError.classList.remove("hidden");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = prevText;
      }
    }
  });

  async function restoreOrVerifyQuizSession() {
    const tabSession = readTabSession();
    try {
      if (tabSession && tabSession.role === state.role && tabSession.token) {
        if (state.role === "faculty") {
          const reqRoom = state.roomCode || tabSession.roomCode || "";
          const qs = reqRoom ? `?room=${encodeURIComponent(reqRoom)}` : "";
          const meRes = await fetch(`/api/faculty/me${qs}`, {
            headers: { "X-Faculty-Token": tabSession.token },
            cache: "no-store"
          });
          if (meRes.ok) {
            const me = await meRes.json();
            const resolvedRoom = reqRoom && me.rooms?.some((r) => r.roomCode === reqRoom) ? reqRoom : (me.roomCode || "");
            if (me.ok && me.faculty && resolvedRoom) {
              state.facultyToken = tabSession.token;
              state.facultyName = me.faculty.name || "Faculty";
              state.roomCode = resolvedRoom;
              quizAuthCard.classList.add("hidden");
              if (!state.sseAbort && !state.es) connectQuizStream();
              return true;
            }
          }
        } else if (state.role === "student") {
          const meRes = await fetch("/api/student/me", {
            headers: { "X-Student-Token": tabSession.token },
            cache: "no-store"
          });
          if (meRes.ok) {
            const me = await meRes.json();
            if (me.ok && me.student) {
              const targetRoom = me.student.roomCode || "";
              if (targetRoom && (!state.roomCode || state.roomCode === targetRoom)) {
                state.studentToken = tabSession.token;
                state.rollNo = me.student.rollNo;
                state.roomCode = targetRoom;
                quizAuthCard.classList.add("hidden");
                if (!state.sseAbort && !state.es) connectQuizStream();
                return true;
              }
            }
          }
        }
      }
    } catch (_) {}
    if (tabSession && tabSession.token) {
      handleQuizSessionExpired("Your session expired. Please sign in again.");
    } else {
      closeQuizLiveStream();
      state.facultyToken = "";
      state.studentToken = "";
      showQuizAuthPrompt();
      if (quizAuthError) quizAuthError.classList.add("hidden");
    }
    return false;
  }

  window.addEventListener("pageshow", (e) => {
    if (e.persisted || state.facultyToken || state.studentToken) {
      restoreOrVerifyQuizSession();
    }
  });

  window.addEventListener("popstate", () => {
    restoreOrVerifyQuizSession();
  });

  (async function init() {
    await restoreOrVerifyQuizSession();
  })();
})();

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const spotDir = path.resolve(__dirname, "..");
const dbPath = path.join(spotDir, "data", "db.json");
const hadDb = fs.existsSync(dbPath);
const origDb = hadDb ? fs.readFileSync(dbPath, "utf8") : null;

if (hadDb) fs.unlinkSync(dbPath);
const { server } = require(path.join(spotDir, "server.js"));

let base = "";
let adminToken = "";
let facultyToken = "";
const roomCode = "TS99";

async function readSseSnapshot(qs) {
  const controller = new AbortController();
  const resp = await fetch(`${base}/api/stream?${qs}`, { signal: controller.signal });
  const reader = resp.body.getReader();
  let buf = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += Buffer.from(value).toString("utf8");
      const m = buf.match(/event: snapshot\ndata: ([^\n]+)\n/);
      if (m) return JSON.parse(m[1]);
    }
  } finally {
    controller.abort();
  }
  throw new Error("No SSE snapshot received");
}

test.before(async () => {
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  if (hadDb) fs.writeFileSync(dbPath, origDb, "utf8");
  else if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
});

test("Client JS scripts compile cleanly and HTML structural invariants hold", async () => {
  for (const rel of ["public/app.js", "public/quiz.js", "public/qr.js"]) {
    new vm.Script(fs.readFileSync(path.join(spotDir, rel), "utf8"), { filename: rel });
  }
  const html = fs.readFileSync(path.join(spotDir, "public", "index.html"), "utf8");
  const facControls = html.match(/<div class="faculty-controls">[\s\S]*?<\/div>/);
  assert.ok(facControls && !facControls[0].includes("btn-copy-link"), "btn-copy-link must not sit beside Chime On");
  assert.ok(!html.includes("fac-alert-count"), "Alerts stat beside Students must be removed");
  assert.ok(html.includes("End Class"), "Faculty action should be simplified to single End Class button");
  assert.ok(!html.includes("Close Session") && !html.includes("End Session"), "Confusing End Session / Close Session labels must be removed");
  assert.ok(!html.includes("btn-exit-role") && !html.includes("btn-ai-answer-all"), "Exit and manual AI trigger buttons must be removed");
  assert.ok(html.includes('id="student-review-modal"'), "Student rating must be a timed popup modal, not a static card");
  assert.ok(!html.includes('id="student-review-card"'), "Static student review card must be removed");

  const qrModal = html.match(/<div class="modal-backdrop hidden" id="qr-modal">[\s\S]*?<\/body>/);
  assert.ok(qrModal && qrModal[0].includes('class="qr-link-label">Link</span>') && qrModal[0].includes('id="btn-copy-link"'));

  const gitignore = fs.readFileSync(path.join(spotDir, ".gitignore"), "utf8");
  assert.match(gitignore, /^\.env$/m, ".gitignore must exclude .env");

  const quizRoute = await fetch(`${base}/quiz`);
  assert.equal(quizRoute.status, 200);
  const quizHtml = await quizRoute.text();
  assert.ok(quizHtml.includes("Spot Real Timed Quiz"));
  assert.ok(html.includes("btn-start-session") && html.includes("btn-why-spot"));
  assert.ok(html.includes("hero-spot-title") && !html.includes("rt-highlight"));
  assert.ok(!html.includes("adm-count-classes") && !html.includes("adm-count-admins"));
  assert.ok(!html.includes("Gemini 3.1") && !quizHtml.includes("Gemini 3.1"));
  assert.ok(!html.toLowerCase().includes("kahoot") && !quizHtml.toLowerCase().includes("kahoot"));
});

test("Static assets negotiate gzip compression and ETag 304 caching", async () => {
  const first = await fetch(`${base}/style.css`, { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(first.status, 200);
  const etag = first.headers.get("etag");
  assert.ok(etag, "ETag header missing");

  const cached = await fetch(`${base}/style.css`, { headers: { "If-None-Match": etag } });
  assert.equal(cached.status, 304);
});

test("App Creator vs College Session Admin separation and session setup", async () => {
  const blankPass = await fetch(`${base}/api/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Admin", username: "a@example.edu", password: "    " })
  });
  assert.equal(blankPass.status, 400);

  const creator = await (await fetch(`${base}/api/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "App Creator", username: "creator@example.edu", password: "samplePass123" })
  })).json();
  assert.ok(creator.ok && creator.token && creator.admin.role === "creator");
  const creatorToken = creator.token;

  const second = await fetch(`${base}/api/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Attacker", username: "evil@example.edu", password: "pass123" })
  });
  assert.equal(second.status, 403);

  // App Creator cannot directly create faculty or sessions (belongs to College Session Admin)
  const creatorBlocked = await fetch(`${base}/api/admin/classes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": creatorToken },
    body: JSON.stringify({ name: "CS-101", roomCode })
  });
  assert.equal(creatorBlocked.status, 403);

  // App Creator assigns a College Session Admin
  const assigned = await (await fetch(`${base}/api/admin/assign-admin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": creatorToken },
    body: JSON.stringify({
      name: "Campus Coordinator",
      collegeName: "Sample Engineering College",
      username: "sessionadmin@college.edu",
      password: "collegePass123"
    })
  })).json();
  assert.ok(assigned.ok && assigned.sessionAdmin.role === "session_admin");

  const saLogin = await (await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "sessionadmin@college.edu", password: "collegePass123" })
  })).json();
  assert.ok(saLogin.ok && saLogin.token && saLogin.admin.role === "session_admin");
  adminToken = saLogin.token;

  const weakCode = await fetch(`${base}/api/admin/faculties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Prof. Sample", department: "CS", code: "1" })
  });
  assert.equal(weakCode.status, 400);

  const goodFac = await (await fetch(`${base}/api/admin/faculties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Prof. Sample", department: "CS", code: "4567" })
  })).json();
  assert.ok(goodFac.ok);

  const cls = await (await fetch(`${base}/api/admin/classes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "CS-101", roomCode, facultyId: goodFac.faculty.id })
  })).json();
  assert.ok(cls.ok);

  const facAuth = await (await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, pin: "4567" })
  })).json();
  assert.ok(facAuth.ok && facAuth.token);
  facultyToken = facAuth.token;
});

test("Empty uploads and unauthenticated upvotes are rejected", async () => {
  const emptyFile = await fetch(`${base}/api/resources`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, facultyToken, fileName: "empty.txt", dataBase64: "data:text/plain;base64," })
  });
  assert.equal(emptyFile.status, 400);

  const post = await (await fetch(`${base}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, clientId: "s1", rollNo: "23CSD041", type: "doubt", text: "Test <script>alert(1)</script>" })
  })).json();
  assert.ok(post.item && post.item.id);

  const badVote = await fetch(`${base}/api/items/${post.item.id}/upvote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, clientId: "s2" })
  });
  assert.equal(badVote.status, 400);
});

test("Gemini-only quiz generation, answer secrecy before submission, scoring, and duplicate block", async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const origFetch = global.fetch;
  delete process.env.GEMINI_API_KEY;

  try {
    // 1. Without GEMINI_API_KEY, quiz generation returns 503 (no offline fallback)
    const missingKey = await origFetch(`${base}/api/quiz/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, topicText: "Binary Trees", difficulty: "medium", count: 4, questionModel: "single" })
    });
    assert.equal(missingKey.status, 503);

    // 2. With GEMINI_API_KEY set, intercept outbound Gemini API calls only
    process.env.GEMINI_API_KEY = "test-gemini-key";
    let sawPdfInline = false;
    let sawTopicPrompt = false;

    global.fetch = async (url, opts) => {
      const urlStr = String(url);
      if (urlStr.startsWith("https://generativelanguage.googleapis.com/")) {
        assert.ok(urlStr.includes("models/gemini-3.1-flash-lite"));
        const reqBody = JSON.parse(opts.body);
        const parts = reqBody.contents[0].parts;
        if (parts.some((p) => p.inline_data && p.inline_data.mime_type === "application/pdf")) {
          sawPdfInline = true;
        }
        if (parts.some((p) => p.text && p.text.includes("Binary Search Trees"))) {
          sawTopicPrompt = true;
        }
        const modelText = parts.find((p) => p.text)?.text || "";
        const sampleQuestions = [
          {
            prompt: "Sample Question 1",
            type: modelText.includes("type 'truefalse'") ? "truefalse" : modelText.includes("type 'multiple'") ? "multiple" : "single",
            options: modelText.includes("type 'truefalse'") ? ["True", "False"] : ["Alpha", "Beta", "Gamma", "Delta"],
            correctIndices: modelText.includes("type 'multiple'") ? [0, 2] : [0],
            explanation: "Sample explanation 1."
          },
          {
            prompt: "Sample Question 2",
            type: modelText.includes("type 'truefalse'") ? "truefalse" : modelText.includes("type 'multiple'") ? "multiple" : modelText.includes("Mix question types") ? "multiple" : "single",
            options: modelText.includes("type 'truefalse'") ? ["True", "False"] : ["One", "Two", "Three", "Four"],
            correctIndices: (modelText.includes("type 'multiple'") || modelText.includes("Mix question types")) ? [1, 3] : [1],
            explanation: "Sample explanation 2."
          },
          {
            prompt: "Sample Question 3",
            type: modelText.includes("type 'multiple'") ? "multiple" : modelText.includes("type 'truefalse'") || modelText.includes("Mix question types") ? "truefalse" : "single",
            options: (modelText.includes("type 'truefalse'") || modelText.includes("Mix question types")) ? ["True", "False"] : ["Red", "Blue", "Green", "Yellow"],
            correctIndices: modelText.includes("type 'multiple'") ? [0, 1] : [0],
            explanation: "Sample explanation 3."
          },
          {
            prompt: "Sample Question 4",
            type: modelText.includes("type 'truefalse'") ? "truefalse" : modelText.includes("type 'multiple'") ? "multiple" : "single",
            options: modelText.includes("type 'truefalse'") ? ["True", "False"] : ["East", "West", "North", "South"],
            correctIndices: modelText.includes("type 'multiple'") ? [0, 3] : [2],
            explanation: "Sample explanation 4."
          }
        ];
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ title: "AI Generated Quiz", questions: sampleQuestions }) }] } }]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return origFetch(url, opts);
    };

    const pdfB64 = `data:application/pdf;base64,${Buffer.from("%PDF-1.4\n%%EOF").toString("base64")}`;
    let lastGenerated = null;
    for (const model of ["single", "multiple", "truefalse", "mixed"]) {
      const gen = await (await origFetch(`${base}/api/quiz/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
        body: JSON.stringify({
          roomCode,
          fileName: model === "single" ? "DBMS_Notes.pdf" : "",
          dataBase64: model === "single" ? pdfB64 : "",
          topicText: model === "single" ? "" : "Binary Search Trees",
          difficulty: model === "mixed" ? "hard" : "medium",
          count: 4,
          questionModel: model,
          autoLaunch: false
        })
      })).json();
      assert.ok(gen.ok && gen.quiz.questions.length === 4);
      assert.equal(gen.quiz.generator, "Gemini AI");
      assert.equal(gen.quiz.launched, false);
      if (model !== "mixed") {
        assert.ok(gen.quiz.questions.every((q) => q.type === model));
      } else {
        assert.ok(new Set(gen.quiz.questions.map((q) => q.type)).size >= 2);
      }
      lastGenerated = gen.quiz;
    }

    assert.ok(sawPdfInline && sawTopicPrompt);

    await origFetch(`${base}/api/student/enter`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, rollNo: "23CSD041", clientId: "s1" })
    });

    const preLaunch = await readSseSnapshot(`room=${roomCode}&role=student&clientId=s1&rollNo=23CSD041`);
    assert.equal(preLaunch.quiz, null);

    const launched = await (await origFetch(`${base}/api/quiz/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, launched: true })
    })).json();
    assert.ok(launched.ok && launched.quiz.launched);

    const liveSnap = await readSseSnapshot(`room=${roomCode}&role=student&clientId=s1&rollNo=23CSD041`);
    assert.ok(liveSnap.quiz && liveSnap.quiz.questions.every((q) => q.correctIndices === undefined));

    const answers = {};
    for (const q of lastGenerated.questions) answers[q.id] = q.correctIndices;

    const submitted = await (await origFetch(`${base}/api/quiz/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, rollNo: "23CSD041", answers })
    })).json();
    assert.equal(submitted.quiz.mySubmission.score, 4);
    assert.ok(Array.isArray(submitted.quiz.questions[0].correctIndices));

    const dup = await origFetch(`${base}/api/quiz/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, rollNo: "23CSD041", answers })
    });
    assert.equal(dup.status, 409);

    // 3. Real Timed round: points stay undecided while timer runs, and calculate ONLY once timer finishes / reveals
    const started = await (await origFetch(`${base}/api/quiz/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "start" })
    })).json();
    assert.equal(started.quiz.phase, "question");
    assert.equal(started.quiz.currentIndex, 0);

    const q0 = started.quiz.questions[0];
    const wrongIndex = [0, 1, 2, 3].find((i) => !q0.correctIndices.includes(i));
    const kPick1 = await (await origFetch(`${base}/api/quiz/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, rollNo: "23CSD041", questionId: q0.id, selectedIndices: [wrongIndex] })
    })).json();
    assert.ok(kPick1.ok && kPick1.pendingDecision === true);
    assert.equal(kPick1.answer.points, null, "Points must NOT be added before timer finishes");
    assert.equal(kPick1.quiz.myPoints, 0);

    // Student changes selection before timer ends — still 0 pts until timer finishes
    const kPick2 = await (await origFetch(`${base}/api/quiz/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, rollNo: "23CSD041", questionId: q0.id, selectedIndices: q0.correctIndices })
    })).json();
    assert.ok(kPick2.ok && kPick2.answer.decided === false);
    assert.equal(kPick2.quiz.myPoints, 0);

    const revealed = await (await origFetch(`${base}/api/quiz/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "reveal" })
    })).json();
    assert.equal(revealed.quiz.phase, "reveal");
    const boardRow = revealed.quiz.leaderboard.find((r) => r.rollNo === "23CSD041");
    assert.ok(boardRow && boardRow.points >= 1000, "Points must be decided & added on reveal / timer completion");

    const afterReveal = await origFetch(`${base}/api/quiz/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, rollNo: "23CSD041", questionId: q0.id, selectedIndices: q0.correctIndices })
    });
    assert.equal(afterReveal.status, 409, "Cannot answer after timer completed / reveal");

    const nextQ = await (await origFetch(`${base}/api/quiz/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "next" })
    })).json();
    assert.equal(nextQ.quiz.currentIndex, 1);
    assert.equal(nextQ.quiz.phase, "question");
  } finally {
    global.fetch = origFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

test("Post-class missed doubts support manual faculty reply and 1-click private Gemini AI answer", async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const origFetch = global.fetch;

  try {
    process.env.GEMINI_API_KEY = "test-gemini-key";

    const dA = await (await origFetch(`${base}/api/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, clientId: "sA", rollNo: "23CSD051", type: "doubt", text: "Why does B+ tree store all values in leaves?" })
    })).json();
    assert.ok(dA.item && dA.item.id);

    const dB = await (await origFetch(`${base}/api/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, clientId: "sB", rollNo: "23CSD052", type: "doubt", text: "What is primary key uniqueness?" })
    })).json();
    assert.ok(dB.item && dB.item.id);

    let answeredIds = [];
    global.fetch = async (url, opts) => {
      if (String(url).startsWith("https://generativelanguage.googleapis.com/")) {
        const payload = JSON.parse(opts.body);
        const prompt = payload.contents[0].parts[0].text;
        const m = prompt.match(/Questions JSON:\n([^\n]+)/);
        const parsedQs = m ? JSON.parse(m[1]) : [];
        answeredIds = parsedQs.map((q) => q.id);
        return new Response(
          JSON.stringify({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    answers: parsedQs.map((q) => ({
                      id: q.id,
                      answer: "B+ trees keep all record pointers at leaf level so range scans only traverse linked leaf nodes."
                    }))
                  })
                }]
              }
            }]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return origFetch(url, opts);
    };

    // Faculty manually replies to Doubt B before ending class
    const manualReply = await (await origFetch(`${base}/api/doubts/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, itemId: dB.item.id, answerText: "Every row must have a unique non-null identifier." })
    })).json();
    assert.ok(manualReply.ok && manualReply.item.status === "resolved");
    assert.ok(manualReply.item.facultyAnswer.text.includes("unique non-null"));

    // Faculty ends class: Gemini AUTOMATICALLY answers remaining unanswered Doubt A by default (no AI button needed)
    const endRes = await (await origFetch(`${base}/api/session/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "end_class" })
    })).json();
    assert.ok(endRes.ok && endRes.reviewOpen && endRes.classEnded);
    assert.ok(endRes.answeredCount >= 1);
    assert.ok(answeredIds.includes(dA.item.id), "Gemini must auto-answer unanswered doubt A on End Class");
    assert.ok(!answeredIds.includes(dB.item.id), "Manually answered doubt B must not be overwritten");

    // Student keeps dashboard after End Class, can read private answer ONLY after End Class, and cannot post new live doubts
    const snapA = await readSseSnapshot(`room=${roomCode}&role=student&clientId=sA&rollNo=23CSD051`);
    assert.equal(snapA.classEnded, true);
    const itemAForOwner = snapA.items.find((i) => i.id === dA.item.id);
    assert.ok(itemAForOwner.aiAnswer && itemAForOwner.aiAnswer.text.includes("B+ trees"));

    const postAfterEnd = await origFetch(`${base}/api/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, clientId: "sA", rollNo: "23CSD051", type: "doubt", text: "Late doubt" })
    });
    assert.equal(postAfterEnd.status, 409, "New live doubts should pause once class ends");

    // Verify Student B sees facultyAnswer on Doubt B, and cannot see Student A's private AI answer
    const snapB = await readSseSnapshot(`room=${roomCode}&role=student&clientId=sB&rollNo=23CSD052`);
    const itemBForClass = snapB.items.find((i) => i.id === dB.item.id);
    assert.ok(itemBForClass.facultyAnswer.text.includes("unique non-null"));
    const itemAForOther = snapB.items.find((i) => i.id === dA.item.id);
    assert.ok(itemAForOther, "Doubt text remains in class feed");
    assert.equal(itemAForOther.aiAnswer, undefined, "AI answer must stay strictly private to the asking student");

    // Verify student review submits once and is locked against edits
    const firstRev = await origFetch(`${base}/api/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, rollNo: "23CSD051", rating: 5, tags: ["Good Pace"], comment: "Clear class" })
    });
    assert.equal(firstRev.status, 201);

    const secondRev = await origFetch(`${base}/api/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, rollNo: "23CSD051", rating: 1, tags: ["Too Fast"], comment: "Changed mind" })
    });
    assert.equal(secondRev.status, 409, "Student feedback must lock after first submission");

    // Verify quiz live lobby attendance count & synchronized start threshold
    const lobbyOpen = await (await origFetch(`${base}/api/quiz/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "open_lobby", minStudents: 2 })
    })).json();
    assert.ok(lobbyOpen.ok && lobbyOpen.quiz.phase === "lobby");

    // Only 1 student enters live quiz lobby -> starting for minStudents: 2 must block with 409
    await origFetch(`${base}/api/snapshot?room=${roomCode}&role=student&clientId=sA&rollNo=23CSD051&inQuiz=1`);
    const prematureStart = await origFetch(`${base}/api/quiz/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "start", minStudents: 2 })
    });
    assert.equal(prematureStart.status, 409);

    // Second student enters live quiz lobby -> counts match & start succeeds together
    const s2Snap = await (await origFetch(`${base}/api/snapshot?room=${roomCode}&role=student&clientId=sB&rollNo=23CSD052&inQuiz=1`)).json();
    assert.equal(s2Snap.quiz.quizLiveCount, 2);
    const syncedStart = await (await origFetch(`${base}/api/quiz/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "start", minStudents: 2 })
    })).json();
    assert.ok(syncedStart.ok && syncedStart.quiz.phase === "question");

    // Verify HTTP polling fallback /api/snapshot and ADMIN_SETUP_KEY guard + DATA_DIR persistence
    const pollSnap = await (await origFetch(`${base}/api/snapshot?room=${roomCode}&role=student&clientId=sA&rollNo=23CSD051`)).json();
    assert.equal(pollSnap.roomCode, roomCode);
    assert.ok(pollSnap.items.some((i) => i.id === dA.item.id && i.aiAnswer));

    const prevSetupKey = process.env.ADMIN_SETUP_KEY;
    try {
      process.env.ADMIN_SETUP_KEY = "pitch-guard-key";
      const infoWithGuard = await (await origFetch(`${base}/api/info?room=${roomCode}`)).json();
      assert.equal(infoWithGuard.setupKeyRequired, true);
      const blockedSignup = await origFetch(`${base}/api/admin/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Stranger", username: "stranger@test.edu", password: "pass123" })
      });
      assert.equal(blockedSignup.status, 403);
    } finally {
      if (prevSetupKey === undefined) delete process.env.ADMIN_SETUP_KEY;
      else process.env.ADMIN_SETUP_KEY = prevSetupKey;
    }

    assert.ok(fs.existsSync(dbPath), "Persisted db.json should exist in DATA_DIR");
    const savedState = JSON.parse(fs.readFileSync(dbPath, "utf8"));
    assert.ok(savedState.roomsState && savedState.roomsState[roomCode], "Active room state should persist in db.json");
    assert.ok(Array.isArray(savedState.adminSessions) && savedState.adminSessions.length > 0, "Admin sessions should persist in db.json");

    // Verify Faculty Clean Room wipes all room items, quiz, reviews, and resources in one action
    const cleanRes = await (await origFetch(`${base}/api/session/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "clean_room" })
    })).json();
    assert.ok(cleanRes.ok && cleanRes.cleaned === true);

    const cleanedSnap = await (await origFetch(`${base}/api/snapshot?room=${roomCode}&facultyToken=${encodeURIComponent(facultyToken)}`)).json();
    assert.equal(cleanedSnap.items.length, 0);
    assert.equal(cleanedSnap.resources.length, 0);
    assert.equal(cleanedSnap.quiz, null);
    assert.equal(cleanedSnap.classEnded, false);
    assert.equal(cleanedSnap.review.open, false);
    assert.equal(cleanedSnap.review.totalReviews, 0);
  } finally {
    global.fetch = origFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

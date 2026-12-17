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
process.env.SPOT_DISABLE_SUPABASE = "1";
const { server } = require(path.join(spotDir, "server.js"));
delete process.env.ADMIN_SETUP_KEY;

let base = "";
let adminToken = "";
let creatorToken = "";
let facultyToken = "";
let studentToken1 = "";
let studentToken2 = "";
const roomCode = "TS99";

async function readSseSnapshot(qs, headers = {}) {
  const controller = new AbortController();
  const resp = await fetch(`${base}/api/stream?${qs}`, { signal: controller.signal, headers });
  assert.equal(resp.status, 200, `Expected 200 SSE stream, got ${resp.status}`);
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
  assert.ok(!html.includes('id="student-room-input"') && !html.includes('id="student-signup-room"') && !html.includes('id="faculty-room-input"'), "Room code input must be removed from student/faculty auth forms");
  assert.ok(!html.includes('id="fac-student-form"') && !html.includes('id="fac-add-student-panel"'), "Faculty student credential creation form must be removed");
  assert.ok(!html.includes("Add Student to Session") && !html.includes('id="adm-student-form"') && !html.includes('id="adm-panel-students"'), "Add Student to Session form must be removed from Admin dashboard");
  assert.ok(html.includes('id="adm-info-dashboard"') && html.includes('id="btn-adm-view-info-dashboard"') && !html.includes('id="btn-adm-view-student-info"') && !html.includes('id="btn-adm-view-faculty-info"') && !html.includes('id="btn-adm-view-department-info"') && !html.includes('id="btn-adm-view-admin-info"') && html.includes('id="btn-adm-view-subjects"') && html.includes('id="tab-adm-info-students"') && html.includes('id="tab-adm-info-faculties"') && html.includes('id="tab-adm-info-departments"') && html.includes('id="tab-adm-info-subjects"') && html.includes('id="tab-adm-info-admins"') && html.includes('id="btn-adm-info-toggle-create-admin"') && html.includes('id="adm-info-create-admin-form"') && html.includes('id="adm-info-departments-section"') && html.includes('id="adm-info-subjects-section"') && html.includes('id="adm-subject-form"') && html.includes('id="adm-subjects-list"') && html.includes('id="adm-dept-info-header"') && html.includes('id="adm-dept-info-browse-wrap"') && html.includes('id="adm-dept-info-list"') && html.includes('id="adm-dept-info-summary"') && html.includes('id="btn-adm-deptinfo-toggle-create"') && html.includes('id="adm-dept-info-create-form"'));
  assert.ok(html.includes('id="adm-dept-form"') && html.includes('id="adm-dept-name-input"') && html.includes('id="adm-section-form"') && html.includes('id="adm-sec-name-input"') && html.includes('id="adm-sec-year-input"') && html.includes('id="adm-sec-semester-input"') && html.includes('id="adm-sec-semester-form"') && html.includes('id="adm-sec-active-semester"') && !html.includes('id="adm-sec-student-form"') && html.includes('id="adm-create-stu-form"') && html.includes('id="adm-create-stu-year"') && html.includes('id="adm-create-stu-semester"'));
  assert.ok(!html.includes('id="tab-adm-faculties"') && !html.includes('id="tab-adm-email"') && !html.includes('id="adm-panel-faculties"') && !html.includes('id="adm-fac-departments-card"') && !html.includes('id="adm-fac-dept-form"') && html.includes('id="adm-info-faculty-form"') && html.includes('id="adm-info-fac-dept-select"') && html.includes('id="adm-info-fac-subjects"') && html.includes('id="adm-info-fac-semester"'));
  assert.ok(html.includes('id="adm-stu-quick-actions"') && html.includes('id="adm-stu-main-workspace"') && html.includes('id="btn-adm-open-stu-search"') && html.includes('id="btn-adm-open-stu-password"') && html.includes('id="btn-adm-open-stu-create"') && html.includes('id="adm-create-stu-card"') && html.includes('id="adm-create-stu-form"') && html.includes('id="adm-stu-search-results"'), "Search Students, Change Password, and Create Student action buttons must be present");
  assert.ok(html.includes('class="surface-card hidden" id="adm-stu-top-search-card"') && html.includes('class="surface-card hidden" id="adm-change-stu-pass-card"') && html.includes('class="surface-card hidden" id="adm-create-stu-card"'), "Search Students, Change Password, and Create Student sections must start collapsed until clicked");
  assert.ok(html.includes('id="adm-stu-top-search-card"') && html.indexOf('id="adm-stu-search-form"') < html.indexOf('id="adm-section-students-card"'), "Student search bar must sit at top above Departments, Sections, and All Students Info");
  assert.ok(html.includes('id="adm-stu-search-form"') && html.includes('id="adm-stu-search-dept"') && html.includes('id="adm-stu-search-year"') && html.includes('id="adm-stu-search-semester"') && html.includes('id="adm-stu-search-sec"') && html.includes('id="adm-stu-search"'));
  assert.ok(html.includes('id="adm-fac-search-form"') && html.includes('id="adm-fac-search-dept"') && html.includes('id="adm-fac-search-subject"') && html.includes('id="adm-fac-search-semester"') && html.includes('id="adm-fac-search"'));
  assert.ok(html.includes('id="adm-cls-subject-select"') && html.includes('id="adm-cls-subject-options"') && html.includes('id="adm-cls-name"'), "Create Session must provide Subject selector and autocomplete");
  assert.ok(html.includes('id="btn-adm-open-smtp-settings"') && html.includes('class="surface-card hidden" id="adm-smtp-settings-card"') && html.includes('id="adm-email-main-grid"'), "Sender Gmail Settings must be a separate collapsible section opened by button");
  assert.ok(html.includes('id="btn-adm-view-extractor"') && html.includes('id="adm-info-extractor-section"') && html.includes('id="adm-extractor-form"') && html.includes('id="adm-ext-file"') && html.includes('id="adm-ext-year"') && html.includes('id="adm-ext-semester"') && html.includes('id="btn-adm-ext-commit"'));
  assert.ok(html.includes('id="student-forgot-form"') && html.includes('id="fac-create-room-form"') && html.includes('id="fac-join-room-form"') && html.includes('id="adm-reset-requests-card"'));
});

test("Static assets negotiate gzip compression and ETag 304 caching", async () => {
  const first = await fetch(`${base}/style.css`, { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(first.status, 200);
  const etag = first.headers.get("etag");
  assert.ok(etag, "ETag header missing");

  const cached = await fetch(`${base}/style.css`, { headers: { "If-None-Match": etag } });
  assert.equal(cached.status, 304);
});

test("Unified Admin management, faculty & student credential setup (including faculty creating students)", async () => {
  const blankPass = await fetch(`${base}/api/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Admin", username: "a@example.edu", password: "        " })
  });
  assert.equal(blankPass.status, 400);

  const nonString = await fetch(`${base}/api/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: ["Admin"], username: "a@example.edu", password: "samplePass123" })
  });
  assert.equal(nonString.status, 400);

  const weakPass = await fetch(`${base}/api/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Admin", username: "a@example.edu", password: "onlyletters" })
  });
  assert.equal(weakPass.status, 400);

  const primaryAdmin = await (await fetch(`${base}/api/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Primary Admin", username: "admin@example.edu", password: "samplePass123" })
  })).json();
  assert.ok(primaryAdmin.ok && primaryAdmin.token && primaryAdmin.admin.role === "admin");
  creatorToken = primaryAdmin.token;

  const second = await fetch(`${base}/api/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Attacker", username: "evil@example.edu", password: "evilPass123" })
  });
  assert.equal(second.status, 403);

  // Admin can add another Admin directly
  const assigned = await (await fetch(`${base}/api/admin/assign-admin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": creatorToken },
    body: JSON.stringify({
      name: "Campus Coordinator",
      collegeName: "Sample Engineering College",
      username: "coordinator@college.edu",
      password: "collegePass123"
    })
  })).json();
  assert.ok(assigned.ok && assigned.admin.role === "admin");

  // Wrong password & empty login inputs rejected
  const badLogin = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "coordinator@college.edu", password: "wrongPass123" })
  });
  assert.equal(badLogin.status, 401);

  const emptyLogin = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "", password: "" })
  });
  assert.equal(emptyLogin.status, 400);

  const saLogin = await (await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "coordinator@college.edu", password: "collegePass123" })
  })).json();
  assert.ok(saLogin.ok && saLogin.token && saLogin.admin.role === "admin");
  adminToken = saLogin.token;

  const weakFacPass = await fetch(`${base}/api/admin/faculties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Prof. Sample", department: "CS", username: "sample@college.edu", password: "123" })
  });
  assert.equal(weakFacPass.status, 400);

  const goodFac = await (await fetch(`${base}/api/admin/faculties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Prof. Sample", department: "CS", username: "sample@college.edu", password: "FacultyPass123" })
  })).json();
  assert.ok(goodFac.ok);
  assert.equal(goodFac.faculty.salt, undefined, "Salt must never be exposed");
  assert.equal(goodFac.faculty.hash, undefined, "Hash must never be exposed");

  // Duplicate faculty username rejected (including cross-role collision)
  const dupFac = await fetch(`${base}/api/admin/faculties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Prof. Duplicate", department: "CS", username: "SAMPLE@college.edu", password: "FacultyPass123" })
  });
  assert.equal(dupFac.status, 409);

  // Another faculty cannot hijack another faculty's room
  const otherFac = await (await fetch(`${base}/api/admin/faculties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Prof. Other", department: "CS", username: "other@college.edu", password: "OtherFacPass123" })
  })).json();
  assert.ok(otherFac.ok);

  const cls = await (await fetch(`${base}/api/admin/classes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "CS-101", roomCode, facultyId: goodFac.faculty.id })
  })).json();
  assert.ok(cls.ok);

  // Admin can directly create a student account with username & password
  const adminCreatedStu = await (await fetch(`${base}/api/admin/students`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({
      rollNo: "23CSD010",
      name: "Admin Created Student",
      username: "23csd010@college.edu",
      password: "StudentPass123",
      roomCode
    })
  })).json();
  assert.ok(adminCreatedStu.ok && adminCreatedStu.student.rollNo === "23CSD010");
  assert.equal(adminCreatedStu.student.createdByRole, "Admin");
  assert.equal(adminCreatedStu.student.createdBy, "Campus Coordinator");
  assert.ok(typeof adminCreatedStu.student.createdAt === "number");
  assert.equal(adminCreatedStu.student.hash, undefined);

  const wrongFacForRoom = await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, username: "other@college.edu", password: "OtherFacPass123" })
  });
  assert.equal(wrongFacForRoom.status, 403);

  const badFacPass = await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, username: "sample@college.edu", password: "WrongPassword1" })
  });
  assert.equal(badFacPass.status, 401);

  const facAuth = await (await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, username: "sample@college.edu", password: "FacultyPass123" })
  })).json();
  assert.ok(facAuth.ok && facAuth.token);
  assert.ok(Array.isArray(facAuth.logs) && facAuth.logs.length >= 1);
  assert.equal(facAuth.logs[0].roomCode, roomCode);
  assert.equal(facAuth.logs[0].active, true);
  assert.equal(facAuth.logs[0].tokenHash, undefined);
  facultyToken = facAuth.token;

  // Unauthenticated request to /api/faculty/logs is rejected; authenticated faculty sees active session log
  const unauthLogs = await fetch(`${base}/api/faculty/logs?room=${roomCode}`);
  assert.equal(unauthLogs.status, 403);
  const facLogs = await (await fetch(`${base}/api/faculty/logs?room=${roomCode}`, {
    headers: { "X-Faculty-Token": facultyToken }
  })).json();
  assert.ok(facLogs.ok && facLogs.logs.some((l) => l.roomCode === roomCode && l.active === true && typeof l.durationMs === "number"));

  // Faculty logout closes the active log entry with logoutAt & durationMs, then re-login creates a new log
  const facOut = await fetch(`${base}/api/faculty/logout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
    body: JSON.stringify({})
  });
  assert.equal(facOut.status, 200);
  const facAuth2 = await (await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, username: "sample@college.edu", password: "FacultyPass123" })
  })).json();
  assert.ok(facAuth2.ok && facAuth2.token && facAuth2.logs.length >= 2);
  assert.equal(facAuth2.logs[0].active, true);
  assert.equal(facAuth2.logs[1].active, false);
  assert.ok(facAuth2.logs[1].logoutAt && facAuth2.logs[1].durationMs >= 0);
  facultyToken = facAuth2.token;

  // Faculty is NOT allowed to create student login credentials
  const facBlockedCreateStu = await fetch(`${base}/api/faculty/students`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
    body: JSON.stringify({
      roomCode,
      rollNo: "23CSD011",
      name: "Faculty Attempt",
      username: "23csd011@college.edu",
      password: "StudentPass123"
    })
  });
  assert.equal(facBlockedCreateStu.status, 403);

  // Admin dashboard Students Info returns Admin-created student with creator & timestamp
  const stuDash = await (await fetch(`${base}/api/admin/dashboard`, {
    headers: { "X-Admin-Token": adminToken }
  })).json();
  const sAdmin = stuDash.students.find((s) => s.rollNo === "23CSD010");
  assert.ok(sAdmin && sAdmin.createdByRole === "Admin" && sAdmin.createdBy === "Campus Coordinator" && sAdmin.createdAt);

  // Faculty can log in WITHOUT roomCode, then join existing room or create a new room from dashboard
  const facNoRoom = await (await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "sample@college.edu", password: "FacultyPass123" })
  })).json();
  assert.ok(facNoRoom.ok && facNoRoom.token);
  assert.equal(facNoRoom.roomCode, "");
  assert.ok(Array.isArray(facNoRoom.rooms) && facNoRoom.rooms.some((r) => r.roomCode === roomCode));
  // Single-device login invalidates the faculty member's prior token (facAuth2)
  assert.equal((await fetch(`${base}/api/faculty/me`, {
    headers: { "X-Faculty-Token": facultyToken }
  })).status, 401);
  facultyToken = facNoRoom.token;

  const facJoinRoom = await (await fetch(`${base}/api/faculty/join-room`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Faculty-Token": facNoRoom.token },
    body: JSON.stringify({ roomCode })
  })).json();
  assert.ok(facJoinRoom.ok && facJoinRoom.roomCode === roomCode && facJoinRoom.logs.some((l) => l.roomCode === roomCode && l.active));

  const facCreatedRoom = await (await fetch(`${base}/api/faculty/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Faculty-Token": facNoRoom.token },
    body: JSON.stringify({ name: "CS-305 Networks", roomCode: "FC01" })
  }));
  assert.equal(facCreatedRoom.status, 201);
  const facCreatedRoomBody = await facCreatedRoom.json();
  assert.ok(facCreatedRoomBody.ok && facCreatedRoomBody.roomCode === "FC01" && facCreatedRoomBody.rooms.some((r) => r.roomCode === "FC01"));

  // Admin-created student can log in WITHOUT roomCode, then join a room after dashboard opens
  const admStuLogin = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "23csd010@college.edu", password: "StudentPass123" })
  })).json();
  assert.ok(admStuLogin.ok && admStuLogin.token && admStuLogin.rollNo === "23CSD010");
  assert.equal(admStuLogin.roomCode, "");
  const admStuJoin = await (await fetch(`${base}/api/student/switch-room`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": admStuLogin.token },
    body: JSON.stringify({ roomCode })
  })).json();
  assert.ok(admStuJoin.ok && admStuJoin.roomCode === roomCode);

  // Admin Students Info hierarchy: Departments -> Sections -> Student CRUD (Create, Read, Update, Delete)
  const deptRes = await fetch(`${base}/api/admin/departments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Computer Science", code: "CSE" })
  });
  assert.equal(deptRes.status, 201);
  const deptBody = await deptRes.json();
  assert.ok(deptBody.ok && deptBody.department.name === "Computer Science" && deptBody.department.code === "CSE");
  const deptId = deptBody.department.id;

  const dupDept = await fetch(`${base}/api/admin/departments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Computer Science", code: "CSE2" })
  });
  assert.equal(dupDept.status, 409);

  // Reject invalid semester (only Semester 1 and 2 are permitted)
  const badSecSem = await fetch(`${base}/api/admin/sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ departmentId: deptId, name: "Section Bad", semester: "3" })
  });
  assert.equal(badSecSem.status, 400);

  const secRes = await fetch(`${base}/api/admin/sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ departmentId: deptId, name: "Section A", year: "2", semester: "1" })
  });
  assert.equal(secRes.status, 201);
  const secBody = await secRes.json();
  assert.ok(secBody.ok && secBody.section.name === "Section A" && secBody.section.year === "2nd Year" && secBody.section.semester === "Semester 1" && secBody.section.departmentId === deptId);
  const sectionId = secBody.section.id;

  const dupSec = await fetch(`${base}/api/admin/sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ departmentId: deptId, name: "Section A", year: "2nd Year", semester: "Semester 1" })
  });
  assert.equal(dupSec.status, 409);

  // Create student inside Department -> Section (without requiring roomCode)
  const secStuCreate = await fetch(`${base}/api/admin/students`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({
      rollNo: "23CSE101",
      name: "Kiran Rao",
      username: "kiran101@college.edu",
      password: "InitialPass123",
      departmentId: deptId,
      sectionId
    })
  });
  assert.equal(secStuCreate.status, 201);
  const secStuBody = await secStuCreate.json();
  assert.ok(secStuBody.ok && secStuBody.student.departmentName === "Computer Science" && secStuBody.student.sectionName === "Section A" && secStuBody.student.year === "2nd Year" && secStuBody.student.semester === "Semester 1");
  assert.equal(secStuBody.student.roomCode, "");

  // Update student details (Name, Username, Password, Year) inside section
  const secStuUpdate = await fetch(`${base}/api/admin/students/${encodeURIComponent(secStuBody.student.id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({
      name: "Kiran R Updated",
      username: "kiran.updated@college.edu",
      password: "UpdatedPass456",
      year: "3"
    })
  });
  assert.equal(secStuUpdate.status, 200);
  const secStuUpdated = await secStuUpdate.json();
  assert.ok(secStuUpdated.ok && secStuUpdated.student.name === "Kiran R Updated" && secStuUpdated.student.username === "kiran.updated@college.edu" && secStuUpdated.student.year === "3rd Year");

  // Old username/password fail; new username/password succeed
  const oldCredTry = await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "kiran101@college.edu", password: "InitialPass123" })
  });
  assert.equal(oldCredTry.status, 401);

  const newCredTry = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "kiran.updated@college.edu", password: "UpdatedPass456" })
  })).json();
  assert.ok(newCredTry.ok && newCredTry.token && newCredTry.rollNo === "23CSE101");

  // Create, update, duplicate-check, and delete Subjects
  const subCreateRes = await fetch(`${base}/api/admin/subjects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Computer Networks", code: "CS401", departmentId: deptId })
  });
  assert.equal(subCreateRes.status, 201);
  const subCreated = await subCreateRes.json();
  assert.ok(subCreated.ok && subCreated.subject.name === "Computer Networks" && subCreated.subject.code === "CS401");
  assert.ok(subCreated.dashboard.subjects.some((s) => s.id === subCreated.subject.id && s.departmentName === "Computer Science"));

  const subDupRes = await fetch(`${base}/api/admin/subjects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "computer networks", departmentId: deptId })
  });
  assert.equal(subDupRes.status, 409);

  const subUpdRes = await fetch(`${base}/api/admin/subjects/${encodeURIComponent(subCreated.subject.id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Advanced Computer Networks", code: "CS501", departmentId: deptId })
  });
  assert.equal(subUpdRes.status, 200);
  const subUpd = await subUpdRes.json();
  assert.ok(subUpd.ok && subUpd.subject.name === "Advanced Computer Networks" && subUpd.subject.code === "CS501");

  const subDelRes = await fetch(`${base}/api/admin/subjects/${encodeURIComponent(subCreated.subject.id)}`, {
    method: "DELETE",
    headers: { "X-Admin-Token": adminToken }
  });
  assert.equal(subDelRes.status, 200);
  const subDel = await subDelRes.json();
  assert.ok(subDel.ok && !subDel.dashboard.subjects.some((s) => s.id === subCreated.subject.id));

  // Create & update Faculty linked to created Department with multiple subjects
  const deptFacCreate = await fetch(`${base}/api/admin/faculties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({
      name: "Prof. Dept Lead",
      departmentId: deptId,
      subjects: "Data Structures, DBMS, dbms , Operating Systems",
      year: "2",
      username: "deptlead@college.edu",
      password: "DeptFacPass123"
    })
  });
  assert.equal(deptFacCreate.status, 201);
  const deptFacBody = await deptFacCreate.json();
  assert.ok(deptFacBody.ok && deptFacBody.faculty.departmentId === deptId && deptFacBody.faculty.department === "Computer Science" && deptFacBody.faculty.year === "2nd Year");
  assert.deepEqual(deptFacBody.faculty.subjects, ["Data Structures", "DBMS", "Operating Systems"]);

  const deptFacUpd = await fetch(`${base}/api/admin/faculties/${encodeURIComponent(deptFacBody.faculty.id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({
      name: "Prof. Dept Updated",
      username: "deptlead.new@college.edu",
      password: "DeptFacPass456",
      departmentId: deptId,
      subjects: ["Machine Learning", "Compiler Design"],
      year: "3rd Year"
    })
  });
  assert.equal(deptFacUpd.status, 200);
  const deptFacUpdated = await deptFacUpd.json();
  assert.ok(deptFacUpdated.ok && deptFacUpdated.faculty.name === "Prof. Dept Updated" && deptFacUpdated.faculty.username === "deptlead.new@college.edu" && deptFacUpdated.faculty.year === "3rd Year");
  assert.deepEqual(deptFacUpdated.faculty.subjects, ["Machine Learning", "Compiler Design"]);

  const newFacCredTry = await (await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "deptlead.new@college.edu", password: "DeptFacPass456" })
  })).json();
  assert.ok(newFacCredTry.ok && newFacCredTry.facultyName === "Prof. Dept Updated");

  // Update Department & Section names, delete Student, delete Section, delete Department
  const updDept = await (await fetch(`${base}/api/admin/departments/${encodeURIComponent(deptId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Computer Science & Eng", code: "CSE" })
  })).json();
  assert.ok(updDept.ok && updDept.department.name === "Computer Science & Eng");
  const deptStats = updDept.dashboard.departments.find((d) => d.id === deptId);
  assert.equal(deptStats.sectionCount, 1);
  assert.equal(deptStats.facultyCount, 1);
  assert.equal(deptStats.studentCount, 1);
  assert.equal(updDept.dashboard.faculties.find((f) => f.id === deptFacBody.faculty.id).department, "Computer Science & Eng");

  const updSec = await (await fetch(`${base}/api/admin/sections/${encodeURIComponent(sectionId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "Section B", year: "3", semester: "2" })
  })).json();
  assert.ok(updSec.ok && updSec.section.name === "Section B" && updSec.section.year === "3rd Year" && updSec.section.semester === "Semester 2");
  assert.equal(updSec.dashboard.students.find((s) => s.id === secStuBody.student.id).semester, "Semester 2", "Changing section semester must update all students in the section");

  const delSecStu = await (await fetch(`${base}/api/admin/students/${encodeURIComponent(secStuBody.student.id)}`, {
    method: "DELETE",
    headers: { "X-Admin-Token": adminToken }
  })).json();
  assert.ok(delSecStu.ok && !delSecStu.dashboard.students.some((s) => s.id === secStuBody.student.id));

  const delSec = await (await fetch(`${base}/api/admin/sections/${encodeURIComponent(sectionId)}`, {
    method: "DELETE",
    headers: { "X-Admin-Token": adminToken }
  })).json();
  assert.ok(delSec.ok && !delSec.dashboard.sections.some((s) => s.id === sectionId));

  const delDept = await (await fetch(`${base}/api/admin/departments/${encodeURIComponent(deptId)}`, {
    method: "DELETE",
    headers: { "X-Admin-Token": adminToken }
  })).json();
  assert.ok(delDept.ok && !delDept.dashboard.departments.some((d) => d.id === deptId));
  assert.equal(delDept.dashboard.faculties.find((f) => f.id === deptFacBody.faculty.id).departmentId, "");

  await fetch(`${base}/api/admin/faculties/${encodeURIComponent(deptFacBody.faculty.id)}`, {
    method: "DELETE",
    headers: { "X-Admin-Token": adminToken }
  });

  // Admin SmartDataExtractor: Upload CSV file via /api/admin/extract -> Import to Spot DB via /api/admin/import-records
  const unauthExtract = await fetch(`${base}/api/admin/extract`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rawText: "23IMP101 | Test | test@college.edu" })
  });
  assert.equal(unauthExtract.status, 403);

  const importCsv = "Roll No,Name,Username,Department,Year,Semester,Section,Type\n23 imp 101,  priya   menon , PRIYA.IMP@COLLEGE.EDU , aiml , 2 , 1 , section a , student\n, dr. bulk tester , bulk.fac@college.edu , aiml , 2nd year , 2nd sem , , faculty\n23 imp 102, Invalid Sem Student, badsem@college.edu, aiml, 2, 3, section a, student\n";
  const extRes = await fetch(`${base}/api/admin/extract`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({
      fileName: "bulk_import.csv",
      dataBase64: `data:text/csv;base64,${Buffer.from(importCsv, "utf8").toString("base64")}`,
      targetType: "auto",
      autoFillCredentials: true,
      useAi: false
    })
  });
  assert.equal(extRes.status, 200);
  const extBody = await extRes.json();
  assert.ok(extBody.ok && extBody.validation.summary.valid_students_count === 1 && extBody.validation.summary.valid_faculties_count === 1);
  assert.equal(extBody.validation.summary.invalid_count, 1, "Semester outside 1/2 must be rejected in extractor validation");
  const importedStu = extBody.validation.valid_students[0];
  const importedFac = extBody.validation.valid_faculties[0];
  assert.equal(importedStu.roll_no, "23IMP101");
  assert.equal(importedStu.name, "Priya Menon");
  assert.equal(importedStu.year, "2nd Year");
  assert.equal(importedStu.semester, "Semester 1");
  assert.equal(importedFac.name, "Dr. Bulk Tester");
  assert.equal(importedFac.year, "2nd Year");
  assert.equal(importedFac.semester, "Semester 2");

  const outJsonRes = await fetch(`${base}${extBody.output_files.json}`, {
    headers: { "X-Admin-Token": adminToken }
  });
  assert.equal(outJsonRes.status, 200);

  const outCsvRes = await fetch(`${base}${extBody.output_files.csv}`, {
    headers: { "X-Admin-Token": adminToken }
  });
  assert.equal(outCsvRes.status, 200);
  const csvText = await outCsvRes.text();
  const csvLines = csvText.trim().split(/\r?\n/);
  assert.ok(csvLines[0].split(",").includes("password"), "Downloaded CSV header must include password column");
  assert.ok(csvText.includes(importedStu.password), "Downloaded CSV must contain student password");
  assert.ok(csvText.includes(importedFac.password), "Downloaded CSV must contain faculty password");

  const impCommitRes = await fetch(`${base}/api/admin/import-records`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ records: [importedStu, importedFac] })
  });
  assert.equal(impCommitRes.status, 200);
  const impCommitBody = await impCommitRes.json();
  assert.equal(impCommitBody.insertedStudents, 1);
  assert.equal(impCommitBody.insertedFaculties, 1);
  assert.equal(impCommitBody.rejected.length, 0);

  // Imported student & faculty can log in immediately using generated policy passwords
  const impStuLogin = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: importedStu.username, password: importedStu.password })
  })).json();
  assert.ok(impStuLogin.ok && impStuLogin.rollNo === "23IMP101");

  const impFacLogin = await (await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: importedFac.username, password: importedFac.password })
  })).json();
  assert.ok(impFacLogin.ok && impFacLogin.facultyName === "Dr. Bulk Tester");

  // Clean up imported test records
  const createdImpStu = impCommitBody.dashboard.students.find((s) => s.rollNo === "23IMP101");
  const createdImpFac = impCommitBody.dashboard.faculties.find((f) => f.username === "bulk.fac@college.edu");
  const createdImpDept = impCommitBody.dashboard.departments.find((d) => d.name.toUpperCase() === "AIML");
  if (createdImpStu) await fetch(`${base}/api/admin/students/${createdImpStu.id}`, { method: "DELETE", headers: { "X-Admin-Token": adminToken } });
  if (createdImpFac) await fetch(`${base}/api/admin/faculties/${createdImpFac.id}`, { method: "DELETE", headers: { "X-Admin-Token": adminToken } });
  if (createdImpDept) await fetch(`${base}/api/admin/departments/${createdImpDept.id}`, { method: "DELETE", headers: { "X-Admin-Token": adminToken } });
});

test("Student registration, duplicate prevention, credential verification, and authenticated actions", async () => {
  // Unauthenticated access to snapshot, stream, items, reviews, quiz is rejected
  const unauthSnap = await fetch(`${base}/api/snapshot?room=${roomCode}&role=student&rollNo=23CSD041`);
  assert.equal(unauthSnap.status, 401);

  const unauthPost = await fetch(`${base}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, rollNo: "23CSD041", type: "doubt", text: "Spoofed post" })
  });
  assert.equal(unauthPost.status, 401);

  // Student 1 signs up without roomCode, then joins room from dashboard
  const s1Reg = await (await fetch(`${base}/api/student/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Student One",
      rollNo: "23CSD041",
      username: "23csd041@college.edu",
      password: "StudentPass123"
    })
  })).json();
  assert.ok(s1Reg.ok && s1Reg.token && s1Reg.rollNo === "23CSD041" && s1Reg.roomCode === "");
  studentToken1 = s1Reg.token;
  const s1JoinRoom = await (await fetch(`${base}/api/student/switch-room`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
    body: JSON.stringify({ roomCode })
  })).json();
  assert.ok(s1JoinRoom.ok && s1JoinRoom.roomCode === roomCode);

  // Duplicate student rollNo or duplicate username is rejected
  const dupRoll = await fetch(`${base}/api/student/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Imposter",
      rollNo: "23csd041",
      username: "imposter@college.edu",
      password: "StudentPass123",
      roomCode
    })
  });
  assert.equal(dupRoll.status, 409);

  const dupUser = await fetch(`${base}/api/student/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Imposter Two",
      rollNo: "23CSD099",
      username: "23CSD041@college.edu",
      password: "StudentPass123",
      roomCode
    })
  });
  assert.equal(dupUser.status, 409);

  // Incorrect password on student login is rejected
  const badStuLogin = await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "23csd041@college.edu", password: "WrongPassword1", roomCode })
  });
  assert.equal(badStuLogin.status, 401);

  // Empty upload rejected
  const emptyFile = await fetch(`${base}/api/resources`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, facultyToken, fileName: "empty.txt", dataBase64: "data:text/plain;base64," })
  });
  assert.equal(emptyFile.status, 400);

  // Authenticated student posts doubt
  const post = await (await fetch(`${base}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
    body: JSON.stringify({ roomCode, type: "doubt", text: "Test <script>alert(1)</script>" })
  })).json();
  assert.ok(post.item && post.item.id);

  // Attempting to spoof another Roll No while logged in as Student 1 is rejected
  const spoofPost = await fetch(`${base}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
    body: JSON.stringify({ roomCode, rollNo: "23CSD999", type: "doubt", text: "Spoof" })
  });
  assert.equal(spoofPost.status, 403);

  // Unauthenticated upvote is rejected
  const badVote = await fetch(`${base}/api/items/${post.item.id}/upvote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, clientId: "s2" })
  });
  assert.equal(badVote.status, 401);

  // Student switching rooms from dashboard
  const unauthSwitch = await fetch(`${base}/api/student/switch-room`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode: "TS88" })
  });
  assert.equal(unauthSwitch.status, 401);

  const missingRoomSwitch = await fetch(`${base}/api/student/switch-room`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
    body: JSON.stringify({ roomCode: "NOPE" })
  });
  assert.equal(missingRoomSwitch.status, 404);

  const facList = await (await fetch(`${base}/api/admin/dashboard`, {
    headers: { "X-Admin-Token": adminToken }
  })).json();
  const secondCls = await (await fetch(`${base}/api/admin/classes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ name: "CS-102", roomCode: "TS88", facultyId: facList.faculties[0].id })
  })).json();
  assert.ok(secondCls.ok);

  const switched = await (await fetch(`${base}/api/student/switch-room`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
    body: JSON.stringify({ roomCode: "TS88" })
  })).json();
  assert.ok(switched.ok && switched.roomCode === "TS88" && switched.className === "CS-102");

  const switchedBack = await (await fetch(`${base}/api/student/switch-room`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
    body: JSON.stringify({ roomCode })
  })).json();
  assert.ok(switchedBack.ok && switchedBack.roomCode === roomCode);

  // Student Forgot Password -> notifies Admin in dashboard -> Admin changes password -> Admin can delete student
  const resetTargetStu = await (await fetch(`${base}/api/student/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Forgot Pass Student",
      rollNo: "23CSD077",
      username: "23csd077@college.edu",
      password: "OldPassword1"
    })
  })).json();
  assert.ok(resetTargetStu.ok && resetTargetStu.student.id);

  const forgotRes = await (await fetch(`${base}/api/student/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      rollNo: "23CSD077",
      username: "23csd077@college.edu",
      note: "Locked out before quiz"
    })
  })).json();
  assert.ok(forgotRes.ok);

  const dashWithReset = await (await fetch(`${base}/api/admin/dashboard`, {
    headers: { "X-Admin-Token": adminToken }
  })).json();
  const pendingReq = (dashWithReset.passwordResetRequests || []).find((r) => r.rollNo === "23CSD077");
  assert.ok(pendingReq && pendingReq.status === "pending" && pendingReq.note === "Locked out before quiz");

  const resetApply = await (await fetch(`${base}/api/admin/students/${encodeURIComponent(resetTargetStu.student.id)}/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken },
    body: JSON.stringify({ newPassword: "NewPassword2" })
  })).json();
  assert.ok(resetApply.ok);
  assert.ok(!(resetApply.dashboard.passwordResetRequests || []).some((r) => r.rollNo === "23CSD077"));

  // Old password fails and old token is revoked; new password succeeds
  const oldPassTry = await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "23csd077@college.edu", password: "OldPassword1" })
  });
  assert.equal(oldPassTry.status, 401);

  const newPassTry = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "23csd077@college.edu", password: "NewPassword2" })
  })).json();
  assert.ok(newPassTry.ok && newPassTry.token);

  // Admin deletes student from database -> token revoked, login rejected, 404 on repeat delete
  const delStuRes = await (await fetch(`${base}/api/admin/students/${encodeURIComponent(resetTargetStu.student.id)}`, {
    method: "DELETE",
    headers: { "X-Admin-Token": adminToken }
  })).json();
  assert.ok(delStuRes.ok && !delStuRes.dashboard.students.some((s) => s.id === resetTargetStu.student.id));

  const deletedStuLogin = await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "23csd077@college.edu", password: "NewPassword2" })
  });
  assert.equal(deletedStuLogin.status, 401);

  const repeatDel = await fetch(`${base}/api/admin/students/${encodeURIComponent(resetTargetStu.student.id)}`, {
    method: "DELETE",
    headers: { "X-Admin-Token": adminToken }
  });
  assert.equal(repeatDel.status, 404);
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

    const s1Login = await (await origFetch(`${base}/api/student/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomCode, username: "23csd041@college.edu", password: "StudentPass123" })
    })).json();
    assert.ok(s1Login.ok && s1Login.token);
    studentToken1 = s1Login.token;

    const preLaunch = await readSseSnapshot(`room=${roomCode}&role=student`, { "X-Student-Token": studentToken1 });
    assert.equal(preLaunch.quiz, null);

    const launched = await (await origFetch(`${base}/api/quiz/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, launched: true })
    })).json();
    assert.ok(launched.ok && launched.quiz.launched);

    const liveSnap = await readSseSnapshot(`room=${roomCode}&role=student`, { "X-Student-Token": studentToken1 });
    assert.ok(liveSnap.quiz && liveSnap.quiz.questions.every((q) => q.correctIndices === undefined));

    const answers = {};
    for (const q of lastGenerated.questions) answers[q.id] = q.correctIndices;

    const submitted = await (await origFetch(`${base}/api/quiz/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
      body: JSON.stringify({ roomCode, answers })
    })).json();
    assert.equal(submitted.quiz.mySubmission.score, 4);
    assert.ok(Array.isArray(submitted.quiz.questions[0].correctIndices));

    const dup = await origFetch(`${base}/api/quiz/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
      body: JSON.stringify({ roomCode, answers })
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
      headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
      body: JSON.stringify({ roomCode, questionId: q0.id, selectedIndices: [wrongIndex] })
    })).json();
    assert.ok(kPick1.ok && kPick1.pendingDecision === true);
    assert.equal(kPick1.answer.points, null, "Points must NOT be added before timer finishes");
    assert.equal(kPick1.quiz.myPoints, 0);

    // Student changes selection before timer ends — still 0 pts until timer finishes
    const kPick2 = await (await origFetch(`${base}/api/quiz/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
      body: JSON.stringify({ roomCode, questionId: q0.id, selectedIndices: q0.correctIndices })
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
      headers: { "Content-Type": "application/json", "X-Student-Token": studentToken1 },
      body: JSON.stringify({ roomCode, questionId: q0.id, selectedIndices: q0.correctIndices })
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

    const sAReg = await (await origFetch(`${base}/api/student/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Student A",
        rollNo: "23CSD051",
        username: "23csd051@college.edu",
        password: "StudentPass123",
        roomCode
      })
    })).json();
    assert.ok(sAReg.ok && sAReg.token);
    const tokenA = sAReg.token;

    const sBReg = await (await origFetch(`${base}/api/student/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Student B",
        rollNo: "23CSD052",
        username: "23csd052@college.edu",
        password: "StudentPass123",
        roomCode
      })
    })).json();
    assert.ok(sBReg.ok && sBReg.token);
    studentToken2 = sBReg.token;

    const dA = await (await origFetch(`${base}/api/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Student-Token": tokenA },
      body: JSON.stringify({ roomCode, type: "doubt", text: "Why does B+ tree store all values in leaves?" })
    })).json();
    assert.ok(dA.item && dA.item.id);

    const dB = await (await origFetch(`${base}/api/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Student-Token": studentToken2 },
      body: JSON.stringify({ roomCode, type: "doubt", text: "What is primary key uniqueness?" })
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
    const snapA = await readSseSnapshot(`room=${roomCode}&role=student`, { "X-Student-Token": tokenA });
    assert.equal(snapA.classEnded, true);
    const itemAForOwner = snapA.items.find((i) => i.id === dA.item.id);
    assert.ok(itemAForOwner.aiAnswer && itemAForOwner.aiAnswer.text.includes("B+ trees"));

    const postAfterEnd = await origFetch(`${base}/api/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Student-Token": tokenA },
      body: JSON.stringify({ roomCode, type: "doubt", text: "Late doubt" })
    });
    assert.equal(postAfterEnd.status, 409, "New live doubts should pause once class ends");

    // Verify Student B sees facultyAnswer on Doubt B, and cannot see Student A's private AI answer
    const snapB = await readSseSnapshot(`room=${roomCode}&role=student`, { "X-Student-Token": studentToken2 });
    const itemBForClass = snapB.items.find((i) => i.id === dB.item.id);
    assert.ok(itemBForClass.facultyAnswer.text.includes("unique non-null"));
    const itemAForOther = snapB.items.find((i) => i.id === dA.item.id);
    assert.ok(itemAForOther, "Doubt text remains in class feed");
    assert.equal(itemAForOther.aiAnswer, undefined, "AI answer must stay strictly private to the asking student");

    // Verify student review submits once and is locked against edits
    const firstRev = await origFetch(`${base}/api/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Student-Token": tokenA },
      body: JSON.stringify({ roomCode, rating: 5, tags: ["Good Pace"], comment: "Clear class" })
    });
    assert.equal(firstRev.status, 201);

    const secondRev = await origFetch(`${base}/api/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Student-Token": tokenA },
      body: JSON.stringify({ roomCode, rating: 1, tags: ["Too Fast"], comment: "Changed mind" })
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
    await origFetch(`${base}/api/snapshot?room=${roomCode}&role=student&inQuiz=1`, {
      headers: { "X-Student-Token": tokenA }
    });
    const prematureStart = await origFetch(`${base}/api/quiz/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "start", minStudents: 2 })
    });
    assert.equal(prematureStart.status, 409);

    // Second student enters live quiz lobby -> counts match & start succeeds together
    const s2Snap = await (await origFetch(`${base}/api/snapshot?room=${roomCode}&role=student&inQuiz=1`, {
      headers: { "X-Student-Token": studentToken2 }
    })).json();
    assert.equal(s2Snap.quiz.quizLiveCount, 2);
    const syncedStart = await (await origFetch(`${base}/api/quiz/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "start", minStudents: 2 })
    })).json();
    assert.ok(syncedStart.ok && syncedStart.quiz.phase === "question");

    // Verify HTTP polling fallback /api/snapshot and ADMIN_SETUP_KEY guard + DATA_DIR persistence
    const pollSnap = await (await origFetch(`${base}/api/snapshot?room=${roomCode}&role=student`, {
      headers: { "X-Student-Token": tokenA }
    })).json();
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
        body: JSON.stringify({ name: "Stranger", username: "stranger@test.edu", password: "StrangerPass123" })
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

    // Verify no plaintext passwords/codes or raw session tokens are persisted in db.json
    const dbRawText = JSON.stringify(savedState);
    assert.ok(!dbRawText.includes("FacultyPass123") && !dbRawText.includes("StudentPass123") && !dbRawText.includes("samplePass123"));
    assert.ok(!dbRawText.includes(adminToken) && !dbRawText.includes(facultyToken) && !dbRawText.includes(tokenA));
    assert.ok(savedState.faculties.every((f) => f.salt && f.hash && !f.code));
    assert.ok(savedState.students.every((s) => s.salt && s.hash));

    // Verify Admin dashboard never exposes hashes, salts, or codes
    const dash = await (await origFetch(`${base}/api/admin/dashboard`, {
      headers: { "X-Admin-Token": adminToken }
    })).json();
    assert.ok(dash.faculties.every((f) => !f.hash && !f.salt && !f.code));
    assert.ok(dash.students.every((s) => !s.hash && !s.salt));
    assert.ok(dash.classes.every((c) => !c.facultyCode));

    // Verify Faculty Clean Room wipes all room items, quiz, reviews, and resources in one action
    const cleanRes = await (await origFetch(`${base}/api/session/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
      body: JSON.stringify({ roomCode, action: "clean_room" })
    })).json();
    assert.ok(cleanRes.ok && cleanRes.cleaned === true);

    const cleanedSnap = await (await origFetch(`${base}/api/snapshot?room=${roomCode}&role=faculty`, {
      headers: { "X-Faculty-Token": facultyToken }
    })).json();
    assert.equal(cleanedSnap.items.length, 0);
    assert.equal(cleanedSnap.resources.length, 0);
    assert.equal(cleanedSnap.quiz, null);
    assert.equal(cleanedSnap.classEnded, false);
    assert.equal(cleanedSnap.review.open, false);
    assert.equal(cleanedSnap.review.totalReviews, 0);

    // Verify logout revokes student token immediately
    const logoutRes = await origFetch(`${base}/api/student/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Student-Token": tokenA },
      body: JSON.stringify({})
    });
    assert.equal(logoutRes.status, 200);
    const afterLogoutSnap = await origFetch(`${base}/api/snapshot?room=${roomCode}&role=student`, {
      headers: { "X-Student-Token": tokenA }
    });
    assert.equal(afterLogoutSnap.status, 401);
  } finally {
    global.fetch = origFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

test("Dashboard authorization, URL/IDOR protection, and simultaneous multi-user isolation", async () => {
  // 1. Unauthenticated users cannot access protected dashboards, profiles, or active class directory
  assert.equal((await fetch(`${base}/api/student/me`)).status, 401);
  assert.equal((await fetch(`${base}/api/faculty/me`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/me`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/dashboard`)).status, 403);
  assert.equal((await fetch(`${base}/api/faculty/logs`)).status, 403);
  assert.equal((await fetch(`${base}/api/snapshot?room=${roomCode}&role=student`)).status, 401);
  assert.equal((await fetch(`${base}/api/stream?room=${roomCode}&role=faculty`)).status, 401);

  const unauthInfo = await (await fetch(`${base}/api/info`)).json();
  assert.deepEqual(unauthInfo.classes, []);

  // Ensure room TS99 is open and clean for Student/Faculty isolation checks
  await fetch(`${base}/api/session/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
    body: JSON.stringify({ roomCode, action: "clean_room" })
  });

  // 2. Simultaneous login of two Students (User A in room TS99, User B in room TS88 + another Student C in TS99) + second Faculty
  const stuALogin = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, username: "23csd051@college.edu", password: "StudentPass123" })
  })).json();
  assert.ok(stuALogin.ok && stuALogin.token);

  const stuBLogin = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode: "TS88", username: "23csd052@college.edu", password: "StudentPass123" })
  })).json();
  assert.ok(stuBLogin.ok && stuBLogin.token);

  const stuCLogin = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomCode, username: "23csd041@college.edu", password: "StudentPass123" })
  })).json();
  assert.ok(stuCLogin.ok && stuCLogin.token);

  const facOtherAuth = await (await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "other@college.edu", password: "OtherFacPass123" })
  })).json();
  assert.ok(facOtherAuth.ok && facOtherAuth.token);

  const facOtherNewRoom = await (await fetch(`${base}/api/faculty/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Faculty-Token": facOtherAuth.token },
    body: JSON.stringify({ name: "Physics Lab", roomCode: "OT01" })
  })).json();
  assert.ok(facOtherNewRoom.ok && facOtherNewRoom.roomCode === "OT01");

  // 3. Profile endpoints return ONLY logged-in user's personal info & reject URL userId/rollNo tampering
  const meA = await (await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": stuALogin.token }
  })).json();
  assert.ok(meA.ok && meA.student.id === stuALogin.student.id && meA.student.rollNo === "23CSD051");

  const meB = await (await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": stuBLogin.token }
  })).json();
  assert.ok(meB.ok && meB.student.id === stuBLogin.student.id && meB.student.rollNo === "23CSD052");

  // User A tampering URL query params (?studentId, ?userId, ?rollNo) -> 403
  assert.equal((await fetch(`${base}/api/student/me?studentId=${encodeURIComponent(meB.student.id)}`, {
    headers: { "X-Student-Token": stuALogin.token }
  })).status, 403);
  assert.equal((await fetch(`${base}/api/student/me?userId=${encodeURIComponent(meB.student.id)}`, {
    headers: { "X-Student-Token": stuALogin.token }
  })).status, 403);
  assert.equal((await fetch(`${base}/api/student/me?rollNo=23CSD052`, {
    headers: { "X-Student-Token": stuALogin.token }
  })).status, 403);

  // User A cannot access another room's snapshot, stream, resources, or post without joining it
  const facShareRes = await (await fetch(`${base}/api/resources`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Faculty-Token": facultyToken },
    body: JSON.stringify({
      roomCode,
      title: "Room TS99 Secret Sheet",
      fileName: "secret.txt",
      dataBase64: `data:text/plain;base64,${Buffer.from("RoomTS99Only", "utf8").toString("base64")}`
    })
  })).json();
  assert.ok(facShareRes.ok && facShareRes.resource.downloadUrl);

  assert.equal((await fetch(`${base}/api/snapshot?room=${roomCode}&role=student`, {
    headers: { "X-Student-Token": stuBLogin.token }
  })).status, 403);
  assert.equal((await fetch(`${base}/api/stream?room=${roomCode}&role=student`, {
    headers: { "X-Student-Token": stuBLogin.token }
  })).status, 403);
  assert.equal((await fetch(`${base}${facShareRes.resource.downloadUrl}`, {
    headers: { "X-Student-Token": stuBLogin.token }
  })).status, 403);
  assert.equal((await fetch(`${base}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": stuBLogin.token },
    body: JSON.stringify({ roomCode, type: "doubt", text: "Unauthorized cross-room post" })
  })).status, 403);

  // Joined Student A CAN download resource in their joined room TS99
  const allowedDl = await fetch(`${base}${facShareRes.resource.downloadUrl}`, {
    headers: { "X-Student-Token": stuALogin.token }
  });
  assert.equal(allowedDl.status, 200);
  assert.equal(await allowedDl.text(), "RoomTS99Only");

  // 4. Simultaneous users in same room (Student A & Student C) keep private mistake alerts strictly isolated
  const pA = await (await fetch(`${base}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": stuALogin.token },
    body: JSON.stringify({ roomCode, type: "mistake", text: "Private board fix from A" })
  })).json();
  assert.ok(pA.item && pA.item.id);

  // Student A cannot spoof Student C's userId / studentId in POST body or query
  assert.equal((await fetch(`${base}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": stuALogin.token },
    body: JSON.stringify({ roomCode, studentId: stuCLogin.student.id, type: "doubt", text: "ID spoof" })
  })).status, 403);
  assert.equal((await fetch(`${base}/api/snapshot?room=${roomCode}&role=student&userId=${encodeURIComponent(stuCLogin.student.id)}`, {
    headers: { "X-Student-Token": stuALogin.token }
  })).status, 403);

  // Same-time reads using explicit per-user headers EVEN WITH a conflicting Cookie from User B
  const snapA = await (await fetch(`${base}/api/snapshot?room=${roomCode}&role=student`, {
    headers: {
      "X-Student-Token": stuALogin.token,
      "Cookie": `spot_student_token=${encodeURIComponent(stuBLogin.token)}`
    }
  })).json();
  const snapC = await (await fetch(`${base}/api/snapshot?room=${roomCode}&role=student`, {
    headers: {
      "X-Student-Token": stuCLogin.token,
      "Cookie": `spot_student_token=${encodeURIComponent(stuALogin.token)}`
    }
  })).json();
  assert.ok(snapA.items.some((i) => i.id === pA.item.id), "Student A must see their own private alert");
  assert.ok(!snapC.items.some((i) => i.id === pA.item.id), "Student C must NOT see Student A's private alert");

  // 5. Faculty cross-account isolation & Admin/Cross-role protection
  assert.equal((await fetch(`${base}/api/snapshot?room=${roomCode}&role=faculty`, {
    headers: { "X-Faculty-Token": facOtherAuth.token }
  })).status, 403);
  assert.equal((await fetch(`${base}/api/faculty/me?room=${roomCode}`, {
    headers: { "X-Faculty-Token": facOtherAuth.token }
  })).status, 403);
  assert.equal((await fetch(`${base}/api/faculty/logs?facultyId=${encodeURIComponent(facOtherAuth.faculty.id)}`, {
    headers: { "X-Faculty-Token": facultyToken }
  })).status, 403);
  assert.equal((await fetch(`${base}/api/session/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Faculty-Token": facOtherAuth.token },
    body: JSON.stringify({ roomCode, action: "reset_board" })
  })).status, 403);
  assert.equal((await fetch(`${base}/api/session/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Faculty-Token": facOtherAuth.token },
    body: JSON.stringify({ action: "reset_board" })
  })).status, 403);
  const checkBoardIntact = await (await fetch(`${base}/api/snapshot?room=${roomCode}&role=student`, {
    headers: { "X-Student-Token": stuALogin.token }
  })).json();
  assert.ok(checkBoardIntact.items.some((i) => i.id === pA.item.id), "Omitting roomCode must not reset another room's board");

  const facOtherInfo = await (await fetch(`${base}/api/info`, {
    headers: { "X-Faculty-Token": facOtherAuth.token }
  })).json();
  assert.ok(facOtherInfo.classes.some((c) => c.roomCode === "OT01"));
  assert.ok(!facOtherInfo.classes.some((c) => c.roomCode === roomCode), "Faculty B must not see Faculty A's rooms in /api/info");

  // Cross-role access blocked
  assert.equal((await fetch(`${base}/api/admin/dashboard`, { headers: { "X-Student-Token": stuALogin.token } })).status, 403);
  assert.equal((await fetch(`${base}/api/admin/dashboard`, { headers: { "X-Faculty-Token": facultyToken } })).status, 403);
  assert.equal((await fetch(`${base}/api/faculty/me`, { headers: { "X-Student-Token": stuALogin.token } })).status, 401);
  assert.equal((await fetch(`${base}/api/student/me`, { headers: { "X-Faculty-Token": facultyToken } })).status, 401);

  // Scoped role logout (/api/auth/logout with role: "student") leaves Faculty & Admin sessions intact
  const scopedOut = await fetch(`${base}/api/auth/logout`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Student-Token": stuALogin.token,
      "X-Faculty-Token": facultyToken,
      "X-Admin-Token": adminToken
    },
    body: JSON.stringify({ role: "student", studentToken: stuALogin.token })
  });
  assert.equal(scopedOut.status, 200);
  assert.equal((await fetch(`${base}/api/student/me`, { headers: { "X-Student-Token": stuALogin.token } })).status, 401);
  assert.equal((await fetch(`${base}/api/faculty/me`, { headers: { "X-Faculty-Token": facultyToken } })).status, 200);
  assert.equal((await fetch(`${base}/api/admin/me`, { headers: { "X-Admin-Token": adminToken } })).status, 200);

  // 6. Client isolation guards check
  const appJsSrc = fs.readFileSync(path.join(spotDir, "public", "app.js"), "utf8");
  const quizJsSrc = fs.readFileSync(path.join(spotDir, "public", "quiz.js"), "utf8");
  assert.ok(appJsSrc.includes("spot_tab_session_v1") && appJsSrc.includes("hasActiveRoleAuth"), "app.js must isolate sessions per tab via sessionStorage and guard showScreen");
  assert.ok(!appJsSrc.includes(": state.availableClasses"), "Faculty room selector must never fall back to all classes");
  assert.ok(quizJsSrc.includes("spot_tab_session_v1") && quizJsSrc.includes("getQuizRoleHeaders"), "quiz.js must keep per-tab role/token isolation");
});

test("Session security: single-device invalidation, idle expiration, UA binding, HTML no-store, and refresh persistence", async () => {
  const secAdmin = await (await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotClient-AdminA" },
    body: JSON.stringify({ username: "coordinator@college.edu", password: "collegePass123" })
  })).json();
  assert.ok(secAdmin.ok && /^[0-9a-f]{64}$/i.test(secAdmin.token));
  adminToken = secAdmin.token;

  // Create distinct student users S1 and S2 + faculty user F1
  const secFacRes = await (await fetch(`${base}/api/admin/faculties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotClient-AdminA" },
    body: JSON.stringify({
      name: "Dr. Session Sec",
      department: "CSE",
      username: "fac.sec@college.edu",
      password: "FacultySec123"
    })
  })).json();
  assert.ok(secFacRes.ok && secFacRes.faculty);

  const s1Create = await (await fetch(`${base}/api/admin/students`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotClient-AdminA" },
    body: JSON.stringify({
      rollNo: "24SEC001",
      name: "Sec Student One",
      username: "sec.stu1@college.edu",
      password: "StudentSec123"
    })
  })).json();
  const s2Create = await (await fetch(`${base}/api/admin/students`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotClient-AdminA" },
    body: JSON.stringify({
      rollNo: "24SEC002",
      name: "Sec Student Two",
      username: "sec.stu2@college.edu",
      password: "StudentSec123"
    })
  })).json();
  assert.ok(s1Create.ok && s2Create.ok);

  // 1. Distinct concurrent sessions & refresh (/me) persistence
  const s1Login1 = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotClient-StudentOneA" },
    body: JSON.stringify({ username: "sec.stu1@college.edu", password: "StudentSec123" })
  })).json();
  const s2Login = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotClient-StudentTwo" },
    body: JSON.stringify({ username: "sec.stu2@college.edu", password: "StudentSec123" })
  })).json();
  const f1Login1 = await (await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotClient-FacA" },
    body: JSON.stringify({ username: "fac.sec@college.edu", password: "FacultySec123" })
  })).json();
  assert.ok(s1Login1.ok && s2Login.ok && f1Login1.ok);
  assert.notEqual(s1Login1.token, s2Login.token);
  assert.notEqual(s1Login1.token, f1Login1.token);

  // Page refresh validation returns own identity only
  const s1Refresh = await (await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": s1Login1.token, "User-Agent": "SpotClient-StudentOneA" }
  })).json();
  const s2Refresh = await (await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": s2Login.token, "User-Agent": "SpotClient-StudentTwo" }
  })).json();
  assert.equal(s1Refresh.student.rollNo, "24SEC001");
  assert.equal(s2Refresh.student.rollNo, "24SEC002");

  // 2. Token manipulation & User-Agent binding protection
  const tamperedToken = s1Login1.token.slice(0, -1) + (s1Login1.token.endsWith("a") ? "b" : "a");
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": tamperedToken, "User-Agent": "SpotClient-StudentOneA" }
  })).status, 401);
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": "short-bad-token", "User-Agent": "SpotClient-StudentOneA" }
  })).status, 401);
  // Token stolen / replayed from a different client User-Agent is blocked
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": s1Login1.token, "User-Agent": "Attacker-Browser/9.9" }
  })).status, 401);
  // Original client still valid
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": s1Login1.token, "User-Agent": "SpotClient-StudentOneA" }
  })).status, 200);

  // 3. Single-device login invalidates prior token of the SAME user without affecting other users
  const s1Login2 = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotClient-StudentOneB" },
    body: JSON.stringify({ username: "sec.stu1@college.edu", password: "StudentSec123" })
  })).json();
  assert.ok(s1Login2.ok && s1Login2.token && s1Login2.token !== s1Login1.token);
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": s1Login1.token, "User-Agent": "SpotClient-StudentOneA" }
  })).status, 401, "Old S1 token must be invalidated after new S1 login");
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": s1Login2.token, "User-Agent": "SpotClient-StudentOneB" }
  })).status, 200);
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": s2Login.token, "User-Agent": "SpotClient-StudentTwo" }
  })).status, 200, "S2 active session must remain unaffected by S1 re-login");

  const f1Login2 = await (await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotClient-FacB" },
    body: JSON.stringify({ username: "fac.sec@college.edu", password: "FacultySec123" })
  })).json();
  assert.ok(f1Login2.ok);
  assert.equal((await fetch(`${base}/api/faculty/me`, {
    headers: { "X-Faculty-Token": f1Login1.token, "User-Agent": "SpotClient-FacA" }
  })).status, 401, "Old Faculty token must be invalidated on new login");

  const secAdmin2 = await (await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotClient-AdminB" },
    body: JSON.stringify({ username: "coordinator@college.edu", password: "collegePass123" })
  })).json();
  assert.ok(secAdmin2.ok);
  assert.equal((await fetch(`${base}/api/admin/me`, {
    headers: { "X-Admin-Token": adminToken, "User-Agent": "SpotClient-AdminA" }
  })).status, 401, "Old Admin token must be invalidated on new login");
  adminToken = secAdmin2.token;

  // 4. Username update revokes active student/faculty sessions
  const updStuUser = await fetch(`${base}/api/admin/students/${s1Create.student.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotClient-AdminB" },
    body: JSON.stringify({ username: "sec.stu1.renamed@college.edu" })
  });
  assert.equal(updStuUser.status, 200);
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": s1Login2.token, "User-Agent": "SpotClient-StudentOneB" }
  })).status, 401, "Username change must invalidate active student session");

  // 5. Logout revokes session & clears cookie header
  const logoutRes = await fetch(`${base}/api/student/logout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": s2Login.token, "User-Agent": "SpotClient-StudentTwo" },
    body: JSON.stringify({})
  });
  assert.equal(logoutRes.status, 200);
  const setCookieHeader = logoutRes.headers.get("set-cookie") || "";
  assert.ok(setCookieHeader.includes("Max-Age=0") && setCookieHeader.includes("HttpOnly"));
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": s2Login.token, "User-Agent": "SpotClient-StudentTwo" }
  })).status, 401);

  // 6. Idle session timeout expiration
  const prevIdleEnv = process.env.SESSION_IDLE_MS;
  process.env.SESSION_IDLE_MS = "100";
  try {
    await new Promise((r) => setTimeout(r, 150));
    assert.equal((await fetch(`${base}/api/faculty/me`, {
      headers: { "X-Faculty-Token": f1Login2.token, "User-Agent": "SpotClient-FacB" }
    })).status, 401, "Idle-expired faculty token must be rejected");
    assert.equal((await fetch(`${base}/api/admin/me`, {
      headers: { "X-Admin-Token": adminToken, "User-Agent": "SpotClient-AdminB" }
    })).status, 401, "Idle-expired admin token must be rejected");
  } finally {
    if (prevIdleEnv === undefined) delete process.env.SESSION_IDLE_MS;
    else process.env.SESSION_IDLE_MS = prevIdleEnv;
  }

  // 7. HTML responses carry strict no-store cache headers & client history/expiry guards exist
  const indexRes = await fetch(`${base}/`, { headers: { "If-None-Match": '"anything"' } });
  assert.equal(indexRes.status, 200, "HTML pages must never return 304 from stale ETag cache");
  const cc = (indexRes.headers.get("cache-control") || "").toLowerCase();
  assert.ok(cc.includes("no-store") && cc.includes("no-cache") && cc.includes("must-revalidate") && cc.includes("private"));
  assert.equal((indexRes.headers.get("pragma") || "").toLowerCase(), "no-cache");

  const appJsSrc = fs.readFileSync(path.join(spotDir, "public", "app.js"), "utf8");
  const quizJsSrc = fs.readFileSync(path.join(spotDir, "public", "quiz.js"), "utf8");
  assert.ok(appJsSrc.includes("handleSessionExpired") && appJsSrc.includes("pageshow") && appJsSrc.includes("popstate"));
  assert.ok(quizJsSrc.includes("handleQuizSessionExpired") && quizJsSrc.includes("pageshow") && quizJsSrc.includes("popstate"));
});

test("Cybersecurity audit: CSRF Origin guard, Host spoofing defense, SameSite=Strict, CSP, and brute-force lockout", async () => {
  // 1. Fresh admin login issues SameSite=Strict HttpOnly cookie & CSRF rejects cross-origin mutations
  const loginRes = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotAudit-Client" },
    body: JSON.stringify({ username: "coordinator@college.edu", password: "collegePass123" })
  });
  assert.equal(loginRes.status, 200);
  const sc = loginRes.headers.get("set-cookie") || "";
  assert.ok(sc.includes("HttpOnly") && sc.includes("SameSite=Strict"), "Auth cookie must use HttpOnly and SameSite=Strict");
  const loginData = await loginRes.json();
  adminToken = loginData.token;

  const csrfCrossOrigin = await fetch(`${base}/api/admin/departments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Origin": "https://evil-attacker.example",
      "X-Admin-Token": adminToken,
      "User-Agent": "SpotAudit-Client"
    },
    body: JSON.stringify({ name: "CSRF Dept" })
  });
  assert.equal(csrfCrossOrigin.status, 403, "Cross-origin POST must be blocked by CSRF guard");

  const csrfNullOrigin = await fetch(`${base}/api/admin/departments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Origin": "null",
      "X-Admin-Token": adminToken,
      "User-Agent": "SpotAudit-Client"
    },
    body: JSON.stringify({ name: "Null Origin Dept" })
  });
  assert.equal(csrfNullOrigin.status, 403, "Origin: null POST must be blocked by CSRF guard");

  const cookieOnlyNoOrigin = await fetch(`${base}/api/admin/departments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Cookie": `spot_admin_token=${adminToken}`,
      "User-Agent": "SpotAudit-Client"
    },
    body: JSON.stringify({ name: "Cookie No Origin" })
  });
  assert.equal(cookieOnlyNoOrigin.status, 403, "Cookie-only state change without Origin or explicit token header must be blocked");

  // 2. Host header / X-Forwarded-Host spoofing does not poison primaryUrl
  const infoSpoof = await (await fetch(`${base}/api/info`, {
    headers: { "X-Forwarded-Host": "evil.attacker.com", "X-Forwarded-Proto": "https" }
  })).json();
  assert.ok(!String(infoSpoof.primaryUrl).includes("evil.attacker.com"), "Untrusted X-Forwarded-Host must be ignored");

  // 3. CSP headers & zero inline onsubmit handlers in HTML/JS
  const indexHtml = fs.readFileSync(path.join(spotDir, "public", "index.html"), "utf8");
  const quizHtml = fs.readFileSync(path.join(spotDir, "public", "quiz.html"), "utf8");
  const appJs = fs.readFileSync(path.join(spotDir, "public", "app.js"), "utf8");
  assert.ok(indexHtml.includes('http-equiv="Content-Security-Policy"') && indexHtml.includes("script-src 'self'"));
  assert.ok(quizHtml.includes('http-equiv="Content-Security-Policy"') && quizHtml.includes("script-src 'self'"));
  assert.ok(!/onsubmit\s*=/i.test(indexHtml) && !/onsubmit\s*=/i.test(appJs), "No inline onsubmit handlers allowed under CSP");

  // 4. Progressive brute-force lockout after 8 failed login attempts on an account
  for (let i = 0; i < 8; i++) {
    const r = await fetch(`${base}/api/student/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bruteforce.target@college.edu", password: "WrongPassword1" })
    });
    assert.equal(r.status, 401);
  }
  const locked = await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "bruteforce.target@college.edu", password: "WrongPassword1" })
  });
  assert.equal(locked.status, 429, "Account/IP must be locked out (429) after repeated failed login attempts");
});

test("No default room code on student creation, Campus Mail removed, Admin password change, and real SMTP Gmail delivery", async () => {
  const net = require("node:net");

  const indexHtml = fs.readFileSync(path.join(spotDir, "public", "index.html"), "utf8");
  assert.ok(!indexHtml.includes('id="adm-sec-stu-room"'), "Student creation form must not show default/optional Room Code input");
  assert.ok(!indexHtml.includes('id="student-mail-section"'), "Student Campus Mail section must be removed");
  assert.ok(!indexHtml.includes("Campus Mail"), "Campus Mail labels must be removed");

  const admLogin = await (await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotEmailTest-Admin" },
    body: JSON.stringify({ username: "coordinator@college.edu", password: "collegePass123" })
  })).json();
  assert.ok(admLogin.ok && admLogin.token);
  adminToken = admLogin.token;

  // Removed Campus Mail endpoints return 404
  assert.equal((await fetch(`${base}/api/admin/mail`, {
    headers: { "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" }
  })).status, 404);
  assert.equal((await fetch(`${base}/api/student/mail`)).status, 404);

  // Create Department + Section + 2 Students with real Gmail addresses and NO default roomCode
  const deptRes = await (await fetch(`${base}/api/admin/departments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
    body: JSON.stringify({ name: "Email Dept ECE", code: "EECE" })
  })).json();
  const deptId = deptRes.department.id;

  const secRes = await (await fetch(`${base}/api/admin/sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
    body: JSON.stringify({ departmentId: deptId, name: "ECE-A", year: "2nd Year", semester: "1" })
  })).json();
  const secId = secRes.section.id;

  const stu1Create = await (await fetch(`${base}/api/admin/students`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
    body: JSON.stringify({
      rollNo: "24MAIL01",
      name: "Gmail Student One",
      username: "stu1.spotqa@gmail.com",
      password: "InitialPass123",
      departmentId: deptId,
      sectionId: secId
    })
  })).json();
  const stu2Create = await (await fetch(`${base}/api/admin/students`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
    body: JSON.stringify({
      rollNo: "24MAIL02",
      name: "Gmail Student Two",
      username: "stu2.spotqa@gmail.com",
      password: "InitialPass123"
    })
  })).json();
  assert.ok(stu1Create.ok && stu2Create.ok);
  assert.equal(stu1Create.student.roomCode, "", "Student must not receive a default roomCode");
  assert.equal(stu2Create.student.roomCode, "", "Student must not receive a default roomCode");

  // Admin changes Student 1 password
  const chgPassRes = await (await fetch(`${base}/api/admin/students/${encodeURIComponent(stu1Create.student.id)}/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
    body: JSON.stringify({ newPassword: "ChangedPass999" })
  })).json();
  assert.ok(chgPassRes.ok);
  assert.equal((await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotEmailTest-Stu1" },
    body: JSON.stringify({ username: "stu1.spotqa@gmail.com", password: "InitialPass123" })
  })).status, 401);
  assert.equal((await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "SpotEmailTest-Stu1" },
    body: JSON.stringify({ username: "stu1.spotqa@gmail.com", password: "ChangedPass999" })
  })).status, 200);

  // Start ephemeral local SMTP server to verify real SMTP delivery pipeline end-to-end
  const capturedEmails = [];
  const smtpServer = net.createServer((socket) => {
    let stage = "cmd";
    let current = { from: "", rcpt: [], data: "" };
    let buf = "";
    socket.write("220 localhost Spot-Mock-SMTP\r\n");
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      while (true) {
        if (stage === "data") {
          const endIdx = buf.indexOf("\r\n.\r\n");
          if (endIdx < 0) break;
          current.data = buf.slice(0, endIdx);
          buf = buf.slice(endIdx + 5);
          capturedEmails.push({ ...current });
          current = { from: "", rcpt: [], data: "" };
          stage = "cmd";
          socket.write("250 2.0.0 OK queued\r\n");
        } else {
          const nl = buf.indexOf("\r\n");
          if (nl < 0) break;
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 2);
          const up = line.toUpperCase();
          if (up.startsWith("EHLO") || up.startsWith("HELO")) {
            socket.write("250-localhost\r\n250 AUTH PLAIN LOGIN\r\n");
          } else if (up.startsWith("AUTH ")) {
            socket.write("235 2.7.0 Authentication successful\r\n");
          } else if (up.startsWith("MAIL FROM:")) {
            current.from = line.slice(10).trim();
            socket.write("250 2.1.0 OK\r\n");
          } else if (up.startsWith("RCPT TO:")) {
            current.rcpt.push(line.slice(8).trim());
            socket.write("250 2.1.5 OK\r\n");
          } else if (up === "DATA") {
            stage = "data";
            socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
          } else if (up === "QUIT") {
            socket.write("221 2.0.0 Bye\r\n");
            socket.end();
          } else {
            socket.write("250 OK\r\n");
          }
        }
      }
    });
  });

  await new Promise((resolve) => smtpServer.listen(0, "127.0.0.1", resolve));
  const smtpPort = smtpServer.address().port;

  const prevEnv = {
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
    SPOT_ALLOW_LOCAL_SMTP: process.env.SPOT_ALLOW_LOCAL_SMTP
  };
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_PORT;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  delete process.env.SPOT_ALLOW_LOCAL_SMTP;

  try {
    // SSRF defense: private/loopback/link-local SMTP hosts must be rejected by default
    for (const unsafeHost of ["169.254.169.254", "127.0.0.1", "localhost"]) {
      const ssrfRes = await fetch(`${base}/api/admin/email-config`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
        body: JSON.stringify({
          senderEmail: "admin.owner@gmail.com",
          appPassword: "mock-app-password-16",
          smtpHost: unsafeHost,
          smtpPort: 587
        })
      });
      assert.equal(ssrfRes.status, 400, `Unsafe SMTP host ${unsafeHost} must be blocked with 400`);
    }

    // Without saved App Password, send-email rejects cleanly with 400
    const noCfgRes = await fetch(`${base}/api/admin/send-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
      body: JSON.stringify({ scope: "all", subject: "Missing Pass Test", body: "Hello students." })
    });
    assert.equal(noCfgRes.status, 400);

    // Enable loopback SMTP only for local mock server verification
    process.env.SPOT_ALLOW_LOCAL_SMTP = "1";

    // Admin saves own sender email + App Password pointing at local mock SMTP
    const saveCfgRes = await (await fetch(`${base}/api/admin/email-config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
      body: JSON.stringify({
        senderEmail: "admin.owner@gmail.com",
        appPassword: "mock-app-password-16",
        smtpHost: "127.0.0.1",
        smtpPort,
        smtpTls: false
      })
    })).json();
    assert.ok(saveCfgRes.ok && saveCfgRes.smtpConfig.configured && saveCfgRes.smtpConfig.senderEmail === "admin.owner@gmail.com");
    assert.equal(saveCfgRes.smtpConfig.pass, undefined, "Saved SMTP password must never be sent back to client");

    // 1. Send email to ALL students
    const sendAllRes = await (await fetch(`${base}/api/admin/send-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
      body: JSON.stringify({
        scope: "all",
        subject: "Semester Welcome Gmail",
        body: "Classes begin Monday at 9 AM."
      })
    })).json();
    assert.ok(sendAllRes.ok && sendAllRes.sent >= 2 && sendAllRes.fromEmail === "admin.owner@gmail.com");
    assert.ok(capturedEmails.some((m) => m.from.includes("admin.owner@gmail.com") && m.rcpt.some((r) => r.includes("stu1.spotqa@gmail.com"))));
    assert.ok(capturedEmails.some((m) => m.rcpt.some((r) => r.includes("stu2.spotqa@gmail.com")) && m.data.includes("Classes begin Monday")));

    // 2. Send email to GROUP (ECE Sem 1) -> delivers ONLY to Student 1's Gmail
    const beforeGroupCount = capturedEmails.length;
    const sendGroupRes = await (await fetch(`${base}/api/admin/send-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
      body: JSON.stringify({
        scope: "group",
        departmentId: deptId,
        semester: "1",
        subject: "ECE Sem 1 Lab Gmail",
        body: "Lab manual required."
      })
    })).json();
    assert.ok(sendGroupRes.ok && sendGroupRes.sent === 1);
    const groupMsgs = capturedEmails.slice(beforeGroupCount);
    assert.equal(groupMsgs.length, 1);
    assert.ok(groupMsgs[0].rcpt.some((r) => r.includes("stu1.spotqa@gmail.com")));

    // 3. Send email to SELECTED student (Student 2 only)
    const beforeSelCount = capturedEmails.length;
    const sendSelRes = await (await fetch(`${base}/api/admin/send-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" },
      body: JSON.stringify({
        scope: "selected",
        studentIds: [stu2Create.student.id],
        subject: "Personal Notice Student Two",
        body: "Meet advisor at 3 PM."
      })
    })).json();
    assert.ok(sendSelRes.ok && sendSelRes.sent === 1);
    const selMsgs = capturedEmails.slice(beforeSelCount);
    assert.equal(selMsgs.length, 1);
    assert.ok(selMsgs[0].rcpt.some((r) => r.includes("stu2.spotqa@gmail.com")));

    // Clear saved password -> subsequent send returns 400
    const clrRes = await (await fetch(`${base}/api/admin/email-config`, {
      method: "DELETE",
      headers: { "X-Admin-Token": adminToken, "User-Agent": "SpotEmailTest-Admin" }
    })).json();
    assert.ok(clrRes.ok && clrRes.smtpConfig.configured === false);
  } finally {
    await new Promise((resolve) => smtpServer.close(resolve));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("Supabase cloud persistence recovers Admin login after local db.json wipe and strips quoted ADMIN_SETUP_KEY", async () => {
  const os = require("node:os");
  const mockTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "spot-supa-test-"));
  const { execFileSync } = require("node:child_process");

  // Run an isolated child script using a mocked database.js client to verify
  // 1) Quoted ADMIN_SETUP_KEY in Render env still validates plain key input
  // 2) Admin signed up in instance 1 persists in Supabase and logs in cleanly
  //    in instance 2 even after local db.json is deleted (simulated Render restart)
  const script = `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const path = require("node:path");
    const dbFile = path.join(process.env.DATA_DIR, "db.json");
    const remoteStore = { row: null };
    const mockDbPath = require.resolve("./database.js");

    function installMockSupabase() {
      require.cache[mockDbPath] = {
        id: mockDbPath,
        filename: mockDbPath,
        loaded: true,
        exports: {
          from(table) {
            assert.equal(table, "spot_state");
            return {
              select() { return this; },
              eq() { return this; },
              async maybeSingle() {
                return { data: remoteStore.row, error: null };
              },
              async upsert(doc) {
                remoteStore.row = JSON.parse(JSON.stringify(doc));
                return { error: null };
              }
            };
          }
        }
      };
    }

    (async () => {
      installMockSupabase();
      const s1Mod = require("./server.js");
      await new Promise((r) => s1Mod.server.listen(0, "127.0.0.1", r));
      const base1 = "http://127.0.0.1:" + s1Mod.server.address().port;

      const info = await (await fetch(base1 + "/api/info")).json();
      assert.equal(info.setupKeyRequired, true);

      // Sign up using unquoted setup key even though env has wrapping quotes
      const signupRes = await fetch(base1 + "/api/admin/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "SupaTest" },
        body: JSON.stringify({
          name: "Render Admin",
          username: "render.admin@gmail.com",
          password: "RenderPass123",
          setupKey: "MyRenderSecretKey"
        })
      });
      assert.equal(signupRes.status, 201);
      await new Promise((r) => s1Mod.server.close(r));

      // Simulate Render ephemeral disk wipe before second boot
      if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
      delete require.cache[require.resolve("./server.js")];
      installMockSupabase();

      const s2Mod = require("./server.js");
      await new Promise((r) => s2Mod.server.listen(0, "127.0.0.1", r));
      const base2 = "http://127.0.0.1:" + s2Mod.server.address().port;

      const loginRes = await fetch(base2 + "/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "SupaTest" },
        body: JSON.stringify({
          username: "render.admin@gmail.com",
          password: "RenderPass123"
        })
      });
      assert.equal(loginRes.status, 200, "Admin must log in after local disk wipe via Supabase state");
      const loginJson = await loginRes.json();
      assert.ok(loginJson.ok && loginJson.token && loginJson.admin.username === "render.admin@gmail.com");

      const healthRes = await (await fetch(base2 + "/health")).json();
      assert.equal(healthRes.persistence, "supabase");

      await new Promise((r) => s2Mod.server.close(r));
      console.log("SUPA_ROUNDTRIP_OK");
    })().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  `;

  try {
    const out = execFileSync(process.execPath, ["-e", script], {
      cwd: spotDir,
      env: {
        ...process.env,
        DATA_DIR: mockTempDir,
        SPOT_DISABLE_SUPABASE: "0",
        ADMIN_SETUP_KEY: '"MyRenderSecretKey"',
        SUPABASE_URL: "https://mock.supabase.co",
        SUPABASE_KEY: "mock-key"
      },
      encoding: "utf8"
    });
    assert.ok(out.includes("SUPA_ROUNDTRIP_OK"));
  } finally {
    try { fs.rmSync(mockTempDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test("Backend Phase 2: Pagination, AI/Extract Rate Limits, Info Enumeration Guard & Attachment Recovery", async () => {
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const mockTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "spot-phase2-"));
  const script = `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const path = require("node:path");
    const remoteRows = new Map();
    const mockDbPath = require.resolve("./database.js");

    function installMultiRowMockSupabase() {
      require.cache[mockDbPath] = {
        id: mockDbPath,
        filename: mockDbPath,
        loaded: true,
        exports: {
          from(table) {
            assert.equal(table, "spot_state");
            let filterVal = null;
            return {
              select() { return this; },
              eq(_col, val) { filterVal = val; return this; },
              delete() { return { eq(_c, val) { remoteRows.delete(val); return Promise.resolve({ error: null }); } }; },
              async maybeSingle() {
                return { data: remoteRows.get(filterVal) || null, error: null };
              },
              async upsert(doc) {
                remoteRows.set(doc.id, JSON.parse(JSON.stringify(doc)));
                return { error: null };
              }
            };
          }
        }
      };
    }

    (async () => {
      installMultiRowMockSupabase();
      const s1 = require("./server.js");
      await new Promise((r) => s1.server.listen(0, "127.0.0.1", r));
      const base1 = "http://127.0.0.1:" + s1.server.address().port;

      // 1. Unauthenticated /api/info?room=FAKE must NOT expose 404 existence oracle
      const probeRes = await fetch(base1 + "/api/info?room=ZZZZ99");
      assert.equal(probeRes.status, 200);
      const probeJson = await probeRes.json();
      assert.equal(probeJson.roomCode, "");

      // Sign up Admin + create Dept/Faculty/Class + 3 Students
      const admRes = await (await fetch(base1 + "/api/admin/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "P2" },
        body: JSON.stringify({ name: "Phase2 Admin", username: "p2admin@gmail.com", password: "Phase2Password", setupKey: "Phase2SetupKey" })
      })).json();
      assert.ok(admRes.token, JSON.stringify(admRes));

      const facRes = await (await fetch(base1 + "/api/admin/faculties", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Admin-Token": admRes.token, "User-Agent": "P2" },
        body: JSON.stringify({ name: "Prof P2", department: "CSE", subjects: ["OS"], username: "p2fac@college.edu", password: "Phase2Password" })
      })).json();
      assert.ok(facRes.ok, JSON.stringify(facRes));
      const clsRes = await (await fetch(base1 + "/api/admin/classes", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Admin-Token": admRes.token, "User-Agent": "P2" },
        body: JSON.stringify({ name: "OS Session", roomCode: "P2R1", facultyId: facRes.faculty.id })
      })).json();
      assert.ok(clsRes.ok, JSON.stringify(clsRes));

      for (let i = 1; i <= 3; i++) {
        await fetch(base1 + "/api/admin/students", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Admin-Token": admRes.token, "User-Agent": "P2" },
          body: JSON.stringify({ name: "Student " + i, rollNo: "P2S" + i, username: "p2s" + i + "@college.edu", password: "Phase2Password", department: "CSE", section: "A", year: "2", semester: "1" })
        });
      }

      // 2. Paginated /api/admin/dashboard
      const page1 = await (await fetch(base1 + "/api/admin/dashboard?page=1&limit=2", {
        headers: { "X-Admin-Token": admRes.token, "User-Agent": "P2" }
      })).json();
      assert.equal(page1.students.length, 2);
      assert.equal(page1.pagination.totalStudents, 3);
      assert.equal(page1.pagination.totalPages, 2);

      const page2 = await (await fetch(base1 + "/api/admin/dashboard?page=2&limit=2", {
        headers: { "X-Admin-Token": admRes.token, "User-Agent": "P2" }
      })).json();
      assert.equal(page2.students.length, 1);

      // Authenticated caller on unknown room still receives 404
      const authProbe = await fetch(base1 + "/api/info?room=ZZZZ99", {
        headers: { "X-Admin-Token": admRes.token, "User-Agent": "P2" }
      });
      assert.equal(authProbe.status, 404);

      // 3. Faculty login + upload class resource + simulate local disk wipe -> verify Supabase recovery
      const facLogin = await (await fetch(base1 + "/api/faculty/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "P2" },
        body: JSON.stringify({ roomCode: "P2R1", username: "p2fac@college.edu", password: "Phase2Password" })
      })).json();
      assert.ok(facLogin.token, JSON.stringify(facLogin));

      const sampleContent = "Phase 2 Durable Attachment Content";
      const upRes = await (await fetch(base1 + "/api/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Faculty-Token": facLogin.token, "User-Agent": "P2" },
        body: JSON.stringify({
          roomCode: "P2R1",
          title: "Week 1 Notes",
          fileName: "notes.txt",
          dataBase64: "data:text/plain;base64," + Buffer.from(sampleContent).toString("base64")
        })
      })).json();
      assert.ok(upRes.ok && upRes.resource && upRes.resource.id);

      // Wait briefly for debounced saveDb() before restart simulation
      await new Promise((r) => setTimeout(r, 200));
      await new Promise((r) => s1.server.close(r));

      // Wipe entire DATA_DIR (db.json + uploads/) before second boot
      fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
      fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
      delete require.cache[require.resolve("./server.js")];
      installMultiRowMockSupabase();

      const s2 = require("./server.js");
      await new Promise((r) => s2.server.listen(0, "127.0.0.1", r));
      const base2 = "http://127.0.0.1:" + s2.server.address().port;

      const dlRes = await fetch(base2 + "/api/resources/P2R1/" + upRes.resource.id + "/download", {
        headers: { "X-Faculty-Token": facLogin.token, "User-Agent": "P2" }
      });
      assert.equal(dlRes.status, 200, "Attachment must recover from Supabase after disk wipe");
      assert.equal(await dlRes.text(), sampleContent);

      // 4. Rate limit on /api/quiz/generate triggers 429 cleanly after 12 calls
      let hit429 = false;
      for (let k = 0; k < 14; k++) {
        const qr = await fetch(base2 + "/api/quiz/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Faculty-Token": facLogin.token, "User-Agent": "P2" },
          body: JSON.stringify({ roomCode: "P2R1", topicText: "x" })
        });
        if (qr.status === 429) { hit429 = true; break; }
      }
      assert.ok(hit429, "AI quiz endpoint must enforce 429 rate limit");

      await new Promise((r) => s2.server.close(r));
      console.log("PHASE2_BACKEND_OK");
    })().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  `;

  try {
    const out = execFileSync(process.execPath, ["-e", script], {
      cwd: spotDir,
      env: {
        ...process.env,
        DATA_DIR: mockTempDir,
        SPOT_DISABLE_SUPABASE: "0",
        ADMIN_SETUP_KEY: "Phase2SetupKey",
        SUPABASE_URL: "https://mock.supabase.co",
        SUPABASE_KEY: "mock-key"
      },
      encoding: "utf8"
    });
    assert.ok(out.includes("PHASE2_BACKEND_OK"));
  } finally {
    try { fs.rmSync(mockTempDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test("Shared faculty files default to 4-day expiry and purge from website + Supabase storage on expiration", async () => {
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "spot-file-ttl-"));

  // Check default 4-day expiry on the running test server + UI copy
  const indexHtml = fs.readFileSync(path.join(spotDir, "public", "index.html"), "utf8");
  assert.ok(indexHtml.includes("4 days"), "UI must show 4-day file retention duration");

  const ttlScript = `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const remoteRows = new Map();
    const mockDbPath = require.resolve("./database.js");

    require.cache[mockDbPath] = {
      id: mockDbPath,
      filename: mockDbPath,
      loaded: true,
      exports: {
        from(table) {
          assert.equal(table, "spot_state");
          let filterVal = null;
          return {
            select() { return this; },
            eq(_col, val) { filterVal = val; return this; },
            delete() { return { eq(_c, val) { remoteRows.delete(val); return Promise.resolve({ error: null }); } }; },
            async maybeSingle() { return { data: remoteRows.get(filterVal) || null, error: null }; },
            async upsert(doc) { remoteRows.set(doc.id, JSON.parse(JSON.stringify(doc))); return { error: null }; }
          };
        }
      }
    };

    (async () => {
      const mod = require("./server.js");
      await new Promise((r) => mod.server.listen(0, "127.0.0.1", r));
      const base = "http://127.0.0.1:" + mod.server.address().port;

      const adm = await (await fetch(base + "/api/admin/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "TTLTest" },
        body: JSON.stringify({ name: "TTL Admin", username: "ttladmin@gmail.com", password: "TTLPassword123", setupKey: "TTLSetup" })
      })).json();
      assert.ok(adm.token);

      const fac = await (await fetch(base + "/api/admin/faculties", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Admin-Token": adm.token, "User-Agent": "TTLTest" },
        body: JSON.stringify({ name: "Prof TTL", department: "CSE", username: "ttlfac@college.edu", password: "TTLPassword123" })
      })).json();
      await fetch(base + "/api/admin/classes", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Admin-Token": adm.token, "User-Agent": "TTLTest" },
        body: JSON.stringify({ name: "TTL Session", roomCode: "TTL1", facultyId: fac.faculty.id })
      });
      const facAuth = await (await fetch(base + "/api/faculty/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "TTLTest" },
        body: JSON.stringify({ roomCode: "TTL1", username: "ttlfac@college.edu", password: "TTLPassword123" })
      })).json();

      // Upload 1 file resource (with TTL=150ms) and 1 text-only note (no file)
      const upFile = await (await fetch(base + "/api/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Faculty-Token": facAuth.token, "User-Agent": "TTLTest" },
        body: JSON.stringify({
          roomCode: "TTL1",
          title: "Temp Slides",
          fileName: "slides.txt",
          dataBase64: "data:text/plain;base64," + Buffer.from("Slide deck").toString("base64")
        })
      })).json();
      assert.ok(upFile.ok && upFile.resource.expiresAt > upFile.resource.createdAt);

      const upNote = await (await fetch(base + "/api/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Faculty-Token": facAuth.token, "User-Agent": "TTLTest" },
        body: JSON.stringify({ roomCode: "TTL1", title: "Permanent Syllabus Note", noteText: "Chapter 1-4" })
      })).json();
      assert.ok(upNote.ok && upNote.resource.expiresAt === null);

      const hasBlobBefore = Array.from(remoteRows.keys()).some((k) => k.startsWith("file:"));
      assert.ok(hasBlobBefore, "Uploaded file blob must exist in Supabase initially");

      // Wait past 150ms expiration
      await new Promise((r) => setTimeout(r, 240));

      // Expired file download must return 410 and purge both Supabase blob & website listing
      const dlExpired = await fetch(base + "/api/resources/TTL1/" + upFile.resource.id + "/download", {
        headers: { "X-Faculty-Token": facAuth.token, "User-Agent": "TTLTest" }
      });
      assert.equal(dlExpired.status, 410);

      await new Promise((r) => setTimeout(r, 80));
      const hasBlobAfter = Array.from(remoteRows.keys()).some((k) => k.startsWith("file:"));
      assert.equal(hasBlobAfter, false, "Expired file blob must be purged from Supabase storage");

      const snap = await (await fetch(base + "/api/snapshot?room=TTL1&role=faculty", {
        headers: { "X-Faculty-Token": facAuth.token, "User-Agent": "TTLTest" }
      })).json();
      assert.equal(snap.resources.length, 1);
      assert.equal(snap.resources[0].title, "Permanent Syllabus Note");

      await new Promise((r) => mod.server.close(r));
      console.log("FILE_TTL_4DAY_OK");
    })().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  `;

  try {
    const out = execFileSync(process.execPath, ["-e", ttlScript], {
      cwd: spotDir,
      env: {
        ...process.env,
        DATA_DIR: tempDir,
        SPOT_DISABLE_SUPABASE: "0",
        ADMIN_SETUP_KEY: "TTLSetup",
        SUPABASE_URL: "https://mock.supabase.co",
        SUPABASE_KEY: "mock-key",
        RESOURCE_TTL_MS: "150"
      },
      encoding: "utf8"
    });
    assert.ok(out.includes("FILE_TTL_4DAY_OK"));
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
  }
});

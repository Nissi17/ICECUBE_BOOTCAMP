(function () {
  "use strict";

  const state = {
    previewRows: [],
    sourceFile: "",
    dbData: { students: [], faculties: [], jobs: [] },
    activeDbTab: "students",
    searchQuery: ""
  };

  const pillStudents = document.getElementById("pill-students");
  const pillFaculties = document.getElementById("pill-faculties");
  const pillAi = document.getElementById("pill-ai");
  const extractForm = document.getElementById("extract-form");
  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("file-input");
  const fileLabel = document.getElementById("file-label");
  const rawText = document.getElementById("raw-text");
  const targetType = document.getElementById("target-type");
  const defaultDept = document.getElementById("default-dept");
  const defaultYear = document.getElementById("default-year");
  const defaultSemester = document.getElementById("default-semester");
  const optAutofill = document.getElementById("opt-autofill");
  const optAi = document.getElementById("opt-ai");
  const spotSyncWrap = document.getElementById("spot-sync-wrap");
  const optSyncSpot = document.getElementById("opt-sync-spot");
  const extractError = document.getElementById("extract-error");
  const btnExtract = document.getElementById("btn-extract");

  const previewPanel = document.getElementById("preview-panel");
  const previewMeta = document.getElementById("preview-meta");
  const metricsRow = document.getElementById("metrics-row");
  const warningsBox = document.getElementById("warnings-box");
  const previewTbody = document.getElementById("preview-tbody");
  const btnDlJson = document.getElementById("btn-dl-json");
  const btnDlCsv = document.getElementById("btn-dl-csv");
  const btnCommit = document.getElementById("btn-commit");

  const dbSearch = document.getElementById("db-search");
  const btnRefreshDb = document.getElementById("btn-refresh-db");
  const dbThead = document.getElementById("db-thead");
  const dbTbody = document.getElementById("db-tbody");
  const toastEl = document.getElementById("toast");

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3200);
  }

  function esc(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtDate(ts) {
    if (!ts) return "";
    return new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  async function refreshHealthAndRecords() {
    try {
      const [hRes, rRes] = await Promise.all([fetch("/api/health"), fetch("/api/records")]);
      const health = await hRes.json();
      const rec = await rRes.json();
      if (health.ok) {
        pillStudents.textContent = `Students DB: ${health.students_count}`;
        pillFaculties.textContent = `Faculties DB: ${health.faculties_count}`;
        pillAi.textContent = health.ai_enabled ? "AI Vision & Structuring: Ready" : "Smart Heuristic Parser: Ready";
        spotSyncWrap.classList.toggle("hidden", !health.spot_db_available);
      }
      if (rec.ok) {
        state.dbData = rec;
        renderDbTable();
      }
    } catch (_) {
      showToast("Failed to reach SmartDataExtractor backend.");
    }
  }

  function renderPreviewTable() {
    previewTbody.innerHTML = state.previewRows.map((row, idx) => {
      const hasErrors = Array.isArray(row.errors) && row.errors.length > 0;
      const statusHtml = hasErrors
        ? `<span class="pill pill-rose" title="${esc(row.errors.join("; "))}">${esc(row.errors[0])}</span>`
        : `<span class="pill pill-mint">Valid</span>`;
      const isFaculty = row.entity_type === "faculty";
      return `
        <tr class="${hasErrors ? "row-invalid" : ""}" data-row-idx="${idx}">
          <td>
            <select data-field="entity_type">
              <option value="student"${!isFaculty ? " selected" : ""}>Student</option>
              <option value="faculty"${isFaculty ? " selected" : ""}>Faculty</option>
            </select>
          </td>
          <td><input type="text" data-field="roll_no" value="${esc(row.roll_no)}" ${isFaculty ? "disabled" : ""} /></td>
          <td><input type="text" data-field="name" value="${esc(row.name)}" /></td>
          <td><input type="text" data-field="username" value="${esc(row.username)}" /></td>
          <td><input type="text" data-field="password" value="${esc(row.password)}" /></td>
          <td><input type="text" data-field="department" value="${esc(row.department)}" /></td>
          <td><input type="text" data-field="year" value="${esc(row.year || "")}" /></td>
          <td><input type="text" data-field="semester" value="${esc(row.semester || "")}" /></td>
          <td><input type="text" data-field="section" value="${esc(row.section)}" ${isFaculty ? "disabled" : ""} /></td>
          <td><input type="text" data-field="room_code" value="${esc(row.room_code)}" ${isFaculty ? "disabled" : ""} /></td>
          <td>${statusHtml}</td>
          <td><button type="button" class="btn btn-danger" data-del-row="${idx}">×</button></td>
        </tr>
      `;
    }).join("");

    previewTbody.querySelectorAll("[data-field]").forEach((el) => {
      el.addEventListener("change", () => {
        const tr = el.closest("tr");
        const idx = Number(tr.dataset.rowIdx);
        const field = el.dataset.field;
        state.previewRows[idx][field] = el.value;
        if (field === "entity_type") {
          renderPreviewTable();
        }
      });
    });

    previewTbody.querySelectorAll("[data-del-row]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.delRow);
        state.previewRows.splice(idx, 1);
        renderPreviewTable();
      });
    });
  }

  function renderDbTable() {
    const q = (state.searchQuery || "").trim().toLowerCase();
    if (state.activeDbTab === "students") {
      dbThead.innerHTML = `
        <tr>
          <th>Roll No</th>
          <th>Name</th>
          <th>Username</th>
          <th>Department</th>
          <th>Year</th>
          <th>Semester</th>
          <th>Section</th>
          <th>Room</th>
          <th>Source</th>
          <th>Added</th>
          <th></th>
        </tr>`;
      const rows = (state.dbData.students || []).filter((s) =>
        !q || `${s.roll_no} ${s.name} ${s.username} ${s.department} ${s.year || ""} ${s.semester || ""} ${s.section} ${s.room_code}`.toLowerCase().includes(q)
      );
      dbTbody.innerHTML = rows.length ? rows.map((s) => `
        <tr>
          <td><strong>${esc(s.roll_no)}</strong></td>
          <td>${esc(s.name)}</td>
          <td>${esc(s.username)}</td>
          <td>${esc(s.department || "-")}</td>
          <td>${esc(s.year || "-")}</td>
          <td>${esc(s.semester || "-")}</td>
          <td>${esc(s.section || "-")}</td>
          <td>${esc(s.room_code || "-")}</td>
          <td>${esc(s.source_file)}</td>
          <td>${esc(fmtDate(s.created_at))}</td>
          <td><button type="button" class="btn btn-danger" data-del-db="student:${esc(s.id)}">Delete</button></td>
        </tr>
      `).join("") : `<tr><td colspan="11" class="muted">No student records saved yet.</td></tr>`;
    } else if (state.activeDbTab === "faculties") {
      dbThead.innerHTML = `
        <tr>
          <th>Name</th>
          <th>Username</th>
          <th>Department</th>
          <th>Year</th>
          <th>Semester</th>
          <th>Source</th>
          <th>Added</th>
          <th></th>
        </tr>`;
      const rows = (state.dbData.faculties || []).filter((f) =>
        !q || `${f.name} ${f.username} ${f.department} ${f.year || ""} ${f.semester || ""}`.toLowerCase().includes(q)
      );
      dbTbody.innerHTML = rows.length ? rows.map((f) => `
        <tr>
          <td><strong>${esc(f.name)}</strong></td>
          <td>${esc(f.username)}</td>
          <td>${esc(f.department || "General")}</td>
          <td>${esc(f.year || "-")}</td>
          <td>${esc(f.semester || "-")}</td>
          <td>${esc(f.source_file)}</td>
          <td>${esc(fmtDate(f.created_at))}</td>
          <td><button type="button" class="btn btn-danger" data-del-db="faculty:${esc(f.id)}">Delete</button></td>
        </tr>
      `).join("") : `<tr><td colspan="8" class="muted">No faculty records saved yet.</td></tr>`;
    } else {
      dbThead.innerHTML = `
        <tr>
          <th>Source File</th>
          <th>Format</th>
          <th>Method</th>
          <th>Raw Rows</th>
          <th>Valid Students</th>
          <th>Valid Faculties</th>
          <th>Invalid</th>
          <th>Run At</th>
        </tr>`;
      const rows = (state.dbData.jobs || []).filter((j) =>
        !q || `${j.filename} ${j.file_format} ${j.extraction_method}`.toLowerCase().includes(q)
      );
      dbTbody.innerHTML = rows.length ? rows.map((j) => `
        <tr>
          <td><strong>${esc(j.filename)}</strong></td>
          <td>${esc(j.file_format)}</td>
          <td>${esc(j.extraction_method)}</td>
          <td>${esc(Number(j.total_raw) || 0)}</td>
          <td>${esc(Number(j.valid_students) || 0)}</td>
          <td>${esc(Number(j.valid_faculties) || 0)}</td>
          <td>${esc(Number(j.invalid_count) || 0)}</td>
          <td>${esc(fmtDate(j.created_at))}</td>
        </tr>
      `).join("") : `<tr><td colspan="8" class="muted">No extraction jobs yet.</td></tr>`;
    }

    dbTbody.querySelectorAll("[data-del-db]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const [entity, id] = btn.dataset.delDb.split(":");
        const res = await fetch(`/api/records/${entity}/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (res.ok) {
          showToast("Record deleted");
          await refreshHealthAndRecords();
        } else {
          showToast("Delete failed");
        }
      });
    });
  }

  fileInput.addEventListener("change", () => {
    const f = fileInput.files[0];
    fileLabel.textContent = f ? `Selected: ${f.name}` : "Drop CSV, Excel, Image, PDF, JSON, or TXT here";
  });

  ["dragenter", "dragover"].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.add("drag-over");
    });
  });
  ["dragleave", "drop"].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.remove("drag-over");
    });
  });
  dropzone.addEventListener("drop", (e) => {
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      fileInput.files = files;
      fileLabel.textContent = `Selected: ${files[0].name}`;
    }
  });

  extractForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    extractError.classList.add("hidden");
    btnExtract.disabled = true;
    btnExtract.textContent = "Extracting & Cleaning...";
    try {
      const fd = new FormData();
      if (fileInput.files[0]) fd.append("file", fileInput.files[0]);
      if (rawText.value.trim()) fd.append("rawText", rawText.value.trim());
      fd.append("targetType", targetType.value);
      fd.append("defaultDepartment", defaultDept.value.trim());
      if (defaultYear) fd.append("defaultYear", defaultYear.value.trim());
      if (defaultSemester) fd.append("defaultSemester", defaultSemester.value.trim());
      fd.append("autoFillCredentials", String(optAutofill.checked));
      fd.append("useAi", String(optAi.checked));

      const res = await fetch("/api/extract", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Extraction failed.");

      state.sourceFile = data.filename || "extracted";
      const val = data.validation;
      state.previewRows = [
        ...val.valid_students,
        ...val.valid_faculties,
        ...val.invalid_records
      ];

      previewPanel.classList.remove("hidden");
      previewMeta.textContent = `Source: ${data.filename} · Format: ${data.file_format} · Engine: ${data.extraction_method}`;

      const rep = data.cleaning_report;
      const sum = val.summary;
      metricsRow.innerHTML = `
        <span class="metric-chip pill-sky">Extracted: ${esc(Number(rep.total_raw) || 0)}</span>
        <span class="metric-chip pill-lav">Normalized: ${esc(Number(rep.fields_normalized) || 0)}</span>
        <span class="metric-chip pill-amber">Duplicates Removed: ${esc(Number(rep.duplicates_removed_count) || 0)}</span>
        <span class="metric-chip pill-mint">Valid Students: ${esc(Number(sum.valid_students_count) || 0)}</span>
        <span class="metric-chip pill-mint">Valid Faculties: ${esc(Number(sum.valid_faculties_count) || 0)}</span>
        ${sum.invalid_count ? `<span class="metric-chip pill-rose">Needs Review: ${esc(Number(sum.invalid_count) || 0)}</span>` : ""}
      `;

      if (data.warnings && data.warnings.length > 0) {
        warningsBox.textContent = data.warnings.join(" ");
        warningsBox.classList.remove("hidden");
      } else {
        warningsBox.classList.add("hidden");
      }

      if (data.output_files) {
        btnDlJson.href = data.output_files.json;
        btnDlCsv.href = data.output_files.csv;
        btnDlJson.classList.remove("hidden");
        btnDlCsv.classList.remove("hidden");
      }

      renderPreviewTable();
      await refreshHealthAndRecords();
      showToast(`Extracted ${state.previewRows.length} cleaned record(s)`);
    } catch (err) {
      extractError.textContent = err.message;
      extractError.classList.remove("hidden");
    } finally {
      btnExtract.disabled = false;
      btnExtract.textContent = "Extract, Clean & Validate →";
    }
  });

  btnCommit.addEventListener("click", async () => {
    if (state.previewRows.length === 0) {
      showToast("No extracted rows to save.");
      return;
    }
    btnCommit.disabled = true;
    try {
      const res = await fetch("/api/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          records: state.previewRows,
          sourceFile: state.sourceFile,
          autoFillCredentials: optAutofill.checked,
          syncToSpot: Boolean(optSyncSpot && optSyncSpot.checked)
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Save failed.");

      state.previewRows = data.rejected || [];
      renderPreviewTable();
      await refreshHealthAndRecords();

      let msg = `Saved ${data.inserted_students} student(s) and ${data.inserted_faculties} faculty(s).`;
      if (data.spot_sync && data.spot_sync.synced) {
        msg += ` Synced to Spot DB (+${data.spot_sync.added_students} students, +${data.spot_sync.added_faculties} faculties).`;
      }
      if (state.previewRows.length > 0) {
        msg += ` ${state.previewRows.length} row(s) had errors and remain for correction.`;
      }
      showToast(msg);
    } catch (err) {
      showToast(err.message);
    } finally {
      btnCommit.disabled = false;
    }
  });

  document.querySelectorAll("[data-db-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-db-tab]").forEach((b) => {
        b.classList.remove("active");
        b.setAttribute("aria-selected", "false");
      });
      btn.classList.add("active");
      btn.setAttribute("aria-selected", "true");
      state.activeDbTab = btn.dataset.dbTab;
      renderDbTable();
    });
  });

  dbSearch.addEventListener("pointerdown", () => dbSearch.removeAttribute("readonly"));
  dbSearch.addEventListener("focus", () => dbSearch.removeAttribute("readonly"));
  dbSearch.addEventListener("blur", () => {
    if (!dbSearch.value) dbSearch.setAttribute("readonly", "");
  });
  dbSearch.addEventListener("input", () => {
    state.searchQuery = dbSearch.value;
    renderDbTable();
  });

  btnRefreshDb.addEventListener("click", refreshHealthAndRecords);

  refreshHealthAndRecords();
})();

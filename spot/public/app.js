(function () {
  "use strict";

  const QUICK_CHIPS = {
    mistake: [
      "Wrong sign / math on board",
      "Check the last step",
      "Typo in formula / code",
      "Board / slide not visible"
    ],
    doubt: [
      "Please repeat the last step",
      "Why did we use this formula?",
      "Can you show one example?"
    ]
  };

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
      return "c" + Math.random().toString(36).slice(2);
    }
  }

  function clearSavedRoll() {
    try {
      localStorage.removeItem("spot_roll_no");
    } catch (_) {}
  }

  const state = {
    clientId: getClientId(),
    screen: "gate", // 'gate' | 'student-auth' | 'faculty-auth' | 'admin-auth' | 'student' | 'faculty' | 'admin'
    role: null,
    rollNo: "",
    studentUser: null,
    studentToken: null,
    postType: "mistake",
    roomCode: "",
    className: "",
    defaultRoomCode: "",
    availableClasses: [],
    pausedMistakes: false,
    pausedDoubts: false,
    classEnded: false,
    sessionClosed: false,
    connectedCount: 0,
    students: [],
    blockedRolls: [],
    items: [],
    resources: [],
    review: null,
    reviewPopupKey: null,
    reviewPopupDismissed: false,
    reviewPopupTimer: null,
    quiz: null,
    quizAnswers: {},
    quizFile: null,
    selectedRating: 0,
    selectedReviewTags: new Set(),
    rectifiedAlertIds: new Set(),
    facultyToken: null,
    facultyUser: null,
    facultyName: "",
    facultyRooms: [],
    facultyLogs: [],
    facLogTickTimer: null,
    adminToken: null,
    adminUser: null,
    adminData: null,
    adminTab: "classes",
    adminViewMode: "main", // 'main' | 'info-students' | 'info-faculties' | 'info-admins'
    selectedDeptId: "",
    selectedSectionId: "",
    studentFilterMode: "all", // 'all' | 'section'
    selectedFacDeptId: "",
    facultyFilterMode: "all", // 'all' | 'dept'
    studentSearchQuery: "",
    studentSearchDept: "",
    studentSearchYear: "",
    studentSearchSemester: "",
    studentSearchSec: "",
    facultySearchQuery: "",
    facultySearchDept: "",
    facultySearchYear: "",
    facultySearchSemester: "",
    extractorPreviewRows: [],
    studentMailData: null,
    adminMailSelectedIds: new Set(),
    adminMailFilter: "",
    primaryUrl: "",
    setupKeyRequired: false,
    soundOn: true,
    es: null,
    sseAbort: null,
    pollTimer: null
  };

  // Core Layout Elements
  const topbar = document.getElementById("topbar");
  const topbarBrand = topbar ? topbar.querySelector(".brand") : null;
  const roomChip = document.getElementById("room-chip");
  const roomChipText = document.getElementById("room-chip-text");
  const identityPill = document.getElementById("identity-pill");
  const btnLogout = document.getElementById("btn-logout");

  const roleGate = document.getElementById("role-gate");
  const gatePanelHero = document.getElementById("gate-panel-hero");
  const gatePanelRoles = document.getElementById("gate-panel-roles");
  const gatePanelWhy = document.getElementById("gate-panel-why");
  const btnStartSession = document.getElementById("btn-start-session");
  const btnWhySpot = document.getElementById("btn-why-spot");
  const btnRolesBack = document.getElementById("btn-roles-back");
  const btnWhyBack = document.getElementById("btn-why-back");
  const btnWhyStart = document.getElementById("btn-why-start");
  const chooseStudentBtn = document.getElementById("choose-student");
  const chooseFacultyBtn = document.getElementById("choose-faculty");
  const chooseAdminBtn = document.getElementById("choose-admin");

  const studentAuth = document.getElementById("student-auth");
  const studentBack = document.getElementById("student-back");
  const tabStudentLogin = document.getElementById("tab-student-login");
  const tabStudentSignup = document.getElementById("tab-student-signup");
  const studentLoginForm = document.getElementById("student-login-form");
  const studentLoginUser = document.getElementById("student-login-user");
  const studentLoginPass = document.getElementById("student-login-pass");
  const studentLoginError = document.getElementById("student-login-error");
  const btnStudentForgot = document.getElementById("btn-student-forgot");
  const studentForgotForm = document.getElementById("student-forgot-form");
  const studentForgotRoll = document.getElementById("student-forgot-roll");
  const studentForgotUser = document.getElementById("student-forgot-user");
  const studentForgotNote = document.getElementById("student-forgot-note");
  const studentForgotError = document.getElementById("student-forgot-error");
  const studentForgotSuccess = document.getElementById("student-forgot-success");
  const btnStudentForgotBack = document.getElementById("btn-student-forgot-back");
  const studentSignupForm = document.getElementById("student-signup-form");
  const studentSignupName = document.getElementById("student-signup-name");
  const studentSignupRoll = document.getElementById("student-signup-roll");
  const studentSignupUser = document.getElementById("student-signup-user");
  const studentSignupPass = document.getElementById("student-signup-pass");
  const studentSignupError = document.getElementById("student-signup-error");

  const facultyAuth = document.getElementById("faculty-auth");
  const facultyBack = document.getElementById("faculty-back");
  const facultyAuthForm = document.getElementById("faculty-auth-form");
  const facultyUserInput = document.getElementById("faculty-user-input");
  const facultyPassInput = document.getElementById("faculty-pass-input");
  const facultyAuthError = document.getElementById("faculty-auth-error");

  const adminAuth = document.getElementById("admin-auth");
  const adminBack = document.getElementById("admin-back");
  const tabAdminLogin = document.getElementById("tab-admin-login");
  const tabAdminSignup = document.getElementById("tab-admin-signup");
  const adminLoginForm = document.getElementById("admin-login-form");
  const adminLoginUser = document.getElementById("admin-login-user");
  const adminLoginPass = document.getElementById("admin-login-pass");
  const adminLoginError = document.getElementById("admin-login-error");
  const adminSignupForm = document.getElementById("admin-signup-form");
  const adminSignupName = document.getElementById("admin-signup-name");
  const adminSignupUser = document.getElementById("admin-signup-user");
  const adminSignupPass = document.getElementById("admin-signup-pass");
  const adminSetupKeyField = document.getElementById("admin-setup-key-field");
  const adminSignupSetupKey = document.getElementById("admin-signup-setup-key");
  const adminSignupError = document.getElementById("admin-signup-error");

  const studentView = document.getElementById("student-view");
  const facultyView = document.getElementById("faculty-view");
  const adminView = document.getElementById("admin-view");

  // Student UI
  const stuCurrentRoom = document.getElementById("stu-current-room");
  const stuCurrentClass = document.getElementById("stu-current-class");
  const stuSwitchRoomForm = document.getElementById("stu-switch-room-form");
  const stuSwitchRoomSelect = document.getElementById("stu-switch-room-select");
  const stuSwitchRoomInput = document.getElementById("stu-switch-room-input");
  const stuSwitchRoomError = document.getElementById("stu-switch-room-error");
  const stuComposePanel = document.getElementById("stu-compose-panel");
  const studentFeedWrap = document.getElementById("student-feed-wrap");
  const tabDoubtsCount = document.getElementById("tab-doubts-count");
  const stuDoubtsCount = document.getElementById("stu-doubts-count");
  const stuResourcesCount = document.getElementById("stu-resources-count");
  const studentResourcesList = document.getElementById("student-resources-list");
  const studentReviewModal = document.getElementById("student-review-modal");
  const reviewPopupTimerEl = document.getElementById("review-popup-timer");
  const reviewModalClose = document.getElementById("review-modal-close");
  const studentReviewForm = document.getElementById("student-review-form");
  const reviewComment = document.getElementById("review-comment");
  const btnSubmitReview = document.getElementById("btn-submit-review");
  const reviewError = document.getElementById("review-error");
  const studentAiAnswersCard = document.getElementById("student-ai-answers-card");
  const stuAiAnswersCount = document.getElementById("stu-ai-answers-count");
  const stuAiAnswersList = document.getElementById("stu-ai-answers-list");
  const studentQuizCard = document.getElementById("student-quiz-card");
  const stuQuizMeta = document.getElementById("stu-quiz-meta");
  const stuQuizTitle = document.getElementById("stu-quiz-title");
  const stuQuizBadge = document.getElementById("stu-quiz-badge");
  const stuQuizDesc = document.getElementById("stu-quiz-desc");
  const btnOpenStudentQuiz = document.getElementById("btn-open-student-quiz");

  const btnTypeMistake = document.getElementById("btn-type-mistake");
  const btnTypeDoubt = document.getElementById("btn-type-doubt");
  const quickChipsEl = document.getElementById("quick-chips");
  const postForm = document.getElementById("post-form");
  const postInput = document.getElementById("post-input");
  const charCount = document.getElementById("char-count");
  const registeredRollNote = document.getElementById("registered-roll-note");
  const sendBtn = document.getElementById("send-btn");
  const postFeedback = document.getElementById("post-feedback");
  const privateReceipts = document.getElementById("private-receipts");
  const privateMistakesList = document.getElementById("private-mistakes-list");
  const studentFeed = document.getElementById("student-feed");

  // Faculty UI
  const btnFacStudents = document.getElementById("btn-fac-students");
  const facConnected = document.getElementById("fac-connected");
  const studentsModal = document.getElementById("students-modal");
  const studentsModalCount = document.getElementById("students-modal-count");
  const studentsClose = document.getElementById("students-close");
  const facStudentsList = document.getElementById("fac-students-list");
  const btnPodiumQuizStudio = document.getElementById("btn-podium-quiz-studio");
  const btnCopyLink = document.getElementById("btn-copy-link");
  const btnSoundToggle = document.getElementById("btn-sound-toggle");
  const btnPauseMistakes = document.getElementById("btn-pause-mistakes");
  const btnPauseDoubts = document.getElementById("btn-pause-doubts");
  const btnClearResolved = document.getElementById("btn-clear-resolved");
  const btnCleanRoom = document.getElementById("btn-clean-room");
  const btnReviewToggle = document.getElementById("btn-review-toggle");
  const btnNewRoom = document.getElementById("btn-new-room");
  const facReviewPanel = document.getElementById("fac-review-panel");
  const facReviewAvg = document.getElementById("fac-review-avg");
  const facReviewCount = document.getElementById("fac-review-count");
  const facReviewTags = document.getElementById("fac-review-tags");
  const facAiDoubtStatus = document.getElementById("fac-ai-doubt-status");
  const facReviewComments = document.getElementById("fac-review-comments");
  const urgentBanner = document.getElementById("urgent-banner");
  const urgentBannerTitle = document.getElementById("urgent-banner-title");
  const urgentBannerSub = document.getElementById("urgent-banner-sub");
  const btnQuickRectify = document.getElementById("btn-quick-rectify");

  const facMistakesPanel = document.getElementById("fac-mistakes-panel");
  const facDoubtsPanel = document.getElementById("fac-doubts-panel");
  const facSharePanel = document.getElementById("fac-share-panel");
  const facQuizPanel = document.getElementById("fac-quiz-panel");
  const tabMistakesCount = document.getElementById("tab-mistakes-count");
  const tabFacDoubtsCount = document.getElementById("tab-fac-doubts-count");
  const facMistakesBadge = document.getElementById("fac-mistakes-badge");
  const facDoubtsBadge = document.getElementById("fac-doubts-badge");
  const facResourcesBadge = document.getElementById("fac-resources-badge");
  const facMistakesList = document.getElementById("fac-mistakes-list");
  const facDoubtsList = document.getElementById("fac-doubts-list");
  const facResourcesList = document.getElementById("fac-resources-list");
  const blockedBar = document.getElementById("blocked-bar");
  const blockedChips = document.getElementById("blocked-chips");

  // Faculty Resource Sharing Form
  const resourceForm = document.getElementById("resource-form");
  const resTitle = document.getElementById("res-title");
  const resFile = document.getElementById("res-file");
  const resFileLabel = document.getElementById("res-file-label");
  const resText = document.getElementById("res-text");
  const resStatus = document.getElementById("res-status");
  const btnShareResource = document.getElementById("btn-share-resource");

  // Faculty AI Quiz Studio Launcher UI
  const facQuizBadge = document.getElementById("fac-quiz-badge");
  const facQuizStudioStatus = document.getElementById("fac-quiz-studio-status");
  const facQuizStudioSub = document.getElementById("fac-quiz-studio-sub");
  const btnOpenFacultyQuiz = document.getElementById("btn-open-faculty-quiz");

  // Faculty Session Logs & Room Controls UI
  const facLogCount = document.getElementById("fac-log-count");
  const facLogSummary = document.getElementById("fac-log-summary");
  const facLogHistoryList = document.getElementById("fac-log-history-list");
  const btnFacRefreshLogs = document.getElementById("btn-fac-refresh-logs");
  const facCurrentRoom = document.getElementById("fac-current-room");
  const facJoinRoomForm = document.getElementById("fac-join-room-form");
  const facRoomSelect = document.getElementById("fac-room-select");
  const facJoinRoomInput = document.getElementById("fac-join-room-input");
  const facJoinRoomError = document.getElementById("fac-join-room-error");
  const facCreateRoomForm = document.getElementById("fac-create-room-form");
  const facNewRoomName = document.getElementById("fac-new-room-name");
  const facNewRoomCode = document.getElementById("fac-new-room-code");
  const facCreateRoomError = document.getElementById("fac-create-room-error");

  // Admin UI
  const admMainDashboard = document.getElementById("adm-main-dashboard");
  const admInfoDashboard = document.getElementById("adm-info-dashboard");
  const admInfoTitle = document.getElementById("adm-info-title");
  const btnAdmInfoBack = document.getElementById("btn-adm-info-back");
  const btnAdmViewStudentInfo = document.getElementById("btn-adm-view-student-info");
  const btnAdmViewFacultyInfo = document.getElementById("btn-adm-view-faculty-info");
  const btnAdmViewAdminInfo = document.getElementById("btn-adm-view-admin-info");
  const btnAdmViewExtractor = document.getElementById("btn-adm-view-extractor");
  const admInfoStudentsSection = document.getElementById("adm-info-students-section");
  const admInfoFacultiesSection = document.getElementById("adm-info-faculties-section");
  const admInfoAdminsSection = document.getElementById("adm-info-admins-section");
  const admInfoExtractorSection = document.getElementById("adm-info-extractor-section");
  const admExtractorForm = document.getElementById("adm-extractor-form");
  const admExtFile = document.getElementById("adm-ext-file");
  const admExtFileLabel = document.getElementById("adm-ext-file-label");
  const admExtImgPreview = document.getElementById("adm-ext-img-preview");
  const admExtRawText = document.getElementById("adm-ext-raw-text");
  const admExtTarget = document.getElementById("adm-ext-target");
  const admExtDept = document.getElementById("adm-ext-dept");
  const admExtYear = document.getElementById("adm-ext-year");
  const admExtSemester = document.getElementById("adm-ext-semester");
  const admExtSec = document.getElementById("adm-ext-sec");
  const admExtAutofill = document.getElementById("adm-ext-autofill");
  const admExtAi = document.getElementById("adm-ext-ai");
  const admExtError = document.getElementById("adm-ext-error");
  const btnAdmExtAnalyze = document.getElementById("btn-adm-ext-analyze");
  const admExtPreviewCard = document.getElementById("adm-ext-preview-card");
  const admExtPreviewMeta = document.getElementById("adm-ext-preview-meta");
  const admExtDlJson = document.getElementById("adm-ext-dl-json");
  const admExtDlCsv = document.getElementById("adm-ext-dl-csv");
  const btnAdmExtCommit = document.getElementById("btn-adm-ext-commit");
  const admExtMetrics = document.getElementById("adm-ext-metrics");
  const admExtWarnings = document.getElementById("adm-ext-warnings");
  const admExtPreviewList = document.getElementById("adm-ext-preview-list");
  const admFacultiesCount = document.getElementById("adm-faculties-count");
  const admAdminsCount = document.getElementById("adm-admins-count");
  const admRoleSubtitle = document.getElementById("adm-role-subtitle");
  const tabAdmSessions = document.getElementById("tab-adm-sessions");
  const tabAdmFaculties = document.getElementById("tab-adm-faculties");
  const tabAdmAdmins = document.getElementById("tab-adm-admins");
  const admResetBadge = document.getElementById("adm-reset-badge");
  const admResetBanner = document.getElementById("adm-reset-banner");
  const admResetBannerTitle = document.getElementById("adm-reset-banner-title");
  const admResetBannerSub = document.getElementById("adm-reset-banner-sub");
  const btnAdmViewResets = document.getElementById("btn-adm-view-resets");
  const admResetRequestsCard = document.getElementById("adm-reset-requests-card");
  const admResetCount = document.getElementById("adm-reset-count");
  const admResetRequestsList = document.getElementById("adm-reset-requests-list");
  const admCreateSessionCard = document.getElementById("adm-create-session-card");

  const admClassForm = document.getElementById("adm-class-form");
  const admClsName = document.getElementById("adm-cls-name");
  const admClsFaculty = document.getElementById("adm-cls-faculty");
  const admClsRoom = document.getElementById("adm-cls-room");
  const admClassesList = document.getElementById("adm-classes-list");

  const admFacultyForm = document.getElementById("adm-faculty-form");
  const admFacName = document.getElementById("adm-fac-name");
  const admFacDeptSelect = document.getElementById("adm-fac-dept-select");
  const admFacDept = document.getElementById("adm-fac-dept");
  const admFacYear = document.getElementById("adm-fac-year");
  const admFacSemester = document.getElementById("adm-fac-semester");
  const admFacUser = document.getElementById("adm-fac-user");
  const admFacPass = document.getElementById("adm-fac-pass");
  const admFacultiesList = document.getElementById("adm-faculties-list");
  const admFacSearchDept = document.getElementById("adm-fac-search-dept");
  const admFacSearchYear = document.getElementById("adm-fac-search-year");
  const admFacSearchSemester = document.getElementById("adm-fac-search-semester");
  const admFacSearch = document.getElementById("adm-fac-search");
  const btnAdmFacSearchClear = document.getElementById("btn-adm-fac-search-clear");
  const admFacSearchSummary = document.getElementById("adm-fac-search-summary");
  const admFacDepartmentsCount = document.getElementById("adm-fac-departments-count");
  const admFacDeptForm = document.getElementById("adm-fac-dept-form");
  const admFacDeptNameInput = document.getElementById("adm-fac-dept-name-input");
  const admFacDeptCodeInput = document.getElementById("adm-fac-dept-code-input");
  const admFacDepartmentsList = document.getElementById("adm-fac-departments-list");
  const admFacInfoTitle = document.getElementById("adm-fac-info-title");
  const admFacInfoSub = document.getElementById("adm-fac-info-sub");
  const btnAdmFacFilterDept = document.getElementById("btn-adm-fac-filter-dept");
  const btnAdmFacFilterAll = document.getElementById("btn-adm-fac-filter-all");
  const admInfoFacultyForm = document.getElementById("adm-info-faculty-form");
  const admInfoFacName = document.getElementById("adm-info-fac-name");
  const admInfoFacDept = document.getElementById("adm-info-fac-dept");
  const admInfoFacYear = document.getElementById("adm-info-fac-year");
  const admInfoFacSemester = document.getElementById("adm-info-fac-semester");
  const admInfoFacUser = document.getElementById("adm-info-fac-user");
  const admInfoFacPass = document.getElementById("adm-info-fac-pass");

  const admStudentsSummary = document.getElementById("adm-students-summary");
  const admStuSearchDept = document.getElementById("adm-stu-search-dept");
  const admStuSearchYear = document.getElementById("adm-stu-search-year");
  const admStuSearchSemester = document.getElementById("adm-stu-search-semester");
  const admStuSearchSec = document.getElementById("adm-stu-search-sec");
  const admStuSearch = document.getElementById("adm-stu-search");
  const btnAdmStuSearchClear = document.getElementById("btn-adm-stu-search-clear");
  const btnAdmRefreshStudents = document.getElementById("btn-adm-refresh-students");
  const admStudentsList = document.getElementById("adm-students-list");
  const admDepartmentsCount = document.getElementById("adm-departments-count");
  const admDeptForm = document.getElementById("adm-dept-form");
  const admDeptNameInput = document.getElementById("adm-dept-name-input");
  const admDeptCodeInput = document.getElementById("adm-dept-code-input");
  const admDepartmentsList = document.getElementById("adm-departments-list");
  const admSectionsTitle = document.getElementById("adm-sections-title");
  const admSectionsCount = document.getElementById("adm-sections-count");
  const admSectionsHint = document.getElementById("adm-sections-hint");
  const admSectionForm = document.getElementById("adm-section-form");
  const admSecNameInput = document.getElementById("adm-sec-name-input");
  const admSecYearInput = document.getElementById("adm-sec-year-input");
  const admSecSemesterInput = document.getElementById("adm-sec-semester-input");
  const admSectionsList = document.getElementById("adm-sections-list");
  const admSecStudentsTitle = document.getElementById("adm-sec-students-title");
  const admSecStudentsSub = document.getElementById("adm-sec-students-sub");
  const admSecSemesterForm = document.getElementById("adm-sec-semester-form");
  const admSecSemesterLabel = document.getElementById("adm-sec-semester-label");
  const admSecActiveSemester = document.getElementById("adm-sec-active-semester");
  const btnAdmStuFilterSection = document.getElementById("btn-adm-stu-filter-section");
  const btnAdmStuFilterAll = document.getElementById("btn-adm-stu-filter-all");
  const admSecStudentForm = document.getElementById("adm-sec-student-form");
  const admSecStuRoll = document.getElementById("adm-sec-stu-roll");
  const admSecStuName = document.getElementById("adm-sec-stu-name");
  const admSecStuUser = document.getElementById("adm-sec-stu-user");
  const admSecStuPass = document.getElementById("adm-sec-stu-pass");
  const admSecStuYear = document.getElementById("adm-sec-stu-year");
  const admSecStuSemester = document.getElementById("adm-sec-stu-semester");
  const admSecStuRoom = document.getElementById("adm-sec-stu-room");

  const admAssignForm = document.getElementById("adm-assign-form");
  const admNewName = document.getElementById("adm-new-name");
  const admNewCollege = document.getElementById("adm-new-college");
  const admNewUser = document.getElementById("adm-new-user");
  const admNewPass = document.getElementById("adm-new-pass");
  const admAdminsList = document.getElementById("adm-admins-list");

  // Admin Change Student Password & Campus Mail UI
  const admChangeStuPassForm = document.getElementById("adm-change-stu-pass-form");
  const admChgStuSelect = document.getElementById("adm-chg-stu-select");
  const admChgStuPass = document.getElementById("adm-chg-stu-pass");
  const btnAdmViewMail = document.getElementById("btn-adm-view-mail");
  const admMailTabBadge = document.getElementById("adm-mail-tab-badge");
  const admMailNavBadge = document.getElementById("adm-mail-nav-badge");
  const admMailRecipientPreview = document.getElementById("adm-mail-recipient-preview");
  const admMailForm = document.getElementById("adm-mail-form");
  const admMailScope = document.getElementById("adm-mail-scope");
  const admMailGroupBox = document.getElementById("adm-mail-group-box");
  const admMailGroupDept = document.getElementById("adm-mail-group-dept");
  const admMailGroupSec = document.getElementById("adm-mail-group-sec");
  const admMailGroupYear = document.getElementById("adm-mail-group-year");
  const admMailGroupSemester = document.getElementById("adm-mail-group-semester");
  const admMailSelectedBox = document.getElementById("adm-mail-selected-box");
  const admMailStuFilter = document.getElementById("adm-mail-stu-filter");
  const btnAdmMailSelectAll = document.getElementById("btn-adm-mail-select-all");
  const btnAdmMailClear = document.getElementById("btn-adm-mail-clear");
  const admMailStuChecklist = document.getElementById("adm-mail-stu-checklist");
  const admMailSubject = document.getElementById("adm-mail-subject");
  const admMailBody = document.getElementById("adm-mail-body");
  const admMailStatus = document.getElementById("adm-mail-status");
  const admMailInboxCount = document.getElementById("adm-mail-inbox-count");
  const btnAdmMailRefresh = document.getElementById("btn-adm-mail-refresh");
  const admMailInboxList = document.getElementById("adm-mail-inbox-list");
  const admMailSentCount = document.getElementById("adm-mail-sent-count");
  const admMailSentList = document.getElementById("adm-mail-sent-list");

  // Student Campus Mail UI
  const stuMailUnreadPill = document.getElementById("stu-mail-unread-pill");
  const btnStuMailRefresh = document.getElementById("btn-stu-mail-refresh");
  const stuMailForm = document.getElementById("stu-mail-form");
  const stuMailAdminSelect = document.getElementById("stu-mail-admin-select");
  const stuMailSubject = document.getElementById("stu-mail-subject");
  const stuMailBody = document.getElementById("stu-mail-body");
  const stuMailStatus = document.getElementById("stu-mail-status");
  const stuMailInboxCount = document.getElementById("stu-mail-inbox-count");
  const stuMailInboxList = document.getElementById("stu-mail-inbox-list");
  const stuMailSentCount = document.getElementById("stu-mail-sent-count");
  const stuMailSentList = document.getElementById("stu-mail-sent-list");

  // Toast & QR Modal
  const toastEl = document.getElementById("toast");
  const qrModal = document.getElementById("qr-modal");
  const qrClose = document.getElementById("qr-close");
  const qrContainer = document.getElementById("qr-container");
  const qrUrlText = document.getElementById("qr-url-text");
  const qrRoomCode = document.getElementById("qr-room-code");

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2800);
  }

  function esc(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function formatDateTime(ts) {
    if (!ts) return "Unknown time";
    return new Date(ts).toLocaleString([], {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
    if (mins > 0) return `${mins}m ${String(secs).padStart(2, "0")}s`;
    return `${secs}s`;
  }

  function formatBytes(bytes) {
    if (!bytes) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function playAlertChime() {
    if (!state.soundOn || state.role !== "faculty") return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      [660, 880].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        gain.gain.setValueAtTime(0.001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.24);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.26);
      });
    } catch (_) {}
  }

  function showGateSubView(sub) {
    const panels = {
      hero: gatePanelHero,
      roles: gatePanelRoles,
      why: gatePanelWhy
    };
    for (const [key, el] of Object.entries(panels)) {
      if (!el) continue;
      if (key === sub) {
        el.classList.remove("hidden", "panel-swap-in");
        void el.offsetWidth;
        el.classList.add("panel-swap-in");
      } else {
        el.classList.add("hidden");
        el.classList.remove("panel-swap-in");
      }
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function hasActiveRoleAuth(targetRole) {
    if (targetRole === "student") return state.role === "student" && Boolean(state.studentToken || state.studentUser);
    if (targetRole === "faculty") return state.role === "faculty" && Boolean(state.facultyToken || state.facultyUser);
    if (targetRole === "admin") return state.role === "admin" && Boolean((state.adminToken || state.adminUser) && state.adminUser);
    return false;
  }

  function showScreen(screen, gateSub = "hero") {
    let targetScreen = screen;
    if ((targetScreen === "student" || targetScreen === "faculty" || targetScreen === "admin") && !hasActiveRoleAuth(targetScreen)) {
      targetScreen = "gate";
    }
    state.screen = targetScreen;
    roleGate.classList.toggle("hidden", targetScreen !== "gate");
    if (targetScreen === "gate") {
      showGateSubView(gateSub);
    }
    studentAuth.classList.toggle("hidden", targetScreen !== "student-auth");
    facultyAuth.classList.toggle("hidden", targetScreen !== "faculty-auth");
    adminAuth.classList.toggle("hidden", targetScreen !== "admin-auth");

    const inWorkspace = targetScreen === "student" || targetScreen === "faculty" || targetScreen === "admin";
    topbar.classList.toggle("hidden", !inWorkspace);
    if (btnLogout) btnLogout.classList.toggle("hidden", !inWorkspace);
    studentView.classList.toggle("hidden", targetScreen !== "student");
    facultyView.classList.toggle("hidden", targetScreen !== "faculty");
    adminView.classList.toggle("hidden", targetScreen !== "admin");
    if (inWorkspace) startSessionHeartbeat();
  }

  function renderQuickChips() {
    quickChipsEl.innerHTML = "";
    QUICK_CHIPS[state.postType].forEach((label) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip-btn";
      btn.textContent = label;
      btn.addEventListener("click", () => {
        postInput.value = label;
        charCount.textContent = `${postInput.value.length}/180`;
        postInput.focus();
      });
      quickChipsEl.appendChild(btn);
    });
  }

  function setPostType(type) {
    state.postType = type;
    btnTypeMistake.classList.toggle("active", type === "mistake");
    btnTypeDoubt.classList.toggle("active", type === "doubt");
    if (type === "mistake") {
      postInput.placeholder = "e.g. Step 3 on the board should be minus (-)";
      sendBtn.className = "btn btn-mistake";
      sendBtn.querySelector("span").textContent = "Send Privately";
    } else {
      postInput.placeholder = "Write your doubt briefly...";
      sendBtn.className = "btn btn-doubt";
      sendBtn.querySelector("span").textContent = "Post to Class";
    }
    renderQuickChips();
    syncStudentPauseState();
  }

  function syncStudentPauseState() {
    if (state.role !== "student") return;
    if (state.classEnded) {
      postInput.disabled = true;
      sendBtn.disabled = true;
      postFeedback.textContent = "Class has ended — check your doubts, post-class answers, and shared files below.";
      return;
    }
    const isPaused = state.postType === "mistake" ? state.pausedMistakes : state.pausedDoubts;
    if (isPaused) {
      postInput.disabled = true;
      sendBtn.disabled = true;
      postFeedback.textContent = state.postType === "mistake"
        ? "Board mistake alerts are paused by faculty."
        : "Student doubts are paused by faculty.";
    } else {
      postInput.disabled = false;
      sendBtn.disabled = false;
      if (postFeedback.textContent.includes("paused by faculty") || postFeedback.textContent.includes("Class has ended")) {
        postFeedback.textContent = "";
      }
    }
  }

  function statusBadgeHtml(item) {
    if (item.status === "checking") {
      return `<span class="status-tag status-checking">Checking</span>`;
    }
    if (item.status === "resolved") {
      if (item.type === "mistake") {
        return `<span class="thanks-tag">Rectified · Thanks for spotting!</span>`;
      }
      return `<span class="status-tag status-resolved">Answered</span>`;
    }
    return "";
  }

  function sortItemsForFeed(items) {
    const rank = (it) => {
      if (it.status === "resolved") return 3;
      if (it.type === "mistake") return it.status === "checking" ? 1 : 0;
      return 2;
    };
    return [...items].sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (b.votes !== a.votes) return b.votes - a.votes;
      return b.createdAt - a.createdAt;
    });
  }

  function renderResourcesList(container, isFaculty) {
    if (state.resources.length === 0) {
      container.innerHTML = `<div class="empty-box">${isFaculty ? "Share notes, links, code, or files with your students." : "No notes or files shared by faculty yet."}</div>`;
      return;
    }

    container.innerHTML = state.resources.map((r) => `
      <article class="resource-card">
        <div class="item-top">
          <span class="resource-title">${esc(r.title)}</span>
          <span class="item-time">${formatTime(r.createdAt)}</span>
        </div>
        ${r.noteText ? `<div class="resource-note">${esc(r.noteText)}</div>` : ""}
        <div class="resource-actions">
          <span class="file-meta">${r.fileName ? `${esc(r.fileName)} (${formatBytes(r.fileSize)})` : "Text Note"}</span>
          <div class="fac-actions">
            ${r.noteText ? `<button type="button" class="btn btn-soft btn-sm" data-copy-note="${r.id}">Copy Text</button>` : ""}
            ${r.downloadUrl && String(r.downloadUrl).startsWith("/api/resources/") ? `<a class="btn btn-white btn-sm" href="${esc(r.downloadUrl)}" data-auth-download="${esc(r.downloadUrl)}" data-auth-filename="${esc(r.fileName || "file")}" download="${esc(r.fileName || "file")}">Download</a>` : ""}
            ${isFaculty ? `<button type="button" class="btn btn-soft btn-sm" data-del-res="${r.id}">Remove</button>` : ""}
          </div>
        </div>
      </article>
    `).join("");

    container.querySelectorAll("[data-copy-note]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const resObj = state.resources.find((x) => x.id === btn.dataset.copyNote);
        if (!resObj) return;
        try {
          await navigator.clipboard.writeText(resObj.noteText);
          showToast("Note copied");
        } catch (_) {}
      });
    });

    container.querySelectorAll("[data-auth-download]").forEach((link) => {
      link.addEventListener("click", async (e) => {
        e.preventDefault();
        try {
          await downloadWithAuth(link.dataset.authDownload, link.dataset.authFilename || "file");
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    if (isFaculty) {
      container.querySelectorAll("[data-del-res]").forEach((btn) => {
        btn.addEventListener("click", () => deleteResource(btn.dataset.delRes));
      });
    }
  }

  function renderStudentFeed() {
    const myMistakes = state.items
      .filter((it) => it.type === "mistake")
      .sort((a, b) => b.createdAt - a.createdAt);

    // Notify student once when faculty rectifies their alert
    myMistakes.forEach((m) => {
      if (m.status === "resolved" && !state.rectifiedAlertIds.has(m.id)) {
        state.rectifiedAlertIds.add(m.id);
        showToast("Rectified by faculty — Thanks for spotting!");
      }
    });

    if (myMistakes.length > 0) {
      privateReceipts.classList.remove("hidden");
      privateMistakesList.innerHTML = myMistakes.map((it) => `
        <article class="item-card mistake${it.status === "resolved" ? " resolved" : ""}">
          <div class="item-top">
            <div class="item-label">
              <span>Sent to Faculty</span>
              ${statusBadgeHtml(it)}
            </div>
            <span class="item-time">${formatTime(it.createdAt)}</span>
          </div>
          <div class="item-text">${esc(it.text)}</div>
        </article>
      `).join("");
    } else {
      privateReceipts.classList.add("hidden");
      privateMistakesList.innerHTML = "";
    }

    const doubts = sortItemsForFeed(state.items.filter((it) => it.type === "doubt"));
    const activeDoubtsCount = doubts.filter((d) => d.status !== "resolved").length;
    tabDoubtsCount.textContent = String(activeDoubtsCount + state.resources.length);
    stuDoubtsCount.textContent = String(activeDoubtsCount);
    stuResourcesCount.textContent = String(state.resources.length);

    if (doubts.length === 0) {
      studentFeed.innerHTML = `<div class="empty-box">No class doubts yet.</div>`;
    } else {
      studentFeed.innerHTML = doubts.map((it) => {
        const cls = `doubt${it.status === "resolved" ? " resolved" : ""}`;
        const voteLabel = it.votes === 1 ? "1 person" : `${it.votes} people`;
        return `
          <article class="item-card ${cls}">
            <div class="item-top">
              <div class="item-label">
                <span>Doubt</span>
                ${statusBadgeHtml(it)}
              </div>
              <span class="item-time">${formatTime(it.createdAt)}</span>
            </div>
            <div class="item-text">${esc(it.text)}</div>
            ${it.facultyAnswer ? `
              <div class="fac-answer-box">
                <span class="fac-answer-label">Faculty Reply (${esc(it.facultyAnswer.author || "Faculty")})</span>
                <div class="ai-answer-text">${esc(it.facultyAnswer.text)}</div>
              </div>
            ` : ""}
            ${it.aiAnswer ? `
              <div class="ai-answer-box">
                <span class="ai-answer-label">Post-Class Answer · Only you see this</span>
                <div class="ai-answer-text">${esc(it.aiAnswer.text)}</div>
              </div>
            ` : ""}
            <div class="item-foot">
              <span class="item-author">${esc(it.author)} · ${voteLabel}</span>
              ${it.status !== "resolved" ? `
                <button type="button" class="vote-btn ${it.voted ? "voted" : ""}" data-vote="${it.id}">
                  +1 Same (${it.votes})
                </button>
              ` : ""}
            </div>
          </article>
        `;
      }).join("");

      studentFeed.querySelectorAll("[data-vote]").forEach((btn) => {
        btn.addEventListener("click", () => toggleVote(btn.dataset.vote));
      });
    }

    renderResourcesList(studentResourcesList, false);
    renderStudentAiAnswers(doubts);
    renderStudentReview();
    renderStudentQuizCard();
  }

  function renderStudentAiAnswers(doubts) {
    const answeredMine = (doubts || []).filter((it) => it.aiAnswer && it.aiAnswer.text);
    if (answeredMine.length === 0) {
      studentAiAnswersCard.classList.add("hidden");
      stuAiAnswersList.innerHTML = "";
      return;
    }
    studentAiAnswersCard.classList.remove("hidden");
    stuAiAnswersCount.textContent = String(answeredMine.length);
    stuAiAnswersList.innerHTML = answeredMine.map((it) => `
      <article class="item-card doubt">
        <div class="item-top">
          <div class="item-label">
            <span>Your Unanswered Doubt</span>
          </div>
          <span class="item-time">${formatTime(it.createdAt)}</span>
        </div>
        <div class="item-text">${esc(it.text)}</div>
        <div class="ai-answer-box">
          <span class="ai-answer-label">Private Post-Class Answer</span>
          <div class="ai-answer-text">${esc(it.aiAnswer.text)}</div>
        </div>
      </article>
    `).join("");
  }

  function quizTypeLabel(t) {
    if (t === "multiple") return "Multiple Choice (Select all)";
    if (t === "truefalse") return "True / False";
    return "Single Correct";
  }

  function renderStudentQuizCard() {
    const qz = state.quiz;
    if (!qz || !qz.launched) {
      studentQuizCard.classList.add("hidden");
      return;
    }
    studentQuizCard.classList.remove("hidden");

    const qNum = (qz.currentIndex || 0) + 1;
    stuQuizMeta.textContent = `${String(qz.difficulty || "medium").toUpperCase()} · ${qz.questionCount} Questions · ${qz.timePerQuestion || 20}s timer`;
    stuQuizTitle.textContent = qz.title || "Live Timed Quiz";

    if (qz.phase === "finished") {
      stuQuizBadge.innerHTML = `<span class="count-pill count-mint">Finished · ${qz.myPoints || 0} pts</span>`;
      stuQuizDesc.textContent = "Quiz finished! Open the arena to view your final rank and podium.";
      btnOpenStudentQuiz.textContent = "View Quiz Podium →";
    } else if (qz.phase === "lobby") {
      const joined = qz.quizLiveCount || 0;
      stuQuizBadge.innerHTML = `<span class="count-pill count-lav">Lobby Open · ${joined} joined</span>`;
      stuQuizDesc.textContent = "Waiting room is open! Enter now so everyone starts Question 1 together.";
      btnOpenStudentQuiz.textContent = "Join Live Quiz Lobby →";
    } else {
      stuQuizBadge.innerHTML = `<span class="count-pill count-lav">Live Q${qNum}/${qz.questionCount}</span>`;
      stuQuizDesc.textContent = `Question ${qNum} of ${qz.questionCount} is running in the interactive Real Timed Quiz Arena.`;
      btnOpenStudentQuiz.textContent = "Enter Real Timed Quiz →";
    }
  }

  function closeReviewPopup(markDismissed = true) {
    if (state.reviewPopupTimer) {
      clearInterval(state.reviewPopupTimer);
      state.reviewPopupTimer = null;
    }
    if (studentReviewModal) studentReviewModal.classList.add("hidden");
    if (markDismissed) state.reviewPopupDismissed = true;
  }

  function renderStudentReview() {
    const rev = state.review;
    if (!rev || !rev.open || rev.myReview) {
      if (!rev || !rev.open) {
        state.reviewPopupKey = null;
        state.reviewPopupDismissed = false;
        state.selectedRating = 0;
        state.selectedReviewTags.clear();
        reviewComment.value = "";
        reviewComment.disabled = false;
        btnSubmitReview.disabled = false;
      }
      closeReviewPopup(Boolean(rev && rev.myReview));
      return;
    }

    const popupKey = String(rev.endedAt || state.roomCode);
    if (state.reviewPopupDismissed && state.reviewPopupKey === popupKey) {
      return;
    }

    if (state.reviewPopupKey !== popupKey) {
      state.reviewPopupKey = popupKey;
      state.reviewPopupDismissed = false;
      state.selectedRating = 0;
      state.selectedReviewTags.clear();
      reviewComment.value = "";
      reviewComment.disabled = false;
      btnSubmitReview.disabled = false;
      btnSubmitReview.textContent = "Submit Rating";
      reviewError.classList.add("hidden");

      if (studentReviewModal) {
        studentReviewModal.classList.remove("hidden");
        let remaining = 6;
        if (reviewPopupTimerEl) reviewPopupTimerEl.textContent = `${remaining}s`;
        if (state.reviewPopupTimer) clearInterval(state.reviewPopupTimer);
        state.reviewPopupTimer = setInterval(() => {
          remaining -= 1;
          if (reviewPopupTimerEl) reviewPopupTimerEl.textContent = `${Math.max(0, remaining)}s`;
          if (remaining <= 0) {
            closeReviewPopup(true);
          }
        }, 1000);
      }
    }

    const locked = Boolean(rev && rev.myReview);
    reviewComment.disabled = locked;
    btnSubmitReview.disabled = locked;

    document.querySelectorAll("[data-star]").forEach((btn) => {
      btn.disabled = false;
      btn.classList.toggle("active", Number(btn.dataset.star) === state.selectedRating);
    });
    document.querySelectorAll("[data-rtag]").forEach((btn) => {
      btn.disabled = false;
      btn.classList.toggle("active", state.selectedReviewTags.has(btn.dataset.rtag));
    });
  }

  function renderFacultyItemCard(it) {
    const cls = `${it.type}${it.status === "resolved" ? " resolved" : ""}`;
    const resolveLabel = it.type === "mistake" ? "Rectified" : "Answered";
    const voteLabel = it.votes === 1 ? "1 student" : `${it.votes} students`;
    const roll = it.rollNo || it.author || "Unknown";

    return `
      <article class="item-card ${cls}">
        <div class="item-top">
          <div class="item-label">
            <span class="roll-pill">Roll ${esc(roll)}</span>
            <button type="button" class="remove-student-btn" data-block="${esc(roll)}" title="Instantly remove this student from the class">Remove</button>
            <span>${voteLabel}</span>
            ${statusBadgeHtml(it)}
          </div>
          <span class="item-time">${formatTime(it.createdAt)}</span>
        </div>
        <div class="item-text">${esc(it.text)}</div>
        ${it.facultyAnswer ? `
          <div class="fac-answer-box">
            <span class="fac-answer-label">Faculty Reply (${esc(it.facultyAnswer.author || "Faculty")})</span>
            <div class="ai-answer-text">${esc(it.facultyAnswer.text)}</div>
          </div>
        ` : ""}
        ${it.aiAnswer ? `
          <div class="ai-answer-box">
            <span class="ai-answer-label">Sent privately to student by Gemini AI</span>
            <div class="ai-answer-text">${esc(it.aiAnswer.text)}</div>
          </div>
        ` : ""}
        ${it.status !== "resolved" ? `
          <div class="item-foot">
            <span></span>
            <div class="fac-actions">
              ${it.type === "doubt" ? `<button type="button" class="btn btn-soft btn-sm" data-fac-reply-toggle="${it.id}">Write Answer</button>` : ""}
              ${it.status === "active" ? `<button type="button" class="btn btn-soft btn-sm" data-status="${it.id}:checking">Checking</button>` : ""}
              <button type="button" class="btn btn-mint btn-sm" data-status="${it.id}:resolved">${resolveLabel}</button>
            </div>
          </div>
          ${it.type === "doubt" ? `
            <div class="fac-reply-drawer hidden" id="fac-reply-wrap-${esc(it.id)}">
              <textarea rows="2" maxlength="1000" id="fac-reply-input-${esc(it.id)}" placeholder="Write your answer to this student doubt..."></textarea>
              <div class="fac-reply-actions">
                <button type="button" class="btn btn-mint btn-sm" data-fac-reply-send="${esc(it.id)}">Send Answer</button>
              </div>
            </div>
          ` : ""}
        ` : ""}
      </article>
    `;
  }

  function renderFacultyView() {
    facConnected.textContent = String(state.connectedCount);
    if (facCurrentRoom) facCurrentRoom.textContent = state.roomCode || "----";
    if (facRoomSelect) {
      const rooms = Array.isArray(state.facultyRooms) ? state.facultyRooms : [];
      facRoomSelect.innerHTML = `<option value="">Your rooms...</option>` +
        rooms.map((c) => `<option value="${esc(c.roomCode)}"${c.roomCode === state.roomCode ? " selected" : ""}>${esc(c.name)} (${esc(c.roomCode)})</option>`).join("");
    }

    const activeMistakes = state.items
      .filter((it) => it.type === "mistake" && it.status !== "resolved")
      .sort((a, b) => b.votes - a.votes || b.createdAt - a.createdAt);
    const resolvedMistakes = state.items.filter((it) => it.type === "mistake" && it.status === "resolved");
    const allMistakes = [...activeMistakes, ...resolvedMistakes];

    const activeDoubts = state.items
      .filter((it) => it.type === "doubt" && it.status !== "resolved")
      .sort((a, b) => b.votes - a.votes || b.createdAt - a.createdAt);
    const resolvedDoubts = state.items.filter((it) => it.type === "doubt" && it.status === "resolved");
    const allDoubts = [...activeDoubts, ...resolvedDoubts];

    facMistakesBadge.textContent = String(activeMistakes.length);
    facDoubtsBadge.textContent = String(activeDoubts.length);
    facResourcesBadge.textContent = String(state.resources.length);
    tabMistakesCount.textContent = String(activeMistakes.length);
    tabFacDoubtsCount.textContent = String(activeDoubts.length);

    btnPauseMistakes.textContent = state.pausedMistakes ? "Resume" : "Pause";
    btnPauseMistakes.classList.toggle("active", state.pausedMistakes);
    btnPauseDoubts.textContent = state.pausedDoubts ? "Resume" : "Pause";
    btnPauseDoubts.classList.toggle("active", state.pausedDoubts);

    if (activeMistakes.length > 0) {
      const top = activeMistakes[0];
      urgentBanner.classList.remove("hidden");
      urgentBannerTitle.textContent = `${activeMistakes.length} private board alert${activeMistakes.length > 1 ? "s" : ""} · Roll ${top.rollNo || top.author}`;
      urgentBannerSub.textContent = top.text;
      btnQuickRectify.dataset.id = top.id;
    } else {
      urgentBanner.classList.add("hidden");
    }

    facMistakesList.innerHTML = allMistakes.length
      ? allMistakes.map(renderFacultyItemCard).join("")
      : `<div class="empty-box">No board mistakes flagged. All clear.</div>`;

    facDoubtsList.innerHTML = allDoubts.length
      ? allDoubts.map(renderFacultyItemCard).join("")
      : `<div class="empty-box">No student doubts yet.</div>`;

    renderResourcesList(facResourcesList, true);

    if (state.blockedRolls.length > 0) {
      blockedBar.classList.remove("hidden");
      blockedChips.innerHTML = state.blockedRolls.map((r) => `
        <button type="button" class="blocked-chip" data-unblock="${esc(r)}" title="Click to unblock">${esc(r)} ×</button>
      `).join("");
      blockedChips.querySelectorAll("[data-unblock]").forEach((btn) => {
        btn.addEventListener("click", () => unblockStudentRoll(btn.dataset.unblock));
      });
    } else {
      blockedBar.classList.add("hidden");
      blockedChips.innerHTML = "";
    }

    document.querySelectorAll("[data-status]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [id, status] = btn.dataset.status.split(":");
        updateItemStatus(id, status);
      });
    });

    document.querySelectorAll("[data-block]").forEach((btn) => {
      btn.addEventListener("click", () => blockStudentRoll(btn.dataset.block));
    });

    document.querySelectorAll("[data-fac-reply-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const drawer = document.getElementById(`fac-reply-wrap-${btn.dataset.facReplyToggle}`);
        if (drawer) drawer.classList.toggle("hidden");
      });
    });

    document.querySelectorAll("[data-fac-reply-send]").forEach((btn) => {
      btn.addEventListener("click", () => sendFacultyDoubtAnswer(btn.dataset.facReplySend, btn));
    });

    if (!studentsModal.classList.contains("hidden")) {
      renderStudentsModal();
    }

    renderFacultyLogHistory();
    renderFacultyReviewPanel();
    renderFacultyQuizPanel();
  }

  function updateLiveFacultyLogDurations() {
    if (state.role !== "faculty" || !facLogHistoryList) return;
    const now = Date.now();
    facLogHistoryList.querySelectorAll("[data-fac-live-login]").forEach((el) => {
      const loginAt = Number(el.dataset.facLiveLogin || 0);
      if (loginAt > 0) el.textContent = formatDuration(now - loginAt);
    });
    const totalEl = document.getElementById("fac-log-total-duration");
    if (totalEl) {
      const baseMs = Number(totalEl.dataset.baseDurationMs || 0);
      const activeStarts = Array.from(facLogHistoryList.querySelectorAll("[data-fac-live-login]"))
        .map((el) => Number(el.dataset.facLiveLogin || 0))
        .filter((t) => t > 0);
      const liveExtra = activeStarts.reduce((acc, t) => acc + Math.max(0, now - t), 0);
      totalEl.textContent = `Total Time: ${formatDuration(baseMs + liveExtra)}`;
    }
  }

  function ensureFacultyLogTicker() {
    if (state.facLogTickTimer) return;
    state.facLogTickTimer = setInterval(() => {
      if (state.role !== "faculty") {
        clearInterval(state.facLogTickTimer);
        state.facLogTickTimer = null;
        return;
      }
      updateLiveFacultyLogDurations();
    }, 1000);
  }

  function renderFacultyLogHistory() {
    if (!facLogHistoryList) return;
    const logs = Array.isArray(state.facultyLogs) ? state.facultyLogs : [];
    if (facLogCount) facLogCount.textContent = String(logs.length);

    const uniqueRooms = new Set(logs.map((l) => l.roomCode)).size;
    const closedMs = logs.reduce((acc, l) => acc + (l.active ? 0 : (l.durationMs || 0)), 0);
    const activeStarts = logs.filter((l) => l.active && l.loginAt).map((l) => l.loginAt);
    const now = Date.now();
    const activeMs = activeStarts.reduce((acc, t) => acc + Math.max(0, now - t), 0);

    if (facLogSummary) {
      facLogSummary.innerHTML = `
        <span class="review-summary-chip">Sessions Logged: ${logs.length}</span>
        <span class="review-summary-chip">Unique Rooms: ${uniqueRooms}</span>
        <span class="review-summary-chip" id="fac-log-total-duration" data-base-duration-ms="${closedMs}">Total Time: ${formatDuration(closedMs + activeMs)}</span>
      `;
    }

    if (logs.length === 0) {
      facLogHistoryList.innerHTML = `<div class="empty-box">No session login history recorded yet.</div>`;
      return;
    }

    facLogHistoryList.innerHTML = logs.map((l) => {
      const liveAttr = l.active && l.loginAt ? `data-fac-live-login="${l.loginAt}"` : "";
      const durText = l.active && l.loginAt ? formatDuration(now - l.loginAt) : formatDuration(l.durationMs || 0);
      const statusTag = l.active
        ? `<span class="thanks-tag">Active Now</span>`
        : `<span class="status-tag status-resolved">Ended</span>`;
      const endLabel = l.active ? "Active" : formatDateTime(l.logoutAt || l.lastSeenAt);
      return `
        <article class="admin-card-item">
          <div class="admin-card-top">
            <div>
              <strong>${esc(l.className || `Class ${l.roomCode}`)}</strong> · <span class="mono">${esc(l.roomCode)}</span>
              <div class="admin-card-meta">
                <span>Logged in: ${esc(formatDateTime(l.loginAt))}</span>
                <span>→ ${esc(endLabel)}</span>
              </div>
              <div class="admin-card-meta">
                <span>Time in session: <strong class="mono" ${liveAttr}>${esc(durText)}</strong></span>
              </div>
            </div>
            <div class="fac-actions">
              ${statusTag}
            </div>
          </div>
        </article>
      `;
    }).join("");

    if (activeStarts.length > 0) ensureFacultyLogTicker();
  }

  function renderFacultyQuizPanel() {
    const qz = state.quiz;
    if (!qz) {
      facQuizBadge.textContent = "Real Timed Arena";
      facQuizStudioStatus.textContent = "Launch an expressive, per-question Real Timed AI quiz";
      facQuizStudioSub.textContent = "Upload a lecture PDF or enter any topic — configure difficulty, seconds per question, and run live rounds on a dedicated full-screen arena page.";
      return;
    }
    const qNum = (qz.currentIndex || 0) + 1;
    facQuizBadge.textContent = qz.launched ? `Live Q${qNum}/${qz.questionCount}` : "Draft Ready";
    facQuizStudioStatus.textContent = `${qz.title} (${qz.questionCount} Qs · ${qz.timePerQuestion || 20}s/question)`;
    facQuizStudioSub.textContent = qz.launched
      ? `Currently ${qz.phase === "finished" ? "Finished" : "Live"} · ${qz.currentAnsweredCount || 0} answers on current question. Click to control the live stage.`
      : "Draft quiz generated by Gemini AI. Open AI Quiz Studio to start the live timed countdown.";
  }

  function renderFacultyReviewPanel() {
    const rev = state.review;
    const ended = Boolean(state.classEnded || (rev && rev.open));
    btnReviewToggle.textContent = ended ? "✓ Class Ended" : "End Class";
    btnReviewToggle.disabled = ended;
    btnReviewToggle.classList.toggle("active", ended);

    if (!rev || (!ended && rev.totalReviews === 0)) {
      facReviewPanel.classList.add("hidden");
      return;
    }
    facReviewPanel.classList.remove("hidden");
    facReviewAvg.textContent = `${(rev.avgRating || 0).toFixed(1)} ★`;
    facReviewCount.textContent = `${rev.totalReviews} ${rev.totalReviews === 1 ? "rating" : "ratings"}`;

    const tagEntries = Object.entries(rev.tagCounts || {}).sort((a, b) => b[1] - a[1]);
    facReviewTags.innerHTML = tagEntries.length
      ? tagEntries.map(([tag, cnt]) => `<span class="review-summary-chip">${esc(tag)} (${cnt})</span>`).join("")
      : `<span class="muted">${ended ? "Waiting for student ratings..." : "No tags selected."}</span>`;

    if (rev.aiDoubtStatus && rev.aiDoubtStatus.message) {
      facAiDoubtStatus.textContent = rev.aiDoubtStatus.message;
      facAiDoubtStatus.classList.remove("hidden");
    } else {
      facAiDoubtStatus.textContent = "";
      facAiDoubtStatus.classList.add("hidden");
    }

    const comments = rev.comments || [];
    facReviewComments.innerHTML = comments.length
      ? comments.map((c) => `
          <div class="review-comment-item">
            <span>${esc(c.comment)}</span>
            <span class="count-pill count-butter">${c.rating} ★</span>
          </div>
        `).join("")
      : "";
  }

  function renderStudentsModal() {
    const list = state.students || [];
    studentsModalCount.textContent = String(list.length);
    if (list.length === 0) {
      facStudentsList.innerHTML = `<div class="empty-box">No students have joined this class yet.</div>`;
      return;
    }
    facStudentsList.innerHTML = list.map((s) => `
      <div class="student-roster-row">
        <div class="student-roster-left">
          <span class="online-dot ${s.online ? "live" : ""}" title="${s.online ? "Online now" : "Offline"}"></span>
          <div>
            <strong class="mono">${esc(s.rollNo)}</strong>
            <div class="muted">${esc(s.name)}${s.username ? ` · ${esc(s.username)}` : ""} · ${s.online ? "Online" : "Offline"}</div>
            ${s.createdAt ? `<div class="muted">Created by ${esc(s.createdByRole || "Admin")}${s.createdBy && s.createdByRole !== "Self-registered" ? ` (${esc(s.createdBy)})` : ""} · ${esc(formatDateTime(s.createdAt))}</div>` : ""}
          </div>
        </div>
        <button type="button" class="remove-student-btn" data-roster-remove="${esc(s.rollNo)}">Remove</button>
      </div>
    `).join("");

    facStudentsList.querySelectorAll("[data-roster-remove]").forEach((btn) => {
      btn.addEventListener("click", () => blockStudentRoll(btn.dataset.rosterRemove));
    });
  }

  function setActiveAdminTab(tabName) {
    const validTab = ["classes", "faculties", "admins", "mail"].includes(tabName) ? tabName : "classes";
    document.querySelectorAll("[data-adm-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.admTab === validTab);
    });
    ["classes", "faculties", "admins", "mail"].forEach((p) => {
      const panel = document.getElementById(`adm-panel-${p}`);
      if (panel) panel.classList.toggle("hidden", p !== validTab);
    });
    state.adminTab = validTab;
  }

  function setAdminViewMode(mode) {
    state.adminViewMode = mode || "main";
    const isInfo = state.adminViewMode !== "main";
    if (admMainDashboard) admMainDashboard.classList.toggle("hidden", isInfo);
    if (admInfoDashboard) admInfoDashboard.classList.toggle("hidden", !isInfo);
    if (!isInfo) return;

    const activeSection = state.adminViewMode.replace(/^info-/, ""); // 'students' | 'faculties' | 'admins' | 'extractor'
    if (admInfoTitle) {
      const titles = {
        students: "Student Info Dashboard",
        faculties: "Faculty Info Dashboard",
        admins: "Admin Info Dashboard",
        extractor: "File & Photo Smart Import"
      };
      admInfoTitle.textContent = titles[activeSection] || "Info Dashboard";
    }
    document.querySelectorAll("[data-adm-info-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.admInfoTab === activeSection);
    });
    if (admInfoStudentsSection) admInfoStudentsSection.classList.toggle("hidden", activeSection !== "students");
    if (admInfoFacultiesSection) admInfoFacultiesSection.classList.toggle("hidden", activeSection !== "faculties");
    if (admInfoAdminsSection) admInfoAdminsSection.classList.toggle("hidden", activeSection !== "admins");
    if (admInfoExtractorSection) admInfoExtractorSection.classList.toggle("hidden", activeSection !== "extractor");
  }

  function applyAdminRoleVisibility() {
    admRoleSubtitle.textContent = `Admin Workspace · ${state.adminUser?.collegeName || "Campus"}`;
    tabAdmFaculties.classList.remove("hidden");
    admCreateSessionCard.classList.remove("hidden");
    tabAdmAdmins.classList.remove("hidden");
    tabAdmSessions.textContent = "Sessions";
    setActiveAdminTab(state.adminTab || "classes");
    setAdminViewMode(state.adminViewMode || "main");
  }

  function levenshteinDistance(a, b) {
    if (a === b) return 0;
    const al = a.length;
    const bl = b.length;
    if (al === 0) return bl;
    if (bl === 0) return al;
    const dp = new Array(bl + 1);
    for (let j = 0; j <= bl; j++) dp[j] = j;
    for (let i = 1; i <= al; i++) {
      let prev = dp[0];
      dp[0] = i;
      for (let j = 1; j <= bl; j++) {
        const cur = dp[j];
        dp[j] = a[i - 1] === b[j - 1]
          ? prev
          : Math.min(prev, dp[j], dp[j - 1]) + 1;
        prev = cur;
      }
    }
    return dp[bl];
  }

  function isSubsequence(needle, hay) {
    if (!needle || needle.length > hay.length) return false;
    let ni = 0;
    for (let hi = 0; hi < hay.length && ni < needle.length; hi++) {
      if (hay[hi] === needle[ni]) ni++;
    }
    return ni === needle.length;
  }

  function scoreFieldMatch(rawQuery, rawCandidates) {
    const q = String(rawQuery || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (!q) return 100;
    let best = 0;

    for (const rawCand of rawCandidates) {
      const cand = String(rawCand || "").trim().toLowerCase().replace(/\s+/g, " ");
      if (!cand) continue;
      if (cand === q) return 100;
      if (cand.startsWith(q)) {
        best = Math.max(best, 95);
        continue;
      }
      const tokens = cand.split(/[\s@._\-/]+/).filter(Boolean);
      if (tokens.some((tok) => tok.startsWith(q))) {
        best = Math.max(best, 88);
        continue;
      }
      if (cand.includes(q)) {
        best = Math.max(best, 78);
        continue;
      }
      if (q.length >= 2 && isSubsequence(q, cand)) {
        best = Math.max(best, 64);
      }

      const targets = [cand, ...tokens];
      for (const t of targets) {
        const prefixTarget = t.length > q.length + 1 ? t.slice(0, q.length + 1) : t;
        for (const variant of [t, prefixTarget]) {
          const maxLen = Math.max(q.length, variant.length);
          if (maxLen === 0) continue;
          const dist = levenshteinDistance(q, variant);
          const sim = 1 - dist / maxLen;
          if (sim >= 0.4) {
            best = Math.max(best, Math.round(sim * 72));
          }
        }
      }
    }
    return best;
  }

  function searchRecordsWithClosestFallback(items, criteriaList) {
    const active = criteriaList
      .map((c) => ({ query: String(c.query || "").trim(), fieldsFn: c.fieldsFn }))
      .filter((c) => c.query.length > 0);
    if (active.length === 0) {
      return { items, isFuzzy: false };
    }

    const scored = items.map((item) => {
      const scores = active.map((c) => scoreFieldMatch(c.query, c.fieldsFn(item)));
      const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
      const minScore = Math.min(...scores);
      const maxScore = Math.max(...scores);
      return { item, scores, avg, minScore, maxScore };
    });

    const directMatches = scored
      .filter((entry) => entry.scores.every((s) => s >= 75))
      .sort((a, b) => b.avg - a.avg || b.minScore - a.minScore);
    if (directMatches.length > 0) {
      return { items: directMatches.map((e) => e.item), isFuzzy: false };
    }

    const fuzzyPool = scored
      .filter((entry) => entry.maxScore >= 32 && entry.avg >= 28)
      .sort((a, b) => b.avg - a.avg || b.minScore - a.minScore || b.maxScore - a.maxScore);
    if (fuzzyPool.length === 0) {
      return { items: [], isFuzzy: true };
    }

    const topAvg = fuzzyPool[0].avg;
    const cutoff = Math.max(28, topAvg * 0.65);
    return {
      items: fuzzyPool.filter((entry) => entry.avg >= cutoff).map((e) => e.item),
      isFuzzy: true
    };
  }

  function renderAdminDashboard() {
    const d = state.adminData;
    if (!d) return;

    applyAdminRoleVisibility();

    // Populate Faculty dropdown in Create Session
    admClsFaculty.innerHTML = `<option value="">-- Select Assigned Faculty --</option>` +
      d.faculties.map((f) => `<option value="${esc(f.id)}">${esc(f.name)} (${esc(f.department)} · ${esc(f.username)})</option>`).join("");

    // Sessions list
    admClassesList.innerHTML = d.classes.length ? d.classes.map((c) => `
      <article class="admin-card-item">
        <div class="admin-card-top">
          <div>
            <strong>${esc(c.name)}</strong>
            <div class="admin-card-meta">
              <span>Room: <strong class="mono">${esc(c.roomCode)}</strong></span>
              <span>Faculty: ${esc(c.facultyName || "Unassigned")}</span>
            </div>
          </div>
          <div class="fac-actions">
            <button type="button" class="btn btn-soft btn-sm" data-adm-qr="${esc(c.roomCode)}">QR</button>
            <button type="button" class="btn btn-soft btn-sm" data-adm-del-cls="${esc(c.roomCode)}">Delete</button>
          </div>
        </div>
        <div class="admin-card-meta">
          <span>${c.connectedCount} online</span>
          <span>· ${c.studentCount} students listed</span>
          ${c.totalReviews ? `<span>· <strong>${Number(c.avgRating).toFixed(1)} ★</strong> (${c.totalReviews} reviews)</span>` : ""}
        </div>
      </article>
    `).join("") : `<div class="empty-box">No sessions created yet. Use the form to create a session.</div>`;

    const departments = Array.isArray(d.departments) ? d.departments : [];
    const sections = Array.isArray(d.sections) ? d.sections : [];

    // Populate Department dropdown on Add Faculty form
    if (admFacDeptSelect) {
      const prevVal = admFacDeptSelect.value;
      admFacDeptSelect.innerHTML = `<option value="">-- Select Created Department (or type below) --</option>` +
        departments.map((dep) => `<option value="${esc(dep.id)}">${esc(dep.name)}${dep.code ? ` (${esc(dep.code)})` : ""}</option>`).join("");
      if (prevVal && departments.some((dep) => dep.id === prevVal)) {
        admFacDeptSelect.value = prevVal;
      }
    }

    // Faculty Info -> Departments filter + Faculty CRUD
    if (state.selectedFacDeptId && !departments.some((dep) => dep.id === state.selectedFacDeptId)) {
      state.selectedFacDeptId = "";
      state.facultyFilterMode = "all";
      state.studentSearchQuery = "";
      state.studentSearchDept = "";
      state.studentSearchYear = "";
      state.studentSearchSemester = "";
      state.studentSearchSec = "";
      state.facultySearchQuery = "";
      state.facultySearchDept = "";
      state.facultySearchYear = "";
      state.facultySearchSemester = "";
      if (admStuSearch) admStuSearch.value = "";
      if (admStuSearchDept) admStuSearchDept.value = "";
      if (admStuSearchYear) admStuSearchYear.value = "";
      if (admStuSearchSemester) admStuSearchSemester.value = "";
      if (admStuSearchSec) admStuSearchSec.value = "";
      if (admFacSearch) admFacSearch.value = "";
      if (admFacSearchDept) admFacSearchDept.value = "";
      if (admFacSearchYear) admFacSearchYear.value = "";
      if (admFacSearchSemester) admFacSearchSemester.value = "";
    }
    const selectedFacDept = departments.find((dep) => dep.id === state.selectedFacDeptId) || null;
    if (admFacDepartmentsCount) admFacDepartmentsCount.textContent = String(departments.length);
    if (admFacDepartmentsList) {
      admFacDepartmentsList.innerHTML = departments.length ? departments.map((dep) => {
        const isSel = dep.id === state.selectedFacDeptId;
        return `
          <article class="admin-card-item" style="${isSel ? "border-color: var(--lav); background: rgba(167,139,250,0.07);" : ""}">
            <div class="admin-card-top">
              <div>
                <strong>${esc(dep.name)}</strong>${dep.code ? ` · <span class="mono">${esc(dep.code)}</span>` : ""}
                <div class="admin-card-meta">
                  <span>${dep.facultyCount || 0} faculties</span>
                  <span>· ${dep.studentCount || 0} students</span>
                </div>
              </div>
              <div class="fac-actions">
                <button type="button" class="btn btn-sm ${isSel ? "btn-lav" : "btn-soft"}" data-adm-fac-select-dept="${esc(dep.id)}">${isSel ? "Selected" : "Filter Faculty"}</button>
                <button type="button" class="btn btn-soft btn-sm" data-adm-fac-dept-edit-toggle="${esc(dep.id)}">Edit</button>
                <button type="button" class="btn btn-soft btn-sm" data-adm-fac-del-dept="${esc(dep.id)}">Delete</button>
              </div>
            </div>
            <div class="hidden" id="adm-fac-dept-edit-wrap-${esc(dep.id)}" style="margin-top:10px; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
              <input type="text" minlength="2" maxlength="60" value="${esc(dep.name)}" id="adm-fac-dept-edit-name-${esc(dep.id)}" placeholder="Department Name" style="flex:1; min-width:160px;" />
              <input type="text" maxlength="16" value="${esc(dep.code || "")}" id="adm-fac-dept-edit-code-${esc(dep.id)}" class="mono" placeholder="Code" style="width:96px;" />
              <button type="button" class="btn btn-mint btn-sm" data-adm-fac-dept-edit-save="${esc(dep.id)}">Save</button>
            </div>
          </article>
        `;
      }).join("") : `<div class="empty-box">No departments created yet. Add one above or type a department name below.</div>`;

      admFacDepartmentsList.querySelectorAll("[data-adm-fac-select-dept]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.selectedFacDeptId = btn.dataset.admFacSelectDept;
          state.facultyFilterMode = "dept";
          renderAdminDashboard();
        });
      });

      admFacDepartmentsList.querySelectorAll("[data-adm-fac-dept-edit-toggle]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const wrap = document.getElementById(`adm-fac-dept-edit-wrap-${btn.dataset.admFacDeptEditToggle}`);
          if (wrap) wrap.classList.toggle("hidden");
        });
      });

      admFacDepartmentsList.querySelectorAll("[data-adm-fac-dept-edit-save]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.admFacDeptEditSave;
          const name = document.getElementById(`adm-fac-dept-edit-name-${id}`)?.value.trim() || "";
          const code = document.getElementById(`adm-fac-dept-edit-code-${id}`)?.value.trim() || "";
          try {
            const res = await apiRequest(`/api/admin/departments/${encodeURIComponent(id)}`, "PUT", { name, code });
            state.adminData = res.dashboard;
            renderAdminDashboard();
            showToast("Department updated");
          } catch (err) {
            showToast(err.message);
          }
        });
      });

      admFacDepartmentsList.querySelectorAll("[data-adm-fac-del-dept]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await apiRequest(`/api/admin/departments/${encodeURIComponent(btn.dataset.admFacDelDept)}`, "DELETE");
            state.adminData = res.dashboard;
            renderAdminDashboard();
            showToast("Department deleted");
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }

    const showFacDeptOnly = Boolean(selectedFacDept && state.facultyFilterMode === "dept");
    if (btnAdmFacFilterDept) {
      btnAdmFacFilterDept.classList.toggle("hidden", !selectedFacDept);
      btnAdmFacFilterDept.classList.toggle("active", showFacDeptOnly);
      if (selectedFacDept) btnAdmFacFilterDept.textContent = `Dept: ${selectedFacDept.name}`;
    }
    if (btnAdmFacFilterAll) {
      btnAdmFacFilterAll.classList.toggle("active", !showFacDeptOnly);
    }
    if (admFacInfoTitle) {
      admFacInfoTitle.textContent = showFacDeptOnly ? `${selectedFacDept.name} · Faculty Info` : "Faculty Info";
    }
    if (admFacInfoSub) {
      admFacInfoSub.textContent = selectedFacDept
        ? `Creating faculty will assign them to ${selectedFacDept.name}. Manage faculty details below.`
        : "Select a Department above to filter by department, or manage all faculties below.";
    }
    if (admInfoFacultyForm) {
      const formHeading = admInfoFacultyForm.querySelector("strong");
      if (formHeading) {
        formHeading.textContent = selectedFacDept ? `Create Faculty in ${selectedFacDept.name}` : "Create Faculty";
      }
    }

    const syncFilterField = (el, val) => {
      if (el && document.activeElement !== el && el.value !== (val || "")) {
        el.value = val || "";
      }
    };
    syncFilterField(admFacSearchDept, state.facultySearchDept);
    syncFilterField(admFacSearchYear, state.facultySearchYear);
    syncFilterField(admFacSearchSemester, state.facultySearchSemester);
    syncFilterField(admFacSearch, state.facultySearchQuery);
    const facDeptTerm = (state.facultySearchDept || "").trim();
    const facYearTerm = (state.facultySearchYear || "").trim();
    const facSemTerm = (state.facultySearchSemester || "").trim();
    const facNameTerm = (state.facultySearchQuery || "").trim();
    const hasFacSearch = Boolean(facDeptTerm || facYearTerm || facSemTerm || facNameTerm);
    if (btnAdmFacSearchClear) btnAdmFacSearchClear.classList.toggle("hidden", !hasFacSearch);

    const baseFaculties = showFacDeptOnly
      ? d.faculties.filter((f) => f.departmentId === selectedFacDept.id || (!f.departmentId && f.department && f.department.toLowerCase() === selectedFacDept.name.toLowerCase()))
      : d.faculties;
    const facSearchOutcome = searchRecordsWithClosestFallback(baseFaculties, [
      { query: facDeptTerm, fieldsFn: (f) => [f.departmentName, f.department] },
      { query: facYearTerm, fieldsFn: (f) => [f.year] },
      { query: facSemTerm, fieldsFn: (f) => [f.semester] },
      { query: facNameTerm, fieldsFn: (f) => [f.name, f.username, f.createdBy] }
    ]);
    const displayedFaculties = facSearchOutcome.items;
    if (admFacSearchSummary) {
      admFacSearchSummary.classList.toggle("hidden", !(hasFacSearch && facSearchOutcome.isFuzzy));
      if (hasFacSearch && facSearchOutcome.isFuzzy) {
        admFacSearchSummary.innerHTML = displayedFaculties.length
          ? `<span class="review-summary-chip">Closest match (${displayedFaculties.length}) shown for spelling/partial query</span>`
          : `<span class="review-summary-chip">No close faculty match found</span>`;
      } else {
        admFacSearchSummary.innerHTML = "";
      }
    }

    const buildFacDeptOpts = (curDeptId) => `<option value="">-- Custom / No Created Dept --</option>` +
      departments.map((dep) => `<option value="${esc(dep.id)}"${dep.id === curDeptId ? " selected" : ""}>${esc(dep.name)}</option>`).join("");

    // Faculties list
    if (admFacultiesCount) admFacultiesCount.textContent = String(displayedFaculties.length);
    admFacultiesList.innerHTML = displayedFaculties.length ? displayedFaculties.map((f) => `
      <article class="admin-card-item">
        <div class="admin-card-top">
          <div>
            <strong>${esc(f.name)}</strong>
            <div class="admin-card-meta">
              <span>Dept: <strong>${esc(f.departmentName || f.department)}</strong></span>
              ${f.year ? `<span>· Year: <strong>${esc(f.year)}</strong></span>` : ""}
              ${f.semester ? `<span>· <strong>${esc(f.semester)}</strong></span>` : ""}
              <span>· ${esc(f.username)}</span>
              ${f.createdAt ? `<span>· Created ${esc(formatDateTime(f.createdAt))}</span>` : ""}
            </div>
          </div>
          <div class="fac-actions">
            <button type="button" class="btn btn-soft btn-sm" data-adm-fac-edit-toggle="${esc(f.id)}">Update</button>
            <button type="button" class="btn btn-soft btn-sm" data-adm-del-fac="${f.id}">Remove</button>
          </div>
        </div>
        <form autocomplete="off" data-no-submit="1" class="hidden" id="adm-fac-edit-wrap-${esc(f.id)}" style="margin-top:10px; padding-top:10px; border-top:1px dashed rgba(15,23,42,0.12); display:flex; flex-direction:column; gap:8px;">
          <div class="two-fields">
            <label class="field">
              <span>Faculty Name</span>
              <input type="text" minlength="2" maxlength="60" value="${esc(f.name)}" id="adm-fac-edit-name-${esc(f.id)}" autocomplete="off" />
            </label>
            <label class="field">
              <span>Username or Email</span>
              <input type="text" minlength="3" maxlength="64" value="${esc(f.username)}" id="adm-fac-edit-user-${esc(f.id)}" autocomplete="off" />
            </label>
          </div>
          <div class="two-fields">
            <label class="field">
              <span>Department (Created)</span>
              <select id="adm-fac-edit-dept-id-${esc(f.id)}">${buildFacDeptOpts(f.departmentId)}</select>
            </label>
            <label class="field">
              <span>Custom Department Name</span>
              <input type="text" maxlength="50" value="${esc(f.department || "")}" id="adm-fac-edit-dept-text-${esc(f.id)}" placeholder="Used if no created dept selected" autocomplete="off" />
            </label>
          </div>
          <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap:8px;">
            <label class="field">
              <span>Year (optional)</span>
              <input type="text" maxlength="30" list="spot-year-options" value="${esc(f.year || "")}" id="adm-fac-edit-year-${esc(f.id)}" placeholder="e.g. 2nd Year" autocomplete="off" />
            </label>
            <label class="field">
              <span>Semester (1 or 2)</span>
              <input type="text" maxlength="20" list="spot-semester-options" value="${esc(f.semester || "")}" id="adm-fac-edit-semester-${esc(f.id)}" placeholder="e.g. 1 or 2" autocomplete="off" />
            </label>
            <label class="field">
              <span>New password (optional)</span>
              <input type="password" minlength="8" maxlength="128" placeholder="Leave blank to keep" id="adm-fac-edit-pass-${esc(f.id)}" autocomplete="new-password" />
            </label>
          </div>
          <div style="display:flex; justify-content:flex-end;">
            <button type="button" class="btn btn-mint btn-sm" data-adm-fac-edit-save="${esc(f.id)}">Save Changes</button>
          </div>
        </form>
      </article>
    `).join("") : `<div class="empty-box">${hasFacSearch ? "No matching faculty found." : (showFacDeptOnly ? `No faculty in ${esc(selectedFacDept.name)} yet.` : "No faculty added yet.")}</div>`;

    // Departments -> Sections -> Students CRUD Hierarchy
    if (state.selectedDeptId && !departments.some((dep) => dep.id === state.selectedDeptId)) {
      state.selectedDeptId = "";
      state.selectedSectionId = "";
      state.studentFilterMode = "all";
      state.selectedFacDeptId = "";
      state.facultyFilterMode = "all";
      state.studentSearchQuery = "";
      state.studentSearchDept = "";
      state.studentSearchYear = "";
      state.studentSearchSemester = "";
      state.studentSearchSec = "";
      state.facultySearchQuery = "";
      state.facultySearchDept = "";
      state.facultySearchYear = "";
      state.facultySearchSemester = "";
      if (admStuSearch) admStuSearch.value = "";
      if (admStuSearchDept) admStuSearchDept.value = "";
      if (admStuSearchYear) admStuSearchYear.value = "";
      if (admStuSearchSemester) admStuSearchSemester.value = "";
      if (admStuSearchSec) admStuSearchSec.value = "";
      if (admFacSearch) admFacSearch.value = "";
      if (admFacSearchDept) admFacSearchDept.value = "";
      if (admFacSearchYear) admFacSearchYear.value = "";
      if (admFacSearchSemester) admFacSearchSemester.value = "";
    }
    const selectedDept = departments.find((dep) => dep.id === state.selectedDeptId) || null;
    if (state.selectedSectionId && !sections.some((sec) => sec.id === state.selectedSectionId && sec.departmentId === state.selectedDeptId)) {
      state.selectedSectionId = "";
      state.studentFilterMode = "all";
    }
    const selectedSec = sections.find((sec) => sec.id === state.selectedSectionId) || null;

    syncFilterField(admStuSearchDept, state.studentSearchDept);
    syncFilterField(admStuSearchYear, state.studentSearchYear);
    syncFilterField(admStuSearchSemester, state.studentSearchSemester);
    syncFilterField(admStuSearchSec, state.studentSearchSec);
    syncFilterField(admStuSearch, state.studentSearchQuery);
    const stuDeptTerm = (state.studentSearchDept || "").trim();
    const stuYearTerm = (state.studentSearchYear || "").trim();
    const stuSemTerm = (state.studentSearchSemester || "").trim();
    const stuSecTerm = (state.studentSearchSec || "").trim();
    const stuNameTerm = (state.studentSearchQuery || "").trim();
    const hasStuSearch = Boolean(stuDeptTerm || stuYearTerm || stuSemTerm || stuSecTerm || stuNameTerm);
    if (btnAdmStuSearchClear) btnAdmStuSearchClear.classList.toggle("hidden", !hasStuSearch);

    const deptSearchOutcome = searchRecordsWithClosestFallback(departments, [
      { query: stuDeptTerm, fieldsFn: (dep) => [dep.name, dep.code] }
    ]);
    const displayedDepartments = deptSearchOutcome.items;

    if (admDepartmentsCount) admDepartmentsCount.textContent = String(displayedDepartments.length);
    if (admDepartmentsList) {
      admDepartmentsList.innerHTML = displayedDepartments.length ? displayedDepartments.map((dep) => {
        const isSel = dep.id === state.selectedDeptId;
        return `
          <article class="admin-card-item" style="${isSel ? "border-color: var(--sky); background: rgba(56,189,248,0.06);" : ""}">
            <div class="admin-card-top">
              <div>
                <strong>${esc(dep.name)}</strong>${dep.code ? ` · <span class="mono">${esc(dep.code)}</span>` : ""}
                <div class="admin-card-meta">
                  <span>${dep.sectionCount || 0} sections</span>
                  <span>· ${dep.studentCount || 0} students</span>
                </div>
              </div>
              <div class="fac-actions">
                <button type="button" class="btn btn-sm ${isSel ? "btn-doubt" : "btn-soft"}" data-adm-select-dept="${esc(dep.id)}">${isSel ? "Selected" : "Open"}</button>
                <button type="button" class="btn btn-soft btn-sm" data-adm-dept-edit-toggle="${esc(dep.id)}">Edit</button>
                <button type="button" class="btn btn-soft btn-sm" data-adm-del-dept="${esc(dep.id)}">Delete</button>
              </div>
            </div>
            <div class="hidden" id="adm-dept-edit-wrap-${esc(dep.id)}" style="margin-top:10px; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
              <input type="text" minlength="2" maxlength="60" value="${esc(dep.name)}" id="adm-dept-edit-name-${esc(dep.id)}" placeholder="Department Name" style="flex:1; min-width:160px;" />
              <input type="text" maxlength="16" value="${esc(dep.code || "")}" id="adm-dept-edit-code-${esc(dep.id)}" class="mono" placeholder="Code" style="width:96px;" />
              <button type="button" class="btn btn-mint btn-sm" data-adm-dept-edit-save="${esc(dep.id)}">Save</button>
            </div>
          </article>
        `;
      }).join("") : `<div class="empty-box">${stuDeptTerm ? "No matching department found." : "No departments added yet. Enter a Department name above to add one."}</div>`;

      admDepartmentsList.querySelectorAll("[data-adm-select-dept]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.selectedDeptId = btn.dataset.admSelectDept;
          state.selectedSectionId = "";
          state.studentFilterMode = "all";
          renderAdminDashboard();
        });
      });

      admDepartmentsList.querySelectorAll("[data-adm-dept-edit-toggle]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const wrap = document.getElementById(`adm-dept-edit-wrap-${btn.dataset.admDeptEditToggle}`);
          if (wrap) wrap.classList.toggle("hidden");
        });
      });

      admDepartmentsList.querySelectorAll("[data-adm-dept-edit-save]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.admDeptEditSave;
          const name = document.getElementById(`adm-dept-edit-name-${id}`)?.value.trim() || "";
          const code = document.getElementById(`adm-dept-edit-code-${id}`)?.value.trim() || "";
          try {
            const res = await apiRequest(`/api/admin/departments/${encodeURIComponent(id)}`, "PUT", { name, code });
            state.adminData = res.dashboard;
            renderAdminDashboard();
            showToast("Department updated");
          } catch (err) {
            showToast(err.message);
          }
        });
      });

      admDepartmentsList.querySelectorAll("[data-adm-del-dept]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await apiRequest(`/api/admin/departments/${encodeURIComponent(btn.dataset.admDelDept)}`, "DELETE");
            state.adminData = res.dashboard;
            renderAdminDashboard();
            showToast("Department deleted");
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }

    const hasSecOrDeptQuery = Boolean(stuSecTerm || stuDeptTerm || stuYearTerm || stuSemTerm);
    const baseSections = selectedDept
      ? sections.filter((sec) => sec.departmentId === selectedDept.id)
      : (hasSecOrDeptQuery ? sections : []);
    const secSearchOutcome = searchRecordsWithClosestFallback(baseSections, [
      ...(selectedDept ? [] : [{ query: stuDeptTerm, fieldsFn: (sec) => [sec.departmentName] }]),
      { query: stuYearTerm, fieldsFn: (sec) => [sec.year] },
      { query: stuSemTerm, fieldsFn: (sec) => [sec.semester] },
      { query: stuSecTerm, fieldsFn: (sec) => [sec.name] }
    ]);
    const deptSections = secSearchOutcome.items;

    if (admSectionsTitle) {
      admSectionsTitle.textContent = selectedDept
        ? `Sections · ${selectedDept.name}`
        : (hasSecOrDeptQuery ? "Matching Sections" : "Sections");
    }
    if (admSectionsCount) admSectionsCount.textContent = String(deptSections.length);
    if (admSectionsHint) admSectionsHint.classList.toggle("hidden", Boolean(selectedDept));
    if (admSectionForm) admSectionForm.classList.toggle("hidden", !selectedDept);
    if (admSectionsList) {
      if (!selectedDept && !hasSecOrDeptQuery) {
        admSectionsList.innerHTML = `<div class="empty-box">Select a department on the left or search Department / Section above.</div>`;
      } else if (deptSections.length === 0) {
        admSectionsList.innerHTML = `<div class="empty-box">${selectedDept ? `No sections in ${esc(selectedDept.name)} matching filter.` : "No matching sections found."}</div>`;
      } else {
        admSectionsList.innerHTML = deptSections.map((sec) => {
          const isSel = sec.id === state.selectedSectionId;
          return `
            <article class="admin-card-item" style="${isSel ? "border-color: var(--lav); background: rgba(167,139,250,0.07);" : ""}">
              <div class="admin-card-top">
                <div>
                  <strong>${esc(sec.name)}</strong>${sec.year ? ` · <span class="muted">${esc(sec.year)}</span>` : ""}${sec.semester ? ` · <span class="muted">${esc(sec.semester)}</span>` : ""}${!selectedDept && sec.departmentName ? ` · <span class="muted">${esc(sec.departmentName)}</span>` : ""}
                  <div class="admin-card-meta">
                    <span>${sec.studentCount || 0} students</span>
                  </div>
                </div>
                <div class="fac-actions">
                  <button type="button" class="btn btn-sm ${isSel ? "btn-lav" : "btn-soft"}" data-adm-select-sec="${esc(sec.id)}" data-adm-select-sec-dept="${esc(sec.departmentId)}">${isSel ? "Selected" : "Manage Students"}</button>
                  <button type="button" class="btn btn-soft btn-sm" data-adm-sec-edit-toggle="${esc(sec.id)}">Edit</button>
                  <button type="button" class="btn btn-soft btn-sm" data-adm-del-sec="${esc(sec.id)}">Delete</button>
                </div>
              </div>
              <div class="hidden" id="adm-sec-edit-wrap-${esc(sec.id)}" style="margin-top:10px; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                <input type="text" minlength="1" maxlength="40" value="${esc(sec.name)}" id="adm-sec-edit-name-${esc(sec.id)}" placeholder="Section Name" style="flex:1; min-width:130px;" />
                <input type="text" maxlength="30" list="spot-year-options" value="${esc(sec.year || "")}" id="adm-sec-edit-year-${esc(sec.id)}" placeholder="Year (e.g. 2nd Year)" style="width:125px;" />
                <input type="text" maxlength="20" list="spot-semester-options" value="${esc(sec.semester || "")}" id="adm-sec-edit-semester-${esc(sec.id)}" placeholder="Sem (1 or 2)" style="width:120px;" />
                <button type="button" class="btn btn-mint btn-sm" data-adm-sec-edit-save="${esc(sec.id)}">Save</button>
              </div>
            </article>
          `;
        }).join("");

        admSectionsList.querySelectorAll("[data-adm-select-sec]").forEach((btn) => {
          btn.addEventListener("click", () => {
            if (btn.dataset.admSelectSecDept) {
              state.selectedDeptId = btn.dataset.admSelectSecDept;
            }
            state.selectedSectionId = btn.dataset.admSelectSec;
            state.studentFilterMode = "section";
            renderAdminDashboard();
          });
        });

        admSectionsList.querySelectorAll("[data-adm-sec-edit-toggle]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const wrap = document.getElementById(`adm-sec-edit-wrap-${btn.dataset.admSecEditToggle}`);
            if (wrap) wrap.classList.toggle("hidden");
          });
        });

        admSectionsList.querySelectorAll("[data-adm-sec-edit-save]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.admSecEditSave;
            const name = document.getElementById(`adm-sec-edit-name-${id}`)?.value.trim() || "";
            const year = document.getElementById(`adm-sec-edit-year-${id}`)?.value.trim() || "";
            const semester = document.getElementById(`adm-sec-edit-semester-${id}`)?.value.trim() || "";
            try {
              const res = await apiRequest(`/api/admin/sections/${encodeURIComponent(id)}`, "PUT", { name, year, semester });
              state.adminData = res.dashboard;
              renderAdminDashboard();
              showToast("Section updated (semester synced to section students)");
            } catch (err) {
              showToast(err.message);
            }
          });
        });

        admSectionsList.querySelectorAll("[data-adm-del-sec]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            try {
              const res = await apiRequest(`/api/admin/sections/${encodeURIComponent(btn.dataset.admDelSec)}`, "DELETE");
              state.adminData = res.dashboard;
              renderAdminDashboard();
              showToast("Section deleted");
            } catch (err) {
              showToast(err.message);
            }
          });
        });
      }
    }

    const showSectionOnly = Boolean(selectedSec && state.studentFilterMode === "section");
    if (btnAdmStuFilterSection) {
      btnAdmStuFilterSection.classList.toggle("hidden", !selectedSec);
      btnAdmStuFilterSection.classList.toggle("active", showSectionOnly);
      if (selectedSec) btnAdmStuFilterSection.textContent = `Section: ${selectedSec.name}`;
    }
    if (btnAdmStuFilterAll) {
      btnAdmStuFilterAll.classList.toggle("active", !showSectionOnly);
    }
    if (admSecStudentsTitle) {
      admSecStudentsTitle.textContent = showSectionOnly
        ? `${selectedDept.name} · ${selectedSec.name} Students`
        : "All Students Info";
    }
    if (admSecStudentsSub) {
      admSecStudentsSub.textContent = selectedSec
        ? `Creating students will assign them to ${selectedDept.name} · ${selectedSec.name}. You can create, read, update, and delete student details below.`
        : "Select a Department and Section above to organize students by section, or manage all students directly below.";
    }
    if (admSecStudentForm) {
      const formTitle = admSecStudentForm.querySelector("strong");
      if (formTitle) {
        formTitle.textContent = selectedSec
          ? `Create Student in ${selectedDept.name} · ${selectedSec.name}`
          : "Create Student Account";
      }
    }
    if (admSecSemesterForm) {
      admSecSemesterForm.classList.toggle("hidden", !selectedSec);
      if (selectedSec) {
        if (admSecSemesterLabel) {
          admSecSemesterLabel.textContent = `${selectedDept ? `${selectedDept.name} · ` : ""}${selectedSec.name} Semester (1 or 2 — changing updates all students in this section)`;
        }
        if (admSecActiveSemester && document.activeElement !== admSecActiveSemester) {
          admSecActiveSemester.value = selectedSec.semester || "";
        }
      }
    }
    if (admSecStuSemester) {
      admSecStuSemester.placeholder = selectedSec?.semester ? `Default: ${selectedSec.semester}` : "e.g. 1 or 2";
    }

    const baseStudents = showSectionOnly
      ? d.students.filter((s) => s.sectionId === selectedSec.id)
      : d.students;
    const stuSearchOutcome = searchRecordsWithClosestFallback(baseStudents, [
      { query: stuDeptTerm, fieldsFn: (s) => [s.departmentName] },
      { query: stuYearTerm, fieldsFn: (s) => [s.year] },
      { query: stuSemTerm, fieldsFn: (s) => [s.semester] },
      { query: stuSecTerm, fieldsFn: (s) => [s.sectionName] },
      { query: stuNameTerm, fieldsFn: (s) => [s.name, s.rollNo, s.username, s.roomCode, s.createdBy] }
    ]);
    const displayedStudents = stuSearchOutcome.items;

    // Students Info section (created by Admin or Self-registered)
    if (admStudentsSummary) {
      const totalStu = displayedStudents.length;
      const byAdminCount = displayedStudents.filter((s) => (s.createdByRole || "Admin") === "Admin").length;
      const selfCount = displayedStudents.filter((s) => s.createdByRole === "Self-registered").length;
      admStudentsSummary.innerHTML = `
        <span class="review-summary-chip">Showing: ${esc(Number(totalStu) || 0)}</span>
        <span class="review-summary-chip">By Admin: ${esc(Number(byAdminCount) || 0)}</span>
        ${selfCount ? `<span class="review-summary-chip">Self-registered: ${esc(Number(selfCount) || 0)}</span>` : ""}
        ${hasStuSearch && stuSearchOutcome.isFuzzy ? `<span class="review-summary-chip">${displayedStudents.length ? "Closest match shown for spelling/partial query" : "No close match found"}</span>` : ""}
      `;
    }

    const buildDeptOptions = (curDeptId) => `<option value="">-- No Department --</option>` +
      departments.map((dep) => `<option value="${esc(dep.id)}"${dep.id === curDeptId ? " selected" : ""}>${esc(dep.name)}</option>`).join("");

    const buildSecOptions = (curDeptId, curSecId) => `<option value="">-- No Section --</option>` +
      sections.filter((sec) => !curDeptId || sec.departmentId === curDeptId)
        .map((sec) => {
          const extra = [sec.year, sec.semester].filter(Boolean).join(", ");
          return `<option value="${esc(sec.id)}"${sec.id === curSecId ? " selected" : ""}>${esc(extra ? `${sec.name} (${extra})` : sec.name)}</option>`;
        }).join("");

    admStudentsList.innerHTML = displayedStudents.length ? displayedStudents.map((s) => {
      const creatorRole = s.createdByRole || "Admin";
      const creatorLabel = creatorRole === "Self-registered"
        ? "Self-registered"
        : `${creatorRole} · ${s.createdBy || creatorRole}`;
      return `
        <article class="admin-card-item">
          <div class="admin-card-top">
            <div>
              <strong class="mono">${esc(s.rollNo)}</strong> · ${esc(s.name)}
              <div class="admin-card-meta">
                <span>Username: <strong>${esc(s.username || "")}</strong></span>
                ${s.departmentName ? `<span>· Dept: <strong>${esc(s.departmentName)}</strong></span>` : ""}
                ${s.year ? `<span>· Year: <strong>${esc(s.year)}</strong></span>` : ""}
                ${s.semester ? `<span>· <strong>${esc(s.semester)}</strong></span>` : ""}
                ${s.sectionName ? `<span>· Sec: <strong>${esc(s.sectionName)}</strong></span>` : ""}
                ${s.roomCode ? `<span>· Room: <strong class="mono">${esc(s.roomCode)}</strong></span>` : ""}
              </div>
              <div class="admin-card-meta">
                <span>Created by: <strong>${esc(creatorLabel)}</strong></span>
                <span>· At: ${esc(formatDateTime(s.createdAt))}</span>
              </div>
            </div>
            <div class="fac-actions">
              <span class="thanks-tag">${esc(creatorRole)}</span>
              <button type="button" class="btn btn-soft btn-sm" data-adm-stu-edit-toggle="${esc(s.id)}">Update</button>
              <button type="button" class="btn btn-soft btn-sm" data-adm-stu-reset-toggle="${esc(s.id)}">Change Password</button>
              <button type="button" class="btn btn-soft btn-sm" data-adm-mail-stu="${esc(s.id)}">✉ Mail</button>
              <button type="button" class="btn btn-soft btn-sm" data-adm-del-stu="${esc(s.id)}">Delete</button>
            </div>
          </div>
          <form autocomplete="off" data-no-submit="1" class="hidden" id="adm-stu-edit-wrap-${esc(s.id)}" style="margin-top:10px; padding-top:10px; border-top:1px dashed rgba(15,23,42,0.12); display:flex; flex-direction:column; gap:8px;">
            <div class="two-fields">
              <label class="field">
                <span>Student Name</span>
                <input type="text" minlength="2" maxlength="60" value="${esc(s.name)}" id="adm-stu-edit-name-${esc(s.id)}" autocomplete="off" />
              </label>
              <label class="field">
                <span>Username or Email</span>
                <input type="text" minlength="3" maxlength="64" value="${esc(s.username || "")}" id="adm-stu-edit-user-${esc(s.id)}" autocomplete="off" />
              </label>
            </div>
            <div class="two-fields">
              <label class="field">
                <span>Roll Number</span>
                <input type="text" class="mono" minlength="2" maxlength="20" value="${esc(s.rollNo)}" id="adm-stu-edit-roll-${esc(s.id)}" autocomplete="off" />
              </label>
              <label class="field">
                <span>New Password (leave blank to keep)</span>
                <input type="password" minlength="8" maxlength="128" placeholder="Optional new password" id="adm-stu-edit-pass-${esc(s.id)}" autocomplete="new-password" />
              </label>
            </div>
            <div class="two-fields">
              <label class="field">
                <span>Department</span>
                <select id="adm-stu-edit-dept-${esc(s.id)}" data-adm-stu-edit-dept-sel="${esc(s.id)}">${buildDeptOptions(s.departmentId)}</select>
              </label>
              <label class="field">
                <span>Section</span>
                <select id="adm-stu-edit-sec-${esc(s.id)}">${buildSecOptions(s.departmentId, s.sectionId)}</select>
              </label>
            </div>
            <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap:8px;">
              <label class="field">
                <span>Year</span>
                <input type="text" maxlength="30" list="spot-year-options" value="${esc(s.year || "")}" id="adm-stu-edit-year-${esc(s.id)}" placeholder="e.g. 2nd Year" autocomplete="off" />
              </label>
              <label class="field">
                <span>Semester (1 or 2)</span>
                <input type="text" maxlength="20" list="spot-semester-options" value="${esc(s.semester || "")}" id="adm-stu-edit-semester-${esc(s.id)}" placeholder="e.g. 1 or 2" autocomplete="off" />
              </label>
              <label class="field">
                <span>Room Code (optional)</span>
                <input type="text" class="mono" maxlength="6" value="${esc(s.roomCode || "")}" id="adm-stu-edit-room-${esc(s.id)}" placeholder="Room Code (optional)" autocomplete="off" />
              </label>
            </div>
            <div style="display:flex; justify-content:flex-end;">
              <button type="button" class="btn btn-mint btn-sm" data-adm-stu-edit-save="${esc(s.id)}">Save Changes</button>
            </div>
          </form>
          <form autocomplete="off" data-no-submit="1" class="hidden" id="adm-stu-reset-wrap-${esc(s.id)}" style="margin-top:10px; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            <input type="password" minlength="8" maxlength="128" placeholder="New password (8+ chars, letter + number)" id="adm-stu-reset-input-${esc(s.id)}" autocomplete="new-password" style="flex:1; min-width:200px;" />
            <button type="button" class="btn btn-mint btn-sm" data-adm-stu-reset-save="${esc(s.id)}">Save Password</button>
          </form>
        </article>
      `;
    }).join("") : `<div class="empty-box">${hasStuSearch ? "No matching student found." : (showSectionOnly ? `No students in ${esc(selectedSec.name)} yet.` : "No students registered yet.")}</div>`;

    // Password reset notifications & requests
    const resetReqs = Array.isArray(d.passwordResetRequests) ? d.passwordResetRequests : [];
    if (admResetBadge) {
      admResetBadge.textContent = String(resetReqs.length);
      admResetBadge.classList.toggle("hidden", resetReqs.length === 0);
    }
    if (admResetBanner) {
      if (resetReqs.length > 0) {
        const latest = resetReqs[0];
        admResetBanner.classList.remove("hidden");
        if (admResetBannerTitle) {
          admResetBannerTitle.textContent = `${resetReqs.length} student password reset request${resetReqs.length > 1 ? "s" : ""}`;
        }
        if (admResetBannerSub) {
          admResetBannerSub.textContent = `Roll ${latest.rollNo} (${latest.username})${latest.note ? ` · "${latest.note}"` : ""}`;
        }
      } else {
        admResetBanner.classList.add("hidden");
      }
    }
    if (admResetRequestsCard && admResetRequestsList) {
      if (admResetCount) admResetCount.textContent = String(resetReqs.length);
      admResetRequestsCard.classList.toggle("hidden", resetReqs.length === 0);
      admResetRequestsList.innerHTML = resetReqs.map((r) => `
        <article class="admin-card-item">
          <div class="admin-card-top">
            <div>
              <strong class="mono">${esc(r.rollNo)}</strong> · ${esc(r.studentName || "")}
              <div class="admin-card-meta">
                <span>Username: <strong>${esc(r.username)}</strong></span>
                <span>· Requested ${esc(formatDateTime(r.requestedAt))}</span>
              </div>
              ${r.note ? `<div class="admin-card-meta"><span>Note: ${esc(r.note)}</span></div>` : ""}
            </div>
            <span class="status-tag status-pending">Pending Reset</span>
          </div>
          <form autocomplete="off" data-no-submit="1" style="margin-top:10px; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            <input type="password" minlength="8" maxlength="128" placeholder="Assign new password (8+ chars)" id="adm-req-pass-${esc(r.studentId)}" autocomplete="new-password" style="flex:1; min-width:200px;" />
            <button type="button" class="btn btn-mint btn-sm" data-adm-resolve-reset="${esc(r.studentId)}">Change Password</button>
          </form>
        </article>
      `).join("");

      admResetRequestsList.querySelectorAll("[data-adm-resolve-reset]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const stuId = btn.dataset.admResolveReset;
          const inp = document.getElementById(`adm-req-pass-${stuId}`);
          const newPassword = inp ? inp.value : "";
          if (!newPassword) {
            showToast("Enter a new password first");
            return;
          }
          try {
            const res = await apiPost(`/api/admin/students/${encodeURIComponent(stuId)}/reset-password`, { newPassword });
            state.adminData = res.dashboard;
            renderAdminDashboard();
            showToast("Student password updated");
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }

    // Admins list
    if (admAdminsCount) admAdminsCount.textContent = String(d.admins.length);
    admAdminsList.innerHTML = d.admins.map((a) => `
      <article class="admin-card-item">
        <div class="admin-card-top">
          <div>
            <strong>${esc(a.name)}</strong>
            <div class="admin-card-meta">
              <span>${esc(a.username)}</span>
              ${a.collegeName ? `<span>· ${esc(a.collegeName)}</span>` : ""}
              <span>· Added via ${esc(a.assignedBy)}</span>
            </div>
          </div>
          <div class="fac-actions">
            <span class="thanks-tag">Admin</span>
            ${d.admins.length > 1 && state.adminUser?.id !== a.id ? `<button type="button" class="btn btn-soft btn-sm" data-adm-del-admin="${a.id}">Remove</button>` : ""}
          </div>
        </div>
      </article>
    `).join("");

    // Bind admin list actions
    admClassesList.querySelectorAll("[data-adm-qr]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.roomCode = btn.dataset.admQr;
        openQrModal();
      });
    });

    admClassesList.querySelectorAll("[data-adm-del-cls]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await apiRequest(`/api/admin/classes/${encodeURIComponent(btn.dataset.admDelCls)}`, "DELETE");
          await loadAdminDashboard();
          showToast("Session removed");
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    admFacultiesList.querySelectorAll("[data-adm-fac-edit-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const wrap = document.getElementById(`adm-fac-edit-wrap-${btn.dataset.admFacEditToggle}`);
        if (wrap) wrap.classList.toggle("hidden");
      });
    });

    admFacultiesList.querySelectorAll("[data-adm-fac-edit-save]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const facId = btn.dataset.admFacEditSave;
        const name = document.getElementById(`adm-fac-edit-name-${facId}`)?.value.trim() || "";
        const username = document.getElementById(`adm-fac-edit-user-${facId}`)?.value.trim() || "";
        const departmentId = document.getElementById(`adm-fac-edit-dept-id-${facId}`)?.value || "";
        const department = document.getElementById(`adm-fac-edit-dept-text-${facId}`)?.value.trim() || "";
        const year = document.getElementById(`adm-fac-edit-year-${facId}`)?.value.trim() || "";
        const semester = document.getElementById(`adm-fac-edit-semester-${facId}`)?.value.trim() || "";
        const password = document.getElementById(`adm-fac-edit-pass-${facId}`)?.value || "";
        try {
          const payload = { name, username, departmentId, department, year, semester };
          if (password) payload.password = password;
          const res = await apiRequest(`/api/admin/faculties/${encodeURIComponent(facId)}`, "PUT", payload);
          state.adminData = res.dashboard;
          renderAdminDashboard();
          showToast("Faculty details updated");
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    admFacultiesList.querySelectorAll("[data-adm-del-fac]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await apiRequest(`/api/admin/faculties/${encodeURIComponent(btn.dataset.admDelFac)}`, "DELETE");
          await loadAdminDashboard();
          showToast("Faculty removed");
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    admStudentsList.querySelectorAll("[data-adm-stu-edit-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const wrap = document.getElementById(`adm-stu-edit-wrap-${btn.dataset.admStuEditToggle}`);
        if (wrap) wrap.classList.toggle("hidden");
      });
    });

    admStudentsList.querySelectorAll("[data-adm-stu-edit-dept-sel]").forEach((sel) => {
      sel.addEventListener("change", () => {
        const stuId = sel.dataset.admStuEditDeptSel;
        const secSel = document.getElementById(`adm-stu-edit-sec-${stuId}`);
        if (secSel) {
          const deptId = sel.value;
          secSel.innerHTML = `<option value="">-- No Section --</option>` +
            sections.filter((sec) => !deptId || sec.departmentId === deptId)
              .map((sec) => {
                const extra = [sec.year, sec.semester].filter(Boolean).join(", ");
                return `<option value="${esc(sec.id)}">${esc(extra ? `${sec.name} (${extra})` : sec.name)}</option>`;
              }).join("");
        }
      });
    });

    admStudentsList.querySelectorAll("[data-adm-stu-edit-save]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const stuId = btn.dataset.admStuEditSave;
        const name = document.getElementById(`adm-stu-edit-name-${stuId}`)?.value.trim() || "";
        const username = document.getElementById(`adm-stu-edit-user-${stuId}`)?.value.trim() || "";
        const rollNo = document.getElementById(`adm-stu-edit-roll-${stuId}`)?.value.trim() || "";
        const password = document.getElementById(`adm-stu-edit-pass-${stuId}`)?.value || "";
        const departmentId = document.getElementById(`adm-stu-edit-dept-${stuId}`)?.value || "";
        const sectionId = document.getElementById(`adm-stu-edit-sec-${stuId}`)?.value || "";
        const year = document.getElementById(`adm-stu-edit-year-${stuId}`)?.value.trim() || "";
        const semester = document.getElementById(`adm-stu-edit-semester-${stuId}`)?.value.trim() || "";
        const roomCode = document.getElementById(`adm-stu-edit-room-${stuId}`)?.value.trim().toUpperCase() || "";
        try {
          const payload = { name, username, rollNo, departmentId, sectionId, year, semester, roomCode };
          if (password) payload.password = password;
          const res = await apiRequest(`/api/admin/students/${encodeURIComponent(stuId)}`, "PUT", payload);
          state.adminData = res.dashboard;
          renderAdminDashboard();
          showToast("Student details updated");
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    admStudentsList.querySelectorAll("[data-adm-stu-reset-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const wrap = document.getElementById(`adm-stu-reset-wrap-${btn.dataset.admStuResetToggle}`);
        if (wrap) {
          wrap.classList.toggle("hidden");
          const inp = document.getElementById(`adm-stu-reset-input-${btn.dataset.admStuResetToggle}`);
          if (inp && !wrap.classList.contains("hidden")) inp.focus();
        }
      });
    });

    admStudentsList.querySelectorAll("[data-adm-stu-reset-save]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const stuId = btn.dataset.admStuResetSave;
        const inp = document.getElementById(`adm-stu-reset-input-${stuId}`);
        const newPassword = inp ? inp.value : "";
        if (!newPassword) {
          showToast("Enter a new password first");
          return;
        }
        try {
          const res = await apiPost(`/api/admin/students/${encodeURIComponent(stuId)}/reset-password`, { newPassword });
          state.adminData = res.dashboard;
          renderAdminDashboard();
          showToast("Student password updated");
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    admStudentsList.querySelectorAll("[data-adm-mail-stu]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const stuId = btn.dataset.admMailStu;
        if (stuId) {
          state.adminMailSelectedIds = new Set([stuId]);
          if (admMailScope) admMailScope.value = "selected";
          setAdminViewMode("main");
          setActiveAdminTab("mail");
          renderAdminMailSection();
          if (admMailSubject) admMailSubject.focus();
        }
      });
    });

    admStudentsList.querySelectorAll("[data-adm-del-stu]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await apiRequest(`/api/admin/students/${encodeURIComponent(btn.dataset.admDelStu)}`, "DELETE");
          if (res && res.dashboard) {
            state.adminData = res.dashboard;
            renderAdminDashboard();
          } else {
            await loadAdminDashboard();
          }
          showToast("Student deleted from database");
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    admAdminsList.querySelectorAll("[data-adm-del-admin]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await apiRequest(`/api/admin/admins/${encodeURIComponent(btn.dataset.admDelAdmin)}`, "DELETE");
          await loadAdminDashboard();
          showToast("Admin removed");
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    if (admChgStuSelect) {
      const prevSel = admChgStuSelect.value;
      admChgStuSelect.innerHTML = `<option value="">-- Select Student --</option>` +
        d.students.map((st) => `<option value="${esc(st.id)}">${esc(st.rollNo)} · ${esc(st.name)} (${esc(st.username || "")})</option>`).join("");
      if (prevSel && d.students.some((st) => st.id === prevSel)) {
        admChgStuSelect.value = prevSel;
      }
    }

    renderAdminMailSection();
  }

  function updateAdminMailRecipientPreview() {
    if (!admMailRecipientPreview) return;
    const students = state.adminData?.students || [];
    const scope = admMailScope ? admMailScope.value : "all";
    let count = 0;
    if (scope === "all") {
      count = students.length;
    } else if (scope === "group") {
      const deptId = admMailGroupDept ? admMailGroupDept.value : "";
      const secId = admMailGroupSec ? admMailGroupSec.value : "";
      const yr = admMailGroupYear ? admMailGroupYear.value.trim().toLowerCase() : "";
      const semRaw = admMailGroupSemester ? admMailGroupSemester.value.trim().toLowerCase() : "";
      const semNorm = semRaw === "1" || semRaw === "s1" ? "semester 1" : (semRaw === "2" || semRaw === "s2" ? "semester 2" : semRaw);
      if (deptId || secId || yr || semNorm) {
        count = students.filter((s) => {
          if (deptId && s.departmentId !== deptId) return false;
          if (secId && s.sectionId !== secId) return false;
          if (yr && !(String(s.year || "").toLowerCase().includes(yr))) return false;
          if (semNorm && String(s.semester || "").toLowerCase() !== semNorm) return false;
          return true;
        }).length;
      }
    } else {
      count = Array.from(state.adminMailSelectedIds).filter((id) => students.some((s) => s.id === id)).length;
    }
    admMailRecipientPreview.textContent = `${count} recipient${count === 1 ? "" : "s"}`;
  }

  function renderAdminMailChecklist() {
    if (!admMailStuChecklist) return;
    const students = state.adminData?.students || [];
    const q = (state.adminMailFilter || "").trim().toLowerCase();
    const visible = students.filter((s) => !q || `${s.rollNo} ${s.name} ${s.username} ${s.departmentName || ""}`.toLowerCase().includes(q));
    if (visible.length === 0) {
      admMailStuChecklist.innerHTML = `<div class="empty-box" style="padding:10px;">No students match filter.</div>`;
      return;
    }
    admMailStuChecklist.innerHTML = visible.map((s) => `
      <label style="display:flex; align-items:center; gap:8px; padding:5px 8px; border-radius:8px; background:rgba(15,23,42,0.03); cursor:pointer; font-size:0.86rem;">
        <input type="checkbox" data-adm-mail-chk="${esc(s.id)}" ${state.adminMailSelectedIds.has(s.id) ? "checked" : ""} />
        <strong class="mono">${esc(s.rollNo)}</strong>
        <span>${esc(s.name)}</span>
        <span class="muted">(${esc(s.username || "")})</span>
      </label>
    `).join("");

    admMailStuChecklist.querySelectorAll("[data-adm-mail-chk]").forEach((chk) => {
      chk.addEventListener("change", () => {
        const sid = chk.dataset.admMailChk;
        if (chk.checked) state.adminMailSelectedIds.add(sid);
        else state.adminMailSelectedIds.delete(sid);
        updateAdminMailRecipientPreview();
      });
    });
  }

  function renderAdminMailSection() {
    const d = state.adminData;
    if (!d) return;
    const mailData = d.mailData || { inbox: [], sent: [], unreadCount: 0 };
    const unread = Number(mailData.unreadCount || d.unreadMailCount || 0);

    [admMailTabBadge, admMailNavBadge].forEach((badge) => {
      if (!badge) return;
      badge.textContent = String(unread);
      badge.classList.toggle("hidden", unread === 0);
    });

    if (admMailGroupDept) {
      const prevD = admMailGroupDept.value;
      const depts = Array.isArray(d.departments) ? d.departments : [];
      admMailGroupDept.innerHTML = `<option value="">All Departments</option>` +
        depts.map((dep) => `<option value="${esc(dep.id)}">${esc(dep.name)}</option>`).join("");
      if (prevD && depts.some((dep) => dep.id === prevD)) admMailGroupDept.value = prevD;
    }
    if (admMailGroupSec) {
      const prevS = admMailGroupSec.value;
      const deptId = admMailGroupDept ? admMailGroupDept.value : "";
      const secs = (Array.isArray(d.sections) ? d.sections : []).filter((sec) => !deptId || sec.departmentId === deptId);
      admMailGroupSec.innerHTML = `<option value="">All Sections</option>` +
        secs.map((sec) => `<option value="${esc(sec.id)}">${esc(sec.name)}${sec.departmentName ? ` (${esc(sec.departmentName)})` : ""}</option>`).join("");
      if (prevS && secs.some((sec) => sec.id === prevS)) admMailGroupSec.value = prevS;
    }

    const scope = admMailScope ? admMailScope.value : "all";
    if (admMailGroupBox) admMailGroupBox.classList.toggle("hidden", scope !== "group");
    if (admMailSelectedBox) admMailSelectedBox.classList.toggle("hidden", scope !== "selected");
    renderAdminMailChecklist();
    updateAdminMailRecipientPreview();

    if (admMailInboxCount) admMailInboxCount.textContent = String(mailData.inbox.length);
    if (admMailInboxList) {
      admMailInboxList.innerHTML = mailData.inbox.length ? mailData.inbox.map((m) => `
        <article class="admin-card-item" style="${m.unread ? "border-color: var(--peach); background: rgba(251,146,60,0.06);" : ""}">
          <div class="admin-card-top">
            <div>
              <strong>${esc(m.subject)}</strong>
              <div class="admin-card-meta">
                <span>From: <strong class="mono">${esc(m.senderRollNo)}</strong> ${esc(m.senderName)} (${esc(m.senderUsername)})</span>
                <span>· ${esc(formatDateTime(m.createdAt))}</span>
              </div>
            </div>
            <div class="fac-actions">
              ${m.unread ? `<button type="button" class="btn btn-soft btn-sm" data-adm-mail-read="${esc(m.id)}">Mark Read</button>` : `<span class="thanks-tag">Read</span>`}
              <button type="button" class="btn btn-mint btn-sm" data-adm-mail-reply-stu="${esc(m.senderId)}" data-adm-mail-reply-subj="${esc(m.subject)}">Reply</button>
            </div>
          </div>
          <p style="margin: 8px 0 0; font-size: 0.9rem; white-space: pre-wrap;">${esc(m.body)}</p>
        </article>
      `).join("") : `<div class="empty-box">No mails received from students yet.</div>`;

      admMailInboxList.querySelectorAll("[data-adm-mail-read]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await apiPost(`/api/admin/mail/${encodeURIComponent(btn.dataset.admMailRead)}/read`, {});
            if (state.adminData) {
              state.adminData.mailData = res.mailData;
              state.adminData.unreadMailCount = res.mailData.unreadCount;
            }
            renderAdminMailSection();
          } catch (err) {
            showToast(err.message);
          }
        });
      });

      admMailInboxList.querySelectorAll("[data-adm-mail-reply-stu]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sid = btn.dataset.admMailReplyStu;
          const prevSubj = btn.dataset.admMailReplySubj || "";
          if (sid) state.adminMailSelectedIds = new Set([sid]);
          if (admMailScope) admMailScope.value = "selected";
          if (admMailSubject) admMailSubject.value = prevSubj.toLowerCase().startsWith("re:") ? prevSubj : `Re: ${prevSubj}`.slice(0, 140);
          renderAdminMailSection();
          if (admMailBody) admMailBody.focus();
        });
      });
    }

    if (admMailSentCount) admMailSentCount.textContent = String(mailData.sent.length);
    if (admMailSentList) {
      admMailSentList.innerHTML = mailData.sent.length ? mailData.sent.map((m) => `
        <article class="admin-card-item">
          <div class="admin-card-top">
            <div>
              <strong>${esc(m.subject)}</strong>
              <div class="admin-card-meta">
                <span>To: <strong>${esc(m.recipientSummary)}</strong> (${esc(Number(m.recipientCount) || 0)} student${m.recipientCount === 1 ? "" : "s"})</span>
                <span>· ${esc(formatDateTime(m.createdAt))}</span>
              </div>
            </div>
            <span class="thanks-tag">${m.smtpSummary && m.smtpSummary.configured ? `SMTP ${esc(Number(m.smtpSummary.sent) || 0)}/${esc(Number(m.smtpSummary.attempted) || 0)}` : "Delivered"}</span>
          </div>
          <p style="margin: 6px 0 0; font-size: 0.88rem; white-space: pre-wrap;">${esc(m.body)}</p>
        </article>
      `).join("") : `<div class="empty-box">No mails sent by Admin yet.</div>`;
    }
  }

  async function loadAdminMail() {
    if (state.role !== "admin") return;
    try {
      const res = await apiRequest("/api/admin/mail", "GET");
      if (state.adminData) {
        state.adminData.mailData = { inbox: res.inbox || [], sent: res.sent || [], unreadCount: res.unreadCount || 0 };
        state.adminData.unreadMailCount = res.unreadCount || 0;
        renderAdminMailSection();
      }
    } catch (_) {}
  }

  function renderStudentMail() {
    const md = state.studentMailData || { inbox: [], sent: [], unreadCount: 0, admins: [] };
    if (stuMailAdminSelect) {
      const prev = stuMailAdminSelect.value;
      const admins = Array.isArray(md.admins) ? md.admins : [];
      stuMailAdminSelect.innerHTML = `<option value="">All Admins</option>` +
        admins.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}${a.collegeName ? ` (${esc(a.collegeName)})` : ""}</option>`).join("");
      if (prev && admins.some((a) => a.id === prev)) stuMailAdminSelect.value = prev;
    }
    const unread = Number(md.unreadCount || 0);
    if (stuMailUnreadPill) {
      stuMailUnreadPill.textContent = `${unread} unread`;
      stuMailUnreadPill.classList.toggle("hidden", unread === 0);
    }
    if (stuMailInboxCount) stuMailInboxCount.textContent = String((md.inbox || []).length);
    if (stuMailInboxList) {
      stuMailInboxList.innerHTML = md.inbox && md.inbox.length ? md.inbox.map((m) => `
        <article class="admin-card-item" style="${m.unread ? "border-color: var(--peach); background: rgba(251,146,60,0.06);" : ""}">
          <div class="admin-card-top">
            <div>
              <strong>${esc(m.subject)}</strong>
              <div class="admin-card-meta">
                <span>From: <strong>${esc(m.senderName)}</strong></span>
                <span>· Scope: ${esc(m.recipientSummary)}</span>
                <span>· ${esc(formatDateTime(m.createdAt))}</span>
              </div>
            </div>
            <div class="fac-actions">
              ${m.unread ? `<button type="button" class="btn btn-soft btn-sm" data-stu-mail-read="${esc(m.id)}">Mark Read</button>` : `<span class="thanks-tag">Read</span>`}
            </div>
          </div>
          <p style="margin: 8px 0 0; font-size: 0.9rem; white-space: pre-wrap;">${esc(m.body)}</p>
        </article>
      `).join("") : `<div class="empty-box">No mails from Admin yet.</div>`;

      stuMailInboxList.querySelectorAll("[data-stu-mail-read]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await apiPost(`/api/student/mail/${encodeURIComponent(btn.dataset.stuMailRead)}/read`, {});
            state.studentMailData = res.mailData;
            renderStudentMail();
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }
    if (stuMailSentCount) stuMailSentCount.textContent = String((md.sent || []).length);
    if (stuMailSentList) {
      stuMailSentList.innerHTML = md.sent && md.sent.length ? md.sent.map((m) => `
        <article class="admin-card-item">
          <div class="admin-card-top">
            <div>
              <strong>${esc(m.subject)}</strong>
              <div class="admin-card-meta">
                <span>To: <strong>${esc(m.recipientSummary)}</strong></span>
                <span>· ${esc(formatDateTime(m.createdAt))}</span>
              </div>
            </div>
            <span class="thanks-tag">Sent</span>
          </div>
          <p style="margin: 6px 0 0; font-size: 0.88rem; white-space: pre-wrap;">${esc(m.body)}</p>
        </article>
      `).join("") : `<div class="empty-box">You have not mailed Admin yet.</div>`;
    }
  }

  async function loadStudentMail() {
    if (state.role !== "student") return;
    try {
      const res = await apiRequest("/api/student/mail", "GET");
      state.studentMailData = res;
      renderStudentMail();
    } catch (_) {}
  }

  function renderWorkspace() {
    roomChipText.textContent = state.roomCode ? `Room ${state.roomCode}` : "No Room";
    roomChip.classList.toggle("hidden", state.role === "admin");

    if (state.role === "student") {
      identityPill.classList.remove("hidden", "admin");
      identityPill.classList.add("student");
      const stu = state.studentUser;
      identityPill.textContent = stu && stu.name ? `${stu.name} · ${state.rollNo}` : `Roll ${state.rollNo}`;
      const profileMeta = [
        stu && stu.name ? `<strong>${esc(stu.name)}</strong>` : "",
        `Roll <strong>${esc(state.rollNo)}</strong>`,
        stu && stu.departmentName ? esc(stu.departmentName) : "",
        stu && stu.year ? esc(stu.year) : "",
        stu && stu.semester ? esc(stu.semester) : "",
        stu && stu.sectionName ? `Sec ${esc(stu.sectionName)}` : ""
      ].filter(Boolean).join(" · ");
      registeredRollNote.innerHTML = profileMeta;
      if (stuCurrentRoom) stuCurrentRoom.textContent = state.roomCode || "----";
      if (stuCurrentClass) stuCurrentClass.textContent = state.roomCode ? (state.className || "Live Lecture") : "Select or enter a room code to join";

      syncStudentPauseState();
      renderStudentFeed();
      loadStudentMail();
    } else if (state.role === "faculty") {
      identityPill.classList.remove("hidden", "student", "admin");
      identityPill.textContent = state.facultyName ? `Faculty · ${state.facultyName}` : "Faculty";
      renderFacultyView();
    } else if (state.role === "admin") {
      identityPill.classList.remove("hidden", "student");
      identityPill.classList.add("admin");
      identityPill.textContent = state.adminUser ? `Admin · ${state.adminUser.name}` : "Admin";
      renderAdminDashboard();
    }
  }

  function getRoleHeaders(roleOverride) {
    const headers = {};
    const targetRole = roleOverride || state.role;
    if (targetRole === "faculty" && state.facultyToken) headers["X-Faculty-Token"] = state.facultyToken;
    else if (targetRole === "admin" && state.adminToken) headers["X-Admin-Token"] = state.adminToken;
    else if (targetRole === "student" && state.studentToken) headers["X-Student-Token"] = state.studentToken;
    return headers;
  }

  async function downloadWithAuth(url, filename) {
    const res = await fetch(url, { headers: getRoleHeaders() });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      throw new Error((data && data.error) || `Download failed (${res.status})`);
    }
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objUrl;
    a.download = filename || "download";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
  }

  function closeLiveStream() {
    stopPollingFallback();
    if (state.sseAbort) {
      try { state.sseAbort.abort(); } catch (_) {}
      state.sseAbort = null;
    }
    if (state.es) {
      try { state.es.close(); } catch (_) {}
      state.es = null;
    }
  }

  function resetClientRoleState() {
    closeLiveStream();
    closeReviewPopup(false);
    if (state.facLogTickTimer) {
      clearInterval(state.facLogTickTimer);
      state.facLogTickTimer = null;
    }
    if (state.sessionHeartbeatTimer) {
      clearInterval(state.sessionHeartbeatTimer);
      state.sessionHeartbeatTimer = null;
    }
    state.role = null;
    state.rollNo = "";
    state.studentUser = null;
    state.studentToken = null;
    state.facultyToken = null;
    state.facultyUser = null;
    state.facultyName = "";
    state.facultyRooms = [];
    state.facultyLogs = [];
    state.adminToken = null;
    state.adminUser = null;
    state.adminData = null;
    state.roomCode = "";
    state.className = "";
    state.availableClasses = [];
    state.items = [];
    state.resources = [];
    state.review = null;
    state.reviewPopupKey = null;
    state.reviewPopupDismissed = false;
    state.classEnded = false;
    state.sessionClosed = false;
    state.quiz = null;
    state.quizAnswers = {};
    state.selectedRating = 0;
    state.selectedReviewTags.clear();
    state.rectifiedAlertIds.clear();
    state.students = [];
    state.blockedRolls = [];
    state.extractorPreviewRows = [];
    state.studentMailData = null;
    if (state.adminMailSelectedIds) state.adminMailSelectedIds.clear();
    state.adminMailFilter = "";
    if (reviewComment) {
      reviewComment.value = "";
      reviewComment.disabled = false;
    }
    if (btnSubmitReview) btnSubmitReview.disabled = false;
    if (admExtPreviewCard) admExtPreviewCard.classList.add("hidden");
    [
      privateMistakesList,
      studentFeed,
      studentResourcesList,
      stuAiAnswersList,
      facMistakesList,
      facDoubtsList,
      facResourcesList,
      facLogHistoryList,
      facStudentsList,
      admClassesList,
      admFacultiesList,
      admStudentsList,
      admAdminsList,
      admExtPreviewList,
      admMailInboxList,
      admMailSentList,
      admMailStuChecklist,
      stuMailInboxList,
      stuMailSentList
    ].forEach((el) => {
      if (el) el.innerHTML = "";
    });
  }

  let sessionCheckInFlight = false;
  function handleSessionExpired(prevRole, message) {
    const targetAuth = prevRole === "admin"
      ? "admin-auth"
      : (prevRole === "faculty" ? "faculty-auth" : (prevRole === "student" ? "student-auth" : "gate"));
    clearSavedRoll();
    clearTabSession();
    resetClientRoleState();
    showScreen(targetAuth);
    showToast(message || "Session expired or invalidated. Please log in again.");
  }

  async function verifyActiveTabSession() {
    if (sessionCheckInFlight || !state.role) return true;
    const prevRole = state.role;
    const tab = readTabSession();
    const token = prevRole === "admin"
      ? state.adminToken
      : (prevRole === "faculty" ? state.facultyToken : state.studentToken);
    if (!token || !tab || tab.role !== prevRole || tab.token !== token) {
      handleSessionExpired(prevRole, "Session no longer active. Please sign in again.");
      return false;
    }
    sessionCheckInFlight = true;
    try {
      const endpoint = prevRole === "admin"
        ? "/api/admin/me"
        : (prevRole === "faculty"
          ? `/api/faculty/me${state.roomCode ? `?room=${encodeURIComponent(state.roomCode)}` : ""}`
          : "/api/student/me");
      const headerName = prevRole === "admin"
        ? "X-Admin-Token"
        : (prevRole === "faculty" ? "X-Faculty-Token" : "X-Student-Token");
      const res = await fetch(endpoint, { headers: { [headerName]: token }, cache: "no-store" });
      if (res.status === 401 || res.status === 403) {
        const errBody = await res.json().catch(() => null);
        handleSessionExpired(prevRole, (errBody && errBody.error) || "Session expired. Please log in again.");
        return false;
      }
      return true;
    } catch (_) {
      return true;
    } finally {
      sessionCheckInFlight = false;
    }
  }

  function startSessionHeartbeat() {
    if (state.sessionHeartbeatTimer) return;
    state.sessionHeartbeatTimer = setInterval(() => {
      if (!document.hidden && state.role) {
        verifyActiveTabSession();
      }
    }, 30000);
  }

  window.addEventListener("pageshow", (e) => {
    const tab = readTabSession();
    if (e.persisted) {
      if (!state.role || !tab || !tab.token) {
        clearTabSession();
        resetClientRoleState();
        showScreen("gate");
        return;
      }
      verifyActiveTabSession();
    } else if (state.role) {
      verifyActiveTabSession();
    }
  });

  window.addEventListener("popstate", () => {
    if (state.role) {
      verifyActiveTabSession();
    } else if (state.screen === "student" || state.screen === "faculty" || state.screen === "admin") {
      resetClientRoleState();
      showScreen("gate");
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.role) {
      verifyActiveTabSession();
    }
  });

  function stopPollingFallback() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function applySnapshot(snap) {
    if (!snap) return;
    if (state.role !== "student" && state.role !== "faculty") return;
    state.roomCode = snap.roomCode;
    if (snap.className) state.className = snap.className;
    if (snap.facultyName && !state.facultyName) state.facultyName = snap.facultyName;
    state.pausedMistakes = Boolean(snap.pausedMistakes);
    state.pausedDoubts = Boolean(snap.pausedDoubts);
    state.classEnded = Boolean(snap.classEnded);
    state.sessionClosed = Boolean(snap.closed);
    state.connectedCount = snap.connectedCount;
    state.students = snap.students || [];
    if (Array.isArray(snap.facultyLogs)) state.facultyLogs = snap.facultyLogs;
    state.blockedRolls = snap.blockedRolls || [];
    state.items = snap.items || [];
    state.resources = snap.resources || [];
    state.review = snap.review || null;
    state.quiz = snap.quiz || null;
    if (state.role === "student" && state.sessionClosed) {
      exitStudentOnSessionClose("This class session has been closed by faculty.");
      return;
    }
    renderWorkspace();
  }

  function exitStudentOnSessionClose(reason) {
    closeLiveStream();
    state.items = [];
    state.resources = [];
    state.review = null;
    state.quiz = null;
    state.sessionClosed = false;
    if (state.role === "student") {
      state.roomCode = "";
      state.className = "";
      saveTabSession({ roomCode: "" });
      showScreen("student");
      renderWorkspace();
      showToast(reason || "Class session closed");
      return;
    }
    clearTabSession();
    resetClientRoleState();
    showScreen("student-auth");
    studentLoginError.textContent = reason || "This class session has been closed by faculty.";
    studentLoginError.classList.remove("hidden");
    showToast("Session closed by faculty");
  }

  function handleStreamEvent(eventName, rawData) {
    if (eventName === "snapshot") {
      stopPollingFallback();
      applySnapshot(JSON.parse(rawData));
    } else if (eventName === "item_created") {
      stopPollingFallback();
      const data = JSON.parse(rawData);
      if (data.snapshot) applySnapshot(data.snapshot);
      if (data.item && data.item.type === "mistake") {
        playAlertChime();
      }
      renderWorkspace();
    } else if (eventName === "presence") {
      stopPollingFallback();
      const data = JSON.parse(rawData);
      state.connectedCount = data.connectedCount;
      if (Array.isArray(data.students)) state.students = data.students;
      if (state.role === "faculty") {
        facConnected.textContent = String(state.connectedCount);
        if (!studentsModal.classList.contains("hidden")) renderStudentsModal();
      }
    } else if (eventName === "kicked") {
      const data = JSON.parse(rawData || "{}");
      exitStudentOnSessionClose(data.reason || "You were removed from this session by the faculty.");
    } else if (eventName === "session_closed") {
      const data = JSON.parse(rawData || "{}");
      if (state.role === "student") {
        exitStudentOnSessionClose(data.reason || "This class session has been closed by faculty.");
      }
    }
  }

  function startPollingFallback(queryParams) {
    if (state.pollTimer) return;
    const poll = async () => {
      if (!state.role || state.role === "admin") {
        stopPollingFallback();
        return;
      }
      try {
        const res = await fetch(`/api/snapshot?${queryParams}`, { headers: getRoleHeaders() });
        if (res.status === 401 || res.status === 403 || res.status === 410 || res.status === 404) {
          const payload = await res.json().catch(() => ({}));
          if (res.status === 401) {
            clearTabSession();
            resetClientRoleState();
            showScreen("gate");
            showToast(payload.error || "Session expired. Please log in again.");
            return;
          }
          if (state.role === "student") {
            exitStudentOnSessionClose(
              payload.error || (res.status === 403
                ? "You do not have access to this room."
                : "This class session has been closed by faculty.")
            );
          } else {
            stopPollingFallback();
          }
          return;
        }
        if (res.ok) applySnapshot(await res.json());
      } catch (_) {}
    };
    poll();
    state.pollTimer = setInterval(poll, 3000);
  }

  function connectStream(roomCode) {
    closeLiveStream();
    if (!roomCode || (state.role !== "student" && state.role !== "faculty")) return;
    state.roomCode = roomCode;
    const roleParam = state.role === "faculty" ? "faculty" : "student";
    const queryParams = `room=${encodeURIComponent(roomCode)}&role=${encodeURIComponent(roleParam)}&clientId=${encodeURIComponent(state.clientId)}`;

    if (typeof AbortController === "function" && window.TextDecoder) {
      const controller = new AbortController();
      state.sseAbort = controller;
      (async () => {
        try {
          const resp = await fetch(`/api/stream?${queryParams}`, {
            headers: getRoleHeaders(),
            signal: controller.signal
          });
          if (!resp.ok || !resp.body) {
            if (resp.status === 401) {
              clearTabSession();
              resetClientRoleState();
              showScreen("gate");
              return;
            }
            if (resp.status === 403 || resp.status === 410 || resp.status === 404) {
              const payload = await resp.json().catch(() => ({}));
              if (state.role === "student") {
                exitStudentOnSessionClose(payload.error || "Cannot access room.");
              }
              return;
            }
            startPollingFallback(queryParams);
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
                handleStreamEvent(ev, dataLines.join("\n"));
              }
            }
          }
          if (!controller.signal.aborted && state.role) {
            startPollingFallback(queryParams);
          }
        } catch (_) {
          if (!controller.signal.aborted && state.role) {
            startPollingFallback(queryParams);
          }
        }
      })();
      return;
    }

    const es = new EventSource(`/api/stream?${queryParams}`);
    state.es = es;
    es.addEventListener("snapshot", (e) => handleStreamEvent("snapshot", e.data));
    es.addEventListener("item_created", (e) => handleStreamEvent("item_created", e.data));
    es.addEventListener("presence", (e) => handleStreamEvent("presence", e.data));
    es.addEventListener("kicked", (e) => handleStreamEvent("kicked", e.data));
    es.addEventListener("session_closed", (e) => handleStreamEvent("session_closed", e.data));
    es.onerror = () => {
      startPollingFallback(queryParams);
    };
  }

  async function apiRequest(url, method, body) {
    const headers = { "Content-Type": "application/json", ...getRoleHeaders() };
    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store"
      });
    } catch (_) {
      throw new Error("Cannot reach Spot server. Run start-spot.bat or 'node server.js' and open http://localhost:3000.");
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (!data && (res.status === 404 || res.status === 405)) {
        throw new Error("Wrong server or outdated instance. Restart 'node server.js' and open http://localhost:3000.");
      }
      const isAuthEndpoint = url.includes("/login") || url.includes("/signup") || url.includes("/auth") || url.includes("/logout");
      const isExpiredStatus = res.status === 401 || (res.status === 403 && state.role === "admin" && (!url.startsWith("/api/admin/extract") || (data && data.error === "Admin login required.")));
      if (!isAuthEndpoint && state.role && isExpiredStatus) {
        handleSessionExpired(state.role, (data && data.error) || "Your session expired. Please log in again.");
      }
      throw new Error((data && data.error) || `Request failed (${res.status})`);
    }
    return data;
  }

  const apiPost = (url, body) => apiRequest(url, "POST", body);

  async function loadAdminDashboard() {
    state.adminData = await apiRequest("/api/admin/dashboard", "GET");
    renderAdminDashboard();
  }

  async function toggleVote(id) {
    try {
      await apiPost(`/api/items/${id}/upvote`, {
        roomCode: state.roomCode,
        clientId: state.clientId,
        rollNo: state.rollNo
      });
    } catch (err) {
      postFeedback.textContent = err.message;
    }
  }

  async function updateItemStatus(id, status) {
    try {
      await apiPost(`/api/items/${id}/status`, {
        roomCode: state.roomCode,
        facultyToken: state.facultyToken,
        status
      });
      if (status === "resolved") showToast("Marked as rectified");
    } catch (err) {
      showToast(err.message);
    }
  }

  async function blockStudentRoll(rollNo) {
    try {
      await apiPost("/api/faculty/block-roll", {
        roomCode: state.roomCode,
        facultyToken: state.facultyToken,
        rollNo
      });
      showToast(`Restricted Roll ${rollNo}`);
    } catch (err) {
      showToast(err.message);
    }
  }

  async function unblockStudentRoll(rollNo) {
    try {
      await apiPost("/api/faculty/unblock-roll", {
        roomCode: state.roomCode,
        facultyToken: state.facultyToken,
        rollNo
      });
      showToast(`Unblocked Roll ${rollNo}`);
    } catch (err) {
      showToast(err.message);
    }
  }

  async function deleteResource(id) {
    try {
      await apiRequest(`/api/resources/${encodeURIComponent(state.roomCode)}/${encodeURIComponent(id)}`, "DELETE");
      showToast("Removed shared item");
    } catch (err) {
      showToast(err.message);
    }
  }

  async function facultyControl(action) {
    try {
      const res = await apiPost("/api/session/control", {
        roomCode: state.roomCode,
        facultyToken: state.facultyToken,
        action
      });
      if (action === "new_room" && res.roomCode) {
        if (Array.isArray(res.rooms)) state.facultyRooms = res.rooms;
        if (Array.isArray(res.logs)) state.facultyLogs = res.logs;
        state.roomCode = res.roomCode;
        state.className = res.className || "";
        await refreshServerInfo(res.roomCode);
        connectStream(res.roomCode);
        renderWorkspace();
        showToast(`New room ${res.roomCode} ready`);
      } else if (action === "clear_resolved") {
        showToast("Cleared resolved items");
      } else if (action === "clean_room") {
        state.sessionClosed = false;
        state.classEnded = false;
        state.reviewPopupKey = null;
        state.reviewPopupDismissed = false;
        showToast(`Room ${state.roomCode} cleaned — ready for a fresh session`);
      } else if (action === "end_class" || action === "start_review") {
        state.classEnded = true;
        renderFacultyReviewPanel();
        showToast("Class ended — missed doubts answered privately");
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  async function refreshServerInfo(roomOverride) {
    const code = roomOverride || state.roomCode || "";
    const qs = code ? `?room=${encodeURIComponent(code)}` : "";
    const res = await fetch(`/api/info${qs}`, { headers: getRoleHeaders() });
    if (!res.ok) throw new Error("Room not found");
    const info = await res.json();
    state.defaultRoomCode = info.defaultRoomCode || info.roomCode;
    state.availableClasses = Array.isArray(info.classes) ? info.classes : [];
    if (stuSwitchRoomSelect) {
      stuSwitchRoomSelect.innerHTML = `<option value="">Active sessions...</option>` +
        state.availableClasses.map((c) => `<option value="${esc(c.roomCode)}"${c.roomCode === info.roomCode ? " selected" : ""}>${esc(c.name)} (${esc(c.roomCode)})</option>`).join("");
    }
    state.primaryUrl = info.primaryUrl || `${location.origin}/?room=${info.roomCode}`;
    state.setupKeyRequired = Boolean(info.setupKeyRequired);
    if (adminSetupKeyField) {
      adminSetupKeyField.classList.toggle("hidden", !state.setupKeyRequired);
      if (adminSignupSetupKey) adminSignupSetupKey.required = state.setupKeyRequired;
    }
    qrUrlText.textContent = state.primaryUrl;
    qrRoomCode.textContent = info.roomCode;
    return info;
  }

  // Mobile Tab Navigation
  document.querySelectorAll("[data-stu-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-stu-tab]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const showDoubts = btn.dataset.stuTab === "doubts";
      stuComposePanel.classList.toggle("mobile-hide", showDoubts);
      studentFeedWrap.classList.toggle("mobile-hide", !showDoubts);
    });
  });

  document.querySelectorAll("[data-fac-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-fac-tab]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.dataset.facTab;
      facMistakesPanel.classList.toggle("mobile-hide", target !== "mistakes");
      facDoubtsPanel.classList.toggle("mobile-hide", target !== "doubts");
      facSharePanel.classList.toggle("mobile-hide", target !== "share");
      facQuizPanel.classList.toggle("mobile-hide", target !== "quiz");
    });
  });

  // Admin Tab Navigation
  document.querySelectorAll("[data-adm-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setActiveAdminTab(btn.dataset.admTab);
      if (state.role === "admin") {
        if (btn.dataset.admTab === "mail") loadAdminMail();
        else loadAdminDashboard().catch(() => {});
      }
    });
  });

  if (btnAdmViewMail) {
    btnAdmViewMail.addEventListener("click", () => {
      setAdminViewMode("main");
      setActiveAdminTab("mail");
      loadAdminMail();
    });
  }

  if (btnAdmRefreshStudents) {
    btnAdmRefreshStudents.addEventListener("click", async () => {
      try {
        await loadAdminDashboard();
        showToast("Directory info refreshed");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  async function openAdminInfoDashboard(mode) {
    setAdminViewMode(mode);
    if (state.role === "admin") {
      try {
        await loadAdminDashboard();
      } catch (err) {
        showToast(err.message);
      }
    }
  }

  if (btnAdmViewStudentInfo) {
    btnAdmViewStudentInfo.addEventListener("click", () => openAdminInfoDashboard("info-students"));
  }
  if (btnAdmViewFacultyInfo) {
    btnAdmViewFacultyInfo.addEventListener("click", () => openAdminInfoDashboard("info-faculties"));
  }
  if (btnAdmViewAdminInfo) {
    btnAdmViewAdminInfo.addEventListener("click", () => openAdminInfoDashboard("info-admins"));
  }
  if (btnAdmViewExtractor) {
    btnAdmViewExtractor.addEventListener("click", () => openAdminInfoDashboard("info-extractor"));
  }
  if (btnAdmInfoBack) {
    btnAdmInfoBack.addEventListener("click", () => setAdminViewMode("main"));
  }
  document.querySelectorAll("[data-adm-info-tab]").forEach((btn) => {
    btn.addEventListener("click", () => openAdminInfoDashboard(`info-${btn.dataset.admInfoTab}`));
  });

  // Gateway Full-Screen View Transitions (Hero <-> Start Session <-> Why Spot Orbit)
  btnStartSession.addEventListener("click", () => showGateSubView("roles"));
  btnWhySpot.addEventListener("click", () => showGateSubView("why"));
  btnRolesBack.addEventListener("click", () => showGateSubView("hero"));
  btnWhyBack.addEventListener("click", () => showGateSubView("hero"));
  btnWhyStart.addEventListener("click", () => showGateSubView("roles"));

  // Allow touch/click tap on circular Why Spot nodes in addition to hover
  document.querySelectorAll(".sol-circle").forEach((circle) => {
    circle.addEventListener("click", () => {
      const wasActive = circle.classList.contains("is-active");
      document.querySelectorAll(".sol-circle").forEach((c) => c.classList.remove("is-active"));
      if (!wasActive) circle.classList.add("is-active");
    });
  });

  // Gateway & Auth Events
  function setStudentAuthMode(mode) {
    // mode: 'login' | 'signup' | 'forgot'
    tabStudentLogin.classList.toggle("active", mode === "login");
    tabStudentSignup.classList.toggle("active", mode === "signup");
    studentLoginForm.classList.toggle("hidden", mode !== "login");
    studentSignupForm.classList.toggle("hidden", mode !== "signup");
    if (studentForgotForm) studentForgotForm.classList.toggle("hidden", mode !== "forgot");
  }

  chooseStudentBtn.addEventListener("click", () => {
    studentLoginError.classList.add("hidden");
    studentSignupError.classList.add("hidden");
    if (studentForgotError) studentForgotError.classList.add("hidden");
    if (studentForgotSuccess) studentForgotSuccess.classList.add("hidden");
    studentLoginPass.value = "";
    studentSignupPass.value = "";
    setStudentAuthMode("login");
    showScreen("student-auth");
    studentLoginUser.focus();
  });

  if (btnStudentForgot) {
    btnStudentForgot.addEventListener("click", () => {
      if (studentForgotError) studentForgotError.classList.add("hidden");
      if (studentForgotSuccess) studentForgotSuccess.classList.add("hidden");
      setStudentAuthMode("forgot");
      if (studentForgotRoll) studentForgotRoll.focus();
    });
  }

  if (btnStudentForgotBack) {
    btnStudentForgotBack.addEventListener("click", () => {
      setStudentAuthMode("login");
      studentLoginUser.focus();
    });
  }

  tabStudentLogin.addEventListener("click", () => setStudentAuthMode("login"));
  tabStudentSignup.addEventListener("click", () => setStudentAuthMode("signup"));

  chooseFacultyBtn.addEventListener("click", () => {
    facultyAuthError.classList.add("hidden");
    facultyPassInput.value = "";
    showScreen("faculty-auth");
    facultyUserInput.focus();
  });

  chooseAdminBtn.addEventListener("click", () => {
    adminLoginError.classList.add("hidden");
    adminSignupError.classList.add("hidden");
    adminLoginPass.value = "";
    adminSignupPass.value = "";
    showScreen("admin-auth");
    adminLoginUser.focus();
  });

  studentBack.addEventListener("click", () => showScreen("gate", "roles"));
  facultyBack.addEventListener("click", () => showScreen("gate", "roles"));
  adminBack.addEventListener("click", () => showScreen("gate", "roles"));

  tabAdminLogin.addEventListener("click", () => {
    tabAdminLogin.classList.add("active");
    tabAdminSignup.classList.remove("active");
    adminLoginForm.classList.remove("hidden");
    adminSignupForm.classList.add("hidden");
  });

  tabAdminSignup.addEventListener("click", () => {
    tabAdminSignup.classList.add("active");
    tabAdminLogin.classList.remove("active");
    adminSignupForm.classList.remove("hidden");
    adminLoginForm.classList.add("hidden");
  });

  studentLoginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    studentLoginError.classList.add("hidden");
    const username = studentLoginUser.value.trim();
    const password = studentLoginPass.value;
    try {
      const res = await apiPost("/api/student/login", { username, password });
      resetClientRoleState();
      state.role = "student";
      state.studentToken = res.token;
      state.studentUser = res.student || { rollNo: res.rollNo };
      state.rollNo = res.rollNo;
      state.roomCode = res.roomCode || "";
      state.className = res.className || "";
      saveTabSession({
        role: "student",
        token: res.token,
        userId: res.student?.id || "",
        rollNo: res.rollNo,
        roomCode: state.roomCode
      });
      studentLoginPass.value = "";
      showScreen("student");
      if (res.roomCode) {
        connectStream(res.roomCode);
        await refreshServerInfo(res.roomCode).catch(() => {});
      } else {
        await refreshServerInfo().catch(() => {});
      }
      renderWorkspace();
    } catch (err) {
      studentLoginError.textContent = err.message;
      studentLoginError.classList.remove("hidden");
    }
  });

  if (studentForgotForm) {
    studentForgotForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (studentForgotError) studentForgotError.classList.add("hidden");
      if (studentForgotSuccess) studentForgotSuccess.classList.add("hidden");
      try {
        const res = await apiPost("/api/student/forgot-password", {
          rollNo: studentForgotRoll.value.trim(),
          username: studentForgotUser.value.trim(),
          note: studentForgotNote ? studentForgotNote.value.trim() : ""
        });
        studentForgotRoll.value = "";
        studentForgotUser.value = "";
        if (studentForgotNote) studentForgotNote.value = "";
        if (studentForgotSuccess) {
          studentForgotSuccess.textContent = res.message || "Admin has been notified to reset your password.";
          studentForgotSuccess.classList.remove("hidden");
        }
        showToast("Admin notified of password reset request");
      } catch (err) {
        if (studentForgotError) {
          studentForgotError.textContent = err.message;
          studentForgotError.classList.remove("hidden");
        }
      }
    });
  }

  studentSignupForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    studentSignupError.classList.add("hidden");
    const name = studentSignupName.value.trim();
    const rollNo = studentSignupRoll.value.trim().toUpperCase();
    const username = studentSignupUser.value.trim();
    const password = studentSignupPass.value;
    try {
      const res = await apiPost("/api/student/signup", { name, rollNo, username, password });
      resetClientRoleState();
      state.role = "student";
      state.studentToken = res.token;
      state.studentUser = res.student || { rollNo: res.rollNo, name };
      state.rollNo = res.rollNo;
      state.roomCode = res.roomCode || "";
      state.className = res.className || "";
      saveTabSession({
        role: "student",
        token: res.token,
        userId: res.student?.id || "",
        rollNo: res.rollNo,
        roomCode: state.roomCode
      });
      studentSignupPass.value = "";
      showScreen("student");
      if (res.roomCode) {
        connectStream(res.roomCode);
        await refreshServerInfo(res.roomCode).catch(() => {});
      } else {
        await refreshServerInfo().catch(() => {});
      }
      renderWorkspace();
      showToast("Student account registered — join a room to start");
    } catch (err) {
      studentSignupError.textContent = err.message;
      studentSignupError.classList.remove("hidden");
    }
  });

  facultyAuthForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    facultyAuthError.classList.add("hidden");
    const username = facultyUserInput.value.trim();
    const password = facultyPassInput.value;
    try {
      const res = await apiPost("/api/faculty/auth", { username, password });
      resetClientRoleState();
      state.role = "faculty";
      state.facultyToken = res.token;
      state.facultyUser = res.faculty || { name: res.facultyName || "" };
      state.facultyName = res.facultyName || "";
      state.facultyRooms = Array.isArray(res.rooms) ? res.rooms : [];
      state.facultyLogs = Array.isArray(res.logs) ? res.logs : [];
      state.roomCode = res.roomCode || "";
      state.className = res.className || "";
      saveTabSession({
        role: "faculty",
        token: res.token,
        userId: res.faculty?.id || "",
        roomCode: state.roomCode
      });
      facultyPassInput.value = "";
      showScreen("faculty");
      if (res.roomCode) {
        connectStream(res.roomCode);
        await refreshServerInfo(res.roomCode).catch(() => {});
      } else {
        await refreshServerInfo().catch(() => {});
      }
      renderWorkspace();
    } catch (err) {
      facultyAuthError.textContent = err.message;
      facultyAuthError.classList.remove("hidden");
    }
  });

  adminLoginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    adminLoginError.classList.add("hidden");
    try {
      const res = await apiPost("/api/admin/login", {
        username: adminLoginUser.value.trim(),
        password: adminLoginPass.value
      });
      resetClientRoleState();
      state.role = "admin";
      state.adminToken = res.token;
      state.adminUser = res.admin;
      state.adminTab = "classes";
      state.adminViewMode = "main";
      state.selectedDeptId = "";
      state.selectedSectionId = "";
      state.studentFilterMode = "all";
      state.selectedFacDeptId = "";
      state.facultyFilterMode = "all";
      state.studentSearchQuery = "";
      state.studentSearchDept = "";
      state.studentSearchYear = "";
      state.studentSearchSemester = "";
      state.studentSearchSec = "";
      state.facultySearchQuery = "";
      state.facultySearchDept = "";
      state.facultySearchYear = "";
      state.facultySearchSemester = "";
      if (admStuSearch) admStuSearch.value = "";
      if (admStuSearchDept) admStuSearchDept.value = "";
      if (admStuSearchYear) admStuSearchYear.value = "";
      if (admStuSearchSemester) admStuSearchSemester.value = "";
      if (admStuSearchSec) admStuSearchSec.value = "";
      if (admFacSearch) admFacSearch.value = "";
      if (admFacSearchDept) admFacSearchDept.value = "";
      if (admFacSearchYear) admFacSearchYear.value = "";
      if (admFacSearchSemester) admFacSearchSemester.value = "";
      saveTabSession({
        role: "admin",
        token: res.token,
        userId: res.admin?.id || ""
      });
      adminLoginPass.value = "";
      showScreen("admin");
      await loadAdminDashboard();
      renderWorkspace();
    } catch (err) {
      adminLoginError.textContent = err.message;
      adminLoginError.classList.remove("hidden");
    }
  });

  adminSignupForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    adminSignupError.classList.add("hidden");
    try {
      const res = await apiPost("/api/admin/signup", {
        name: adminSignupName.value.trim(),
        username: adminSignupUser.value.trim(),
        password: adminSignupPass.value,
        setupKey: adminSignupSetupKey ? adminSignupSetupKey.value.trim() : ""
      });
      resetClientRoleState();
      state.role = "admin";
      state.adminToken = res.token;
      state.adminUser = res.admin;
      state.adminTab = "classes";
      state.adminViewMode = "main";
      state.selectedDeptId = "";
      state.selectedSectionId = "";
      state.studentFilterMode = "all";
      state.selectedFacDeptId = "";
      state.facultyFilterMode = "all";
      state.studentSearchQuery = "";
      state.studentSearchDept = "";
      state.studentSearchYear = "";
      state.studentSearchSemester = "";
      state.studentSearchSec = "";
      state.facultySearchQuery = "";
      state.facultySearchDept = "";
      state.facultySearchYear = "";
      state.facultySearchSemester = "";
      if (admStuSearch) admStuSearch.value = "";
      if (admStuSearchDept) admStuSearchDept.value = "";
      if (admStuSearchYear) admStuSearchYear.value = "";
      if (admStuSearchSemester) admStuSearchSemester.value = "";
      if (admStuSearchSec) admStuSearchSec.value = "";
      if (admFacSearch) admFacSearch.value = "";
      if (admFacSearchDept) admFacSearchDept.value = "";
      if (admFacSearchYear) admFacSearchYear.value = "";
      if (admFacSearchSemester) admFacSearchSemester.value = "";
      saveTabSession({
        role: "admin",
        token: res.token,
        userId: res.admin?.id || ""
      });
      adminSignupPass.value = "";
      showScreen("admin");
      await loadAdminDashboard();
      renderWorkspace();
      showToast("Admin account created");
    } catch (err) {
      adminSignupError.textContent = err.message;
      adminSignupError.classList.remove("hidden");
    }
  });

  async function performLogout() {
    const prevRole = state.role;
    const prevToken = prevRole === "admin"
      ? state.adminToken
      : (prevRole === "faculty" ? state.facultyToken : state.studentToken);
    if (prevRole) {
      const endpoint = prevRole === "admin"
        ? "/api/admin/logout"
        : (prevRole === "faculty" ? "/api/faculty/logout" : "/api/student/logout");
      const tokenPayload = prevRole === "admin"
        ? { adminToken: prevToken, role: "admin" }
        : (prevRole === "faculty" ? { facultyToken: prevToken, role: "faculty" } : { studentToken: prevToken, role: "student" });
      try {
        await apiPost(endpoint, tokenPayload);
      } catch (_) {}
    }
    clearSavedRoll();
    clearTabSession();
    resetClientRoleState();
    try {
      if (window.history && window.history.replaceState) {
        window.history.replaceState(null, "", window.location.pathname);
      }
    } catch (_) {}
    showScreen("gate");
  }

  if (btnLogout) {
    btnLogout.addEventListener("click", performLogout);
  }

  if (topbarBrand) {
    topbarBrand.style.cursor = "pointer";
    topbarBrand.title = "Log out and return to Spot Home";
    topbarBrand.addEventListener("click", performLogout);
  }

  if (reviewModalClose) {
    reviewModalClose.addEventListener("click", () => closeReviewPopup(true));
  }
  if (studentReviewModal) {
    studentReviewModal.addEventListener("click", (e) => {
      if (e.target === studentReviewModal) closeReviewPopup(true);
    });
  }

  // Student Review Events
  document.querySelectorAll("[data-star]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.review && state.review.myReview) return;
      state.selectedRating = Number(btn.dataset.star);
      reviewError.classList.add("hidden");
      renderStudentReview();
    });
  });

  document.querySelectorAll("[data-rtag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.review && state.review.myReview) return;
      const tag = btn.dataset.rtag;
      if (state.selectedReviewTags.has(tag)) state.selectedReviewTags.delete(tag);
      else state.selectedReviewTags.add(tag);
      renderStudentReview();
    });
  });

  studentReviewForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    reviewError.classList.add("hidden");
    if (state.review && state.review.myReview) {
      reviewError.textContent = "Feedback already submitted and locked.";
      reviewError.classList.remove("hidden");
      return;
    }
    if (!state.selectedRating) {
      reviewError.textContent = "Please tap 1 to 5 stars first.";
      reviewError.classList.remove("hidden");
      return;
    }
    btnSubmitReview.disabled = true;
    try {
      const res = await apiPost("/api/reviews", {
        roomCode: state.roomCode,
        rollNo: state.rollNo,
        rating: state.selectedRating,
        tags: Array.from(state.selectedReviewTags),
        comment: reviewComment.value.trim()
      });
      if (state.review && res.review) state.review.myReview = res.review;
      renderStudentReview();
      showToast("Feedback locked! Thanks for rating today's class.");
    } catch (err) {
      reviewError.textContent = err.message;
      reviewError.classList.remove("hidden");
      btnSubmitReview.disabled = false;
    }
  });

  if (stuSwitchRoomSelect) {
    stuSwitchRoomSelect.addEventListener("change", () => {
      if (stuSwitchRoomSelect.value && stuSwitchRoomInput) {
        stuSwitchRoomInput.value = stuSwitchRoomSelect.value;
      }
    });
  }

  if (stuSwitchRoomForm) {
    stuSwitchRoomForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (stuSwitchRoomError) stuSwitchRoomError.classList.add("hidden");
      const targetRoom = (stuSwitchRoomInput?.value || stuSwitchRoomSelect?.value || "").trim().toUpperCase();
      if (!targetRoom) {
        if (stuSwitchRoomError) {
          stuSwitchRoomError.textContent = "Enter or select a Room Code.";
          stuSwitchRoomError.classList.remove("hidden");
        }
        return;
      }
      try {
        const res = await apiPost("/api/student/switch-room", { roomCode: targetRoom });
        closeLiveStream();
        closeReviewPopup(false);
        state.roomCode = res.roomCode;
        state.className = res.className || "";
        if (state.studentUser) state.studentUser.roomCode = res.roomCode;
        saveTabSession({ roomCode: res.roomCode });
        state.items = [];
        state.resources = [];
        state.review = null;
        state.reviewPopupKey = null;
        state.reviewPopupDismissed = false;
        state.classEnded = false;
        state.sessionClosed = false;
        state.quiz = null;
        state.rectifiedAlertIds.clear();
        if (stuSwitchRoomInput) stuSwitchRoomInput.value = "";
        connectStream(res.roomCode);
        await refreshServerInfo(res.roomCode);
        renderWorkspace();
        showToast(`Switched to Room ${res.roomCode}`);
      } catch (err) {
        if (stuSwitchRoomError) {
          stuSwitchRoomError.textContent = err.message;
          stuSwitchRoomError.classList.remove("hidden");
        } else {
          showToast(err.message);
        }
      }
    });
  }

  // Student Composer Events
  btnTypeMistake.addEventListener("click", () => setPostType("mistake"));
  btnTypeDoubt.addEventListener("click", () => setPostType("doubt"));

  postInput.addEventListener("input", () => {
    charCount.textContent = `${postInput.value.length}/180`;
  });

  postInput.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      postForm.requestSubmit();
    }
  });

  postForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.roomCode) {
      postFeedback.textContent = "Join a classroom room above before sending.";
      return;
    }
    const text = postInput.value.trim();
    if (!text) {
      postFeedback.textContent = "Please write a brief note or tap a quick-fill chip above.";
      return;
    }
    sendBtn.disabled = true;
    try {
      await apiPost("/api/items", {
        roomCode: state.roomCode,
        clientId: state.clientId,
        rollNo: state.rollNo,
        type: state.postType,
        text
      });
      postInput.value = "";
      charCount.textContent = "0/180";
      postFeedback.textContent = "";
      showToast(state.postType === "mistake" ? "Sent privately to faculty" : "Doubt posted to class");
    } catch (err) {
      postFeedback.textContent = err.message;
    } finally {
      sendBtn.disabled = false;
    }
  });

  // Faculty Resource Sharing (File, Text, Notes)
  resFile.addEventListener("change", () => {
    const f = resFile.files[0];
    resFileLabel.textContent = f ? `${f.name} (${formatBytes(f.size)})` : "Attach File (max 5MB)";
  });

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Could not read file."));
      reader.readAsDataURL(file);
    });
  }

  resourceForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    resStatus.textContent = "";
    const file = resFile.files[0];
    const title = resTitle.value.trim();
    const noteText = resText.value.trim();

    if (!title && !noteText && !file) {
      resStatus.textContent = "Add a title, note, or file.";
      return;
    }
    if (file && file.size > 5 * 1024 * 1024) {
      resStatus.textContent = "File must be 5 MB or smaller.";
      return;
    }

    btnShareResource.disabled = true;
    try {
      let dataBase64 = "";
      let fileName = "";
      if (file) {
        dataBase64 = await readFileAsBase64(file);
        fileName = file.name;
      }
      await apiPost("/api/resources", {
        roomCode: state.roomCode,
        facultyToken: state.facultyToken,
        title,
        noteText,
        fileName,
        dataBase64
      });
      resTitle.value = "";
      resText.value = "";
      resFile.value = "";
      resFileLabel.textContent = "Attach File (max 5MB)";
      showToast("Shared with class");
    } catch (err) {
      resStatus.textContent = err.message;
    } finally {
      btnShareResource.disabled = false;
    }
  });

  // Faculty Post-Class Doubt Answering + AI Quiz Studio Navigation
  async function sendFacultyDoubtAnswer(itemId, btnEl) {
    const input = document.getElementById(`fac-reply-input-${itemId}`);
    const answerText = input ? input.value.trim() : "";
    if (!answerText) {
      showToast("Write an answer first");
      return;
    }
    if (btnEl) btnEl.disabled = true;
    try {
      await apiPost("/api/doubts/answer", {
        roomCode: state.roomCode,
        facultyToken: state.facultyToken,
        itemId,
        answerText
      });
      showToast("Answer sent to class & saved");
    } catch (err) {
      showToast(err.message);
    } finally {
      if (btnEl) btnEl.disabled = false;
    }
  }

  function openQuizStudio(role) {
    window.location.href = `/quiz?room=${encodeURIComponent(state.roomCode)}&role=${encodeURIComponent(role)}`;
  }

  btnOpenFacultyQuiz.addEventListener("click", () => openQuizStudio("faculty"));
  btnPodiumQuizStudio.addEventListener("click", () => openQuizStudio("faculty"));
  btnOpenStudentQuiz.addEventListener("click", () => openQuizStudio("student"));

  // Faculty Controls
  btnSoundToggle.addEventListener("click", () => {
    state.soundOn = !state.soundOn;
    btnSoundToggle.textContent = state.soundOn ? "Chime On" : "Chime Off";
    btnSoundToggle.classList.toggle("active", state.soundOn);
    if (state.soundOn) playAlertChime();
  });

  async function openQrModal() {
    await refreshServerInfo(state.roomCode);
    qrContainer.innerHTML = window.SpotQR.generateQrSvg(state.primaryUrl, 210);
    qrModal.classList.remove("hidden");
  }

  roomChip.addEventListener("click", openQrModal);

  btnCopyLink.addEventListener("click", async () => {
    await refreshServerInfo(state.roomCode);
    try {
      await navigator.clipboard.writeText(state.primaryUrl);
      showToast("Join link copied");
    } catch (_) {
      showToast("Copy the link manually from the box above");
    }
  });

  btnPauseMistakes.addEventListener("click", () => facultyControl("toggle_pause_mistakes"));
  btnPauseDoubts.addEventListener("click", () => facultyControl("toggle_pause_doubts"));
  btnClearResolved.addEventListener("click", () => facultyControl("clear_resolved"));
  if (btnCleanRoom) {
    btnCleanRoom.addEventListener("click", () => {
      if (window.confirm(`Clean all alerts, doubts, files, quiz, and reviews in room ${state.roomCode}?`)) {
        facultyControl("clean_room");
      }
    });
  }
  btnReviewToggle.addEventListener("click", () => {
    if (state.classEnded) return;
    facultyControl("end_class");
  });
  btnNewRoom.addEventListener("click", () => facultyControl("new_room"));
  btnQuickRectify.addEventListener("click", () => {
    if (btnQuickRectify.dataset.id) {
      updateItemStatus(btnQuickRectify.dataset.id, "resolved");
    }
  });

  qrClose.addEventListener("click", () => qrModal.classList.add("hidden"));
  qrModal.addEventListener("click", (e) => {
    if (e.target === qrModal) qrModal.classList.add("hidden");
  });

  btnFacStudents.addEventListener("click", () => {
    renderStudentsModal();
    studentsModal.classList.remove("hidden");
  });
  studentsClose.addEventListener("click", () => studentsModal.classList.add("hidden"));
  studentsModal.addEventListener("click", (e) => {
    if (e.target === studentsModal) studentsModal.classList.add("hidden");
  });

  // Admin Dashboard Forms
  admClassForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiPost("/api/admin/classes", {
        name: admClsName.value.trim(),
        facultyId: admClsFaculty.value,
        roomCode: admClsRoom.value.trim()
      });
      admClsName.value = "";
      admClsRoom.value = "";
      state.adminData = res.dashboard;
      state.defaultRoomCode = res.classSession.roomCode;
      renderAdminDashboard();
      showToast(`Session ${res.classSession.roomCode} created`);
    } catch (err) {
      showToast(err.message);
    }
  });

  if (admFacDeptSelect) {
    admFacDeptSelect.addEventListener("change", () => {
      const opt = admFacDeptSelect.options[admFacDeptSelect.selectedIndex];
      if (admFacDeptSelect.value && admFacDept && !admFacDept.value.trim()) {
        admFacDept.placeholder = opt ? opt.textContent : "Selected above";
      }
    });
  }

  admFacultyForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiPost("/api/admin/faculties", {
        name: admFacName.value.trim(),
        departmentId: admFacDeptSelect ? admFacDeptSelect.value : "",
        department: admFacDept.value.trim(),
        year: admFacYear ? admFacYear.value.trim() : "",
        semester: admFacSemester ? admFacSemester.value.trim() : "",
        username: admFacUser.value.trim(),
        password: admFacPass.value
      });
      admFacName.value = "";
      if (admFacDeptSelect) admFacDeptSelect.value = "";
      admFacDept.value = "";
      if (admFacYear) admFacYear.value = "";
      if (admFacSemester) admFacSemester.value = "";
      admFacUser.value = "";
      admFacPass.value = "";
      state.adminData = res.dashboard;
      renderAdminDashboard();
      showToast(`Added faculty ${res.faculty.name}`);
    } catch (err) {
      showToast(err.message);
    }
  });

  if (admFacDeptForm) {
    admFacDeptForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await apiPost("/api/admin/departments", {
          name: admFacDeptNameInput ? admFacDeptNameInput.value.trim() : "",
          code: admFacDeptCodeInput ? admFacDeptCodeInput.value.trim() : ""
        });
        if (admFacDeptNameInput) admFacDeptNameInput.value = "";
        if (admFacDeptCodeInput) admFacDeptCodeInput.value = "";
        state.selectedFacDeptId = res.department ? res.department.id : "";
        state.facultyFilterMode = "dept";
        state.adminData = res.dashboard;
        renderAdminDashboard();
        showToast(`Department ${res.department.name} added`);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  if (btnAdmFacFilterDept) {
    btnAdmFacFilterDept.addEventListener("click", () => {
      if (state.selectedFacDeptId) {
        state.facultyFilterMode = "dept";
        renderAdminDashboard();
      }
    });
  }

  if (btnAdmFacFilterAll) {
    btnAdmFacFilterAll.addEventListener("click", () => {
      state.facultyFilterMode = "all";
      renderAdminDashboard();
    });
  }

  function wireSearchInput(inputEl, onChange) {
    if (!inputEl) return;
    let lastUserActionAt = 0;
    const markUserAction = () => {
      lastUserActionAt = Date.now();
    };
    inputEl.addEventListener("keydown", markUserAction);
    inputEl.addEventListener("paste", markUserAction);
    inputEl.addEventListener("cut", markUserAction);

    const scrubAutofill = () => {
      const adminEmail = (state.adminUser?.username || "").toLowerCase();
      if (!adminEmail) return false;
      const cur = inputEl.value.trim().toLowerCase();
      if (cur === adminEmail && Date.now() - lastUserActionAt > 400) {
        inputEl.value = "";
        onChange("");
        return true;
      }
      return false;
    };

    inputEl.addEventListener("focus", () => {
      setTimeout(scrubAutofill, 30);
    });
    inputEl.addEventListener("input", (e) => {
      if (e && e.inputType === "insertReplacementText") {
        inputEl.value = "";
        onChange("");
        return;
      }
      if (scrubAutofill()) return;
      onChange(inputEl.value);
    });
  }

  wireSearchInput(admFacSearchDept, (val) => {
    state.facultySearchDept = val;
    renderAdminDashboard();
  });

  wireSearchInput(admFacSearchYear, (val) => {
    state.facultySearchYear = val;
    renderAdminDashboard();
  });

  wireSearchInput(admFacSearchSemester, (val) => {
    state.facultySearchSemester = val;
    renderAdminDashboard();
  });

  wireSearchInput(admFacSearch, (val) => {
    state.facultySearchQuery = val;
    renderAdminDashboard();
  });

  if (btnAdmFacSearchClear) {
    btnAdmFacSearchClear.addEventListener("click", () => {
      state.facultySearchDept = "";
      state.facultySearchYear = "";
      state.facultySearchSemester = "";
      state.facultySearchQuery = "";
      if (admFacSearchDept) admFacSearchDept.value = "";
      if (admFacSearchYear) admFacSearchYear.value = "";
      if (admFacSearchSemester) admFacSearchSemester.value = "";
      if (admFacSearch) {
        admFacSearch.value = "";
        admFacSearch.focus();
      }
      renderAdminDashboard();
    });
  }

  wireSearchInput(admStuSearchDept, (val) => {
    state.studentSearchDept = val;
    renderAdminDashboard();
  });

  wireSearchInput(admStuSearchYear, (val) => {
    state.studentSearchYear = val;
    renderAdminDashboard();
  });

  wireSearchInput(admStuSearchSemester, (val) => {
    state.studentSearchSemester = val;
    renderAdminDashboard();
  });

  wireSearchInput(admStuSearchSec, (val) => {
    state.studentSearchSec = val;
    renderAdminDashboard();
  });

  wireSearchInput(admStuSearch, (val) => {
    state.studentSearchQuery = val;
    renderAdminDashboard();
  });

  if (btnAdmStuSearchClear) {
    btnAdmStuSearchClear.addEventListener("click", () => {
      state.studentSearchDept = "";
      state.studentSearchYear = "";
      state.studentSearchSemester = "";
      state.studentSearchSec = "";
      state.studentSearchQuery = "";
      if (admStuSearchDept) admStuSearchDept.value = "";
      if (admStuSearchYear) admStuSearchYear.value = "";
      if (admStuSearchSemester) admStuSearchSemester.value = "";
      if (admStuSearchSec) admStuSearchSec.value = "";
      if (admStuSearch) {
        admStuSearch.value = "";
        admStuSearch.focus();
      }
      renderAdminDashboard();
    });
  }

  if (admInfoFacultyForm) {
    admInfoFacultyForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await apiPost("/api/admin/faculties", {
          name: admInfoFacName ? admInfoFacName.value.trim() : "",
          departmentId: state.selectedFacDeptId || "",
          department: admInfoFacDept ? admInfoFacDept.value.trim() : "",
          year: admInfoFacYear ? admInfoFacYear.value.trim() : "",
          semester: admInfoFacSemester ? admInfoFacSemester.value.trim() : "",
          username: admInfoFacUser ? admInfoFacUser.value.trim() : "",
          password: admInfoFacPass ? admInfoFacPass.value : ""
        });
        if (admInfoFacName) admInfoFacName.value = "";
        if (admInfoFacDept) admInfoFacDept.value = "";
        if (admInfoFacYear) admInfoFacYear.value = "";
        if (admInfoFacSemester) admInfoFacSemester.value = "";
        if (admInfoFacUser) admInfoFacUser.value = "";
        if (admInfoFacPass) admInfoFacPass.value = "";
        state.adminData = res.dashboard;
        renderAdminDashboard();
        showToast(`Added faculty ${res.faculty.name}`);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  if (admDeptForm) {
    admDeptForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await apiPost("/api/admin/departments", {
          name: admDeptNameInput ? admDeptNameInput.value.trim() : "",
          code: admDeptCodeInput ? admDeptCodeInput.value.trim() : ""
        });
        if (admDeptNameInput) admDeptNameInput.value = "";
        if (admDeptCodeInput) admDeptCodeInput.value = "";
        state.selectedDeptId = res.department ? res.department.id : "";
        state.selectedSectionId = "";
        state.studentFilterMode = "all";
        state.adminData = res.dashboard;
        renderAdminDashboard();
        showToast(`Department ${res.department.name} added`);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  if (admSectionForm) {
    admSectionForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.selectedDeptId) {
        showToast("Select a department first");
        return;
      }
      try {
        const res = await apiPost("/api/admin/sections", {
          departmentId: state.selectedDeptId,
          name: admSecNameInput ? admSecNameInput.value.trim() : "",
          year: admSecYearInput ? admSecYearInput.value.trim() : "",
          semester: admSecSemesterInput ? admSecSemesterInput.value.trim() : ""
        });
        if (admSecNameInput) admSecNameInput.value = "";
        if (admSecYearInput) admSecYearInput.value = "";
        if (admSecSemesterInput) admSecSemesterInput.value = "";
        state.selectedSectionId = res.section ? res.section.id : "";
        state.studentFilterMode = "section";
        state.adminData = res.dashboard;
        renderAdminDashboard();
        showToast(`Section ${res.section.name} added`);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  if (admSecSemesterForm) {
    admSecSemesterForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.selectedSectionId) {
        showToast("Select a section first");
        return;
      }
      const semester = admSecActiveSemester ? admSecActiveSemester.value.trim() : "";
      try {
        const res = await apiRequest(`/api/admin/sections/${encodeURIComponent(state.selectedSectionId)}`, "PUT", { semester });
        state.adminData = res.dashboard;
        renderAdminDashboard();
        showToast(res.section.semester ? `Updated section & students to ${res.section.semester}` : "Cleared semester for section & students");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  if (btnAdmStuFilterSection) {
    btnAdmStuFilterSection.addEventListener("click", () => {
      if (state.selectedSectionId) {
        state.studentFilterMode = "section";
        renderAdminDashboard();
      }
    });
  }

  if (btnAdmStuFilterAll) {
    btnAdmStuFilterAll.addEventListener("click", () => {
      state.studentFilterMode = "all";
      renderAdminDashboard();
    });
  }

  if (admSecStudentForm) {
    admSecStudentForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await apiPost("/api/admin/students", {
          rollNo: admSecStuRoll ? admSecStuRoll.value.trim() : "",
          name: admSecStuName ? admSecStuName.value.trim() : "",
          username: admSecStuUser ? admSecStuUser.value.trim() : "",
          password: admSecStuPass ? admSecStuPass.value : "",
          year: admSecStuYear ? admSecStuYear.value.trim() : "",
          semester: admSecStuSemester ? admSecStuSemester.value.trim() : "",
          roomCode: admSecStuRoom ? admSecStuRoom.value.trim().toUpperCase() : "",
          departmentId: state.selectedDeptId || "",
          sectionId: state.selectedSectionId || ""
        });
        if (admSecStuRoll) admSecStuRoll.value = "";
        if (admSecStuName) admSecStuName.value = "";
        if (admSecStuUser) admSecStuUser.value = "";
        if (admSecStuPass) admSecStuPass.value = "";
        if (admSecStuYear) admSecStuYear.value = "";
        if (admSecStuSemester) admSecStuSemester.value = "";
        if (admSecStuRoom) admSecStuRoom.value = "";
        state.adminData = res.dashboard;
        renderAdminDashboard();
        showToast(`Student ${res.student.rollNo} created`);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  if (btnAdmViewResets) {
    btnAdmViewResets.addEventListener("click", async () => {
      await openAdminInfoDashboard("info-students");
      if (admResetRequestsCard) {
        admResetRequestsCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
  }

  if (facRoomSelect) {
    facRoomSelect.addEventListener("change", () => {
      if (facRoomSelect.value && facJoinRoomInput) {
        facJoinRoomInput.value = facRoomSelect.value;
      }
    });
  }

  async function enterFacultyRoom(res, toastMsg) {
    closeLiveStream();
    state.roomCode = res.roomCode;
    state.className = res.className || "";
    if (Array.isArray(res.rooms)) state.facultyRooms = res.rooms;
    if (Array.isArray(res.logs)) state.facultyLogs = res.logs;
    state.items = [];
    state.resources = [];
    state.students = [];
    state.blockedRolls = [];
    saveTabSession({ roomCode: res.roomCode });
    connectStream(res.roomCode);
    await refreshServerInfo(res.roomCode).catch(() => {});
    renderWorkspace();
    if (toastMsg) showToast(toastMsg);
  }

  if (facJoinRoomForm) {
    facJoinRoomForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (facJoinRoomError) facJoinRoomError.classList.add("hidden");
      const targetRoom = (facJoinRoomInput?.value || facRoomSelect?.value || "").trim().toUpperCase();
      if (!targetRoom) {
        if (facJoinRoomError) {
          facJoinRoomError.textContent = "Enter or select a Room Code.";
          facJoinRoomError.classList.remove("hidden");
        }
        return;
      }
      try {
        const res = await apiPost("/api/faculty/join-room", { roomCode: targetRoom });
        if (facJoinRoomInput) facJoinRoomInput.value = "";
        await enterFacultyRoom(res, `Joined Room ${res.roomCode}`);
      } catch (err) {
        if (facJoinRoomError) {
          facJoinRoomError.textContent = err.message;
          facJoinRoomError.classList.remove("hidden");
        } else {
          showToast(err.message);
        }
      }
    });
  }

  if (facCreateRoomForm) {
    facCreateRoomForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (facCreateRoomError) facCreateRoomError.classList.add("hidden");
      const name = facNewRoomName ? facNewRoomName.value.trim() : "";
      const roomCode = facNewRoomCode ? facNewRoomCode.value.trim().toUpperCase() : "";
      if (!name || name.length < 2) {
        if (facCreateRoomError) {
          facCreateRoomError.textContent = "Enter a room / subject name.";
          facCreateRoomError.classList.remove("hidden");
        }
        return;
      }
      try {
        const res = await apiPost("/api/faculty/rooms", { name, roomCode });
        if (facNewRoomName) facNewRoomName.value = "";
        if (facNewRoomCode) facNewRoomCode.value = "";
        await enterFacultyRoom(res, `Created Room ${res.roomCode}`);
      } catch (err) {
        if (facCreateRoomError) {
          facCreateRoomError.textContent = err.message;
          facCreateRoomError.classList.remove("hidden");
        } else {
          showToast(err.message);
        }
      }
    });
  }

  if (btnFacRefreshLogs) {
    btnFacRefreshLogs.addEventListener("click", async () => {
      try {
        const qs = state.roomCode ? `?room=${encodeURIComponent(state.roomCode)}` : "";
        const res = await apiRequest(`/api/faculty/logs${qs}`, "GET");
        if (Array.isArray(res.rooms)) state.facultyRooms = res.rooms;
        if (Array.isArray(res.logs)) {
          state.facultyLogs = res.logs;
          renderWorkspace();
          showToast("Session log history refreshed");
        }
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function renderExtractorPreview() {
    if (!admExtPreviewList) return;
    const rows = state.extractorPreviewRows || [];
    if (rows.length === 0) {
      admExtPreviewList.innerHTML = `<div class="empty-box">No pending rows to import.</div>`;
      return;
    }
    admExtPreviewList.innerHTML = rows.map((r, idx) => {
      const isFaculty = r.entity_type === "faculty";
      const hasErr = Array.isArray(r.errors) && r.errors.length > 0;
      return `
        <article class="admin-card-item" data-ext-row="${idx}" style="${hasErr ? "border-color: var(--peach); background: rgba(251,146,60,0.06);" : ""}">
          <div class="admin-card-top" style="margin-bottom:8px;">
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
              <select data-ext-field="entity_type" style="width:120px;">
                <option value="student"${!isFaculty ? " selected" : ""}>Student</option>
                <option value="faculty"${isFaculty ? " selected" : ""}>Faculty</option>
              </select>
              ${hasErr
                ? `<span class="status-tag status-pending" title="${esc(r.errors.join("; "))}">${esc(r.errors[0])}</span>`
                : `<span class="thanks-tag">Ready to Save</span>`}
            </div>
            <button type="button" class="btn btn-soft btn-sm" data-ext-remove="${idx}">Remove</button>
          </div>
          <form autocomplete="off" data-no-submit="1" style="display:grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap:8px;">
            ${!isFaculty ? `<label class="field"><span>Roll No</span><input type="text" class="mono" data-ext-field="roll_no" value="${esc(r.roll_no || "")}" autocomplete="off" /></label>` : ""}
            <label class="field"><span>Name</span><input type="text" data-ext-field="name" value="${esc(r.name || "")}" autocomplete="off" /></label>
            <label class="field"><span>Username / Email</span><input type="text" data-ext-field="username" value="${esc(r.username || "")}" autocomplete="off" /></label>
            <label class="field"><span>Password</span><input type="text" data-ext-field="password" value="${esc(r.password || "")}" autocomplete="off" /></label>
            <label class="field"><span>Department</span><input type="text" data-ext-field="department" value="${esc(r.department || "")}" autocomplete="off" /></label>
            <label class="field"><span>Year</span><input type="text" list="spot-year-options" data-ext-field="year" value="${esc(r.year || "")}" autocomplete="off" /></label>
            <label class="field"><span>Semester (1/2)</span><input type="text" list="spot-semester-options" data-ext-field="semester" value="${esc(r.semester || "")}" autocomplete="off" /></label>
            ${!isFaculty ? `<label class="field"><span>Section</span><input type="text" data-ext-field="section" value="${esc(r.section || "")}" autocomplete="off" /></label>` : ""}
            ${!isFaculty ? `<label class="field"><span>Room (opt)</span><input type="text" class="mono" data-ext-field="room_code" value="${esc(r.room_code || "")}" autocomplete="off" /></label>` : ""}
          </form>
        </article>
      `;
    }).join("");

    admExtPreviewList.querySelectorAll("[data-ext-field]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const card = inp.closest("[data-ext-row]");
        const idx = Number(card.dataset.extRow);
        const field = inp.dataset.extField;
        state.extractorPreviewRows[idx][field] = inp.value;
        if (field === "entity_type") renderExtractorPreview();
      });
    });

    admExtPreviewList.querySelectorAll("[data-ext-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.extractorPreviewRows.splice(Number(btn.dataset.extRemove), 1);
        renderExtractorPreview();
      });
    });
  }

  if (admExtFile) {
    admExtFile.addEventListener("change", () => {
      const f = admExtFile.files[0];
      if (admExtFileLabel) {
        admExtFileLabel.textContent = f ? `Selected: ${f.name} (${formatBytes(f.size)})` : "Choose file or photo (max 10 MB)";
      }
      if (admExtImgPreview) {
        if (f && f.type && f.type.startsWith("image/")) {
          const reader = new FileReader();
          reader.onload = () => {
            admExtImgPreview.src = String(reader.result || "");
            admExtImgPreview.classList.remove("hidden");
          };
          reader.readAsDataURL(f);
        } else {
          admExtImgPreview.src = "";
          admExtImgPreview.classList.add("hidden");
        }
      }
    });
  }

  if (admExtractorForm) {
    admExtractorForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (admExtError) admExtError.classList.add("hidden");
      const file = admExtFile?.files?.[0] || null;
      const rawText = admExtRawText ? admExtRawText.value.trim() : "";
      if (!file && !rawText) {
        if (admExtError) {
          admExtError.textContent = "Choose a file or photo, or paste text to extract.";
          admExtError.classList.remove("hidden");
        }
        return;
      }
      if (file && file.size > 10 * 1024 * 1024) {
        if (admExtError) {
          admExtError.textContent = "File or photo must be 10 MB or smaller.";
          admExtError.classList.remove("hidden");
        }
        return;
      }
      if (btnAdmExtAnalyze) {
        btnAdmExtAnalyze.disabled = true;
        btnAdmExtAnalyze.textContent = "Analyzing & Extracting...";
      }
      try {
        let dataBase64 = "";
        let fileName = "";
        if (file) {
          dataBase64 = await readFileAsBase64(file);
          fileName = file.name;
        }
        const defaultDepartment = admExtDept ? admExtDept.value.trim() : "";
        const defaultYear = admExtYear ? admExtYear.value.trim() : "";
        const defaultSemester = admExtSemester ? admExtSemester.value.trim() : "";
        const defaultSection = admExtSec ? admExtSec.value.trim() : "";
        const res = await apiPost("/api/admin/extract", {
          fileName,
          dataBase64,
          rawText,
          targetType: admExtTarget ? admExtTarget.value : "auto",
          defaultDepartment,
          defaultYear,
          defaultSemester,
          autoFillCredentials: admExtAutofill ? admExtAutofill.checked : true,
          useAi: admExtAi ? admExtAi.checked : true
        });
        const val = res.validation || {};
        const rep = res.cleaning_report || {};
        const sum = val.summary || {};
        const merged = [
          ...(val.valid_students || []),
          ...(val.valid_faculties || []),
          ...(val.invalid_records || [])
        ].map((r) => ({
          ...r,
          year: r.year || defaultYear,
          semester: r.semester || defaultSemester,
          section: r.entity_type === "student" ? (r.section || defaultSection) : ""
        }));
        state.extractorPreviewRows = merged;
        if (admExtPreviewCard) admExtPreviewCard.classList.remove("hidden");
        if (admExtPreviewMeta) {
          admExtPreviewMeta.textContent = `Source: ${res.filename} · Format: ${res.file_format} · Engine: ${res.extraction_method}`;
        }
        if (admExtMetrics) {
          admExtMetrics.innerHTML = `
            <span class="review-summary-chip">Extracted: ${esc(Number(rep.total_raw) || 0)}</span>
            <span class="review-summary-chip">Normalized: ${esc(Number(rep.fields_normalized) || 0)}</span>
            <span class="review-summary-chip">Duplicates Removed: ${esc(Number(rep.duplicates_removed_count) || 0)}</span>
            <span class="review-summary-chip">Valid Students: ${esc(Number(sum.valid_students_count) || 0)}</span>
            <span class="review-summary-chip">Valid Faculties: ${esc(Number(sum.valid_faculties_count) || 0)}</span>
            ${sum.invalid_count ? `<span class="review-summary-chip">Needs Fix: ${esc(Number(sum.invalid_count) || 0)}</span>` : ""}
          `;
        }
        if (admExtWarnings) {
          const w = Array.isArray(res.warnings) ? res.warnings : [];
          admExtWarnings.textContent = w.join(" ");
          admExtWarnings.classList.toggle("hidden", w.length === 0);
        }
        if (admExtDlJson && res.output_files?.json) {
          admExtDlJson.href = res.output_files.json;
          admExtDlJson.dataset.authHref = res.output_files.json;
          admExtDlJson.classList.remove("hidden");
        }
        if (admExtDlCsv && res.output_files?.csv) {
          admExtDlCsv.href = res.output_files.csv;
          admExtDlCsv.dataset.authHref = res.output_files.csv;
          admExtDlCsv.classList.remove("hidden");
        }
        renderExtractorPreview();
        showToast(`Extracted ${merged.length} cleaned record(s)`);
      } catch (err) {
        if (admExtError) {
          admExtError.textContent = err.message;
          admExtError.classList.remove("hidden");
        } else {
          showToast(err.message);
        }
      } finally {
        if (btnAdmExtAnalyze) {
          btnAdmExtAnalyze.disabled = false;
          btnAdmExtAnalyze.textContent = "Analyze & Extract Data →";
        }
      }
    });
  }

  if (btnAdmExtCommit) {
    btnAdmExtCommit.addEventListener("click", async () => {
      if (!state.extractorPreviewRows.length) {
        showToast("No records to save.");
        return;
      }
      btnAdmExtCommit.disabled = true;
      try {
        const res = await apiPost("/api/admin/import-records", {
          records: state.extractorPreviewRows,
          defaultDepartment: admExtDept ? admExtDept.value.trim() : "",
          defaultYear: admExtYear ? admExtYear.value.trim() : "",
          defaultSemester: admExtSemester ? admExtSemester.value.trim() : "",
          defaultSection: admExtSec ? admExtSec.value.trim() : ""
        });
        state.adminData = res.dashboard;
        state.extractorPreviewRows = Array.isArray(res.rejected) ? res.rejected : [];
        renderExtractorPreview();
        renderAdminDashboard();
        let msg = `Saved ${res.insertedStudents || 0} student(s) and ${res.insertedFaculties || 0} faculty(s) to Spot DB.`;
        if (state.extractorPreviewRows.length > 0) {
          msg += ` ${state.extractorPreviewRows.length} row(s) need attention.`;
        }
        showToast(msg);
      } catch (err) {
        showToast(err.message);
      } finally {
        btnAdmExtCommit.disabled = false;
      }
    });
  }

  if (admExtDlJson) {
    admExtDlJson.addEventListener("click", async (e) => {
      e.preventDefault();
      if (!admExtDlJson.dataset.authHref) return;
      try {
        await downloadWithAuth(admExtDlJson.dataset.authHref, "extracted_records.json");
      } catch (err) {
        showToast(err.message);
      }
    });
  }
  if (admExtDlCsv) {
    admExtDlCsv.addEventListener("click", async (e) => {
      e.preventDefault();
      if (!admExtDlCsv.dataset.authHref) return;
      try {
        await downloadWithAuth(admExtDlCsv.dataset.authHref, "extracted_records.csv");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  admAssignForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiPost("/api/admin/assign-admin", {
        name: admNewName.value.trim(),
        collegeName: admNewCollege.value.trim(),
        username: admNewUser.value.trim(),
        password: admNewPass.value
      });
      admNewName.value = "";
      admNewCollege.value = "";
      admNewUser.value = "";
      admNewPass.value = "";
      state.adminData = res.dashboard;
      renderAdminDashboard();
      showToast("Admin added");
    } catch (err) {
      showToast(err.message);
    }
  });

  if (admChangeStuPassForm) {
    admChangeStuPassForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const stuId = admChgStuSelect ? admChgStuSelect.value : "";
      const newPassword = admChgStuPass ? admChgStuPass.value : "";
      if (!stuId) {
        showToast("Select a student first.");
        return;
      }
      if (!newPassword) {
        showToast("Enter the new password.");
        return;
      }
      try {
        const res = await apiPost(`/api/admin/students/${encodeURIComponent(stuId)}/reset-password`, { newPassword });
        if (admChgStuPass) admChgStuPass.value = "";
        state.adminData = res.dashboard;
        renderAdminDashboard();
        showToast("Student password changed successfully");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  if (admMailScope) {
    admMailScope.addEventListener("change", () => renderAdminMailSection());
  }
  if (admMailGroupDept) {
    admMailGroupDept.addEventListener("change", () => renderAdminMailSection());
  }
  [admMailGroupSec, admMailGroupYear, admMailGroupSemester].forEach((el) => {
    if (el) el.addEventListener("input", () => updateAdminMailRecipientPreview());
    if (el && el.tagName === "SELECT") el.addEventListener("change", () => updateAdminMailRecipientPreview());
  });
  if (admMailStuFilter) {
    admMailStuFilter.addEventListener("input", () => {
      state.adminMailFilter = admMailStuFilter.value;
      renderAdminMailChecklist();
    });
  }
  if (btnAdmMailSelectAll) {
    btnAdmMailSelectAll.addEventListener("click", () => {
      const students = state.adminData?.students || [];
      const q = (state.adminMailFilter || "").trim().toLowerCase();
      students
        .filter((s) => !q || `${s.rollNo} ${s.name} ${s.username} ${s.departmentName || ""}`.toLowerCase().includes(q))
        .forEach((s) => state.adminMailSelectedIds.add(s.id));
      renderAdminMailChecklist();
      updateAdminMailRecipientPreview();
    });
  }
  if (btnAdmMailClear) {
    btnAdmMailClear.addEventListener("click", () => {
      state.adminMailSelectedIds.clear();
      renderAdminMailChecklist();
      updateAdminMailRecipientPreview();
    });
  }
  if (btnAdmMailRefresh) {
    btnAdmMailRefresh.addEventListener("click", () => loadAdminMail());
  }
  if (admMailForm) {
    admMailForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (admMailStatus) admMailStatus.classList.add("hidden");
      const scope = admMailScope ? admMailScope.value : "all";
      const subject = admMailSubject ? admMailSubject.value.trim() : "";
      const body = admMailBody ? admMailBody.value.trim() : "";
      const payload = { scope, subject, body };
      if (scope === "group") {
        payload.departmentId = admMailGroupDept ? admMailGroupDept.value : "";
        payload.sectionId = admMailGroupSec ? admMailGroupSec.value : "";
        payload.year = admMailGroupYear ? admMailGroupYear.value.trim() : "";
        payload.semester = admMailGroupSemester ? admMailGroupSemester.value.trim() : "";
      } else if (scope === "selected") {
        payload.studentIds = Array.from(state.adminMailSelectedIds);
      }
      try {
        const res = await apiPost("/api/admin/mail", payload);
        if (admMailSubject) admMailSubject.value = "";
        if (admMailBody) admMailBody.value = "";
        if (state.adminData) {
          state.adminData.mailData = res.mailData;
          state.adminData.unreadMailCount = res.mailData.unreadCount;
          renderAdminMailSection();
        }
        const smtpNote = res.smtpSummary && res.smtpSummary.configured
          ? ` (SMTP sent ${res.smtpSummary.sent}/${res.smtpSummary.attempted})`
          : " (Delivered to student inbox)";
        if (admMailStatus) {
          admMailStatus.textContent = `Mail sent to ${res.recipientCount} student(s)${smtpNote}.`;
          admMailStatus.style.color = "var(--mint)";
          admMailStatus.classList.remove("hidden");
        }
        showToast(`Mail sent to ${res.recipientCount} student(s)`);
      } catch (err) {
        if (admMailStatus) {
          admMailStatus.textContent = err.message;
          admMailStatus.style.color = "var(--peach)";
          admMailStatus.classList.remove("hidden");
        }
        showToast(err.message);
      }
    });
  }

  if (btnStuMailRefresh) {
    btnStuMailRefresh.addEventListener("click", () => loadStudentMail());
  }
  if (stuMailForm) {
    stuMailForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (stuMailStatus) stuMailStatus.classList.add("hidden");
      const adminId = stuMailAdminSelect ? stuMailAdminSelect.value : "";
      const subject = stuMailSubject ? stuMailSubject.value.trim() : "";
      const body = stuMailBody ? stuMailBody.value.trim() : "";
      try {
        const res = await apiPost("/api/student/mail", { adminId, subject, body });
        if (stuMailSubject) stuMailSubject.value = "";
        if (stuMailBody) stuMailBody.value = "";
        state.studentMailData = res.mailData;
        renderStudentMail();
        if (stuMailStatus) {
          stuMailStatus.textContent = "Mail delivered to Admin Inbox.";
          stuMailStatus.style.color = "var(--mint)";
          stuMailStatus.classList.remove("hidden");
        }
        showToast("Mail sent to Admin");
      } catch (err) {
        if (stuMailStatus) {
          stuMailStatus.textContent = err.message;
          stuMailStatus.style.color = "var(--peach)";
          stuMailStatus.classList.remove("hidden");
        }
        showToast(err.message);
      }
    });
  }

  if (adminView) {
    adminView.addEventListener("submit", (e) => {
      if (e.target && e.target.dataset && e.target.dataset.noSubmit === "1") {
        e.preventDefault();
      }
    });
  }

  (async function init() {
    setPostType("mistake");
    // Strip any spoofed auth/id query parameters from direct URL navigation
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const safeRoom = (urlParams.get("room") || "").trim().toUpperCase();
      const sensitiveKeys = ["token", "adminToken", "facultyToken", "studentToken", "role", "userId", "adminId", "facultyId", "studentId", "screen"];
      if (sensitiveKeys.some((k) => urlParams.has(k)) && window.history && window.history.replaceState) {
        const cleanUrl = safeRoom ? `${window.location.pathname}?room=${encodeURIComponent(safeRoom)}` : window.location.pathname;
        window.history.replaceState(null, "", cleanUrl);
      }
    } catch (_) {}
    showScreen("gate");
    const tabSession = readTabSession();
    if (tabSession && tabSession.role && tabSession.token) {
      const priorRole = tabSession.role;
      try {
        if (tabSession.role === "student") {
          const meRes = await fetch("/api/student/me", {
            headers: { "X-Student-Token": tabSession.token },
            cache: "no-store"
          });
          if (meRes.ok) {
            const me = await meRes.json();
            if (me.ok && me.student) {
              state.role = "student";
              state.studentToken = tabSession.token;
              state.studentUser = me.student;
              state.rollNo = me.student.rollNo;
              const targetRoom = tabSession.roomCode && tabSession.roomCode === me.student.roomCode
                ? tabSession.roomCode
                : (me.student.roomCode || "");
              state.roomCode = targetRoom;
              state.className = me.student.className || "";
              saveTabSession({ userId: me.student.id, rollNo: me.student.rollNo, roomCode: targetRoom });
              showScreen("student");
              if (targetRoom) connectStream(targetRoom);
              await refreshServerInfo(targetRoom || undefined).catch(() => {});
              renderWorkspace();
              return;
            }
          }
        } else if (tabSession.role === "faculty") {
          const reqRoom = tabSession.roomCode ? `?room=${encodeURIComponent(tabSession.roomCode)}` : "";
          const meRes = await fetch(`/api/faculty/me${reqRoom}`, {
            headers: { "X-Faculty-Token": tabSession.token },
            cache: "no-store"
          });
          if (meRes.ok) {
            const me = await meRes.json();
            if (me.ok && me.faculty) {
              state.role = "faculty";
              state.facultyToken = tabSession.token;
              state.facultyUser = me.faculty;
              state.facultyName = me.faculty.name || "";
              state.facultyRooms = Array.isArray(me.rooms) ? me.rooms : [];
              state.facultyLogs = Array.isArray(me.logs) ? me.logs : [];
              state.roomCode = me.roomCode || "";
              state.className = me.className || "";
              saveTabSession({ userId: me.faculty.id, roomCode: state.roomCode });
              showScreen("faculty");
              if (state.roomCode) connectStream(state.roomCode);
              await refreshServerInfo(state.roomCode || undefined).catch(() => {});
              renderWorkspace();
              return;
            }
          }
        } else if (tabSession.role === "admin") {
          const meRes = await fetch("/api/admin/me", {
            headers: { "X-Admin-Token": tabSession.token },
            cache: "no-store"
          });
          if (meRes.ok) {
            const me = await meRes.json();
            if (me.ok && me.admin) {
              state.role = "admin";
              state.adminToken = tabSession.token;
              state.adminUser = me.admin;
              saveTabSession({ userId: me.admin.id });
              showScreen("admin");
              await loadAdminDashboard().catch(() => {});
              renderWorkspace();
              return;
            }
          }
        }
      } catch (_) {}
      handleSessionExpired(priorRole, "Your session expired. Please log in again.");
    }
    try {
      const info = await refreshServerInfo();
      if (info && info.roomCode) state.roomCode = info.roomCode;
    } catch (_) {}
  })();
})();

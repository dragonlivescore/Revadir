/**
 * Template HTML cho Dashboard, Trang Admin và các Modal Quản trị (lazy-load cùng admin-ui.js).
 */

export const DASHBOARD_VIEW_INNER_HTML = `
    <header class="sticky top-0 z-40 dragon-navbar backdrop-blur-md text-white">
      <div class="max-w-6xl mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-9 h-9 rounded-xl bg-white p-0.5 flex items-center justify-center shadow shrink-0 ring-1 ring-emerald-400/70 overflow-hidden">
            <img src="/logo-dragon.jpg" alt="Dragon Golf Links" class="w-full h-full object-contain" />
          </div>
          <div class="min-w-0">
            <div class="text-[10px] font-black tracking-[0.16em] uppercase text-emerald-300 truncate">DRAGON GOLF LINKS • SYSTEM ADMIN</div>
            <div class="text-xs sm:text-sm font-extrabold text-white truncate">Quản Lý Danh Sách Giải Đấu</div>
          </div>
        </div>
        <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button type="button" onclick="App.navigateToPortal()" class="px-3 py-2 rounded-xl text-xs font-bold bg-white/10 hover:bg-white/20 text-white border border-white/15 transition">
            ← Trang Chủ
          </button>
          <button type="button" onclick="App.logoutSystemAdmin()" class="px-3 py-2 rounded-xl text-xs font-extrabold bg-rose-600/90 hover:bg-rose-500 text-white transition">
            Đăng xuất
          </button>
        </div>
      </div>
    </header>

    <div class="max-w-6xl mx-auto px-3 sm:px-6 py-6 space-y-5">
      <div class="bg-white rounded-3xl border border-emerald-200/80 shadow-xs p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div class="space-y-1.5 min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[11px] font-black uppercase">
              ✓ Quản trị hệ thống (<span id="dashboard-admin-user">admin</span>)
            </span>
            <div id="dashboard-stats-pills" class="flex items-center gap-1.5 flex-wrap"></div>
          </div>
          <h1 class="text-xl sm:text-2xl font-black text-slate-900">Danh Sách Giải Đấu — Dragon Golf Links</h1>
          <p class="text-xs sm:text-sm text-slate-500">
            Mỗi giải chạy trên đường dẫn riêng (<code class="font-mono font-bold text-slate-700">/ten-giai</code>), độc lập hoàn toàn dữ liệu điểm số, PIN Caddie và sao lưu.
          </p>
        </div>

        <div class="flex items-center gap-2 flex-wrap shrink-0">
          <button type="button" onclick="App.openCreateTournamentModal()" class="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-gradient-to-r from-emerald-700 to-emerald-600 hover:from-emerald-800 hover:to-emerald-700 text-white text-sm font-black shadow-lg shadow-emerald-900/20 transition active:scale-95">
            <span class="text-base leading-none">+</span>
            <span>Tạo Giải Đấu Mới</span>
          </button>
          <button type="button" onclick="App.refreshSystemDashboard()" title="Tải lại danh sách từ Server" class="px-3.5 py-3 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-extrabold transition active:scale-95">
            ↻ Làm mới
          </button>
        </div>
      </div>

      <div id="dashboard-tournaments-list" class="grid grid-cols-1 lg:grid-cols-2 gap-4"></div>
    </div>
`;

export const ADMIN_VIEW_INNER_HTML = `
    <!-- Admin Header -->
    <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
      <div class="flex items-center gap-3 min-w-0">
        <div class="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-white p-1 border border-emerald-200 shadow-sm shrink-0 flex items-center justify-center overflow-hidden">
          <img src="/logo-dragon.jpg" alt="Dragon Golf Links" class="w-full h-full object-contain" />
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap mb-1">
            <div id="admin-header-eyebrow" class="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-emerald-800 bg-emerald-100 px-2.5 py-0.5 rounded-full">
              DRAGON GOLF LINKS • BAN TỔ CHỨC
            </div>
            <button type="button" id="admin-rtdb-presence-pill" onclick="App.openEngineModal()" title="Số thiết bị đang mở kết nối RTDB trực tiếp (Caddie & Admin)" class="hidden inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold tabular-nums border transition hover:brightness-95 active:scale-95"></button>
          </div>
          <h1 id="admin-header-title" class="text-xl sm:text-3xl font-black text-slate-900 truncate">Quản Trị Giải Đấu Dragon Golf Links</h1>
        </div>
      </div>

      <div class="flex items-center gap-2 flex-wrap">
        <button type="button" id="btn-admin-back-dashboard" onclick="App.openSystemDashboard()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-300 text-xs sm:text-sm font-extrabold shadow-xs transition active:scale-95">
          <span>← Danh sách giải đấu</span>
        </button>
        <button type="button" onclick="App.openNewTournamentWizard()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95">
          <span>🏆 Cấu Hình Giải</span>
        </button>
        <button type="button" id="btn-admin-global-lock-top" onclick="App.toggleGlobalScoringLock()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95">
          <span>🔒 Khóa Sửa Điểm Toàn Giải</span>
        </button>
        <button type="button" id="btn-admin-quick-engine" onclick="App.openEngineModal()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95">
          <span>⚡ Chuyển đổi DB</span>
        </button>
        <button type="button" id="btn-admin-ops-dashboard" onclick="App.openOpsDashboard()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95">
          <span>📡 Giám Sát Vận Hành</span>
          <span id="btn-admin-ops-badge" class="hidden px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums bg-emerald-500 text-slate-950"></span>
        </button>
        <button type="button" id="btn-admin-score-entry" onclick="App.openScoreEntry()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95">
          <span>⌨️ Nhập Điểm Tay</span>
        </button>
        <button type="button" id="btn-admin-audit-log" onclick="App.openAuditModal()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95">
          <span>📜 Audit &amp; Chốt Kết Quả</span>
          <span id="btn-admin-audit-badge" class="hidden px-1.5 py-0.5 rounded-full text-[10px] font-black border bg-white text-slate-900"></span>
        </button>
        <button type="button" id="btn-admin-official-export" onclick="App.openOfficialExportModal()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-sky-700 hover:bg-sky-800 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95">
          <span>📄 Xuất Kết Quả Word</span>
        </button>
        <button type="button" id="btn-admin-excel-results" onclick="App.downloadScoreResultsExcel()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95">
          <span>📊 Xuất excel kết quả điểm</span>
        </button>
        <button type="button" id="btn-admin-quick-add" onclick="App.quickAddRosterItem()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-blue-900 hover:bg-blue-800 text-amber-300 border border-amber-400/40 text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95">
          <span>+ Thêm Mới</span>
        </button>
        <button onclick="App.navigate('leaderboard')" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold shadow-sm transition">
          <span>← Bảng Xếp Hạng</span>
        </button>
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <!-- CỘT TRÁI: HỆ THỐNG CẤU HÌNH GIẢI MỚI, EXCEL, KHÓA, DB & BACKUP -->
      <div class="lg:col-span-5 space-y-2.5" id="admin-accordion-group">

        <!-- 1. THIẾT LẬP CƠ CẤU GIẢI ĐẤU MỚI & THỂ THỨC (STROKE PLAY / MATCH PLAY) -->
        <div id="admin-setup-card" class="bg-white rounded-2xl border-2 border-orange-400 shadow-sm overflow-hidden">
          <button type="button" onclick="App.toggleAdminAccordion('setup')" class="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-left bg-orange-50/40 hover:bg-orange-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 rounded-lg bg-orange-600 text-white flex items-center justify-center text-xs font-black shrink-0">🏆</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Thiết Lập Cơ Cấu Giải Đấu Mới / Thể Thức</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span id="acc-badge-setup" class="px-2 py-0.5 rounded-full text-[10px] font-black bg-orange-100 text-orange-900">Đa năng</span>
              <svg id="acc-chevron-setup" class="w-4 h-4 text-slate-500 transition-transform duration-200" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-setup" class="px-4 pb-4 pt-3 border-t border-orange-200/70">
            <div id="admin-setup-wizard-body"></div>
          </div>
        </div>

        <!-- 2. TẢI EXCEL MẪU ĐỘNG & NẠP DANH SÁCH GOLFER / CẶP ĐẤU -->
        <div class="bg-white rounded-2xl border-2 border-slate-200 shadow-sm overflow-hidden">
          <button type="button" onclick="App.toggleAdminAccordion('excel')" class="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 rounded-lg bg-emerald-700 text-white flex items-center justify-center text-xs font-black shrink-0">📊</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Excel Mẫu Động &amp; Nạp Danh Sách (.xlsx)</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800">.xlsx / .csv</span>
              <svg id="acc-chevron-excel" class="w-4 h-4 text-slate-500 transition-transform duration-200" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-excel" class="hidden px-4 pb-4 pt-3 border-t border-slate-100 space-y-3">
            <p class="text-xs text-slate-600 leading-relaxed">
              Hệ thống tự xuất <strong>File Excel Mẫu (.xlsx)</strong> khớp đúng thể thức giải đang chọn (Đấu Gậy hoặc Đối Kháng), tự kiểm tra trùng mã PIN và tự chia bảng theo khoảng HDC khi tải lên!
            </p>
            <button type="button" onclick="App.downloadDynamicExcelTemplate()" class="w-full flex items-center justify-between px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-extrabold shadow-sm transition text-left">
              <div>
                <div>1. Tải File Excel Mẫu Theo Thể Thức (.xlsx)</div>
                <div class="text-[11px] font-normal text-emerald-100">Kèm sẵn sheet Hướng dẫn &amp; dải hố hợp lệ của cụm sân</div>
              </div>
              <svg class="w-5 h-5 text-white shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
            </button>

            <label for="excel-roster-upload" class="cursor-pointer w-full flex items-center justify-between px-4 py-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 border-2 border-dashed border-emerald-400 text-emerald-950 text-sm font-extrabold transition text-left">
              <div>
                <div>2. Tải Lên File Excel / CSV Đã Điền</div>
                <div class="text-[11px] font-normal text-emerald-800">Hiển thị bảng Xem trước (Preview) trước khi lưu lên Server</div>
              </div>
              <svg class="w-5 h-5 text-emerald-700 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
              </svg>
            </label>
            <input id="excel-roster-upload" type="file" accept=".xlsx,.xls,.csv" onchange="App.handleExcelUpload(event)" class="hidden" />

            <button type="button" onclick="App.randomizeAllPins()" class="w-full flex items-center justify-between px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-bold transition text-left">
              <div>
                <div>🎲 Tạo Nhanh Mã PIN 4 Chữ Số Ngẫu Nhiên</div>
                <div class="text-[11px] font-normal text-slate-500">Sinh mã bí mật chống đoán cho tất cả Flight / Trận đấu</div>
              </div>
            </button>

            <div id="excel-import-preview" class="hidden pt-3 border-t border-slate-200"></div>
          </div>
        </div>

        <!-- 3. KHÓA SỬA ĐIỂM TOÀN GIẢI & TỰ ĐỘNG KHÓA -->
        <div id="admin-scoring-lock-card" class="bg-white rounded-2xl border-2 border-slate-200 shadow-sm overflow-hidden">
          <button type="button" onclick="App.toggleAdminAccordion('lock')" class="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 rounded-lg bg-rose-600 text-white flex items-center justify-center text-xs font-black shrink-0">🔒</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Khóa Sửa Điểm &amp; Tự Động Khóa</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span id="acc-badge-lock" class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-900">Đang mở</span>
              <svg id="acc-chevron-lock" class="w-4 h-4 text-slate-500 transition-transform duration-200" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-lock" class="hidden px-4 pb-4 pt-3 border-t border-slate-100">
            <div id="admin-scoring-lock-body"></div>
          </div>
        </div>

        <!-- 4. BẢO MẬT LỊCH ĐẤU NGÀY 2 (CHO MATCH PLAY 2 NGÀY) -->
        <div id="admin-day2-privacy-card" class="bg-white rounded-2xl border-2 border-slate-200 shadow-sm overflow-hidden">
          <button type="button" onclick="App.toggleAdminAccordion('day2')" class="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 rounded-lg bg-blue-900 text-amber-300 flex items-center justify-center text-xs font-black shrink-0">📅</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Bảo Mật Lịch Thi Đấu Ngày 2</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span id="admin-day2-status-pill" class="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-slate-900 text-amber-300">🔒 Giấu kín</span>
              <svg id="acc-chevron-day2" class="w-4 h-4 text-slate-500 transition-transform duration-200" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-day2" class="hidden px-4 pb-4 pt-3 border-t border-slate-100 space-y-3">
            <p id="admin-day2-status-desc" class="text-xs text-slate-600 leading-relaxed"></p>
            <button type="button" id="btn-toggle-day2-public" onclick="App.toggleDay2Public()" class="w-full py-2.5 px-4 rounded-xl bg-slate-900 text-amber-300 text-xs font-extrabold"></button>
          </div>
        </div>

        <!-- 5. SAO LƯU SERVER & KHÔI PHỤC (ROLLBACK) -->
        <div class="bg-white rounded-2xl border-2 border-slate-200 shadow-sm overflow-hidden">
          <button type="button" onclick="App.toggleAdminAccordion('backup')" class="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 rounded-lg bg-indigo-600 text-white flex items-center justify-center text-xs font-black shrink-0">☁️</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Sao Lưu &amp; Khôi Phục (Rollback)</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span id="acc-badge-backup" class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-800">An toàn</span>
              <svg id="acc-chevron-backup" class="w-4 h-4 text-slate-500 transition-transform duration-200" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-backup" class="hidden px-4 pb-4 pt-3 border-t border-slate-100 space-y-3">
            <button type="button" onclick="App.saveManualServerBackup()" class="w-full px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-extrabold text-left">
              ☁️ + Lưu Mốc Lên Server Ngay (Firestore / RTDB)
            </button>
            <button type="button" onclick="App.saveManualSnapshot()" class="w-full px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-extrabold text-left">
              📌 + Lưu Mốc Nhanh Trên Máy Này (0 tốn Quota)
            </button>

            <div class="grid grid-cols-2 gap-2">
              <button type="button" onclick="App.exportTournamentBackup()" class="px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-950 text-xs font-extrabold">
                ⬇ Tải Backup (.json)
              </button>
              <label for="backup-json-upload" class="cursor-pointer text-center px-3 py-2 rounded-xl bg-white hover:bg-indigo-50 border-2 border-dashed border-indigo-300 text-indigo-900 text-xs font-extrabold">
                ⬆ Nạp Backup (.json)
              </label>
              <input id="backup-json-upload" type="file" accept=".json,application/json" onchange="App.handleBackupFileUpload(event)" class="hidden" />
            </div>

            <div id="backup-restore-preview" class="hidden pt-2 border-t border-slate-200"></div>

            <div class="pt-3 border-t border-slate-200">
              <div class="flex items-center justify-between gap-2 mb-2">
                <span class="text-xs font-extrabold text-emerald-900 uppercase">☁️ Lịch Sử Server (<span id="server-backup-count">0</span>)</span>
                <button type="button" onclick="App.refreshServerBackups(false)" class="px-2.5 py-1 rounded-lg bg-emerald-100 hover:bg-emerald-200 text-emerald-900 text-[11px] font-extrabold">↻ Tải từ Server</button>
              </div>
              <div id="admin-server-backups-list" class="space-y-2 max-h-56 overflow-y-auto">
                <div class="text-center py-3 px-3 text-xs text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">Bấm "↻ Tải từ Server" khi cần xem bản lưu đám mây.</div>
              </div>
            </div>

            <div class="pt-3 border-t border-slate-200">
              <div class="text-xs font-extrabold text-slate-700 uppercase mb-2">Lịch Sử Máy Này (<span id="snapshot-count">0</span>)</div>
              <div id="admin-snapshots-list" class="space-y-2 max-h-48 overflow-y-auto"></div>
            </div>
          </div>
        </div>

        <!-- 6. CÔNG CỤ BTC -->
        <div class="bg-white rounded-2xl border-2 border-slate-200 shadow-sm overflow-hidden">
          <button type="button" onclick="App.toggleAdminAccordion('tools')" class="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center text-xs font-black shrink-0">🧰</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Công Cụ BTC (Zalo PIN, Giả Lập Test, Reset)</span>
            </div>
            <svg id="acc-chevron-tools" class="w-4 h-4 text-slate-500 transition-transform duration-200 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
              <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
            </svg>
          </button>
          <div id="acc-panel-tools" class="hidden px-4 pb-4 pt-3 border-t border-slate-100 space-y-2.5">
            <button type="button" onclick="App.copyPinSummary()" class="w-full px-4 py-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-bold text-left">
              <div>📋 Copy Bảng Mã PIN Phát Caddie (Zalo)</div>
              <div class="text-[11px] font-normal text-slate-500">Kèm danh sách Golfer &amp; Link vào thẳng màn hình Caddie</div>
            </button>

            <button type="button" onclick="App.loadSimulatedScores()" class="w-full px-4 py-3 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-950 text-xs sm:text-sm font-bold text-left">
              <div>🧪 Chạy Thử Điểm Giả Lập (Test Leaderboard &amp; TV Mode)</div>
              <div class="text-[11px] font-normal text-blue-800">Tự tạo dữ liệu thử để kiểm tra giao diện &amp; giải thưởng</div>
            </button>

            <button type="button" onclick="App.resetScoresOnly()" class="w-full px-4 py-3 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-950 text-xs sm:text-sm font-bold text-left">
              <div>🔄 Reset Toàn Bộ Điểm Về 0 (Giữ Golfer &amp; PIN)</div>
              <div class="text-[11px] font-normal text-amber-800">Xóa sạch điểm thử trước giờ Tee-off chính thức</div>
            </button>
          </div>
        </div>
      </div>

      <!-- CỘT PHẢI: THÊM / SỬA THỦ CÔNG GIỜ CHÓT & DANH SÁCH FLIGHTS / TRẬN ĐẤU -->
      <div class="lg:col-span-7 space-y-6">

        <!-- A. CỘT PHẢI CHO ĐẤU GẬY (STROKE PLAY FLIGHTS) -->
        <div id="admin-stroke-roster-col" class="hidden space-y-6">
          <div id="admin-stroke-flight-form-card" class="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
            <div id="admin-stroke-flight-form-body"></div>
          </div>

          <div class="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-base font-extrabold text-slate-900">Danh Sách Nhóm Đấu (<span id="admin-flights-count">0 Flight</span>)</h2>
                <button type="button" id="btn-toggle-flight-pins" onclick="App.toggleAdminPinsVisibility()" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold">
                  <span>👁 Hiện mã PIN</span>
                </button>
              </div>
              <div id="admin-flight-course-tabs" class="hidden inline-flex p-1 rounded-xl bg-slate-100 text-xs font-bold"></div>
            </div>
            <div id="admin-flights-list" class="space-y-3"></div>
          </div>
        </div>

        <!-- B. CỘT PHẢI CHO ĐỐI KHÁNG (MATCH PLAY MATCHES) -->
        <div id="admin-match-roster-col" class="space-y-6">
          <div id="admin-match-form-card" class="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
            <div class="flex items-center justify-between gap-2 mb-4">
              <h2 class="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <span class="w-7 h-7 rounded-lg bg-orange-100 text-orange-700 flex items-center justify-center text-sm font-black">⚔️</span>
                <span id="admin-match-form-title">Thêm / Sửa Trận Đấu Đối Kháng</span>
              </h2>
              <button id="btn-cancel-edit-match" type="button" onclick="App.resetMatchForm()" class="hidden text-xs font-bold text-slate-600 hover:text-slate-900 px-2.5 py-1 rounded-lg bg-slate-100">Hủy sửa</button>
            </div>

            <form id="admin-match-form" onsubmit="App.saveAdminMatch(event)" class="space-y-4">
              <input type="hidden" id="edit-match-id" value="" />

              <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div id="wrap-input-match-day">
                  <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Ngày đấu</label>
                  <select id="input-match-day" onchange="App.onMatchDayChange()" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 focus:border-orange-500 outline-none text-sm font-bold bg-white">
                    <option value="1">Ngày 1</option>
                    <option value="2">Ngày 2</option>
                    <option id="opt-match-day-3" value="3">Ngày 3</option>
                  </select>
                </div>

                <div>
                  <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Thể thức</label>
                  <select id="input-match-format" onchange="App.onMatchFormatChange()" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 focus:border-orange-500 outline-none text-sm font-bold bg-white">
                    <option value="4B">Fourball (4B)</option>
                    <option value="SM">Single Match (SM)</option>
                  </select>
                </div>

                <div>
                  <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Số trận (#)</label>
                  <input id="input-match-number" type="number" min="1" max="99" required class="w-full px-3 py-2.5 rounded-xl border border-slate-300 focus:border-orange-500 outline-none text-sm font-mono font-bold" />
                </div>

                <div>
                  <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Mã Trận (PIN)</label>
                  <input id="input-match-pin" type="text" required placeholder="VD: 1001" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 focus:border-orange-500 outline-none text-sm font-mono font-black uppercase" />
                </div>
              </div>

              <!-- Team A Players -->
              <div class="p-3.5 rounded-xl bg-orange-50/70 border border-orange-200 space-y-2.5">
                <div class="flex items-center justify-between">
                  <span class="text-xs font-black uppercase tracking-wide text-orange-700" id="form-label-team-a">ĐỘI A</span>
                  <span id="preview-hdc-a" class="text-xs font-extrabold text-orange-900 bg-orange-200/70 px-2 py-0.5 rounded-md tabular-nums">Tổng HDC: 0</span>
                </div>
                <div class="grid grid-cols-12 gap-2">
                  <div class="col-span-8 sm:col-span-9">
                    <input id="input-a1-name" type="text" required placeholder="Tên Golfer 1 (Đội A)" class="w-full px-3 py-2 rounded-lg border border-orange-200 bg-white text-sm font-semibold outline-none" />
                  </div>
                  <div class="col-span-4 sm:col-span-3">
                    <input id="input-a1-hdc" type="number" step="1" min="-10" max="60" required placeholder="HDC" oninput="App.updateUpPreview()" class="w-full px-2.5 py-2 rounded-lg border border-orange-200 bg-white text-sm font-mono font-bold text-center outline-none" />
                  </div>
                </div>
                <div id="row-a2" class="grid grid-cols-12 gap-2">
                  <div class="col-span-8 sm:col-span-9">
                    <input id="input-a2-name" type="text" placeholder="Tên Golfer 2 (Đội A - 4B)" class="w-full px-3 py-2 rounded-lg border border-orange-200 bg-white text-sm font-semibold outline-none" />
                  </div>
                  <div class="col-span-4 sm:col-span-3">
                    <input id="input-a2-hdc" type="number" step="1" min="-10" max="60" placeholder="HDC" oninput="App.updateUpPreview()" class="w-full px-2.5 py-2 rounded-lg border border-orange-200 bg-white text-sm font-mono font-bold text-center outline-none" />
                  </div>
                </div>
              </div>

              <!-- Team B Players -->
              <div class="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200 space-y-2.5">
                <div class="flex items-center justify-between">
                  <span class="text-xs font-black uppercase tracking-wide text-blue-900" id="form-label-team-b">ĐỘI B</span>
                  <span id="preview-hdc-b" class="text-xs font-extrabold text-blue-950 bg-blue-200/70 px-2 py-0.5 rounded-md tabular-nums">Tổng HDC: 0</span>
                </div>
                <div class="grid grid-cols-12 gap-2">
                  <div class="col-span-8 sm:col-span-9">
                    <input id="input-b1-name" type="text" required placeholder="Tên Golfer 1 (Đội B)" class="w-full px-3 py-2 rounded-lg border border-blue-200 bg-white text-sm font-semibold outline-none" />
                  </div>
                  <div class="col-span-4 sm:col-span-3">
                    <input id="input-b1-hdc" type="number" step="1" min="-10" max="60" required placeholder="HDC" oninput="App.updateUpPreview()" class="w-full px-2.5 py-2 rounded-lg border border-blue-200 bg-white text-sm font-mono font-bold text-center outline-none" />
                  </div>
                </div>
                <div id="row-b2" class="grid grid-cols-12 gap-2">
                  <div class="col-span-8 sm:col-span-9">
                    <input id="input-b2-name" type="text" placeholder="Tên Golfer 2 (Đội B - 4B)" class="w-full px-3 py-2 rounded-lg border border-blue-200 bg-white text-sm font-semibold outline-none" />
                  </div>
                  <div class="col-span-4 sm:col-span-3">
                    <input id="input-b2-hdc" type="number" step="1" min="-10" max="60" placeholder="HDC" oninput="App.updateUpPreview()" class="w-full px-2.5 py-2 rounded-lg border border-blue-200 bg-white text-sm font-mono font-bold text-center outline-none" />
                  </div>
                </div>
              </div>

              <!-- UP Chấp Preview + Manual Override -->
              <div class="p-3.5 rounded-xl bg-amber-50 border border-amber-300 space-y-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div class="text-[11px] font-bold uppercase tracking-wide text-amber-800">Tự động tính chấp theo cấu hình giải</div>
                    <div id="preview-up-formula" class="text-xs text-amber-900/80 mt-0.5"></div>
                  </div>
                  <div id="preview-up-badge" class="px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-xs sm:text-sm font-black text-slate-800">Đánh đồng (0 UP)</div>
                </div>
                <div class="pt-2 border-t border-amber-200/80 flex flex-wrap items-center justify-between gap-2">
                  <span class="text-xs font-bold text-amber-950">Chỉnh tay UP Chấp (nếu BTC chốt riêng):</span>
                  <div class="flex items-center gap-1.5">
                    <select id="input-starting-up-side" onchange="App.onManualUpChange()" class="px-2.5 py-1.5 rounded-lg border border-amber-300 bg-white text-xs font-bold text-slate-800 outline-none">
                      <option value="0">Đánh đồng (0)</option>
                      <option value="A">Đội A được chấp (+)</option>
                      <option value="B">Đội B được chấp (+)</option>
                    </select>
                    <input id="input-starting-up-val" type="number" step="0.5" min="0" max="10" value="0" oninput="App.onManualUpChange()" class="w-16 px-2 py-1.5 rounded-lg border border-amber-300 bg-white text-xs font-mono font-black text-center outline-none" />
                    <button type="button" onclick="App.resetManualUpToAuto()" class="px-2.5 py-1.5 rounded-lg bg-amber-200/80 hover:bg-amber-300 text-amber-950 text-[11px] font-extrabold">Tự động</button>
                  </div>
                </div>
              </div>

              <!-- Cụm sân, Hố xuất phát & Giờ Tee-off -->
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Cụm sân thi đấu</label>
                  <select id="input-match-course" onchange="App.onMatchCourseChange()" class="w-full px-3 py-2.5 rounded-xl border border-emerald-400 bg-emerald-50/40 text-sm font-extrabold text-emerald-950 outline-none focus:border-orange-500">
                    <option value="AB">Sân AB (Hố 1–18)</option>
                    <option value="BC">Sân BC (Hố 10–27)</option>
                    <option value="CA">Sân CA (Hố 19–27 &amp; 1–9)</option>
                  </select>
                </div>
                <div>
                  <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Hố xuất phát</label>
                  <select id="input-match-starthole" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold bg-white outline-none"></select>
                </div>
                <div>
                  <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Giờ Tee-off</label>
                  <input id="input-match-teetime" type="text" placeholder="12:00 / 06:30" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold outline-none" />
                </div>
              </div>

              <button type="submit" id="btn-submit-match" class="w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-sm shadow-sm transition">+ Lưu Trận Đấu</button>
            </form>
          </div>

          <div class="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-base font-extrabold text-slate-900">Danh Sách Trận Đấu (<span id="admin-matches-count">0</span>)</h2>
                <button type="button" id="btn-toggle-admin-pins" onclick="App.toggleAdminPinsVisibility()" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold">
                  <span>👁 Hiện mã trận</span>
                </button>
              </div>
              <div class="inline-flex p-1 rounded-xl bg-slate-100 text-xs font-bold" id="admin-day-tabs">
                <button type="button" onclick="App.setAdminDayFilter('1')" data-aday="1" class="admin-day-tab px-3 py-1.5 rounded-lg transition">Ngày 1</button>
                <button type="button" onclick="App.setAdminDayFilter('2')" data-aday="2" class="admin-day-tab px-3 py-1.5 rounded-lg transition">Ngày 2</button>
                <button type="button" onclick="App.setAdminDayFilter('all')" data-aday="all" class="admin-day-tab px-3 py-1.5 rounded-lg transition">Tất cả</button>
              </div>
            </div>
            <div id="admin-matches-list" class="space-y-2.5"></div>
          </div>
        </div>

      </div>
    </div>
`;

export const ADMIN_MODALS_HTML = `
  <div id="modal-engine-switch" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4" onclick="if(event.target === this) App.closeEngineModal()">
    <div class="modal-panel w-full max-w-lg bg-white rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[92vh] flex flex-col">
      <div class="bg-[#07111e] px-5 sm:px-6 py-4 text-white flex items-center justify-between shrink-0">
        <div>
          <span class="text-[11px] font-bold uppercase tracking-wider text-emerald-300">LỐI TẮT BAN TỔ CHỨC (ALT + D)</span>
          <h3 class="text-base sm:text-lg font-black mt-0.5">Chuyển Đổi Firestore ⇄ Firebase Realtime DB</h3>
        </div>
        <button type="button" onclick="App.closeEngineModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition">✕</button>
      </div>
      <div id="modal-engine-body" class="p-4 sm:p-5 overflow-y-auto"></div>
    </div>
  </div>

  <!-- MODAL: DASHBOARD GIÁM SÁT VẬN HÀNH GIẢI ĐẤU (P0.1) -->
  <div id="modal-ops-dashboard" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target === this) App.closeOpsDashboard()">
    <div class="modal-panel w-full max-w-5xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[94vh] flex flex-col">
      <div class="bg-[#051814] px-5 sm:px-6 py-4 text-white flex items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="min-w-0">
          <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">DRAGON GOLF LINKS • GIÁM SÁT VẬN HÀNH TRỰC TIẾP</span>
          <h3 class="text-base sm:text-lg font-black mt-0.5 truncate">Dashboard Giám Sát Giải Đấu</h3>
          <p id="ops-modal-subtitle" class="text-[11px] text-slate-300 truncate mt-0.5">Đang tải dữ liệu vận hành...</p>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <button type="button" onclick="App.refreshOpsDashboard()" class="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-extrabold text-emerald-200 border border-white/15 transition">
            ↻ Làm mới
          </button>
          <button type="button" onclick="App.closeOpsDashboard()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition">✕</button>
        </div>
      </div>
      <div id="modal-ops-body" class="p-4 sm:p-6 overflow-y-auto bg-slate-50/70 space-y-4"></div>
    </div>
  </div>

  <!-- MODAL: AUDIT LOG & CHỐT KẾT QUẢ CHÍNH THỨC (P0.2) -->
  <div id="modal-audit-log" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target === this) App.closeAuditModal()">
    <div class="modal-panel w-full max-w-4xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[94vh] flex flex-col">
      <div class="bg-[#051814] px-5 sm:px-6 py-4 text-white flex items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="min-w-0">
          <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">DRAGON GOLF LINKS • AUDIT LOG &amp; CHỐT KẾT QUẢ</span>
          <h3 class="text-base sm:text-lg font-black mt-0.5 truncate">Nhật Ký Thay Đổi Điểm &amp; Chốt Kết Quả</h3>
          <p id="audit-modal-subtitle" class="text-[11px] text-slate-300 truncate mt-0.5">Đang tải dữ liệu...</p>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <button type="button" onclick="App.refreshAuditLogs()" class="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-extrabold text-emerald-200 border border-white/15 transition">
            ↻ Làm mới
          </button>
          <button type="button" onclick="App.closeAuditModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition">✕</button>
        </div>
      </div>
      <div id="modal-audit-body" class="p-4 sm:p-6 overflow-y-auto bg-slate-50/70 space-y-4"></div>
    </div>
  </div>

  <!-- MODAL: PREVIEW & XUẤT KẾT QUẢ CHÍNH THỨC WORD (.DOCX) (P1.5) -->
  <div id="modal-official-export" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target === this) App.closeOfficialExportModal()">
    <div class="modal-panel w-full max-w-5xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[94vh] flex flex-col">
      <div class="bg-[#051814] px-5 sm:px-6 py-4 text-white flex flex-wrap items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="min-w-0">
          <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">DRAGON GOLF LINKS • EXPORT KẾT QUẢ CHÍNH THỨC</span>
          <h3 class="text-base sm:text-lg font-black mt-0.5 truncate">Xem Trước &amp; Xuất File Word (.docx)</h3>
          <p id="official-export-subtitle" class="text-[11px] text-slate-300 truncate mt-0.5">Đang chuẩn bị bản xem trước...</p>
        </div>
        <div class="flex items-center gap-2 shrink-0 flex-wrap">
          <button type="button" onclick="App.printOfficialExportPreview()" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-extrabold text-white border border-white/15 transition">
            🖨 In / PDF
          </button>
          <button type="button" onclick="App.downloadOfficialExportWord()" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs sm:text-sm font-black shadow-sm transition active:scale-95">
            📥 Tải File Word (.docx)
          </button>
          <button type="button" onclick="App.closeOfficialExportModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition">✕</button>
        </div>
      </div>
      <div id="modal-official-export-body" class="p-4 sm:p-6 overflow-y-auto bg-slate-50/70 space-y-4"></div>
    </div>
  </div>

  <!-- ======================================================================
       MODAL 4: ĐĂNG NHẬP QUẢN TRỊ HỆ THỐNG (FIREBASE AUTH EMAIL/PASSWORD)
       ====================================================================== -->
  <div id="modal-system-login" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4" onclick="if(event.target === this) App.closeSystemLoginModal()">
    <div class="modal-panel w-full max-w-sm bg-white rounded-3xl shadow-2xl overflow-hidden border border-slate-200">
      <div class="bg-[#051814] px-6 py-5 text-white flex items-center justify-between gap-3 border-b border-emerald-400/20">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-xl bg-white p-0.5 shrink-0 ring-1 ring-emerald-400/60 overflow-hidden">
            <img src="/logo-dragon.jpg" alt="Dragon Golf Links" class="w-full h-full object-contain" />
          </div>
          <div class="min-w-0">
            <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">DRAGON GOLF LINKS</span>
            <h3 class="text-lg font-black mt-0.5 truncate">Đăng Nhập Quản Trị</h3>
          </div>
        </div>
        <button type="button" onclick="App.closeSystemLoginModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white shrink-0 transition">✕</button>
      </div>

      <form onsubmit="App.submitSystemLogin(event)" class="p-6 space-y-4">
        <p class="text-xs sm:text-sm text-slate-600 leading-relaxed">
          Đăng nhập tài khoản Quản trị hệ thống (Firebase Authentication) để quản lý giải đấu và cấu hình bảng điểm.
        </p>

        <div class="space-y-3">
          <div>
            <label for="sys-login-username" class="block text-xs font-bold text-slate-600 uppercase mb-1">Email / Tài khoản Quản trị</label>
            <input id="sys-login-username" type="text" autocomplete="username" required value="admin" placeholder="admin@dragon-livescore.local"
              class="w-full px-3.5 py-2.5 rounded-xl border-2 border-slate-300 focus:border-emerald-600 focus:ring-4 focus:ring-emerald-100 outline-none text-sm font-bold text-slate-900" />
          </div>
          <div>
            <label for="sys-login-password" class="block text-xs font-bold text-slate-600 uppercase mb-1">Mật khẩu</label>
            <input id="sys-login-password" type="password" autocomplete="current-password" required placeholder="Nhập mật khẩu quản trị..."
              class="w-full px-3.5 py-2.5 rounded-xl border-2 border-slate-300 focus:border-emerald-600 focus:ring-4 focus:ring-emerald-100 outline-none text-sm font-mono font-bold text-slate-900" />
          </div>
          <p id="sys-login-error" class="hidden text-xs font-bold text-rose-600 text-center"></p>
        </div>

        <button id="btn-sys-login-submit" type="submit" class="w-full py-3 rounded-2xl bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold text-sm sm:text-base shadow-lg shadow-emerald-900/20 transition active:scale-[0.98]">
          Đăng Nhập Hệ Thống
        </button>
      </form>
    </div>
  </div>

  <!-- ======================================================================
       MODAL 5: TẠO GIẢI ĐẤU MỚI HOÀN TOÀN ĐỘC LẬP (TỪ VIEW-DASHBOARD)
       ====================================================================== -->
  <div id="modal-create-tournament" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target === this) App.closeCreateTournamentModal()">
    <div class="modal-panel w-full max-w-3xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[94vh] flex flex-col">
      <div class="bg-[#051814] px-5 sm:px-6 py-4 text-white flex items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-xl bg-white p-0.5 shrink-0 ring-1 ring-emerald-400/60 overflow-hidden">
            <img src="/logo-dragon.jpg" alt="Dragon Golf Links" class="w-full h-full object-contain" />
          </div>
          <div class="min-w-0">
            <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">DRAGON GOLF LINKS • KHỞI TẠO GIẢI MỚI</span>
            <h3 class="text-base sm:text-lg font-black mt-0.5 truncate">Tạo Giải Đấu Mới Độc Lập</h3>
          </div>
        </div>
        <button type="button" onclick="App.closeCreateTournamentModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white shrink-0 transition">✕</button>
      </div>
      <div id="create-tournament-modal-body" class="p-4 sm:p-6 overflow-y-auto"></div>
    </div>
  </div>
`;

export const SCORE_ENTRY_VIEW_INNER_HTML = `
  <!-- Thanh đỉnh cố định của Trang Nhập Điểm Tay -->
  <header class="sticky top-0 z-30 bg-gradient-to-r from-[#051814] to-[#0b3b2e] text-white border-b border-emerald-400/25 shadow-md">
    <div class="px-3 sm:px-5 h-14 flex items-center justify-between gap-3">
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-9 h-9 rounded-xl bg-white p-0.5 shrink-0 ring-1 ring-emerald-400/70 overflow-hidden">
          <img src="/logo-dragon.jpg" alt="Dragon Golf Links" class="w-full h-full object-contain" />
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span id="se-topbar-format" class="px-2 py-0.5 rounded-full bg-emerald-500/25 border border-emerald-400/40 text-emerald-200 text-[10px] font-black uppercase tracking-wider">Đấu Gậy</span>
            <span id="se-topbar-progress" class="px-2.5 py-0.5 rounded-full text-[11px] font-black tabular-nums bg-white/10 text-amber-200 border border-white/15">0/0 nhóm đủ 18 hố</span>
            <span id="se-topbar-conn" class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-white/10 text-[10px] font-bold text-slate-200"></span>
          </div>
          <h1 id="se-topbar-title" class="text-xs sm:text-sm font-black text-white truncate mt-0.5">Nhập Điểm Tay</h1>
        </div>
      </div>

      <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <button type="button" onclick="App.scoreEntryToggleHelp()" class="px-2.5 py-1.5 rounded-lg bg-sky-600/90 hover:bg-sky-500 text-white text-xs font-extrabold transition">
          ? Phím tắt
        </button>
        <button type="button" onclick="App.closeScoreEntry('admin')" class="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-extrabold border border-white/15 transition">
          ← Quản trị
        </button>
        <button type="button" onclick="App.closeScoreEntry('leaderboard')" class="px-3 py-1.5 rounded-lg bg-slate-900/80 hover:bg-slate-900 text-amber-300 text-xs font-extrabold border border-amber-400/30 transition">
          Bảng Xếp Hạng
        </button>
      </div>
    </div>
  </header>

  <!-- Không gian làm việc 2 cột toàn màn hình -->
  <div class="flex-1 min-h-0 flex flex-col lg:flex-row">
    <!-- CỘT TRÁI: TÌM KIẾM TỨC THỜI & DANH SÁCH FLIGHT -->
    <aside id="se-sidebar" class="w-full lg:w-[300px] xl:w-[325px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-300 flex flex-col lg:h-[calc(100vh-3.5rem)] lg:sticky lg:top-14">
      <div class="p-3 border-b border-slate-200 bg-slate-50/90 space-y-2 shrink-0">
        <div class="relative">
          <span class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">🔎</span>
          <input id="se-search-input" type="text" autocomplete="off" autocorrect="off" spellcheck="false"
            placeholder="Tìm tên golfer, số nhóm, VGA… (Ctrl+K)"
            class="w-full pl-8 pr-8 py-2 rounded-xl border-2 border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 bg-white text-xs sm:text-sm font-bold text-slate-900 outline-none transition" />
          <button id="se-search-clear" type="button" onclick="App.scoreEntryClearSearch()" aria-label="Xóa tìm kiếm"
            class="hidden absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-200 flex items-center justify-center text-xs font-black transition">✕</button>
        </div>
        <div id="se-sidebar-filters" class="space-y-1"></div>
      </div>

      <div id="se-sidebar-list" class="flex-1 overflow-y-auto p-2.5 space-y-2.5 max-h-64 lg:max-h-none"></div>
    </aside>

    <!-- CỘT PHẢI: BẢNG NHẬP ĐIỂM 18 HỐ & THANH LƯU CỐ ĐỊNH ĐÁY -->
    <main id="se-main" class="flex-1 min-w-0 flex flex-col">
      <div class="flex-1 p-3 sm:p-5 space-y-3 w-full max-w-[1220px] mx-auto">
        <div id="se-flight-header" class="bg-white rounded-xl border border-slate-300 px-3.5 py-2.5 shadow-xs"></div>
        <div id="se-lock-banner"></div>
        <div id="se-help-panel"></div>
        <div id="se-grid"></div>
        <div id="se-reason-bar"></div>
      </div>

      <footer id="se-footer" class="sticky bottom-0 z-20 bg-[#dcd8cf]/95 backdrop-blur-sm border-t border-slate-400 px-3 sm:px-5 py-2.5 flex items-center justify-between gap-2 flex-wrap"></footer>
    </main>
  </div>
`;

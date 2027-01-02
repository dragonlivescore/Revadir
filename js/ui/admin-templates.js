/**
 * Template HTML cho Dashboard, Trang Admin và các Modal Quản trị (lazy-load cùng admin-ui.js).
 */

export const DASHBOARD_VIEW_INNER_HTML = `
    <header class="sticky top-0 z-40 dragon-navbar backdrop-blur-md text-white">
      <div class="max-w-6xl mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-10 h-10 flex items-center justify-center shrink-0 overflow-hidden">
            <img src="/logo-livescore-mark.png" alt="Dragon Golf Links Live Score" class="w-full h-full object-contain" />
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
            <span>Tạo giải đấu mới</span>
          </button>
          <button type="button" onclick="App.recoverDashboardTournaments()" title="Quét PocketBase/RTDB & bộ nhớ máy để khôi phục giải bị thiếu khỏi danh sách" class="px-3.5 py-3 rounded-2xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-xs sm:text-sm font-extrabold transition active:scale-95">
            🔎 Khôi phục giải cũ
          </button>
          <button type="button" onclick="App.recoverTournamentByManualSlug()" title="Nhập đường dẫn (slug) của giải cũ vẫn mở được để đưa lại vào Dashboard" class="px-3 py-3 rounded-2xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs sm:text-sm font-bold transition active:scale-95">
            🔗 Nhập slug cũ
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
    <!-- Admin Header (3 tầng: Điều hướng/Trạng thái -> Tiêu đề giải -> Thanh thao tác) -->
    <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-3.5 sm:p-4 mb-5 space-y-3">
      <!-- Tầng 1: Điều hướng & Chip trạng thái -->
      <div class="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
        <div class="flex items-center gap-3 flex-wrap">
          <button type="button" id="btn-admin-back-dashboard" onclick="App.openSystemDashboard()" class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition">
            <span>← Danh sách giải đấu</span>
          </button>
          <span class="text-slate-300 select-none" aria-hidden="true">|</span>
          <button type="button" onclick="App.navigate('leaderboard')" class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-bold text-emerald-800 hover:text-emerald-950 hover:bg-emerald-50 transition">
            <span>Bảng Xếp Hạng ↗</span>
          </button>
        </div>

        <div class="flex items-center gap-1.5 flex-wrap">
          <button type="button" id="admin-rtdb-presence-pill" onclick="App.openEngineModal()" title="Số thiết bị đang mở kết nối RTDB trực tiếp (Caddie & Admin)" class="hidden inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold tabular-nums border transition hover:brightness-95 active:scale-95"></button>
          <button type="button" id="btn-admin-global-lock-top" onclick="App.toggleGlobalScoringLock()" title="Đang mở sửa điểm — bấm để khóa sửa điểm toàn giải" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 transition active:scale-95 whitespace-nowrap shrink-0">
            <span>🔓 Đang mở</span>
          </button>
        </div>
      </div>

      <!-- Tiêu đề giải đấu (chỉ hiển thị tên giải tại 1 vị trí duy nhất) -->
      <div class="flex items-center gap-3 min-w-0">
        <div class="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-white p-1 border border-emerald-200 shadow-xs shrink-0 flex items-center justify-center overflow-hidden">
          <img src="/logo-dragon.jpg" alt="Dragon Golf Links" class="w-full h-full object-contain" />
        </div>
        <div class="min-w-0 flex-1">
          <div id="admin-header-eyebrow" class="inline-flex items-center gap-1.5 text-[10px] sm:text-[11px] font-extrabold uppercase tracking-wider text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full mb-1">
            DRAGON GOLF LINKS • BAN TỔ CHỨC
          </div>
          <h1 id="admin-header-title" class="text-lg sm:text-2xl font-black text-slate-900 truncate">Quản Trị Giải Đấu Dragon Golf Links</h1>
        </div>
      </div>

      <!-- Tầng 2 & 3: Hành động chính (tối đa 3 nút xanh) & Vận hành / Xuất file (cuộn ngang trên mobile) -->
      <div class="flex items-center gap-1.5 sm:gap-2 overflow-x-auto no-scrollbar pb-0.5 sm:flex-wrap pt-1">
        <button type="button" id="btn-admin-score-entry" onclick="App.openScoreEntry()" class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs transition active:scale-95 whitespace-nowrap shrink-0">
          <span>⌨️ Nhập Điểm Tay</span>
        </button>
        <button type="button" id="btn-admin-scorecard-scan" onclick="App.openScorecardScanModal()" class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold shadow-xs transition active:scale-95 whitespace-nowrap shrink-0">
          <span>📷 Quét Thẻ Đối Chiếu</span>
        </button>
        <button type="button" id="btn-admin-audit-log" onclick="App.openAuditModal()" class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs transition active:scale-95 whitespace-nowrap shrink-0">
          <span>📜 Audit &amp; Chốt Kết Quả</span>
          <span id="btn-admin-audit-badge" class="hidden px-1.5 py-0.5 rounded-full text-[10px] font-black border bg-white text-slate-900"></span>
        </button>
        <button type="button" id="btn-admin-official-export" onclick="App.openOfficialExportModal()" class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs transition active:scale-95 whitespace-nowrap shrink-0">
          <span>📄 Xuất Kết Quả Word</span>
        </button>
        <button type="button" id="btn-admin-html-export" onclick="App.openHtmlExportModal()" class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold shadow-xs transition active:scale-95 whitespace-nowrap shrink-0">
          <span>🌐 Xuất Kết Quả HTML</span>
        </button>

        <span class="hidden sm:inline-block w-px h-6 bg-slate-200 mx-0.5 shrink-0" aria-hidden="true"></span>

        <button type="button" id="btn-admin-export-roster" data-action="export-roster-excel" onclick="App.exportGolferRosterExcel({ includePins: true })" class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-bold transition active:scale-95 whitespace-nowrap shrink-0">
          <span>📥 Tải DS Golfer (.xlsx)</span>
        </button>
        <button type="button" id="btn-admin-ops-dashboard" onclick="App.openOpsDashboard()" class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-bold transition active:scale-95 whitespace-nowrap shrink-0">
          <span>📡 Giám Sát Vận Hành</span>
          <span id="btn-admin-ops-badge" class="hidden px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums bg-emerald-500 text-slate-950"></span>
        </button>
        <button type="button" id="btn-admin-preflight" onclick="App.openPreflightModal()" class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-bold transition active:scale-95 whitespace-nowrap shrink-0">
          <span>🩺 Kiểm tra trước giải</span>
          <span id="btn-admin-preflight-badge" class="hidden px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums bg-emerald-500 text-slate-950"></span>
        </button>
        <button type="button" id="btn-admin-quick-add" onclick="App.quickAddRosterItem()" class="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-bold transition active:scale-95 whitespace-nowrap shrink-0">
          <span>+ Thêm Flight</span>
        </button>
        <button type="button" onclick="App.openNewTournamentWizard()" class="lg:hidden inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-bold transition active:scale-95 whitespace-nowrap shrink-0">
          <span>🏆 Cấu Hình Giải</span>
        </button>
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <!-- CỘT TRÁI: THIẾT LẬP & VẬN HÀNH (Mobile xếp sau để khu làm việc hiện ngay màn hình đầu) -->
      <div class="lg:col-span-5 order-2 lg:order-1 space-y-2.5" id="admin-accordion-group">
        <div class="text-[11px] font-extrabold uppercase tracking-wider text-slate-400 px-1">Thiết lập</div>

        <!-- 1. THIẾT LẬP GIẢI & THỂ THỨC -->
        <div id="admin-setup-card" data-acc-card="setup" class="bg-white rounded-2xl border-2 border-slate-200 shadow-xs overflow-hidden transition">
          <button type="button" data-acc-header="setup" onclick="App.toggleAdminAccordion('setup')" class="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 inline-flex items-center justify-center text-[24px] leading-none shrink-0" aria-hidden="true">🏆</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Thiết lập giải &amp; thể thức</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span id="acc-badge-setup" class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap shrink-0">Đa năng</span>
              <svg id="acc-chevron-setup" class="w-4 h-4 text-slate-500 transition-transform duration-200 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-setup" class="hidden px-4 pb-4 pt-3 border-t border-slate-100">
            <div id="admin-setup-wizard-body"></div>
          </div>
        </div>

        <!-- 2. IMPORT / EXPORT EXCEL -->
        <div data-acc-card="excel" class="bg-white rounded-2xl border-2 border-slate-200 shadow-xs overflow-hidden transition">
          <button type="button" data-acc-header="excel" onclick="App.toggleAdminAccordion('excel')" class="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 inline-flex items-center justify-center text-[24px] leading-none shrink-0" aria-hidden="true">📊</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Import / Export Excel</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 whitespace-nowrap shrink-0">.xlsx / .csv</span>
              <svg id="acc-chevron-excel" class="w-4 h-4 text-slate-500 transition-transform duration-200 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-excel" class="hidden px-4 pb-4 pt-3 border-t border-slate-100 space-y-3">
            <label for="smart-golfer-roster-upload" id="btn-excel-smart-roster-upload" ondragover="App.handleSmartRosterDragOver(event)" ondragleave="App.handleSmartRosterDragLeave(event)" ondrop="App.handleSmartRosterDrop(event)" class="cursor-pointer w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white text-sm font-extrabold shadow-xs transition text-left">
              <div>
                <div>📤 Upload danh sách golfer</div>
                <div class="text-[11px] font-normal text-indigo-100">Chọn hoặc kéo thả file gốc BTC (.xlsx, .xls, .csv) — tự nhận diện cột, đọc ô gộp Fly/Hố, trống HDC → Sys36</div>
              </div>
              <svg class="w-5 h-5 text-white shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
              </svg>
            </label>
            <input id="smart-golfer-roster-upload" type="file" accept=".xlsx,.xls,.csv" onchange="App.handleSmartRosterUpload(event)" class="hidden" />
            <p class="text-xs text-slate-600 leading-relaxed">
              Xuất <strong>File Excel Mẫu (.xlsx)</strong> hoặc tải danh sách Golfer hiện tại xuống sửa rồi nạp lại vào giải.
            </p>
            <button type="button" onclick="App.downloadDynamicExcelTemplate()" class="w-full flex items-center justify-between px-4 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-extrabold shadow-xs transition text-left">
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

            <div class="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2">
              <button type="button" id="btn-excel-export-roster" data-action="export-roster-excel" onclick="App.exportGolferRosterExcel()" class="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-900 text-xs sm:text-sm font-extrabold transition text-left">
                <span>📥 Tải Danh Sách Golfer Hiện Tại (.xlsx)</span>
              </button>
              <p class="text-[11px] text-slate-500 leading-relaxed">
                Danh sách thật của giải (đã gồm Flight, PIN do hệ thống điền). Sửa xong có thể tải lên lại ở bước 2.
              </p>
              <label class="inline-flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer select-none">
                <input id="opt-export-roster-hide-pins" type="checkbox" class="w-3.5 h-3.5 rounded accent-amber-600" />
                <span>Ẩn mã PIN (chỉ để in/gửi, KHÔNG dùng để nạp lại)</span>
              </label>
            </div>

            <button type="button" id="btn-admin-excel-results" onclick="App.downloadScoreResultsExcel()" class="w-full flex items-center justify-between px-4 py-3 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-extrabold shadow-xs transition text-left">
              <div>
                <div>📊 Xuất excel kết quả điểm (.xlsx)</div>
                <div class="text-[11px] font-normal text-teal-100">Xuất bảng tổng hợp Gross, Net, Hạng, Giải thưởng &amp; Đồng đội</div>
              </div>
              <svg class="w-5 h-5 text-white shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
            </button>

            <button type="button" onclick="App.randomizeAllPins()" class="w-full flex items-center justify-between px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-bold transition text-left">
              <div>
                <div>🎲 Tạo Nhanh Mã PIN 4 Chữ Số Ngẫu Nhiên</div>
                <div class="text-[11px] font-normal text-slate-500">Sinh mã bí mật chống đoán cho tất cả Flight / Trận đấu</div>
              </div>
            </button>

            <div id="excel-import-preview" class="hidden pt-3 border-t border-slate-200"></div>
          </div>
        </div>

        <div class="text-[11px] font-extrabold uppercase tracking-wider text-slate-400 px-1 pt-2">Vận hành</div>

        <!-- 2B. DÒNG THÔNG BÁO CHẠY NGANG (LIVE MARQUEE / HOLE-IN-ONE) -->
        <div id="admin-marquee-card" data-acc-card="marquee" class="bg-white rounded-2xl border-2 border-slate-200 shadow-xs overflow-hidden transition">
          <button type="button" data-acc-header="marquee" onclick="App.toggleAdminAccordion('marquee')" class="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 inline-flex items-center justify-center text-[24px] leading-none shrink-0" aria-hidden="true">📢</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Thông báo chạy ngang</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span id="acc-badge-marquee" class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 whitespace-nowrap shrink-0">Đang tắt</span>
              <svg id="acc-chevron-marquee" class="w-4 h-4 text-slate-500 transition-transform duration-200 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-marquee" class="hidden px-4 pb-4 pt-3 border-t border-slate-100">
            <div id="admin-marquee-body"></div>
          </div>
        </div>

        <!-- 3. KHÓA SỬA ĐIỂM -->
        <div id="admin-scoring-lock-card" data-acc-card="lock" class="bg-white rounded-2xl border-2 border-slate-200 shadow-xs overflow-hidden transition">
          <button type="button" data-acc-header="lock" onclick="App.toggleAdminAccordion('lock')" class="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 inline-flex items-center justify-center text-[24px] leading-none shrink-0" aria-hidden="true">🔒</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Khóa sửa điểm</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span id="acc-badge-lock" class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-900 whitespace-nowrap shrink-0">Đang mở</span>
              <svg id="acc-chevron-lock" class="w-4 h-4 text-slate-500 transition-transform duration-200 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-lock" class="hidden px-4 pb-4 pt-3 border-t border-slate-100">
            <div id="admin-scoring-lock-body"></div>
          </div>
        </div>

        <!-- 4. BẢO MẬT LỊCH ĐẤU NGÀY 2 (CHO MATCH PLAY NHIỀU NGÀY) -->
        <div id="admin-day2-privacy-card" data-acc-card="day2" class="bg-white rounded-2xl border-2 border-slate-200 shadow-xs overflow-hidden transition">
          <button type="button" data-acc-header="day2" onclick="App.toggleAdminAccordion('day2')" class="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 inline-flex items-center justify-center text-[24px] leading-none shrink-0" aria-hidden="true">📅</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Lịch đấu Ngày 2</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span id="admin-day2-status-pill" class="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-slate-900 text-amber-300 whitespace-nowrap shrink-0">🔒 Giấu kín</span>
              <svg id="acc-chevron-day2" class="w-4 h-4 text-slate-500 transition-transform duration-200 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-day2" class="hidden px-4 pb-4 pt-3 border-t border-slate-100 space-y-3">
            <p id="admin-day2-status-desc" class="text-xs text-slate-600 leading-relaxed"></p>
            <button type="button" id="btn-toggle-day2-public" onclick="App.toggleDay2Public()" class="w-full py-2.5 px-4 rounded-xl bg-slate-900 text-amber-300 text-xs font-extrabold"></button>
          </div>
        </div>

        <!-- 5. SAO LƯU & KHÔI PHỤC -->
        <div data-acc-card="backup" class="bg-white rounded-2xl border-2 border-slate-200 shadow-xs overflow-hidden transition">
          <button type="button" data-acc-header="backup" onclick="App.toggleAdminAccordion('backup')" class="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 inline-flex items-center justify-center text-[24px] leading-none shrink-0" aria-hidden="true">☁️</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Sao lưu &amp; khôi phục</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span id="acc-badge-backup" class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 whitespace-nowrap shrink-0">An toàn</span>
              <svg id="acc-chevron-backup" class="w-4 h-4 text-slate-500 transition-transform duration-200 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>
          <div id="acc-panel-backup" class="hidden px-4 pb-4 pt-3 border-t border-slate-100 space-y-3">
            <button type="button" onclick="App.saveManualServerBackup()" class="w-full px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-extrabold text-left">
              ☁️ + Lưu Mốc Lên Server Ngay (PocketBase / RTDB)
            </button>
            <button type="button" onclick="App.saveManualSnapshot()" class="w-full px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs sm:text-sm font-extrabold text-left">
              📌 + Lưu Mốc Nhanh Trên Máy Này (0 tốn Quota)
            </button>

            <div class="grid grid-cols-2 gap-2">
              <button type="button" onclick="App.exportTournamentBackup()" class="px-3 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-300 text-slate-800 text-xs font-extrabold">
                ⬇ Tải Backup (.json)
              </button>
              <label for="backup-json-upload" class="cursor-pointer text-center px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border-2 border-dashed border-slate-300 text-slate-800 text-xs font-extrabold">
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
              <div class="flex items-center justify-between gap-2 mb-2">
                <span class="text-xs font-extrabold text-slate-700 uppercase">Lịch Sử Máy Này (<span id="snapshot-count">0</span>)</span>
                <span class="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">Tự lưu mỗi 15p khi LIVE • 0 tốn Firebase</span>
              </div>
              <div id="admin-snapshots-list" class="space-y-2 max-h-48 overflow-y-auto"></div>
            </div>
          </div>
        </div>

        <!-- 6. CÔNG CỤ BTC (chứa Chuyển đổi DB, Zalo PIN, Giả lập Test, Reset) -->
        <div data-acc-card="tools" class="bg-white rounded-2xl border-2 border-slate-200 shadow-xs overflow-hidden transition">
          <button type="button" data-acc-header="tools" onclick="App.toggleAdminAccordion('tools')" class="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-7 h-7 inline-flex items-center justify-center text-[24px] leading-none shrink-0" aria-hidden="true">🧰</span>
              <span class="text-sm font-extrabold text-slate-900 truncate">Công cụ BTC</span>
            </div>
            <svg id="acc-chevron-tools" class="w-4 h-4 text-slate-500 transition-transform duration-200 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
              <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
            </svg>
          </button>
          <div id="acc-panel-tools" class="hidden px-4 pb-4 pt-3 border-t border-slate-100 space-y-2.5">
            <button type="button" id="btn-admin-tools-preflight" onclick="App.openPreflightModal()" class="w-full px-4 py-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-950 text-xs sm:text-sm font-bold text-left">
              <div>🩺 Kiểm tra trước giải (Preflight)</div>
              <div class="text-[11px] font-normal text-emerald-800">Rà soát 10 hạng mục HDC, ID, Cụm sân, PIN, Parity, Backup, Edge &amp; SW</div>
            </button>

            <button type="button" id="btn-admin-copy-tv-link" onclick="App.copyTvModeLink()" class="w-full px-4 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-white text-xs sm:text-sm font-bold text-left">
              <div>📺 Sao chép link TV Mode (?tv=1)</div>
              <div class="text-[11px] font-normal text-slate-300">Mở thẳng màn hình TV tự phóng to, tự cuộn &amp; luân phiên bảng đấu</div>
            </button>

            <button type="button" id="btn-admin-quick-engine" onclick="App.openEngineModal()" class="w-full px-4 py-3 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 text-xs sm:text-sm font-bold text-left">
              <span>⚡ Chuyển đổi DB</span>
            </button>

            <button type="button" onclick="App.copyPinSummary()" class="w-full px-4 py-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-bold text-left">
              <div>📋 Copy Bảng Mã PIN Phát Caddie (Zalo)</div>
              <div class="text-[11px] font-normal text-slate-500">Kèm danh sách Golfer &amp; Link vào thẳng màn hình Caddie</div>
            </button>

            <button type="button" onclick="App.loadSimulatedScores()" class="w-full px-4 py-3 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-800 text-xs sm:text-sm font-bold text-left">
              <div>🧪 Chạy Thử Điểm Giả Lập (Test Leaderboard &amp; TV Mode)</div>
              <div class="text-[11px] font-normal text-slate-500">Tự tạo dữ liệu thử để kiểm tra giao diện &amp; giải thưởng</div>
            </button>

            <button type="button" onclick="App.resetScoresOnly()" class="w-full px-4 py-3 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-xs sm:text-sm font-bold text-left">
              <div>🔄 Reset Toàn Bộ Điểm Về 0 (Giữ Golfer &amp; PIN)</div>
              <div class="text-[11px] font-normal text-amber-800">Xóa sạch điểm thử trước giờ Tee-off chính thức</div>
            </button>
          </div>
        </div>
      </div>

      <!-- CỘT PHẢI: DANH SÁCH FLIGHTS / TRẬN ĐẤU LÊN ĐẦU & THẺ THÊM NHÓM ĐÓNG/MỞ -->
      <div class="lg:col-span-7 order-1 lg:order-2 space-y-5">

        <!-- A. CỘT PHẢI CHO ĐẤU GẬY (STROKE PLAY FLIGHTS) -->
        <div id="admin-stroke-roster-col" class="hidden space-y-5">
          <!-- Danh Sách Nhóm Đấu đưa lên đầu -->
          <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-5 space-y-3.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-base font-extrabold text-slate-900">Danh Sách Nhóm Đấu (<span id="admin-flights-count">0 Flight</span>)</h2>
                <button type="button" id="btn-toggle-flight-pins" onclick="App.toggleAdminPinsVisibility()" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold">
                  <span>👁 Hiện mã PIN</span>
                </button>
                <button type="button" id="btn-roster-export-flights" data-action="export-roster-excel" onclick="App.exportGolferRosterExcel({ includePins: true })" class="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-bold">
                  <span>📥 Tải DS Golfer (.xlsx)</span>
                </button>
                <button type="button" id="btn-roster-smart-upload-flights" onclick="App.triggerSmartRosterUpload()" class="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-800 text-xs font-extrabold transition">
                  <span>📤 Upload danh sách golfer</span>
                </button>
                <button type="button" id="btn-open-swap-golfers" onclick="App.openSwapGolfersModal()" class="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-800 text-xs font-extrabold transition">
                  ⇄ Đổi Golfer 2 Flight
                </button>
              </div>
              <div id="admin-flight-course-tabs" class="hidden inline-flex p-1 rounded-xl bg-slate-100 text-xs font-bold"></div>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <div class="relative flex-1 min-w-[200px]">
                <input id="admin-flight-search-input" type="search" oninput="App.setAdminFlightSearch(this.value)" placeholder="🔍 Tìm tên golfer, Flight, PIN, CLB..."
                  class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-medium outline-none focus:border-emerald-600" />
              </div>
            </div>

            <div id="admin-flights-list" class="space-y-3"></div>
          </div>

          <!-- Thẻ đóng/mở Form Thêm Nhanh Nhóm Đấu -->
          <div id="admin-stroke-flight-form-card" class="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <button type="button" onclick="App.toggleAdminFlightForm()" class="w-full px-4 sm:px-5 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition">
              <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center justify-center text-sm font-black shrink-0">⛳</span>
                <span id="admin-stroke-form-toggle-title" class="text-sm sm:text-base font-extrabold text-slate-900 truncate">Thêm Nhanh Nhóm Đấu (Flight 1–4 Golfer)</span>
              </div>
              <svg id="admin-stroke-form-chevron" class="w-4 h-4 text-slate-500 transition-transform duration-200 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            <div id="admin-stroke-flight-form-panel" class="hidden px-4 sm:px-5 pb-5 pt-3 border-t border-slate-100">
              <div id="admin-stroke-flight-form-body"></div>
            </div>
          </div>

          <div id="admin-team-roster-card" class="hidden bg-white rounded-2xl border-2 border-emerald-300 shadow-xs overflow-hidden"></div>
        </div>

        <!-- B. CỘT PHẢI CHO ĐỐI KHÁNG (MATCH PLAY MATCHES) -->
        <div id="admin-match-roster-col" class="space-y-5">
          <!-- Danh Sách Trận Đấu đưa lên đầu -->
          <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-5 space-y-3.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-base font-extrabold text-slate-900">Danh Sách Trận Đấu (<span id="admin-matches-count">0</span>)</h2>
                <button type="button" id="btn-toggle-admin-pins" onclick="App.toggleAdminPinsVisibility()" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold">
                  <span>👁 Hiện mã trận</span>
                </button>
                <button type="button" id="btn-roster-export-matches" data-action="export-roster-excel" onclick="App.exportGolferRosterExcel({ includePins: true })" class="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-bold">
                  <span>📥 Tải DS Golfer (.xlsx)</span>
                </button>
                <button type="button" id="btn-roster-smart-upload-matches" onclick="App.triggerSmartRosterUpload()" class="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-800 text-xs font-extrabold transition">
                  <span>📤 Upload danh sách golfer</span>
                </button>
              </div>
              <div class="inline-flex p-1 rounded-xl bg-slate-100 text-xs font-bold" id="admin-day-tabs">
                <button type="button" onclick="App.setAdminDayFilter('1')" data-aday="1" class="admin-day-tab px-3 py-1.5 rounded-lg transition">Ngày 1</button>
                <button type="button" onclick="App.setAdminDayFilter('2')" data-aday="2" class="admin-day-tab px-3 py-1.5 rounded-lg transition">Ngày 2</button>
                <button type="button" onclick="App.setAdminDayFilter('all')" data-aday="all" class="admin-day-tab px-3 py-1.5 rounded-lg transition">Tất cả</button>
              </div>
            </div>

            <div>
              <input id="admin-match-search-input" type="search" oninput="App.setAdminMatchSearch(this.value)" placeholder="🔍 Tìm tên golfer, số trận, PIN..."
                class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-medium outline-none focus:border-emerald-600" />
            </div>

            <div id="admin-matches-list" class="space-y-2.5"></div>
          </div>

          <!-- Thẻ đóng/mở Form Thêm / Sửa Trận Đấu Đối Kháng -->
          <div id="admin-match-form-card" class="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div class="px-4 sm:px-5 py-3.5 flex items-center justify-between gap-2">
              <button type="button" onclick="App.toggleAdminMatchForm()" class="flex-1 flex items-center gap-2.5 text-left min-w-0">
                <span class="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center justify-center text-sm font-black shrink-0">⚔️</span>
                <span id="admin-match-form-title" class="text-sm sm:text-base font-extrabold text-slate-900 truncate">Thêm / Sửa Trận Đấu Đối Kháng</span>
              </button>
              <div class="flex items-center gap-2 shrink-0">
                <button id="btn-cancel-edit-match" type="button" onclick="App.resetMatchForm()" class="hidden text-xs font-bold text-slate-600 hover:text-slate-900 px-2.5 py-1 rounded-lg bg-slate-100">Hủy sửa</button>
                <button type="button" onclick="App.toggleAdminMatchForm()" aria-label="Đóng/mở biểu mẫu trận đấu" class="p-1 rounded-lg hover:bg-slate-100">
                  <svg id="admin-match-form-chevron" class="w-4 h-4 text-slate-500 transition-transform duration-200" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
              </div>
            </div>

            <div id="admin-match-form-panel" class="hidden px-4 sm:px-5 pb-5 pt-3 border-t border-slate-100">
              <form id="admin-match-form" onsubmit="App.saveAdminMatch(event)" class="space-y-4">
                <input type="hidden" id="edit-match-id" value="" />

                <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div id="wrap-input-match-day">
                    <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Ngày đấu</label>
                    <select id="input-match-day" onchange="App.onMatchDayChange()" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 focus:border-emerald-600 outline-none text-sm font-bold bg-white">
                      <option value="1">Ngày 1</option>
                      <option value="2">Ngày 2</option>
                      <option id="opt-match-day-3" value="3">Ngày 3</option>
                    </select>
                  </div>

                  <div>
                    <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Thể thức</label>
                    <select id="input-match-format" onchange="App.onMatchFormatChange()" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 focus:border-emerald-600 outline-none text-sm font-bold bg-white">
                      <option value="4B">Fourball (4B)</option>
                      <option value="SM">Single Match (SM)</option>
                    </select>
                  </div>

                  <div>
                    <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Số trận (#)</label>
                    <input id="input-match-number" type="number" min="1" max="99" required class="w-full px-3 py-2.5 rounded-xl border border-slate-300 focus:border-emerald-600 outline-none text-sm font-mono font-bold" />
                  </div>

                  <div>
                    <label class="block text-xs font-bold text-slate-600 uppercase mb-1">Mã Trận (PIN)</label>
                    <input id="input-match-pin" type="text" required placeholder="VD: 1001" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 focus:border-emerald-600 outline-none text-sm font-mono font-black uppercase" />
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
                    <select id="input-match-course" onchange="App.onMatchCourseChange()" class="w-full px-3 py-2.5 rounded-xl border border-emerald-400 bg-emerald-50/40 text-sm font-extrabold text-emerald-950 outline-none focus:border-emerald-600">
                      <option value="AB">AB • Hố 1–18</option>
                      <option value="BC">BC • Hố 10–27</option>
                      <option value="CA">CA • Hố 19–27, 1–9</option>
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

                <button type="submit" id="btn-submit-match" class="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold text-sm shadow-sm transition">+ Lưu Trận Đấu</button>
              </form>
            </div>
          </div>
        </div>

      </div>
    </div>
`;

export const ADMIN_MODALS_HTML = `
  <div id="modal-engine-switch" class="hidden fixed inset-0 z-[57] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4" onclick="if(event.target === this) App.closeEngineModal()">
    <div class="modal-panel w-full max-w-lg bg-white rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[92vh] flex flex-col">
      <div class="bg-[#07111e] px-5 sm:px-6 py-4 text-white flex items-center justify-between shrink-0">
        <div>
          <span class="text-[11px] font-bold uppercase tracking-wider text-emerald-300">LỐI TẮT BAN TỔ CHỨC (ALT + D)</span>
          <h3 class="text-base sm:text-lg font-black mt-0.5">Chuyển Đổi PocketBase ⇄ Firebase Realtime DB</h3>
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

  <!-- MODAL: KIỂM TRA TRƯỚC GIẢI (PREFLIGHT — P1.10) -->
  <div id="modal-preflight" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target === this) App.closePreflightModal()">
    <div class="modal-panel w-full max-w-4xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[94vh] flex flex-col">
      <div class="bg-[#051814] px-5 sm:px-6 py-4 text-white flex items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="min-w-0">
          <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">DRAGON GOLF LINKS • TIỀN KHỞI HÀNH (PREFLIGHT)</span>
          <h3 class="text-base sm:text-lg font-black mt-0.5 truncate">Kiểm tra trước giải (Preflight)</h3>
          <p id="preflight-modal-subtitle" class="text-[11px] text-slate-300 truncate mt-0.5">Đang chuẩn bị kiểm tra 10 hạng mục an toàn...</p>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <button type="button" id="btn-preflight-rerun" onclick="App.runAdminPreflight()" class="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-extrabold text-emerald-200 border border-white/15 transition">
            ↻ Kiểm tra lại
          </button>
          <button type="button" onclick="App.closePreflightModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition">✕</button>
        </div>
      </div>
      <div id="modal-preflight-body" class="p-4 sm:p-6 overflow-y-auto bg-slate-50/70 space-y-4"></div>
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
          <button type="button" id="btn-official-export-csv-header" onclick="App.downloadOfficialCsvFallback()" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-extrabold text-amber-200 border border-white/15 transition">
            📄 Xuất CSV dự phòng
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

  <!-- MODAL: XUẤT KẾT QUẢ HTML CÓ MÀU (COPY EXCEL / IN / TẢI FILE HTML SONG NGỮ) -->
  <div id="modal-html-export" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target === this) App.closeHtmlExportModal()">
    <div class="modal-panel w-full max-w-5xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[94vh] flex flex-col">
      <div class="bg-[#051814] px-5 sm:px-6 py-4 text-white flex flex-wrap items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="min-w-0">
          <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">DRAGON GOLF LINKS • BÁO CÁO KẾT QUẢ HTML / EXCEL</span>
          <h3 class="text-base sm:text-lg font-black mt-0.5 truncate">Xuất Kết Quả HTML (Song Ngữ VI / EN &amp; Copy Excel)</h3>
          <p id="html-export-subtitle" class="text-[11px] text-slate-300 truncate mt-0.5">Đang chuẩn bị bảng kết quả...</p>
        </div>
        <div class="flex items-center gap-2 shrink-0 flex-wrap">
          <button type="button" onclick="App.copyHtmlResultForExcel()" class="px-3 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black shadow-xs transition active:scale-95">
            📋 Copy sang Excel
          </button>
          <button type="button" onclick="App.printHtmlResultReport()" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-extrabold text-white border border-white/15 transition">
            🖨 In / PDF
          </button>
          <button type="button" onclick="App.downloadHtmlResultReport()" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs sm:text-sm font-black shadow-sm transition active:scale-95">
            📥 Tải File HTML (.html)
          </button>
          <button type="button" onclick="App.closeHtmlExportModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition">✕</button>
        </div>
      </div>
      <div id="modal-html-export-body" class="p-4 sm:p-6 overflow-y-auto bg-slate-50/70 space-y-4"></div>
    </div>
  </div>

  <!-- MODAL: ĐỔI GOLFER GIỮA 2 FLIGHT (GIỮ NGUYÊN VGA, CLB, HDC, BẢNG & ĐIỂM HỐ) -->
  <div id="modal-swap-golfers" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target === this) App.closeSwapGolfersModal()">
    <div class="modal-panel w-full max-w-2xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[92vh] flex flex-col">
      <div class="bg-[#051814] px-5 sm:px-6 py-4 text-white flex items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="min-w-0">
          <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">SỬA THỦ CÔNG • ĐIỀU CHỈNH NHÓM ĐẤU</span>
          <h3 class="text-base sm:text-lg font-black mt-0.5 truncate">⇄ Đổi Golfer Giữa 2 Flight</h3>
          <p class="text-[11px] text-slate-300 mt-0.5">Giữ nguyên toàn bộ Họ tên, Mã VGA, CLB, HDC, Bảng đấu và điểm các hố đã nhập</p>
        </div>
        <button type="button" onclick="App.closeSwapGolfersModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition shrink-0">✕</button>
      </div>
      <div id="modal-swap-golfers-body" class="p-4 sm:p-5 overflow-y-auto bg-slate-50/70 space-y-4"></div>
    </div>
  </div>

  <!-- MODAL: UPLOAD DANH SÁCH GOLFER THÔNG MINH (NHẬN DIỆN CỘT & Ô MERGE) -->
  <div id="modal-smart-roster-upload" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target === this) App.closeSmartRosterUploadModal()">
    <div class="modal-panel w-full max-w-4xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[94vh] flex flex-col">
      <div class="bg-[#051814] px-5 sm:px-6 py-4 text-white flex items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="min-w-0">
          <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">FILE GỐC BTC • KHÔNG CẦN FILE MẪU</span>
          <h3 class="text-base sm:text-lg font-black mt-0.5 truncate">📤 Upload danh sách golfer</h3>
          <p class="text-[11px] text-slate-300 mt-0.5">Tự nhận diện cột, đọc ô gộp Fly/Hố, trống HDC → Sys36. Kiểm tra kỹ bản xem trước rồi xác nhận nạp.</p>
        </div>
        <button type="button" onclick="App.closeSmartRosterUploadModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition shrink-0">✕</button>
      </div>
      <div id="modal-smart-roster-upload-body" class="p-4 sm:p-5 overflow-y-auto bg-slate-50/70 space-y-4"></div>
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
  <div id="modal-create-tournament" class="hidden fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
    <div class="modal-panel w-full max-w-3xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[94vh] flex flex-col">
      <div class="bg-[#051814] px-5 sm:px-6 py-4 text-white flex items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-xl bg-white p-0.5 shrink-0 ring-1 ring-emerald-400/60 overflow-hidden">
            <img src="/logo-dragon.jpg" alt="Dragon Golf Links" class="w-full h-full object-contain" />
          </div>
          <div class="min-w-0">
            <span id="ct-modal-eyebrow" class="text-[10px] font-black uppercase tracking-wider text-emerald-300">DRAGON GOLF LINKS • KHỞI TẠO GIẢI MỚI</span>
            <h3 id="ct-modal-title" class="text-base sm:text-lg font-black mt-0.5 truncate">Tạo giải đấu mới độc lập</h3>
          </div>
        </div>
        <button type="button" onclick="App.closeCreateTournamentModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white shrink-0 transition">✕</button>
      </div>
      <div id="create-tournament-modal-body" class="p-4 sm:p-6 overflow-y-auto"></div>
    </div>
  </div>

  <!-- ======================================================================
       MODAL 6: STUDIO THIẾT KẾ BANNER GIẢI ĐẤU (RIÊNG BIỆT, GỌN GÀNG)
       ====================================================================== -->
  <div id="modal-banner-designer" class="hidden fixed inset-0 z-[55] bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target === this) App.closeBannerDesignerModal()">
    <div class="modal-panel w-full max-w-3xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[94vh] flex flex-col">
      <div class="bg-[#051814] px-5 sm:px-6 py-4 text-white flex items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-lg shrink-0">
            🎨
          </div>
          <div class="min-w-0">
            <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">DRAGON GOLF LINKS • BANNER STUDIO</span>
            <h3 class="text-base sm:text-lg font-black mt-0.5 truncate">Thiết kế Banner Giải Đấu</h3>
          </div>
        </div>
        <button type="button" onclick="App.closeBannerDesignerModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white shrink-0 transition" aria-label="Đóng thiết kế banner">✕</button>
      </div>
      <div id="banner-designer-modal-body" class="p-4 sm:p-6 overflow-y-auto bg-slate-50/60"></div>
    </div>
  </div>

  <!-- ======================================================================
       MODAL 7: QUÉT & ĐỐI CHIẾU THẺ ĐIỂM GIẤY BẰNG AI (TÁCH BIỆT, KHÔNG CHẶN)
       ====================================================================== -->
  <div id="modal-scorecard-scan" class="hidden fixed inset-0 z-[56] bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onclick="if(event.target === this) App.closeScorecardScanModal()">
    <div class="modal-panel w-full max-w-5xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 max-h-[96vh] h-[96vh] sm:h-auto flex flex-col">
      <div class="bg-[#051814] px-4 sm:px-6 py-3.5 text-white flex items-center justify-between gap-3 border-b border-emerald-400/20 shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-lg shrink-0">
            📷
          </div>
          <div class="min-w-0">
            <span class="text-[10px] font-black uppercase tracking-wider text-emerald-300">DRAGON GOLF LINKS • ĐỐI CHIẾU THẺ GIẤY</span>
            <h3 class="text-sm sm:text-base font-black mt-0.5 truncate">Quét thẻ điểm giấy đối chiếu (AI)</h3>
          </div>
        </div>
        <button type="button" onclick="App.closeScorecardScanModal()" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white shrink-0 transition" aria-label="Đóng quét thẻ đối chiếu">✕</button>
      </div>
      <div id="scorecard-scan-modal-body" class="p-3 sm:p-5 overflow-y-auto bg-slate-50 flex-1 min-h-0"></div>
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
        <button id="btn-se-scorecard-scan" type="button" onclick="App.openScorecardScanModal()" class="px-2.5 py-1.5 rounded-lg bg-emerald-600/90 hover:bg-emerald-500 text-white text-xs font-extrabold transition">
          📷 Quét thẻ
        </button>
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

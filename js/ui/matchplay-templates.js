/**
 * Template HTML cho Hero & Khu vực danh sách trận Đối kháng (chỉ gắn DOM khi giải là Match Play).
 */

export { HERO_MATCHPLAY_TEMPLATE_HTML as HERO_MATCHPLAY_INNER_HTML } from "./leaderboard/helpers.js";

export const LEADERBOARD_MATCHPLAY_INNER_HTML = `
      <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div class="inline-flex p-1 rounded-2xl bg-slate-200/90 tv-surface border border-slate-300/60 w-full sm:w-auto" id="lb-day-tabs">
          <button onclick="App.setLeaderboardDay('1')" data-day="1" class="day-tab flex-1 sm:flex-none px-4 py-2.5 rounded-xl text-xs sm:text-sm font-extrabold transition whitespace-nowrap">Ngày 1</button>
          <button onclick="App.setLeaderboardDay('2')" data-day="2" class="day-tab flex-1 sm:flex-none px-4 py-2.5 rounded-xl text-xs sm:text-sm font-extrabold transition whitespace-nowrap">Ngày 2</button>
          <button onclick="App.setLeaderboardDay('all')" data-day="all" class="day-tab px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-extrabold transition whitespace-nowrap">Cả 2 Ngày</button>
        </div>

        <div class="tv-hide flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full py-0.5" id="lb-filter-tabs">
          <button onclick="App.setLeaderboardFilter('all')" data-filter="all" class="filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap">Tất cả</button>
          <button onclick="App.setLeaderboardFilter('4B')" data-filter="4B" class="filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap">Fourball (4B)</button>
          <button onclick="App.setLeaderboardFilter('SM')" data-filter="SM" class="filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap">Single Match (SM)</button>
          <button onclick="App.setLeaderboardFilter('live')" data-filter="live" class="filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap">Đang chơi</button>
          <button onclick="App.setLeaderboardFilter('finished')" data-filter="finished" class="filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap">Đã xong</button>
          <button onclick="App.setLeaderboardFilter('upcoming')" data-filter="upcoming" class="filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap">Chưa đấu</button>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div class="flex items-center gap-2 min-w-0">
          <h3 id="lb-section-heading" class="tv-section-title text-lg sm:text-xl font-extrabold text-slate-900">Danh Sách Trận Đấu</h3>
          <span id="lb-total-matches-pill" class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-200 text-slate-700 tv-pill-bg">0 trận</span>
        </div>
        <div class="tv-hide w-full sm:w-64">
          <input id="match-search-input" type="search" oninput="App.onMatchSearchInput(this.value)" placeholder="🔍 Tìm Golfer hoặc mã trận..."
            class="w-full px-3.5 py-1.5 rounded-xl border border-slate-300 bg-white text-base sm:text-sm font-medium outline-none focus:border-orange-500" />
        </div>
        <p class="tv-hide hidden sm:block text-xs text-slate-500 w-full">Bấm vào từng trận để xem Scorecard 18 hố chi tiết.</p>
      </div>

      <div id="matches-grid" class="grid grid-cols-1 md:grid-cols-2 gap-3.5 sm:gap-4"></div>

      <div id="matches-empty" class="hidden text-center py-14 px-6 bg-white tv-surface rounded-2xl border border-slate-200 shadow-sm">
        <div class="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3 text-2xl">⛳</div>
        <h4 class="text-base font-bold text-slate-800 tv-section-title mb-1" id="matches-empty-title">Chưa có cặp đấu nào</h4>
        <p class="text-sm text-slate-500 tv-subtext mb-4" id="matches-empty-desc">Danh sách các cặp đấu đang được Ban Tổ Chức cập nhật.</p>
        <button id="matches-empty-admin-btn" type="button" onclick="App.openPinModal('admin')" class="hidden tv-hide px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold transition">Mở trang Admin</button>
      </div>
`;

/**
 * Template HTML cho Hero & Khu vực danh sách trận Đối kháng (chỉ gắn DOM khi giải là Match Play).
 */

export const HERO_MATCHPLAY_INNER_HTML = `
      <div class="max-w-7xl mx-auto px-3 sm:px-6 py-5 sm:py-7">
        <div class="grid grid-cols-1 sm:grid-cols-12 items-center gap-y-3 sm:gap-x-4 mb-5 sm:mb-6">
          <!-- Dragon Golf Links Official Logo -->
          <div class="sm:col-span-2 flex justify-center sm:justify-start">
            <div class="w-16 h-16 sm:w-20 sm:h-20 lg:w-24 lg:h-24 rounded-2xl dragon-logo-card p-1.5 flex items-center justify-center overflow-hidden">
              <img src="/logo-dragon.jpg" alt="Logo Dragon Golf Links" class="w-full h-full object-contain" />
            </div>
          </div>

          <!-- Center Title & Dragon Golf Links Venue Identity -->
          <div class="sm:col-span-8 text-center">
            <div class="inline-flex items-center gap-2 text-[10px] sm:text-xs font-black tracking-[0.22em] uppercase text-emerald-300 mb-1.5">
              <span class="hidden sm:inline-block w-6 h-px bg-emerald-400/45"></span>
              <span>DRAGON GOLF LINKS • OFFICIAL LIVE SCORE</span>
              <span class="hidden sm:inline-block w-6 h-px bg-emerald-400/45"></span>
            </div>
            <div class="flex justify-center mb-2">
              <div class="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 border border-emerald-300/30 text-amber-200 text-[11px] sm:text-xs font-bold tracking-wide">
                <span class="w-2 h-2 rounded-full bg-emerald-400 live-dot"></span>
                <span id="lb-tournament-subtitle">Dragon Golf Links</span>
              </div>
            </div>
            <h1 id="lb-tournament-name" class="text-2xl sm:text-3xl lg:text-5xl font-black tracking-tight text-white drop-shadow-sm">
              DRAGON GOLF LINKS LIVE SCORE
            </h1>
            <p id="lb-hero-eyebrow" class="text-[11px] sm:text-xs font-bold uppercase tracking-widest text-amber-300/90 mt-1.5">
              TỔNG TỶ SỐ TOÀN GIẢI
            </p>
          </div>

          <!-- Right Venue Signature Crest (Balances Desktop / TV Broadcast) -->
          <div class="hidden sm:flex sm:col-span-2 flex-col items-end text-right">
            <div class="px-3 py-2 rounded-2xl bg-white/5 border border-emerald-400/25 backdrop-blur-sm">
              <div class="text-[10px] font-black tracking-[0.16em] uppercase text-emerald-300">27 HOLES</div>
              <div class="text-xs font-extrabold text-white mt-0.5">Greg Norman</div>
              <div class="text-[10px] font-semibold text-amber-200/85">Golf Course Design</div>
            </div>
          </div>
        </div>

        <!-- Overall Team Scoreboard Card -->
        <div class="rounded-2xl sm:rounded-3xl bg-black/40 backdrop-blur-md border border-white/15 p-4 sm:p-6 lg:p-7 shadow-2xl">
          <div class="grid grid-cols-11 items-center gap-2 sm:gap-4">
            <!-- Team A -->
            <div class="col-span-5 flex flex-col items-start sm:items-end text-left sm:text-right">
              <div class="flex items-center gap-2 sm:gap-2.5 max-w-full">
                <span class="w-4 h-4 rounded-full bg-team-a ring-2 ring-slate-900 outline outline-1 outline-orange-300/70 shrink-0 sm:order-2"></span>
                <h2 id="lb-team-a-name" class="text-sm sm:text-2xl lg:text-3xl font-black tracking-tight text-orange-400 truncate">ICT TIGER TEAM</h2>
              </div>
              <p id="lb-captain-a" class="text-[10px] sm:text-xs text-slate-300/85 font-medium mt-0.5 mb-1.5 sm:mb-2 truncate max-w-full"></p>
              <div class="flex items-baseline gap-2">
                <span id="lb-confirmed-a" class="text-5xl sm:text-7xl lg:text-8xl font-black tabular-nums leading-none text-white">0</span>
              </div>
              <div class="mt-2 sm:mt-3 inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1 rounded-full bg-orange-500/20 border border-orange-400/40">
                <span class="text-[11px] sm:text-xs font-semibold text-orange-100/90">Tạm tính:</span>
                <span id="lb-projected-a" class="text-sm sm:text-lg font-extrabold tabular-nums text-white">0</span>
              </div>
            </div>

            <!-- Center VS -->
            <div class="col-span-1 flex flex-col items-center justify-center text-center">
              <div class="text-[10px] sm:text-xs font-black uppercase tracking-widest text-amber-300 mb-1">VS</div>
              <div class="w-px h-14 sm:h-24 bg-gradient-to-b from-transparent via-amber-300/40 to-transparent"></div>
              <div class="mt-1 text-[10px] sm:text-xs text-amber-200/90 font-bold whitespace-nowrap" id="lb-target-badge"></div>
            </div>

            <!-- Team B -->
            <div class="col-span-5 flex flex-col items-end sm:items-start text-right sm:text-left">
              <div class="flex items-center gap-2 sm:gap-2.5 max-w-full">
                <span class="w-4 h-4 rounded-full bg-team-b ring-2 ring-amber-400 shrink-0"></span>
                <h2 id="lb-team-b-name" class="text-sm sm:text-2xl lg:text-3xl font-black tracking-tight text-amber-300 truncate">ICT LION TEAM</h2>
              </div>
              <p id="lb-captain-b" class="text-[10px] sm:text-xs text-slate-300/85 font-medium mt-0.5 mb-1.5 sm:mb-2 truncate max-w-full"></p>
              <div class="flex items-baseline gap-2">
                <span id="lb-confirmed-b" class="text-5xl sm:text-7xl lg:text-8xl font-black tabular-nums leading-none text-white">0</span>
              </div>
              <div class="mt-2 sm:mt-3 inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1 rounded-full bg-blue-900/55 border border-amber-400/45">
                <span class="text-[11px] sm:text-xs font-semibold text-amber-100/90">Tạm tính:</span>
                <span id="lb-projected-b" class="text-sm sm:text-lg font-extrabold tabular-nums text-amber-200">0</span>
              </div>
            </div>
          </div>

          <div class="mt-5 pt-4 border-t border-white/10 space-y-3">
            <div id="lb-days-breakdown" class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <div id="lb-day1-summary" class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/5 border border-white/10"></div>
              <div id="lb-day2-summary" class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/5 border border-white/10"></div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] sm:text-xs text-slate-300">
              <div class="flex items-center gap-2.5 flex-wrap">
                <span><strong class="text-white">Điểm lớn:</strong> Đã kết thúc (Confirmed)</span>
                <span class="text-white/25 hidden sm:inline">•</span>
                <span><strong class="text-amber-300">Tạm tính (Projected):</strong> Đã xong + Đang đánh</span>
              </div>
              <div id="lb-match-counts" class="flex items-center gap-1.5 sm:gap-2 font-semibold flex-wrap"></div>
            </div>

            <div class="relative h-3.5 sm:h-4 rounded-full bg-white/10 overflow-hidden flex ring-1 ring-white/15">
              <div id="lb-bar-a" class="h-full bg-team-a transition-all duration-500" style="width: 0%"></div>
              <div class="h-full bg-white/10 transition-all duration-500 flex-1"></div>
              <div id="lb-bar-b" class="h-full bg-blue-600 border-l border-amber-300/60 transition-all duration-500" style="width: 0%"></div>
              <div class="absolute inset-y-0 left-1/2 -translate-x-1/2 w-0.5 bg-amber-300 shadow-[0_0_8px_rgba(250,204,21,0.9)]"></div>
            </div>

            <div id="lb-victory-banner" class="hidden px-4 py-2.5 rounded-xl bg-gradient-to-r from-amber-500/20 via-amber-400/25 to-amber-500/20 border border-amber-300/45 text-center">
              <span id="lb-victory-text" class="text-sm sm:text-base font-extrabold text-amber-200 tracking-wide"></span>
            </div>
          </div>
        </div>

        <div id="lb-ntp-note" class="mt-3.5 px-3.5 py-2 rounded-xl bg-white/5 border border-amber-300/20 text-center text-[11px] sm:text-xs text-slate-200/90 flex flex-wrap items-center justify-center gap-x-3 gap-y-1"></div>
      </div>
`;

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
          <button onclick="App.setLeaderboardFilter('live')" data-filter="live" class="filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap">Đang đánh</button>
          <button onclick="App.setLeaderboardFilter('finished')" data-filter="finished" class="filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap">Đã xong</button>
          <button onclick="App.setLeaderboardFilter('upcoming')" data-filter="upcoming" class="filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap">Chưa đấu</button>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div class="flex items-center gap-2">
          <h3 id="lb-section-heading" class="tv-section-title text-lg sm:text-xl font-extrabold text-slate-900">Danh Sách Trận Đấu</h3>
          <span id="lb-total-matches-pill" class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-200 text-slate-700 tv-pill-bg">0 trận</span>
        </div>
        <p class="tv-hide text-xs text-slate-500">Bấm vào từng trận để xem Scorecard 18 hố chi tiết.</p>
      </div>

      <div id="matches-grid" class="grid grid-cols-1 md:grid-cols-2 gap-3.5 sm:gap-4"></div>

      <div id="matches-empty" class="hidden text-center py-14 px-6 bg-white tv-surface rounded-2xl border border-slate-200 shadow-sm">
        <div class="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3 text-2xl">⛳</div>
        <h4 class="text-base font-bold text-slate-800 tv-section-title mb-1" id="matches-empty-title">Chưa có cặp đấu nào</h4>
        <p class="text-sm text-slate-500 tv-subtext mb-4" id="matches-empty-desc">Vào trang Quản trị (Admin) để thêm các cặp đấu mới cho giải.</p>
        <button onclick="App.openPinModal('admin')" class="px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold transition">Mở trang Admin</button>
      </div>
`;

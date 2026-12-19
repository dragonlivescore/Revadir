/**
 * ============================================================================
 * RENDER PREVIEW HTML & BẢN IN CHÍNH THỨC (KHỚP BỐ CỤC FILE WORD MẪU)
 * ============================================================================
 * Mọi chuỗi dữ liệu động đều đi qua `escapeHtml`.
 */

import { escapeHtml } from "../../utils/dom.js";

function toRoman(num) {
  const map = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
  return map[num - 1] || String(num);
}

function formatOrdinalSuperscriptHtml(text, enabled = true) {
  const safe = escapeHtml(text);
  if (!enabled) return safe;
  return safe.replace(/\b(\d+)(st|nd|rd|th)\b/gi, '$1<sup style="font-size:0.68em;line-height:0;">$2</sup>');
}

function renderTechnicalSectionHtml(model, romanNum, lang = "vi") {
  const tech = model.technicalPrizes;
  if (!tech) return "";
  const isEn = lang === "en";

  const renderGroupRows = (rows) =>
    rows
      .map(
        (r) => `
          <tr>
            <td class="tech-bullet">•</td>
            <td class="tech-label">${escapeHtml(r.label)}</td>
            <td class="tech-blank"></td>
            <td class="tech-dist"></td>
            <td class="tech-unit">${escapeHtml(r.unitHint)}</td>
          </tr>
        `
      )
      .join("");

  return `
    <section class="doc-section">
      <div class="doc-section-heading">
        <span>${escapeHtml(`${toRoman(romanNum)}. ${isEn ? "TECHNICAL PRIZES:" : "GIẢI KỸ THUẬT:"}`)}</span>
        <span class="tech-placeholder-pill">${isEn ? "Blank area (Committee fills manually in Word)" : "Khu vực để trống (BTC nhập thủ công trong Word)"}</span>
      </div>
      <table class="tech-table">
        <tbody>
          ${renderGroupRows(tech.longestDriveRows || [])}
          <tr><td colspan="5" class="tech-spacer"></td></tr>
          ${renderGroupRows(tech.nearestToPinRows || [])}
        </tbody>
      </table>
    </section>
  `;
}

function renderStrokeMainPrizesHtml(model, romanNum, lang = "vi") {
  const mp = model.mainPrizes;
  if (!mp) return "";
  const isEn = lang === "en";
  const golferColLabel = isEn ? "GOLFER NAME" : "TÊN GOLFER";

  const grandHtml =
    mp.grandPrizes && mp.grandPrizes.length > 0
      ? `
        <table class="prize-table">
          <thead>
            <tr>
              <th class="col-award"></th>
              <th class="col-golfer">${golferColLabel}</th>
              <th class="col-num">GROSS</th>
              <th class="col-num">HDC</th>
              <th class="col-num">NET</th>
            </tr>
          </thead>
          <tbody>
            ${mp.grandPrizes
              .map(
                (r) => `
                  <tr>
                    <td class="cell-award">${formatOrdinalSuperscriptHtml(r.awardLabel, isEn)}</td>
                    <td class="cell-golfer">
                      <div class="golfer-name">${escapeHtml(r.golferName)}</div>
                      ${r.tieBreakNote ? `<div class="tie-note">${escapeHtml(r.tieBreakNote)}</div>` : ""}
                    </td>
                    <td class="cell-num">${escapeHtml(r.grossText)}</td>
                    <td class="cell-num">${escapeHtml(r.hdcText)}</td>
                    <td class="cell-num">${escapeHtml(r.netText)}</td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      `
      : "";

  const divisionsHtml = (mp.divisionTables || [])
    .map(
      (div) => `
        <table class="prize-table">
          <thead>
            <tr>
              <th class="col-award cell-div-title">${escapeHtml(div.headerTitle)}</th>
              <th class="col-golfer">${golferColLabel}</th>
              <th class="col-num">GROSS</th>
              <th class="col-num">HDC</th>
              <th class="col-num">
                <div>${escapeHtml(div.netColumnLabel)}</div>
                ${div.netHeaderSub ? `<div class="cut-sub">${escapeHtml(div.netHeaderSub)}</div>` : ""}
              </th>
            </tr>
          </thead>
          <tbody>
            ${div.rows
              .map(
                (r) => `
                  <tr>
                    <td class="cell-award">${formatOrdinalSuperscriptHtml(r.awardLabel, isEn)}</td>
                    <td class="cell-golfer">
                      <div class="golfer-name">${escapeHtml(r.golferName)}</div>
                      ${r.tieBreakNote ? `<div class="tie-note">${escapeHtml(r.tieBreakNote)}</div>` : ""}
                    </td>
                    <td class="cell-num">${escapeHtml(r.grossText)}</td>
                    <td class="cell-num">${escapeHtml(r.hdcText)}</td>
                    <td class="cell-num">${escapeHtml(r.netText)}</td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      `
    )
    .join("");

  return `
    <section class="doc-section">
      <div class="doc-section-heading">${escapeHtml(`${toRoman(romanNum)}. ${isEn ? "MAIN PRIZES" : "GIẢI THƯỞNG CHÍNH"}`)}</div>
      ${grandHtml}
      ${divisionsHtml}
    </section>
  `;
}

function renderStrokeLeaderboardTableHtml(title, rows, formatType, showDivisionCol = true, lang = "vi") {
  const isStableford = formatType === "stroke_stableford";
  const isEn = lang === "en";
  if (!rows || rows.length === 0) {
    return `
      <div class="sub-block">
        <div class="sub-block-title">${escapeHtml(title)}</div>
        <div class="empty-note">${isEn ? "No golfer score data yet." : "Chưa có dữ liệu golfer thi đấu."}</div>
      </div>
    `;
  }

  return `
    <div class="sub-block">
      <div class="sub-block-title">${escapeHtml(title)} (${rows.length} ${isEn ? "Golfers" : "Golfer"})</div>
      <table class="data-table">
        <thead>
          <tr>
            <th style="width:7%">${isEn ? "RANK" : "HẠNG"}</th>
            <th style="width:31%">${isEn ? "GOLFER NAME" : "TÊN GOLFER"}</th>
            ${showDivisionCol ? `<th style="width:12%">${isEn ? "DIV" : "BẢNG"}</th>` : ""}
            <th style="width:10%">${isEn ? "COURSE" : "SÂN"}</th>
            <th style="width:10%">THRU</th>
            <th style="width:10%">HDC</th>
            <th style="width:10%">GROSS</th>
            <th style="width:10%">${isStableford ? (isEn ? "POINTS" : "ĐIỂM") : "NET"}</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (g) => `
                <tr>
                  <td class="cell-center cell-bold">${escapeHtml(g.rankLabel)}</td>
                  <td>
                    <span class="cell-bold">${escapeHtml(g.name)}</span>
                    ${g.prizeLabel ? `<span class="prize-inline"> (${formatOrdinalSuperscriptHtml(g.prizeLabel, isEn)})</span>` : ""}
                  </td>
                  ${showDivisionCol ? `<td class="cell-center">${escapeHtml(g.divisionName)}</td>` : ""}
                  <td class="cell-center">${escapeHtml(g.courseCombo)}</td>
                  <td class="cell-center">${escapeHtml(g.thruLabel)}</td>
                  <td class="cell-center">${escapeHtml(String(g.effectiveHdc ?? ""))}</td>
                  <td class="cell-center cell-bold">${escapeHtml(g.grossText)}</td>
                  <td class="cell-center cell-bold">${escapeHtml(isStableford ? (g.played > 0 ? String(g.stablefordTotal) : "-") : g.netText)}</td>
                </tr>
              `
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderTeamCompetitionSectionHtml(model, romanNum, lang = "vi") {
  const tc = model.teamCompetition;
  if (!tc || !tc.enabled) return "";
  const isEn = lang === "en";

  const headingUpper = String(tc.title || (isEn ? "TEAM COMPETITION" : "GIẢI ĐỒNG ĐỘI")).trim().toUpperCase();
  const headingText = isEn
    ? headingUpper.startsWith("RESULTS")
      ? headingUpper
      : `RESULTS — ${headingUpper}`
    : headingUpper.startsWith("KẾT QUẢ")
      ? headingUpper
      : `KẾT QUẢ ${headingUpper}`;
  const standings = tc.standings || [];
  const divisions = tc.divisions || [];
  const details = tc.teamDetails || [];

  if (standings.length === 0) {
    return `
      <section class="doc-section">
        <div class="doc-section-heading">${escapeHtml(`${toRoman(romanNum)}. ${headingText}`)}</div>
        <div class="empty-note">${isEn ? "No team competition data yet." : "Chưa có dữ liệu đội thi đấu đồng đội."}</div>
      </section>
    `;
  }

  const playerUnit = isEn ? "Players" : "VĐV";
  const standingsTableHtml = `
    <div class="sub-block">
      <div class="sub-block-title">${isEn ? `1. ${escapeHtml(tc.title)} Standings (${standings.length} Teams)` : `1. Bảng Tổng Sắp ${escapeHtml(tc.title)} (${standings.length} Đội)`}</div>
      <table class="data-table">
        <thead>
          <tr>
            <th style="width:15%">${isEn ? "AWARD / RANK" : "GIẢI / HẠNG"}</th>
            <th style="width:27%">${isEn ? "CLUB / TEAM" : "CLB / ĐỘI"}</th>
            ${divisions
              .map(
                (d) =>
                  `<th>${escapeHtml(d.name.toUpperCase())}<div class="cut-sub">(Top ${tc.countBestPerDiv})</div></th>`
              )
              .join("")}
            <th style="width:14%">${isEn ? "TOTAL NET" : "TỔNG NET"}<div class="cut-sub">(${tc.targetCountedTotal} ${playerUnit})</div></th>
            <th style="width:12%">${isEn ? "TOTAL HDC" : "TỔNG HDC"}<div class="cut-sub">(${tc.targetCountedTotal} ${playerUnit})</div></th>
          </tr>
        </thead>
        <tbody>
          ${standings
            .map(
              (team) => `
                <tr>
                  <td class="cell-center cell-bold">${formatOrdinalSuperscriptHtml(team.awardLabel, isEn)}</td>
                  <td>
                    <div class="cell-bold">${escapeHtml(team.clubName)}</div>
                    ${team.tieBreakNote ? `<div class="tie-note">(${escapeHtml(team.tieBreakNote)})</div>` : ""}
                  </td>
                  ${divisions
                    .map((d) => {
                      const ds = (team.divisionScores || []).find((x) => x.code === d.code);
                      return `
                        <td class="cell-center">
                          <div class="cell-bold">${escapeHtml(ds?.text || "-")}</div>
                          ${ds?.subText ? `<div class="cut-sub" style="font-weight:400;color:#475569;">${escapeHtml(ds.subText)}</div>` : ""}
                        </td>
                      `;
                    })
                    .join("")}
                  <td class="cell-center cell-bold" style="background:#ecfdf5;">${escapeHtml(team.totalNetText)}</td>
                  <td class="cell-center cell-bold">${escapeHtml(team.totalTeamHdcText)}</td>
                </tr>
              `
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;

  const detailsHtml =
    details.length > 0
      ? `
        <div class="sub-block">
          <div class="sub-block-title">${isEn ? "2. Player Breakdown by Team" : "2. Chi Tiết Kết Quả Vận Động Viên Theo Từng Đội"}</div>
          ${details
            .map(
              (td, idx) => `
                <div class="sub-block">
                  <div style="font-size:12.5px;margin-bottom:4px;">
                    <strong>${idx + 1}. ${escapeHtml(td.clubName)} — ${escapeHtml(td.awardLabel)}</strong>
                    <span style="font-style:italic;color:#334155;"> (${escapeHtml(td.summaryLine)})</span>
                  </div>
                  ${
                    td.rows && td.rows.length > 0
                      ? `
                        <table class="data-table">
                          <thead>
                            <tr>
                              <th style="width:10%">${isEn ? "DIV" : "BẢNG"}</th>
                              <th style="width:32%">${isEn ? "PLAYER NAME" : "TÊN VĐV"}</th>
                              <th style="width:9%">THRU</th>
                              <th style="width:9%">GROSS</th>
                              <th style="width:13%">${isEn ? "TEAM HDC" : "HDC ĐĐ"}</th>
                              <th style="width:12%">${isEn ? "TEAM NET" : "NET ĐĐ"}</th>
                              <th style="width:15%">${isEn ? "STATUS" : "GHI CHÚ"}</th>
                            </tr>
                          </thead>
                          <tbody>
                            ${td.rows
                              .map((r) => {
                                const muted = r.isDropped || r.isExcluded;
                                const rowStyle = r.isCounted
                                  ? "background:#f0fdf4;"
                                  : muted
                                    ? "color:#64748b;"
                                    : "";
                                return `
                                  <tr style="${rowStyle}">
                                    <td class="cell-center">${escapeHtml(r.divisionName)}</td>
                                    <td class="${muted ? "" : "cell-bold"}">${escapeHtml(r.name)}</td>
                                    <td class="cell-center">${escapeHtml(r.thruLabel)}</td>
                                    <td class="cell-center">${escapeHtml(r.grossText)}</td>
                                    <td class="cell-center">${escapeHtml(r.hdcText)}</td>
                                    <td class="cell-center ${muted ? "" : "cell-bold"}">${escapeHtml(r.netText)}</td>
                                    <td class="cell-center ${r.isCounted ? "cell-bold" : ""}" style="${muted ? "font-style:italic;" : ""}">${escapeHtml(r.statusLabel)}</td>
                                  </tr>
                                `;
                              })
                              .join("")}
                          </tbody>
                        </table>
                      `
                      : `<div class="empty-note">${isEn ? "No players assigned to this team yet." : "Chưa có VĐV nào được đánh dấu cho đội này."}</div>`
                  }
                </div>
              `
            )
            .join("")}
        </div>
      `
      : "";

  return `
    <section class="doc-section">
      <div class="doc-section-heading">${escapeHtml(`${toRoman(romanNum)}. ${headingText}`)}</div>
      <div class="empty-note" style="padding-top:0;">${escapeHtml(tc.ruleSummary || "")}</div>
      ${standingsTableHtml}
      ${detailsHtml}
    </section>
  `;
}

function renderMatchPlayDaysHtml(model, romanNum, lang = "vi") {
  const mp = model.matchPlay;
  if (!mp) return "";
  const isEn = lang === "en";

  const summaryHtml = `
    <div class="mp-summary-box">
      <span><strong>${escapeHtml(mp.teamAName)}:</strong> ${escapeHtml(String(mp.confirmedA))} ${isEn ? "pts" : "điểm"}</span>
      <span>•</span>
      <span><strong>${escapeHtml(mp.teamBName)}:</strong> ${escapeHtml(String(mp.confirmedB))} ${isEn ? "pts" : "điểm"}</span>
      <span>•</span>
      <span><strong>${isEn ? "Status:" : "Kết luận:"}</strong> ${escapeHtml(mp.championLabel)} (${mp.countFinished}/${mp.totalMatches} ${isEn ? "matches" : "trận"})</span>
    </div>
  `;

  const dayTables = (mp.days || [])
    .map((day) => {
      if (!day.matches || day.matches.length === 0) {
        return `
          <div class="sub-block">
            <div class="sub-block-title">${escapeHtml(day.title)}</div>
            <div class="empty-note">${isEn ? "No matches scheduled for this day." : "Chưa có trận đấu trong ngày này."}</div>
          </div>
        `;
      }
      return `
        <div class="sub-block">
          <div class="sub-block-title">${escapeHtml(day.title)} (${escapeHtml(mp.teamAName)}: ${day.confirmedA} — ${escapeHtml(mp.teamBName)}: ${day.confirmedB})</div>
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:9%">${isEn ? "MATCH" : "TRẬN"}</th>
                <th style="width:8%">${isEn ? "FORMAT" : "THỂ THỨC"}</th>
                <th style="width:27%">${escapeHtml(mp.teamAName)}</th>
                <th style="width:27%">${escapeHtml(mp.teamBName)}</th>
                <th style="width:11%">${isEn ? "H-CAP" : "CHẤP"}</th>
                <th style="width:18%">${isEn ? "RESULT" : "KẾT QUẢ"}</th>
              </tr>
            </thead>
            <tbody>
              ${day.matches
                .map(
                  (m) => `
                    <tr>
                      <td class="cell-center cell-bold">${escapeHtml(m.matchCode)}</td>
                      <td class="cell-center">${escapeHtml(m.format)}</td>
                      <td>${escapeHtml(m.teamAText)}</td>
                      <td>${escapeHtml(m.teamBText)}</td>
                      <td class="cell-center">${escapeHtml(m.upLabel)}</td>
                      <td class="cell-center cell-bold">${escapeHtml(m.resultText)}</td>
                    </tr>
                  `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    })
    .join("");

  return `
    <section class="doc-section">
      <div class="doc-section-heading">${escapeHtml(`${toRoman(romanNum)}. ${isEn ? "MATCH PLAY RESULTS BY DAY" : "KẾT QUẢ ĐỐI KHÁNG THEO NGÀY"}`)}</div>
      ${summaryHtml}
      ${dayTables}
    </section>
  `;
}

function renderScorecardBlockHtml(card, lang = "vi") {
  const isEn = lang === "en";
  const renderNineTable = (nineLabel, holes, sumLabel, parSum, scoreSum) => `
    <table class="sc-table">
      <thead>
        <tr>
          <th class="sc-head-col">${escapeHtml(nineLabel)}</th>
          ${holes.map((h) => `<th>${h.holeNumber}</th>`).join("")}
          <th>${escapeHtml(sumLabel)}</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td class="cell-bold">Par</td>
          ${holes.map((h) => `<td>${h.par}</td>`).join("")}
          <td class="cell-bold">${parSum}</td>
        </tr>
        <tr>
          <td class="cell-bold">${card.kind === "stroke" ? (isEn ? "Score" : "Gậy") : isEn ? "Win" : "Thắng"}</td>
          ${holes.map((h) => `<td class="cell-bold">${escapeHtml(h.text)}</td>`).join("")}
          <td class="cell-bold">${scoreSum !== undefined ? escapeHtml(String(scoreSum)) : "-"}</td>
        </tr>
      </tbody>
    </table>
  `;

  return `
    <div class="sc-card">
      <div class="sc-header">
        <strong>${escapeHtml(card.title)}</strong>
        <span>${escapeHtml(card.subtitle)}</span>
      </div>
      <div class="sc-summary">${escapeHtml(card.summaryLine)}</div>
      ${renderNineTable(card.frontLabel, card.frontHoles, "OUT", card.frontPar, card.frontOutGross)}
      ${renderNineTable(card.backLabel, card.backHoles, card.kind === "stroke" ? "IN" : "TOT", card.backPar, card.kind === "stroke" ? card.backInGross : "-")}
    </div>
  `;
}

function renderScorecardsSectionHtml(model, romanNum, lang = "vi") {
  const cards = model.scorecards || [];
  const isEn = lang === "en";
  const headingTitle = `${toRoman(romanNum)}. ${isEn ? "DETAILED SCORECARDS (18 HOLES)" : "PHIẾU KẾT QUẢ CHI TIẾT (18 HỐ)"}`;
  if (cards.length === 0) {
    return `
      <section class="doc-section">
        <div class="doc-section-heading">${escapeHtml(headingTitle)}</div>
        <div class="empty-note">${isEn ? "No detailed scorecards yet." : "Chưa có phiếu điểm chi tiết."}</div>
      </section>
    `;
  }
  return `
    <section class="doc-section">
      <div class="doc-section-heading">${escapeHtml(headingTitle)} (${cards.length})</div>
      ${cards.map((c) => renderScorecardBlockHtml(c, lang)).join("")}
    </section>
  `;
}

export const PREVIEW_DOCUMENT_CSS = `
  .official-doc-sheet {
    position: relative;
    background: #ffffff;
    color: #000000;
    font-family: "Times New Roman", Times, Georgia, serif;
    max-width: 794px;
    margin: 0 auto;
    padding: 36px 44px;
    border: 1px solid #cbd5e1;
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
    overflow: hidden;
    line-height: 1.38;
  }
  .official-doc-watermark {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    opacity: 0.11;
    z-index: 0;
    user-select: none;
  }
  .official-doc-watermark img {
    width: 240px;
    height: auto;
    object-fit: contain;
    margin-bottom: 10px;
  }
  .official-doc-watermark-text {
    font-size: 28px;
    font-weight: 700;
    letter-spacing: 3px;
    color: #166534;
    text-align: center;
  }
  .official-doc-content {
    position: relative;
    z-index: 1;
  }
  .doc-header {
    text-align: center;
    margin-bottom: 16px;
  }
  .doc-logo-top {
    display: block;
    margin: 0 auto 6px auto;
    height: 44px;
    width: auto;
    object-fit: contain;
  }
  .doc-title {
    font-size: 18px;
    font-weight: 700;
    text-transform: uppercase;
    margin: 0;
    letter-spacing: 0.3px;
  }
  .doc-dateline {
    font-size: 13.5px;
    font-style: italic;
    margin: 3px 0 0 0;
  }
  .doc-meta-line {
    font-size: 11.5px;
    color: #334155;
    margin-top: 6px;
    border-top: 1px solid #e2e8f0;
    border-bottom: 1px solid #e2e8f0;
    padding: 4px 8px;
    display: inline-block;
  }
  .doc-section {
    margin-top: 14px;
  }
  .doc-section-heading {
    font-size: 14.5px;
    font-weight: 700;
    text-decoration: underline;
    margin-bottom: 8px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .tech-placeholder-pill {
    text-decoration: none;
    display: inline-block;
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 10px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 999px;
    background: #fef3c7;
    color: #92400e;
    border: 1px solid #fcd34d;
  }
  .tech-table {
    width: 100%;
    border-collapse: collapse;
    margin-left: 10px;
    font-size: 13px;
  }
  .tech-table td {
    padding: 2px 4px;
    vertical-align: baseline;
  }
  .tech-bullet {
    width: 16px;
    font-weight: 700;
  }
  .tech-label {
    width: 40%;
    white-space: nowrap;
  }
  .tech-blank {
    width: 37%;
  }
  .tech-dist {
    width: 11%;
    text-align: right;
  }
  .tech-unit {
    width: 8%;
    white-space: nowrap;
  }
  .tech-spacer {
    height: 6px;
  }
  .prize-table,
  .data-table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 14px;
    font-size: 13px;
  }
  .prize-table th,
  .prize-table td,
  .data-table th,
  .data-table td {
    border: 1px solid #000000;
    padding: 5px 8px;
  }
  .prize-table th {
    text-align: center;
    font-weight: 700;
  }
  .data-table th {
    background: #f1f5f9;
    text-align: center;
    font-weight: 700;
    font-size: 12px;
  }
  .col-award { width: 22%; }
  .col-golfer { width: 44%; }
  .col-num { width: 11.33%; }
  .cell-div-title {
    text-decoration: underline;
  }
  .cut-sub {
    font-size: 11px;
    font-weight: 700;
  }
  .cell-award {
    text-align: center;
    font-weight: 700;
  }
  .cell-golfer {
    text-align: center;
  }
  .golfer-name {
    font-weight: 700;
  }
  .tie-note {
    font-size: 11.5px;
    font-style: italic;
    margin-top: 2px;
  }
  .cell-num,
  .cell-center {
    text-align: center;
  }
  .cell-bold {
    font-weight: 700;
  }
  .sub-block {
    margin-top: 10px;
    margin-bottom: 12px;
  }
  .sub-block-title {
    font-size: 13px;
    font-weight: 700;
    margin-bottom: 5px;
  }
  .prize-inline {
    font-size: 11px;
    font-style: italic;
  }
  .empty-note {
    font-size: 12.5px;
    font-style: italic;
    color: #475569;
    padding: 6px 0;
  }
  .mp-summary-box {
    border: 1px solid #000000;
    background: #f8fafc;
    padding: 6px 10px;
    font-size: 13px;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: center;
    margin-bottom: 10px;
  }
  .sc-card {
    border: 1px solid #000000;
    padding: 8px;
    margin-bottom: 10px;
    page-break-inside: avoid;
  }
  .sc-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 6px;
    font-size: 12.5px;
  }
  .sc-summary {
    font-size: 11.5px;
    margin: 3px 0 6px 0;
  }
  .sc-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
    margin-top: 4px;
    text-align: center;
  }
  .sc-table th,
  .sc-table td {
    border: 1px solid #000000;
    padding: 2px 3px;
  }
  .sc-table th {
    background: #f1f5f9;
  }
  .sc-head-col {
    width: 68px;
  }
  @media print {
    .official-doc-sheet {
      border: none;
      box-shadow: none;
      padding: 12px 18px;
      max-width: none;
    }
    .tech-placeholder-pill {
      display: none !important;
    }
  }
`;

/**
 * Render HTML preview trang A4 chuẩn theo mẫu Word Dragon Golf Links.
 */
export function renderOfficialExportPreviewHtml(model, rawOptions = null) {
  if (!model || !model.header) return "";
  const opts = rawOptions || model.options || {};
  const lang = opts.lang === "en" ? "en" : "vi";
  const isEn = lang === "en";
  const h = model.header;

  let romanIdx = 1;
  const sections = [];

  if (opts.includeTechnicalPrizes) {
    sections.push(renderTechnicalSectionHtml(model, romanIdx++, lang));
  }

  if (model.mode === "stroke") {
    if (opts.includeMainPrizes) {
      sections.push(renderStrokeMainPrizesHtml(model, romanIdx++, lang));
    }
    if (opts.includeGrossLeaderboard) {
      sections.push(`
        <section class="doc-section">
          <div class="doc-section-heading">${escapeHtml(`${toRoman(romanIdx++)}. ${isEn ? "GROSS LEADERBOARD" : "BẢNG XẾP HẠNG GROSS"}`)}</div>
          ${renderStrokeLeaderboardTableHtml(isEn ? "Overall Gross Standings" : "Tổng sắp Gross toàn giải", model.grossLeaderboard, model.formatType, true, lang)}
        </section>
      `);
    }
    if (opts.includeNetLeaderboard) {
      const label = model.formatType === "stroke_stableford" ? (isEn ? "STABLEFORD POINTS" : "ĐIỂM STABLEFORD") : "NET";
      sections.push(`
        <section class="doc-section">
          <div class="doc-section-heading">${escapeHtml(`${toRoman(romanIdx++)}. ${isEn ? `${label} LEADERBOARD` : `BẢNG XẾP HẠNG ${label}`}`)}</div>
          ${renderStrokeLeaderboardTableHtml(isEn ? `Overall ${label} Standings` : `Tổng sắp ${label} toàn giải`, model.netLeaderboard, model.formatType, true, lang)}
        </section>
      `);
    }
    if (opts.includeDivisionLeaderboards) {
      sections.push(`
        <section class="doc-section">
          <div class="doc-section-heading">${escapeHtml(`${toRoman(romanIdx++)}. ${isEn ? "DIVISION LEADERBOARDS" : "BẢNG XẾP HẠNG THEO BẢNG ĐẤU"}`)}</div>
          ${(model.divisionLeaderboards || [])
            .map((d) => renderStrokeLeaderboardTableHtml(d.headerTitle, d.rows, model.formatType, false, lang))
            .join("")}
        </section>
      `);
    }
    if (opts.includeTeamCompetition && model.teamCompetition?.enabled) {
      sections.push(renderTeamCompetitionSectionHtml(model, romanIdx++, lang));
    }
  } else if (opts.includeMatchPlayByDay) {
    sections.push(renderMatchPlayDaysHtml(model, romanIdx++, lang));
  }

  if (opts.includeScorecards) {
    sections.push(renderScorecardsSectionHtml(model, romanIdx++, lang));
  }

  const watermarkHtml = opts.includeWatermark
    ? `
      <div class="official-doc-watermark" aria-hidden="true">
        <img src="${escapeHtml(h.venueLogoUrl || "/logo-dragon.jpg")}" alt="" />
        <div class="official-doc-watermark-text">${escapeHtml(String(h.venueName || "DRAGON GOLF LINKS").toUpperCase())}</div>
      </div>
    `
    : "";

  const metaHtml = opts.includeMetadata
    ? `
      <div class="doc-meta-line">
        <strong>${isEn ? "Course:" : "Sân:"}</strong> ${escapeHtml(h.coursesText)} •
        <strong>${isEn ? "Format:" : "Thể thức:"}</strong> ${escapeHtml(h.formatLabel)} •
        <strong>${isEn ? "Status:" : "Trạng thái:"}</strong> ${escapeHtml(h.resultStatusLabel)} (${escapeHtml(h.officialLockedAtText || h.exportedAtText)})
      </div>
      ${h.peoriaSummaryText ? `<div class="doc-meta-line" style="font-style:italic;margin-top:2px;">${escapeHtml(h.peoriaSummaryText)}</div>` : ""}
    `
    : "";

  return `
    <style>${PREVIEW_DOCUMENT_CSS}</style>
    <div class="official-doc-sheet">
      ${watermarkHtml}
      <div class="official-doc-content">
        <header class="doc-header">
          ${
            opts.includeWatermark
              ? Array.isArray(h.logoUrls) && h.logoUrls.length > 1
                ? `<div style="display:inline-flex;align-items:center;justify-content:center;gap:12px;margin-bottom:8px;">${h.logoUrls
                    .map((u, idx) => `<img class="doc-logo-top" style="margin:0;" src="${escapeHtml(u)}" alt="Logo ${idx + 1}" />`)
                    .join("")}</div>`
                : `<img class="doc-logo-top" src="${escapeHtml(h.logoUrl || "/logo-dragon.jpg")}" alt="Logo" />`
              : ""
          }
          <h1 class="doc-title">${escapeHtml(h.title)}</h1>
          <p class="doc-dateline">${escapeHtml(h.dateLine)}</p>
          ${metaHtml}
        </header>
        ${
          sections.length > 0
            ? sections.join("")
            : `<div class="empty-note" style="text-align:center; padding: 24px 0;">Hãy chọn ít nhất 1 mục kết quả để hiển thị bản xem trước.</div>`
        }
      </div>
    </div>
  `;
}

/**
 * Tạo trang HTML độc lập để mở cửa sổ In / Lưu PDF từ trình duyệt.
 */
export function buildPrintableDocumentHtml(model, rawOptions = null) {
  const preview = renderOfficialExportPreviewHtml(model, rawOptions);
  const title = escapeHtml(model?.header?.title || "Kết quả giải đấu");
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>${title}</title>
  <style>
    body { margin: 0; padding: 16px; background: #ffffff; color: #000000; }
    @page { size: A4 portrait; margin: 14mm 12mm; }
  </style>
</head>
<body>
  ${preview}
</body>
</html>`;
}

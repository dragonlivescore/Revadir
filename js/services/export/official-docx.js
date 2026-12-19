/**
 * ============================================================================
 * TRÌNH TẠO FILE WORD (.DOCX / OOXML) KẾT QUẢ CHÍNH THỨC
 * ============================================================================
 * - Tuân thủ đúng bố cục file Word mẫu Dragon Golf Links:
 *   Tiêu đề + ngày sân + I. GIẢI KỸ THUẬT (để trống) + II. GIẢI THƯỞNG CHÍNH + Watermark.
 * - Mở rộng thêm Bảng xếp hạng Gross / Net / Division, Match Play theo ngày & Scorecard 18 hố.
 */

import { buildZipArchive } from "./zip-writer.js";
import { buildOfficialExportModel } from "./official-model.js";
import { buildExportManifest } from "./manifest.js";
import { ERROR_CODES, createAppError } from "../../utils/errors.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("official-docx");

function emitProgress(onProgress, percent, label) {
  if (typeof onProgress !== "function") return;
  try {
    const safePct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    onProgress(safePct, String(label || ""));
  } catch (_) {}
}

function toRoman(num) {
  const map = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
  return map[num - 1] || String(num);
}

/**
 * Escape XML 1.0 text/attribute và loại bỏ ký tự điều khiển bất hợp lệ.
 */
export function escapeXml(value) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildRunXml(text, opts = {}) {
  const boldXml = opts.bold ? "<w:b/>" : "";
  const italicXml = opts.italic ? "<w:i/>" : "";
  const underlineXml = opts.underline ? '<w:u w:val="single"/>' : "";
  const colorXml = opts.color ? `<w:color w:val="${escapeXml(opts.color)}"/>` : "";
  const vertAlignXml = opts.superscript ? '<w:vertAlign w:val="superscript"/>' : "";
  const sizeHalfPt = opts.size ? Number(opts.size) : 22; // default 11pt
  return `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>${boldXml}${italicXml}${underlineXml}${colorXml}${vertAlignXml}<w:sz w:val="${sizeHalfPt}"/><w:szCs w:val="${sizeHalfPt}"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function buildOrdinalRunsXml(text, opts = {}) {
  const str = String(text ?? "");
  const re = /\b(\d+)(st|nd|rd|th)\b/gi;
  let lastIdx = 0;
  let match;
  const runs = [];
  while ((match = re.exec(str)) !== null) {
    if (match.index > lastIdx) {
      runs.push(buildRunXml(str.slice(lastIdx, match.index), opts));
    }
    runs.push(buildRunXml(match[1], opts));
    runs.push(buildRunXml(match[2], { ...opts, superscript: true }));
    lastIdx = re.lastIndex;
  }
  if (runs.length === 0) return [buildRunXml(str, opts)];
  if (lastIdx < str.length) {
    runs.push(buildRunXml(str.slice(lastIdx), opts));
  }
  return runs;
}

function buildParagraphXml(runsOrText, opts = {}) {
  const align = opts.align || "left";
  const before = opts.spaceBefore !== undefined ? opts.spaceBefore : 40;
  const after = opts.spaceAfter !== undefined ? opts.spaceAfter : 60;
  const pageBreakXml = opts.pageBreakBefore ? "<w:pageBreakBefore/>" : "";
  const keepNextXml = opts.keepNext ? "<w:keepNext/>" : "";
  const runsXml = Array.isArray(runsOrText)
    ? runsOrText.join("")
    : buildRunXml(runsOrText, opts);
  return `<w:p><w:pPr>${pageBreakXml}${keepNextXml}<w:spacing w:before="${before}" w:after="${after}"/><w:jc w:val="${align}"/></w:pPr>${runsXml}</w:p>`;
}

function buildSectionHeadingXml(text, opts = {}) {
  return buildParagraphXml(
    [buildRunXml(text, { bold: true, underline: true, size: 24 })],
    {
      align: "left",
      spaceBefore: 160,
      spaceAfter: 90,
      keepNext: true,
      pageBreakBefore: Boolean(opts.pageBreakBefore)
    }
  );
}

function buildCellXml(paragraphsXml, opts = {}) {
  const widthDxa = Number(opts.widthDxa) || 1200;
  const vAlign = opts.vAlign || "center";
  const shadingXml = opts.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${escapeXml(opts.fill)}"/>` : "";
  const padTop = opts.padV !== undefined ? opts.padV : 70;
  const padSide = opts.padH !== undefined ? opts.padH : 110;
  return `<w:tc><w:tcPr><w:tcW w:w="${widthDxa}" w:type="dxa"/>${shadingXml}<w:tcMar><w:top w:w="${padTop}" w:type="dxa"/><w:bottom w:w="${padTop}" w:type="dxa"/><w:left w:w="${padSide}" w:type="dxa"/><w:right w:w="${padSide}" w:type="dxa"/></w:tcMar><w:vAlign w:val="${vAlign}"/></w:tcPr>${paragraphsXml}</w:tc>`;
}

function buildTableXml(colWidthsDxa, rowsXml, opts = {}) {
  const bordered = opts.bordered !== false;
  const totalWidth = colWidthsDxa.reduce((s, w) => s + w, 0);
  const gridCols = colWidthsDxa.map((w) => `<w:gridCol w:w="${w}"/>`).join("");
  const bordersXml = bordered
    ? `<w:tblBorders>
        <w:top w:val="single" w:sz="6" w:space="0" w:color="000000"/>
        <w:left w:val="single" w:sz="6" w:space="0" w:color="000000"/>
        <w:bottom w:val="single" w:sz="6" w:space="0" w:color="000000"/>
        <w:right w:val="single" w:sz="6" w:space="0" w:color="000000"/>
        <w:insideH w:val="single" w:sz="6" w:space="0" w:color="000000"/>
        <w:insideV w:val="single" w:sz="6" w:space="0" w:color="000000"/>
      </w:tblBorders>`
    : `<w:tblBorders>
        <w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="none"/>
        <w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/>
      </w:tblBorders>`;

  return `<w:tbl><w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/><w:jc w:val="center"/>${bordersXml}</w:tblPr><w:tblGrid>${gridCols}</w:tblGrid>${rowsXml}</w:tbl>`;
}

function buildTechnicalSectionXml(model, romanNum, lang = "vi") {
  const tech = model.technicalPrizes;
  if (!tech) return "";
  // Tổng bề rộng ~ 9500 dxa (khớp A4 trừ lề) — 5 cột sạch không dấu chấm để BTC gõ trực tiếp vào ô
  const cols = [400, 3800, 3500, 1050, 750];
  const makeGroupRows = (rows) =>
    rows
      .map((r) => {
        const c1 = buildCellXml(buildParagraphXml("•", { align: "center", bold: true, size: 22, spaceBefore: 10, spaceAfter: 10 }), { widthDxa: cols[0], padV: 25, padH: 40 });
        const c2 = buildCellXml(buildParagraphXml(r.label, { align: "left", size: 22, spaceBefore: 10, spaceAfter: 10 }), { widthDxa: cols[1], padV: 25, padH: 40 });
        const c3 = buildCellXml(buildParagraphXml("", { align: "left", size: 22, spaceBefore: 10, spaceAfter: 10 }), { widthDxa: cols[2], padV: 25, padH: 40 });
        const c4 = buildCellXml(buildParagraphXml("", { align: "right", size: 22, spaceBefore: 10, spaceAfter: 10 }), { widthDxa: cols[3], padV: 25, padH: 40 });
        const c5 = buildCellXml(buildParagraphXml(r.unitHint, { align: "left", size: 22, spaceBefore: 10, spaceAfter: 10 }), { widthDxa: cols[4], padV: 25, padH: 40 });
        return `<w:tr>${c1}${c2}${c3}${c4}${c5}</w:tr>`;
      })
      .join("");

  const spacerRow = `<w:tr>${cols
    .map((w) => buildCellXml(buildParagraphXml("", { size: 12, spaceBefore: 0, spaceAfter: 0 }), { widthDxa: w, padV: 30, padH: 40 }))
    .join("")}</w:tr>`;

  return (
    buildSectionHeadingXml(`${toRoman(romanNum)}. ${lang === "en" ? "TECHNICAL PRIZES:" : "GIẢI KỸ THUẬT:"}`) +
    buildTableXml(
      cols,
      makeGroupRows(tech.longestDriveRows || []) + spacerRow + makeGroupRows(tech.nearestToPinRows || []),
      { bordered: false }
    )
  );
}

function buildPrizeTableXml(headerCells, dataRows) {
  const cols = [2100, 4200, 1100, 1000, 1300]; // 9700 dxa
  const headerRowXml = `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${headerCells
    .map((cell, idx) => {
      const paras = Array.isArray(cell.lines)
        ? cell.lines.map((l, lineIdx) =>
            buildParagraphXml(l, {
              align: "center",
              bold: true,
              underline: Boolean(cell.underline && lineIdx === 0),
              size: lineIdx === 0 ? 22 : 18,
              spaceBefore: 15,
              spaceAfter: 15
            })
          ).join("")
        : buildParagraphXml(cell.text || "", {
            align: "center",
            bold: true,
            underline: Boolean(cell.underline),
            size: 22,
            spaceBefore: 15,
            spaceAfter: 15
          });
      return buildCellXml(paras, { widthDxa: cols[idx], padV: 70, padH: 90 });
    })
    .join("")}</w:tr>`;

  const bodyRowsXml = dataRows
    .map((r) => {
      const golferParas = [
        buildParagraphXml(r.golferName, { align: "center", bold: true, size: 22, spaceBefore: 15, spaceAfter: 15 })
      ];
      if (r.tieBreakNote) {
        golferParas.push(
          buildParagraphXml(r.tieBreakNote, { align: "center", italic: true, size: 20, spaceBefore: 0, spaceAfter: 15 })
        );
      }
      const cells = [
        buildCellXml(
          buildParagraphXml(buildOrdinalRunsXml(r.awardLabel, { bold: true, size: 22 }), {
            align: "center",
            spaceBefore: 15,
            spaceAfter: 15
          }),
          { widthDxa: cols[0] }
        ),
        buildCellXml(golferParas.join(""), { widthDxa: cols[1] }),
        buildCellXml(buildParagraphXml(r.grossText, { align: "center", bold: true, size: 22, spaceBefore: 15, spaceAfter: 15 }), { widthDxa: cols[2] }),
        buildCellXml(buildParagraphXml(r.hdcText, { align: "center", bold: true, size: 22, spaceBefore: 15, spaceAfter: 15 }), { widthDxa: cols[3] }),
        buildCellXml(buildParagraphXml(r.netText, { align: "center", bold: true, size: 22, spaceBefore: 15, spaceAfter: 15 }), { widthDxa: cols[4] })
      ];
      return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cells.join("")}</w:tr>`;
    })
    .join("");

  return buildTableXml(cols, headerRowXml + bodyRowsXml, { bordered: true }) + buildParagraphXml("", { spaceBefore: 0, spaceAfter: 120, size: 14 });
}

function buildStrokeMainPrizesXml(model, romanNum, lang = "vi") {
  const mp = model.mainPrizes;
  if (!mp) return "";
  const isEn = lang === "en";
  const golferColLabel = isEn ? "GOLFER NAME" : "TÊN GOLFER";
  const parts = [buildSectionHeadingXml(`${toRoman(romanNum)}. ${isEn ? "MAIN PRIZES" : "GIẢI THƯỞNG CHÍNH"}`)];

  if (mp.grandPrizes && mp.grandPrizes.length > 0) {
    parts.push(
      buildPrizeTableXml(
        [
          { text: "" },
          { text: golferColLabel },
          { text: "GROSS" },
          { text: "HDC" },
          { text: "NET" }
        ],
        mp.grandPrizes
      )
    );
  }

  (mp.divisionTables || []).forEach((div) => {
    const netLines = div.netHeaderSub ? [div.netColumnLabel, div.netHeaderSub] : [div.netColumnLabel];
    parts.push(
      buildPrizeTableXml(
        [
          { text: div.headerTitle, underline: true },
          { text: golferColLabel },
          { text: "GROSS" },
          { text: "HDC" },
          { lines: netLines }
        ],
        div.rows
      )
    );
  });

  return parts.join("");
}

function buildLeaderboardTableXml(title, rows, formatType, showDivCol = true, lang = "vi") {
  const isStableford = formatType === "stroke_stableford";
  const isEn = lang === "en";
  let out = buildParagraphXml(`${title} (${rows.length} ${isEn ? "Golfers" : "Golfer"})`, {
    bold: true,
    size: 22,
    spaceBefore: 120,
    spaceAfter: 60,
    keepNext: true
  });

  if (!rows || rows.length === 0) {
    return out + buildParagraphXml(isEn ? "No golfer score data yet." : "Chưa có dữ liệu golfer thi đấu.", { italic: true, size: 20 });
  }

  const cols = showDivCol
    ? [700, 3100, 1100, 950, 950, 950, 950, 1000]
    : [800, 3600, 1050, 1050, 1050, 1050, 1100];
  const headers = showDivCol
    ? isEn
      ? ["RANK", "GOLFER NAME", "DIV", "COURSE", "THRU", "HDC", "GROSS", isStableford ? "POINTS" : "NET"]
      : ["HẠNG", "TÊN GOLFER", "BẢNG", "SÂN", "THRU", "HDC", "GROSS", isStableford ? "ĐIỂM" : "NET"]
    : isEn
      ? ["RANK", "GOLFER NAME", "COURSE", "THRU", "HDC", "GROSS", isStableford ? "POINTS" : "NET"]
      : ["HẠNG", "TÊN GOLFER", "SÂN", "THRU", "HDC", "GROSS", isStableford ? "ĐIỂM" : "NET"];

  const headerXml = `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${headers
    .map((h, i) =>
      buildCellXml(buildParagraphXml(h, { align: "center", bold: true, size: 18, spaceBefore: 10, spaceAfter: 10 }), {
        widthDxa: cols[i],
        fill: "F1F5F9",
        padV: 50,
        padH: 60
      })
    )
    .join("")}</w:tr>`;

  const rowsXml = rows
    .map((g) => {
      const nameText = g.prizeLabel ? `${g.name} (${g.prizeLabel})` : g.name;
      const netOrPts = isStableford ? (g.played > 0 ? String(g.stablefordTotal) : "-") : g.netText;
      const vals = showDivCol
        ? [g.rankLabel, nameText, g.divisionName, g.courseCombo, g.thruLabel, String(g.effectiveHdc ?? ""), g.grossText, netOrPts]
        : [g.rankLabel, nameText, g.courseCombo, g.thruLabel, String(g.effectiveHdc ?? ""), g.grossText, netOrPts];
      return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${vals
        .map((v, i) =>
          buildCellXml(
            buildParagraphXml(
              i === 1 && isEn ? buildOrdinalRunsXml(v, { bold: true, size: 19 }) : v,
              {
                align: i === 1 ? "left" : "center",
                bold: i === 0 || i === 1 || i === vals.length - 1 || i === vals.length - 2,
                size: 19,
                spaceBefore: 10,
                spaceAfter: 10
              }
            ),
            { widthDxa: cols[i], padV: 45, padH: 60 }
          )
        )
        .join("")}</w:tr>`;
    })
    .join("");

  return out + buildTableXml(cols, headerXml + rowsXml, { bordered: true });
}

function buildTeamCompetitionSectionXml(model, romanNum, lang = "vi") {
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
  const parts = [
    buildSectionHeadingXml(`${toRoman(romanNum)}. ${headingText}`, { pageBreakBefore: true }),
    buildParagraphXml(tc.ruleSummary || "", {
      italic: true,
      size: 19,
      color: "334155",
      spaceBefore: 0,
      spaceAfter: 90
    })
  ];

  const standings = tc.standings || [];
  const divisions = tc.divisions || [];

  if (standings.length === 0) {
    parts.push(buildParagraphXml(isEn ? "No team competition data yet." : "Chưa có dữ liệu đội thi đấu đồng đội.", { italic: true, size: 20 }));
    return parts.join("");
  }

  // 1. Bảng Tổng Sắp Giải Đồng Đội (tổng bề rộng 9700 dxa)
  parts.push(
    buildParagraphXml(
      isEn ? `1. ${tc.title} Standings (${standings.length} Teams)` : `1. Bảng Tổng Sắp ${tc.title} (${standings.length} Đội)`,
      {
        bold: true,
        size: 22,
        spaceBefore: 40,
        spaceAfter: 60,
        keepNext: true
      }
    )
  );

  const divCount = Math.max(1, divisions.length);
  const rankColW = 1450;
  const netColW = 1350;
  const hdcColW = 1150;
  const divColW = Math.min(1100, Math.floor(3300 / divCount));
  const clubColW = Math.max(1800, 9700 - rankColW - netColW - hdcColW - divColW * divCount);
  const standingsCols = [rankColW, clubColW, ...divisions.map(() => divColW), netColW, hdcColW];

  const playerUnit = isEn ? "Players" : "VĐV";
  const standingsHeaders = [
    isEn ? "AWARD / RANK" : "GIẢI / HẠNG",
    isEn ? "CLUB / TEAM" : "CLB / ĐỘI",
    ...divisions.map((d) => `${d.name.toUpperCase()}\n(Top ${tc.countBestPerDiv})`),
    isEn ? `TOTAL NET\n(${tc.targetCountedTotal} ${playerUnit})` : `TỔNG NET\n(${tc.targetCountedTotal} VĐV)`,
    isEn ? `TOTAL HDC\n(${tc.targetCountedTotal} ${playerUnit})` : `TỔNG HDC\n(${tc.targetCountedTotal} VĐV)`
  ];

  const standingsHeaderRowXml = `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${standingsHeaders
    .map((h, i) => {
      const lines = String(h).split("\n");
      const paras = lines
        .map((line, lIdx) =>
          buildParagraphXml(line, {
            align: "center",
            bold: true,
            size: lIdx === 0 ? 19 : 16,
            spaceBefore: 8,
            spaceAfter: 8
          })
        )
        .join("");
      return buildCellXml(paras, { widthDxa: standingsCols[i], fill: "F1F5F9", padV: 55, padH: 55 });
    })
    .join("")}</w:tr>`;

  const standingsBodyXml = standings
    .map((team) => {
      const clubParas = [
        buildParagraphXml(team.clubName, { align: "left", bold: true, size: 21, spaceBefore: 10, spaceAfter: 10 })
      ];
      if (team.tieBreakNote) {
        clubParas.push(
          buildParagraphXml(`(${team.tieBreakNote})`, {
            align: "left",
            italic: true,
            size: 18,
            color: team.needsDrawLot ? "991B1B" : "334155",
            spaceBefore: 0,
            spaceAfter: 10
          })
        );
      }

      const cells = [
        buildCellXml(
          buildParagraphXml(
            isEn ? buildOrdinalRunsXml(team.awardLabel, { bold: true, size: 20 }) : team.awardLabel,
            { align: "center", bold: true, size: 20, spaceBefore: 10, spaceAfter: 10 }
          ),
          { widthDxa: standingsCols[0], padV: 55, padH: 55 }
        ),
        buildCellXml(clubParas.join(""), { widthDxa: standingsCols[1], padV: 55, padH: 75 }),
        ...divisions.map((d, dIdx) => {
          const ds = (team.divisionScores || []).find((x) => x.code === d.code);
          const cellParas = [
            buildParagraphXml(ds?.text || "-", { align: "center", bold: true, size: 20, spaceBefore: 8, spaceAfter: 4 })
          ];
          if (ds?.subText) {
            cellParas.push(
              buildParagraphXml(ds.subText, { align: "center", size: 16, color: "475569", spaceBefore: 0, spaceAfter: 8 })
            );
          }
          return buildCellXml(cellParas.join(""), { widthDxa: standingsCols[2 + dIdx], padV: 45, padH: 45 });
        }),
        buildCellXml(
          buildParagraphXml(team.totalNetText, { align: "center", bold: true, size: 22, spaceBefore: 10, spaceAfter: 10 }),
          { widthDxa: standingsCols[2 + divCount], fill: "ECFDF5", padV: 55, padH: 55 }
        ),
        buildCellXml(
          buildParagraphXml(team.totalTeamHdcText, { align: "center", bold: true, size: 20, spaceBefore: 10, spaceAfter: 10 }),
          { widthDxa: standingsCols[3 + divCount], padV: 55, padH: 55 }
        )
      ];
      return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cells.join("")}</w:tr>`;
    })
    .join("");

  parts.push(
    buildTableXml(standingsCols, standingsHeaderRowXml + standingsBodyXml, { bordered: true }),
    buildParagraphXml("", { spaceBefore: 0, spaceAfter: 80, size: 12 })
  );

  // 2. Chi tiết 12 VĐV từng CLB
  const details = tc.teamDetails || [];
  if (details.length > 0) {
    parts.push(
      buildParagraphXml(isEn ? `2. Player Breakdown by Team` : `2. Chi Tiết Kết Quả Vận Động Viên Theo Từng Đội`, {
        bold: true,
        size: 22,
        spaceBefore: 100,
        spaceAfter: 50,
        keepNext: true
      })
    );

    const detailCols = [900, 3100, 850, 900, 1200, 1150, 1600]; // 9700 dxa
    const detailHeaders = isEn
      ? ["DIV", "PLAYER NAME", "THRU", "GROSS", "TEAM HDC", "TEAM NET", "STATUS"]
      : ["BẢNG", "TÊN VĐV", "THRU", "GROSS", "HDC ĐĐ", "NET ĐĐ", "GHI CHÚ"];

    details.forEach((td, tIdx) => {
      parts.push(
        buildParagraphXml(
          [
            buildRunXml(`${tIdx + 1}. ${td.clubName} — ${td.awardLabel} `, { bold: true, size: 21 }),
            buildRunXml(`(${td.summaryLine})`, { italic: true, size: 19, color: "334155" })
          ],
          { spaceBefore: 100, spaceAfter: 45, keepNext: true }
        )
      );

      if (!td.rows || td.rows.length === 0) {
        parts.push(buildParagraphXml(isEn ? "No players assigned to this team yet." : "Chưa có VĐV nào được đánh dấu cho đội này.", { italic: true, size: 19 }));
        return;
      }

      const dHeaderXml = `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${detailHeaders
        .map((h, i) =>
          buildCellXml(buildParagraphXml(h, { align: "center", bold: true, size: 18, spaceBefore: 8, spaceAfter: 8 }), {
            widthDxa: detailCols[i],
            fill: "F1F5F9",
            padV: 45,
            padH: 50
          })
        )
        .join("")}</w:tr>`;

      const dRowsXml = td.rows
        .map((r) => {
          const vals = [r.divisionName, r.name, r.thruLabel, r.grossText, r.hdcText, r.netText, r.statusLabel];
          const muted = r.isDropped || r.isExcluded;
          const rowFill = r.isCounted ? "F0FDF4" : "";
          return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${vals
            .map((v, i) =>
              buildCellXml(
                buildParagraphXml(v, {
                  align: i === 1 ? "left" : "center",
                  bold: !muted && (i === 1 || i === 5 || i === 6),
                  italic: muted && (i === 5 || i === 6),
                  color: muted ? "64748B" : "000000",
                  size: 18,
                  spaceBefore: 8,
                  spaceAfter: 8
                }),
                { widthDxa: detailCols[i], fill: rowFill, padV: 40, padH: 50 }
              )
            )
            .join("")}</w:tr>`;
        })
        .join("");

      parts.push(buildTableXml(detailCols, dHeaderXml + dRowsXml, { bordered: true }));
    });
  }

  return parts.join("");
}

function buildMatchPlaySectionXml(model, romanNum, lang = "vi") {
  const mp = model.matchPlay;
  if (!mp) return "";
  const isEn = lang === "en";
  const parts = [
    buildSectionHeadingXml(`${toRoman(romanNum)}. ${isEn ? "MATCH PLAY RESULTS BY DAY" : "KẾT QUẢ ĐỐI KHÁNG THEO NGÀY"}`),
    buildParagraphXml(
      isEn
        ? `${mp.teamAName}: ${mp.confirmedA} pts  |  ${mp.teamBName}: ${mp.confirmedB} pts  |  Status: ${mp.championLabel} (${mp.countFinished}/${mp.totalMatches} matches)`
        : `${mp.teamAName}: ${mp.confirmedA} điểm  |  ${mp.teamBName}: ${mp.confirmedB} điểm  |  Kết luận: ${mp.championLabel} (${mp.countFinished}/${mp.totalMatches} trận)`,
      { align: "center", bold: true, size: 22, spaceBefore: 40, spaceAfter: 100 }
    )
  ];

  const cols = [850, 800, 2650, 2650, 1100, 1650];
  const headers = isEn
    ? ["MATCH", "FMT", mp.teamAName, mp.teamBName, "H-CAP", "RESULT"]
    : ["TRẬN", "TT", mp.teamAName, mp.teamBName, "CHẤP", "KẾT QUẢ"];

  (mp.days || []).forEach((day) => {
    parts.push(
      buildParagraphXml(
        `${day.title} (${mp.teamAName}: ${day.confirmedA} — ${mp.teamBName}: ${day.confirmedB})`,
        { bold: true, size: 22, spaceBefore: 120, spaceAfter: 60, keepNext: true }
      )
    );
    if (!day.matches || day.matches.length === 0) {
      parts.push(buildParagraphXml(isEn ? "No matches scheduled for this day." : "Chưa có trận đấu trong ngày này.", { italic: true, size: 20 }));
      return;
    }

    const headerXml = `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${headers
      .map((h, i) =>
        buildCellXml(buildParagraphXml(h, { align: "center", bold: true, size: 18, spaceBefore: 10, spaceAfter: 10 }), {
          widthDxa: cols[i],
          fill: "F1F5F9",
          padV: 50,
          padH: 60
        })
      )
      .join("")}</w:tr>`;

    const bodyXml = day.matches
      .map((m) => {
        const vals = [m.matchCode, m.format, m.teamAText, m.teamBText, m.upLabel, m.resultText];
        return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${vals
          .map((v, i) =>
            buildCellXml(
              buildParagraphXml(v, {
                align: i === 2 || i === 3 ? "left" : "center",
                bold: i === 0 || i === 5,
                size: 19,
                spaceBefore: 10,
                spaceAfter: 10
              }),
              { widthDxa: cols[i], padV: 45, padH: 60 }
            )
          )
          .join("")}</w:tr>`;
      })
      .join("");

    parts.push(buildTableXml(cols, headerXml + bodyXml, { bordered: true }));
  });

  return parts.join("");
}

function buildScorecardsSectionXml(model, romanNum, onProgress = null, lang = "vi") {
  const cards = model.scorecards || [];
  const isEn = lang === "en";
  const parts = [
    buildSectionHeadingXml(
      `${toRoman(romanNum)}. ${isEn ? "DETAILED SCORECARDS (18 HOLES)" : "PHIẾU KẾT QUẢ CHI TIẾT (18 HỐ)"}`,
      { pageBreakBefore: true }
    )
  ];
  if (cards.length === 0) {
    parts.push(buildParagraphXml(isEn ? "No detailed scorecards yet." : "Chưa có phiếu điểm chi tiết.", { italic: true, size: 20 }));
    return parts.join("");
  }

  const cols = [1500, 740, 740, 740, 740, 740, 740, 740, 740, 740, 1540]; // 9700 dxa

  const makeNineTable = (nineLabel, holes, sumLabel, parSum, scoreSum, kind = "stroke") => {
    const hCells = [nineLabel, ...holes.map((h) => String(h.holeNumber)), sumLabel];
    const pCells = ["Par", ...holes.map((h) => String(h.par)), String(parSum)];
    const sCells = [
      kind === "stroke" ? (isEn ? "Score" : "Gậy") : isEn ? "Win" : "Thắng",
      ...holes.map((h) => h.text),
      scoreSum !== undefined ? String(scoreSum) : "-"
    ];

    const mkRow = (arr, isHeader = false) =>
      `<w:tr><w:trPr><w:cantSplit/></w:trPr>${arr
        .map((val, i) =>
          buildCellXml(
            buildParagraphXml(val, {
              align: "center",
              bold: isHeader || i === 0 || i === arr.length - 1,
              size: 17,
              spaceBefore: 5,
              spaceAfter: 5
            }),
            { widthDxa: cols[i], fill: isHeader ? "F1F5F9" : "", padV: 30, padH: 25 }
          )
        )
        .join("")}</w:tr>`;

    return buildTableXml(cols, mkRow(hCells, true) + mkRow(pCells) + mkRow(sCells), { bordered: true });
  };

  const reportStep = Math.max(1, Math.floor(cards.length / 10));
  cards.forEach((card, idx) => {
    parts.push(
      buildParagraphXml(
        [
          buildRunXml(`${card.title} `, { bold: true, size: 21 }),
          buildRunXml(`(${card.subtitle})`, { size: 19, color: "475569" })
        ],
        { spaceBefore: 120, spaceAfter: 20, keepNext: true }
      ),
      buildParagraphXml(card.summaryLine, { italic: true, size: 19, spaceBefore: 0, spaceAfter: 40, keepNext: true }),
      makeNineTable(card.frontLabel, card.frontHoles, "OUT", card.frontPar, card.frontOutGross, card.kind),
      buildParagraphXml("", { size: 8, spaceBefore: 0, spaceAfter: 20 }),
      makeNineTable(
        card.backLabel,
        card.backHoles,
        card.kind === "stroke" ? "IN" : "TOT",
        card.backPar,
        card.kind === "stroke" ? card.backInGross : "-",
        card.kind
      )
    );
    if (onProgress && ((idx + 1) % reportStep === 0 || idx === cards.length - 1)) {
      const pct = 50 + Math.round(((idx + 1) / cards.length) * 35);
      emitProgress(onProgress, pct, `Đang dựng phiếu điểm (${idx + 1}/${cards.length})...`);
    }
  });

  return parts.join("");
}

function buildHeaderXml(model, options, hasLogoMedia) {
  if (!options.includeWatermark) {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p/>
</w:hdr>`;
  }

  const venueUpper = String(model?.header?.venueName || "DRAGON GOLF LINKS").toUpperCase();
  if (hasLogoMedia) {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:v="urn:schemas-microsoft-com:vml"
       xmlns:o="urn:schemas-microsoft-com:office:office">
  <w:p>
    <w:r>
      <w:rPr><w:noProof/></w:rPr>
      <w:pict>
        <v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75" o:preferrelative="t" path="m@4@5l@4@11@9@11@9@5xe" filled="f" stroked="f">
          <v:stroke joinstyle="miter"/>
          <v:formulas>
            <v:f eqn="if lineDrawn pixelLineWidth 0"/>
            <v:f eqn="sum @0 1 0"/>
            <v:f eqn="sum 0 0 @1"/>
            <v:f eqn="prod @2 1 2"/>
            <v:f eqn="prod @3 21600 pixelWidth"/>
            <v:f eqn="prod @3 21600 pixelHeight"/>
            <v:f eqn="sum @0 0 1"/>
            <v:f eqn="prod @6 1 2"/>
            <v:f eqn="prod @7 21600 pixelWidth"/>
            <v:f eqn="sum @8 21600 0"/>
            <v:f eqn="prod @7 21600 pixelHeight"/>
            <v:f eqn="sum @10 21600 0"/>
          </v:formulas>
          <v:path o:extrusionok="f" gradientshapeok="t" o:connecttype="rect"/>
          <o:lock v:ext="edit" aspectratio="t"/>
        </v:shapetype>
        <v:shape id="DglWatermarkLogo" o:spid="_x0000_s2049" type="#_x0000_t75"
          style="position:absolute;margin-left:0;margin-top:0;width:360pt;height:360pt;z-index:-251658240;mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin"
          o:allowincell="f">
          <v:imagedata r:id="rIdWatermark" o:title="${escapeXml(venueUpper)}" gain="19661f" blacklevel="22938f"/>
        </v:shape>
      </w:pict>
    </w:r>
  </w:p>
</w:hdr>`;
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
       xmlns:v="urn:schemas-microsoft-com:vml"
       xmlns:o="urn:schemas-microsoft-com:office:office">
  <w:p>
    <w:r>
      <w:rPr><w:noProof/></w:rPr>
      <w:pict>
        <v:shapetype id="_x0000_t136" coordsize="21600,21600" o:spt="136" adj="10800" path="m@7,l@8,m@5,21600l@6,21600e">
          <v:formulas>
            <v:f eqn="sum #0 0 10800"/><v:f eqn="prod #0 2 1"/><v:f eqn="sum 21600 0 @1"/><v:f eqn="sum 0 0 @2"/>
            <v:f eqn="sum 21600 0 @3"/><v:f eqn="if @0 @3 0"/><v:f eqn="if @0 21600 @1"/><v:f eqn="if @0 0 @2"/>
            <v:f eqn="if @0 @4 21600"/><v:f eqn="mid @5 @6"/><v:f eqn="mid @8 @5"/><v:f eqn="mid @7 @8"/>
            <v:f eqn="mid @6 @7"/><v:f eqn="sum @6 0 @5"/>
          </v:formulas>
          <v:path textpathok="t" o:connecttype="custom" o:connectlocs="@9,0;@10,10800;@11,21600;@12,10800" o:connectangles="270,180,90,0"/>
          <v:textpath on="t" fitshape="t"/>
          <o:lock v:ext="edit" text="t" shapetype="t"/>
        </v:shapetype>
        <v:shape id="DglWatermarkText" o:spid="_x0000_s2050" type="#_x0000_t136"
          style="position:absolute;margin-left:0;margin-top:0;width:420pt;height:75pt;z-index:-251658240;mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin"
          o:allowincell="f" fillcolor="#d9ead3" stroked="f">
          <v:fill opacity=".35"/>
          <v:textpath style="font-family:&quot;Times New Roman&quot;;font-size:36pt;font-weight:bold" string="${escapeXml(venueUpper)}"/>
        </v:shape>
      </w:pict>
    </w:r>
  </w:p>
</w:hdr>`;
}

/**
 * Tạo byte Array cho tệp Word (.docx) hợp lệ từ `model` (dùng được cả trong trình duyệt & Node test).
 */
export function buildOfficialDocxBytes(model, rawOptions = null, assetOptions = {}) {
  const safeModel = model || {};
  const opts = rawOptions || safeModel.options || {};
  const lang = opts.lang === "en" ? "en" : "vi";
  const isEn = lang === "en";
  const h = safeModel.header || {};
  const onProgress =
    typeof assetOptions?.onProgress === "function"
      ? assetOptions.onProgress
      : typeof opts?.onProgress === "function"
        ? opts.onProgress
        : null;

  emitProgress(onProgress, 20, "Đang dựng tiêu đề và cấu trúc tài liệu Word...");

  const logoBytes =
    opts.includeWatermark && assetOptions?.logoBytes instanceof Uint8Array && assetOptions.logoBytes.length > 0
      ? assetOptions.logoBytes
      : null;
  const logoExt = String(assetOptions?.logoExt || "jpg").toLowerCase() === "png" ? "png" : "jpg";
  const hasLogoMedia = Boolean(logoBytes);

  let romanIdx = 1;
  const bodyBlocks = [
    buildParagraphXml(h.title || (isEn ? "TOURNAMENT RESULTS" : "KẾT QUẢ GIẢI GOLF"), { align: "center", bold: true, size: 28, spaceBefore: 0, spaceAfter: 40 }),
    buildParagraphXml(h.dateLine || "", { align: "center", italic: true, size: 22, spaceBefore: 0, spaceAfter: 60 })
  ];

  if (opts.includeMetadata) {
    const metaLine = isEn
      ? `Course: ${h.coursesText || ""} | Format: ${h.formatLabel || ""} | Status: ${h.resultStatusLabel || ""} (${h.officialLockedAtText || h.exportedAtText || ""})`
      : `Sân: ${h.coursesText || ""} | Thể thức: ${h.formatLabel || ""} | Trạng thái: ${h.resultStatusLabel || ""} (${h.officialLockedAtText || h.exportedAtText || ""})`;
    bodyBlocks.push(
      buildParagraphXml(metaLine, {
        align: "center",
        size: 18,
        color: "475569",
        spaceBefore: 0,
        spaceAfter: h.peoriaSummaryText ? 40 : 120
      })
    );
    if (h.peoriaSummaryText) {
      bodyBlocks.push(
        buildParagraphXml(h.peoriaSummaryText, {
          align: "center",
          italic: true,
          size: 18,
          color: "475569",
          spaceBefore: 0,
          spaceAfter: 100
        })
      );
    }
  }

  if (opts.includeTechnicalPrizes) {
    bodyBlocks.push(buildTechnicalSectionXml(safeModel, romanIdx++, lang));
  }

  if (safeModel.mode === "stroke") {
    if (opts.includeMainPrizes) {
      bodyBlocks.push(buildStrokeMainPrizesXml(safeModel, romanIdx++, lang));
    }
    if (opts.includeGrossLeaderboard) {
      bodyBlocks.push(
        buildSectionHeadingXml(`${toRoman(romanIdx++)}. ${isEn ? "GROSS LEADERBOARD" : "BẢNG XẾP HẠNG GROSS"}`, { pageBreakBefore: true }),
        buildLeaderboardTableXml(isEn ? "Overall Gross Standings" : "Tổng sắp Gross toàn giải", safeModel.grossLeaderboard || [], safeModel.formatType, true, lang)
      );
    }
    if (opts.includeNetLeaderboard) {
      const label = safeModel.formatType === "stroke_stableford" ? (isEn ? "STABLEFORD POINTS" : "ĐIỂM STABLEFORD") : "NET";
      bodyBlocks.push(
        buildSectionHeadingXml(`${toRoman(romanIdx++)}. ${isEn ? `${label} LEADERBOARD` : `BẢNG XẾP HẠNG ${label}`}`, { pageBreakBefore: true }),
        buildLeaderboardTableXml(isEn ? `Overall ${label} Standings` : `Tổng sắp ${label} toàn giải`, safeModel.netLeaderboard || [], safeModel.formatType, true, lang)
      );
    }
    if (opts.includeDivisionLeaderboards) {
      bodyBlocks.push(buildSectionHeadingXml(`${toRoman(romanIdx++)}. ${isEn ? "DIVISION LEADERBOARDS" : "BẢNG XẾP HẠNG THEO BẢNG ĐẤU"}`, { pageBreakBefore: true }));
      (safeModel.divisionLeaderboards || []).forEach((div) => {
        bodyBlocks.push(buildLeaderboardTableXml(div.headerTitle, div.rows || [], safeModel.formatType, false, lang));
      });
    }
    if (opts.includeTeamCompetition && safeModel.teamCompetition?.enabled) {
      bodyBlocks.push(buildTeamCompetitionSectionXml(safeModel, romanIdx++, lang));
    }
  } else if (opts.includeMatchPlayByDay) {
    bodyBlocks.push(buildMatchPlaySectionXml(safeModel, romanIdx++, lang));
  }

  emitProgress(onProgress, 48, "Đang hoàn thiện bảng kết quả chính...");

  if (opts.includeScorecards) {
    bodyBlocks.push(buildScorecardsSectionXml(safeModel, romanIdx++, onProgress, lang));
  }

  emitProgress(onProgress, 88, "Đang đóng gói tệp Word (.docx) và manifest...");

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyBlocks.join("")}
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rIdHeader1"/>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
</w:styles>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdHeader1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
</Relationships>`;

  const imgContentType =
    hasLogoMedia
      ? logoExt === "png"
        ? '<Default Extension="png" ContentType="image/png"/>'
        : '<Default Extension="jpg" ContentType="image/jpeg"/>'
      : "";

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="json" ContentType="application/json"/>
  ${imgContentType}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
</Types>`;

  const manifestPayload =
    safeModel.manifest && typeof safeModel.manifest === "object"
      ? safeModel.manifest
      : buildExportManifest({
          officialStatus: h.resultStatus || "DRAFT",
          exportKind: "result",
          options: opts,
          generatedAt: safeModel.exportedAt ? new Date(safeModel.exportedAt).toISOString() : undefined
        });

  const entries = [
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: rootRelsXml },
    { name: "word/document.xml", data: documentXml },
    { name: "word/styles.xml", data: stylesXml },
    { name: "word/_rels/document.xml.rels", data: docRelsXml },
    { name: "word/header1.xml", data: buildHeaderXml(safeModel, opts, hasLogoMedia) },
    { name: "dgl-manifest.json", data: JSON.stringify(manifestPayload, null, 2) }
  ];

  if (hasLogoMedia) {
    entries.push(
      {
        name: "word/_rels/header1.xml.rels",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdWatermark" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.${logoExt}"/>
</Relationships>`
      },
      { name: `word/media/logo.${logoExt}`, data: logoBytes }
    );
  }

  const archiveBytes = buildZipArchive(entries, new Date(safeModel.exportedAt || Date.now()));
  emitProgress(onProgress, 100, "Hoàn tất tạo tệp Word (.docx)");
  return archiveBytes;
}

function decodeBase64ToBytes(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const binStr = atob(clean);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
  return bytes;
}

/**
 * Chuyển đổi ảnh WebP / GIF / SVG sang PNG thông qua Canvas để tương thích 100% với Microsoft Word (.docx).
 */
async function convertImageSrcToPngBytes(src) {
  if (typeof Image !== "function" || typeof document === "undefined") return null;
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const w = Math.max(1, img.naturalWidth || img.width || 160);
          const h = Math.max(1, img.naturalHeight || img.height || 160);
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
          const pngDataUrl = canvas.toDataURL("image/png");
          const match = String(pngDataUrl || "").match(/^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/i);
          if (!match) {
            resolve(null);
            return;
          }
          resolve({ logoBytes: decodeBase64ToBytes(match[1]), logoExt: "png" });
        } catch (_) {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = src;
    } catch (_) {
      resolve(null);
    }
  });
}

export async function resolveLogoAssetBytes(logoUrl) {
  if (!logoUrl) return null;
  try {
    const str = String(logoUrl).trim();
    const directMatch = str.match(/^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (directMatch) {
      const ext = directMatch[1].toLowerCase() === "png" ? "png" : "jpg";
      return { logoBytes: decodeBase64ToBytes(directMatch[2]), logoExt: ext };
    }
    // Logo tải lên từ máy thường được trình duyệt nén WebP -> tự chuyển sang PNG để Word hiển thị chuẩn!
    if (/^data:image\/(webp|gif|svg\+xml);base64,/i.test(str)) {
      return await convertImageSrcToPngBytes(str);
    }
    if (str.startsWith("/") && typeof fetch === "function") {
      const resp = await fetch(str);
      if (resp.ok) {
        const ct = String(resp.headers?.get?.("content-type") || "").toLowerCase();
        if (ct.includes("webp") || /\.webp(?:[?#]|$)/i.test(str)) {
          const converted = await convertImageSrcToPngBytes(str);
          if (converted) return converted;
        }
        const buf = await resp.arrayBuffer();
        return { logoBytes: new Uint8Array(buf), logoExt: ct.includes("png") ? "png" : "jpg" };
      }
    }
  } catch (err) {
    log.warn("Optional logo fetch skipped during Word export", { details: { message: err?.message || "" } });
  }
  return null;
}

/**
 * Tạo và kích hoạt tải xuống file Word (.docx) kết quả chính thức trên trình duyệt.
 */
export async function downloadOfficialDocx(tournament, evaluation = null, options = {}) {
  if (!tournament) {
    throw createAppError(ERROR_CODES.VALIDATION, {
      message: "Chưa có dữ liệu giải đấu để xuất kết quả.",
      userMessage: "Chưa có dữ liệu giải đấu để xuất kết quả.",
      affectsData: false
    });
  }

  const isEvaluationObj = Boolean(evaluation && typeof evaluation === "object" && evaluation.mode);
  const resolvedEval = isEvaluationObj ? evaluation : null;
  const resolvedOptions =
    !isEvaluationObj &&
    evaluation &&
    typeof evaluation === "object" &&
    (!options || Object.keys(options).length === 0)
      ? evaluation
      : options && typeof options === "object"
        ? options
        : {};
  const onProgress = typeof resolvedOptions.onProgress === "function" ? resolvedOptions.onProgress : null;

  emitProgress(onProgress, 5, "Đang tổng hợp dữ liệu kết quả giải đấu...");
  const model = buildOfficialExportModel(tournament, resolvedEval, resolvedOptions);
  emitProgress(onProgress, 12, "Đang chuẩn bị tài nguyên logo watermark...");
  const logoAsset = model.options.includeWatermark
    ? await resolveLogoAssetBytes(model.header.venueLogoUrl || "/logo-dragon.jpg")
    : null;
  const bytes = buildOfficialDocxBytes(model, model.options, { ...(logoAsset || {}), onProgress });

  if (typeof document !== "undefined" && typeof URL !== "undefined" && typeof Blob !== "undefined") {
    const blob = new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = model.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  return {
    ok: true,
    filename: model.fileName,
    fileName: model.fileName,
    manifest: model.manifest,
    byteLength: bytes.length,
    model
  };
}

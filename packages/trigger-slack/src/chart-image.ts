import { existsSync } from "node:fs";
import type { KovinUiSpec } from "@kovin/core";
import { Resvg } from "@resvg/resvg-js";

export interface KovinChartDataPoint {
  label: string;
  value: number;
}

export interface KovinChartInput {
  key?: string;
  title?: string;
  type: "bar" | "line" | "pie";
  unit?: string;
  data: KovinChartDataPoint[];
}

const PALETTE = [
  "#4f46e5", // indigo-600
  "#0ea5e9", // sky-500
  "#10b981", // emerald-500
  "#f59e0b", // amber-500
  "#f43f5e", // rose-500
  "#8b5cf6", // violet-500
  "#14b8a6", // teal-500
  "#f97316", // orange-500
];

const CANDIDATE_FONT_FILES: string[] = [
  // Windows Japanese + Latin sans-serif (static TTC/TTF render cleanly in resvg)
  "C:\\Windows\\Fonts\\YuGothM.ttc",
  "C:\\Windows\\Fonts\\YuGothB.ttc",
  "C:\\Windows\\Fonts\\meiryo.ttc",
  "C:\\Windows\\Fonts\\meiryob.ttc",
  "C:\\Windows\\Fonts\\segoeui.ttf",
  "C:\\Windows\\Fonts\\segoeuib.ttf",
  // macOS Japanese + Latin sans-serif
  "/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc",
  "/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc",
  "/System/Library/Fonts/Hiragino Sans GB.ttc",
  "/Library/Fonts/NotoSansJP-Regular.otf",
  // Linux Japanese + Latin sans-serif
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
  "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc",
  "/usr/share/fonts/truetype/noto/NotoSansJP-Regular.ttf",
  "/usr/share/fonts/truetype/noto/NotoSansJP-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
];

let cachedFontFiles: string[] | null = null;

function resolveLocalFontFiles(): string[] {
  if (cachedFontFiles !== null) return cachedFontFiles;
  cachedFontFiles = CANDIDATE_FONT_FILES.filter((p) => {
    try {
      return existsSync(p);
    } catch {
      return false;
    }
  });
  return cachedFontFiles;
}

const FONT_FAMILY =
  "'Yu Gothic', 'Meiryo', 'Hiragino Sans', 'Noto Sans CJK JP', 'Noto Sans JP', 'Segoe UI', 'DejaVu Sans', sans-serif";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Approximate half-width character units (CJK / fullwidth ≈ 1.9, ASCII ≈ 1.0). */
export function measureDisplayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff01 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      code >= 0x1f300
    ) {
      width += 1.9;
    } else if (ch === " " || ch === "i" || ch === "l" || ch === "." || ch === "," || ch === ":") {
      width += 0.6;
    } else {
      width += 1.0;
    }
  }
  return width;
}

export function clipByDisplayWidth(text: string, maxUnits: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (measureDisplayWidth(clean) <= maxUnits) return clean;
  let out = "";
  let used = 0;
  const limit = Math.max(2, maxUnits - 1.5);
  for (const ch of clean) {
    const w = measureDisplayWidth(ch);
    if (used + w > limit) break;
    out += ch;
    used += w;
  }
  return `${out}…`;
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n) >= 1000 && Number.isInteger(n)) {
    return n.toLocaleString("en-US");
  }
  if (Number.isInteger(n)) return String(n);
  const abs = Math.abs(n);
  if (abs >= 100) return n.toFixed(1).replace(/\.0$/, "");
  return n.toFixed(2).replace(/\.?0+$/, "");
}

function formatValueWithUnit(n: number, unit?: string): string {
  const num = formatNumber(n);
  if (!unit?.trim()) return num;
  const u = unit.trim();
  return u === "%" ? `${num}%` : `${num} ${u}`;
}

function computeNiceScale(maxValue: number, tickCount = 4): { max: number; ticks: number[] } {
  const safeMax = maxValue > 0 ? maxValue : 1;
  const rawStep = safeMax / tickCount;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let step: number;
  if (norm <= 1) step = 1 * mag;
  else if (norm <= 1.25) step = 1.25 * mag;
  else if (norm <= 2) step = 2 * mag;
  else if (norm <= 2.5) step = 2.5 * mag;
  else if (norm <= 5) step = 5 * mag;
  else step = 10 * mag;

  // For clean small integer scales like 5-point ratings, prefer step=1 -> 0..5
  if (safeMax <= 5 && Number.isInteger(safeMax)) {
    const top = Math.max(1, safeMax);
    const ticks: number[] = [];
    for (let i = 0; i <= top; i++) ticks.push(i);
    return { max: top, ticks };
  }

  const top = Math.ceil(safeMax / step) * step;
  const ticks: number[] = [];
  const count = Math.min(6, Math.max(2, Math.round(top / step)));
  const finalStep = top / count;
  for (let i = 0; i <= count; i++) {
    ticks.push(Number((i * finalStep).toFixed(6)));
  }
  return { max: top, ticks };
}

/**
 * When bar labels follow a paired pattern such as "同時書き込み：PostgreSQL" / "同時書き込み：SQLite",
 * assign a consistent color to each repeated series name so comparisons read intuitively.
 */
function resolveBarColors(data: KovinChartDataPoint[]): {
  colors: string[];
  legend: Array<{ label: string; color: string }>;
} {
  const suffixes: Array<string | null> = data.map((d) => {
    const m = d.label.match(/[：:｜|]\s*([^：:｜|]+)$/);
    return m ? m[1].trim() : null;
  });
  const counts = new Map<string, number>();
  for (const s of suffixes) {
    if (s) counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  const repeated = [...counts.entries()].filter(([, c]) => c >= 2).map(([s]) => s);
  if (repeated.length >= 2 && repeated.length <= 5 && suffixes.every((s) => s !== null)) {
    const seriesColor = new Map<string, string>();
    const legend: Array<{ label: string; color: string }> = [];
    for (const s of suffixes) {
      if (s && !seriesColor.has(s)) {
        const color = PALETTE[seriesColor.size % PALETTE.length];
        seriesColor.set(s, color);
        legend.push({ label: s, color });
      }
    }
    return {
      colors: suffixes.map((s, i) => (s ? seriesColor.get(s) ?? PALETTE[i % PALETTE.length] : PALETTE[i % PALETTE.length])),
      legend,
    };
  }
  return {
    colors: data.map((_, i) => PALETTE[i % PALETTE.length]),
    legend: [],
  };
}

function chartTypeLabel(type: "bar" | "line" | "pie"): string {
  switch (type) {
    case "line":
      return "推移グラフ";
    case "pie":
      return "構成比";
    default:
      return "棒グラフ";
  }
}

function renderHeaderSvg(
  width: number,
  title: string,
  type: "bar" | "line" | "pie",
  unit?: string,
): { svg: string; headerHeight: number } {
  const badgeText = unit?.trim() ? `${chartTypeLabel(type)} · ${unit.trim()}` : chartTypeLabel(type);
  const badgeWidth = Math.max(66, Math.round(measureDisplayWidth(badgeText) * 6.8 + 20));
  const badgeX = width - 24 - badgeWidth;
  const maxTitleUnits = Math.max(12, Math.floor((badgeX - 36) / 10.2));
  const safeTitle = clipByDisplayWidth(title || chartTypeLabel(type), maxTitleUnits);

  const svg = [
    `<rect x="1" y="1" width="${width - 2}" height="5" rx="2.5" fill="#4f46e5" clip-path="url(#card-clip)"/>`,
    `<text x="24" y="38" font-family="${FONT_FAMILY}" font-size="16" font-weight="700" fill="#0f172a">${escapeXml(safeTitle)}</text>`,
    `<rect x="${badgeX}" y="20" width="${badgeWidth}" height="24" rx="12" fill="#eef2ff" stroke="#c7d2fe" stroke-width="1"/>`,
    `<text x="${badgeX + badgeWidth / 2}" y="36" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="11" font-weight="700" fill="#4338ca">${escapeXml(badgeText)}</text>`,
    `<line x1="24" y1="54" x2="${width - 24}" y2="54" stroke="#e2e8f0" stroke-width="1"/>`,
  ].join("\n");

  return { svg, headerHeight: 68 };
}

function renderBarChartSvg(chart: KovinChartInput): string {
  const width = 680;
  const data = chart.data.slice(0, 16);
  const { colors, legend } = resolveBarColors(data);
  const { svg: headerSvg, headerHeight } = renderHeaderSvg(
    width,
    chart.title ?? "棒グラフ",
    "bar",
    chart.unit,
  );

  const legendHeight = legend.length > 0 ? 28 : 0;
  const maxLabelUnits = Math.max(...data.map((d) => measureDisplayWidth(d.label)), 6);
  const labelColWidth = Math.min(248, Math.max(132, Math.round(maxLabelUnits * 7.4 + 18)));
  const maxValUnits = Math.max(
    ...data.map((d) => measureDisplayWidth(formatValueWithUnit(d.value, chart.unit))),
    3,
  );
  const valueColWidth = Math.min(110, Math.max(54, Math.round(maxValUnits * 7.8 + 16)));

  const plotLeft = 24 + labelColWidth;
  const plotRight = width - 24 - valueColWidth;
  const plotWidth = Math.max(180, plotRight - plotLeft);

  const maxRaw = Math.max(...data.map((d) => Math.max(0, Number(d.value) || 0)), 0);
  const { max: scaleMax, ticks } = computeNiceScale(maxRaw, 4);

  const rowHeight = 38;
  const barHeight = 20;
  const plotTop = headerHeight + legendHeight + 6;
  const plotHeight = data.length * rowHeight;
  const footerHeight = 40;
  const height = plotTop + plotHeight + footerHeight;

  const parts: string[] = [];

  // Optional series legend
  if (legend.length > 0) {
    let lx = 24;
    const ly = headerHeight + 12;
    for (const item of legend) {
      const safeLbl = clipByDisplayWidth(item.label, 18);
      parts.push(
        `<rect x="${lx}" y="${ly - 9}" width="10" height="10" rx="3" fill="${item.color}"/>`,
        `<text x="${lx + 15}" y="${ly}" font-family="${FONT_FAMILY}" font-size="11.5" font-weight="700" fill="#334155">${escapeXml(safeLbl)}</text>`,
      );
      lx += Math.round(measureDisplayWidth(safeLbl) * 7.2 + 34);
    }
  }

  // Subtle zebra highlight drawn behind gridlines and bars for clean horizontal scanning
  data.forEach((_, idx) => {
    if (idx % 2 === 1) {
      const rowY = plotTop + idx * rowHeight;
      parts.push(
        `<rect x="16" y="${rowY + 1}" width="${width - 32}" height="${rowHeight - 2}" rx="6" fill="#f8fafc"/>`,
      );
    }
  });

  // Vertical gridlines & axis ticks
  for (const tick of ticks) {
    const x = plotLeft + (tick / scaleMax) * plotWidth;
    const isZero = tick === 0;
    parts.push(
      `<line x1="${x.toFixed(1)}" y1="${plotTop}" x2="${x.toFixed(1)}" y2="${plotTop + plotHeight + 4}" stroke="${isZero ? "#cbd5e1" : "#e2e8f0"}" stroke-width="1"${isZero ? "" : ' stroke-dasharray="3 3"'}/>`,
      `<text x="${x.toFixed(1)}" y="${plotTop + plotHeight + 22}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="11" fill="#64748b">${escapeXml(formatNumber(tick))}</text>`,
    );
  }

  // Bars + labels + values
  const maxUnitsForLabel = Math.max(8, (labelColWidth - 16) / 7.2);
  data.forEach((item, idx) => {
    const val = Number(item.value) || 0;
    const clamped = Math.max(0, val);
    const barW = clamped > 0 ? Math.max(5, (clamped / scaleMax) * plotWidth) : 0;
    const rowY = plotTop + idx * rowHeight;
    const barY = rowY + (rowHeight - barHeight) / 2;
    const textY = rowY + rowHeight / 2 + 4.5;
    const color = colors[idx];
    const safeLabel = clipByDisplayWidth(item.label, maxUnitsForLabel);
    const valueText = formatValueWithUnit(val, chart.unit);

    // Track + filled bar
    parts.push(
      `<rect x="${plotLeft}" y="${barY}" width="${plotWidth}" height="${barHeight}" rx="6" fill="#eef2f6"/>`,
    );
    if (barW > 0) {
      parts.push(
        `<rect x="${plotLeft}" y="${barY}" width="${barW.toFixed(1)}" height="${barHeight}" rx="6" fill="${color}"/>`,
      );
    }

    // Left label & right value
    parts.push(
      `<text x="${plotLeft - 12}" y="${textY}" text-anchor="end" font-family="${FONT_FAMILY}" font-size="12.5" font-weight="600" fill="#1e293b">${escapeXml(safeLabel)}</text>`,
      `<text x="${plotRight + 12}" y="${textY}" text-anchor="start" font-family="${FONT_FAMILY}" font-size="13" font-weight="700" fill="#0f172a">${escapeXml(valueText)}</text>`,
    );
  });

  return wrapCardSvg(width, height, `${headerSvg}\n${parts.join("\n")}`);
}

function renderLineChartSvg(chart: KovinChartInput): string {
  const width = 680;
  const height = 340;
  const data = chart.data.slice(0, 24);
  const { svg: headerSvg, headerHeight } = renderHeaderSvg(
    width,
    chart.title ?? "推移グラフ",
    "line",
    chart.unit,
  );

  const values = data.map((d) => Number(d.value) || 0);
  const minVal = Math.min(...values, 0);
  const maxVal = Math.max(...values, 1);
  const { max: niceMax, ticks } = computeNiceScale(maxVal - Math.min(0, minVal), 4);
  const yBase = Math.min(0, minVal);
  const ySpan = Math.max(niceMax, 0.0001);

  const yTickLabels = ticks.map((t) => formatNumber(yBase + t));
  const maxYTickUnits = Math.max(...yTickLabels.map((l) => measureDisplayWidth(l)), 2);
  const plotLeft = Math.max(56, Math.round(maxYTickUnits * 7.5 + 32));
  const plotRight = width - 28;
  const plotTop = headerHeight + 28;
  const plotBottom = height - 48;
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;
  const innerPadX = data.length > 1 ? Math.min(28, Math.round(plotWidth * 0.05)) : 0;
  const innerSpanX = Math.max(1, plotWidth - innerPadX * 2);

  const points = data.map((d, idx) => {
    const x =
      data.length === 1
        ? plotLeft + plotWidth / 2
        : plotLeft + innerPadX + (idx / (data.length - 1)) * innerSpanX;
    const ratio = ((Number(d.value) || 0) - yBase) / ySpan;
    const y = plotBottom - Math.max(0, Math.min(1, ratio)) * plotHeight;
    return { x, y, label: d.label, value: Number(d.value) || 0 };
  });

  const parts: string[] = [
    `<defs>
      <linearGradient id="line-area-grad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#4f46e5" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#4f46e5" stop-opacity="0.02"/>
      </linearGradient>
    </defs>`,
  ];

  // Horizontal gridlines & Y labels
  ticks.forEach((tick, i) => {
    const y = plotBottom - (tick / ySpan) * plotHeight;
    const isBottom = i === 0;
    parts.push(
      `<line x1="${plotLeft}" y1="${y.toFixed(1)}" x2="${plotRight}" y2="${y.toFixed(1)}" stroke="${isBottom ? "#cbd5e1" : "#e2e8f0"}" stroke-width="1"${isBottom ? "" : ' stroke-dasharray="3 3"'}/>`,
      `<text x="${plotLeft - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-family="${FONT_FAMILY}" font-size="11" fill="#64748b">${escapeXml(yTickLabels[i])}</text>`,
    );
  });

  // Area fill + line
  if (points.length >= 2) {
    const linePath = points
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(" ");
    const areaPath = `${linePath} L${points[points.length - 1].x.toFixed(1)} ${plotBottom} L${points[0].x.toFixed(1)} ${plotBottom} Z`;
    parts.push(
      `<path d="${areaPath}" fill="url(#line-area-grad)"/>`,
      `<path d="${linePath}" fill="none" stroke="#4f46e5" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
  }

  // Points, value labels, X-axis labels
  const maxXLabels = Math.min(points.length, 7);
  const xStep = Math.max(1, Math.ceil(points.length / maxXLabels));
  const showValueLabels = points.length <= 10;

  points.forEach((p, idx) => {
    parts.push(
      `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5" fill="#4f46e5" stroke="#ffffff" stroke-width="2.5"/>`,
    );
    if (showValueLabels) {
      const labelY = Math.max(plotTop - 4, p.y - 12);
      parts.push(
        `<text x="${p.x.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="11" font-weight="700" fill="#1e293b">${escapeXml(formatNumber(p.value))}</text>`,
      );
    }
    if (idx % xStep === 0 || idx === points.length - 1) {
      const safeX = clipByDisplayWidth(p.label, 12);
      parts.push(
        `<text x="${p.x.toFixed(1)}" y="${plotBottom + 22}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="11" fill="#475569">${escapeXml(safeX)}</text>`,
      );
    }
  });

  return wrapCardSvg(width, height, `${headerSvg}\n${parts.join("\n")}`);
}

function renderPieChartSvg(chart: KovinChartInput): string {
  const width = 680;
  const data = chart.data.slice(0, 10);
  const { svg: headerSvg, headerHeight } = renderHeaderSvg(
    width,
    chart.title ?? "構成比",
    "pie",
    chart.unit,
  );

  const positiveValues = data.map((d) => Math.max(0, Number(d.value) || 0));
  const total = positiveValues.reduce((acc, v) => acc + v, 0);

  const legendRowHeight = 30;
  const bodyHeight = Math.max(210, data.length * legendRowHeight + 30);
  const height = headerHeight + bodyHeight + 16;

  const cx = 152;
  const cy = headerHeight + bodyHeight / 2;
  const outerR = 86;
  const innerR = 52;

  const parts: string[] = [];

  if (total <= 0) {
    parts.push(
      `<circle cx="${cx}" cy="${cy}" r="${outerR}" fill="#e2e8f0"/>`,
      `<circle cx="${cx}" cy="${cy}" r="${innerR}" fill="#ffffff"/>`,
    );
  } else {
    const nonZeroCount = positiveValues.filter((v) => v > 0).length;
    if (nonZeroCount === 1) {
      const idx = positiveValues.findIndex((v) => v > 0);
      const color = PALETTE[idx % PALETTE.length];
      parts.push(
        `<circle cx="${cx}" cy="${cy}" r="${outerR}" fill="${color}"/>`,
        `<circle cx="${cx}" cy="${cy}" r="${innerR}" fill="#ffffff"/>`,
      );
    } else {
      let startAngle = -Math.PI / 2;
      positiveValues.forEach((val, idx) => {
        if (val <= 0) return;
        const angle = (val / total) * Math.PI * 2;
        const endAngle = startAngle + angle;
        const largeArc = angle > Math.PI ? 1 : 0;
        const x1o = cx + outerR * Math.cos(startAngle);
        const y1o = cy + outerR * Math.sin(startAngle);
        const x2o = cx + outerR * Math.cos(endAngle);
        const y2o = cy + outerR * Math.sin(endAngle);
        const x2i = cx + innerR * Math.cos(endAngle);
        const y2i = cy + innerR * Math.sin(endAngle);
        const x1i = cx + innerR * Math.cos(startAngle);
        const y1i = cy + innerR * Math.sin(startAngle);

        const d = [
          `M ${x1o.toFixed(2)} ${y1o.toFixed(2)}`,
          `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2o.toFixed(2)} ${y2o.toFixed(2)}`,
          `L ${x2i.toFixed(2)} ${y2i.toFixed(2)}`,
          `A ${innerR} ${innerR} 0 ${largeArc} 0 ${x1i.toFixed(2)} ${y1i.toFixed(2)}`,
          "Z",
        ].join(" ");
        parts.push(
          `<path d="${d}" fill="${PALETTE[idx % PALETTE.length]}" stroke="#ffffff" stroke-width="2"/>`,
        );
        startAngle = endAngle;
      });
    }
  }

  // Center total readout
  const totalText = clipByDisplayWidth(formatNumber(total), 10);
  parts.push(
    `<text x="${cx}" y="${cy - 6}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="11" fill="#64748b">合計</text>`,
    `<text x="${cx}" y="${cy + 16}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="17" font-weight="700" fill="#0f172a">${escapeXml(totalText)}</text>`,
  );
  if (chart.unit?.trim()) {
    parts.push(
      `<text x="${cx}" y="${cy + 32}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="10.5" fill="#64748b">${escapeXml(clipByDisplayWidth(chart.unit.trim(), 10))}</text>`,
    );
  }

  // Right legend
  const legendLeft = 286;
  const legendRight = width - 24;
  const legendStartY =
    headerHeight + (bodyHeight - data.length * legendRowHeight) / 2 + legendRowHeight / 2;

  data.forEach((item, idx) => {
    const y = legendStartY + idx * legendRowHeight;
    const val = positiveValues[idx];
    const pct = total > 0 ? Math.round((val / total) * 1000) / 10 : 0;
    const color = PALETTE[idx % PALETTE.length];
    const safeLabel = clipByDisplayWidth(item.label, 24);
    const valStr = formatValueWithUnit(Number(item.value) || 0, chart.unit);
    const pctStr = `${pct.toFixed(pct % 1 === 0 ? 0 : 1)}%`;

    if (idx % 2 === 1) {
      parts.push(
        `<rect x="${legendLeft - 8}" y="${y - 14}" width="${legendRight - legendLeft + 12}" height="26" rx="6" fill="#f8fafc"/>`,
      );
    }

    parts.push(
      `<rect x="${legendLeft}" y="${y - 6}" width="11" height="11" rx="3" fill="${color}"/>`,
      `<text x="${legendLeft + 18}" y="${y + 4}" font-family="${FONT_FAMILY}" font-size="12.5" font-weight="600" fill="#1e293b">${escapeXml(safeLabel)}</text>`,
      `<text x="${legendRight - 56}" y="${y + 4}" text-anchor="end" font-family="${FONT_FAMILY}" font-size="12.5" font-weight="700" fill="#0f172a">${escapeXml(valStr)}</text>`,
      `<rect x="${legendRight - 48}" y="${y - 10}" width="48" height="20" rx="10" fill="#f1f5f9"/>`,
      `<text x="${legendRight - 24}" y="${y + 3.5}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="11" font-weight="700" fill="#475569">${escapeXml(pctStr)}</text>`,
    );
  });

  return wrapCardSvg(width, height, `${headerSvg}\n${parts.join("\n")}`);
}

function wrapCardSvg(width: number, height: number, inner: string): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <defs>`,
    `    <clipPath id="card-clip"><rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="13"/></clipPath>`,
    `  </defs>`,
    `  <rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>`,
    `  <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="13" fill="#ffffff" stroke="#e2e8f0" stroke-width="1.5"/>`,
    inner,
    `</svg>`,
  ].join("\n");
}

/** Build a clean standalone SVG string for a Kovin Chart component. */
export function renderChartToSvg(chart: KovinChartInput): string {
  switch (chart.type) {
    case "line":
      return renderLineChartSvg(chart);
    case "pie":
      return renderPieChartSvg(chart);
    default:
      return renderBarChartSvg(chart);
  }
}

/**
 * Render a Kovin Chart strictly locally (zero network calls) into a high-DPI PNG buffer
 * suitable for direct upload to Slack via `filesUploadV2`.
 */
export function renderChartToPngBuffer(chart: KovinChartInput): Buffer {
  const svg = renderChartToSvg(chart);
  const fontFiles = resolveLocalFontFiles();
  const resvg = new Resvg(svg, {
    fitTo: {
      mode: "width",
      value: 1360, // 2x Retina sharpness for 680px SVG canvas
    },
    font:
      fontFiles.length > 0
        ? {
            fontFiles,
            loadSystemFonts: false,
            defaultFontFamily: "Yu Gothic",
          }
        : {
            loadSystemFonts: true,
            defaultFontFamily: "sans-serif",
          },
  });
  const rendered = resvg.render();
  return Buffer.from(rendered.asPng());
}

/** Walk a KovinUiSpec in render order and extract all non-empty Chart definitions. */
export function extractChartsFromUiSpec(spec: KovinUiSpec): KovinChartInput[] {
  const charts: KovinChartInput[] = [];
  const visited = new Set<string>();

  const walk = (key: string) => {
    if (visited.has(key)) return;
    const el = spec.elements[key];
    if (!el) return;
    visited.add(key);

    if (el.type === "Chart") {
      const props = (el.props ?? {}) as Record<string, unknown>;
      const rawData = Array.isArray(props.data) ? props.data : [];
      const data: KovinChartDataPoint[] = rawData
        .map((item) => {
          const rec = (item ?? {}) as Record<string, unknown>;
          return {
            label: typeof rec.label === "string" ? rec.label : String(rec.label ?? ""),
            value: Number(rec.value ?? 0),
          };
        })
        .filter((d) => d.label.trim().length > 0 && Number.isFinite(d.value));

      if (data.length > 0) {
        const rawType = typeof props.type === "string" ? props.type : "bar";
        const type: "bar" | "line" | "pie" =
          rawType === "line" || rawType === "pie" ? rawType : "bar";
        charts.push({
          key,
          title: typeof props.title === "string" ? props.title.trim() || undefined : undefined,
          type,
          unit: typeof props.unit === "string" ? props.unit.trim() || undefined : undefined,
          data,
        });
      }
      return;
    }

    const children = Array.isArray(el.children) ? el.children : [];
    for (const childKey of children) {
      walk(childKey);
    }
  };

  walk(spec.root);
  return charts;
}

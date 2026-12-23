/** Phase 4 charts: computed from actual dataset values, with metadata. */
import type { ChartSpec, ChartType, Dataset } from "../../shared/data";
import { aggregateDataset, extent } from "./dataset";

/** Most categories drawn; more would be unreadable. */
const MAX_POINTS = { bar: 100, pie: 20, line: 2000 } as const;

export function buildChart(d: Dataset, type: ChartType, xColumn: string, yColumn?: string,
  opts: { title?: string; units?: string; bins?: number } = {}): ChartSpec {
  const base = {
    type, title: opts.title ?? (yColumn && yColumn !== xColumn ? `${yColumn} / ${xColumn}` : xColumn),
    dataset: d.name, xColumn, yColumn, filters: d.history.slice(1),
    units: opts.units, limitations: [] as string[],
  };
  if (type === "histogram") {
    const nums = d.rows.map((r) => r[xColumn]).filter((v): v is number => typeof v === "number");
    if (!nums.length) throw new Error(`Column ${xColumn} has no numeric values for a histogram.`);
    const bins = opts.bins ?? 10, { min, max } = extent(nums);
    const width = (max - min) / bins || 1;
    const counts = Array.from({ length: bins }, () => 0);
    for (const n of nums) counts[Math.min(bins - 1, Math.floor((n - min) / width))]++;
    return { ...base, aggregation: `histogram, ${bins} bins`, yColumn: "count",
      points: counts.map((y, i) => ({ x: Number((min + i * width).toFixed(4)), y })) };
  }
  if (type === "scatter") {
    if (!yColumn) throw new Error("Scatter plot needs a y column.");
    const points = d.rows.flatMap((r) =>
      typeof r[xColumn] === "number" && typeof r[yColumn] === "number"
        ? [{ x: r[xColumn] as number, y: r[yColumn] as number }] : []);
    if (!points.length) throw new Error("No numeric x/y pairs for scatter plot.");
    return { ...base, aggregation: "raw pairs (no aggregation)", points: points.slice(0, 5000),
      limitations: points.length > 5000 ? ["Plotted first 5000 pairs only."] : [] };
  }
  const agg = aggregateDataset(d, [xColumn],
    [{ column: yColumn ?? xColumn, fn: yColumn ? "sum" : "count", as: "value" }]);
  const all = agg.rows.flatMap((r) => typeof r.value === "number"
    ? [{ x: String(r[xColumn] ?? "(null)"), y: r.value }] : []);
  if (!all.length) throw new Error("No plottable values.");
  const points = all.slice(0, MAX_POINTS[type]);
  const limitations = type === "pie" && points.some((p) => p.y < 0)
    ? ["Pie chart with negative values is misleading; prefer bar."] : [];
  if (points.length < all.length) limitations.push(`Only the first ${points.length} of ${all.length} categories are drawn; filter or group the data first.`);
  return { ...base, aggregation: yColumn ? `sum(${yColumn}) grouped by ${xColumn}` : `count grouped by ${xColumn}`,
    points, limitations };
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Deterministic SVG rendering of a computed chart (bar/line/pie/scatter/histogram). */
export function chartToSvg(chart: ChartSpec, width = 800, height = 500): string {
  const pad = 60, w = width - pad * 2, h = height - pad * 2;
  const ys = chart.points.map((p) => p.y);
  const { min: minY, max: maxY } = extent([0, ...ys]);
  const yScale = (y: number) => pad + h - ((y - minY) / (maxY - minY || 1)) * h;
  let body = "";
  if (chart.type === "pie") {
    const total = ys.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    let angle = -Math.PI / 2; const cx = width / 2, cy = height / 2, r = Math.min(w, h) / 2;
    const colors = ["#2563eb", "#f97316", "#16a34a", "#9333ea", "#dc2626", "#0891b2", "#ca8a04", "#db2777"];
    chart.points.forEach((p, i) => {
      const sweep = (Math.max(0, p.y) / total) * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
      angle += sweep;
      const x2 = cx + r * Math.cos(angle), y2 = cy + r * Math.sin(angle);
      body += `<path d="M${cx},${cy} L${x1.toFixed(1)},${y1.toFixed(1)} A${r},${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${x2.toFixed(1)},${y2.toFixed(1)} Z" fill="${colors[i % colors.length]}"><title>${esc(String(p.x))}: ${p.y}</title></path>`;
    });
  } else if (chart.type === "line" || chart.type === "scatter") {
    const xs = chart.points.map((p, i) => typeof p.x === "number" ? p.x : i);
    const { min: minX, max: maxX } = extent(xs);
    const xScale = (x: number) => pad + ((x - minX) / (maxX - minX || 1)) * w;
    if (chart.type === "line") {
      body = `<polyline fill="none" stroke="#2563eb" stroke-width="2" points="${chart.points.map((p, i) => `${xScale(xs[i]).toFixed(1)},${yScale(p.y).toFixed(1)}`).join(" ")}"/>`;
    } else {
      body = chart.points.map((p, i) =>
        `<circle cx="${xScale(xs[i]).toFixed(1)}" cy="${yScale(p.y).toFixed(1)}" r="3" fill="#2563eb"><title>${p.x}, ${p.y}</title></circle>`).join("");
    }
  } else {
    const bw = w / chart.points.length;
    body = chart.points.map((p, i) => {
      const y = yScale(Math.max(p.y, minY)), y0 = yScale(Math.max(0, minY));
      return `<rect x="${(pad + i * bw + 2).toFixed(1)}" y="${Math.min(y, y0).toFixed(1)}" width="${(bw - 4).toFixed(1)}" height="${Math.abs(y0 - y).toFixed(1)}" fill="#f97316"><title>${esc(String(p.x))}: ${p.y}</title></rect>` +
        `<text x="${(pad + i * bw + bw / 2).toFixed(1)}" y="${height - pad + 18}" text-anchor="middle" font-size="12">${esc(String(p.x).slice(0, 14))}</text>`;
    }).join("");
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" role="img" aria-label="${esc(chart.title)}">` +
    `<rect width="100%" height="100%" fill="white"/><text x="${width / 2}" y="32" text-anchor="middle" font-size="18" font-weight="bold">${esc(chart.title)}</text>` +
    `<line x1="${pad}" y1="${pad}" x2="${pad}" y2="${height - pad}" stroke="#999"/><line x1="${pad}" y1="${height - pad}" x2="${width - pad}" y2="${height - pad}" stroke="#999"/>${body}</svg>`;
}

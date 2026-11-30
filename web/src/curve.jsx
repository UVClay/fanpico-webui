import { useEffect, useRef, useState } from "preact/hooks";

// Piecewise-linear interpolation, clamped at the ends (matches upstream pwm_map/tacho_map/sensor_get_duty).
export function interp(points, x) {
  if (!points?.length) return x;
  if (x <= points[0][0]) return points[0][1];
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i], [x1, y1] = points[i + 1];
    if (x >= x0 && x <= x1) return x1 === x0 ? y1 : y0 + ((x - x0) * (y1 - y0)) / (x1 - x0);
  }
  return points[points.length - 1][1];
}

const PL = 46, PR = 16, PT = 30, PB = 44;

/**
 * Draggable curve editor.
 *  points: [[x,y],...]  xDomain/yDomain: [min,max]  step: rounding for x/y
 *  live: current input x (draws operating point)
 */
export function CurveEditor({ points, onChange, xDomain, yDomain, xLabel, yLabel, xUnit = "", yUnit = "", xStep = 1, yStep = 1, live, maxPoints = 32 }) {
  const svg = useRef();
  const box = useRef();
  const [W, setW] = useState(720);
  const H = Math.round(Math.max(220, Math.min(320, W * 0.45)));
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [sel, setSel] = useState(null);
  const [drag, setDrag] = useState(null);
  const pts = points || [];
  const [x0, x1] = xDomain, [y0, y1] = yDomain;
  const sx = x => PL + ((x - x0) / (x1 - x0 || 1)) * (W - PL - PR);
  const sy = y => H - PB - ((y - y0) / (y1 - y0 || 1)) * (H - PT - PB);
  const round = (v, s) => Math.round(v / s) * s;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function toData(evt) {
    const r = svg.current.getBoundingClientRect();
    const px = ((evt.clientX - r.left) / r.width) * W;
    const py = ((evt.clientY - r.top) / r.height) * H;
    const x = x0 + ((px - PL) / (W - PL - PR)) * (x1 - x0);
    const y = y0 + ((H - PB - py) / (H - PT - PB)) * (y1 - y0);
    return [clamp(round(x, xStep), x0, x1), clamp(round(y, yStep), y0, y1)];
  }

  function commit(next, keepIndexOf) {
    const sorted = next.map((p, i) => ({ p, i })).sort((a, b) => a.p[0] - b.p[0]);
    const newSel = keepIndexOf != null ? sorted.findIndex(o => o.i === keepIndexOf) : null;
    onChange(sorted.map(o => o.p));
    return newSel;
  }

  function onDown(i, e) {
    e.preventDefault();
    e.stopPropagation();
    svg.current.setPointerCapture?.(e.pointerId);
    setSel(i);
    setDrag(i);
  }
  function onMove(e) {
    if (drag == null) return;
    const [x, y] = toData(e);
    const next = pts.map(p => p.slice());
    // keep x between neighbours so the order (and the index) stays stable while dragging
    const lo = drag > 0 ? next[drag - 1][0] : x0;
    const hi = drag < next.length - 1 ? next[drag + 1][0] : x1;
    next[drag] = [clamp(x, lo, hi), y];
    onChange(next);
  }
  function onUp() { setDrag(null); }
  function onBgDown(e) {
    if (e.target !== svg.current && !e.target.classList.contains("hit")) return;
    if (pts.length >= maxPoints) return;
    const p = toData(e);
    const i = commit([...pts, p], pts.length);
    setSel(i);
  }
  function remove() {
    if (sel == null || pts.length <= 2) return;
    onChange(pts.filter((_, i) => i !== sel));
    setSel(null);
  }
  function editPoint(i, axis, v) {
    const next = pts.map(p => p.slice());
    next[i][axis] = v === "" ? 0 : Number(v);
    setSel(commit(next, i));
  }

  const path = pts.length ? [`M${sx(x0)},${sy(pts[0][1])}`, ...pts.map(p => `L${sx(p[0])},${sy(p[1])}`), `L${sx(x1)},${sy(pts[pts.length - 1][1])}`].join(" ") : "";
  const nx = W < 480 ? 4 : 8;
  // "nice" tick steps (1, 2, 2.5, 5 x 10^n) so labels are round numbers
  const ticks = (a, b, n = 5) => {
    const raw = (b - a) / n, mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(st => st >= raw) || raw;
    const out = [];
    for (let t = Math.ceil(a / step) * step; t <= b + 1e-9; t += step) out.push(+t.toFixed(6));
    return out;
  };
  const tfmt = t => (Number.isInteger(t) ? t : +t.toFixed(1));
  const liveY = live != null ? interp(pts, live) : null;
  const fmt = (v, s) => (s < 1 ? v.toFixed(1) : Math.round(v));

  return (
    <div class="curve" ref={box}>
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${yLabel} by ${xLabel} curve`}
        onPointerDown={onBgDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <rect class="hit" x={PL} y={PT} width={W - PL - PR} height={H - PT - PB} />
        {ticks(x0, x1, nx).map(t => <g><line class="gridline" x1={sx(t)} x2={sx(t)} y1={PT} y2={H - PB} /><text class="tick" x={sx(t)} y={H - PB + 16} text-anchor="middle">{tfmt(t)}</text></g>)}
        {ticks(y0, y1).map(t => <g><line class="gridline" x1={PL} x2={W - PR} y1={sy(t)} y2={sy(t)} /><text class="tick" x={PL - 6} y={sy(t) + 4} text-anchor="end">{tfmt(t)}</text></g>)}
        <text class="axis" x={W - PR} y={H - 6} text-anchor="end">{xLabel}{xUnit && ` (${xUnit})`}</text>
        <text class="axis" x={PL} y={14} text-anchor="start">{yLabel}{yUnit && ` (${yUnit})`}</text>
        <path class="line" d={path} />
        {liveY != null && live >= x0 - (x1 - x0) && (
          <g class="live">
            <line x1={sx(clamp(live, x0, x1))} x2={sx(clamp(live, x0, x1))} y1={PT} y2={H - PB} />
            <circle cx={sx(clamp(live, x0, x1))} cy={sy(clamp(liveY, y0, y1))} r="5" />
          </g>
        )}
        {pts.map((p, i) => (
          <circle class={`pt${sel === i ? " sel" : ""}`} cx={sx(p[0])} cy={sy(p[1])} r={sel === i ? 8 : 6}
            tabIndex={0} aria-label={`Point ${i + 1}: ${p[0]}${xUnit}, ${p[1]}${yUnit}`}
            onPointerDown={e => onDown(i, e)} onFocus={() => setSel(i)}
            onKeyDown={e => {
              const d = { ArrowLeft: [0, -xStep], ArrowRight: [0, xStep], ArrowUp: [1, yStep], ArrowDown: [1, -yStep] }[e.key];
              if (d) { e.preventDefault(); editPoint(i, d[0], p[d[0]] + d[1] * (e.shiftKey ? 10 : 1)); }
              if (e.key === "Delete" || e.key === "Backspace") remove();
            }} />
        ))}
      </svg>
      <div class="curve-foot">
        <span class="muted small">
          {live != null ? <>Now: <b class="mono">{fmt(live, xStep)}{xUnit}</b> → <b class="mono">{fmt(liveY, yStep)}{yUnit}</b>. </> : null}
          Drag points. Click empty space to add one. Arrow keys nudge the selected point.
        </span>
        <button type="button" class="ghost small" disabled={sel == null || pts.length <= 2} onClick={remove}>Remove point</button>
      </div>
      <details class="points">
        <summary>Exact values ({pts.length} points)</summary>
        <table>
          <thead><tr><th>#</th><th>{xLabel}</th><th>{yLabel}</th></tr></thead>
          <tbody>
            {pts.map((p, i) => (
              <tr class={sel === i ? "sel" : ""}>
                <td class="mono muted">{i + 1}</td>
                <td><input class="mono" type="number" step={xStep} value={p[0]} onChange={e => editPoint(i, 0, e.currentTarget.value)} aria-label={`Point ${i + 1} ${xLabel}`} /></td>
                <td><input class="mono" type="number" step={yStep} value={p[1]} onChange={e => editPoint(i, 1, e.currentTarget.value)} aria-label={`Point ${i + 1} ${yLabel}`} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

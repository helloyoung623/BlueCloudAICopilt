import { useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import "./chart-block.css";

type ChartProps = {
  kind: keyof typeof charts;
  title: string;
  labels: string[];
  values: number[];
  unit?: string;
  sample: boolean;
};

const palette = ["#625cff", "#00baf5", "#00cbb5", "#ffb524", "#aba5a2"];
const levels = ["#ebebed", "#c4ccff", "#9ca7ff", "#7983ff", palette[0]];
const fmt = (n: number) => n.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
const sum = (list: number[]) => list.reduce((total, n) => total + n, 0);

function Rings({ kind, values, labels, unit = "" }: ChartProps) {
  const [hover, setHover] = useState<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const active = hover ?? selected;
  const targets = kind === "rings";
  const total = sum(values);
  const main = active === null ? (targets ? total / values.length : total) : values[active];
  const subtitle = active === null ? (targets ? "平均进度" : "合计") : labels[active];
  const share = (value: number) => targets ? value : total ? 100 * value / total : 0;
  const toggle = (i: number) => setSelected(selected === i ? null : i);
  const radius = (i: number) => targets ? 73 - (values.length - 1 - i) * 14 : 66;
  const stroke = targets ? 10 : 25;
  return (
    <div className="wb-rings" onMouseLeave={() => setHover(null)}>
      <div className="wb-wheel" data-chart-ink>
        <svg viewBox="0 0 160 160" aria-hidden="true">
          {(targets ? values : [0]).map((_, i) =>
            <circle key={i} cx="80" cy="80" r={radius(i)} fill="none" stroke="#ececee" strokeWidth={stroke} />)}
          {values.map((value, i) => {
            const percent = share(value);
            const gap = targets || percent >= 100 ? 0 : Math.min(0.75, percent / 3);
            if (!percent) return null;
            return <circle key={i} cx="80" cy="80" r={radius(i)} pathLength="100" fill="none"
              transform={targets ? "rotate(-90 80 80)" : "rotate(-180 80 80)"}
              stroke={palette[i]} strokeLinecap={targets ? "round" : "butt"}
              strokeWidth={stroke + (active === i ? 2 : 0)} opacity={active === null || active === i ? 1 : 0.28}
              strokeDasharray={`${percent - gap} ${100 - percent + gap}`}
              strokeDashoffset={targets ? 0 : -share(sum(values.slice(0, i))) - gap / 2}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={() => toggle(i)} />;
          })}
        </svg>
        <div className="wb-wheel-total">
          <strong>{fmt(main)}{targets ? "%" : ""}</strong>
          <span>{subtitle}{!targets && unit ? ` · ${unit}` : ""}</span>
        </div>
      </div>
      <div className="wb-ring-legend">
        {labels.map((label, i) => (
          <button key={i} type="button" aria-pressed={selected === i} data-chart-ink
            data-active={active === i} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}
            onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => toggle(i)}>
            <i style={{ background: palette[i] }} /><span title={label}>{label}</span>
            {!targets && <small>{fmt(values[i])}</small>}
            <b>{fmt(share(values[i]))}%</b>
          </button>
        ))}
      </div>
    </div>
  );
}

// The plot fills its CSS-sized box, but ink is drawn in CSS pixel coordinates.
// Measuring layout (not getBoundingClientRect) also excludes card drag transforms.
// ResizeObserver runs before paint; asynchronously scheduling React here can leave
// actual SVG geometry one animation frame behind its CSS width. Measure all changed
// plots first, then commit their state together before the same paint.
type MeasurePlot = () => (() => void) | undefined;
const plotMeasurements = new Map<Element, Set<MeasurePlot>>();
let plotResizeObserver: ResizeObserver | undefined;

function observePlotSize(container: Element, measure: MeasurePlot) {
  if (!plotResizeObserver) {
    plotResizeObserver = new ResizeObserver(entries => {
      const commits = entries.flatMap(entry =>
        [...(plotMeasurements.get(entry.target) ?? [])].flatMap(read => {
          const commit = read();
          return commit ? [commit] : [];
        }),
      );
      if (commits.length) flushSync(() => commits.forEach(commit => commit()));
    });
  }
  const measurements = plotMeasurements.get(container);
  if (measurements) measurements.add(measure);
  else {
    plotMeasurements.set(container, new Set([measure]));
    plotResizeObserver.observe(container);
  }
  return () => {
    const current = plotMeasurements.get(container);
    current?.delete(measure);
    if (current?.size === 0) {
      plotMeasurements.delete(container);
      plotResizeObserver?.unobserve(container);
    }
    if (plotMeasurements.size === 0) {
      plotResizeObserver?.disconnect();
      plotResizeObserver = undefined;
    }
  };
}

function usePlotSize(initialWidth: number, initialHeight: number) {
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: initialWidth, height: initialHeight });
  const measured = useRef(size);
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const measure: MeasurePlot = () => {
      const style = getComputedStyle(svg);
      const width = parseFloat(style.width), height = parseFloat(style.height);
      if (!(width > 0 && height > 0) || measured.current.width === width && measured.current.height === height) return;
      const next = { width, height };
      measured.current = next;
      return () => setSize(next);
    };
    measure()?.(); // Initial layout effect already commits before paint.
    return observePlotSize(svg.parentElement!, measure);
  }, []);
  return { ref, ...size };
}

function Trend({ values, labels, unit }: ChartProps) {
  const [hover, setHover] = useState<number | null>(null);
  const index = hover ?? values.length - 1;
  const avg = values.map((_, i) => {
    const window = values.slice(Math.max(0, i - 3), i + 1);
    return sum(window) / window.length;
  });
  const max = Math.max(1, ...values);
  const { ref, width, height } = usePlotSize(320, 120);
  const step = width / values.length;
  const inset = 1.5 * width / 320;
  const plotY = (n: number) => n * height / 120;
  const y = (n: number) => plotY(116 - 110 * n / max);
  return (
    <div className="wb-series">
      <div className="wb-stat" data-chart-ink>
        <div className="wb-stat-value"><strong>{fmt(values[index])}</strong>{unit} · {labels[index]}</div>
        <span>近四期均值 <b>{fmt(avg[index])}</b></span>
      </div>
      <div data-chart-ink className="wb-plot">
        <svg ref={ref} onMouseLeave={() => setHover(null)}>
          {[6, 61, 116].map(h => <path key={h} d={`M0 ${plotY(h)} H${width}`} stroke="#dddde2" strokeDasharray="3 4" />)}
          {values.map((v, i) => <rect key={i} x={step * i + inset} y={y(v)} width={step - 2 * inset} height={plotY(116) - y(v)}
            rx="2.5" fill={palette[0]} opacity={hover === null || hover === i ? 1 : 0.4} />)}
          <polyline fill="none" stroke="#ff9d00" strokeWidth="2.3" strokeLinejoin="round"
            points={avg.map((v, i) => `${step * (i + 0.5)},${y(v)}`).join(" ")} />
          {labels.map((label, i) => <rect key={i} x={step * i} width={step} height={height} fill="transparent"
            onPointerEnter={() => setHover(i)} onClick={() => setHover(i)}>
            <title>{label} · {fmt(values[i])}{unit}</title>
          </rect>)}
        </svg>
        <div className="wb-axis">{[...new Set([0, Math.floor(values.length / 2), values.length - 1])].map(i => <span key={i}>{labels[i]}</span>)}</div>
      </div>
      <footer data-chart-ink><i style={{ background: palette[0] }} />完成量 <i className="wb-line" />四期移动平均</footer>
    </div>
  );
}

function Heatmap({ labels, values, unit }: ChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...values);
  const label = (i: number) => `${labels[Math.floor(i / 7)]} · 周${"一二三四五六日"[i % 7]}`;
  return (
    <div className="wb-series">
      <div className="wb-stat" data-chart-ink>
        <div className="wb-stat-value"><strong>{fmt(active === null ? sum(values) : values[active])}</strong>{unit}</div>
        <span>{active === null ? `近 ${labels.length} 周` : label(active)}</span>
      </div>
      <div className="wb-calendar" data-chart-ink>
        <div className="wb-weekdays"><span>一</span><span>三</span><span>五</span><span>日</span></div>
        <div className="wb-days" onMouseLeave={() => setActive(null)}>
          {values.map((v, i) => <span key={i} title={`${label(i)} · ${v}${unit ?? ""}`}
            onPointerEnter={() => setActive(i)} onClick={() => setActive(i)}
            style={{ background: levels[Math.ceil(4 * v / max)] }} />)}
        </div>
      </div>
      <footer data-chart-ink>活跃 {values.filter(Boolean).length} 天<span />少{levels.map(color => <i key={color} style={{ background: color }} />)}多</footer>
    </div>
  );
}

function Metric({ kind, labels, values, unit }: ChartProps) {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const index = hover ?? values.length - 1;
  const high = Math.max(...values);
  const low = kind === "bars" ? 0 : Math.min(...values);
  const y = (value: number) => high === low ? 25 : 48 - 42 * (value - low) / (high - low);
  const { ref, width } = usePlotSize(240, 52);
  const step = width / values.length;
  const inset = Math.min(width / 2, Math.max(4, 4 * width / 240));
  const x = (i: number) => kind === "bars" ? step * (i + 0.5) : inset + (width - 2 * inset) * i / (values.length - 1);
  const path = values.map((n, i) => `${i ? "L" : "M"}${x(i)} ${y(n)}`).join(" ");
  const color = kind === "area" ? "#00b781" : kind === "bars" ? palette[0] : "#0ba7dc";
  const change = index && values[index - 1] ? 100 * (values[index] / values[index - 1] - 1) : null;
  return (
    <div className="wb-metric">
      <div className="wb-stat" data-chart-ink>
        <div className="wb-stat-value"><strong>{fmt(values[index])}</strong>{unit}</div>
        <span>{labels[index]}{change !== null && <b style={{ color }}> {change > 0 ? "+" : ""}{fmt(change)}%</b>}</span>
      </div>
      <div data-chart-ink>
        <svg ref={ref} onMouseLeave={() => setHover(null)}>
          <defs>
            <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor={color} stopOpacity=".28" /><stop offset="1" stopColor={color} stopOpacity=".02" />
            </linearGradient>
          </defs>
          {kind === "bars" ? values.map((v, i) => (
            <rect key={i} x={x(i) - step * .39} y={y(v)} width={step * .78} height={48 - y(v)}
              rx="2" fill={color} opacity={hover === null || index === i ? 1 : .35} />
          )) : <>
            {kind === "area" && <path d={path + ` L${width - inset} 51 H${inset} Z`} fill={`url(#${id})`} />}
            <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            <circle cx={x(index)} cy={y(values[index])} r="3.5" fill={color} stroke="white" />
          </>}
          {labels.map((label, i) => <rect key={i} x={step * i} width={step} height="52" fill="transparent"
            onPointerEnter={() => setHover(i)} onClick={() => setHover(i)}>
            <title>{label} · {fmt(values[i])}{unit}</title>
          </rect>)}
        </svg>
      </div>
    </div>
  );
}

function Radar({ labels, values }: ChartProps) {
  const [hover, setHover] = useState<number | null>(null);
  const point = (i: number, radius: number) => {
    const angle = 2 * Math.PI * i / labels.length;
    return [150 + radius * Math.sin(angle), 96 - radius * Math.cos(angle)];
  };
  const polygon = (scores: number[]) => scores.map((score, i) => point(i, score * .69).join(",")).join(" ");
  return (
    <div className="wb-radar" data-chart-ink>
      <svg viewBox="0 0 300 194">
        {[25, 50, 75, 100].map(n => <polygon key={n} points={polygon(values.map(() => n))} stroke="#e1e2e9" fill="none" />)}
        {labels.map((label, i) => <line key={label + i} x1="150" y1="96" x2={point(i,69)[0]} y2={point(i,69)[1]} stroke="#e1e2e9" />)}
        <polygon points={polygon(values)} stroke={palette[0]} strokeWidth="2" fill="#625cff25" />
        {labels.map((label, i) => {
          const [x,y] = point(i, values[i] * .69);
          const [tx,ty] = point(i, 86);
          return <g key={i} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
            <circle cx={x} cy={y} r={hover === i ? 6 : 4} fill={palette[0]} stroke="#fff" />
            <text x={tx} y={ty + 4} textAnchor="middle" fontSize="11" fill={hover === i ? palette[0] : "#585861"}>
              {hover === i ? values[i] + " 分" : label.slice(0, 8)}
            </text>
            <title>{label} · {values[i]} 分</title>
          </g>;
        })}
      </svg>
    </div>
  );
}

function Funnel({ labels, values, unit }: ChartProps) {
  return (
    <div className="wb-funnel">
      {labels.map((label, i) => {
        const ratio = values[0] ? values[i] / values[0] : 0;
        return <div key={i} data-chart-ink>
          <div><span>{label}</span><b>{fmt(values[i])}{unit} · {fmt(ratio * 100)}%</b></div>
          <div className="wb-track"><div style={{ width: ratio * 100 + "%" }} /></div>
        </div>;
      })}
    </div>
  );
}

const charts = { rings: Rings, donut: Rings, trend: Trend, heatmap: Heatmap, area: Metric, bars: Metric, line: Metric, radar: Radar, funnel: Funnel };

export function ChartBlock(props: ChartProps) {
  const Chart = charts[props.kind];
  return (
    <section data-workbench-chart={props.kind} className="wb-chart">
      <header data-chart-ink><span>{props.title}</span></header>
      <Chart {...props} />
    </section>
  );
}

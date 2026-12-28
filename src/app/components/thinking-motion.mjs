// Geometry from the supplied YB Loading SVG (57 Fourier frames at 30 fps).
// Only the data and mathematical interpolation are used; no supplied HTML/scripts execute.
import data from './thinking-motion-data.json' with { type: 'json' };
const N = 240;
export const THINKING_FPS = 30;
export const THINKING_FRAMES = data.f.length;
export const THINKING_STROKE_WIDTH = Number(data.w.toFixed(1));
let geometry;
function getGeometry() {
  if (geometry) return geometry;
  const f = data.f;
  const basis = Array.from({ length: N }, (_, i) => {
    const t = i / N * Math.PI * 2, b = [1];
    for (let k = 1; k < (f[0].length + 1) / 2; k++) b.push(Math.cos(k * t), Math.sin(k * t));
    return b;
  });
  function sample(c) {
    const raw = [];
    for (let s = 0; s <= N; s++) {
      let x = 0, y = 0;
      basis[s % N].forEach((v, n) => { x += v * c[n][0]; y += v * c[n][1]; });
      raw.push([x, y]);
    }
    const len = [0];
    for (let s = 1; s <= N; s++) len.push(len[s-1] + Math.hypot(raw[s][0] - raw[s-1][0], raw[s][1] - raw[s-1][1]));
    let k = 1;
    return Array.from({ length: N }, (_, i) => {
      const l = len[N] * i / N;
      while (len[k] < l) k++;
      const u = (l - len[k-1]) / (len[k] - len[k-1] || 1);
      return [0, 1].map(a => raw[k-1][a] + (raw[k][a] - raw[k-1][a]) * u);
    });
  }
  function align(a, b) {
    let best, min = Infinity;
    for (const dir of [1, -1]) for (let off = 0; off < N; off++) {
      let sum = 0;
      for (let i = 0; i < N && sum < min; i++) {
        const q = b[(off + dir*i + N) % N];
        sum += (a[i][0]-q[0])**2 + (a[i][1]-q[1])**2;
      }
      if (sum < min) { min = sum; best = [off, dir]; }
    }
    return a.map((_, i) => b[(best[0] + best[1]*i + N) % N]);
  }
  const paths = f.map(sample);
  geometry = { paths, next: paths.map((p, i) => align(p, paths[(i + 1) % paths.length])) };
  return geometry;
}
export function thinkingPathAt(ms) {
  const { paths, next } = getGeometry();
  const pos = (Math.max(0, ms) / 1000 * THINKING_FPS) % THINKING_FRAMES;
  const i = Math.floor(pos), m = pos % 1;
  return 'M' + paths[i].map((p, s) =>
    (p[0] + (next[i][s][0] - p[0]) * m).toFixed(2) + ' ' +
    (p[1] + (next[i][s][1] - p[1]) * m).toFixed(2)).join('L') + 'Z';
}

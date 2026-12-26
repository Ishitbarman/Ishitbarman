// Draws every card (light + dark) into profile/cards/ and writes README.md.
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as simpleIcons from 'simple-icons';

const here = (p) => new URL(p, import.meta.url);
const cfg = JSON.parse(await readFile(here('./config.json'), 'utf8'));
const LOOP = 13; // seconds per build / hold / clear cycle
const MAX_DELAY = 2.2; // must stay shorter than the hidden part of the loop

// ---------- helpers ----------
const n = (x) => +x.toFixed(2);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const seeded = (seed) => () => { // mulberry32: same picture on every run
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const mix = (a, b, t) => '#' + hex(a).map((v, i) => Math.round(v + (hex(b)[i] - v) * t).toString(16).padStart(2, '0')).join('');
function ramp(stops, count) {
  return Array.from({ length: count }, (_, i) => {
    const p = (i / (count - 1)) * (stops.length - 1);
    const k = Math.min(Math.floor(p), stops.length - 2);
    return mix(stops[k], stops[k + 1], p - k);
  });
}
const CHAR = 0.6; // JetBrains Mono: every character is 0.6em wide
const fit = (s, size, width) => Math.min(size, width / (String(s).length * CHAR));
const fmt = (v) => (v >= 10000 ? `${(v / 1000).toFixed(v >= 100000 ? 0 : 1)}k` : v.toLocaleString('en-US'));
function wrap(s, chars, maxLines) {
  const lines = [''];
  for (const w of s.split(/\s+/)) {
    const cur = lines.at(-1);
    if (cur && cur.length + 1 + w.length > chars) lines.push(w);
    else lines[lines.length - 1] = cur ? `${cur} ${w}` : w;
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = lines[maxLines - 1].slice(0, chars - 3).trimEnd() + '...';
  }
  return lines;
}
const fontFiles = Object.fromEntries(await Promise.all([400, 700].map(async (w) => [w, await readFile(
  fileURLToPath(import.meta.resolve(`@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${w}-normal.woff2`)))])));

// ---------- animation ----------
// Un-animated styles are the finished card, so reduced motion only has to switch animation off.
const KEYFRAMES = {
  pop: '0%{opacity:0;transform:scale(.2)}2.5%{opacity:1;transform:scale(1.14)}4%,78%{opacity:1;transform:none}81%,100%{opacity:0;transform:scale(.2)}',
  fade: '0%{opacity:0}4%,78%{opacity:1}81%,100%{opacity:0}',
  flip: '0%{opacity:0;transform:scaleX(0)}2%{opacity:1}5%,78%{opacity:1;transform:none}81%,100%{opacity:0;transform:scaleX(0)}',
  slide: '0%{opacity:0;transform:translateX(-18px)}4%,78%{opacity:1;transform:none}81%,100%{opacity:0;transform:none}',
  drop: '0%{opacity:0;transform:translateY(-90px)}3.5%{opacity:1;transform:translateY(3px)}4.5%,78%{opacity:1;transform:none}81%,100%{opacity:0;transform:none}',
  grow: '0%{opacity:1;transform:scaleY(0)}13%,78%{opacity:1;transform:none}81%{opacity:0;transform:none}81.1%,100%{opacity:0;transform:scaleY(0)}',
  noise: '0%,3%{opacity:1}7%,86%{opacity:0}92%,100%{opacity:1}',
  sweep: '0%,20%{opacity:0}22%{opacity:.75}25%,45%{opacity:0}47%{opacity:.75}50%,100%{opacity:0}',
};

class Card {
  constructor(name, w, h, alt, theme) {
    Object.assign(this, { name, w, h, alt, theme, c: cfg.colours[theme], out: [], used: new Set(), delays: new Set(), chars: { 400: '', 700: '' } });
    // The strongest readable accent on this theme's card colour.
    this.accent = this.c.squares[theme === 'dark' ? 4 : 3];
  }
  add(...s) { this.out.push(...s); return this; }
  // class attribute for an animated element
  anim(kind, delay = 0) {
    const d = Math.round(Math.min(delay, MAX_DELAY) * 20);
    this.used.add(kind); this.delays.add(d);
    return `class="${kind} d${d}"`;
  }
  text(x, y, s, { size = 22, bold = false, fill = this.c.text, anchor = 'start', a = '' } = {}) {
    this.chars[bold ? 700 : 400] += s;
    return this.add(`<text x="${n(x)}" y="${n(y)}" font-size="${n(size)}"${bold ? ' font-weight="700"' : ''} fill="${fill}"${anchor === 'start' ? '' : ` text-anchor="${anchor}"`} ${a}>${esc(s)}</text>`);
  }
  square(x, y, s, fill, a = '', r = s * 0.2) {
    return this.add(`<rect x="${n(x)}" y="${n(y)}" width="${n(s)}" height="${n(s)}" rx="${n(r)}" fill="${fill}" ${a}/>`);
  }
  title(s, right) {
    this.square(40, 36, 16, this.c.squares[3]);
    this.text(68, 52, s, { size: 24, bold: true });
    if (right) this.text(this.w - 40, 52, right, { size: 18, fill: this.c.muted, anchor: 'end' });
    return this;
  }
  async svg() {
    const faces = [];
    for (const w of [400, 700]) {
      if (!this.chars[w]) continue;
      const buf = await subsetFont(fontFiles[w], [...new Set(this.chars[w])].sort().join(''), { targetFormat: 'woff2' });
      faces.push(`@font-face{font-family:J;font-weight:${w};src:url(data:font/woff2;base64,${buf.toString('base64')}) format("woff2")}`);
    }
    const css = [
      ...faces,
      'text{font-family:J,monospace;white-space:pre}',
      '.pop,.flip{transform-box:fill-box;transform-origin:center}.grow{transform-box:fill-box;transform-origin:top}.noise,.sweep{opacity:0}',
      ...[...this.used].sort().map((k) => `.${k}{animation:${k} ${LOOP}s linear infinite backwards}@keyframes ${k}{${KEYFRAMES[k]}}`),
      ...[...this.delays].sort((a, b) => a - b).map((d) => `.d${d}{animation-delay:${d / 20}s}`),
      '@media (prefers-reduced-motion:reduce){*{animation:none!important}}',
    ].join('\n');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}" role="img" aria-label="${esc(this.alt)}">
<style>${css}</style>
<rect x="1" y="1" width="${this.w - 2}" height="${this.h - 2}" rx="18" fill="${this.c.card}" stroke="${this.c.border}" stroke-width="2"/>
${this.out.join('\n')}
</svg>
`;
  }
}

// ---------- icons ----------
const bySlug = new Map(Object.values(simpleIcons).filter((i) => i?.slug).map((i) => [i.slug, i.path]));
// Simple line icons (24x24) for logos simple-icons doesn't have.
const LINE = {
  website: 'M12 2.5a9.5 9.5 0 1 0 0 19a9.5 9.5 0 0 0 0-19zM2.5 12h19M12 2.5c5.5 5.5 5.5 13.5 0 19M12 2.5c-5.5 5.5-5.5 13.5 0 19',
  linkedin: 'M4 2.5h16a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5h-16a1.5 1.5 0 0 1-1.5-1.5v-16a1.5 1.5 0 0 1 1.5-1.5zM7.5 10.5v6.5M7.5 7v.1M11.5 17v-6.5M11.5 13.5c0-4 5.5-4 5.5 0v3.5',
  email: 'M3.5 5h17a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1zM3 6l9 7l9-7',
  code: 'M8 6l-6 6l6 6M16 6l6 6l-6 6',
};
function icon(slug, x, y, size, colour) {
  const at = `transform="translate(${n(x)} ${n(y)}) scale(${n(size / 24)})"`;
  return bySlug.has(slug)
    ? `<path ${at} d="${bySlug.get(slug)}" fill="${colour}"/>`
    : `<path ${at} d="${LINE[slug] ?? LINE.code}" fill="none" stroke="${colour}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
}

// ---------- photo to 40x40 brightness grid (-1 = background) ----------
const GRID = 40;
// Fill short gaps between subject cells (pale glasses look like background), then keep only the largest shape.
function closeGaps(cells, longest = 5) {
  const out = [...cells];
  for (const [step, lineStep] of [[1, GRID], [GRID, 1]]) for (let line = 0; line < GRID; line++) {
    let last = -1;
    for (let k = 0; k < GRID; k++) {
      if (!cells[line * lineStep + k * step]) continue;
      if (last >= 0 && k - last - 1 <= longest) for (let g = last + 1; g < k; g++) out[line * lineStep + g * step] = true;
      last = k;
    }
  }
  let best = new Set();
  const seen = new Set();
  out.forEach((on, start) => {
    if (!on || seen.has(start)) return;
    const shape = new Set([start]);
    for (const i of shape) { // a Set also visits items added during the loop
      const x = i % GRID;
      for (const j of [x > 0 && i - 1, x < GRID - 1 && i + 1, i - GRID, i + GRID]) if (j !== false && out[j]) shape.add(j);
    }
    shape.forEach((i) => seen.add(i));
    if (shape.size > best.size) best = shape;
  });
  return out.map((_, i) => best.has(i));
}
async function readFace() {
  const { file, crop } = cfg.photo;
  const photo = sharp(await readFile(here(`./${file}`)))
    .extract({ left: crop.left, top: crop.top, width: crop.size, height: crop.size }).removeAlpha().toColourspace('srgb');
  // Find the background at 4x detail: pale, low-colour pixels connected to the top or side edges.
  const M = GRID * 4;
  const fine = await photo.clone().resize(M, M).raw().toBuffer();
  const pale = Array.from({ length: M * M }, (_, i) => {
    const [r, g, b] = fine.subarray(i * 3, i * 3 + 3);
    return 0.299 * r + 0.587 * g + 0.114 * b > 88 && r - b < 50;
  });
  const bg = new Uint8Array(M * M), queue = [];
  const push = (x, y) => {
    const i = y * M + x;
    if (x >= 0 && y >= 0 && x < M && y < M && pale[i] && !bg[i]) { bg[i] = 1; queue.push([x, y]); }
  };
  for (let k = 0; k < M; k++) { push(k, 0); push(0, k); push(M - 1, k); }
  while (queue.length) { const [x, y] = queue.pop(); push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1); }
  const mostlyBg = (i) => {
    let hits = 0;
    for (let k = 0; k < 16; k++) hits += bg[(Math.floor(i / GRID) * 4 + (k >> 2)) * M + (i % GRID) * 4 + (k & 3)];
    return hits > 8;
  };
  const subjectCells = closeGaps(Array.from({ length: GRID * GRID }, (_, i) => !mostlyBg(i)));
  const isBg = (i) => !subjectCells[i];
  // Boost local contrast so eyes, glasses and smile survive at 40x40.
  const punchy = await photo.clone().greyscale().clahe({ width: 110, height: 110, maxSlope: 3 }).png().toBuffer();
  const lum = [...await sharp(punchy).toColourspace('b-w').resize(GRID, GRID, { kernel: 'lanczos3' }).sharpen({ sigma: 0.8, m1: 1.5, m2: 2 }).raw().toBuffer()];
  const real = [...await photo.clone().greyscale().toColourspace('b-w').resize(GRID, GRID).raw().toBuffer()];
  const v = lum.map((x, i) => 0.6 * x + 0.4 * real[i]);
  const subject = v.filter((_, i) => !isBg(i)).sort((a, b) => a - b);
  const lo = subject[Math.floor(subject.length * 0.03)], hi = subject[Math.floor(subject.length * 0.97)];
  return v.map((x, i) => (isBg(i) ? -1 : Math.max(0, Math.min(1, (x - lo) / (hi - lo)))));
}
const face = await readFace();

// ---------- data ----------
let data, sample = false;
try {
  data = JSON.parse(await readFile(here('./data/github.json'), 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
  sample = true;
  const r = seeded(7);
  const start = Date.UTC(2025, 0, 5);
  const days = Array.from({ length: 53 * 7 - 3 }, (_, i) => {
    const busy = i > 200 && i < 224;
    const count = busy || r() > 0.45 ? 1 + Math.floor(r() * 9) : 0;
    return { date: new Date(start + i * 864e5).toISOString().slice(0, 10), count, level: Math.ceil(count / 2.5) };
  });
  data = { commits: 420, prs: 36, issues: 12, stars: 58, repos: 24, days,
    contributions: days.reduce((s, d) => s + d.count, 0),
    languages: { Python: 38, TypeScript: 27, JavaScript: 18, Java: 9, Rust: 5, CSS: 3 } };
}
const note = sample ? 'Sample data' : undefined;
const altNote = sample ? 'Sample data. ' : '';

function streaks(days) {
  let longest = { from: 0, len: 0 }, run = 0;
  days.forEach((d, i) => {
    run = d.count > 0 ? run + 1 : 0;
    if (run > longest.len) longest = { from: i - run + 1, len: run };
  });
  // An empty today doesn't end a streak: the day isn't over yet.
  let end = days.length - 1;
  if (end >= 0 && days[end].count === 0) end--;
  let from = end;
  while (from >= 0 && days[from].count > 0) from--;
  return { longest, current: { from: from + 1, len: end - from } };
}
function percentages(byLanguage) { // whole numbers that add up to 100
  const sorted = Object.entries(byLanguage).filter(([name]) => !cfg.hideLanguages?.includes(name)).sort((a, b) => b[1] - a[1]);
  const total = sorted.reduce((s, [, v]) => s + v, 0);
  if (!total) return [];
  const top = sorted.slice(0, 6);
  if (sorted.length > 6) top[5] = ['Other', sorted.slice(5).reduce((s, [, v]) => s + v, 0)];
  const rows = top.map(([name, v]) => ({ name, exact: (v / total) * 100, pct: Math.floor((v / total) * 100) }));
  let left = 100 - rows.reduce((s, r) => s + r.pct, 0);
  for (const r of [...rows].sort((a, b) => (b.exact - b.pct) - (a.exact - a.pct))) if (left-- > 0) r.pct++;
  return rows;
}
const dateText = (iso, opts) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...opts });
const day = (iso) => dateText(iso, { day: 'numeric', month: 'short' });
const span = (s) => {
  if (!s.len) return 'no days yet';
  const first = day(data.days[s.from].date), last = day(data.days[s.from + s.len - 1].date);
  return first === last ? first : `${first} - ${last}`;
};
const st = streaks(data.days);
const langs = percentages(data.languages);

// ---------- 5x7 pixel font ----------
const PIXELS = {
  A: '01110100011000111111100011000110001', B: '11110100011000111110100011000111110', C: '01110100011000010000100001000101110',
  D: '11110100011000110001100011000111110', E: '11111100001000011110100001000011111', F: '11111100001000011110100001000010000',
  G: '01110100011000010111100011000101111', H: '10001100011000111111100011000110001', I: '11111001000010000100001000010011111',
  J: '00111000100001000010000101001001100', K: '10001100101010011000101001001010001', L: '10000100001000010000100001000011111',
  M: '10001110111010110101100011000110001', N: '10001110011010110011100011000110001', O: '01110100011000110001100011000101110',
  P: '11110100011000111110100001000010000', Q: '01110100011000110001101011001001101', R: '11110100011000111110101001001010001',
  S: '01111100001000001110000010000111110', T: '11111001000010000100001000010000100', U: '10001100011000110001100011000101110',
  V: '10001100011000110001100010101000100', W: '10001100011000110101101011010101010', X: '10001100010101000100010101000110001',
  Y: '10001100010101000100001000010000100', Z: '11111000010001000100010001000011111',
  0: '01110100011001110101110011000101110', 1: '00100011000010000100001000010001110', 2: '01110100010000100010001000100011111',
  3: '11111000100010000010000011000101110', 4: '00010001100101010010111110001000010', 5: '11111100001111000001000011000101110',
  6: '00110010001000011110100011000101110', 7: '11111000010001000100010000100001000', 8: '01110100011000101110100011000101110',
  9: '01110100011000101111000010001001100', ' ': '0'.repeat(35),
};

// ---------- cards ----------
const cards = {
  header(theme) {
    const k = new Card('header', 1280, 420, `${cfg.name}. ${cfg.role}. ${cfg.location}.`, theme);
    const sq = k.c.squares, r = seeded(11);
    // Face: one path per shade and delay step instead of 1,600 animated elements.
    const shades = ramp(sq.slice(1), 7), pitch = 8.5, size = 6;
    const groups = new Map();
    // Every cell has an empty square underneath, so the face builds out of a full grid.
    face.forEach((v, i) => {
      const x = i % GRID, y = Math.floor(i / GRID);
      const shade = v < 0 ? -1 : Math.min(6, Math.floor((theme === 'dark' ? v : 1 - v) * 7));
      const step = Math.round(((x + y) / 78) * 26 + r() * 8);
      const cell = `M${n(41 + x * pitch)} ${n(41 + y * pitch)}h${size}v${size}h-${size}z`;
      const put = (key) => groups.set(key, (groups.get(key) ?? '') + cell);
      put('-1|-1');
      if (shade >= 0) put(`${shade}|${step}`);
    });
    for (const [key, d] of groups) {
      const [shade, step] = key.split('|').map(Number);
      const col = shade < 0 ? sq[0] : shades[shade];
      k.add(`<path d="${d}" fill="${col}" stroke="${col}" stroke-width="1.5" stroke-linejoin="round" ${step < 0 ? '' : k.anim('fade', step * 0.05)}/>`);
    }
    // Name: a random contribution graph that turns into letters.
    const letters = [...cfg.name.toUpperCase()].slice(0, 8);
    const cols = letters.length * 6 - 1 + 6, rows = 11;
    const p = Math.min(810 / cols, 24), s = p * 0.82, x0 = 430, y0 = 40;
    const lit = new Set();
    letters.forEach((ch, li) => [...(PIXELS[ch] ?? PIXELS[' '])].forEach((b, i) => {
      if (b === '1') lit.add(`${3 + li * 6 + (i % 5)},${2 + Math.floor(i / 5)}`);
    }));
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const px = x0 + x * p, py = y0 + y * p;
      k.square(px, py, s, sq[0]);
      if (r() > 0.4) k.square(px, py, s, sq[1 + Math.floor(r() * 4)], k.anim('noise', (x / cols) * 1.5));
      if (lit.has(`${x},${y}`)) {
        k.square(px, py, s, (y < 6) === (theme === 'dark') ? sq[4] : sq[3], k.anim('pop', 0.5 + (x / cols) * 1.5));
        k.square(px, py, s, '#ffffff', k.anim('sweep', 0.4 + (x / cols) * 1.5));
      }
    }
    const ty = y0 + rows * p + 48;
    k.text(x0, ty, cfg.role, { size: fit(cfg.role, 28, 800), bold: true });
    k.square(x0 + 1, ty + 24, 14, sq[3]);
    k.text(x0 + 28, ty + 38, cfg.location, { size: 22, fill: k.c.muted });
    return k;
  },

  about(theme) {
    const rows = cfg.about, gap = 60;
    const k = new Card('about', 1280, 90 + rows.length * gap, `About, as a git log: ${rows.map((a) => `${a.message} (${a.date})`).join('; ')}.`, theme);
    const sq = k.c.squares, y = (i) => 112 + i * gap;
    k.title('git log --graph');
    if (rows.length > 1) k.add(`<rect x="51" y="${y(0)}" width="4" height="${(rows.length - 1) * gap}" fill="${sq[2]}" ${k.anim('grow', 0.1)}/>`);
    rows.forEach((a, i) => {
      const d = 0.2 + i * Math.min(0.5, 1.8 / rows.length);
      const hash = createHash('sha1').update(a.message + a.date).digest('hex').slice(0, 7);
      k.square(43, y(i) - 10, 20, i ? sq[3] : sq[4], k.anim('pop', d));
      k.add(`<g ${k.anim('slide', d + 0.1)}>`);
      k.text(92, y(i) + 8, hash, { fill: k.accent, size: 24 });
      let x = 92 + 8 * 14.4;
      if (i === 0) { k.text(x, y(i) + 8, '(HEAD -> main)', { size: 24, bold: true, fill: k.accent }); x += 15 * 14.4; }
      k.text(x, y(i) + 8, a.message, { size: fit(a.message, 24, 1110 - x) });
      k.text(1240, y(i) + 8, a.date, { size: 20, fill: k.c.muted, anchor: 'end' });
      k.add('</g>');
    });
    return k;
  },

  stack(theme) {
    const items = cfg.stack.slice(0, 16), rows = Math.ceil(items.length / 8), tile = 136, gap = 16;
    const k = new Card('stack', 1280, 84 + rows * (tile + gap) + 24, `Stack: ${items.map((i) => i.name).join(', ')}.`, theme);
    const sq = k.c.squares;
    k.title('stack');
    items.forEach((it, i) => {
      const x = 40 + (i % 8) * (tile + gap), y = 84 + Math.floor(i / 8) * (tile + gap);
      k.square(x, y, tile, sq[0], '', 14);
      k.add(`<g ${k.anim('flip', i * 0.12)}>`);
      k.add(`<rect x="${x}" y="${y}" width="${tile}" height="${tile}" rx="14" fill="${sq[0]}" stroke="${sq[2]}" stroke-width="2"/>`);
      k.add(icon(it.icon, x + 42, y + 24, 52, k.accent));
      k.text(x + tile / 2, y + 112, it.name, { size: fit(it.name, 19, tile - 14), anchor: 'middle' });
      k.add('</g>');
    });
    return k;
  },

  stats(theme) {
    const items = [['commits', data.commits], ['PRs', data.prs], ['issues', data.issues], ['stars', data.stars], ['repos', data.repos]];
    const k = new Card('stats', 630, 420, `${altNote}${items.map(([l, v]) => `${v} ${l}`).join(', ')}.`, theme);
    k.title('stats', note);
    const colours = ramp(k.c.squares.slice(1), 10), top = Math.log10(Math.max(...items.map((i) => i[1]), 10) + 1);
    items.forEach(([label, v], i) => {
      const cx = 89 + i * 113, blocks = v ? Math.max(1, Math.round((Math.log10(v + 1) / top) * 10)) : 0;
      k.add(`<rect x="${cx - 36}" y="352" width="72" height="4" rx="2" fill="${k.c.border}"/>`);
      for (let b = 0; b < blocks; b++) {
        k.add(`<rect x="${cx - 32}" y="${n(328 - b * 22.5)}" width="64" height="19" rx="4" fill="${colours[b]}" ${k.anim('drop', i * 0.15 + b * 0.13)}/>`);
      }
      k.text(cx, 336 - blocks * 22.5, fmt(v), { size: 24, bold: true, anchor: 'middle', a: k.anim('fade', i * 0.15 + blocks * 0.13 + 0.1) });
      k.text(cx, 386, label, { size: 20, fill: k.c.muted, anchor: 'middle' });
    });
    return k;
  },

  languages(theme) {
    const k = new Card('languages', 630, 420, `${altNote}Languages: ${langs.map((l) => `${l.name} ${l.pct}%`).join(', ') || 'none yet'}.`, theme);
    k.title('languages', note);
    const sq = k.c.squares, colours = ramp(sq.slice(1), Math.max(langs.length, 2)).reverse();
    const cells = langs.flatMap((l, i) => Array(l.pct).fill(colours[i]));
    for (let i = 0; i < 100; i++) {
      const x = 40 + (i % 10) * 28, y = 96 + Math.floor(i / 10) * 28;
      k.square(x, y, 23, sq[0]);
      if (cells[i]) k.square(x, y, 23, cells[i], k.anim('pop', i * 0.02));
    }
    langs.forEach((l, i) => {
      const y = 114 + i * 48;
      k.square(350, y - 15, 18, colours[i]);
      k.text(378, y, l.name, { size: fit(l.name, 20, 160) });
      k.text(590, y, l.pct ? `${l.pct}%` : '<1%', { size: 20, bold: true, anchor: 'end' });
    });
    return k;
  },

  streak(theme) {
    const k = new Card('streak', 1280, 300, `${altNote}${data.contributions} contributions in the last year. Current streak ${st.current.len} days, longest streak ${st.longest.len} days.`, theme);
    const sq = k.c.squares, p = 17, s = 14, x0 = 40, y0 = 104;
    k.title('the last 12 months', note);
    const offset = data.days.length ? new Date(`${data.days[0].date}T00:00:00Z`).getUTCDay() : 0;
    let lastLabel = -9;
    data.days.forEach((d, i) => {
      const w = Math.floor((i + offset) / 7), x = x0 + w * p, y = y0 + ((i + offset) % 7) * p;
      k.square(x, y, s, sq[0]);
      if (d.level) k.square(x, y, s, sq[d.level], k.anim('pop', (w / 53) * 0.9));
      const inStreak = i - st.longest.from;
      if (inStreak >= 0 && inStreak < st.longest.len) {
        k.add(`<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="3" fill="${sq[4]}" stroke="${k.c.text}" stroke-width="2" ${k.anim('pop', 1.1 + (inStreak / st.longest.len) * 1.1)}/>`);
      }
      if (d.date.endsWith('-01') && w - lastLabel > 2 && w < 51) {
        k.text(x, y0 - 12, dateText(d.date, { month: 'short' }), { size: 17, fill: k.c.muted });
        lastLabel = w;
      }
    });
    k.text(x0, 258, 'less', { size: 17, fill: k.c.muted });
    sq.forEach((c, i) => k.square(x0 + 52 + i * p, 245, s, c));
    k.text(x0 + 146, 258, 'more', { size: 17, fill: k.c.muted });
    k.add(`<rect x="${x0 + 232}" y="245" width="14" height="14" rx="3" fill="${sq[4]}" stroke="${k.c.text}" stroke-width="2"/>`);
    k.text(x0 + 258, 258, 'longest streak', { size: 17, fill: k.c.muted });
    const days = (v) => `${v} day${v === 1 ? '' : 's'}`;
    [[fmt(data.contributions), 'contributions'], [days(st.current.len), `current: ${span(st.current)}`], [days(st.longest.len), `longest: ${span(st.longest)}`]]
      .forEach(([v, label], i) => {
        const y = 108 + i * 68;
        k.add(`<g ${k.anim('slide', 0.4 + i * 0.5)}>`);
        k.text(975, y, v, { size: 30, bold: true });
        k.text(975, y + 24, label, { size: fit(label, 17, 270), fill: k.c.muted });
        k.add('</g>');
      });
    return k;
  },

  'projects-title'(theme) {
    const k = new Card('projects-title', 1280, 88, 'Projects', theme), r = seeded(5), sq = k.c.squares;
    k.title('projects');
    for (let x = 0; x < 40; x++) for (let y = 0; y < 2; y++) {
      k.square(460 + x * 19.6, 26 + y * 19.6, 15, sq[0]);
      if (r() > 0.35) k.square(460 + x * 19.6, 26 + y * 19.6, 15, sq[1 + Math.floor(r() * 4)], k.anim('pop', x * 0.05));
    }
    return k;
  },

  footer(theme) {
    const k = new Card('footer', 1280, 190, 'git push origin main. Everything up-to-date.', theme), sq = k.c.squares;
    k.text(40, 60, '$', { size: 26, bold: true, fill: k.accent });
    k.text(72, 60, 'git push origin main', { size: 26, bold: true });
    const colours = ramp(sq.slice(1), 40);
    for (let i = 0; i < 40; i++) {
      k.square(40 + i * 30.13, 84, 25, sq[0]);
      k.square(40 + i * 30.13, 84, 25, colours[i], k.anim('pop', 0.2 + i * 0.045));
    }
    k.text(40, 154, 'Everything up-to-date', { size: 24, fill: k.c.muted, a: k.anim('fade', 2.15) });
    return k;
  },
};
cfg.projects.forEach((p, i) => {
  cards[`project-${i + 1}`] = (theme) => {
    const k = new Card(`project-${i + 1}`, 630, 230, `${p.name}${p.private ? ' (private repo)' : ''}: ${p.description} ${p.language}.`, theme);
    const sq = k.c.squares, r = seeded(100 + i);
    k.text(36, 58, p.name, { size: 30, bold: true, fill: k.accent });
    if (p.private) {
      const x = 36 + p.name.length * 18 + 18;
      k.add(`<rect x="${x}" y="34" width="98" height="30" rx="8" fill="none" stroke="${k.c.muted}" stroke-width="1.5"/>`);
      k.text(x + 49, 55, 'private', { size: 18, fill: k.c.muted, anchor: 'middle' });
    }
    for (let x = 0; x < 9; x++) for (let y = 0; y < 3; y++) {
      k.square(434 + x * 18, 28 + y * 18, 14, sq[0]);
      if (r() > 0.35) k.square(434 + x * 18, 28 + y * 18, 14, sq[1 + Math.floor(r() * 4)], k.anim('pop', (x + y) * 0.1 + i * 0.15));
    }
    wrap(p.description, 45, 2).forEach((line, j) => k.text(36, 114 + j * 29, line, { size: 20, a: k.anim('slide', 0.3 + j * 0.2) }));
    k.square(36, 186, 16, k.accent);
    k.text(60, 201, p.language, { size: 19, fill: k.c.muted });
    let x = 60 + p.language.length * 11.4 + 22;
    (p.tags ?? []).forEach((t, j) => {
      const w = t.length * 10.8 + 22;
      if (x + w > 600) return;
      k.add(`<g ${k.anim('pop', 0.8 + j * 0.2)}><rect x="${n(x)}" y="180" width="${n(w)}" height="30" rx="8" fill="${sq[0]}"/>`);
      k.text(x + w / 2, 201, t, { size: 18, anchor: 'middle' });
      k.add('</g>');
      x += w + 10;
    });
    return k;
  };
});
cfg.links.forEach((l, i) => {
  cards[`link-${i + 1}`] = (theme) => {
    const k = new Card(`link-${i + 1}`, 300, 92, l.label, theme), sq = k.c.squares;
    const size = fit(l.label, 28, 170), w = 52 + l.label.length * size * CHAR, x = (300 - w) / 2;
    for (let j = 0; j < 14; j++) k.square(19 + j * 19.4, 72, 10, sq[1 + ((j * 7 + i) % 4)], k.anim('pop', j * 0.08 + i * 0.1));
    k.add(icon(l.icon, x, 18, 38, k.accent));
    k.text(x + 52, 47, l.label, { size, bold: true });
    return k;
  };
});

// ---------- write ----------
await mkdir(here('./cards/'), { recursive: true });
const wanted = new Set(), alts = {};
for (const [name, draw] of Object.entries(cards)) for (const theme of ['light', 'dark']) {
  const card = draw(theme);
  alts[name] = card.alt;
  wanted.add(`${name}-${theme}.svg`);
  await writeFile(here(`./cards/${name}-${theme}.svg`), await card.svg());
}
for (const f of await readdir(here('./cards/'))) if (f.endsWith('.svg') && !wanted.has(f)) await rm(here(`./cards/${f}`));

const pic = (name, width, url) => {
  const src = (t) => `profile/cards/${name}-${t}.svg`;
  const p = `<picture><source media="(prefers-color-scheme: dark)" srcset="${src('dark')}"><source media="(prefers-color-scheme: light)" srcset="${src('light')}"><img src="${src('light')}" width="${width}" alt="${esc(alts[name])}"></picture>`;
  return url ? `<a href="${esc(url)}">${p}</a>` : p;
};
const block = (...lines) => `<p align="center">\n${lines.join('\n')}\n</p>`;
await writeFile(here('../README.md'), [
  '<!-- Generated by profile/render.mjs. Edit profile/config.json instead. -->',
  block(pic('header', '100%')),
  block(pic('about', '100%')),
  block(pic('stack', '100%')),
  block(pic('stats', '49%'), pic('languages', '49%')),
  block(pic('streak', '100%')),
  block(pic('projects-title', '100%')),
  block(...cfg.projects.map((p, i) => pic(`project-${i + 1}`, '49%', p.private ? '' : p.url))),
  block(...cfg.links.map((l, i) => pic(`link-${i + 1}`, '23%', l.url))),
  block(pic('footer', '100%')),
].join('\n\n') + '\n');
for (const l of cfg.links) if (!l.url) console.log(`Note: the ${l.label} button has no url in config.json yet, so it isn't clickable.`);
console.log(`Drew ${wanted.size} cards with ${sample ? 'sample' : 'real'} data.`);

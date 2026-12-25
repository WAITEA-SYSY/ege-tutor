// public/figure.js — рендер геометрических чертежей из ```figure-блоков.
// Чистые функции без DOM: используется в браузере и в тестах (node:test через vm).
(function (global) {
  'use strict';

  // ---------- чертежи (```figure) ----------
  // Модель присылает геометрию как JSON, а рисуем её мы сами: точные линии, подписи,
  // прямые углы и дуги. Никаких «нейрокартинок» — они врут в чертежах.
  function figEsc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  const FIG_W = 460;
  const FIG_H = 320;
  const FIG_PAD = 38;

  function figUnit(p) {
    const l = Math.hypot(p[0], p[1]) || 1;
    return [p[0] / l, p[1] / l];
  }

  // "ABC" -> ["A","B","C"] по известным именам точек
  function figNames(s, pts) {
    const out = [];
    let i = 0;
    while (i < s.length) {
      if (s[i] === ' ') { i++; continue; }
      let hit = null;
      for (let L = Math.min(4, s.length - i); L >= 1; L--) {
        const cand = s.slice(i, i + L);
        if (pts[cand]) { hit = cand; break; }
      }
      if (!hit) return null;
      out.push(hit);
      i += hit.length;
    }
    return out;
  }

  function figXY(v, pts) {
    if (typeof v === 'string' && pts[v]) return pts[v];
    if (Array.isArray(v) && v.length === 2 && typeof v[0] !== 'string') {
      const p = [Number(v[0]), Number(v[1])];
      return isFinite(p[0]) && isFinite(p[1]) ? p : null;
    }
    return null;
  }

  function figSegment(v, pts) {
    if (typeof v === 'string') {
      const n = figNames(v, pts);
      return n && n.length === 2 ? [pts[n[0]], pts[n[1]]] : null;
    }
    if (Array.isArray(v) && v.length === 2) {
      if (typeof v[0] === 'string' && typeof v[1] === 'string') {
        return pts[v[0]] && pts[v[1]] ? [pts[v[0]], pts[v[1]]] : null;
      }
      const a = figXY(v[0], pts);
      const b = figXY(v[1], pts);
      return a && b ? [a, b] : null;
    }
    return null;
  }

  function figureSvg(src) {
    let spec;
    try { spec = typeof src === 'string' ? JSON.parse(src) : src; } catch { return null; }
    if (!spec || typeof spec !== 'object') return null;

    // точки
    const pts = {};
    const rawPts = spec.points || {};
    if (Array.isArray(rawPts)) {
      for (const p of rawPts) if (p && p.name && p.at) pts[p.name] = [Number(p.at[0]), Number(p.at[1])];
    } else {
      for (const [n, xy] of Object.entries(rawPts)) {
        if (Array.isArray(xy) && xy.length === 2) pts[n] = [Number(xy[0]), Number(xy[1])];
      }
    }
    for (const [n, xy] of Object.entries(pts)) {
      if (!isFinite(xy[0]) || !isFinite(xy[1])) delete pts[n];
    }

    const segs = [];
    const polys = [];
    const circles = [];
    const arcs = [];
    const rights = [];
    const ticks = [];
    const texts = [];

    for (const s of spec.segments || []) {
      if (s && typeof s === 'object' && !Array.isArray(s)) {
        const e = figSegment(s.p, pts) || figSegment([s.from, s.to], pts);
        if (e) segs.push({ e, dash: !!s.dash });
      } else {
        const e = figSegment(s, pts);
        if (e) segs.push({ e, dash: false });
      }
    }
    for (const p of spec.polygons || []) {
      const n = Array.isArray(p) ? p : figNames(String(p), pts);
      if (!n || n.length < 3) continue;
      const xy = n.map((k) => pts[k]);
      if (xy.some((v) => !v)) continue;
      polys.push(xy);
    }
    for (const c of spec.circles || []) {
      const center = figXY(c.center != null ? c.center : c.c, pts);
      const r = Number(c.r);
      if (center && isFinite(r) && r > 0) circles.push({ c: center, r });
    }
    for (const a of spec.arcs || []) {
      const at = figXY(a.at, pts);
      const f = figXY(a.from, pts);
      const t = figXY(a.to, pts);
      if (at && f && t) arcs.push({ at, f, t, r: Number(a.r) || 0.8 });
    }
    for (const a of spec.right || []) {
      const at = figXY(a.at, pts);
      const x = figXY(a.a, pts);
      const y = figXY(a.b, pts);
      if (at && x && y) rights.push({ at, x, y });
    }
    for (const t of spec.ticks || []) {
      const e = figSegment(t.on, pts);
      if (e) ticks.push({ e, n: Math.max(1, Math.min(3, Number(t.n) || 1)) });
    }
    for (const t of spec.texts || []) {
      const at = figXY(t.at, pts);
      if (at) texts.push({ at, text: String(t.text == null ? '' : t.text), dx: Number(t.dx) || 0, dy: Number(t.dy) || 0 });
    }

    // границы
    const xs = [];
    const ys = [];
    const push = (p) => { xs.push(p[0]); ys.push(p[1]); };
    Object.values(pts).forEach(push);
    for (const c of circles) { xs.push(c.c[0] - c.r, c.c[0] + c.r); ys.push(c.c[1] - c.r, c.c[1] + c.r); }
    texts.forEach((t) => push(t.at));
    if (!xs.length) return null;

    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanX = Math.max(maxX - minX, 1e-6);
    const spanY = Math.max(maxY - minY, 1e-6);
    const k = Math.min((FIG_W - 2 * FIG_PAD) / spanX, (FIG_H - 2 * FIG_PAD) / spanY);
    const ox = (FIG_W - spanX * k) / 2;
    const oy = (FIG_H - spanY * k) / 2;
    // y в математике растёт вверх, в SVG — вниз
    const px = (p) => ox + (p[0] - minX) * k;
    const py = (p) => oy + (maxY - p[1]) * k;
    const fp = (p) => `${px(p).toFixed(1)},${py(p).toFixed(1)}`;

    const out = [];
    for (const poly of polys) {
      out.push(`<polygon points="${poly.map(fp).join(' ')}" fill="var(--fig-fill)" stroke="none"/>`);
    }
    for (const c of circles) {
      out.push(`<circle cx="${px(c.c).toFixed(1)}" cy="${py(c.c).toFixed(1)}" r="${(c.r * k).toFixed(1)}" fill="none" stroke="var(--fig-line)" stroke-width="1.7"/>`);
    }
    for (const s of segs) {
      out.push(
        `<line x1="${px(s.e[0]).toFixed(1)}" y1="${py(s.e[0]).toFixed(1)}" x2="${px(s.e[1]).toFixed(1)}" y2="${py(s.e[1]).toFixed(1)}" stroke="var(--fig-line)" stroke-width="1.9" stroke-linecap="round"${s.dash ? ' stroke-dasharray="6 5"' : ''}/>`
      );
    }
    for (const r of rights) {
      const v = [px(r.at), py(r.at)];
      const a = [px(r.x), py(r.x)];
      const b = [px(r.y), py(r.y)];
      const u = figUnit([a[0] - v[0], a[1] - v[1]]);
      const w = figUnit([b[0] - v[0], b[1] - v[1]]);
      const s = 13;
      const p1 = [v[0] + u[0] * s, v[1] + u[1] * s];
      const p3 = [v[0] + w[0] * s, v[1] + w[1] * s];
      const p2 = [p1[0] + w[0] * s, p1[1] + w[1] * s];
      out.push(`<path d="M${p1[0].toFixed(1)},${p1[1].toFixed(1)} L${p2[0].toFixed(1)},${p2[1].toFixed(1)} L${p3[0].toFixed(1)},${p3[1].toFixed(1)}" fill="none" stroke="var(--fig-line)" stroke-width="1.4"/>`);
    }
    for (const a of arcs) {
      const v = [px(a.at), py(a.at)];
      const f = [px(a.f), py(a.f)];
      const t = [px(a.t), py(a.t)];
      const r = Math.max(12, a.r * k);
      const a1 = Math.atan2(f[1] - v[1], f[0] - v[0]);
      let a2 = Math.atan2(t[1] - v[1], t[0] - v[0]);
      let d = a2 - a1;
      while (d <= -Math.PI) d += 2 * Math.PI;
      while (d > Math.PI) d -= 2 * Math.PI;
      a2 = a1 + d;
      const s0 = [v[0] + Math.cos(a1) * r, v[1] + Math.sin(a1) * r];
      const s1 = [v[0] + Math.cos(a2) * r, v[1] + Math.sin(a2) * r];
      const sweep = d > 0 ? 1 : 0;
      out.push(`<path d="M${s0[0].toFixed(1)},${s0[1].toFixed(1)} A${r.toFixed(1)},${r.toFixed(1)} 0 0 ${sweep} ${s1[0].toFixed(1)},${s1[1].toFixed(1)}" fill="none" stroke="var(--fig-line)" stroke-width="1.4"/>`);
    }
    for (const t of ticks) {
      const a = [px(t.e[0]), py(t.e[0])];
      const b = [px(t.e[1]), py(t.e[1])];
      const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const u = figUnit([b[0] - a[0], b[1] - a[1]]);
      const nm = [-u[1], u[0]];
      for (let i = 0; i < t.n; i++) {
        const off = (i - (t.n - 1) / 2) * 7;
        const c = [m[0] + u[0] * off, m[1] + u[1] * off];
        out.push(`<line x1="${(c[0] - nm[0] * 6).toFixed(1)}" y1="${(c[1] - nm[1] * 6).toFixed(1)}" x2="${(c[0] + nm[0] * 6).toFixed(1)}" y2="${(c[1] + nm[1] * 6).toFixed(1)}" stroke="var(--fig-line)" stroke-width="1.4"/>`);
      }
    }

    // подписи точек — «наружу» от центра фигуры
    const pv = Object.values(pts);
    const cx = pv.length ? pv.reduce((a, p) => a + p[0], 0) / pv.length : (minX + maxX) / 2;
    const cy = pv.length ? pv.reduce((a, p) => a + p[1], 0) / pv.length : (minY + maxY) / 2;
    const csx = ox + (cx - minX) * k;
    const csy = oy + (maxY - cy) * k;
    const hidden = new Set(spec.hideLabels || []);

    for (const [name, p] of Object.entries(pts)) {
      const vx = px(p);
      const vy = py(p);
      out.push(`<circle cx="${vx.toFixed(1)}" cy="${vy.toFixed(1)}" r="2.6" fill="var(--fig-pt)"/>`);
      if (hidden.has(name)) continue;
      let dx = vx - csx;
      let dy = vy - csy;
      const l = Math.hypot(dx, dy);
      if (l < 1) { dx = 0.7; dy = -0.7; } else { dx /= l; dy /= l; }
      out.push(
        `<text x="${(vx + dx * 15).toFixed(1)}" y="${(vy + dy * 15).toFixed(1)}" fill="var(--fig-txt)" font-size="15" font-style="italic" font-family="Georgia,'Times New Roman',serif" text-anchor="middle" dominant-baseline="middle">${figEsc(name)}</text>`
      );
    }
    for (const t of texts) {
      out.push(
        `<text x="${(px(t.at) + t.dx).toFixed(1)}" y="${(py(t.at) + t.dy).toFixed(1)}" fill="var(--fig-txt)" font-size="14" font-style="italic" font-family="Georgia,'Times New Roman',serif" text-anchor="middle" dominant-baseline="middle">${figEsc(t.text)}</text>`
      );
    }

    return `<div class="figure"><svg viewBox="0 0 ${FIG_W} ${FIG_H}" width="${FIG_W}" height="${FIG_H}" role="img">${out.join('')}</svg></div>`;
  }

  global.figureSvg = figureSvg;
})(typeof globalThis !== 'undefined' ? globalThis : window);

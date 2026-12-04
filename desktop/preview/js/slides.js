/* 课件渲染：Canvas 绘制真实教学幻灯片（1280×720 逻辑坐标）
   颜色全部读取 Blora 令牌（css/blora.css 的 --slide-* 与 --chart-*）；
   投影内容恒为纸面浅底，墨色与强调色随当前配色，不使用霓虹渐变。
   SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
window.SLIDES = (function () {
  const W = 1280, H = 720;
  const FONT = '"Noto Sans SC","Noto Sans CJK SC","PingFang SC","Microsoft YaHei",sans-serif';
  const MONO = '"SF Mono","JetBrains Mono","Noto Sans Mono CJK SC",ui-monospace,Consolas,monospace';

  /* 每次绘制前刷新令牌，保证切换主题/配色后课件随之更新 */
  let T = {};
  function tokens() {
    const v = n => FG.cssVar(n);
    T = {
      paper: v('--slide-paper'), ink: v('--slide-ink'), sub: v('--slide-sub'), rule: v('--slide-rule'),
      deep: v('--slide-deep'), accent: v('--slide-accent'), warm: v('--slide-warm'),
      success: v('--slide-success'), successSoft: v('--slide-success-soft'),
      warning: v('--slide-warning'), warningSoft: v('--slide-warning-soft'),
      pen: v('--slide-pen'), score: v('--slide-score'),
      chart: [0, 1, 2, 3, 4, 5].map(i => FG.chart(i)),
    };
    return T;
  }

  const deck = id => DATA.decks[id] || DATA.decks['math-fn'];
  const count = id => deck(id).slides.length;
  const slide = (id, page) => deck(id).slides[Math.max(0, Math.min(count(id) - 1, page - 1))];
  const notes = (id, page) => slide(id, page).notes || '（本页无演讲者备注）';

  function wrap(ctx, text, x, y, maxW, lh) {
    const chars = String(text).split('');
    let line = '', yy = y;
    for (const c of chars) {
      if (c === '\n') { ctx.fillText(line, x, yy); line = ''; yy += lh; continue; }
      const test = line + c;
      if (ctx.measureText(test).width > maxW && line) { ctx.fillText(line, x, yy); line = c; yy += lh; }
      else line = test;
    }
    if (line) ctx.fillText(line, x, yy);
    return yy + lh;
  }

  function frame(ctx, s, d) {
    ctx.fillStyle = T.paper; ctx.fillRect(0, 0, W, H);
    /* 顶部单色强调带（随配色），不做跨色相霓虹渐变 */
    ctx.fillStyle = T.accent; ctx.fillRect(0, 0, W, 10);
    ctx.fillStyle = T.rule; ctx.fillRect(64, H - 58, W - 128, 1);
    ctx.fillStyle = T.sub; ctx.font = '500 17px ' + FONT;
    ctx.textAlign = 'left'; ctx.fillText(d.title, 64, H - 28);
    ctx.textAlign = 'right'; ctx.fillText(d.subject + ' · 5G 高效课堂', W - 64, H - 28);
    ctx.textAlign = 'left';
    if (s.title && s.kind !== 'cover') {
      ctx.fillStyle = T.ink; ctx.font = '800 40px ' + FONT;
      ctx.fillText(s.title, 64, 96);
      ctx.fillStyle = T.accent; ctx.fillRect(64, 114, 68, 5);
    }
  }

  const painters = {
    cover(ctx, s, d) {
      /* 深色封面：同一色相的实色深底 + 极淡同色光晕，纸面文字，强调色短线 */
      ctx.fillStyle = T.deep; ctx.fillRect(0, 0, W, H);
      const rg = ctx.createRadialGradient(W - 200, 140, 20, W - 200, 140, 420);
      rg.addColorStop(0, 'color-mix(in oklch, ' + T.accent + ' 16%, transparent)');
      rg.addColorStop(1, 'transparent');
      ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = T.accent; ctx.font = '800 20px ' + FONT;
      ctx.fillText(s.kicker || '', 80, 190);
      ctx.fillStyle = T.paper; ctx.font = '900 68px ' + FONT;
      wrap(ctx, s.title, 80, 288, W - 200, 82);
      ctx.fillStyle = T.accent; ctx.fillRect(80, 330, 120, 6);
      ctx.fillStyle = 'color-mix(in oklch, ' + T.paper + ' 86%, transparent)'; ctx.font = '500 28px ' + FONT;
      ctx.fillText(s.sub || '', 80, 400);
      ctx.fillStyle = 'color-mix(in oklch, ' + T.paper + ' 60%, transparent)'; ctx.font = '400 21px ' + FONT;
      ctx.fillText(s.meta || '', 80, 470);
      ctx.strokeStyle = 'color-mix(in oklch, ' + T.accent + ' 45%, transparent)'; ctx.lineWidth = 2;
      ctx.strokeRect(W - 250, H - 210, 170, 130);
      ctx.fillStyle = T.accent; ctx.font = '700 16px ' + MONO;
      ctx.fillText('5G CLASS', W - 228, H - 160);
      ctx.fillStyle = 'color-mix(in oklch, ' + T.paper + ' 50%, transparent)'; ctx.font = '400 14px ' + MONO;
      ctx.fillText('LIVE LESSON', W - 228, H - 132);
    },
    bullets(ctx, s) {
      let y = 190;
      (s.items || []).forEach((t, i) => {
        const c = T.chart[i % T.chart.length];
        ctx.fillStyle = c; ctx.beginPath(); ctx.roundRect(64, y - 26, 34, 34, 9); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.font = '800 19px ' + MONO; ctx.textAlign = 'center';
        ctx.fillText(String(i + 1), 81, y - 2); ctx.textAlign = 'left';
        ctx.fillStyle = T.ink; ctx.font = '500 27px ' + FONT;
        y = wrap(ctx, t, 116, y, s.aside ? 720 : 1050, 38) + 26;
      });
      if (s.aside) {
        ctx.fillStyle = T.warm; ctx.beginPath(); ctx.roundRect(880, 168, 336, 240, 14); ctx.fill();
        ctx.strokeStyle = T.rule; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = T.accent; ctx.font = '800 17px ' + FONT; ctx.fillText('教学提示', 906, 202);
        ctx.fillStyle = T.ink; ctx.font = '400 20px ' + FONT;
        wrap(ctx, s.aside, 906, 240, 288, 32);
      }
    },
    formula(ctx, s) {
      ctx.fillStyle = T.warm; ctx.beginPath(); ctx.roundRect(64, 168, W - 128, 132, 16); ctx.fill();
      ctx.strokeStyle = T.accent; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = T.ink; ctx.font = '800 54px ' + MONO; ctx.textAlign = 'center';
      ctx.fillText(s.formula, W / 2, 252); ctx.textAlign = 'left';
      let y = 372;
      (s.lines || []).forEach(t => {
        ctx.fillStyle = T.accent; ctx.beginPath(); ctx.arc(80, y - 8, 6, 0, 7); ctx.fill();
        ctx.fillStyle = T.ink; ctx.font = '400 26px ' + FONT;
        y = wrap(ctx, t, 104, y, 1080, 36) + 22;
      });
    },
    graph(ctx, s) {
      const ox = 420, oy = 430, u = 46, n = 6;
      ctx.strokeStyle = T.rule; ctx.lineWidth = 1;
      for (let i = -n; i <= n; i++) {
        ctx.beginPath(); ctx.moveTo(ox + i * u, oy - n * u); ctx.lineTo(ox + i * u, oy + n * u); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(ox - n * u, oy + i * u); ctx.lineTo(ox + n * u, oy + i * u); ctx.stroke();
      }
      ctx.strokeStyle = T.ink; ctx.lineWidth = 2.4;
      ctx.beginPath(); ctx.moveTo(ox - n * u - 16, oy); ctx.lineTo(ox + n * u + 22, oy); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(ox, oy + n * u + 16); ctx.lineTo(ox, oy - n * u - 22); ctx.stroke();
      ctx.fillStyle = T.ink; ctx.font = '600 20px ' + MONO;
      ctx.fillText('x', ox + n * u + 28, oy + 7); ctx.fillText('y', ox - 8, oy - n * u - 30);
      ctx.fillText('O', ox - 24, oy + 24);
      ctx.font = '400 15px ' + MONO; ctx.fillStyle = T.sub;
      for (let i = -n; i <= n; i += 2) { if (!i) continue; ctx.fillText(String(i), ox + i * u - 6, oy + 22); ctx.fillText(String(-i), ox - 30, oy + i * u + 6); }
      (s.series || []).forEach(se => {
        const color = T.chart[(se.ci || 0) % T.chart.length];
        ctx.strokeStyle = color; ctx.lineWidth = 3.4;
        const x1 = -n, x2 = n;
        ctx.save(); ctx.beginPath(); ctx.rect(ox - n * u, oy - n * u, n * 2 * u, n * 2 * u); ctx.clip();
        ctx.beginPath(); ctx.moveTo(ox + x1 * u, oy - (se.k * x1 + se.b) * u); ctx.lineTo(ox + x2 * u, oy - (se.k * x2 + se.b) * u); ctx.stroke();
        if (s.shade) {
          ctx.globalAlpha = .2; ctx.fillStyle = color;
          ctx.beginPath(); ctx.moveTo(ox + 2 * u, oy); ctx.lineTo(ox + n * u, oy - (se.k * n + se.b) * u); ctx.lineTo(ox + n * u, oy); ctx.closePath(); ctx.fill();
          ctx.globalAlpha = 1;
        }
        ctx.restore();
        ctx.fillStyle = color; ctx.beginPath(); ctx.arc(ox, oy - se.b * u, 6, 0, 7); ctx.fill();
      });
      let ly = 200;
      (s.series || []).forEach(se => {
        const color = T.chart[(se.ci || 0) % T.chart.length];
        ctx.fillStyle = color; ctx.beginPath(); ctx.roundRect(880, ly - 18, 26, 8, 4); ctx.fill();
        ctx.fillStyle = T.ink; ctx.font = '600 23px ' + MONO; ctx.fillText(se.label, 918, ly);
        ly += 46;
      });
      if (s.shade) { ctx.fillStyle = T.sub; ctx.font = '400 19px ' + FONT; wrap(ctx, '阴影区域对应 y > 0 的解集', 880, ly + 12, 320, 28); }
    },
    table(ctx, s) {
      const cols = s.head.length, x0 = 64, tw = W - 128;
      const widths = cols === 4 ? [0.16, 0.16, 0.3, 0.38] : cols === 3 ? [0.22, 0.24, 0.54] : [0.3, 0.7];
      const rh = Math.min(76, (H - 250) / (s.rows.length + 1));
      let y = 176;
      ctx.fillStyle = T.ink; ctx.beginPath(); ctx.roundRect(x0, y, tw, rh, [12, 12, 0, 0]); ctx.fill();
      let x = x0;
      ctx.font = '800 21px ' + FONT; ctx.fillStyle = T.paper;
      s.head.forEach((h, i) => { ctx.fillText(h, x + 20, y + rh / 2 + 8); x += tw * widths[i]; });
      y += rh;
      s.rows.forEach((row, ri) => {
        ctx.fillStyle = ri % 2 ? T.warm : T.paper; ctx.fillRect(x0, y, tw, rh);
        let cx = x0;
        row.forEach((cell, i) => {
          ctx.fillStyle = i === 0 ? T.accent : T.ink; ctx.font = (i === 0 ? '700 ' : '400 ') + '21px ' + FONT;
          wrap(ctx, cell, cx + 20, y + rh / 2 + 7, tw * widths[i] - 32, 26);
          cx += tw * widths[i];
        });
        ctx.strokeStyle = T.rule; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x0, y + rh); ctx.lineTo(x0 + tw, y + rh); ctx.stroke();
        y += rh;
      });
      ctx.strokeStyle = T.rule; ctx.lineWidth = 1.5; ctx.strokeRect(x0, 176, tw, y - 176);
    },
    example(ctx, s) {
      ctx.fillStyle = T.accent; ctx.beginPath(); ctx.roundRect(64, 156, 92, 32, 8); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = '800 18px ' + FONT; ctx.fillText('例题', 84, 179);
      ctx.fillStyle = T.ink; ctx.font = '500 27px ' + FONT;
      let y = wrap(ctx, s.stem, 64, 232, W - 128, 40) + 18;
      ctx.strokeStyle = T.rule; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(64, y); ctx.lineTo(W - 64, y); ctx.stroke();
      y += 40;
      (s.steps || []).forEach((t, i) => {
        ctx.fillStyle = T.accent; ctx.font = '700 20px ' + MONO; ctx.fillText('0' + (i + 1), 72, y);
        ctx.fillStyle = T.ink; ctx.font = '400 24px ' + FONT;
        y = wrap(ctx, t, 122, y, 1000, 34) + 16;
      });
      if (s.answer) {
        const ay = Math.min(y + 6, H - 148);
        ctx.fillStyle = T.successSoft; ctx.beginPath(); ctx.roundRect(64, ay, 640, 62, 12); ctx.fill();
        ctx.strokeStyle = T.success; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = T.success; ctx.font = '800 26px ' + MONO;
        ctx.fillText('答案：' + s.answer, 88, ay + 40);
      }
    },
    media(ctx, s) {
      ctx.fillStyle = T.deep; ctx.beginPath(); ctx.roundRect(180, 176, W - 360, 380, 18); ctx.fill();
      ctx.fillStyle = 'color-mix(in oklch, ' + T.paper + ' 94%, transparent)'; ctx.beginPath(); ctx.arc(W / 2, 366, 54, 0, 7); ctx.fill();
      ctx.fillStyle = T.deep; ctx.beginPath(); ctx.moveTo(W / 2 - 18, 338); ctx.lineTo(W / 2 + 30, 366); ctx.lineTo(W / 2 - 18, 394); ctx.closePath(); ctx.fill();
      ctx.fillStyle = T.paper; ctx.font = '600 24px ' + FONT; ctx.textAlign = 'center';
      ctx.fillText(s.caption || '嵌入媒体', W / 2, 470); ctx.textAlign = 'left';
      ctx.fillStyle = T.warning; ctx.font = '600 20px ' + FONT;
      ctx.fillText('※ 静态 PDF 放映无法播放本页视频，请改用 Office 放映', 180, 600);
    },
    summary(ctx, s) {
      let y = 196;
      (s.items || []).forEach(t => {
        ctx.fillStyle = T.success; ctx.beginPath(); ctx.roundRect(66, y - 20, 22, 22, 6); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.beginPath();
        ctx.moveTo(71, y - 9); ctx.lineTo(76, y - 3); ctx.lineTo(84, y - 15); ctx.stroke();
        ctx.fillStyle = T.ink; ctx.font = '500 27px ' + FONT;
        y = wrap(ctx, t, 108, y, 1080, 38) + 24;
      });
      if (s.homework) {
        ctx.fillStyle = T.warningSoft; ctx.beginPath(); ctx.roundRect(64, H - 176, W - 128, 84, 14); ctx.fill();
        ctx.strokeStyle = T.warning; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = T.warning; ctx.font = '800 20px ' + FONT; ctx.fillText('课后作业', 90, H - 140);
        ctx.fillStyle = T.ink; ctx.font = '400 23px ' + FONT; ctx.fillText(s.homework, 200, H - 140);
      }
    },
    quote(ctx, s) {
      ctx.fillStyle = T.warm; ctx.beginPath(); ctx.roundRect(64, 168, W - 128, 330, 18); ctx.fill();
      ctx.fillStyle = T.accent; ctx.font = '900 120px ' + FONT; ctx.fillText('“', 92, 290);
      ctx.fillStyle = T.ink; ctx.font = '700 42px ' + FONT;
      wrap(ctx, s.quote, 180, 260, W - 320, 66);
      ctx.fillStyle = T.sub; ctx.font = '400 23px ' + FONT; ctx.textAlign = 'right';
      ctx.fillText(s.source || '', W - 110, 462); ctx.textAlign = 'left';
    },
    refraction(ctx) {
      const cx = 620, cy = 400;
      ctx.fillStyle = 'color-mix(in oklch, ' + T.chart[3] + ' 12%, ' + T.paper + ')'; ctx.fillRect(180, cy, 880, 210);
      ctx.strokeStyle = T.accent; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(180, cy); ctx.lineTo(1060, cy); ctx.stroke();
      ctx.setLineDash([9, 8]); ctx.strokeStyle = T.sub; ctx.beginPath(); ctx.moveTo(cx, cy - 220); ctx.lineTo(cx, cy + 200); ctx.stroke(); ctx.setLineDash([]);
      ctx.strokeStyle = T.warning; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(cx - 250, cy - 200); ctx.lineTo(cx, cy); ctx.stroke();
      ctx.strokeStyle = T.chart[1]; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + 150, cy + 195); ctx.stroke();
      ctx.strokeStyle = T.chart[4]; ctx.setLineDash([6, 6]); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + 250, cy + 200); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = T.ink; ctx.font = '600 22px ' + FONT;
      ctx.fillText('空气', 210, cy - 30); ctx.fillText('水', 210, cy + 46);
      ctx.fillStyle = T.warning; ctx.fillText('入射光线', cx - 300, cy - 210);
      ctx.fillStyle = T.chart[1]; ctx.fillText('折射光线', cx + 160, cy + 150);
      ctx.fillStyle = T.chart[4]; ctx.fillText('原方向（虚线）', cx + 260, cy + 190);
      ctx.fillStyle = T.sub; ctx.font = '500 20px ' + MONO;
      ctx.fillText('θ₁ = 45°', cx - 130, cy - 60); ctx.fillText('θ₂ = 32°', cx + 40, cy + 80);
      ctx.fillStyle = T.ink; ctx.font = '500 24px ' + FONT;
      ctx.fillText('入射角 > 折射角（空气 → 水）', 180, 190);
    },
  };

  function paint(canvas, deckId, page, cssW, cssH, ratio) {
    tokens();
    const d = deck(deckId), s = slide(deckId, page);
    const scale = Math.min(cssW / W, cssH / H);
    const w = Math.max(1, Math.round(W * scale)), h = Math.max(1, Math.round(H * scale));
    const dpr = Math.min(ratio || window.devicePixelRatio || 1, 2.5);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
    ctx.textBaseline = 'alphabetic';
    if (s.kind === 'cover') painters.cover(ctx, s, d);
    else { frame(ctx, s, d); (painters[s.kind] || painters.bullets)(ctx, s, d); }
    return { w, h };
  }

  function thumb(canvas, deckId, page, height) {
    const h = height || 52, w = Math.round(h * 16 / 9);
    paint(canvas, deckId, page, w, h, 1.6);
  }

  /* 拍照作答：手写答卷缩略图（纸面 + 笔迹 + 红笔分数，内容色恒为浅底） */
  function photo(canvas, student, seed, w) {
    tokens();
    const width = w || 300, height = Math.round(width * 0.72);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * dpr; canvas.height = height * dpr;
    canvas.style.width = '100%'; canvas.style.height = 'auto';
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const r = FG.rng(seed);
    ctx.fillStyle = T.paper; ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = T.rule; ctx.lineWidth = 1;
    for (let y = 34; y < height; y += 26) { ctx.beginPath(); ctx.moveTo(14, y); ctx.lineTo(width - 14, y); ctx.stroke(); }
    ctx.fillStyle = T.ink; ctx.font = '700 13px ' + FONT;
    ctx.fillText(student.name + '　' + '第 1 题', 16, 22);
    ctx.strokeStyle = T.pen; ctx.lineWidth = 1.9; ctx.lineCap = 'round';
    const lines = 3 + Math.floor(r() * 2);
    for (let l = 0; l < lines; l++) {
      const y = 52 + l * 26;
      let x = 20 + r() * 10;
      const end = width - 30 - r() * 90;
      ctx.beginPath();
      while (x < end) {
        const seg = 6 + r() * 12;
        ctx.moveTo(x, y - 4 - r() * 8);
        ctx.quadraticCurveTo(x + seg / 2, y - 14 + r() * 16, x + seg, y - 3 - r() * 6);
        x += seg + 2 + r() * 4;
      }
      ctx.stroke();
    }
    ctx.strokeStyle = T.score; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.arc(width - 42, height - 34, 17, 0, 7); ctx.stroke();
    ctx.fillStyle = T.score; ctx.font = '800 15px ' + FONT;
    ctx.fillText(String(60 + Math.floor(r() * 40)), width - 54, height - 28);
  }

  return { paint, thumb, photo, count, notes, slide, deck, W, H };
})();

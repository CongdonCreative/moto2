// Year in footer (safe if element missing)
(function(){ const y=document.getElementById('y'); if (y) y.textContent=new Date().getFullYear(); })();

/* =========================================================
   Moto2GP.com — Pixel Track (10-bike slipstream train)
   - Large track band, anchored between banner & footer
   - 10 riders, each mapped to a Moto2 team palette
   - Train logic: headway control + drafting + occasional pass
   - No dot trails; efficient drawing (no per-frame allocs)
   ========================================================= */
(function () {
  const canvas = document.getElementById('px-racer');
  if (!canvas) return;
  const ctx = canvas.getContext('2d', { alpha:true });
  ctx.imageSmoothingEnabled = false;

  const prefersReduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- Logical canvas sizing (CSS px / PX -> logical px) ----
  let PX = 4, W = 0, H = 0;

  // ---- Track geometry (large band) ----
  let TRACK_H = 72;     // desired; will be fit to space
  let groundY = 0;      // bottom of band (logical)
  let trackMidY = 0;

  // ---- UI spacing (CSS pixels) ----
  const GAP_TOP_PX    = 240; // panel -> track top
  const GAP_BOTTOM_PX = 240; // track bottom -> footer

  // ---- Teams (10) — base = fairing, accent = stripe/helmet, dark = tyre ----
  const MOTO2_TEAMS = [
    { name:'Fantic Racing',                 base:'#111111', accent:'#d60c0c', dark:'#070707' },
    { name:'CFMOTO Aspar',                  base:'#00b8e0', accent:'#ffffff', dark:'#0b0c10' },
    { name:'Elf Marc VDS (Boscoscuro)',     base:'#0f2c6a', accent:'#ffd200', dark:'#0b0c10' },
    { name:'Italtrans Racing',              base:'#005bbb', accent:'#ffffff', dark:'#0b0c10' },
    { name:'Liqui Moly Intact GP',          base:'#1a1a1a', accent:'#d01010', dark:'#000000' },
    { name:'SpeedUp/Boscoscuro (SpeedRS)',  base:'#ff2ca4', accent:'#162238', dark:'#0b0c10' },
    { name:'QJMotor / MSI',                 base:'#e10600', accent:'#ffffff', dark:'#0b0c10' },
    { name:'American Racing',               base:'#0b2b5a', accent:'#ffffff', dark:'#0b0c10' },
    { name:'RW Racing GP',                  base:'#1a34c9', accent:'#ffd200', dark:'#0b0c10' },
    { name:'Yamaha Master Camp/Pramac',     base:'#0032a0', accent:'#e0002b', dark:'#0b0c10' }
  ];

  // ---- Pack size & state ----
  const N = 10;
  const riders = new Array(N);
  for (let i=0;i<N;i++) riders[i] = {};
  const tmpIdx = new Array(N).fill(0);

  // ---- Utils ----
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function fillTeams(list, k){
    const out=[]; for(let i=0;i<k;i++) out.push(list[i % list.length]); return out;
  }

  // ---- Resize: fit logical canvas; anchor track between UI elements ----
  function resize(){
    const vw = Math.max(1, innerWidth);
    const vh = Math.max(1, innerHeight);
    PX = Math.max(3, Math.min(7, Math.floor(vw / 320)));
    W = Math.ceil(vw / PX);
    H = Math.ceil(vh / PX);
    canvas.width = W;
    canvas.height = H;
    canvas.style.width  = vw + 'px';
    canvas.style.height = vh + 'px';

    const desiredTrackH = Math.max(72, Math.round(H * 0.44)); // large band

    // Measure UI (CSS px) once per resize
    const panel  = document.querySelector('.panel');
    const footer = document.querySelector('.foot');
    const panelBottomPx = panel  ? panel.getBoundingClientRect().bottom : vh * 0.42;
    const footerTopPx   = footer ? footer.getBoundingClientRect().top    : vh * 0.96;

    const desiredTopPx    = panelBottomPx + GAP_TOP_PX;
    const desiredBottomPx = footerTopPx   - GAP_BOTTOM_PX;

    // Convert to logical px
    const topL    = Math.round(desiredTopPx / PX);
    const bottomL = Math.round(desiredBottomPx / PX);

    // Fit band inside window
    const available = bottomL - topL;
    TRACK_H  = Math.min(desiredTrackH, Math.max(48, available));
    groundY  = Math.min(H - 6, topL + TRACK_H);
    const trackTopL = Math.max(3, groundY - TRACK_H);
    trackMidY = (groundY + trackTopL) >> 1;

    initRiders();
  }

  // ---- Track ----
  function drawTrack(){
    ctx.fillStyle = '#141821';
    ctx.fillRect(0, groundY - TRACK_H, W, TRACK_H);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(0, groundY - TRACK_H, W, 1);
    ctx.fillStyle = 'rgba(0,0,0,0.2)';
    ctx.fillRect(0, groundY - 2, W, 2);
  }

  // ---- Riders ----
  function initRiders(){
    const chosen = fillTeams(MOTO2_TEAMS, N);
    const span = TRACK_H * 0.12; // tight vertical spread for "train"
    for (let i=0;i<N;i++){
      const pal = chosen[i];
      const r = riders[i];
      r.palette = pal;
      r.x     = - (i * 28 + (Math.random()*16));          // staggered single-file
      r.speed = 30 + (i % 3) * 1.5 + Math.random()*2;     // small variation
      r.base  = ((i & 1) ? 1 : -1) * (span * 0.5) + (Math.random()*2 - 1);
      r.phase = Math.random() * Math.PI * 2;
      r.amp   = 2 + Math.random() * 1.5;
      r.yMid  = trackMidY + r.base;
      r.boost = 0;    // time in draft
      r.intent= 0;    // pass side
      r.passT = 0;    // pass window timer
    }
  }

  // ---- Slipstream "train" logic ----
  const HEADWAY_MIN = 12;     // follow distance window
  const HEADWAY_MAX = 18;
  const SS_RANGE_Y  = 4;      // vertical alignment window
  const DRAG_LOSS   = 0.99;   // slight drag when not ideal
  const SS_GAIN     = 1.08;   // drafting
  const CATCHUP     = 1.12;   // when too far back
  const BRAKE       = 0.96;   // when too close
  const PASS_TIME   = 1.4;    // time needed in draft to pass
  const PASS_RATE   = 0.45;   // probability to initiate
  const PASS_KICK   = 1.15;   // burst speed
  const PASS_SHIFT  = 6;      // vertical offset
  const PASS_WINDOW = 0.9;    // burst duration (s)
  const ALIGN_GAIN  = 0.10;   // how quickly followers align vertically

  function updatePack(dt, t){
    for (let i=0;i<N;i++) tmpIdx[i] = i;
    tmpIdx.sort((a,b)=>riders[a].x - riders[b].x);

    for (let oi=0; oi<N; oi++){
      const i = tmpIdx[oi];
      const r = riders[i];

      // Baseline weave
      const weave = Math.sin(t*0.9 + r.phase) * r.amp;
      let targetY = trackMidY + r.base + weave;
      let vMul = DRAG_LOSS;

      const leader = (oi === N-1);
      if (!leader){
        const a = riders[tmpIdx[oi+1]];
        const dx = a.x - r.x;
        const dy = Math.abs(a.yMid - r.yMid);

        // Align toward the rider ahead (keeps a clean train)
        const alignY = a.yMid + (r.intent !== 0 ? r.intent * (PASS_SHIFT*0.4) : 0);
        targetY = targetY * (1 - ALIGN_GAIN) + alignY * ALIGN_GAIN;

        if (dx > HEADWAY_MAX) {
          vMul = CATCHUP; r.boost = Math.max(0, r.boost - dt*0.4);
        } else if (dx < HEADWAY_MIN) {
          vMul = BRAKE;   r.boost = Math.max(0, r.boost - dt*0.6);
        } else {
          if (dy < SS_RANGE_Y) {
            vMul = SS_GAIN;
            r.boost += dt;
            if (r.boost > PASS_TIME && r.passT <= 0 && r.intent === 0 && Math.random() < PASS_RATE){
              r.intent = (Math.random() < 0.5 ? -1 : 1);
              r.passT  = PASS_WINDOW;
            }
          } else {
            r.boost = Math.max(0, r.boost - dt*0.5);
          }
        }
      } else {
        r.boost = Math.max(0, r.boost - dt*0.5);
      }

      // Active pass burst
      if (r.passT > 0){
        vMul *= PASS_KICK;
        r.base += (r.intent * 0.6) * dt * 10;
        r.passT -= dt;
        if (r.passT <= 0){ r.intent = 0; r.boost = 0; }
      }

      // Advance
      r.x += (r.speed * vMul) * dt;

      // Clamp inside track band
      const halfSafe = (TRACK_H / 2) - 7;
      const yWanted = targetY;
      r.yMid = clamp(yWanted, trackMidY - halfSafe, trackMidY + halfSafe);

      // Loop
      if (r.x > W + 80){
        r.x     = -80 - Math.random()*120;
        r.speed = 30 + Math.random()*16;
        r.phase = Math.random()*Math.PI*2;
        r.amp   = 2 + Math.random()*1.5;
        r.boost = 0; r.intent = 0; r.passT = 0;
        r.base  = (Math.random()*2 - 1) * (TRACK_H * 0.08);
      }
    }
  }

  // ---- Draw bike + rider (pixel rectangles, S=3) ----
  function drawBike(x, yMid, pal, t){
    const S = 3;
    const d = (xx,yy,ww,hh,col)=>{ ctx.fillStyle=col; ctx.fillRect(xx|0, yy|0, ww|0, hh|0); };
    const y = (yMid - 6*S) | 0;

    // Tyres
    d(x + 0*S,  y + 10*S, 4*S, 2*S, pal.dark);
    d(x + 12*S, y + 10*S, 3*S, 2*S, pal.dark);

    // Fork / fender + disc
    d(x + 15*S, y +  9*S, 1*S, 3*S, 'rgba(0,0,0,0.55)');
    d(x + 11*S, y +  9*S, 4*S, 1*S, '#1c2230');
    d(x + 12*S, y + 10*S, 1*S, 1*S, '#b8bec8');
    d(x + 13*S, y + 10*S, 1*S, 1*S, '#8f98a3');

    // Exhaust
    d(x +  5*S, y + 11*S, 4*S, 1*S, '#1a1a1a');

    // Fairing/tank/tail
    d(x +  5*S, y +  5*S, 7*S, 2*S, pal.base);  // tank hump
    d(x +  3*S, y +  7*S,11*S, 2*S, pal.base);  // side fairing
    d(x + 14*S, y +  6*S, 2*S, 2*S, pal.base);  // nose
    d(x + 14*S, y +  5*S, 2*S, 1*S, '#e6f2ff'); // screen

    // Winglets (tiny)
    d(x + 13*S, y +  7*S, 1*S, 1*S, '#1a1f2b');
    d(x + 13*S, y +  8*S, 1*S, 1*S, '#1a1f2b');

    // Accent stripe
    d(x +  6*S, y +  7*S, 5*S, 1*S, pal.accent);

    // Tail + pivot
    d(x +  2*S, y +  7*S, 1*S, 1*S, pal.base);
    d(x +  4*S, y + 10*S, 1*S, 1*S, '#151515');

    // Rider (matching suit/helmet)
    const suit=pal.base, suitDark='#1a1f2b', helmet=pal.accent;
    d(x +  9*S, y +  4*S, 2*S, 1*S, suit);
    d(x + 11*S, y +  4*S, 1*S, 1*S, suit);
    d(x + 12*S, y +  5*S, 1*S, 1*S, pal.accent);
    d(x +  6*S, y +  6*S, 1*S, 1*S, suit);
    d(x +  7*S, y +  6*S, 1*S, 1*S, suit);
    d(x +  6*S, y +  7*S, 1*S, 1*S, suitDark);
    d(x +  7*S, y +  7*S, 1*S, 1*S, suitDark);
    d(x + 11*S, y +  3*S, 2*S, 2*S, helmet);
    d(x + 11*S, y +  4*S, 2*S, 1*S, '#0f1116');

    // Tail light blink
    if (((t*2)|0)%2===0) d(x + 1*S, y + 8*S, 1*S, 1*S, '#ff3030');
  }

  // ---- Animation ----
  let last = 0, rafId = 0;
  function frame(ts){
    const dt = Math.min(0.05, (ts - last)/1000 || 0.016);
    last = ts;
    const t = ts / 1000;

    ctx.clearRect(0,0,W,H);
    drawTrack();

    if (!prefersReduced) updatePack(dt, t);

    // Depth order: back (high y) first
    for (let i=0;i<N;i++) tmpIdx[i]=i;
    tmpIdx.sort((a,b)=>riders[a].yMid - riders[b].yMid);
    for (let k=0;k<N;k++){
      const r = riders[tmpIdx[k]];
      drawBike(r.x, r.yMid, r.palette, t);
    }

    if (!prefersReduced) rafId = requestAnimationFrame(frame);
  }

  addEventListener('resize', () => {
    cancelAnimationFrame(rafId);
    resize(); last=0; rafId=requestAnimationFrame(frame);
  });

  resize();
  if (prefersReduced) frame(performance.now()); else rafId=requestAnimationFrame(frame);
})();

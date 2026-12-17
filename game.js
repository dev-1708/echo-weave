(() => {
  'use strict';

  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');

  const hud = document.getElementById('hud');
  const scoreVal = document.getElementById('scoreVal');
  const comboVal = document.getElementById('comboVal');
  const livesVal = document.getElementById('livesVal');
  const overlay = document.getElementById('overlay');
  const startBtn = document.getElementById('startBtn');
  const dashBtn = document.getElementById('dashBtn');
  const bestScoreEl = document.getElementById('bestScore');
  const isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

  // --- Procedural Web Audio Engine (Zero external assets) ---
  class AudioEngine {
    constructor() {
      this.ctx = null;
    }

    init() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) this.ctx = new AudioCtx();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
    }

    playTone(freq, type, duration, gainVal = 0.15, slideTo = null) {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) {
        osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
      }
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration);
    }

    loopSnap(kills) {
      const base = 320 + Math.min(kills, 8) * 55;
      this.playTone(base, 'triangle', 0.25, 0.2, base * 1.5);
      if (kills > 0) {
        setTimeout(() => this.playTone(base * 1.5, 'sine', 0.3, 0.18, base * 2), 60);
      }
    }

    dash() {
      this.playTone(520, 'sine', 0.14, 0.12, 180);
    }

    trailBreak() {
      this.playTone(180, 'sawtooth', 0.15, 0.1, 70);
    }

    hit() {
      this.playTone(110, 'sawtooth', 0.35, 0.22, 40);
    }
  }

  const audio = new AudioEngine();

  // --- Geometry Helpers ---
  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function segmentsIntersect(p1, p2, p3, p4) {
    const ccw = (A, B, C) => (C.y - A.y) * (B.x - A.x) > (B.y - A.y) * (C.x - A.x);
    return ccw(p1, p3, p4) !== ccw(p2, p3, p4) && ccw(p1, p2, p3) !== ccw(p1, p2, p4);
  }

  function pointToSegmentDist(p, v, w) {
    const l2 = (v.x - w.x) ** 2 + (v.y - w.y) ** 2;
    if (l2 === 0) return dist(p, v);
    let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
    t = Math.max(0, Math.min(1, t));
    return dist(p, { x: v.x + t * (w.x - v.x), y: v.y + t * (w.y - v.y) });
  }

  function pointInPoly(pt, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      const intersect = ((yi > pt.y) !== (yj > pt.y)) &&
        (pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function polygonArea(poly) {
    let area = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      area += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y);
    }
    return Math.abs(area / 2);
  }

  // --- Game State ---
  let width = 0;
  let height = 0;
  let dpr = 1;
  let running = false;
  let lastTime = 0;

  let score = 0;
  let combo = 1;
  let comboTimer = 0;
  let lives = 3;
  let waveTime = 0;
  let spawnTimer = 0;
  let shake = 0;
  let bestScore = Number(localStorage.getItem('echo_weave_best') || 0);
  bestScoreEl.textContent = bestScore;

  const keys = {};
  const mouse = { x: 0, y: 0, active: false };

  const player = {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    radius: 10,
    speed: 380,
    dashTime: 0,
    dashCooldown: 0,
    invuln: 0,
    trail: []
  };

  let enemies = [];
  let particles = [];
  let flashes = [];
  let popups = [];

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize);
  resize();

  // --- Input ---
  window.addEventListener('keydown', (e) => {
    keys[e.code] = true;
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
      e.preventDefault();
    }
    if (e.code === 'Space' && running) {
      triggerDash();
    }
  });
  window.addEventListener('keyup', (e) => {
    keys[e.code] = false;
  });
  window.addEventListener('mousemove', (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    mouse.active = true;
  });
  window.addEventListener('mousedown', () => {
    if (running) triggerDash();
  });

  // Touch controls: drag to move, two-finger tap or DASH button to dash
  canvas.addEventListener('touchstart', (e) => {
    if (!running) return;
    e.preventDefault();
    audio.init();
    if (e.touches.length >= 2) {
      triggerDash();
      return;
    }
    const t = e.touches[0];
    mouse.x = t.clientX;
    mouse.y = t.clientY;
    mouse.active = true;
  }, { passive: false });

  canvas.addEventListener('touchmove', (e) => {
    if (!running) return;
    e.preventDefault();
    const t = e.touches[0];
    mouse.x = t.clientX;
    mouse.y = t.clientY;
    mouse.active = true;
  }, { passive: false });

  dashBtn.addEventListener('touchstart', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (running) triggerDash();
  }, { passive: false });

  dashBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (running) triggerDash();
  });

  function triggerDash() {
    if (player.dashCooldown <= 0 && player.dashTime <= 0) {
      player.dashTime = 0.22;
      player.dashCooldown = 1.1;
      player.invuln = Math.max(player.invuln, 0.26);
      audio.dash();
      spawnParticles(player.x, player.y, '#38bdf8', 14, 220);
    }
  }

  function spawnParticles(x, y, color, count, speed = 180) {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.3 + Math.random() * 0.7) * speed;
      particles.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.4 + Math.random() * 0.35,
        maxLife: 0.75,
        size: 2 + Math.random() * 3,
        color
      });
    }
  }

  function addPopup(x, y, text, color = '#38bdf8') {
    popups.push({ x, y, text, color, life: 0.9, maxLife: 0.9 });
  }

  function spawnEnemy() {
    const edge = Math.floor(Math.random() * 4);
    let x = 0, y = 0;
    const pad = 30;
    if (edge === 0) { x = Math.random() * width; y = -pad; }
    else if (edge === 1) { x = width + pad; y = Math.random() * height; }
    else if (edge === 2) { x = Math.random() * width; y = height + pad; }
    else { x = -pad; y = Math.random() * height; }

    const difficulty = 1 + waveTime * 0.025;
    const isWeaver = Math.random() < 0.32;
    enemies.push({
      x, y,
      radius: isWeaver ? 11 : 13,
      speed: (isWeaver ? 145 : 105) * Math.min(difficulty, 2.2),
      type: isWeaver ? 'weaver' : 'chaser',
      phase: Math.random() * Math.PI * 2,
      color: isWeaver ? '#a855f7' : '#f43f5e'
    });
  }

  function startGame() {
    audio.init();
    score = 0;
    combo = 1;
    comboTimer = 0;
    lives = 3;
    waveTime = 0;
    spawnTimer = 0.5;
    shake = 0;

    player.x = width / 2;
    player.y = height / 2;
    player.vx = 0;
    player.vy = 0;
    player.dashTime = 0;
    player.dashCooldown = 0;
    player.invuln = 1.0;
    player.trail = [{ x: player.x, y: player.y }];

    enemies = [];
    particles = [];
    flashes = [];
    popups = [];

    for (let i = 0; i < 4; i++) spawnEnemy();

    running = true;
    overlay.classList.add('hidden');
    hud.classList.remove('hidden');
    if (isTouchDevice) dashBtn.classList.remove('hidden');
    updateHUD();
  }

  function gameOver() {
    running = false;
    if (score > bestScore) {
      bestScore = score;
      localStorage.setItem('echo_weave_best', String(bestScore));
    }
    bestScoreEl.textContent = bestScore;
    overlay.querySelector('.title').textContent = 'WEAVE SEVERED';
    overlay.querySelector('.subtitle').textContent = `FINAL SCORE: ${score}`;
    startBtn.textContent = 'RE-INITIATE';
    overlay.classList.remove('hidden');
    hud.classList.add('hidden');
    dashBtn.classList.add('hidden');
  }

  function updateHUD() {
    scoreVal.textContent = score;
    comboVal.textContent = `x${combo}`;
    livesVal.textContent = lives;
  }

  startBtn.addEventListener('click', startGame);

  // --- Main Update ---
  function update(dt) {
    if (!running) return;

    waveTime += dt;
    if (shake > 0) shake = Math.max(0, shake - dt * 28);
    if (player.dashTime > 0) player.dashTime -= dt;
    if (player.dashCooldown > 0) player.dashCooldown -= dt;
    if (player.invuln > 0) player.invuln -= dt;

    if (comboTimer > 0) {
      comboTimer -= dt;
      if (comboTimer <= 0) {
        combo = 1;
        updateHUD();
      }
    }

    // Player movement: keyboard overrides mouse if pressed
    let dx = 0, dy = 0;
    if (keys['KeyW'] || keys['ArrowUp']) dy -= 1;
    if (keys['KeyS'] || keys['ArrowDown']) dy += 1;
    if (keys['KeyA'] || keys['ArrowLeft']) dx -= 1;
    if (keys['KeyD'] || keys['ArrowRight']) dx += 1;

    const spd = player.speed * (player.dashTime > 0 ? 2.15 : 1);

    if (dx !== 0 || dy !== 0) {
      const len = Math.hypot(dx, dy);
      player.vx = (dx / len) * spd;
      player.vy = (dy / len) * spd;
      mouse.active = false;
    } else if (mouse.active) {
      const mdx = mouse.x - player.x;
      const mdy = mouse.y - player.y;
      const mdist = Math.hypot(mdx, mdy);
      if (mdist > 4) {
        const step = Math.min(spd, mdist * 10);
        player.vx = (mdx / mdist) * step;
        player.vy = (mdy / mdist) * step;
      } else {
        player.vx = 0;
        player.vy = 0;
      }
    } else {
      const damp = Math.pow(0.85, dt * 60);
      player.vx *= damp;
      player.vy *= damp;
    }

    player.x = Math.max(player.radius, Math.min(width - player.radius, player.x + player.vx * dt));
    player.y = Math.max(player.radius, Math.min(height - player.radius, player.y + player.vy * dt));

    // Record trail
    const trail = player.trail;
    const lastPt = trail[trail.length - 1];
    if (!lastPt || dist(player, lastPt) >= 12) {
      trail.push({ x: player.x, y: player.y });
      if (trail.length > 130) trail.shift();

      // Check loop closure
      if (trail.length >= 6) {
        const a = trail[trail.length - 2];
        const b = trail[trail.length - 1];
        for (let i = 0; i < trail.length - 4; i++) {
          if (segmentsIntersect(a, b, trail[i], trail[i + 1])) {
            const poly = trail.slice(i + 1);
            handleLoopClosed(poly);
            player.trail = [{ x: player.x, y: player.y }];
            break;
          }
        }
      }
    }

    // Spawn enemies
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnEnemy();
      spawnTimer = Math.max(0.38, 1.45 - waveTime * 0.015);
    }

    // Update enemies
    for (let i = enemies.length - 1; i >= 0; i--) {
      const e = enemies[i];
      const ang = Math.atan2(player.y - e.y, player.x - e.x);
      let moveAng = ang;
      if (e.type === 'weaver') {
        e.phase += dt * 4.5;
        moveAng += Math.sin(e.phase) * 0.75;
      }
      e.x += Math.cos(moveAng) * e.speed * dt;
      e.y += Math.sin(moveAng) * e.speed * dt;

      // Check collision with player core
      if (dist(e, player) < e.radius + player.radius) {
        if (player.invuln <= 0) {
          lives -= 1;
          player.invuln = 1.4;
          shake = 14;
          combo = 1;
          audio.hit();
          spawnParticles(player.x, player.y, '#f43f5e', 24, 260);
          enemies.splice(i, 1);
          updateHUD();
          if (lives <= 0) {
            gameOver();
            return;
          }
          continue;
        }
      }

      // Check if enemy snaps open trail
      if (player.dashTime <= 0 && player.trail.length > 2) {
        let snapped = false;
        for (let t = 0; t < player.trail.length - 2; t++) {
          if (pointToSegmentDist(e, player.trail[t], player.trail[t + 1]) < e.radius + 3) {
            snapped = true;
            break;
          }
        }
        if (snapped) {
          audio.trailBreak();
          spawnParticles(e.x, e.y, '#fbbf24', 10, 140);
          player.trail = [{ x: player.x, y: player.y }];
        }
      }
    }

    // Update particles
    const pDamp = Math.pow(0.94, dt * 60);
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= pDamp;
      p.vy *= pDamp;
      p.life -= dt;
      if (p.life <= 0) particles.splice(i, 1);
    }

    // Update flashes
    for (let i = flashes.length - 1; i >= 0; i--) {
      flashes[i].life -= dt;
      if (flashes[i].life <= 0) flashes.splice(i, 1);
    }

    // Update popups
    for (let i = popups.length - 1; i >= 0; i--) {
      popups[i].y -= 32 * dt;
      popups[i].life -= dt;
      if (popups[i].life <= 0) popups.splice(i, 1);
    }
  }

  function handleLoopClosed(poly) {
    const area = polygonArea(poly);
    let kills = 0;
    for (let i = enemies.length - 1; i >= 0; i--) {
      if (pointInPoly(enemies[i], poly)) {
        const e = enemies[i];
        spawnParticles(e.x, e.y, e.color, 18, 240);
        enemies.splice(i, 1);
        kills++;
      }
    }

    audio.loopSnap(kills);
    flashes.push({ poly, life: 0.45, maxLife: 0.45, kills });

    if (kills > 0) {
      combo = Math.min(12, combo + kills);
      comboTimer = 4.0;
      const pts = Math.round((kills * 100 + area * 0.015) * combo);
      score += pts;
      shake = Math.min(12, 4 + kills * 2);
      const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length;
      const cy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
      addPopup(cx, cy, `+${pts} (${kills}x)`, '#facc15');
    } else if (area > 1200) {
      const pts = Math.round(area * 0.005);
      score += pts;
    }
    updateHUD();
  }

  // --- Render ---
  function draw() {
    ctx.save();
    ctx.fillStyle = '#06080f';
    ctx.fillRect(0, 0, width, height);

    if (shake > 0) {
      ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    }

    // Subtle background grid
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.04)';
    ctx.lineWidth = 1;
    const gridSize = 48;
    ctx.beginPath();
    for (let x = 0; x < width; x += gridSize) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = 0; y < height; y += gridSize) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();

    // Closed loop flashes
    for (const f of flashes) {
      const alpha = f.life / f.maxLife;
      ctx.beginPath();
      f.poly.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.fillStyle = f.kills > 0
        ? `rgba(56, 189, 248, ${alpha * 0.35})`
        : `rgba(148, 163, 184, ${alpha * 0.15})`;
      ctx.fill();
      ctx.strokeStyle = f.kills > 0
        ? `rgba(250, 204, 21, ${alpha})`
        : `rgba(56, 189, 248, ${alpha * 0.6})`;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // Player trail
    if (player.trail.length > 1) {
      ctx.beginPath();
      player.trail.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.strokeStyle = player.dashTime > 0 ? '#facc15' : '#38bdf8';
      ctx.lineWidth = player.dashTime > 0 ? 4 : 2.5;
      ctx.shadowColor = '#38bdf8';
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    // Enemies
    for (const e of enemies) {
      ctx.save();
      ctx.translate(e.x, e.y);
      ctx.rotate(Math.atan2(player.y - e.y, player.x - e.x));
      ctx.fillStyle = e.color;
      ctx.shadowColor = e.color;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      if (e.type === 'weaver') {
        ctx.moveTo(e.radius, 0);
        ctx.lineTo(-e.radius, -e.radius * 0.8);
        ctx.lineTo(-e.radius * 0.5, 0);
        ctx.lineTo(-e.radius, e.radius * 0.8);
      } else {
        ctx.moveTo(e.radius, 0);
        ctx.lineTo(0, -e.radius);
        ctx.lineTo(-e.radius, 0);
        ctx.lineTo(0, e.radius);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Player Core
    if (running) {
      ctx.save();
      ctx.translate(player.x, player.y);
      const blink = player.invuln > 0 && Math.floor(player.invuln * 20) % 2 === 0;
      if (!blink) {
        ctx.beginPath();
        ctx.arc(0, 0, player.radius, 0, Math.PI * 2);
        ctx.fillStyle = player.dashTime > 0 ? '#facc15' : '#e0f2fe';
        ctx.shadowColor = '#38bdf8';
        ctx.shadowBlur = 16;
        ctx.fill();
      }
      // Dash cooldown ring
      if (player.dashCooldown > 0) {
        const pct = 1 - player.dashCooldown / 1.1;
        ctx.beginPath();
        ctx.arc(0, 0, player.radius + 6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Particles
    for (const p of particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Score popups
    ctx.font = 'bold 16px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    for (const pop of popups) {
      ctx.globalAlpha = Math.max(0, pop.life / pop.maxLife);
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, pop.x, pop.y);
    }
    ctx.globalAlpha = 1;

    ctx.restore();
  }

  function loop(timestamp) {
    const dt = Math.min(0.05, (timestamp - lastTime) / 1000 || 0);
    lastTime = timestamp;
    update(dt);
    draw();
    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
})();

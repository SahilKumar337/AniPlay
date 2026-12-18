(() => {
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function parseHexRgb(hex, fb) {
    if (!hex) return fb;
    const h = hex.replace('#', '').trim();
    if (h.length === 6) {
      return [
        parseInt(h.slice(0, 2), 16) / 255,
        parseInt(h.slice(2, 4), 16) / 255,
        parseInt(h.slice(4, 6), 16) / 255,
      ];
    }
    return fb;
  }

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  // ------------------------------------------------------------------
  // 1. Hero Interactive Aurora Light Curtain (Originkit LightCurtain)
  // ------------------------------------------------------------------
  function initHeroCurtain() {
    const canvas = document.getElementById('hero-curtain');
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, depth: false });
    if (!gl) return;

    const VERT_SRC = `
      attribute vec2 a_pos;
      void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
    `;

    const FRAG_SRC = `
      #ifdef GL_FRAGMENT_PRECISION_HIGH
      precision highp float;
      #else
      precision mediump float;
      #endif

      const int TRAIL = 8;
      const int PULSES = 3;

      uniform vec2  uRes;
      uniform float uTime;
      uniform vec2  uMouse;
      uniform float uHover;
      uniform float uReach;
      uniform float uSway;
      uniform float uRush;
      uniform vec3  uTrail[TRAIL];
      uniform vec3  uPulse[PULSES];
      uniform vec3  uBg;
      uniform vec3  uBase;
      uniform vec3  uAccent;
      uniform vec3  uHigh;
      uniform float uDensity;
      uniform float uWidth;
      uniform float uSpread;
      uniform float uStriation;

      float sat(float x) { return clamp(x, 0.0, 1.0); }

      float h21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 34.56);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = h21(i), b = h21(i + vec2(1.0, 0.0));
        float c = h21(i + vec2(0.0, 1.0)), d = h21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float fbm5(vec2 p) {
        float s = 0.0, a = 0.5;
        for (int i = 0; i < 5; i++) {
          s += a * vnoise(p);
          p = p * 2.03 + vec2(1.7, 9.2);
          a *= 0.5;
        }
        return s;
      }

      void main() {
        vec2 uv = gl_FragCoord.xy / uRes;
        float t = uTime;

        float rx = max(uReach, 0.02);
        float rx2 = rx * rx;

        float lift = 0.0, blob = 0.0, cenY = 0.0, cenW = 0.0;
        for (int i = 0; i < TRAIL; i++) {
          vec3 s = uTrail[i];
          float dx = uv.x - s.x;
          float dy = uv.y - s.y;
          float gx = s.z * exp(-(dx * dx) / rx2);
          lift += gx;
          blob += gx * exp(-(dy * dy) / (rx2 * 2.6));
          cenY += gx * s.y;
          cenW += gx;
        }
        float trailY = cenY / max(cenW, 1e-4);

        float ring = 0.0;
        for (int i = 0; i < PULSES; i++) {
          vec3 p = uPulse[i];
          float d = abs(uv.x - p.x) - p.y;
          ring += p.z * exp(-(d * d) / 0.0012);
        }

        lift = (min(lift, 2.0) + ring * 0.9) * uHover;
        blob = min(blob, 1.5) * uHover;

        float nearP = exp(-pow(uv.x - uMouse.x, 2.0) / (rx2 * 4.0));
        float xw = uv.x - uSway * 0.09 * (0.25 + 0.75 * nearP) * uHover;

        float n1 = fbm5(vec2(xw * 6.5 * uDensity, t * 0.045));
        float n2 = fbm5(vec2(xw * 24.0 * uDensity + 3.1, t * 0.075));
        float n3 = vnoise(vec2(xw * 210.0 * uDensity, t * 0.04));
        float n4 = vnoise(vec2(xw * 70.0 * uDensity, 4.0 + t * 0.03));

        float band = pow(sat(n1 * 1.30 + n2 * 0.80 - 0.58 + lift * 0.34), 1.95);
        band *= 0.62 + 0.70 * n4;

        float yc = 0.52 + 0.20 * uSpread * (fbm5(vec2(xw * 3.1 * uDensity, 11.0)) - 0.5) * 2.0;
        yc = mix(yc, trailY, sat(cenW * 1.1) * uHover * 0.45);

        float wdt = uWidth * (0.24 + 0.28 * n2 + 0.10 * n1) * (1.0 + 0.5 * uRush * sat(lift));
        float prof = exp(-pow(abs(uv.y - yc) / max(wdt, 0.02), 1.75));
        float inten = band * prof * (1.0 - uStriation * 0.5 + uStriation * n3);

        // Bias illumination toward right hero phones & soft lower glow
        float sideBias = 0.68 + 0.46 * smoothstep(0.15, 0.85, uv.x);
        inten *= sideBias;

        float blend = sat(n1 * 1.30 - n2 * 0.55 + 0.28);
        vec3 c = mix(uBase, uAccent, blend);
        float amber = sat((n2 - 0.72) * 5.2) * sat(n1 * 1.6 - 0.35);
        c = mix(c, uHigh, amber * 0.75);

        vec3 col = uBg;
        col += c * pow(inten, 0.88) * 1.18;
        col += vec3(0.97, 0.93, 1.0) * pow(inten, 4.5) * 0.45;
        col += c * 0.26 * pow(sat(prof * band * 3.0), 0.70) * sideBias;
        col += mix(uAccent, uHigh, sat(uRush)) * blob * (0.22 + 0.16 * uRush);
        col += mix(uAccent, uHigh, 0.35) * ring * prof * 0.75 * uHover;
        col += vec3(1.0, 0.95, 0.92) * pow(ring, 3.0) * prof * 0.35 * uHover;

        // Subtle left-side scrim for crisp readable hero typography contrast
        float textScrim = mix(0.62, 1.0, smoothstep(0.05, 0.56, uv.x));
        col = mix(uBg, col, textScrim);

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `;

    const prog = createProgram(gl, VERT_SRC, FRAG_SRC);
    if (!prog) return;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const locs = {};
    const u = (n) => (n in locs ? locs[n] : (locs[n] = gl.getUniformLocation(prog, n)));

    const TRAIL = 8;
    const HIST = TRAIL - 1;
    const TRAIL_LIFE = 0.62;
    const TRAIL_STEP = 0.022;
    const PULSES = 3;
    const PULSE_LIFE = 1.15;
    const PULSE_SPEED = 1.05;
    const SWAY_W = 9.5;
    const SWAY_Z = 0.3;

    const hx = new Float32Array(HIST);
    const hy = new Float32Array(HIST);
    const hAge = new Float32Array(HIST).fill(TRAIL_LIFE * 2);
    let head = 0;
    let lastEmitX = 0.5;
    let lastEmitY = 0.5;
    const trailData = new Float32Array(TRAIL * 3);

    const pulseX = new Float32Array(PULSES);
    const pulseAge = new Float32Array(PULSES).fill(PULSE_LIFE * 2);
    let pulseHead = 0;
    const pulseData = new Float32Array(PULSES * 3);

    const ptr = { x: 0.72, y: 0.45, tx: 0.72, ty: 0.45, on: 0, onTarget: 0 };
    const sway = { p: 0.72, v: 0 };
    let rush = 0;
    let prevX = 0.72;
    let prevY = 0.45;
    let clock = 6.0;
    let last = performance.now();
    let inView = true;

    const bg = parseHexRgb('#05030b', [0.02, 0.012, 0.043]);
    const base = parseHexRgb('#7c3aed', [0.486, 0.227, 0.929]);
    const accent = parseHexRgb('#d946ef', [0.851, 0.275, 0.937]);
    const high = parseHexRgb('#fbbf24', [0.984, 0.749, 0.141]);

    const heroEl = document.getElementById('top');
    if (heroEl && 'IntersectionObserver' in window) {
      new IntersectionObserver(([e]) => { inView = e.isIntersecting; }, { threshold: 0.01 }).observe(heroEl);
    }

    const track = (e) => {
      if (!heroEl) return;
      const rect = heroEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      ptr.tx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      ptr.ty = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
      if (ptr.on < 0.02) {
        ptr.x = ptr.tx;
        ptr.y = ptr.ty;
        sway.p = ptr.tx;
        sway.v = 0;
        prevX = ptr.tx;
        prevY = ptr.ty;
        lastEmitX = ptr.tx;
        lastEmitY = 1 - ptr.ty;
        hAge.fill(TRAIL_LIFE * 2);
      }
      ptr.onTarget = 1;
    };

    const onDown = (e) => {
      track(e);
      pulseHead = (pulseHead + 1) % PULSES;
      pulseX[pulseHead] = ptr.tx;
      pulseAge[pulseHead] = 0;
    };

    if (heroEl && !reducedMotion) {
      heroEl.addEventListener('pointermove', track);
      heroEl.addEventListener('pointerenter', track);
      heroEl.addEventListener('pointerdown', onDown);
      heroEl.addEventListener('pointerleave', () => { ptr.onTarget = 0; });
    }

    function drawFrame(now) {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;

      if (!reducedMotion) {
        clock = (clock + dt * 0.72) % 3600;
        const kOn = 1 - Math.exp(-6 * dt);
        ptr.on += (ptr.onTarget - ptr.on) * kOn;
        const kHead = 1 - Math.exp(-22 * dt);
        ptr.x += (ptr.tx - ptr.x) * kHead;
        ptr.y += (ptr.ty - ptr.y) * kHead;

        const inst = Math.hypot(ptr.tx - prevX, ptr.ty - prevY) / dt;
        prevX = ptr.tx;
        prevY = ptr.ty;
        const rushTarget = Math.min(1, inst / 2.0) * ptr.on;
        rush += (rushTarget - rush) * (1 - Math.exp(-(rushTarget > rush ? 14 : 3.2) * dt));

        sway.v += (-2 * SWAY_Z * SWAY_W * sway.v - SWAY_W * SWAY_W * (sway.p - ptr.x)) * dt;
        sway.p += sway.v * dt;

        const my = 1 - ptr.y;
        if (ptr.on > 0.02 && Math.hypot(ptr.x - lastEmitX, my - lastEmitY) > TRAIL_STEP) {
          head = (head + 1) % HIST;
          hx[head] = ptr.x;
          hy[head] = my;
          hAge[head] = 0;
          lastEmitX = ptr.x;
          lastEmitY = my;
        }
        trailData[0] = ptr.x;
        trailData[1] = my;
        trailData[2] = ptr.on;
        for (let i = 0; i < HIST; i++) {
          const idx = (head - i + HIST * 2) % HIST;
          hAge[idx] += dt;
          const a = hAge[idx];
          const w = a >= TRAIL_LIFE ? 0 : Math.pow(1 - a / TRAIL_LIFE, 1.6) * ptr.on * 0.8;
          trailData[(i + 1) * 3] = hx[idx];
          trailData[(i + 1) * 3 + 1] = hy[idx];
          trailData[(i + 1) * 3 + 2] = w;
        }
        for (let i = 0; i < PULSES; i++) {
          pulseAge[i] += dt;
          const a = pulseAge[i];
          const w = a >= PULSE_LIFE ? 0 : Math.pow(1 - a / PULSE_LIFE, 2.0);
          pulseData[i * 3] = pulseX[i];
          pulseData[i * 3 + 1] = a * PULSE_SPEED;
          pulseData[i * 3 + 2] = w;
        }
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const cw = canvas.clientWidth || window.innerWidth;
      const ch = canvas.clientHeight || window.innerHeight;
      const bw = Math.max(1, Math.round(cw * dpr));
      const bh = Math.max(1, Math.round(ch * dpr));
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      gl.viewport(0, 0, bw, bh);

      const lag = Math.max(-1, Math.min(1, (ptr.x - sway.p) * 3.0));
      gl.uniform2f(u('uRes'), bw, bh);
      gl.uniform1f(u('uTime'), clock);
      gl.uniform2f(u('uMouse'), ptr.x, 1 - ptr.y);
      gl.uniform1f(u('uHover'), Math.min(1, ptr.on));
      gl.uniform1f(u('uReach'), 0.08);
      gl.uniform1f(u('uSway'), lag);
      gl.uniform1f(u('uRush'), rush);
      gl.uniform3fv(u('uTrail[0]'), trailData);
      gl.uniform3fv(u('uPulse[0]'), pulseData);
      gl.uniform3f(u('uBg'), bg[0], bg[1], bg[2]);
      gl.uniform3f(u('uBase'), base[0], base[1], base[2]);
      gl.uniform3f(u('uAccent'), accent[0], accent[1], accent[2]);
      gl.uniform3f(u('uHigh'), high[0], high[1], high[2]);
      gl.uniform1f(u('uDensity'), 2.1);
      gl.uniform1f(u('uWidth'), 0.42);
      gl.uniform1f(u('uSpread'), 0.35);
      gl.uniform1f(u('uStriation'), 0.85);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    drawFrame(performance.now());
    if (!reducedMotion) {
      let raf = 0;
      const loop = (now) => {
        if (inView && !document.hidden) drawFrame(now);
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
      window.addEventListener('beforeunload', () => cancelAnimationFrame(raf));
    }
  }

  // ------------------------------------------------------------------
  // 2. Cosmic Nebula Glow Behind Screens Stage (Originkit CosmicBG)
  // ------------------------------------------------------------------
  function initCosmicStage() {
    const canvas = document.getElementById('cosmic-stage');
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { antialias: true, alpha: true, depth: false, premultipliedAlpha: true });
    if (!gl) return;

    const VERT = `attribute vec4 a_pos; void main() { gl_Position = a_pos; }`;
    const FRAG = `
      precision highp float;
      uniform float u_time;
      uniform vec2 u_res;
      uniform vec3 u_core;
      uniform vec3 u_mid;
      uniform vec3 u_accent;
      uniform vec3 u_outer;

      mat2 rot(float a) { float s = sin(a), c = cos(a); return mat2(c, -s, s, c); }
      float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float noise(vec2 p) {
        vec2 i = floor(p); vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 5; i++) { v += a * noise(p); p *= rot(0.5); p *= 2.1; a *= 0.5; }
        return v;
      }
      void main() {
        vec2 p = (gl_FragCoord.xy - 0.5 * u_res.xy) / min(u_res.y, u_res.x);
        float t = u_time * 0.09;
        p *= rot(u_time * 0.03);
        float dist = length(p);
        float distortedDist = dist + fbm(p * 2.6 + t * 0.4) * 0.25 * smoothstep(0.55, 0.0, dist);
        vec2 nebP = p * 3.4;
        vec2 q = vec2(fbm(nebP + vec2(cos(t), sin(t))), fbm(nebP + 1.2));
        vec2 r = vec2(fbm(nebP + 3.6 * q + t), fbm(nebP + 3.6 * q + 2.8));
        float f = fbm(nebP + 3.6 * r);
        float coreMask = smoothstep(0.85, 0.0, distortedDist) * (0.5 + 0.5 * smoothstep(0.1, 0.9, f));
        vec3 colCore = u_core * (coreMask * 1.45 + exp(-3.2 * distortedDist) * 1.1);
        float ring = smoothstep(0.05, 0.35, dist) * smoothstep(0.95, 0.25, dist);
        vec3 colMix = mix(u_mid, u_accent, smoothstep(0.2, 0.65, f));
        colMix = mix(colMix, u_outer, smoothstep(0.45, 0.95, f));
        vec3 finalCol = (colCore + colMix * ring * pow(f, 1.25) * 1.65) * 0.72;
        float lum = max(finalCol.r, max(finalCol.g, finalCol.b));
        gl_FragColor = vec4(finalCol, clamp(lum, 0.0, 0.9));
      }
    `;

    const prog = createProgram(gl, VERT, FRAG);
    if (!prog) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, 1, 1, 1, -1, -1, 1, -1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const uTime = gl.getUniformLocation(prog, 'u_time');
    const uRes = gl.getUniformLocation(prog, 'u_res');
    gl.uniform3fv(gl.getUniformLocation(prog, 'u_core'), parseHexRgb('#7c3aed', [0.486, 0.227, 0.929]));
    gl.uniform3fv(gl.getUniformLocation(prog, 'u_mid'), parseHexRgb('#3b82f6', [0.23, 0.51, 0.96]));
    gl.uniform3fv(gl.getUniformLocation(prog, 'u_accent'), parseHexRgb('#c026d3', [0.75, 0.15, 0.83]));
    gl.uniform3fv(gl.getUniformLocation(prog, 'u_outer'), parseHexRgb('#f8fafc', [0.97, 0.98, 0.99]));

    let visible = false;
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([e]) => { visible = e.isIntersecting; }, { threshold: 0.01 }).observe(canvas);
    }

    const start = performance.now();
    function render(tSec) {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(uTime, tSec);
      gl.uniform2f(uRes, w, h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    render(6.0);
    if (!reducedMotion) {
      let raf = 0;
      const tick = (now) => {
        if (visible && !document.hidden) render(6.0 + (now - start) * 0.0012);
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }
  }

  initHeroCurtain();
  initCosmicStage();
})();

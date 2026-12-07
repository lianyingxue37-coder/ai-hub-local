/**
 * Liquid Glass 零依赖光学与交互引擎 (WebGL2 真折射 + 空闲停帧 + 液态透镜 Tabs + 优雅降级)
 *
 * 性能保障：
 * 1. DPR 智能封顶 1.5，高分屏极省显存并稳跑高帧率
 * 2. 空闲自动停帧 (Zero Idle GPU)：滚动/指针/动画停止 1.2 秒后完全挂起 rAF 循环，静止时 0% GPU
 * 3. 页面切后台 (visibilitychange) 立即停帧
 * 4. 不支持 WebGL2、开启 prefers-reduced-motion 或处于 lite 轻量档时自动零开销休眠 WebGL2
 */
(function (global) {
  'use strict';

  const VERT_SRC = `#version 300 es
  in vec2 a_pos;
  out vec2 v_uv;
  void main() {
    v_uv = a_pos * 0.5 + 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }`;

  // 片元着色器：绘制柔和环境流体光场，并在最多 6 个 [data-lg-lens] 玻璃浮岛区域执行物理边缘折射 + 微色散 + 菲涅尔内高光
  const FRAG_SRC = `#version 300 es
  precision highp float;
  in vec2 v_uv;
  out vec4 outColor;

  uniform vec2 u_res;
  uniform float u_time;
  uniform float u_light;
  uniform vec2 u_ptr;
  uniform int u_lensCount;
  uniform vec4 u_lenses[6]; // x, y (top-left px), w, h (px)

  // 计算圆角矩形 SDF
  float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  // 基础环境光场（Apple 风格极克制深空/霜白柔和色散云）
  vec3 sampleBackdrop(vec2 uv) {
    vec2 p = uv - 0.5;
    p.x *= u_res.x / max(u_res.y, 1.0);

    float t = u_time * 0.22;
    vec2 c1 = vec2(sin(t * 0.8) * 0.35, cos(t * 0.6) * 0.25);
    vec2 c2 = vec2(cos(t * 0.5) * -0.38, sin(t * 0.7) * 0.28);
    vec2 c3 = (u_ptr - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0) * 0.65;

    float g1 = exp(-dot(p - c1, p - c1) * 3.4);
    float g2 = exp(-dot(p - c2, p - c2) * 3.8);
    float g3 = exp(-dot(p - c3, p - c3) * 5.2);

    if (u_light > 0.5) {
      vec3 base = vec3(0.961, 0.961, 0.970);
      base += vec3(0.035, 0.055, 0.110) * g1 * 0.45;
      base += vec3(0.065, 0.035, 0.095) * g2 * 0.38;
      base += vec3(0.030, 0.060, 0.120) * g3 * 0.30;
      return clamp(base, 0.0, 1.0);
    } else {
      vec3 base = vec3(0.035, 0.036, 0.048);
      base += vec3(0.11, 0.16, 0.38) * g1 * 0.52;
      base += vec3(0.20, 0.10, 0.32) * g2 * 0.42;
      base += vec3(0.09, 0.18, 0.34) * g3 * 0.35;
      return clamp(base, 0.0, 1.0);
    }
  }

  void main() {
    // 屏幕像素坐标（左上角为原点，匹配 getBoundingClientRect）
    vec2 fragPx = vec2(v_uv.x * u_res.x, (1.0 - v_uv.y) * u_res.y);
    vec2 refractOffset = vec2(0.0);
    float rimGlow = 0.0;

    for (int i = 0; i < 6; i++) {
      if (i >= u_lensCount) break;
      vec4 L = u_lenses[i];
      vec2 center = L.xy + L.zw * 0.5;
      vec2 halfSize = L.zw * 0.5;
      float radius = min(min(halfSize.x, halfSize.y), 22.0);

      vec2 rel = fragPx - center;
      float d = sdRoundBox(rel, halfSize, radius);

      // 仅在透镜内部及边缘 26px 范围内产生凸透镜折射弯曲
      if (d < 2.0) {
        float edgeBand = smoothstep(-28.0, 0.0, d);
        vec2 normal = normalize(rel / max(halfSize, vec2(1.0)) + vec2(1e-4));
        refractOffset -= normal * edgeBand * 0.042;
        rimGlow += smoothstep(-6.0, 0.0, d) * (1.0 - smoothstep(0.0, 2.0, d));
      }
    }

    // 轻微 RGB 色散折射，模拟真实光学玻璃边缘棱镜感
    vec3 col;
    if (length(refractOffset) > 0.0001) {
      float r = sampleBackdrop(v_uv + refractOffset * 1.14).r;
      float g = sampleBackdrop(v_uv + refractOffset * 1.00).g;
      float b = sampleBackdrop(v_uv + refractOffset * 0.86).b;
      col = vec3(r, g, b);
    } else {
      col = sampleBackdrop(v_uv);
    }

    col += rimGlow * (u_light > 0.5 ? vec3(0.25) : vec3(0.14, 0.17, 0.28));
    outColor = vec4(col, 1.0);
  }`;

  const state = {
    tier: 'lite',
    initialized: false,
    reducedMotion: false,
    canvas: null,
    gl: null,
    prog: null,
    uniforms: {},
    rafId: 0,
    lastActiveAt: 0,
    startTime: performance.now(),
    pointer: { x: 0.5, y: 0.35 },
    lensRects: [],
    lensDirty: true,
    tabGroups: new Set(),
  };

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function setupWebGL() {
    if (state.gl || state.reducedMotion) return Boolean(state.gl);
    const canvas = document.createElement('canvas');
    canvas.className = 'lg-webgl-canvas';
    canvas.setAttribute('aria-hidden', 'true');

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
    if (!gl) return false;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return false;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;

    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    document.body.prepend(canvas);
    state.canvas = canvas;
    state.gl = gl;
    state.prog = prog;
    state.uniforms = {
      res: gl.getUniformLocation(prog, 'u_res'),
      time: gl.getUniformLocation(prog, 'u_time'),
      light: gl.getUniformLocation(prog, 'u_light'),
      ptr: gl.getUniformLocation(prog, 'u_ptr'),
      lensCount: gl.getUniformLocation(prog, 'u_lensCount'),
      lenses: gl.getUniformLocation(prog, 'u_lenses[0]'),
    };
    resizeCanvas();
    return true;
  }

  function resizeCanvas() {
    if (!state.canvas || !state.gl) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(1, Math.floor(window.innerWidth * dpr));
    const h = Math.max(1, Math.floor(window.innerHeight * dpr));
    if (state.canvas.width !== w || state.canvas.height !== h) {
      state.canvas.width = w;
      state.canvas.height = h;
      state.gl.viewport(0, 0, w, h);
    }
    state.lensDirty = true;
  }

  function collectLensRects() {
    const nodes = document.querySelectorAll('[data-lg-lens]');
    const rects = [];
    for (let i = 0; i < nodes.length && rects.length < 6; i++) {
      const el = nodes[i];
      if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 12) continue;
      if (r.bottom < 0 || r.top > window.innerHeight) continue;
      rects.push(r.left, r.top, r.width, r.height);
    }
    state.lensRects = rects;
    state.lensDirty = false;
  }

  const scaledLensesBuf = new Float32Array(24);

  function renderFrame(now) {
    state.rafId = 0;
    if (state.tier !== 'flagship' || !state.gl || document.hidden || state.reducedMotion) return;

    if (state.lensDirty) collectLensRects();

    const gl = state.gl;
    const dpr = state.canvas.width / Math.max(window.innerWidth, 1);
    gl.useProgram(state.prog);
    gl.uniform2f(state.uniforms.res, state.canvas.width, state.canvas.height);
    gl.uniform1f(state.uniforms.time, (now - state.startTime) * 0.001);
    gl.uniform1f(state.uniforms.light, document.body.classList.contains('theme-light') ? 1.0 : 0.0);
    gl.uniform2f(state.uniforms.ptr, state.pointer.x, 1.0 - state.pointer.y);

    const count = Math.floor(state.lensRects.length / 4);
    gl.uniform1i(state.uniforms.lensCount, count);
    if (count > 0) {
      scaledLensesBuf.fill(0);
      for (let i = 0; i < state.lensRects.length; i++) scaledLensesBuf[i] = state.lensRects[i] * dpr;
      gl.uniform4fv(state.uniforms.lenses, scaledLensesBuf);
    }

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 空闲停帧：超过 1200ms 无交互动作则停止下一帧调度（0% 静止 GPU 占用）
    if (now - state.lastActiveAt < 1200) {
      state.rafId = requestAnimationFrame(renderFrame);
    }
  }

  function wakeRenderer(dirtyLenses = false) {
    if (dirtyLenses) state.lensDirty = true;
    if (state.tier !== 'flagship' || !state.gl || document.hidden || state.reducedMotion) return;
    state.lastActiveAt = performance.now();
    if (!state.rafId) {
      state.rafId = requestAnimationFrame(renderFrame);
    }
  }

  // ─── 液态透镜 Tabs 滑块定位 ──────────────────────────────
  function syncTabGroup(container) {
    if (!container) return;
    let indicator = container.querySelector('.lg-tab-indicator');
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'lg-tab-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      container.prepend(indicator);
    }
    const active = container.querySelector('.lg-tab.active') || container.querySelector('.active');
    if (!active) {
      indicator.style.width = '0px';
      return;
    }
    const cRect = container.getBoundingClientRect();
    const aRect = active.getBoundingClientRect();
    if (cRect.width === 0) return;
    const offsetLeft = aRect.left - cRect.left - 3;
    indicator.style.width = `${aRect.width}px`;
    indicator.style.transform = `translate3d(${Math.max(0, offsetLeft)}px, 0, 0)`;
    wakeRenderer(true);
  }

  function bindTabs(root = document) {
    root.querySelectorAll('.lg-tabs').forEach((group) => {
      if (!state.tabGroups.has(group)) {
        state.tabGroups.add(group);
        group.addEventListener('click', () => requestAnimationFrame(() => syncTabGroup(group)));
        if (typeof ResizeObserver !== 'undefined') {
          new ResizeObserver(() => syncTabGroup(group)).observe(group);
        }
      }
      syncTabGroup(group);
    });
  }

  // ─── 指针跟随镜面边缘高光（rAF 节流） ────────────────────
  let ptrRaf = 0;
  function bindGlobalEvents() {
    window.addEventListener(
      'pointermove',
      (e) => {
        state.pointer.x = e.clientX / Math.max(window.innerWidth, 1);
        state.pointer.y = e.clientY / Math.max(window.innerHeight, 1);
        wakeRenderer(false);

        if (ptrRaf) return;
        const target = e.target && e.target.closest ? e.target.closest('[data-lg-specular]') : null;
        if (!target) return;
        const cx = e.clientX;
        const cy = e.clientY;
        ptrRaf = requestAnimationFrame(() => {
          ptrRaf = 0;
          const r = target.getBoundingClientRect();
          target.style.setProperty('--lg-mx', `${Math.round(cx - r.left)}px`);
          target.style.setProperty('--lg-my', `${Math.round(cy - r.top)}px`);
        });
      },
      { passive: true }
    );

    window.addEventListener('scroll', () => wakeRenderer(true), { passive: true, capture: true });
    window.addEventListener('resize', () => {
      resizeCanvas();
      state.tabGroups.forEach(syncTabGroup);
      wakeRenderer(true);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) wakeRenderer(true);
    });
  }

  function setTier(nextTier) {
    const wantFlagship = nextTier === 'flagship' && !state.reducedMotion;
    if (wantFlagship) {
      const ok = setupWebGL();
      state.tier = ok ? 'flagship' : 'lite';
    } else {
      state.tier = 'lite';
    }
    document.body.classList.toggle('lg-tier-flagship', state.tier === 'flagship');
    document.body.classList.toggle('lg-tier-lite', state.tier === 'lite');
    if (state.tier === 'flagship') {
      wakeRenderer(true);
    } else if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = 0;
    }
    return state.tier;
  }

  function setSheetDepth(active) {
    document.body.classList.toggle('lg-sheet-active', Boolean(active));
    wakeRenderer(true);
  }

  function init(options = {}) {
    const mq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    state.reducedMotion = Boolean(mq && mq.matches);
    if (mq && mq.addEventListener) {
      mq.addEventListener('change', (e) => {
        state.reducedMotion = e.matches;
        setTier(state.reducedMotion ? 'lite' : state.tier);
      });
    }

    if (!state.initialized) {
      state.initialized = true;
      bindGlobalEvents();
    }
    bindTabs();
    return setTier(options.tier || 'lite');
  }

  global.LiquidGlass = {
    init,
    setTier,
    getTier: () => state.tier,
    syncTabs: () => state.tabGroups.forEach(syncTabGroup),
    bindTabs,
    wake: () => wakeRenderer(true),
    setSheetDepth,
  };
})(window);

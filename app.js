'use strict';

// constants
const INK = '#181818';
const HIGHLIGHT = '#9E9E9E';
const BASE_ZOOM = 0.5;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const SIZES = {
    pen: 4.2,
    pencil: 5.5,
    highlighter: 44,
    eraser: 36,
};

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v) => Math.round(v * 100) / 100;

// state
const state = {
    pages: [{ template: 'lined', strokes: [], view: null }],
    page: null,
    index: 0,
    tool: 'pen',
    view: { cx: 0, cy: 0, scale: BASE_ZOOM },
    redo: new Map(),
    stroke: null,
    pointerId: null,
};

// stroke rendering
function replay(hl, ink, stroke, complete) {
    const n = stroke.points.length;
    for (let i = 0; i < n; i++) drawSegment(hl, ink, stroke, i);
    if (complete) drawTail(hl, ink, stroke);
}

const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

function widthAt(stroke, p) {
    const [, , pressure, tilt] = p;
    if (stroke.tool === 'pen') return stroke.width * (0.35 + 1.3 * pressure) * (1 + 0.25 * tilt);
    if (stroke.tool === 'pencil') return stroke.width * (0.6 + 0.8 * pressure) * (1 + 2.6 * tilt);
    return stroke.width;
}

function drawSegment(hl, ink, stroke, i) {
    const p = stroke.points;
    const color = stroke.tool === 'highlighter' ? HIGHLIGHT : INK;
    if (stroke.tool === 'highlighter') return chisel(hl, p[Math.max(0, i - 1)], p[i], stroke.width, color);
    if (i === 0) return curve(hl, ink, stroke, p[0], p[0], p[0], p[0], 0);
    const start = i >= 2 ? mid(p[i - 2], p[i - 1]) : p[0];
    curve(hl, ink, stroke, start, p[i - 1], mid(p[i - 1], p[i]), p[i - 1], i);
}

function drawTail(hl, ink, stroke) {
    const p = stroke.points;
    const n = p.length;
    if (stroke.tool === 'highlighter' || n < 2) return;
    const start = mid(p[n - 2], p[n - 1]);
    curve(hl, ink, stroke, start, mid(start, p[n - 1]), p[n - 1], p[n - 1], n);
}

function curve(hl, ink, stroke, a, c, b, sample, i) {
    if (stroke.tool === 'pencil') return grain(ink, stroke, a, c, b, sample, i);
    const erasing = stroke.tool === 'eraser';
    for (const ctx of erasing ? [hl, ink] : [ink]) {
        ctx.save();
        if (erasing) ctx.globalCompositeOperation = 'destination-out';
        ctx.strokeStyle = ctx.fillStyle = INK;
        ctx.lineWidth = widthAt(stroke, sample);
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.beginPath();
        if (a[0] === b[0] && a[1] === b[1]) {
            ctx.arc(a[0], a[1], ctx.lineWidth / 2, 0, Math.PI * 2);
            ctx.fill();
        } else {
            ctx.moveTo(a[0], a[1]);
            ctx.quadraticCurveTo(c[0], c[1], b[0], b[1]);
            ctx.stroke();
        }
        ctx.restore();
    }
}

function random(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function grain(ctx, stroke, a, c, b, sample, i) {
    const rnd = random(stroke.seed + i * 7919);
    const radius = widthAt(stroke, sample) / 2;
    const length = Math.hypot(c[0] - a[0], c[1] - a[1]) + Math.hypot(b[0] - c[0], b[1] - c[1]);
    const steps = Math.max(1, Math.ceil(length / 1.2));
    const dots = Math.ceil(radius * 1.5);
    ctx.save();
    ctx.fillStyle = INK;
    ctx.globalAlpha = Math.min(0.9, (0.25 + 0.65 * sample[2]) * (1 - 0.45 * sample[3]));
    ctx.beginPath();
    for (let s = 0; s < steps; s++) {
        const t = (s + rnd()) / steps;
        const u = 1 - t;
        const x = u * u * a[0] + 2 * u * t * c[0] + t * t * b[0];
        const y = u * u * a[1] + 2 * u * t * c[1] + t * t * b[1];
        for (let d = 0; d < dots; d++) {
            const angle = rnd() * Math.PI * 2;
            const r = Math.sqrt(rnd()) * radius;
            const size = 0.7 + rnd() * 1.2;
            ctx.rect(x + Math.cos(angle) * r - size / 2, y + Math.sin(angle) * r - size / 2, size, size);
        }
    }
    ctx.fill();
    ctx.restore();
}

function chisel(ctx, a, b, width, color) {
    const angle = Math.PI / 9;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const nib = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
        const x = i * width * 0.14;
        const y = j * width / 2;
        return [x * cos - y * sin, x * sin + y * cos];
    });
    const points = [a, b].flatMap((p) => nib.map((q) => [p[0] + q[0], p[1] + q[1]]));
    points.sort((m, n) => m[0] - n[0] || m[1] - n[1]);
    const cross = (o, m, n) => (m[0] - o[0]) * (n[1] - o[1]) - (m[1] - o[1]) * (n[0] - o[0]);
    const half = (list) => {
        const out = [];
        for (const p of list) {
            while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
            out.push(p);
        }
        out.pop();
        return out;
    };
    const hull = half(points).concat(half([...points].reverse()));
    ctx.fillStyle = color;
    ctx.beginPath();
    hull.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.fill();
}

// stroke bounds & culling
const boundsCache = new WeakMap();
function boundsOf(stroke) {
    let b = boundsCache.get(stroke);
    if (b) return b;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of stroke.points) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
    }
    const factor = { pen: 1.1, pencil: 2.7, highlighter: 0.6, eraser: 0.55 }[stroke.tool];
    const pad = stroke.width * factor + 2;
    b = { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
    boundsCache.set(stroke, b);
    return b;
}

function strokeBounds(strokes) {
    let box = null;
    for (const s of strokes) {
        if (s.tool === 'eraser') continue;
        const b = boundsOf(s);
        box = box ? { x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1) } : { ...b };
    }
    return box;
}

function paintStrokes(hl, ink, strokes, scale, ox, oy) {
    const { width, height } = ink.canvas;
    const view = { x0: -ox / scale, y0: -oy / scale, x1: (width - ox) / scale, y1: (height - oy) / scale };
    for (const ctx of [hl, ink]) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.setTransform(scale, 0, 0, scale, ox, oy);
    }
    for (const s of strokes) {
        const b = boundsOf(s);
        if (b.x1 < view.x0 || b.x0 > view.x1 || b.y1 < view.y0 || b.y0 > view.y1) continue;
        replay(hl, ink, s, true);
    }
}

function drawTemplate(ctx, template, scale, ox, oy, minStep) {
    const { width, height } = ctx.canvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (template === 'blank') return;
    let step = (template === 'lined' ? 72 : 54) * scale;
    while (step < minStep) step *= 2;
    const first = (offset) => ((offset % step) + step) % step;
    const line = Math.max(1, Math.min(2.5, 1.4 * scale));
    ctx.fillStyle = 'rgba(24,24,24,0.18)';
    if (template === 'dotted') {
        const r = Math.max(1.1, Math.min(4, 2.4 * scale));
        ctx.fillStyle = 'rgba(24,24,24,0.42)';
        ctx.beginPath();
        for (let x = first(ox); x < width + r; x += step) {
            for (let y = first(oy); y < height + r; y += step) {
                ctx.moveTo(x + r, y);
                ctx.arc(x, y, r, 0, Math.PI * 2);
            }
        }
        ctx.fill();
        return;
    }
    for (let y = first(oy); y < height; y += step) ctx.fillRect(0, y - line / 2, width, line);
    if (template === 'grid') for (let x = first(ox); x < width; x += step) ctx.fillRect(x - line / 2, 0, line, height);
}

// infinite canvas view
const stage = $('stage');
const layers = {
    template: $('layer-template').getContext('2d'),
    highlight: $('layer-highlight').getContext('2d'),
    ink: $('layer-ink').getContext('2d'),
};
let vw = 0, vh = 0, dpr = 1;
let rendered = null;
let paintCost = 0, frame = 0, settleTimer;

function transformFor(view) {
    return { scale: view.scale * dpr, ox: (vw / 2 - view.cx * view.scale) * dpr, oy: (vh / 2 - view.cy * view.scale) * dpr };
}

function paintTemplate() {
    const t = transformFor(state.view);
    drawTemplate(layers.template, state.page.template || 'blank', t.scale, t.ox, t.oy, 14 * dpr);
}

function renderNow() {
    cancelAnimationFrame(frame);
    frame = 0;
    clearTimeout(settleTimer);
    if (!state.page || !vw) return;
    const start = performance.now();
    const t = transformFor(state.view);
    paintTemplate();
    paintStrokes(layers.highlight, layers.ink, state.page.strokes, t.scale, t.ox, t.oy);
    if (state.stroke) replay(layers.highlight, layers.ink, state.stroke, false);
    layers.highlight.canvas.style.transform = layers.ink.canvas.style.transform = '';
    rendered = { ...state.view };
    paintCost = performance.now() - start;
    updateZoomLabel();
}

function renderMoving() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
        frame = 0;
        if (!state.page) return;
        const drift = rendered && Math.max(Math.abs(rendered.cx - state.view.cx) * state.view.scale / vw, Math.abs(rendered.cy - state.view.cy) * state.view.scale / vh);
        if (paintCost < 14 || !rendered || drift > 0.35) return renderNow();
        paintTemplate();
        const k = state.view.scale / rendered.scale;
        const x = vw / 2 * (1 - k) + (rendered.cx - state.view.cx) * state.view.scale;
        const y = vh / 2 * (1 - k) + (rendered.cy - state.view.cy) * state.view.scale;
        layers.highlight.canvas.style.transform = layers.ink.canvas.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
        updateZoomLabel();
        clearTimeout(settleTimer);
        settleTimer = setTimeout(renderNow, 140);
    });
}

function resize() {
    if (!stage.clientWidth) return;
    vw = stage.clientWidth;
    vh = stage.clientHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const ctx of Object.values(layers)) {
        ctx.canvas.width = Math.round(vw * dpr);
        ctx.canvas.height = Math.round(vh * dpr);
    }
    renderNow();
}

const screenToCanvas = (x, y, view = state.view) => [(x - vw / 2) / view.scale + view.cx, (y - vh / 2) / view.scale + view.cy];

function placeView(anchor, x, y, scale) {
    state.view = { cx: anchor[0] - (x - vw / 2) / scale, cy: anchor[1] - (y - vh / 2) / scale, scale };
}

function saveView() {
    if (state.page) state.page.view = { ...state.view };
}

function zoomAt(x, y, scale) {
    stopGlide();
    if (!state.page || state.stroke) return;
    placeView(screenToCanvas(x, y), x, y, clamp(scale, MIN_ZOOM, MAX_ZOOM));
    renderMoving();
    saveView();
}

function fitView(strokes) {
    const box = strokeBounds(strokes);
    if (!box) return { cx: vw / 2 / BASE_ZOOM, cy: vh / 2 / BASE_ZOOM, scale: BASE_ZOOM };
    const scale = clamp(Math.min((vw - 150) / (box.x1 - box.x0), (vh - 150) / (box.y1 - box.y0)), MIN_ZOOM, BASE_ZOOM);
    return { cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, scale };
}

function updateZoomLabel() {
    $('zoom-level').textContent = Math.round(state.view.scale / BASE_ZOOM * 100) + '%';
}

// pages
function showPage(index) {
    stopGlide();
    endGesture();
    state.index = clamp(index, 0, state.pages.length - 1);
    state.page = state.pages[state.index];
    vw = stage.clientWidth;
    vh = stage.clientHeight;
    state.view = state.page.view ? { ...state.page.view } : fitView(state.page.strokes);
    rendered = null;
    resize();
    syncControls();
}

function addPage() {
    state.pages.splice(state.index + 1, 0, { template: state.page.template, strokes: [], view: null });
    showPage(state.index + 1);
}

function deletePage() {
    if (state.pages.length < 2) return;
    state.pages.splice(state.index, 1);
    showPage(Math.min(state.index, state.pages.length - 1));
}

// apple pencil & touch gestures
const PALM_GRACE = 400;
const touches = new Map();
let gesture = null;
let lastPen = -Infinity;
let mousePan = null, spaceHeld = false;
let oneFinger = true;

const local = (e) => {
    const r = stage.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
};
const accepted = () => [...touches.values()].filter((t) => !t.rejected);
const spread = ([a, b = a]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) });

function startGesture(afterPinch = false) {
    const pair = accepted();
    if (!pair.length || pair.length > 2 || state.stroke || (pair.length === 1 && !oneFinger)) return;
    const from = spread(pair);
    gesture = { pair, from, view: { ...state.view }, anchor: screenToCanvas(from.x, from.y), engaged: false, travel: 0, time: performance.now(), trail: [], afterPinch };
}

function moveGesture() {
    const now = spread(gesture.pair);
    const { from } = gesture;
    const single = gesture.pair.length === 1;
    gesture.travel = Math.hypot(now.x - from.x, now.y - from.y);
    if (!gesture.engaged && gesture.travel < (single ? 10 : 6) && (single || Math.abs(now.d - from.d) < 8)) return;
    gesture.engaged = true;
    const zoom = single ? 1 : now.d / from.d;
    placeView(gesture.anchor, now.x, now.y, clamp(gesture.view.scale * zoom, MIN_ZOOM, MAX_ZOOM));
    gesture.trail.push({ t: performance.now(), x: now.x, y: now.y });
    if (gesture.trail.length > 8) gesture.trail.shift();
    renderMoving();
}

function endGesture(revert = false) {
    if (!gesture) return;
    const g = gesture;
    gesture = null;
    if (!g.engaged) return;
    if (revert) state.view = g.view;
    renderNow();
    saveView();
}

function rejectTouches() {
    stopGlide();
    endGesture(!!gesture && (performance.now() - gesture.time < 500 || (gesture.pair.length === 1 && gesture.travel < 60)));
    for (const t of touches.values()) t.rejected = true;
}

let glideFrame = 0;
function stopGlide() {
    if (!glideFrame) return;
    cancelAnimationFrame(glideFrame);
    glideFrame = 0;
    renderNow();
    saveView();
}

function glide(trail) {
    const now = performance.now();
    const recent = trail.filter((p) => now - p.t < 100);
    if (recent.length < 2) return;
    const a = recent[0], b = recent.at(-1);
    if (b.t - a.t < 8) return;
    let vx = clamp((b.x - a.x) / (b.t - a.t), -4, 4);
    let vy = clamp((b.y - a.y) / (b.t - a.t), -4, 4);
    if (Math.hypot(vx, vy) < 0.25) return;
    const page = state.page;
    let last = now;
    const step = (time) => {
        if (state.page !== page) { glideFrame = 0; return; }
        const dt = clamp(time - last, 0, 40);
        last = time;
        panBy(-vx * dt, -vy * dt);
        const decay = Math.exp(-dt / 300);
        vx *= decay;
        vy *= decay;
        if (Math.hypot(vx, vy) > 0.03) glideFrame = requestAnimationFrame(step);
        else stopGlide();
    };
    glideFrame = requestAnimationFrame(step);
}

function panBy(dx, dy) {
    state.view = { ...state.view, cx: state.view.cx + dx / state.view.scale, cy: state.view.cy + dy / state.view.scale };
    renderMoving();
}

function toPoint(e) {
    const [x, y] = screenToCanvas(...local(e));
    const pressure = e.pointerType === 'pen' ? clamp(e.pressure || 0.05, 0.05, 1) : 0.5;
    let tilt = 0;
    if (e.pointerType === 'pen') {
        const fromXY = Math.max(Math.abs(e.tiltX || 0), Math.abs(e.tiltY || 0)) / 90;
        const fromAltitude = typeof e.altitudeAngle === 'number' ? 1 - e.altitudeAngle / (Math.PI / 2) : 0;
        tilt = clamp(Math.max(fromXY, fromAltitude), 0, 1);
    }
    return [round(x), round(y), round(pressure), round(tilt)];
}

function moveRing(e) {
    const ring = $('eraser-ring');
    if (state.tool !== 'eraser' || !state.page || e.pointerType === 'touch') { ring.hidden = true; return; }
    const [x, y] = local(e);
    const d = SIZES.eraser * state.view.scale;
    Object.assign(ring.style, { width: d + 'px', height: d + 'px', left: x + 'px', top: y + 'px' });
    ring.hidden = false;
}

stage.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (!state.page) return;
    try { stage.setPointerCapture(e.pointerId); } catch { /* optional */ }
    if (e.pointerType === 'touch') {
        const [x, y] = local(e);
        const rejected = !!state.stroke || performance.now() - lastPen < PALM_GRACE;
        stopGlide();
        touches.set(e.pointerId, { x, y, rejected });
        if (rejected) return;
        if (accepted().length > 2) return rejectTouches();
        endGesture();
        startGesture();
        return;
    }
    if (e.pointerType === 'pen') { lastPen = performance.now(); rejectTouches(); }
    else stopGlide();
    if (e.pointerType === 'mouse' && (e.button === 1 || (e.button === 0 && spaceHeld))) {
        mousePan = { id: e.pointerId, anchor: screenToCanvas(...local(e)) };
        return;
    }
    if (state.stroke || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (frame || !rendered || ['cx', 'cy', 'scale'].some((k) => rendered[k] !== state.view[k])) renderNow();
    state.pointerId = e.pointerId;
    state.stroke = {
        tool: state.tool,
        width: SIZES[state.tool],
        seed: (Math.random() * 1e9) | 0,
        points: [toPoint(e)],
    };
    drawSegment(layers.highlight, layers.ink, state.stroke, 0);
    moveRing(e);
});

stage.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') {
        const t = touches.get(e.pointerId);
        if (!t) return;
        [t.x, t.y] = local(e);
        if (gesture && !t.rejected) moveGesture();
        return;
    }
    if (e.pointerType === 'pen') lastPen = performance.now();
    if (mousePan?.id === e.pointerId) {
        placeView(mousePan.anchor, ...local(e), state.view.scale);
        return renderMoving();
    }
    moveRing(e);
    if (!state.stroke || e.pointerId !== state.pointerId) return;
    const coalesced = e.getCoalescedEvents?.() || [];
    const spacing = Math.min(0.8, 0.4 / state.view.scale);
    for (const sample of coalesced.length ? coalesced : [e]) {
        const point = toPoint(sample);
        const last = state.stroke.points.at(-1);
        if (Math.hypot(point[0] - last[0], point[1] - last[1]) < spacing) continue;
        state.stroke.points.push(point);
        drawSegment(layers.highlight, layers.ink, state.stroke, state.stroke.points.length - 1);
    }
});

function release(e) {
    if (e.pointerType === 'pen') lastPen = performance.now();
    if (touches.has(e.pointerId)) {
        const t = touches.get(e.pointerId);
        touches.delete(e.pointerId);
        if (gesture?.pair.includes(t)) {
            const g = gesture;
            endGesture();
            if (accepted().length) startGesture(g.pair.length === 2);
            else if (e.type === 'pointerup' && g.engaged && g.pair.length === 1 && !g.afterPinch) glide(g.trail);
        }
    }
    if (mousePan?.id === e.pointerId) { mousePan = null; renderNow(); saveView(); }
    if (e.pointerId === state.pointerId) finishStroke();
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(type, release);
stage.addEventListener('pointerleave', () => { $('eraser-ring').hidden = true; });

function finishStroke() {
    const stroke = state.stroke;
    if (!stroke) return;
    state.stroke = state.pointerId = null;
    drawTail(layers.highlight, layers.ink, stroke);
    state.page.strokes.push(stroke);
    state.page.view = { ...state.view };
    state.redo.delete(state.index);
    syncControls();
}

stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    stopGlide();
    if (!state.page || state.stroke) return;
    const unit = e.deltaMode === 1 ? 16 : 1;
    let dx = e.deltaX * unit, dy = e.deltaY * unit;
    if (e.ctrlKey || e.metaKey) return zoomAt(...local(e), state.view.scale * Math.exp(-clamp(dy, -50, 50) * 0.01));
    if (e.shiftKey && !dx) [dx, dy] = [dy, 0];
    panBy(dx, dy);
    saveView();
}, { passive: false });

for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    stage.addEventListener(type, (e) => {
        e.preventDefault();
        if (!e.touches.length) { touches.clear(); endGesture(); }
    }, { passive: false });
}

// controls
function syncControls() {
    document.querySelectorAll('.tool-btn').forEach((b) => {
        b.setAttribute('aria-pressed', b.dataset.tool === state.tool);
    });
    if (!state.page) return;
    $('undo').disabled = !state.page.strokes.length;
    $('redo').disabled = !state.redo.get(state.index)?.length;
    $('page-count').textContent = `${state.index + 1} / ${state.pages.length}`;
    $('page-prev').disabled = state.index === 0;
    $('page-next').disabled = state.index === state.pages.length - 1;
    $('page-delete').disabled = state.pages.length < 2;
    $('template-select').value = state.page.template || 'lined';
}

function undo() {
    if (!state.page?.strokes.length || state.stroke) return;
    const stack = state.redo.get(state.index) || [];
    stack.push(state.page.strokes.pop());
    state.redo.set(state.index, stack);
    renderNow();
    syncControls();
}

function redo() {
    const stack = state.redo.get(state.index);
    if (!stack?.length || state.stroke) return;
    state.page.strokes.push(stack.pop());
    renderNow();
    syncControls();
}

document.querySelectorAll('.tool-btn').forEach((b) => {
    b.addEventListener('click', () => {
        state.tool = b.dataset.tool;
        $('eraser-ring').hidden = true;
        syncControls();
    });
});

$('undo').addEventListener('click', undo);
$('redo').addEventListener('click', redo);
$('page-prev').addEventListener('click', () => showPage(state.index - 1));
$('page-next').addEventListener('click', () => showPage(state.index + 1));
$('page-add').addEventListener('click', addPage);
$('page-delete').addEventListener('click', deletePage);
$('template-select').addEventListener('change', (e) => {
    state.page.template = e.target.value;
    renderNow();
});
$('zoom-out').addEventListener('click', () => zoomAt(vw / 2, vh / 2, state.view.scale / 1.25));
$('zoom-in').addEventListener('click', () => zoomAt(vw / 2, vh / 2, state.view.scale * 1.25));
$('zoom-level').addEventListener('click', () => zoomAt(vw / 2, vh / 2, BASE_ZOOM));
$('zoom-fit').addEventListener('click', () => {
    state.view = fitView(state.page.strokes);
    renderNow();
    saveView();
});

document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); spaceHeld = true; }
    const arrow = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] }[e.key];
    if (arrow && !state.stroke) { e.preventDefault(); stopGlide(); panBy(...arrow); saveView(); }
    if (e.metaKey || e.ctrlKey) {
        const key = e.key.toLowerCase();
        if (key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
        else if (key === 'y') { e.preventDefault(); redo(); }
    }
});
document.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceHeld = false; });
window.addEventListener('blur', () => { spaceHeld = false; });
new ResizeObserver(() => { if (!state.stroke) resize(); }).observe(stage);

showPage(0);
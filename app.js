'use strict';

// basic setup & brush sizes
const INK = '#181818';
const HIGHLIGHT = '#9E9E9E';
const SIZES = {
    pen: 4.2,
    pencil: 5.5,
    highlighter: 44,
    eraser: 36,
};

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v) => Math.round(v * 100) / 100;

const state = {
    pages: [{ strokes: [] }],
    index: 0,
    tool: 'pen',
    redo: new Map(),
    stroke: null,
    pointerId: null,
};

const currentPage = () => state.pages[state.index];

const stage = $('stage');
const layers = {
    highlight: $('layer-highlight').getContext('2d'),
    ink: $('layer-ink').getContext('2d'),
};

// stroke rendering
function replay(hl, ink, stroke, complete) {
    const n = stroke.points.length;
    for (let i = 0; i < n; i++) drawSegment(hl, ink, stroke, i);
    if (complete) drawTail(hl, ink, stroke);
}

function redraw() {
    for (const ctx of Object.values(layers)) {
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    }
    for (const s of currentPage().strokes) {
        replay(layers.highlight, layers.ink, s, true);
    }
}

const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

function widthAt(stroke, p) {
    const [, , pressure] = p;
    if (stroke.tool === 'pen') return stroke.width * (0.35 + 1.3 * pressure);
    if (stroke.tool === 'pencil') return stroke.width * (0.6 + 0.8 * pressure);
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
    ctx.globalAlpha = Math.min(0.9, 0.25 + 0.65 * sample[2]);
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

// pointer input
function toPoint(e) {
    const r = stage.getBoundingClientRect();
    const pressure = e.pointerType === 'pen' ? clamp(e.pressure || 0.05, 0.05, 1) : 0.5;
    return [round(e.clientX - r.left), round(e.clientY - r.top), round(pressure)];
}

stage.addEventListener('pointerdown', (e) => {
    if (state.stroke || (e.pointerType === 'mouse' && e.button !== 0)) return;
    stage.setPointerCapture(e.pointerId);
    state.pointerId = e.pointerId;
    state.stroke = {
        tool: state.tool,
        width: SIZES[state.tool],
        seed: (Math.random() * 1e9) | 0,
        points: [toPoint(e)],
    };
    drawSegment(layers.highlight, layers.ink, state.stroke, 0);
});

stage.addEventListener('pointermove', (e) => {
    if (!state.stroke || e.pointerId !== state.pointerId) return;
    const point = toPoint(e);
    const last = state.stroke.points.at(-1);
    if (Math.hypot(point[0] - last[0], point[1] - last[1]) < 0.8) return;
    state.stroke.points.push(point);
    drawSegment(layers.highlight, layers.ink, state.stroke, state.stroke.points.length - 1);
});

function finishStroke(e) {
    if (!state.stroke || e.pointerId !== state.pointerId) return;
    drawTail(layers.highlight, layers.ink, state.stroke);
    currentPage().strokes.push(state.stroke);
    state.redo.delete(state.index);
    state.stroke = state.pointerId = null;
    syncControls();
}

stage.addEventListener('pointerup', finishStroke);
stage.addEventListener('pointercancel', finishStroke);

// toolbar, undo/redo & pages
function syncControls() {
    document.querySelectorAll('.tool-btn').forEach((b) => {
        b.setAttribute('aria-pressed', b.dataset.tool === state.tool);
    });
    $('undo').disabled = !currentPage().strokes.length;
    $('redo').disabled = !state.redo.get(state.index)?.length;
    $('page-count').textContent = `${state.index + 1} / ${state.pages.length}`;
    $('page-prev').disabled = state.index === 0;
    $('page-next').disabled = state.index === state.pages.length - 1;
}

function undo() {
    const page = currentPage();
    if (!page.strokes.length || state.stroke) return;
    const stack = state.redo.get(state.index) || [];
    stack.push(page.strokes.pop());
    state.redo.set(state.index, stack);
    redraw();
    syncControls();
}

function redo() {
    const stack = state.redo.get(state.index);
    if (!stack?.length || state.stroke) return;
    currentPage().strokes.push(stack.pop());
    redraw();
    syncControls();
}

function showPage(index) {
    state.index = clamp(index, 0, state.pages.length - 1);
    redraw();
    syncControls();
}

document.querySelectorAll('.tool-btn').forEach((b) => {
    b.addEventListener('click', () => {
        state.tool = b.dataset.tool;
        syncControls();
    });
});

$('undo').addEventListener('click', undo);
$('redo').addEventListener('click', redo);
$('page-prev').addEventListener('click', () => showPage(state.index - 1));
$('page-next').addEventListener('click', () => showPage(state.index + 1));
$('page-add').addEventListener('click', () => {
    state.pages.splice(state.index + 1, 0, { strokes: [] });
    showPage(state.index + 1);
});

document.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (key === 'z') {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
    } else if (key === 'y') {
        e.preventDefault();
        redo();
    }
});

syncControls();

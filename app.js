"use strict";

// basic setup & brush sizes
const INK = "#181818";
const SIZES = {
    pen: 4.2,
    eraser: 36,
};

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v) => Math.round(v * 100) / 100;

const state = {
    tool: "pen",
    strokes: [],
    stroke: null,
    pointerId: null,
};

const canvas = $("layer-ink");
const ink = canvas.getContext("2d");

// stroke rendering
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

function widthAt(stroke, p) {
    const [, , pressure] = p;
    if (stroke.tool === "pen") return stroke.width * (0.35 + 1.3 * pressure);
    return stroke.width;
}

function drawSegment(ctx, stroke, i) {
    const p = stroke.points;
    if (i === 0) return curve(ctx, stroke, p[0], p[0], p[0], p[0]);
    const start = i >= 2 ? mid(p[i - 2], p[i - 1]) : p[0];
    curve(ctx, stroke, start, p[i - 1], mid(p[i - 1], p[i]), p[i - 1]);
}

function drawTail(ctx, stroke) {
    const p = stroke.points;
    const n = p.length;
    if (n < 2) return;
    const start = mid(p[n - 2], p[n - 1]);
    curve(ctx, stroke, start, mid(start, p[n - 1]), p[n - 1], p[n - 1]);
}

function curve(ctx, stroke, a, c, b, sample) {
    const erasing = stroke.tool === "eraser";
    ctx.save();
    if (erasing) ctx.globalCompositeOperation = "destination-out";
    ctx.strokeStyle = ctx.fillStyle = INK;
    ctx.lineWidth = widthAt(stroke, sample);
    ctx.lineCap = ctx.lineJoin = "round";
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

// pointer input
function toPoint(e) {
    const r = canvas.getBoundingClientRect();
    const pressure =
        e.pointerType === "pen" ? clamp(e.pressure || 0.05, 0.05, 1) : 0.5;
    return [
        round(e.clientX - r.left),
        round(e.clientY - r.top),
        round(pressure),
    ];
}

canvas.addEventListener("pointerdown", (e) => {
    if (state.stroke || (e.pointerType === "mouse" && e.button !== 0)) return;
    canvas.setPointerCapture(e.pointerId);
    state.pointerId = e.pointerId;
    state.stroke = {
        tool: state.tool,
        width: SIZES[state.tool],
        points: [toPoint(e)],
    };
    drawSegment(ink, state.stroke, 0);
});

canvas.addEventListener("pointermove", (e) => {
    if (!state.stroke || e.pointerId !== state.pointerId) return;
    const point = toPoint(e);
    const last = state.stroke.points.at(-1);
    if (Math.hypot(point[0] - last[0], point[1] - last[1]) < 0.8) return;
    state.stroke.points.push(point);
    drawSegment(ink, state.stroke, state.stroke.points.length - 1);
});

function finishStroke(e) {
    if (!state.stroke || e.pointerId !== state.pointerId) return;
    drawTail(ink, state.stroke);
    state.strokes.push(state.stroke);
    state.stroke = state.pointerId = null;
}

canvas.addEventListener("pointerup", finishStroke);
canvas.addEventListener("pointercancel", finishStroke);

// basic tool toggles
$("pen").addEventListener("click", () => {
    state.tool = "pen";
    $("pen").setAttribute("aria-pressed", "true");
    $("eraser").setAttribute("aria-pressed", "false");
});

$("eraser").addEventListener("click", () => {
    state.tool = "eraser";
    $("pen").setAttribute("aria-pressed", "false");
    $("eraser").setAttribute("aria-pressed", "true");
});

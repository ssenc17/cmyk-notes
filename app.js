
'use strict';

// constants
const INK = '#181818';
const HIGHLIGHT = '#9E9E9E';
const colorOf = (s) => s.color || (s.tool === 'highlighter' ? HIGHLIGHT : INK);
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
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v) => Math.round(v * 100) / 100;

// indexeddb storage
let db;

function openDB() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('cmyk-notes', 1);
        req.onupgradeneeded = () => {
            const d = req.result;
            d.createObjectStore('folders', { keyPath: 'id' });
            d.createObjectStore('notebooks', { keyPath: 'id' }).createIndex('folderId', 'folderId');
            d.createObjectStore('pages', { keyPath: 'id' }).createIndex('notebookId', 'notebookId');
        };
        req.onsuccess = () => {
            req.result.onversionchange = () => req.result.close();
            resolve(req.result);
        };
        req.onerror = () => reject(req.error);
    });
}

function tx(stores, mode, fn) {
    return new Promise((resolve, reject) => {
        const t = db.transaction(stores, mode);
        const out = fn((name) => t.objectStore(name));
        t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
        t.onerror = t.onabort = () => reject(t.error);
    });
}

const get = (s, key) => tx(s, 'readonly', (o) => o(s).get(key));
const all = (s) => tx(s, 'readonly', (o) => o(s).getAll());
const put = (s, value) => tx(s, 'readwrite', (o) => { o(s).put(value); });

// state
const state = {
    folder: null,
    notebook: null,
    page: null,
    index: 0,
    tool: 'pen',
    view: { cx: 0, cy: 0, scale: BASE_ZOOM },
    redo: new Map(),
    stroke: null,
    pointerId: null,
};

// ui helpers
let toastTimer;

function toast(message, ms = 2600) {
    const el = $('toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

const fail = (err) => {
    console.error(err);
    toast('something went wrong: ' + (err?.message || err), 5000);
};
const run = (fn) => Promise.resolve().then(fn).catch(fail);
const on = (id, fn) => $(id).addEventListener('click', () => run(() => fn($(id))));

function ask({ title, message = '', value = null, ok = 'ok' }) {
    const dialog = $('dialog');
    const input = $('dialog-input');

    if (dialog.open) return Promise.resolve(null);

    $('dialog-title').textContent = title;
    $('dialog-message').textContent = message;
    $('dialog-message').hidden = !message;
    $('dialog-ok').textContent = ok;

    input.hidden = input.parentElement.hidden = value === null;
    input.required = value !== null;
    input.value = value ?? '';

    dialog.returnValue = '';
    dialog.showModal();

    if (value !== null) {
        input.focus();
        input.select();
    }

    return new Promise((resolve) => {
        dialog.addEventListener('close', () => {
            if (dialog.returnValue !== 'ok') return resolve(null);
            resolve(value === null ? true : input.value.trim() || null);
        }, { once: true });
    });
}

$('dialog-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        if (e.target.value.trim()) $('dialog').close('ok');
    }
});

let menuAnchor = null;

function closeMenu() {
    $('menu').hidden = true;
    menuAnchor?.setAttribute('aria-expanded', 'false');
    menuAnchor = null;
}

function openMenu(anchor, items, side = 'below') {
    const menu = $('menu');
    closeMenu();

    menu.replaceChildren(...items.map((item) => {
        if (item === '-') return document.createElement('hr');

        if (item.heading) {
            const h = document.createElement('div');
            h.className = 'heading';
            h.textContent = item.heading;
            return h;
        }

        const b = document.createElement('button');
        b.setAttribute('role', 'menuitem');
        b.textContent = (item.checked ? '✓ ' : '') + item.label;

        if (item.checked) b.setAttribute('aria-current', 'true');

        b.addEventListener('click', () => {
            closeMenu();
            run(item.action);
        });

        return b;
    }));

    menu.hidden = false;
    menuAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');

    const a = anchor.getBoundingClientRect();
    const m = menu.getBoundingClientRect();

    const x = side === 'right' ? a.right + 10 : a.right - m.width;
    const y = side === 'right' ? a.top : side === 'above' ? a.top - m.height - 6 : a.bottom + 6;

    menu.style.left = clamp(x, 8, Math.max(8, innerWidth - m.width - 8)) + 'px';
    menu.style.top = clamp(y, 8, Math.max(8, innerHeight - m.height - 8)) + 'px';
}

document.addEventListener('pointerdown', (e) => {
    if (!$('menu').hidden && !$('menu').contains(e.target) && !menuAnchor?.contains(e.target)) {
        closeMenu();
    }
}, true);

const toggleMenu = (anchor, items, side) => (
    menuAnchor === anchor ? closeMenu() : openMenu(anchor, items, side)
);

// library & folders
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const editedAt = (n) => n.updated || parseInt(n.id.slice(0, -6), 36) || 0;

function formatDate(ms) {
    const minutes = Math.floor((Date.now() - ms) / 60000);

    if (minutes < 1) return 'just now';
    if (minutes < 60) return plural(minutes, 'minute') + ' ago';
    if (minutes < 1440) return plural(Math.floor(minutes / 60), 'hour') + ' ago';
    if (minutes < 10080) return plural(Math.floor(minutes / 1440), 'day') + ' ago';

    const d = new Date(ms);

    return d.toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }),
    });
}

const thumbObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        thumbObserver.unobserve(entry.target);
        run(() => drawThumbnail(entry.target, entry.target.notebook));
    }
}, { rootMargin: '200px' });

async function drawThumbnail(canvas, notebook) {
    let page;

    for (const id of notebook.pageIds) {
        page = await get('pages', id);
        if (page?.strokes.some((s) => s.tool !== 'eraser')) break;
    }

    const w = 400;
    const h = 500;

    canvas.width = w;
    canvas.height = h;

    const box = page && strokeBounds(page.strokes);
    if (!box) return;

    const scale = Math.min(
        0.6,
        (w - 40) / (box.x1 - box.x0),
        (h - 40) / (box.y1 - box.y0)
    );

    const ox = (w - (box.x0 + box.x1) * scale) / 2;
    const oy = (h - (box.y0 + box.y1) * scale) / 2;

    const bolder = page.strokes.map((s) => (
        s.tool === 'pen' || s.tool === 'pencil'
            ? { ...s, width: s.width * 1.8 }
            : s
    ));

    composite(canvas.getContext('2d'), bolder, scale, ox, oy);
}

function notebookCard(notebook, folders) {
    const li = document.createElement('li');
    li.className = 'card';
    li.style.border = '1px solid #181818';
    li.style.padding = '8px';

    li.innerHTML = `<button class="open" style="display: block; width: 100%; text-align: left; background: none; border: 0;"><canvas aria-hidden="true" style="width: 100%; height: 140px; border-bottom: 1px solid #ccc;"></canvas><span class="info" style="display: block; margin-top: 6px;"><strong class="name" style="display: block;"></strong><small class="meta"></small></span></button>
        <button class="icon-btn dots" aria-label="notebook options" aria-haspopup="menu">...</button>`;

    li.querySelector('.name').textContent = notebook.name;

    const folderName = !state.folder && folders.find((f) => f.id === notebook.folderId)?.name;

    li.querySelector('.meta').textContent = [
        plural(notebook.pageIds.length, 'page'),
        formatDate(editedAt(notebook)),
        folderName,
    ].filter(Boolean).join(', ');

    li.querySelector('.open').addEventListener('click', () => go('#notebook/' + notebook.id));

    li.querySelector('.dots').addEventListener('click', (e) => {
        const dots = e.currentTarget;

        toggleMenu(dots, [
            { label: 'rename', action: () => rename('notebooks', notebook) },
            { label: 'move to…', action: () => openMenu(dots, moveItems(notebook, folders)) },
            '-',
            { label: 'delete', action: () => deleteNotebook(notebook) },
        ]);
    });

    const canvas = li.querySelector('canvas');
    canvas.notebook = notebook;
    thumbObserver.observe(canvas);

    return li;
}

function moveItems(notebook, folders) {
    const move = async (folderId) => {
        await put('notebooks', { ...notebook, folderId });
        await renderLibrary();
    };

    return [
        { heading: 'move to' },
        {
            label: 'no folder',
            checked: !notebook.folderId,
            action: () => move(null),
        },
        ...folders.map((f) => ({
            label: f.name,
            checked: notebook.folderId === f.id,
            action: () => move(f.id),
        })),
    ];
}

function folderRow(folder, count) {
    const li = document.createElement('li');
    const current = state.folder?.id === folder.id;

    li.classList.toggle('current', current);

    li.innerHTML = `<a class="row"><span class="label"></span> <span class="count">${count ? `(${count})` : ''}</span></a>
        <button class="icon-btn small" aria-label="folder options" aria-haspopup="menu">...</button>`;

    const link = li.querySelector('a');
    link.href = '#folder/' + folder.id;

    if (current) link.setAttribute('aria-current', 'page');

    link.querySelector('.label').textContent = folder.name;
    link.addEventListener('click', closeSidebarIfNarrow);

    li.querySelector('button').addEventListener('click', (e) => {
        toggleMenu(e.currentTarget, [
            { label: 'rename', action: () => rename('folders', folder) },
            { label: 'delete', action: () => deleteFolder(folder) },
        ]);
    });

    return li;
}

let renderToken = 0;

async function renderLibrary() {
    const token = ++renderToken;
    const [folders, notebooks] = await Promise.all([
        all('folders'),
        all('notebooks'),
    ]);

    if (token !== renderToken) return;

    folders.sort(byName);

    const shown = notebooks
        .filter((n) => !state.folder || n.folderId === state.folder.id)
        .sort((a, b) => editedAt(b) - editedAt(a));

    if (state.folder) {
        state.folder = folders.find((f) => f.id === state.folder.id) || null;
    }

    $('folder-list').replaceChildren(
        ...folders.map((f) => folderRow(
            f,
            notebooks.filter((n) => n.folderId === f.id).length
        ))
    );

    $('all-count').textContent = notebooks.length ? `(${notebooks.length})` : '';

    if (state.folder) $('nav-all').removeAttribute('aria-current');
    else $('nav-all').setAttribute('aria-current', 'page');

    $('lib-title').textContent = state.folder ? state.folder.name : 'my notes';

    $('folder-cells').replaceChildren(
        ...(state.folder ? [] : folders.map((f) => folderRow(
            f,
            notebooks.filter((n) => n.folderId === f.id).length
        )))
    );

    thumbObserver.disconnect();

    $('lib-grid').replaceChildren(...shown.map((n) => notebookCard(n, folders)));

    $('lib-empty').hidden = shown.length > 0 || (!state.folder && folders.length > 0);

    $('lib-empty-text').textContent = state.folder
        ? 'this folder is empty. tap + new to add a notebook.'
        : 'no notebooks yet. tap + new to start writing.';
}

const currentFolderId = () => (
    state.notebook ? state.notebook.folderId : state.folder?.id
) || null;

async function newNotebook() {
    const folderId = currentFolderId();
    const name = await ask({
        title: 'new notebook',
        value: 'untitled',
        ok: 'create',
    });

    if (!name) return;

    const notebook = {
        id: uid(),
        folderId,
        name,
        pageIds: [uid()],
        current: 0,
        updated: Date.now(),
    };

    await tx(['notebooks', 'pages'], 'readwrite', (o) => {
        o('notebooks').put(notebook);
        o('pages').put({
            id: notebook.pageIds[0],
            notebookId: notebook.id,
            template: 'lined',
            strokes: [],
        });
    });

    navigator.storage?.persist?.();
    go('#notebook/' + notebook.id);
}

async function newFolder() {
    const name = await ask({
        title: 'new folder',
        value: 'folder',
        ok: 'create',
    });

    if (!name) return;

    const folder = { id: uid(), name };

    await put('folders', folder);
    navigator.storage?.persist?.();

    if (state.notebook) return toast(`folder "${name}" created`);

    go('#folder/' + folder.id);
}

async function rename(store, item) {
    const name = await ask({
        title: 'rename',
        value: item.name,
        ok: 'rename',
    });

    if (!name) return;

    await put(store, { ...item, name });
    await renderLibrary();
}

function removePagesOf(o, notebookId) {
    o('pages').index('notebookId').getAllKeys(notebookId).onsuccess = (e) => {
        for (const key of e.target.result) {
            o('pages').delete(key);
        }
    };
}

async function deleteNotebook(n) {
    if (!await ask({
        title: 'delete notebook?',
        message: `"${n.name}" and all its pages will be erased. this cannot be undone.`,
        ok: 'delete',
    })) return;

    await tx(['notebooks', 'pages'], 'readwrite', (o) => {
        o('notebooks').delete(n.id);
        removePagesOf(o, n.id);
    });

    await renderLibrary();
}

async function deleteFolder(f) {
    if (!await ask({
        title: 'delete folder?',
        message: `"${f.name}" and every notebook inside it will be erased. this cannot be undone.`,
        ok: 'delete',
    })) return;

    await tx(['folders', 'notebooks', 'pages'], 'readwrite', (o) => {
        o('folders').delete(f.id);

        o('notebooks').index('folderId').getAll(f.id).onsuccess = (e) => {
            for (const n of e.target.result) {
                o('notebooks').delete(n.id);
                removePagesOf(o, n.id);
            }
        };
    });

    if (state.folder?.id === f.id) {
        state.folder = null;
        history.replaceState(null, '', '#');
    }

    await renderLibrary();
}

const narrow = matchMedia('(max-width: 700px)');

function setSidebar(open, remember = true) {
    $('sidebar').hidden = !open;

    if (remember && !narrow.matches) {
        try {
            localStorage.setItem('cmyk-sidebar', open ? '1' : '0');
        } catch {
            /* optional */
        }
    }
}

function restoreSidebar() {
    let saved = null;

    try {
        saved = localStorage.getItem('cmyk-sidebar');
    } catch {
        /* optional */
    }

    setSidebar(!narrow.matches && saved !== '0', false);
}

function closeSidebarIfNarrow() {
    if (narrow.matches) setSidebar(false);
}

// routing
function go(hash) {
    if (location.hash === hash || (!hash && !location.hash)) route();
    else location.hash = hash;
}

let routing = Promise.resolve();

function route() {
    routing = routing.then(async () => {
        closeMenu();
        stopGlide();
        finishStroke();
        await flushSave();

        const [view, id] = location.hash.slice(1).split('/');

        if (view === 'notebook') {
            const notebook = await get('notebooks', id);
            if (notebook) return openNotebook(notebook);
        }

        state.notebook = state.page = null;
        pageToken++;

        state.folder = view === 'folder'
            ? (await get('folders', id)) || null
            : null;

        $('editor').hidden = true;
        $('library').hidden = false;

        await renderLibrary();
    }).catch(fail);
}

// auto-saving
const dirty = new Map();
let saveTimer;

function queueSave(page, edited = true) {
    const entry = dirty.get(page.id) || { page, notebook: null };

    if (edited) {
        entry.notebook = state.notebook;
        state.notebook.updated = Date.now();
    }

    dirty.set(page.id, entry);

    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 250);
}

async function flushSave() {
    clearTimeout(saveTimer);

    if (!dirty.size) return;

    const entries = [...dirty.values()];
    dirty.clear();

    try {
        await tx(['pages', 'notebooks'], 'readwrite', (o) => {
            for (const { page, notebook } of entries) {
                o('pages').put(page);
                if (notebook) o('notebooks').put(notebook);
            }
        });
    } catch (err) {
        for (const e of entries) {
            if (!dirty.has(e.page.id)) dirty.set(e.page.id, e);
        }

        toast('could not save. check free storage on this device.', 6000);
    }
}

// stroke rendering
function replay(hl, ink, stroke, complete) {
    const n = stroke.points.length;

    for (let i = 0; i < n; i++) {
        drawSegment(hl, ink, stroke, i);
    }

    if (complete) drawTail(hl, ink, stroke);
}

const mid = (a, b) => [
    (a[0] + b[0]) / 2,
    (a[1] + b[1]) / 2,
];

function widthAt(stroke, p) {
    const [, , pressure, tilt] = p;

    if (stroke.tool === 'pen') {
        return stroke.width * (0.35 + 1.3 * pressure) * (1 + 0.25 * tilt);
    }

    if (stroke.tool === 'pencil') {
        return stroke.width * (0.6 + 0.8 * pressure) * (1 + 2.6 * tilt);
    }

    return stroke.width;
}

function drawSegment(hl, ink, stroke, i) {
    const p = stroke.points;

    if (stroke.tool === 'highlighter') {
        return chisel(hl, p[Math.max(0, i - 1)], p[i], stroke.width, colorOf(stroke));
    }

    if (i === 0) return curve(hl, ink, stroke, p[0], p[0], p[0], p[0], 0);

    const start = i >= 2 ? mid(p[i - 2], p[i - 1]) : p[0];

    curve(
        hl,
        ink,
        stroke,
        start,
        p[i - 1],
        mid(p[i - 1], p[i]),
        p[i - 1],
        i
    );
}

function drawTail(hl, ink, stroke) {
    const p = stroke.points;
    const n = p.length;

    if (stroke.tool === 'highlighter' || n < 2) return;

    const start = mid(p[n - 2], p[n - 1]);

    curve(
        hl,
        ink,
        stroke,
        start,
        mid(start, p[n - 1]),
        p[n - 1],
        p[n - 1],
        n
    );
}

function curve(hl, ink, stroke, a, c, b, sample, i) {
    if (stroke.tool === 'pencil') {
        return grain(ink, stroke, a, c, b, sample, i);
    }

    const erasing = stroke.tool === 'eraser';

    for (const ctx of erasing ? [hl, ink] : [ink]) {
        ctx.save();

        if (erasing) ctx.globalCompositeOperation = 'destination-out';

        ctx.strokeStyle = ctx.fillStyle = colorOf(stroke);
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

    const length =
        Math.hypot(c[0] - a[0], c[1] - a[1]) +
        Math.hypot(b[0] - c[0], b[1] - c[1]);

    const steps = Math.max(1, Math.ceil(length / 1.2));
    const dots = Math.ceil(radius * 1.5);

    ctx.save();
    ctx.fillStyle = colorOf(stroke);
    ctx.globalAlpha = Math.min(
        0.9,
        (0.25 + 0.65 * sample[2]) * (1 - 0.45 * sample[3])
    );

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

            ctx.rect(
                x + Math.cos(angle) * r - size / 2,
                y + Math.sin(angle) * r - size / 2,
                size,
                size
            );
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

        return [
            x * cos - y * sin,
            x * sin + y * cos,
        ];
    });

    const points = [a, b].flatMap((p) => (
        nib.map((q) => [p[0] + q[0], p[1] + q[1]])
    ));

    points.sort((m, n) => m[0] - n[0] || m[1] - n[1]);

    const cross = (o, m, n) => (
        (m[0] - o[0]) * (n[1] - o[1]) -
        (m[1] - o[1]) * (n[0] - o[0])
    );

    const half = (list) => {
        const out = [];

        for (const p of list) {
            while (
                out.length > 1 &&
                cross(out[out.length - 2], out[out.length - 1], p) <= 0
            ) {
                out.pop();
            }

            out.push(p);
        }

        out.pop();
        return out;
    };

    const hull = half(points).concat(half([...points].reverse()));

    ctx.fillStyle = color;
    ctx.beginPath();

    hull.forEach((p, i) => (
        i
            ? ctx.lineTo(p[0], p[1])
            : ctx.moveTo(p[0], p[1])
    ));

    ctx.closePath();
    ctx.fill();
}

// stroke bounds & compositing
const boundsCache = new WeakMap();

function boundsOf(stroke) {
    let b = boundsCache.get(stroke);
    if (b) return b;

    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;

    for (const [x, y] of stroke.points) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
    }

    const factor = {
        pen: 1.1,
        pencil: 2.7,
        highlighter: 0.6,
        eraser: 0.55,
    }[stroke.tool];

    const pad = stroke.width * factor + 2;

    b = {
        x0: x0 - pad,
        y0: y0 - pad,
        x1: x1 + pad,
        y1: y1 + pad,
    };

    boundsCache.set(stroke, b);
    return b;
}

function strokeBounds(strokes) {
    let box = null;

    for (const s of strokes) {
        if (s.tool === 'eraser') continue;

        const b = boundsOf(s);

        box = box
            ? {
                x0: Math.min(box.x0, b.x0),
                y0: Math.min(box.y0, b.y0),
                x1: Math.max(box.x1, b.x1),
                y1: Math.max(box.y1, b.y1),
            }
            : { ...b };
    }

    return box;
}

function paintStrokes(hl, ink, strokes, scale, ox, oy) {
    const { width, height } = ink.canvas;

    const view = {
        x0: -ox / scale,
        y0: -oy / scale,
        x1: (width - ox) / scale,
        y1: (height - oy) / scale,
    };

    for (const ctx of [hl, ink]) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.setTransform(scale, 0, 0, scale, ox, oy);
    }

    for (const s of strokes) {
        const b = boundsOf(s);

        if (
            b.x1 < view.x0 ||
            b.x0 > view.x1 ||
            b.y1 < view.y0 ||
            b.y0 > view.y1
        ) continue;

        replay(hl, ink, s, true);
    }
}

const scratch = (w, h) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;

    return c.getContext('2d', { willReadFrequently: true });
};

function composite(target, strokes, scale, ox, oy) {
    const { width, height } = target.canvas;
    const hl = scratch(width, height);
    const ink = scratch(width, height);

    paintStrokes(hl, ink, strokes, scale, ox, oy);

    target.save();
    target.setTransform(1, 0, 0, 1, 0, 0);

    target.globalAlpha = 0.5;
    target.drawImage(hl.canvas, 0, 0);

    target.globalAlpha = 1;
    target.drawImage(ink.canvas, 0, 0);

    target.restore();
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

    for (let y = first(oy); y < height; y += step) {
        ctx.fillRect(0, y - line / 2, width, line);
    }

    if (template === 'grid') {
        for (let x = first(ox); x < width; x += step) {
            ctx.fillRect(x - line / 2, 0, line, height);
        }
    }
}

// infinite canvas view
const stage = $('stage');

const layers = {
    template: $('layer-template').getContext('2d'),
    highlight: $('layer-highlight').getContext('2d'),
    ink: $('layer-ink').getContext('2d'),
};

let vw = 0;
let vh = 0;
let dpr = 1;
let rendered = null;
let paintCost = 0;
let frame = 0;
let settleTimer;

function transformFor(view) {
    return {
        scale: view.scale * dpr,
        ox: (vw / 2 - view.cx * view.scale) * dpr,
        oy: (vh / 2 - view.cy * view.scale) * dpr,
    };
}

function paintTemplate() {
    const t = transformFor(state.view);

    drawTemplate(
        layers.template,
        state.page.template || 'blank',
        t.scale,
        t.ox,
        t.oy,
        14 * dpr
    );
}

function renderNow() {
    cancelAnimationFrame(frame);
    frame = 0;

    clearTimeout(settleTimer);

    if (!state.page || !vw) return;

    const start = performance.now();
    const t = transformFor(state.view);

    paintTemplate();

    paintStrokes(
        layers.highlight,
        layers.ink,
        state.page.strokes,
        t.scale,
        t.ox,
        t.oy
    );

    if (state.stroke) {
        replay(layers.highlight, layers.ink, state.stroke, false);
    }

    layers.highlight.canvas.style.transform = '';
    layers.ink.canvas.style.transform = '';

    rendered = { ...state.view };
    paintCost = performance.now() - start;

    updateZoomLabel();
}

function renderMoving() {
    if (frame) return;

    frame = requestAnimationFrame(() => {
        frame = 0;

        if (!state.page) return;

        const drift = rendered && Math.max(
            Math.abs(rendered.cx - state.view.cx) * state.view.scale / vw,
            Math.abs(rendered.cy - state.view.cy) * state.view.scale / vh
        );

        if (paintCost < 14 || !rendered || drift > 0.35) {
            return renderNow();
        }

        paintTemplate();

        const k = state.view.scale / rendered.scale;
        const x = vw / 2 * (1 - k) + (rendered.cx - state.view.cx) * state.view.scale;
        const y = vh / 2 * (1 - k) + (rendered.cy - state.view.cy) * state.view.scale;

        layers.highlight.canvas.style.transform = layers.ink.canvas.style.transform =
            `translate(${x}px, ${y}px) scale(${k})`;

        updateZoomLabel();

        clearTimeout(settleTimer);
        settleTimer = setTimeout(renderNow, 140);
    });
}

function resize() {
    if ($('editor').hidden || !stage.clientWidth) return;

    vw = stage.clientWidth;
    vh = stage.clientHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    for (const ctx of Object.values(layers)) {
        ctx.canvas.width = Math.round(vw * dpr);
        ctx.canvas.height = Math.round(vh * dpr);
    }

    renderNow();
}

const screenToCanvas = (x, y, view = state.view) => [
    (x - vw / 2) / view.scale + view.cx,
    (y - vh / 2) / view.scale + view.cy,
];

function placeView(anchor, x, y, scale) {
    state.view = {
        cx: anchor[0] - (x - vw / 2) / scale,
        cy: anchor[1] - (y - vh / 2) / scale,
        scale,
    };
}

function saveView() {
    if (!state.page) return;

    state.page.view = { ...state.view };
    queueSave(state.page, false);
}

function zoomAt(x, y, scale) {
    stopGlide();

    if (!state.page || state.stroke) return;

    placeView(
        screenToCanvas(x, y),
        x,
        y,
        clamp(scale, MIN_ZOOM, MAX_ZOOM)
    );

    renderMoving();
    saveView();
}

function fitView(strokes) {
    const box = strokeBounds(strokes);

    if (!box) {
        return {
            cx: vw / 2 / BASE_ZOOM,
            cy: vh / 2 / BASE_ZOOM,
            scale: BASE_ZOOM,
        };
    }

    const scale = clamp(
        Math.min(
            (vw - 150) / (box.x1 - box.x0),
            (vh - 150) / (box.y1 - box.y0)
        ),
        MIN_ZOOM,
        BASE_ZOOM
    );

    return {
        cx: (box.x0 + box.x1) / 2,
        cy: (box.y0 + box.y1) / 2,
        scale,
    };
}

function updateZoomLabel() {
    $('zoom-level').textContent =
        Math.round(state.view.scale / BASE_ZOOM * 100) + '%';
}

// editor & pages
async function openNotebook(notebook) {
    state.notebook = notebook;
    state.page = null;
    state.redo.clear();

    for (const ctx of Object.values(layers)) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    }

    $('library').hidden = true;
    $('editor').hidden = false;
    $('ed-title').textContent = notebook.name;

    await showPage(clamp(
        notebook.current || 0,
        0,
        notebook.pageIds.length - 1
    ));
}

let pageToken = 0;

async function showPage(index) {
    const notebook = state.notebook;
    const token = ++pageToken;

    finishStroke();
    await flushSave();

    const id = notebook.pageIds[index];

    const page = (await get('pages', id)) || {
        id,
        notebookId: notebook.id,
        template: 'lined',
        strokes: [],
    };

    if (token !== pageToken || notebook !== state.notebook) return;

    stopGlide();
    endGesture();

    state.page = page;
    state.index = index;
    notebook.current = index;

    await put('notebooks', notebook);

    vw = stage.clientWidth;
    vh = stage.clientHeight;

    state.view = page.view ? { ...page.view } : fitView(page.strokes);
    rendered = null;

    resize();
    syncControls();
}

async function addPage() {
    const nb = state.notebook;

    if (!nb || !state.page) return;

    finishStroke();
    await flushSave();

    const page = {
        id: uid(),
        notebookId: nb.id,
        template: state.page.template,
        strokes: [],
    };

    nb.pageIds.splice(state.index + 1, 0, page.id);
    nb.updated = Date.now();

    await tx(['notebooks', 'pages'], 'readwrite', (o) => {
        o('pages').put(page);
        o('notebooks').put(nb);
    });

    await showPage(state.index + 1);
}

async function deletePage() {
    const nb = state.notebook;
    const page = state.page;

    if (!page || nb.pageIds.length < 2) return;

    if (!await ask({
        title: 'delete this page?',
        message: 'its handwriting will be erased. this cannot be undone.',
        ok: 'delete',
    })) return;

    await flushSave();

    nb.pageIds.splice(state.index, 1);
    nb.current = Math.min(state.index, nb.pageIds.length - 1);
    nb.updated = Date.now();

    await tx(['notebooks', 'pages'], 'readwrite', (o) => {
        o('pages').delete(page.id);
        o('notebooks').put(nb);
    });

    await showPage(nb.current);
}

// apple pencil & touch gestures
const PALM_GRACE = 400;
const touches = new Map();

let gesture = null;
let lastPen = -Infinity;
let mousePan = null;
let spaceHeld = false;

const local = (e) => {
    const r = stage.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
};

const accepted = () => [...touches.values()].filter((t) => !t.rejected);

const spread = ([a, b = a]) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
});

let oneFinger = true;

try {
    oneFinger = localStorage.getItem('cmyk-one-finger') !== '0';
} catch {
    /* optional */
}

function startGesture(afterPinch = false) {
    const pair = accepted();

    if (
        !pair.length ||
        pair.length > 2 ||
        state.stroke ||
        (pair.length === 1 && !oneFinger)
    ) return;

    const from = spread(pair);

    gesture = {
        pair,
        from,
        view: { ...state.view },
        anchor: screenToCanvas(from.x, from.y),
        engaged: false,
        travel: 0,
        time: performance.now(),
        trail: [],
        afterPinch,
    };
}

function moveGesture() {
    const now = spread(gesture.pair);
    const { from } = gesture;
    const single = gesture.pair.length === 1;

    gesture.travel = Math.hypot(now.x - from.x, now.y - from.y);

    if (
        !gesture.engaged &&
        gesture.travel < (single ? 10 : 6) &&
        (single || Math.abs(now.d - from.d) < 8)
    ) return;

    gesture.engaged = true;

    const zoom = single ? 1 : now.d / from.d;

    placeView(
        gesture.anchor,
        now.x,
        now.y,
        clamp(gesture.view.scale * zoom, MIN_ZOOM, MAX_ZOOM)
    );

    gesture.trail.push({
        t: performance.now(),
        x: now.x,
        y: now.y,
    });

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

    endGesture(
        !!gesture && (
            performance.now() - gesture.time < 500 ||
            (gesture.pair.length === 1 && gesture.travel < 60)
        )
    );

    for (const t of touches.values()) {
        t.rejected = true;
    }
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

    const a = recent[0];
    const b = recent.at(-1);

    if (b.t - a.t < 8) return;

    let vx = clamp((b.x - a.x) / (b.t - a.t), -4, 4);
    let vy = clamp((b.y - a.y) / (b.t - a.t), -4, 4);

    if (Math.hypot(vx, vy) < 0.25) return;

    const page = state.page;
    let last = now;

    const step = (time) => {
        if (state.page !== page || $('editor').hidden) {
            glideFrame = 0;
            return;
        }

        const dt = clamp(time - last, 0, 40);
        last = time;

        panBy(-vx * dt, -vy * dt);

        const decay = Math.exp(-dt / 300);

        vx *= decay;
        vy *= decay;

        if (Math.hypot(vx, vy) > 0.03) {
            glideFrame = requestAnimationFrame(step);
        } else {
            stopGlide();
        }
    };

    glideFrame = requestAnimationFrame(step);
}

function panBy(dx, dy) {
    state.view = {
        ...state.view,
        cx: state.view.cx + dx / state.view.scale,
        cy: state.view.cy + dy / state.view.scale,
    };

    renderMoving();
}

function toPoint(e) {
    const [x, y] = screenToCanvas(...local(e));

    const pressure = e.pointerType === 'pen'
        ? clamp(e.pressure || 0.05, 0.05, 1)
        : 0.5;

    let tilt = 0;

    if (e.pointerType === 'pen') {
        const fromXY = Math.max(
            Math.abs(e.tiltX || 0),
            Math.abs(e.tiltY || 0)
        ) / 90;

        const fromAltitude = typeof e.altitudeAngle === 'number'
            ? 1 - e.altitudeAngle / (Math.PI / 2)
            : 0;

        tilt = clamp(Math.max(fromXY, fromAltitude), 0, 1);
    }

    return [
        round(x),
        round(y),
        round(pressure),
        round(tilt),
    ];
}

function moveRing(e) {
    const ring = $('eraser-ring');

    if (
        state.tool !== 'eraser' ||
        !state.page ||
        e.pointerType === 'touch'
    ) {
        ring.hidden = true;
        return;
    }

    const [x, y] = local(e);
    const d = SIZES.eraser * state.view.scale;

    Object.assign(ring.style, {
        width: d + 'px',
        height: d + 'px',
        left: x + 'px',
        top: y + 'px',
    });

    ring.hidden = false;
}

stage.addEventListener('pointerdown', (e) => {
    e.preventDefault();

    if (!state.page) return;

    try {
        stage.setPointerCapture(e.pointerId);
    } catch {
        /* optional */
    }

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

    if (e.pointerType === 'pen') {
        lastPen = performance.now();
        rejectTouches();
    } else {
        stopGlide();
    }

    if (
        e.pointerType === 'mouse' &&
        (e.button === 1 || (e.button === 0 && spaceHeld))
    ) {
        mousePan = {
            id: e.pointerId,
            anchor: screenToCanvas(...local(e)),
        };

        return;
    }

    if (state.stroke || (e.pointerType === 'mouse' && e.button !== 0)) return;

    if (
        frame ||
        !rendered ||
        ['cx', 'cy', 'scale'].some((k) => rendered[k] !== state.view[k])
    ) {
        renderNow();
    }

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

    if (e.pointerType === 'pen') {
        lastPen = performance.now();
    }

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

        if (
            Math.hypot(
                point[0] - last[0],
                point[1] - last[1]
            ) < spacing
        ) continue;

        state.stroke.points.push(point);

        drawSegment(
            layers.highlight,
            layers.ink,
            state.stroke,
            state.stroke.points.length - 1
        );
    }
});

function release(e) {
    if (e.pointerType === 'pen') {
        lastPen = performance.now();
    }

    if (touches.has(e.pointerId)) {
        const t = touches.get(e.pointerId);

        touches.delete(e.pointerId);

        if (gesture?.pair.includes(t)) {
            const g = gesture;

            endGesture();

            if (accepted().length) {
                startGesture(g.pair.length === 2);
            } else if (
                e.type === 'pointerup' &&
                g.engaged &&
                g.pair.length === 1 &&
                !g.afterPinch
            ) {
                glide(g.trail);
            }
        }
    }

    if (mousePan?.id === e.pointerId) {
        mousePan = null;
        renderNow();
        saveView();
    }

    if (e.pointerId === state.pointerId) finishStroke();
}

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    stage.addEventListener(type, release);
}

stage.addEventListener('pointerleave', () => {
    $('eraser-ring').hidden = true;
});

function finishStroke() {
    const stroke = state.stroke;

    if (!stroke) return;

    state.stroke = state.pointerId = null;

    drawTail(layers.highlight, layers.ink, stroke);

    state.page.strokes.push(stroke);
    state.page.view = { ...state.view };

    state.redo.delete(state.page.id);

    queueSave(state.page);
    syncControls();
}

stage.addEventListener('wheel', (e) => {
    e.preventDefault();

    stopGlide();

    if (!state.page || state.stroke) return;

    const unit = e.deltaMode === 1 ? 16 : 1;

    let dx = e.deltaX * unit;
    let dy = e.deltaY * unit;

    if (e.ctrlKey || e.metaKey) {
        return zoomAt(
            ...local(e),
            state.view.scale * Math.exp(-clamp(dy, -50, 50) * 0.01)
        );
    }

    if (e.shiftKey && !dx) [dx, dy] = [dy, 0];

    panBy(dx, dy);
    saveView();
}, { passive: false });

for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    stage.addEventListener(type, (e) => {
        e.preventDefault();

        if (!e.touches.length) {
            touches.clear();
            endGesture();
        }
    }, { passive: false });
}

// controls
function syncControls() {
    const nb = state.notebook;
    const page = state.page;

    document.querySelectorAll('.tool-btn').forEach((b) => {
        b.setAttribute('aria-pressed', b.dataset.tool === state.tool);
    });

    if (!nb || !page) return;

    $('undo').disabled = !page.strokes.length;
    $('redo').disabled = !state.redo.get(page.id)?.length;

    $('page-count').textContent = `${state.index + 1} / ${nb.pageIds.length}`;

    $('page-prev').disabled = state.index === 0;
    $('page-next').disabled = state.index === nb.pageIds.length - 1;
}

function undo() {
    if (!state.page?.strokes.length || state.stroke) return;

    const stack = state.redo.get(state.page.id) || [];

    stack.push(state.page.strokes.pop());
    state.redo.set(state.page.id, stack);

    renderNow();
    queueSave(state.page);
    syncControls();
}

function redo() {
    const stack = state.page && state.redo.get(state.page.id);

    if (!stack?.length || state.stroke) return;

    state.page.strokes.push(stack.pop());

    renderNow();
    queueSave(state.page);
    syncControls();
}

document.querySelectorAll('.tool-btn').forEach((b) => {
    b.addEventListener('click', () => {
        state.tool = b.dataset.tool;

        $('eraser-ring').hidden = true;

        closeMenu();
        syncControls();
    });
});

on('template-btn', (anchor) => {
    if (!state.page) return;

    toggleMenu(anchor, [
        { heading: 'template' },
        ...['blank', 'lined', 'dotted', 'grid'].map((t) => ({
            label: t,
            checked: state.page.template === t,
            action: () => {
                state.page.template = t;
                queueSave(state.page);
                renderNow();
            },
        })),
    ]);
});

on('page-more', (anchor) => toggleMenu(anchor, [
    { label: 'new notebook', action: newNotebook },
    { label: 'new folder', action: newFolder },
    '-',
    {
        label: 'one-finger scrolling',
        checked: oneFinger,
        action: () => {
            oneFinger = !oneFinger;

            try {
                localStorage.setItem('cmyk-one-finger', oneFinger ? '1' : '0');
            } catch {
                /* optional */
            }
        },
    },
    ...(state.notebook?.pageIds.length > 1
        ? ['-', { label: 'delete page', action: deletePage }]
        : []),
], 'above'));

document.querySelectorAll('.new-btn').forEach((b) => {
    b.addEventListener('click', () => toggleMenu(b, [
        { label: 'new notebook', action: newNotebook },
        { label: 'new folder', action: newFolder },
    ]));
});

on('undo', undo);
on('redo', redo);

on('page-prev', () => showPage(Math.max(0, state.index - 1)));

on('page-next', () => showPage(
    Math.min(state.notebook.pageIds.length - 1, state.index + 1)
));

on('page-add', addPage);

on('ed-back', () => go(
    state.notebook?.folderId
        ? '#folder/' + state.notebook.folderId
        : ''
));

on('zoom-out', () => zoomAt(
    vw / 2,
    vh / 2,
    state.view.scale / 1.25
));

on('zoom-in', () => zoomAt(
    vw / 2,
    vh / 2,
    state.view.scale * 1.25
));

on('zoom-level', () => zoomAt(
    vw / 2,
    vh / 2,
    BASE_ZOOM
));

on('zoom-fit', () => {
    if (!state.page) return;

    state.view = fitView(state.page.strokes);

    renderNow();
    saveView();
});

on('side-close', () => setSidebar(false));
on('side-open', () => setSidebar(true));
on('side-new-folder', newFolder);

$('scrim').addEventListener('click', () => setSidebar(false));

$('nav-all').addEventListener('click', (e) => {
    e.preventDefault();
    closeSidebarIfNarrow();
    go('');
});

on('export-pdf', (anchor) => {
    const nb = state.notebook;

    if (!nb) return;

    const pdf = {
        orientation: 'auto',
        ruling: false,
        ...nb.pdf,
    };

    const set = async (change) => {
        nb.pdf = { ...pdf, ...change };
        await put('notebooks', nb);
        $('export-pdf').click();
    };

    toggleMenu(anchor, [
        { heading: 'a4 orientation' },
        ...['auto', 'portrait', 'landscape'].map((o) => ({
            label: o === 'auto' ? 'auto (fits drawing)' : o,
            checked: pdf.orientation === o,
            action: () => set({ orientation: o }),
        })),
        '-',
        {
            label: 'include page template',
            checked: pdf.ruling,
            action: () => set({ ruling: !pdf.ruling }),
        },
        {
            label: 'export pdf',
            action: () => exportPDF(pdf),
        },
    ]);
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu();

    if (!state.page || $('dialog').open) return;

    if (e.code === 'Space' && e.target === document.body) {
        e.preventDefault();
        spaceHeld = true;
    }

    const arrow = {
        ArrowLeft: [-80, 0],
        ArrowRight: [80, 0],
        ArrowUp: [0, -80],
        ArrowDown: [0, 80],
    }[e.key];

    if (arrow && !state.stroke) {
        e.preventDefault();
        stopGlide();
        panBy(...arrow);
        saveView();
    }

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
    }

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
    }
});

document.addEventListener('keyup', (e) => {
    if (e.code === 'Space') spaceHeld = false;
});

window.addEventListener('blur', () => {
    spaceHeld = false;
});

// smart pdf export
const A4 = [595.28, 841.89];
const MARGIN = 32;
const MAX_PT_PER_UNIT = 0.6;
const PX_PER_PT = 2.5;

function inkBounds(strokes) {
    const box = strokeBounds(strokes);

    if (!box) return null;

    const scale = Math.min(
        1,
        1600 / Math.max(box.x1 - box.x0, box.y1 - box.y0)
    );

    const w = Math.ceil((box.x1 - box.x0) * scale) + 1;
    const h = Math.ceil((box.y1 - box.y0) * scale) + 1;

    const probe = scratch(w, h);

    composite(
        probe,
        strokes,
        scale,
        -box.x0 * scale,
        -box.y0 * scale
    );

    const data = probe.getImageData(0, 0, w, h).data;

    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (data[(y * w + x) * 4 + 3] < 8) continue;

            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
    }

    if (x1 < 0) return null;

    return {
        x0: box.x0 + x0 / scale,
        y0: box.y0 + y0 / scale,
        x1: box.x0 + (x1 + 1) / scale,
        y1: box.y0 + (y1 + 1) / scale,
    };
}

function renderSheet(page, box, setting) {
    const bw = box.x1 - box.x0;
    const bh = box.y1 - box.y0;

    const orientation = setting.orientation === 'auto'
        ? (bw > bh ? 'landscape' : 'portrait')
        : setting.orientation;

    const [pw, ph] = orientation === 'portrait'
        ? A4
        : [A4[1], A4[0]];

    const fit = Math.min(
        (pw - MARGIN * 2) / bw,
        (ph - MARGIN * 2) / bh,
        MAX_PT_PER_UNIT
    );

    const sheet = scratch(
        Math.round(pw * PX_PER_PT),
        Math.round(ph * PX_PER_PT)
    );

    const scale = fit * PX_PER_PT;

    const ox = (
        (pw - bw * fit) / 2 * PX_PER_PT -
        box.x0 * scale
    );

    const oy = MARGIN * PX_PER_PT - box.y0 * scale;

    if (setting.ruling) {
        drawTemplate(
            sheet,
            page.template || 'blank',
            scale,
            ox,
            oy,
            14
        );
    }

    sheet.setTransform(1, 0, 0, 1, 0, 0);
    sheet.globalCompositeOperation = 'destination-over';
    sheet.fillStyle = '#FFFFFF';
    sheet.fillRect(0, 0, sheet.canvas.width, sheet.canvas.height);
    sheet.globalCompositeOperation = 'source-over';

    composite(sheet, page.strokes, scale, ox, oy);

    return {
        canvas: sheet.canvas,
        format: [pw, ph],
        orientation,
    };
}

let exporting = false;

async function exportPDF(setting) {
    const nb = state.notebook;

    if (!nb || exporting) return;

    if (!window.jspdf) {
        return toast(
            'the pdf library has not loaded. connect once, then reload.',
            5000
        );
    }

    exporting = true;

    try {
        finishStroke();
        await flushSave();

        let doc = null;

        for (let i = 0; i < nb.pageIds.length; i++) {
            toast(
                `preparing page ${i + 1} of ${nb.pageIds.length}…`,
                60000
            );

            await new Promise((r) => setTimeout(r, 20));

            const page = await get('pages', nb.pageIds[i]);
            const box = page && inkBounds(page.strokes);

            if (!box) continue;

            const sheet = renderSheet(page, box, setting);

            if (!doc) {
                doc = new window.jspdf.jsPDF({
                    unit: 'pt',
                    format: sheet.format,
                    orientation: sheet.orientation,
                    compress: true,
                });
            } else {
                doc.addPage(sheet.format, sheet.orientation);
            }

            doc.addImage(
                sheet.canvas.toDataURL('image/jpeg', 0.92),
                'JPEG',
                0,
                0,
                sheet.format[0],
                sheet.format[1],
                undefined,
                'FAST'
            );
        }

        if (!doc) {
            return toast('nothing to export yet. draw something first.');
        }

        $('toast').hidden = true;

        await deliver(
            doc,
            (nb.name.replace(/[\/:*?"<>|]+/g, ' ').trim() || 'notebook') + '.pdf'
        );
    } finally {
        exporting = false;
    }
}

async function deliver(doc, filename) {
    const isIOS =
        /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (
            navigator.platform === 'MacIntel' &&
            navigator.maxTouchPoints > 1
        );

    const file = new File(
        [doc.output('blob')],
        filename,
        { type: 'application/pdf' }
    );

    if (!isIOS || !navigator.canShare?.({ files: [file] })) {
        return doc.save(filename);
    }

    if (!await ask({
        title: 'pdf ready',
        message: `choose “save to files” to keep ${filename}.`,
        ok: 'save or share',
    })) return;

    try {
        await navigator.share({ files: [file] });
    } catch (err) {
        if (err.name !== 'AbortError') doc.save(filename);
    }
}

// startup
async function start() {
    restoreSidebar();

    narrow.addEventListener('change', restoreSidebar);

    db = await openDB();

    window.addEventListener('hashchange', route);

    window.addEventListener('pagehide', () => {
        finishStroke();
        flushSave();
    });

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) return;

        finishStroke();
        flushSave();

        touches.clear();
        endGesture();
    });

    new ResizeObserver(() => {
        closeMenu();

        if (!state.stroke) resize();
    }).observe(stage);

    syncControls();
    route();
}

start().catch(fail);
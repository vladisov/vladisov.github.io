// Murz workstream map. Draws docs/flow/state.json, which scripts/workstreams.py keeps fresh.
const NS = 'http://www.w3.org/2000/svg';
const $ = (id) => document.getElementById(id);
const svg = $('map');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
// The public website shows only the notes, Murz, the experiments and the big steps (scripts/flow_site.py).
// The map and everything about who is working stay on the Hub.
const PUBLIC = 'public' in document.documentElement.dataset;
const COLOR = {
  brain: 'var(--brain)', voice: 'var(--voice)', vision: 'var(--vision)', head: 'var(--head)', parts: 'var(--parts)', firmware: 'var(--firmware)',
  electric: 'var(--electric)', body: 'var(--body-line)', sim: 'var(--sim)', ideas: 'var(--ideas)', ops: 'var(--ops)',
};
const ROW = 92, TOP = 78, LEFT = 176, RIGHT = 56, SEEN_KEY = 'murz-flow-seen';
// Room between gates, in station widths. Wider where more steps wait.
const SPAN = { desk_head: 3.75, first_motor: 1.34, leg_hops: 2.2, v1: 1.4, home: 2.35, fetch: 1.1 };

let state = null;      // latest data
let beat = null;       // when the updater last ran, and which data version it wrote
let story = null;      // plain-language text around the map
let notes = null;      // release notes, facts and clips
let view = null;       // drawn elements, positions and geometry
let tween = 0;
let replaying = false;
let lastFocus = null;
let feedLength = 7;
let notesShown = PUBLIC ? 6 : Infinity;
const expanded = new Set();

const el = (tag, attrs = {}, ...kids) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
};
const html = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k != null));
  return node;
};
const steps = (data) => data.lines.flatMap((line) => line.stops.filter((s) => s.id).map((s) => ({ ...s, line })));
const day = (iso) => new Date(iso.length === 10 ? `${iso}T12:00:00` : iso)
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const isoDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const list = (names) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const lower = (s) => /^[A-Z]{2}|^Murz/.test(s) ? s : s[0].toLowerCase() + s.slice(1);

const moment = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function dueText(due) {
  const today = isoDay(new Date(Date.now()));
  if (due === today) return 'Due today';
  return due < today ? `Was due ${day(due)}` : `Due ${day(due)}`;
}
function statusText(s) {
  if (s.state === 'done') return s.done_at ? `Done ${day(s.done_at)}` : 'Done';
  if (PUBLIC) return 'Not finished yet';
  if (s.state === 'delivery') return s.due ? dueText(s.due) : 'On its way';
  if (s.review) return 'Being reviewed';
  if (s.state === 'moving') return 'Agent working now';
  if (s.state === 'ready') return s.who === 'you' ? 'Your turn' : 'Agents can start';
  return `After ${list(s.waiting_on.map((w) => lower(w.name)))}`;
}
function shortStatus(s) {
  if (s.progress) return `${s.progress.value}% of ${s.progress.target}%`;
  if (s.state === 'waiting') return '';
  const text = statusText(s);
  return text === 'Agents can start' ? 'Can start' : text;  // neighbours are only about 80 px apart
}

// ---------- layout ----------

function layout(data) {
  const width = Math.max(1360, $('map-scroll').clientWidth - 2 * parseFloat(getComputedStyle($('map-scroll')).paddingLeft));
  const today = LEFT + (width - LEFT - RIGHT) * 0.13;
  const total = data.gates.reduce((sum, g) => sum + (SPAN[g.id] ?? 1.2), 0);
  const unit = (width - RIGHT - today) / total;
  const gates = {};
  data.gates.reduce((x, g) => (gates[g.id] = x + (SPAN[g.id] ?? 1.2) * unit), today);

  const x = {}, y = {};
  data.lines.forEach((line, i) => {
    y[line.id] = TOP + ROW * i + 34;
    const done = line.stops.filter((s) => s.state === 'done');
    done.forEach((s, k) => { x[s.id] = LEFT + (today - LEFT) * ((k + 0.5) / (done.length + 0.35)); });
    let from = today, batch = [];
    const place = (to) => {
      batch.forEach((s, k) => { x[s.id] = from + (to - from) * ((k + 1) / (batch.length + 1)); });
      batch = [];
      from = to;
    };
    for (const stop of line.stops) {
      if (stop.gate) place(gates[stop.gate]);
      else if (stop.state !== 'done') batch.push(stop);
    }
    // A stream with no shared gate ends at its own last step.
    if (batch.length) place(today + unit * (batch.length + 1));
    x[`end:${line.id}`] = line.stops.at(-1).gate ? gates[line.stops.at(-1).gate] : x[line.stops.at(-1).id];
    x[`train:${line.id}`] = today;
  });
  return { width, height: TOP + ROW * data.lines.length + 8, today, gates, x, y };
}

function wrap(text, limit) {
  const rows = [''];
  for (const word of text.split(' ')) {
    if (rows.at(-1) && `${rows.at(-1)} ${word}`.length > limit) rows.push(word);
    else rows[rows.length - 1] = `${rows.at(-1)} ${word}`.trim();
  }
  return rows;
}
function textBlock(rows, attrs, step = 14) {
  const node = el('text', attrs);
  rows.forEach((row, i) => {
    const span = el('tspan', { x: 0, dy: i ? step : 0 });
    span.textContent = row;
    node.append(span);
  });
  return node;
}

// ---------- drawing ----------

function sprite(color) {
  // Murz from the side: ears, visor, bent leg and one wheel.
  const spokes = el('g', { class: 'wheel' },
    el('circle', { cx: 0, cy: 0, r: 6, fill: 'var(--ink)' }),
    el('path', { d: 'M-4 0H4M0-4V4', stroke: 'var(--paper)', 'stroke-width': 1.6 }));
  return el('g', { class: 'bob' },
    el('path', { d: 'M-3 -20 L-8 -13 L0 -7', fill: 'none', stroke: 'var(--ink)', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    el('path', { d: 'M-10 -35l2-6 5 5zM1 -36l4-5 3 6z', fill: '#f97316' }),
    el('rect', { x: -13, y: -36, width: 27, height: 17, rx: 5.5, fill: color }),
    el('rect', { x: -4, y: -32.5, width: 17, height: 9, rx: 3.5, fill: '#0c1118' }),
    el('ellipse', { class: 'eye', cx: 1.5, cy: -28, rx: 1.8, ry: 2.4, fill: '#5eead4' }),
    el('ellipse', { class: 'eye', cx: 8.5, cy: -28, rx: 1.8, ry: 2.4, fill: '#5eead4' }),
    el('g', { transform: 'translate(0 -10.5)' }, spokes));
}

function sign(x, label, extra = {}) {
  const rows = wrap(label, 12);
  const w = Math.max(...rows.map((r) => r.length)) * 7.4 + 20, h = rows.length * 15 + 10;
  const text = textBlock(rows, { 'text-anchor': 'middle', y: 17 }, 15);
  return el('g', { class: 'sign', transform: `translate(${x} ${52 - h})`, ...extra }, el('rect', { x: -w / 2, y: 0, width: w, height: h, rx: 4 }), text);
}

function makeStop(s, line) {
  const color = COLOR[line.id];
  const g = el('g', { class: `stop ${s.state}`, tabindex: 0, role: 'button', 'data-id': s.id, 'aria-label': `${line.name}: ${s.name}. ${statusText(s)}` });
  if (s.state === 'done') g.append(el('circle', { class: 'dot', r: 5 }));
  else if (s.state === 'delivery') {
    g.append(el('rect', { class: 'parcel', x: -8.5, y: -8.5, width: 17, height: 17, rx: 2 }), el('path', { class: 'tape', d: 'M-8.5 -2.5H8.5M0 -8.5V-2.5' }));
  } else {
    const open = s.state !== 'waiting';
    if (open) g.append(el('circle', { class: 'ring', r: 11, stroke: color }));
    const dot = el('circle', { class: 'dot', r: open ? 9 : 6.5 });
    if (open) dot.style.stroke = color;
    g.append(dot);
  }
  if (s.state !== 'done') {
    const rows = wrap(s.name, 12);
    const label = el('g', { transform: 'translate(0 27)' }, textBlock(rows, { class: 'halo', 'text-anchor': 'middle', 'font-size': 12.5, 'font-weight': s.state === 'waiting' ? 400 : 700 }));
    const note = shortStatus(s);
    if (note) label.append(textBlock([note], { class: 'muted halo', 'text-anchor': 'middle', 'font-size': 12, y: rows.length * 14 + 1 }));
    g.append(label);
  }
  g.append(el('circle', { class: 'hit', r: 17 }));
  return g;
}

function draw(data) {
  const geo = layout(data);
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${geo.width} ${geo.height}`);
  svg.setAttribute('width', geo.width);
  svg.setAttribute('height', geo.height);
  const rowOf = Object.fromEntries(data.lines.map((l, i) => [l.id, i]));
  const bottom = geo.height - ROW + 6;

  svg.append(el('line', { class: 'guide today', x1: geo.today, x2: geo.today, y1: 52, y2: geo.height - 12 }));
  for (const gate of data.gates) {
    const first = Math.min(...gate.lines.map((l) => rowOf[l]));
    if (first > 0) svg.append(el('line', { class: 'guide', x1: geo.gates[gate.id], x2: geo.gates[gate.id], y1: 52, y2: TOP + ROW * first }));
  }
  svg.append(sign(geo.today, 'Today'));

  view = { data, geo, stops: {}, trains: {}, tracks: {}, x: { ...geo.x } };
  const tracks = el('g'), gates = el('g'), stops = el('g'), trains = el('g'), names = el('g', { id: 'names' });
  names.append(el('rect', { class: 'names-back', x: -40, y: 58, width: LEFT + 28, height: geo.height }));
  for (const line of data.lines) {
    const y = geo.y[line.id], color = COLOR[line.id];
    const badge = el('text', { class: 'badge-letter', x: 15, y: y + 5.5, 'text-anchor': 'middle' });
    badge.textContent = line.letter;
    const name = el('text', { x: 40, y: y - 1, 'font-size': 16, 'font-weight': 700 });
    name.textContent = line.name;
    const count = el('text', { class: 'muted', x: 40, y: y + 16, 'font-size': 12.5 });
    count.textContent = story.lines[line.id].tag;
    names.append(el('g', { class: 'line-name', 'data-line': line.id }, el('circle', { cx: 15, cy: y, r: 15, style: `fill:${color}` }), badge, name, count));

    const t = {
      ahead: el('line', { class: 'track', style: `stroke:${color}` }), core: el('line', { class: 'track-core' }),
      past: el('line', { class: 'track', style: `stroke:${color}` }), pulse: null,
    };
    if (data.activity.some((a) => a.line === line.id)) t.pulse = el('line', { class: 'pulse', style: `stroke:${color}` });
    const group = el('g', { 'data-line': line.id }, t.ahead, t.core, ...(t.pulse ? [t.pulse] : []), t.past);
    tracks.append(group);
    view.tracks[line.id] = t;

    for (const s of line.stops) {
      if (!s.id) continue;
      const node = makeStop(s, line);
      node.dataset.line = line.id;
      stops.append(node);
      view.stops[s.id] = { node, y };
    }
    const working = data.activity.some((a) => a.line === line.id);
    const train = el('g', { class: `train${working ? ' working' : ''}`, 'data-line': line.id }, sprite(color));
    trains.append(train);
    view.trains[line.id] = { node: train, y };
  }
  for (const gate of data.gates) {
    const rows = gate.lines.map((l) => rowOf[l]), x = geo.gates[gate.id];
    const y1 = geo.y[data.lines[Math.min(...rows)].id] - 14, y2 = geo.y[data.lines[Math.max(...rows)].id] + 14;
    const ready = gate.needs.filter((n) => n.done).length;
    const g = el('g', { class: 'gate', tabindex: 0, role: 'button', 'data-id': gate.id, 'aria-label': `${gate.name}. ${ready} of ${gate.needs.length} things ready` },
      el('rect', { class: 'capsule', x: x - 11, y: y1, width: 22, height: y2 - y1, rx: 11 }),
      ...gate.lines.map((l) => el('circle', { class: 'gate-dot', cx: x, cy: geo.y[l], r: 4 })),
      sign(x, gate.name),
      el('rect', { class: 'hit', x: x - 17, y: y1 - 4, width: 34, height: y2 - y1 + 8, rx: 14 }));
    gates.append(g);
  }
  svg.append(tracks, gates, stops, trains, names);
  place(view.x);
  pinNames();
}
// On a narrow window the map scrolls sideways. The line names stay at the left edge.
function pinNames() {
  const x = $('map-scroll').scrollLeft;
  $('names')?.setAttribute('transform', `translate(${x} 0)`);
  svg.classList.toggle('scrolled', x > 4);
  svg.classList.toggle('compact', x > 4 && $('map-scroll').clientWidth < 700);
}

// ---------- envelopes ----------

const PAUSED = () => calm.matches || document.hidden || !view;
// Carry one handoff from the sender's Murz to the receiver's.
function fly(from, to, ms = 1500, scale = 1) {
  if (PAUSED() || from === to || !view.trains[from] || !view.trains[to]) return;
  const mail = el('g', { class: 'mail' }, el('g', { transform: `scale(${scale})` },
    el('rect', { x: -10, y: -7, width: 20, height: 14, rx: 2, style: `stroke:${COLOR[from]}` }), el('path', { d: 'M-9 -5.5 L0 1.5 L9 -5.5', style: `stroke:${COLOR[from]}` })));
  svg.append(mail);
  const start = performance.now(), y1 = view.trains[from].y - 30, y2 = view.trains[to].y - 30;
  const step = (now) => {
    if (!mail.isConnected) return;
    const t = Math.min(1, (now - start) / ms), e = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
    const x = view.at[`train:${from}`] + (view.at[`train:${to}`] - view.at[`train:${from}`]) * e + 22 + Math.sin(Math.PI * t) * 34;
    mail.setAttribute('transform', `translate(${x} ${y1 + (y2 - y1) * e}) rotate(${Math.sin(Math.PI * 2 * t) * 12})`);
    mail.style.opacity = Math.min(1, t * 8, (1 - t) * 8);
    if (t < 1) { requestAnimationFrame(step); return; }
    mail.remove();
    view.trains[to].node.firstChild.animate([{ transform: 'none' }, { transform: 'translateY(-7px)' }, { transform: 'none' }], { duration: 360, easing: 'ease-out' });
  };
  requestAnimationFrame(step);
}
let mapVisible = false, nextMail = 0;
if (svg) new IntersectionObserver(([entry]) => { mapVisible = entry.isIntersecting; }).observe(svg);
setInterval(() => {
  if (!state || !mapVisible || replaying || !$('drawer').hidden) return;
  const lineOf = (role) => state.role_lines[role] || 'ops';
  const routes = state.handoffs.filter((h) => h.status !== 'done').map((h) => [lineOf(h.from), lineOf(h.to)]).filter(([a, b]) => a !== b);
  if (routes.length) fly(...routes[nextMail++ % routes.length], 1900);
}, 2300);

function place(x) {
  view.at = x;
  const { geo } = view;
  const put = (line, x1, x2, y) => { for (const [k, v] of Object.entries({ x1, x2, y1: y, y2: y })) line.setAttribute(k, v); };
  for (const [id, s] of Object.entries(view.stops)) s.node.setAttribute('transform', `translate(${x[id]} ${s.y})`);
  for (const [id, t] of Object.entries(view.trains)) {
    const head = x[`train:${id}`];
    t.node.setAttribute('transform', `translate(${head} ${t.y - 4})`);
    const track = view.tracks[id];
    put(track.past, LEFT, Math.max(LEFT, head), t.y);
    put(track.ahead, LEFT, x[`end:${id}`], t.y);
    put(track.core, LEFT, x[`end:${id}`], t.y);
    if (track.pulse) {
      const next = Math.min(...view.data.lines.find((l) => l.id === id).stops.map((s) => x[s.id]).filter((v) => v > geo.today + 1), x[`end:${id}`]);
      put(track.pulse, head, Math.max(head, next), t.y);
    }
  }
}

function animate(ms, frame, after) {
  cancelAnimationFrame(tween);
  // Hidden tabs get no frames, so go straight to the finished picture.
  if (calm.matches || document.hidden) { frame(1); after?.(); return; }
  const start = performance.now();
  svg.classList.add('rolling');
  const step = (now) => {
    const t = Math.min(1, (now - start) / ms);
    frame(t);
    if (t < 1) tween = requestAnimationFrame(step);
    else { svg.classList.remove('rolling'); after?.(); }
  };
  tween = requestAnimationFrame(step);
}
const ease = (t) => 1 - (1 - t) ** 3;
const glide = (from, to, t) => Object.fromEntries(Object.entries(to).map(([k, v]) => [k, (from[k] ?? v) + (v - (from[k] ?? v)) * t]));

function arrive() {
  const end = { ...view.x };
  const start = { ...end };
  for (const line of view.data.lines) start[`train:${line.id}`] = LEFT;
  animate(1500, (t) => place(glide(start, end, ease(t))));
}

// ---------- replay ----------

function replay() {
  if (replaying || !state) return;
  replaying = true;
  $('replay').disabled = true;
  closeDrawer();
  const { data, geo } = view;
  const end = new Date(data.generated_at).getTime();
  const events = {};
  for (const line of data.lines) {
    const done = line.stops.filter((s) => s.state === 'done');
    // Steps with no recorded date were finished before the ledger began.
    const dated = done.filter((s) => s.done_at).map((s) => ({ at: Date.parse(s.done_at), x: geo.x[s.id] })).sort((a, b) => a.at - b.at);
    let reach = Math.max(LEFT, ...done.filter((s) => !s.done_at).map((s) => geo.x[s.id]));
    events[line.id] = { from: reach, points: dated.map((p) => ({ at: p.at, x: (reach = Math.max(reach, p.x)) })) };
  }
  const closed = data.ledger.closed_at.map((c) => Date.parse(c));
  const begin = Math.min(...closed) - 36e5;
  const doneIds = steps(data).filter((s) => s.state === 'done').map((s) => s.id);
  const moves = data.ledger.moves.map(([at, from, to]) => ({ at: Date.parse(at), from, to })).filter((m) => m.from !== m.to);
  let sent = 0, lastSent = 0;
  animate(14000, (p) => {
    const now = begin + (end - begin) * p;
    const x = { ...geo.x };
    for (const line of data.lines) {
      const { from, points } = events[line.id];
      let prev = { at: begin, x: from }, next = { at: end, x: geo.today };
      for (const q of points) { if (q.at <= now) prev = q; else { next = q; break; } }
      const share = next.at === prev.at ? 1 : Math.min(1, (now - prev.at) / (next.at - prev.at));
      x[`train:${line.id}`] = prev.x + (next.x - prev.x) * share;
    }
    place(x);
    for (const id of doneIds) {
      const line = view.stops[id].node.dataset.line;
      view.stops[id].node.style.opacity = x[id] <= x[`train:${line}`] + 1 ? 1 : 0.25;
    }
    while (moves[sent + 1]?.at <= now) sent++;
    if (performance.now() - lastSent > 90 && moves[sent]?.at <= now && moves[sent].at > now - 54e5) {
      lastSent = performance.now();
      fly(moves[sent].from, moves[sent].to, 750);
      moves[sent].at = 0;
    }
    const count = closed.filter((c) => c <= now).length;
    $('headline').textContent = new Date(now).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    $('subline').textContent = `${count} handoff${count === 1 ? '' : 's'} finished so far`;
  }, () => {
    for (const id of doneIds) view.stops[id].node.style.opacity = '';
    replaying = false;
    $('replay').disabled = false;
    render(state);
  });
}

// ---------- words ----------

function writeHeadline(data) {
  const gate = data.gates.filter((g) => g.state !== 'done')
    .sort((a, b) => (a.earliest || '').localeCompare(b.earliest || '') || data.gates.indexOf(a) - data.gates.indexOf(b))[0];
  if (!gate) {
    $('headline').textContent = 'Murz stands';
    $('subline').textContent = 'Every step on this map is done.';
    return;
  }
  const left = gate.needs.filter((n) => !n.done);
  const parcel = left.find((n) => n.due && n.due === gate.earliest);
  $('headline').textContent = `Next big moment: ${lower(gate.name)}`;
  $('subline').textContent = left.length
    ? `${left.length} of ${gate.needs.length} things still needed.${gate.earliest ? ` Earliest ${day(gate.earliest)}${parcel ? `, when the ${lower(parcel.name)} arrive` : ''}.` : ''}`
    : 'Everything it needs is ready.';
}

function badge(line) {
  const b = html('span', { className: 'badge', textContent: line.letter, title: line.name });
  b.style.background = COLOR[line.id];
  return b;
}
function writeBoards(data) {
  const all = steps(data);
  const approvals = data.approvals.map((a) => html('li', {}, html('button', { type: 'button', className: 'item', onclick: () => openApproval(a) },
    html('span', { className: 'badge yes', textContent: '?' }), html('strong', { textContent: 'Say yes or no to a finished change' }),
    html('span', { className: 'text', textContent: a.text }), html('span', { className: 'note', textContent: `Reviewed and waiting for you since ${day(a.since)}` }))));
  const fill = (id, rows, empty, first = []) => $(id).replaceChildren(...first, ...(rows.length ? rows.map((s) => {
    const note = [s.review ? 'Being reviewed' : s.state === 'moving' ? 'Working on it now' : '', s.unlocks[0] ? `Leads to: ${s.unlocks[0]}` : ''].filter(Boolean).join(' · ');
    const button = html('button', { type: 'button', className: 'item', onclick: () => openStep(s.id) }, badge(s.line),
      html('strong', { textContent: s.state === 'delivery' ? `${s.name}: ${lower(statusText(s))}` : s.name }),
      html('span', { className: 'text', textContent: s.state === 'delivery' ? s.detail : s.how || s.detail }),
      note ? html('span', { className: 'note', textContent: note }) : null);
    return html('li', {}, button);
  }) : first.length ? [] : [html('li', { className: 'empty', textContent: empty })]));
  fill('board-you', all.filter((s) => s.state === 'ready' && s.who === 'you'), 'Nothing needs you right now.', approvals);
  fill('board-agents', all.filter((s) => ['ready', 'moving'].includes(s.state) && s.who === 'agents'), 'Every agent step is waiting on something else.');
  fill('board-mail', all.filter((s) => s.state === 'delivery').sort((a, b) => (a.due || '').localeCompare(b.due || '')), 'Everything ordered has arrived.');
}

// ---------- pictures and clips ----------

function meter(share) {
  const bar = html('span', { className: 'meter' });
  bar.style.setProperty('--share', share);
  return bar;
}
// Clips play only while they are on screen. With reduced motion they wait for a click.
const watcher = new IntersectionObserver((entries) => entries.forEach(({ target: v, isIntersecting }) => (isIntersecting ? v.play().catch(() => {}) : v.pause())), { threshold: .35 });
function clip(name, alt) {
  const v = html('video', { src: `media/${name}.mp4`, poster: `media/${name}.jpg`, muted: true, loop: true, playsInline: true, preload: 'none', controls: calm.matches });
  v.setAttribute('aria-label', alt);
  if (!calm.matches) watcher.observe(v);
  return v;
}
function bars({ title, limit, rows }) {
  const top = Math.max(limit, ...rows.map(([, v]) => v)) * 1.08;
  const plot = html('div', { className: 'plot' }, ...rows.map(([name, value]) => {
    const fill = html('i', { className: value > limit ? 'over' : '' });
    fill.style.setProperty('--share', value / top);
    return html('div', {}, html('span', { textContent: name }), html('b', { textContent: value }), html('div', { className: 'bar' }, fill));
  }));
  plot.style.setProperty('--limit', limit / top);
  return html('div', { className: 'bars-card' }, html('p', { textContent: title }), plot, html('p', { className: 'limit', textContent: `Limit: ${limit}` }));
}

function writeNotes() {
  const letters = Object.fromEntries(state.lines.map((l) => [l.id, l]));
  const more = notes.notes.length > notesShown ? html('button', { type: 'button', className: 'more', textContent: 'Show older notes', onclick: () => {
    const next = notesShown;
    notesShown += 6;
    writeNotes();
    $('note-list').children[next].querySelector('h3').focus({ preventScroll: true });
  } }) : null;
  $('note-list').replaceChildren(...notes.notes.slice(0, notesShown).map((n) => {
    const when = n.when || new Date(`${n.date}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
    const media = n.clip ? clip(n.clip, n.caption) : n.pic ? html('img', { src: `media/${n.pic}.jpg`, alt: n.caption, loading: 'lazy' }) : bars(n.bars);
    return html('article', {}, html('div', { className: 'words' }, html('time', { dateTime: n.date, textContent: when }), html('h3', { textContent: n.title, tabIndex: -1 }), html('p', { textContent: n.text }),
      html('ul', {}, ...n.items.map(([line, text]) => html('li', {}, PUBLIC ? null : badge(letters[line]), html('span', { textContent: text }))))),
    html('figure', {}, media, html('figcaption', { textContent: n.caption })));
  }), ...(more ? [more] : []));
  $('facts').replaceChildren(...notes.facts.map(([lead, text]) => html('div', {}, html('dt', { textContent: lead }), html('dd', { textContent: text }))));
  $('faces').replaceChildren(...notes.faces.map((name, i) => {
    const face = html('i');
    face.style.backgroundPositionY = `${(i / (notes.faces.length - 1)) * 100}%`;
    return html('li', {}, face, html('span', { textContent: name }));
  }));
  $('skills').replaceChildren(...notes.skills.map((s) => html('figure', {}, clip(s.clip, `Simulation. ${s.text}`), html('figcaption', {}, html('strong', { textContent: s.title }), html('span', { textContent: s.text })))));
}

// Dragging turns Murz: the clip holds one full turn, one frame every four degrees.
{
  const box = $('spin'), film = box.querySelector('video'), FRAMES = 90;
  let turn = 0, from = null, shown = false;
  const show = () => {
    const i = ((Math.round(turn) % FRAMES) + FRAMES) % FRAMES;
    film.currentTime = (i + .5) / 25;
    box.setAttribute('aria-valuenow', i * 4);
  };
  const touched = () => { film.pause(); box.classList.add('touched'); };
  box.addEventListener('pointerdown', (e) => { touched(); turn = film.currentTime * 25; from = [e.clientX, turn]; box.setPointerCapture(e.pointerId); });
  box.addEventListener('pointermove', (e) => { if (from) { turn = from[1] - (e.clientX - from[0]) / box.clientWidth * FRAMES; show(); } });
  for (const end of ['pointerup', 'pointercancel']) box.addEventListener(end, () => { from = null; });
  box.addEventListener('keydown', (e) => { const by = { ArrowLeft: -3, ArrowRight: 3 }[e.key]; if (by) { e.preventDefault(); touched(); turn = film.currentTime * 25 + by; show(); } });
  // One turn on its own when it first comes into view, so people see that it moves.
  new IntersectionObserver(([entry]) => { if (entry.isIntersecting && !shown && !calm.matches) { shown = true; film.play().catch(() => {}); } }, { threshold: .6 }).observe(box);
}
if (calm.matches) $('hero').controls = true;
else watcher.observe($('hero'));

// ---------- experiments ----------

const picture = (s) => (s.clip ? clip(s.clip, s.detail) : s.bars ? bars(s.bars) : s.pic ? html('img', { src: `pics/${s.pic}.jpg`, alt: '', width: 640, height: 400, loading: 'lazy' })
  : html('div', { className: 'score' }, ...s.score.map(([name, got, of], i) => {
    const fill = html('i');
    fill.style.setProperty('--share', got / of);
    return html('div', { className: i ? 'other' : '' }, html('span', { textContent: name }), html('b', { textContent: `${got} of ${of}` }), html('div', { className: 'bar' }, fill));
  })));
function writeLab(data) {
  const all = steps(data).filter((s) => s.result);
  $('lab').replaceChildren(...all.reverse().map((s) => html(PUBLIC ? 'div' : 'button', PUBLIC ? { className: 'try' } : { type: 'button', className: 'try', onclick: () => openStep(s.id) },
    picture(s), html('span', { className: `when ${s.state}`, textContent: s.state === 'done' ? `Tried ${day(s.done_at)}` : statusText(s) }),
    html('strong', { textContent: s.name }), s.verdict ? html('span', { className: `verdict ${s.verdict[0]}`, textContent: s.verdict[1] }) : null, html('span', { className: 'text', textContent: s.detail }), html('span', { className: 'result', textContent: s.result }))));
}

// The first time the experiments scroll into view, the cards rise.
new IntersectionObserver(([entry], watch) => {
  if (!entry.isIntersecting || !$('lab').children.length) return;
  watch.disconnect();
  if (calm.matches) return;
  [...$('lab').children].forEach((card, i) => card.animate([{ transform: 'translateY(18px)' }, { transform: 'none' }], { duration: 450, delay: i * 45, easing: 'ease-out', fill: 'backwards' }));
}).observe($('lab'));

// Everything a step or gate still needs, all the way back.
function missing(data, id) {
  const needs = Object.fromEntries([...data.gates.map((g) => [g.id, g.needs.filter((n) => !n.done)]), ...steps(data).map((s) => [s.id, s.waiting_on])]);
  const seen = new Set(), stack = [id];
  while (stack.length) for (const n of needs[stack.pop()] || []) if (!seen.has(n.id)) { seen.add(n.id); stack.push(n.id); }
  return seen;
}

function writeStory(data) {
  const done = new Set([...steps(data), ...data.gates].filter((s) => s.state === 'done').map((s) => s.id));
  $('title').textContent = story.title;
  $('goal').textContent = story.goal;
  $('now').textContent = story.now.filter((n) => (!n.when || done.has(n.when)) && (!n.until || !done.has(n.until))).map((n) => n.text).join(' ');

  const all = steps(data), gateIds = new Set(data.gates.map((g) => g.id));
  const practice = all.find((s) => s.id === story.practice.step);
  const stages = [{ id: practice.id, name: story.practice.name, tag: practice.state === 'done' ? 'Done' : 'Now',
    text: practice.progress ? `Stays up in ${practice.progress.value}% of tests. It needs ${practice.progress.target}%.` : practice.detail,
    share: practice.progress ? practice.progress.value / 100 : 1 }];
  for (const gate of data.gates) {
    const left = missing(data, gate.id);
    const parcels = all.filter((s) => left.has(s.id) && s.state === 'delivery');
    const later = gate.later ?? [...left].some((id) => gateIds.has(id));
    const tag = gate.state === 'done' ? 'Done' : later ? 'Later' : 'Now';
    const text = tag === 'Now' && parcels.length ? `Waiting for the ${list(parcels.map((s) => lower(s.name)))}.${gate.earliest ? ` Due by ${day(gate.earliest)}.` : ''}` : gate.detail;
    stages.push({ id: gate.id, name: gate.name, tag, text, share: gate.needs.filter((n) => n.done).length / gate.needs.length });
  }
  $('journey').replaceChildren(...stages.map((s, i) => html('li', { className: s.tag.toLowerCase() },
    html(PUBLIC ? 'div' : 'button', PUBLIC ? {} : { type: 'button', onclick: () => open(s.id) },
      html('span', { className: 'num', textContent: s.tag === 'Done' ? '✓' : i + 1 }),
      html('span', { className: 'tag', textContent: s.tag }), html('strong', { textContent: s.name }), html('span', { className: 'text', textContent: s.text }),
      s.tag === 'Now' ? meter(s.share) : null))));
  if (!PUBLIC) writeParts(data, all, practice);
}
function writeParts(data, all, practice) {
  const info = Object.fromEntries(all.map((s) => [s.id, s]));
  // Step one lives on a single line, so its checks are that line's own steps.
  const lab = practice.line.stops, first = { name: story.practice.name, state: practice.state, needs: lab.slice(0, lab.findIndex((s) => s.id === practice.id) + 1).map((s) => ({ id: s.id, name: s.name, done: s.state === 'done' })) };
  $('checks').replaceChildren(...[first, ...data.gates].map((gate) => {
    const passed = gate.needs.filter((n) => n.done).length;
    return html('article', {}, html('h3', { textContent: gate.name }),
      html('p', { textContent: gate.state === 'done' ? 'Passed' : `${passed} of ${gate.needs.length} checks passed` }),
      html('ul', {}, ...gate.needs.map((n) => {
        const s = info[n.id];
        const note = n.done ? '' : !s ? 'The step before this one' : s.progress ? `${s.progress.value}% so far` : s.state === 'waiting' ? '' : statusText(s);
        return html('li', { className: n.done ? 'ok' : '' }, html('span', { className: 'mark', textContent: n.done ? '✓' : '○', ariaLabel: n.done ? 'Passed' : 'Not yet' }),
          html('span', {}, link(n.id, n.name), note ? html('small', { textContent: note }) : null));
      })));
  }));

  const column = (title, rows, empty) => html('div', {}, html('h4', { textContent: title }), rows.length ? html('ul', {}, ...rows) : html('p', { className: 'empty', textContent: empty }));
  $('streams').replaceChildren(...data.lines.map((line) => {
    const mine = all.filter((s) => s.line.id === line.id);
    const row = html('article', { id: `part-${line.id}`, className: 'part' },
      html('header', {}, badge(line), html('h3', { textContent: line.name }), html('p', { textContent: story.lines[line.id].goal })),
      column('Done', mine.filter((s) => s.state === 'done').map((s) => html('li', { textContent: s.detail })), 'Nothing yet.'),
      column('Now', mine.filter((s) => ['ready', 'moving', 'delivery'].includes(s.state)).map((s) => html('li', {}, link(s.id, s.name), html('span', { textContent: ` ${statusText(s)}` }))), 'Waiting on other parts.'),
      column('Later', mine.filter((s) => s.state === 'waiting').map((s) => html('li', {}, link(s.id, s.name))), 'Nothing more planned.'));
    return row;
  }));
}

// ---------- news and handoffs ----------

const role = (id) => story.roles[id] || id;
const roleColor = (id) => COLOR[state?.role_lines[id] || 'ops'];
function ago(iso) {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 6e4));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.round(min / 60)} h ago`;
  return day(iso);
}
const ICON = {
  asked: 'M3 5h14v10H3zM3 5l7 6 7-6', finished: 'M4 10l4 4 8-8', working: 'M10 4v6l4 3M10 3a7 7 0 1 0 .01 0',
  message: 'M3 4h14v9H9l-4 4v-4H3z', change: 'M6 3v14M14 9v8M6 7c0 4 8 1 8 6', merged: 'M4 10l4 4 8-8', tests: 'M4 10l4 4 8-8', step: 'M4 10l4 4 8-8',
};
const SAID = { CLAIM: 'started something new.', HANDOFF: 'handed work over.', PR_READY: 'has a change ready to review.', REVIEW: 'shared a review.', BLOCKED: 'is stuck and needs help.' };
const SAID_OF_CHANGE = { CLAIM: 'started on a change', PR_READY: 'has a change ready', REVIEW: 'reviewed a change' };
const ENDED = { approved: 'approved a change', fixes: 'asked for fixes' };
function news(e) {
  if (e.kind === 'asked') return [e.from === e.to ? `${role(e.from)} left a note` : `${role(e.from)} asked ${role(e.to)}`, e.text];
  if (e.kind === 'working') return [`${role(e.to)} is working on it`, e.text];
  if (e.kind === 'finished') return [`${role(e.to)} finished`, e.text];
  if (e.kind === 'message') {
    const who = nameOf(e.who);
    if (!e.about_change) return [who, e.text || SAID[e.intent] || 'posted an update.'];
    return [`${who} ${(e.intent !== 'PR_READY' && ENDED[e.verdict]) || SAID_OF_CHANGE[e.intent] || 'posted about a change'}`, e.text];
  }
  if (e.kind === 'change') return ['New change to review', e.text];
  if (e.kind === 'merged') return ['Change accepted', e.text];
  if (e.kind === 'tests') return ['GitHub', { success: 'All automatic tests passed.', failure: 'Some automatic tests failed.' }[e.text] || "The automatic tests didn't finish."];
  return ['Done', e.text];
}
function writeFeed(data) {
  $('feed').replaceChildren(...data.feed.slice(0, feedLength).map((e) => {
    const [lead, text] = news(e);
    const icon = el('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' }, el('path', { d: e.kind === 'tests' && e.text !== 'success' ? 'M5 5l10 10M15 5L5 15' : ICON[e.kind] }));
    icon.style.color = e.to ? roleColor(e.to) : 'var(--ink)';
    const row = html('button', { type: 'button', onclick: () => (e.ref ? openHandoff(e.ref) : openNews(e)) }, icon,
      html('span', {}, html('strong', { textContent: lead }), html('span', { textContent: text })), html('time', { dateTime: e.at, textContent: ago(e.at) }));
    const item = html('li', {}, row);
    item.dataset.flip = `feed-${e.id}`;
    return item;
  }));
  $('more').hidden = data.feed.length <= feedLength;
}

// ---------- right now ----------

const since = (seconds) => ago(new Date(seconds * 1000).toISOString());
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// This part refreshes every few seconds. Touch the page only when something reads differently.
function swap(id, ...nodes) {
  const next = document.createElement('div');
  next.append(...nodes);
  if ($(id).innerHTML !== next.innerHTML) $(id).replaceChildren(...next.childNodes);
}
function concerns(live) {
  const out = [], now = Date.now() / 1000, { studio, pi } = live.services;
  const goTo = (id) => () => $(id).scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth' });
  if (state.approvals.length) out.push([`${count(state.approvals.length, 'finished change')} ${state.approvals.length === 1 ? 'waits' : 'wait'} for your yes or no`, goTo('turn')]);
  if (live.site?.problem) out.push(['The public website could not be updated', goTo('machines')]);
  if (studio === false) out.push(['The Studio is not running', goTo('machines')]);
  if (pi?.struggling || pi?.temp >= 80) out.push(["The robot's computer is too hot or short of power", goTo('machines')]);
  for (const [name, at] of [['Discord', live.sources.discord], ['GitHub', live.sources.pulls]]) if (at && now - at > 900) out.push([`${name} can't be reached, so news may be missing`, goTo('machines')]);
  const tests = state.feed.find((e) => e.kind === 'tests');
  if (tests && tests.text !== 'success') out.push(['The last full test run failed', () => openNews(tests)]);
  for (const s of steps(state)) if (s.state === 'delivery' && s.due && s.due < isoDay(new Date(now * 1000))) out.push([`${s.name}: ${count(Math.round((new Date(isoDay(new Date(now * 1000))) - new Date(s.due)) / 864e5), 'day')} late`, () => openStep(s.id)]);
  const stuck = state.handoffs.filter((h) => quiet(state, h)).length;
  if (stuck) out.push([`${count(stuck, 'handoff')} without news for over a day`, goTo('handoffs')]);
  return out;
}
// The card already carries the name, so "Antigravity asked for fixes" becomes "Asked for fixes".
function report(e) {
  const [lead, text] = news(e), rest = lead.replace(nameOf(e.who), '').trim();
  return rest ? `${rest[0].toUpperCase()}${rest.slice(1)}. ${text}` : `${text[0].toUpperCase()}${text.slice(1)}`;
}
// The agents on this Mac, then everyone who works from their own. To add a person, name their Mac under "people" in story.json.
const agents = () => ['agy', 'codex', 'opus', ...Object.keys(story.people)];
const nameOf = (who) => story.agents[who] || story.people[who] || 'A collaborator';
function writeLive() {
  const live = beat?.live;
  if (!live || !state) return;
  const heard = {};
  for (const e of state.feed) if (e.kind === 'message') heard[e.who] ??= e;
  const worries = concerns(live);
  swap('alerts', ...(worries.length ? worries.map(([text, onclick]) => html('li', {}, html('button', { type: 'button', textContent: text, onclick }))) : [html('li', { className: 'fine', textContent: 'Nothing needs attention.' })]));

  swap('agents', ...agents().map((who) => {
    const a = live.agents[who], said = heard[who];
    const status = a ? (a.working ? 'Working now' : a.worked ? `Last worked ${since(a.worked)}` : 'Quiet for a day') : who in story.people ? 'Works on another Mac, so only reports show here' : "Can't tell right now";
    const robot = el('svg', { viewBox: '-18 -44 38 46', class: `sprite${a?.working ? ' working' : ''}`, 'aria-hidden': 'true' }, sprite(a?.working ? 'var(--ok)' : 'var(--muted)'));
    return html('article', { className: a?.working ? 'busy' : '' }, robot, html('h3', { textContent: nameOf(who) }),
      html('p', { className: 'status', textContent: a?.working && a.chats.length ? `${status} in ${list(a.chats)}` : status }),
      said ? html('button', { type: 'button', onclick: () => openNews(said) }, html('time', { textContent: `Last report, ${ago(said.at)}` }), html('span', { textContent: report(said) })) : html('p', { className: 'none', textContent: 'No report lately.' }));
  }));
  writePulse(live);

  const { areas, older } = live.unsaved || { areas: [], older: 0 };
  swap('unsaved', ...(areas.length ? areas.map((a) => html('li', {}, badge(state.lines.find((l) => l.id === a.line)), html('button', { type: 'button', textContent: a.what, onclick: () => openFiles(a) }), html('span', { textContent: `${count(a.files.length, 'file')}, ${since(a.at)}` }))) : [html('li', { className: 'none', textContent: live.unsaved ? 'Nothing right now.' : "Can't tell right now." })]),
    ...(older ? [html('li', { className: 'none', textContent: `${count(older, 'older file is', 'older files are')} also waiting.` })] : []));

  const { studio, pi } = live.services, plugged = Object.entries(pi?.parts || {}), missing = plugged.filter(([, on]) => !on).map(([name]) => name);
  const fact = (name, ok, text) => html('li', { className: ok == null ? '' : ok ? 'good' : 'bad' }, html('strong', { textContent: name }), html('span', { textContent: text }));
  const checked = (at) => (at ? `Checked ${since(at)}` : 'Not reached yet');
  const near = (at) => (at ? Date.now() / 1000 - at < 900 : null);
  swap('machines',
    ...(state.activity.length ? [fact('Running now', true, list(state.activity.map((a, i) => (i ? lower(a.text) : a.text))))] : []),
    fact("Robot's computer", pi?.up ? !(pi.struggling || pi.temp >= 80) : null, !pi ? 'Unknown' : !pi.up ? "Can't tell from this Mac right now" : pi.monitor ? `On, ${Math.round(pi.temp)} °C, ${Math.round(pi.memory)}% of its memory used` : 'On'),
    ...(pi?.test ? [fact('Running on it', true, pi.test.of ? `A speed test, part ${pi.test.step} of ${pi.test.of}` : 'A speed test')] : []),
    ...(plugged.length ? [fact('Plugged into it', missing.length ? null : true, missing.length ? `Not yet: ${list(missing)}` : list(plugged.map(([name]) => name)))] : []),
    fact('Studio', studio ?? null, studio == null ? 'Unknown' : studio ? 'Running' : 'Not running'),
    fact('Discord', near(live.sources.discord), checked(live.sources.discord)), fact('GitHub', near(live.sources.pulls), checked(live.sources.pulls)),
    fact('Public website', live.site?.problem ? false : live.site?.at ? true : null, live.site?.problem ? 'Not updated, it needs a look' : live.site?.at ? `Updated ${since(live.site.at)}` : 'Not updated yet'),
    fact('Main project', null, live.saved?.at ? `Last saved ${since(live.saved.at)}, ${count(live.saved.count, 'time')} in 24 hours` : live.saved ? 'Nothing saved in 24 hours' : 'Unknown'));

  // On the map, the Murz of every line whose files are changing starts to move.
  const active = new Set([...state.activity.map((a) => a.line), ...areas.filter((a) => Date.now() / 1000 - a.at < 600).map((a) => a.line)]);
  for (const [id, t] of Object.entries(view?.trains || {})) t.node.classList.toggle('working', active.has(id));
}
function writePulse(live) {
  const end = Date.now() / 1000, start = end - 86400, at = (t) => `${Math.max(0, Math.min(100, ((t - start) / 864))).toFixed(2)}%`;
  const lane = (e) => (e.kind === 'message' ? e.who : 'project');
  const recent = state.feed.filter((e) => Date.parse(e.at) / 1000 > start && e.kind !== 'step');
  const hours = [];
  const tick = new Date(Date.now());
  tick.setMinutes(0, 0, 0);
  for (let i = 0; i < 24; i++, tick.setHours(tick.getHours() - 1)) if (tick.getHours() % 6 === 0) hours.push(new Date(tick));
  const row = (id, name) => html('div', { className: 'lane-row' }, html('span', { className: 'lane-name', textContent: name }), html('div', { className: 'lane-track' },
    ...(live.history[id] || []).map(([a, b]) => { const bar = html('i'); bar.style.left = at(a); bar.style.width = `max(3px, ${((b - Math.max(a, start)) / 864).toFixed(2)}%)`; return bar; }),
    ...recent.filter((e) => lane(e) === id).map((e) => {
      const words = news(e).join(': '), mark = html('button', { type: 'button', title: `${ago(e.at)}. ${words}`, ariaLabel: words, onclick: () => (e.ref ? openHandoff(e.ref) : openNews(e)) });
      mark.style.left = at(Date.parse(e.at) / 1000);
      return mark;
    })));
  const axis = html('div', { className: 'lane-row axis', ariaHidden: 'true' }, html('span', { className: 'lane-name' }), html('div', { className: 'lane-track' }, ...hours.map((h) => {
    const label = html('span', { textContent: h.getHours() === 0 ? 'Midnight' : h.getHours() === 12 ? 'Noon' : h.toLocaleTimeString('en-US', { hour: 'numeric' }) });
    label.style.left = at(h / 1000);
    return label;
  }), html('b', { textContent: 'Now' })));
  swap('pulse', ...agents().map((who) => row(who, nameOf(who))), row('project', 'Handoffs, GitHub'), axis);
}
function openFiles(area) {
  openDrawer([html('div', { className: 'stream', textContent: `Last changed ${since(area.at)}` }), html('h2', { id: 'drawer-title', textContent: area.what }),
    html('p', { textContent: 'These files are being changed on this Mac. They reach the main project when an agent saves them.' }), html('h3', { textContent: 'Files' }), html('p', { className: 'raw', textContent: area.files.join('\n') })]);
}

const LANES = [['open', 'Ready to pick up'], ['in_progress', 'Being worked on'], ['hold', 'On hold'], ['done', 'Finished']];
// A handoff is on hold while the step it belongs to waits for a delivery or another step.
const blockers = (data, h) => steps(data).find((s) => s.state === 'waiting' && s.tickets.some((t) => t.id === h.id))?.waiting_on || [];
const laneOf = (data, h) => (h.status !== 'done' && blockers(data, h).length ? 'hold' : h.status);
const quiet = (data, h) => ['open', 'in_progress'].includes(laneOf(data, h)) && Date.now() - Date.parse(h.updated_at) > 864e5;
function writeHandoffs(data) {
  const all = data.handoffs, count = (lane) => all.filter((h) => laneOf(data, h) === lane).length;
  const stuck = all.filter((h) => quiet(data, h)).length;
  $('handoff-line').textContent = `When one agent needs something from another, it leaves a handoff. ${count('open')} are ready to pick up, ${count('in_progress')} are being worked on, ${count('hold')} are on hold and ${data.ledger.closed_today} were finished today.${stuck ? ` ${stuck} should be moving but ${stuck > 1 ? "haven't" : "hasn't"} in over a day.` : ''}`;

  const days = data.ledger.days.slice(-7), top = Math.max(...days.map((d) => d.closed), 1);
  $('days').replaceChildren(html('figcaption', { textContent: 'Finished each day' }), html('div', { className: 'bars' }, ...days.map((d, i) => {
    const bar = html('i');
    bar.style.height = `${Math.max(3, (d.closed / top) * 72)}px`;
    return html('div', { className: i === days.length - 1 ? 'today' : '', title: `${day(d.date)}: ${d.closed} finished, ${d.opened} new` }, html('b', { textContent: d.closed }), bar, html('span', { textContent: day(d.date) }));
  })));

  $('lanes').replaceChildren(...LANES.map(([status, title]) => {
    const rows = all.filter((h) => laneOf(data, h) === status);
    if (status !== 'done') rows.sort((a, b) => (b.priority === 'high') - (a.priority === 'high') || b.updated_at.localeCompare(a.updated_at));
    const shown = expanded.has(status) ? rows : rows.slice(0, 5);
    const lane = html('section', { className: `lane ${status}` }, html('h3', { textContent: title }, html('span', { textContent: rows.length })),
      html('div', {}, ...shown.map((h) => {
        const who = html('span', { className: 'route' }, dot(h.from), role(h.from), html('i', { textContent: '→' }), dot(h.to), role(h.to));
        const meta = [h.priority === 'high' && status !== 'done' ? 'Important' : '', status === 'done' ? `Finished ${ago(h.updated_at)}` : status === 'hold' ? `Waiting for: ${list(blockers(data, h).map((b) => lower(b.name) + (b.due ? `, ${lower(dueText(b.due))}` : '')))}` : quiet(data, h) ? `No news since ${day(h.updated_at)}` : `Updated ${ago(h.updated_at)}`].filter(Boolean).join(' · ');
        const card = html('button', { type: 'button', className: `card${quiet(data, h) ? ' quiet' : ''}`, onclick: () => openHandoff(h.id) }, who,
          html('span', { className: 'what', textContent: h.plain || h.title }), html('span', { className: 'meta', textContent: meta }));
        card.dataset.flip = `card-${h.id}`;
        return card;
      })));
    if (rows.length > 5) lane.append(html('button', { type: 'button', className: 'more', textContent: expanded.has(status) ? 'Show fewer' : `Show all ${rows.length}`, onclick: () => { expanded.has(status) ? expanded.delete(status) : expanded.add(status); glideTo(() => writeHandoffs(state)); } }));
    return lane;
  }));
}
function dot(id) {
  const d = html('i', { className: 'dot' });
  d.style.background = roleColor(id);
  return d;
}

// Re-render, then let every row and card travel from where it was to where it is now.
function glideTo(render) {
  const old = new Map([...document.querySelectorAll('[data-flip]')].map((n) => [n.dataset.flip, n.getBoundingClientRect()]));
  render();
  if (calm.matches || document.hidden || !old.size) return;
  for (const node of document.querySelectorAll('[data-flip]')) {
    const was = old.get(node.dataset.flip), is = node.getBoundingClientRect();
    if (!was) {
      node.animate([{ opacity: 0, transform: 'translateY(-14px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 500, easing: 'cubic-bezier(.2,.9,.3,1.2)' });
      continue;
    }
    const dx = was.left - is.left, dy = was.top - is.top;
    if (Math.abs(dx) + Math.abs(dy) < 2) continue;
    const far = Math.abs(dx) > 40;
    if (far) node.style.zIndex = 3;
    node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: far ? 1100 : 550, easing: 'cubic-bezier(.3,.8,.2,1)' }).onfinish = () => { node.style.zIndex = ''; };
  }
}

function openHandoff(id) {
  const h = state.handoffs.find((row) => row.id === id);
  if (!h) return;
  const status = LANES.find(([lane]) => lane === laneOf(state, h))[1];
  openDrawer([html('div', { className: 'stream' }, dot(h.from), role(h.from), ' → ', dot(h.to), role(h.to)),
    html('h2', { id: 'drawer-title', textContent: h.plain || h.title }),
    html('p', { className: 'status', textContent: `${status}. Asked ${ago(h.created_at)}, last update ${ago(h.updated_at)}.` }),
    ...(h.note ? [html('h3', { textContent: h.status === 'done' ? 'How it ended' : 'Latest note from the agent' }), html('p', { className: 'raw', textContent: h.note })] : []),
    html('h3', { textContent: `Original request (${h.id})` }), html('p', { className: 'raw', textContent: `${h.title}. ${h.details}` }),
    ...(h.refs.length ? [html('h3', { textContent: 'Files' }), html('p', { className: 'raw', textContent: h.refs.join(', ') })] : [])]);
}
function openNews(e) {
  const [lead, text] = news(e);
  openDrawer([html('div', { className: 'stream', textContent: `${e.kind === 'message' ? 'Discord' : 'Project news'} · ${ago(e.at)}` }), html('h2', { id: 'drawer-title', textContent: `${lead}: ${text}` }),
    ...(e.raw ? [html('h3', { textContent: 'Original message' }), html('p', { className: 'raw', textContent: e.raw })] : [])]);
}

function openApproval(a) {
  openDrawer([html('div', { className: 'stream', textContent: 'Waiting for your decision' }), html('h2', { id: 'drawer-title', textContent: a.text }),
    html('p', { textContent: `It passed review on ${day(a.since)}. Tell any agent to merge it, or say what you want changed.` }),
    ...(a.url ? [html('p', {}, html('a', { href: a.url, target: '_blank', rel: 'noopener', textContent: 'Read the change on GitHub' }))] : [])]);
}

function freshness() {
  if (!state) return;
  if (PUBLIC) { $('live').textContent = `Updated ${ago(beat.at)}`; return; }
  const age = (Date.now() - Date.parse(beat.at)) / 1000;
  const live = age < 60;
  $('live').classList.toggle('on', live);
  const busy = agents().filter((who) => beat.live?.agents[who]?.working).map(nameOf);
  const now = [...(busy.length ? [`${list(busy)} ${busy.length > 1 ? 'are' : 'is'} working`] : []), ...state.activity.map((a) => a.text)];
  $('live').textContent = live ? ['Live', ...now].join(' · ')
    : `Last updated ${moment(beat.at)}. The updater is not running.`;
}

// ---------- drawer ----------

function openDrawer(children) {
  const box = $('drawer');
  if (box.hidden) lastFocus = document.activeElement;
  box.replaceChildren(html('button', { type: 'button', className: 'close', textContent: 'Close', onclick: closeDrawer }), ...children.filter(Boolean));
  box.hidden = false;
  box.querySelector('.close').focus();
}
function closeDrawer() {
  if ($('drawer').hidden) return;
  $('drawer').hidden = true;
  spotlight(null);
  lastFocus?.focus?.();
}
const link = (id, name) => html('button', { type: 'button', textContent: name, onclick: () => open(id) });
const open = (id) => (state.gates.some((g) => g.id === id) ? openGate(id) : openStep(id));

function openStep(id) {
  const s = steps(state).find((row) => row.id === id);
  const kids = [html('div', { className: 'stream' }, badge(s.line), s.line.name),
    html('h2', { id: 'drawer-title', textContent: s.name }),
    html('p', { className: 'status', textContent: s.state === 'waiting' ? 'Waiting on another step' : statusText(s) }),
    html('p', { textContent: s.detail })];
  if (s.result) kids.push(html('h3', { textContent: 'What we learned' }), html('p', { textContent: s.result }), picture(s));
  if (s.progress) kids.push(html('p', { textContent: `Best so far: ${s.progress.survived} of 400 tests survived (${s.progress.value}%). The goal is ${s.progress.target}%.` }));
  if (s.how && s.state !== 'done') kids.push(html('h3', { textContent: 'What to do' }), html('p', { textContent: s.how }));
  if (s.waiting_on.length) {
    kids.push(html('h3', { textContent: 'Waiting on' }), html('ul', {}, ...s.waiting_on.map((w) => html('li', {}, link(w.id, w.name), w.due ? html('span', { textContent: lower(dueText(w.due)) }) : null))));
  }
  if (s.unlocks.length && s.state !== 'done') kids.push(html('h3', { textContent: 'Leads to' }), html('p', { textContent: s.unlocks[0] }));
  if (s.tickets.length) {
    kids.push(html('h3', { textContent: 'Handoffs behind this step' }), html('ul', { className: 'tickets' }, ...s.tickets.map((t) => {
      const known = state.handoffs.find((h) => h.id === t.id);
      return html('li', {}, known ? html('button', { type: 'button', textContent: known.plain || t.title, onclick: () => openHandoff(t.id) }) : html('span', { textContent: t.title }));
    })));
  }
  if (s.who === 'agents' && ['ready', 'moving'].includes(s.state)) {
    const copy = html('button', { type: 'button', className: 'copy', textContent: 'Copy a prompt for an agent' });
    copy.onclick = async () => {
      const ids = s.tickets.filter((t) => t.status !== 'done').map((t) => t.id);
      const text = `Take the ${s.line.role} role in the Murz repo. Read AGENTS.md, CONTEXT.md and your role skill first.\nGoal: ${s.name}. ${s.detail} ${s.how || ''}\n${ids.length ? `Tickets: ${ids.join(', ')}. ` : ''}Run scripts/overlap_detector.py, post a CLAIM, do the work, verify it, then close the ticket with the evidence.`;
      try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied'; }
      catch { copy.replaceWith(html('p', { textContent: text })); }
    };
    kids.push(copy);
  }
  openDrawer(kids);
  spotlight(id);
}
function openGate(id) {
  const gate = state.gates.find((g) => g.id === id);
  openDrawer([html('div', { className: 'stream', textContent: 'Several parts needed together' }),
    html('h2', { id: 'drawer-title', textContent: gate.name }),
    html('p', { className: 'status', textContent: gate.state === 'done' ? 'Done' : `${gate.needs.filter((n) => n.done).length} of ${gate.needs.length} ready${gate.earliest ? `. Earliest ${day(gate.earliest)}` : ''}` }),
    html('p', { textContent: gate.detail }), html('h3', { textContent: 'What it needs' }),
    html('ul', {}, ...gate.needs.map((n) => html('li', {}, html('span', { className: 'mark', textContent: n.done ? '✓' : '○', ariaLabel: n.done ? 'Ready' : 'Not ready' }), link(n.id, n.name), n.due ? html('span', { textContent: lower(dueText(n.due)) }) : null)))]);
  spotlight(id);
}

// Fade everything a step or gate does not depend on.
function spotlight(id) {
  for (const node of svg.querySelectorAll('.dim')) node.classList.remove('dim');
  if (!id) return;
  const keep = missing(state, id).add(id);
  for (const node of svg.querySelectorAll('.stop, .gate')) if (!keep.has(node.dataset.id)) node.classList.add('dim');
}

// ---------- updates ----------

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 9000);
}
function announce(before, data) {
  const stepWas = Object.fromEntries(steps(before).map((s) => [s.id, s.state]));
  const finished = steps(data).filter((s) => s.state === 'done' && stepWas[s.id] && stepWas[s.id] !== 'done');
  const known = Object.fromEntries(before.handoffs.map((h) => [h.id, h.status]));
  const fresh = data.handoffs.filter((h) => !known[h.id] && h.status !== 'done');
  const closed = data.handoffs.filter((h) => h.status === 'done' && known[h.id] && known[h.id] !== 'done');
  for (const h of fresh) fly(data.role_lines[h.from] || 'ops', data.role_lines[h.to] || 'ops', 2600, 1.7);
  if (finished.length) toast(`Step done: ${list(finished.map((s) => s.name))}`);
  else if (closed.length) toast(`${role(closed[0].to)} finished: ${closed[0].plain || closed[0].title}`);
  else if (fresh.length) toast(`${role(fresh[0].from)} asked ${role(fresh[0].to)}: ${fresh[0].plain || fresh[0].title}`);
}
function sinceLastVisit(data) {
  let old = null;
  const now = { at: new Date().toISOString(), steps: Object.fromEntries(steps(data).map((s) => [s.id, s.state])) };
  try {
    old = JSON.parse(localStorage.getItem(SEEN_KEY));
    localStorage.setItem(SEEN_KEY, JSON.stringify(now));
  } catch { return; }
  if (!old?.at) return;
  const later = (iso) => Date.parse(iso) > Date.parse(old.at);
  const done = data.handoffs.filter((h) => h.status === 'done' && later(h.updated_at)).length;
  const asked = data.handoffs.filter((h) => later(h.created_at)).length;
  const won = steps(data).filter((s) => s.state === 'done' && old.steps[s.id] && old.steps[s.id] !== 'done').map((s) => lower(s.name));
  const parts = [won.length ? `finished ${list(won)}` : '', done ? `${done} handoff${done > 1 ? 's' : ''} finished` : '', asked ? `${asked} new one${asked > 1 ? 's' : ''}` : ''].filter(Boolean);
  $('since').hidden = !parts.length;
  $('since').textContent = `Since you last looked (${ago(old.at)}): ${list(parts)}.`;
}
const signature = (d) => JSON.stringify([d.lines, d.gates, d.activity, d.approvals]);

function render(data) {
  draw(data);
  writeStory(data);
  writeHeadline(data);
  writeBoards(data);
  writeLab(data);
  writeFeed(data);
  writeHandoffs(data);
}
function show(data) {
  const before = state, from = view?.x;
  state = data;
  if (PUBLIC) { writeNotes(); writeStory(data); writeLab(data); return; }
  if (replaying) return;
  if (!before) {
    writeNotes();
    render(data);
    $('replay').disabled = false;
    sinceLastVisit(data);
    // When the map is wider than the screen, open it at today.
    const box = $('map-scroll');
    if (box.scrollWidth > box.clientWidth) box.scrollLeft = view.geo.today - (box.clientWidth < 700 ? 90 : LEFT + 50);
    arrive();
    return;
  }
  if (signature(before) === signature(data)) glideTo(() => { writeFeed(data); writeHandoffs(data); });
  else {
    glideTo(() => render(data));
    const to = { ...view.x };
    animate(1100, (t) => place(glide(from, to, ease(t))));
  }
  announce(before, data);
}
async function refresh() {
  const load = async (name) => {
    const res = await fetch(`${name}.json`, { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status);
    return res.json();
  };
  try {
    story ??= await load('story');
    notes ??= await load('notes');
    const latest = await load('beat');
    const stale = latest.version !== beat?.version;
    beat = latest;
    if (stale) show(await load('state'));
    if (!PUBLIC) writeLive();
    freshness();
  } catch {
    if (state) freshness();
    else {
      $('goal').textContent = PUBLIC ? 'This page could not load. Please try again in a few minutes.' : 'No map data yet';
      if (!PUBLIC) $('now').textContent = 'Start the updater in the project folder: uv run python scripts/workstreams.py watch';
      $('live').textContent = 'Not running';
    }
  }
}

// ---------- input ----------

$('theme')?.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('starlight-theme', next); } catch {}
});
if (PUBLIC) setInterval(freshness, 60000);
else {
  svg.addEventListener('click', (e) => {
    const name = e.target.closest?.('.line-name');
    if (name) $(`part-${name.dataset.line}`).scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth' });
  });
  const target = (event) => event.target.closest?.('.stop, .gate');
  svg.addEventListener('click', (e) => { const t = target(e); if (t && !replaying) open(t.dataset.id); });
  svg.addEventListener('keydown', (e) => { const t = target(e); if (t && !replaying && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(t.dataset.id); } });
  svg.addEventListener('pointermove', (e) => {
    const t = target(e), tip = $('tip');
    tip.hidden = !t;
    if (!t) return;
    tip.textContent = t.getAttribute('aria-label');
    tip.style.left = `${Math.min(e.clientX + 14, innerWidth - 270)}px`;
    tip.style.top = `${e.clientY + 18}px`;
  });
  svg.addEventListener('pointerleave', () => { $('tip').hidden = true; });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  $('replay').addEventListener('click', replay);
  let resizing;
  $('map-scroll').addEventListener('scroll', pinNames, { passive: true });
  addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(() => { if (state && !replaying) draw(state); }, 150); });
  $('more').addEventListener('click', () => { feedLength = 30; glideTo(() => writeFeed(state)); });
  // Keep "5 min ago" honest while nothing changes.
  setInterval(() => { if (state && !replaying) { writeFeed(state); writeHandoffs(state); } }, 60000);
  setInterval(refresh, 5000);
}
refresh();

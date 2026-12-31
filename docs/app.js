import { scenarios } from './scenarios.js';

const $ = (id) => document.getElementById(id);
const canvas = $('tree');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

let scenario = scenarios.find(({ id }) => `#${id}` === location.hash) ?? scenarios[0];
let version = 'broken';
let worker = null;
let timelines = [];
let root = null;
let chosen = 0;
let grown = 1;
/** True when every order is drawn, so "all of them break" is a fact. */
let everything = false;

/* ---------- Running ---------- */

function run() {
  worker?.terminate();
  worker = new Worker('worker.js', { type: 'module' });
  const slow = setTimeout(() => {
    worker.terminate();
    fail('That took too long. Is there an endless loop?');
  }, 15_000);
  worker.onmessage = ({ data }) => {
    clearTimeout(slow);
    if (data.error) fail(data.error);
    else show(data);
  };
  worker.onerror = (event) => {
    clearTimeout(slow);
    fail(event.message || 'The code could not run.');
  };
  $('run').classList.remove('changed');
  worker.postMessage({ source: $('source').value, reduce: $('reduce').checked });
}

function fail(message) {
  timelines = [];
  root = null;
  $('verdict').textContent = 'This code didn’t run';
  $('verdict').className = 'bad';
  $('detail').textContent = message;
  $('outcome').textContent = '';
  $('lanes').replaceChildren();
  $('slider').disabled = $('next').disabled = true;
  draw();
}

function show({ timelines: all, complete, failures, simplest }) {
  timelines = all;
  everything = complete && !$('reduce').checked;
  root = grow(all);
  const count = all.length.toLocaleString('en');
  $('verdict').className = failures ? 'bad' : 'good';
  $('verdict').textContent = failures
    ? `${failures.toLocaleString('en')} of ${count} ${all.length === 1 ? 'timeline breaks' : 'timelines break'}`
    : all.length === 1 ? 'The only timeline is fine'
    : all.length === 2 ? 'Both timelines are fine'
    : `All ${count} timelines are fine`;
  $('detail').textContent = [
    failures && everything ? 'Red lines are past saving: whatever happens next, it ends badly.' : '',
    !failures && version === 'fixed' ? scenario.fix : '',
    $('reduce').checked ? 'Orders that must end the same way as one drawn here are left out.' : '',
    complete ? '' : `There are more than ${count}, so this is only part of the picture.`,
  ].filter(Boolean).join(' ');
  $('slider').max = all.length;
  $('slider').disabled = all.length < 2;
  $('next').disabled = failures === 0;
  const start = all.findIndex(({ schedule }) => schedule === simplest);
  choose(start >= 0 ? start : Math.max(0, all.findIndex(({ failed }) => failed)));
  animate();
}

/* ---------- The tree ---------- */

/** Merge timelines that begin the same way. */
function grow(all) {
  const top = { children: new Map(), depth: 0, leaves: 0, failed: 0 };
  let deepest = 1;
  all.forEach(({ schedule, failed }, index) => {
    let node = top;
    const path = [top];
    for (const pick of schedule.split(' ').filter(Boolean)) {
      if (!node.children.has(pick)) node.children.set(pick, { children: new Map(), depth: node.depth + 1, leaves: 0, failed: 0 });
      node = node.children.get(pick);
      path.push(node);
    }
    deepest = Math.max(deepest, node.depth);
    node.y = index;
    all[index].path = path;
    for (const step of path) {
      step.leaves++;
      if (failed) step.failed++;
    }
  });
  const place = (node) => {
    const below = [...node.children.values()];
    below.forEach(place);
    if (below.length) node.y = (below[0].y + below.at(-1).y) / 2;
  };
  place(top);
  top.deepest = deepest;
  return top;
}

function layout() {
  const { clientWidth: width, clientHeight: height } = canvas;
  const rows = timelines.length;
  return {
    width,
    height,
    x: (node) => 10 + (node.depth / root.deepest) * (width - 20),
    y: (node) => (rows === 1 ? height / 2 : 10 + (node.y / (rows - 1)) * (height - 20)),
  };
}

function draw() {
  const ratio = devicePixelRatio || 1;
  const { clientWidth, clientHeight } = canvas;
  canvas.width = clientWidth * ratio;
  canvas.height = clientHeight * ratio;
  if (!root) return;
  const pen = canvas.getContext('2d');
  pen.scale(ratio, ratio);
  const style = getComputedStyle(canvas);
  const color = (name) => {
    pen.strokeStyle = 'transparent';
    canvas.style.color = `var(${name})`;
    return style.color;
  };
  const colors = { lucky: color('--lucky'), unlucky: color('--unlucky'), open: color('--muted'), ink: color('--ink') };
  const { x, y } = layout();
  const reach = grown * root.deepest;
  const thin = Math.max(0.6, Math.min(2, 160 / timelines.length));

  const edge = (from, to) => {
    const middle = (x(from) + x(to)) / 2;
    pen.beginPath();
    pen.moveTo(x(from), y(from));
    pen.bezierCurveTo(middle, y(from), middle, y(to), x(to), y(to));
    pen.stroke();
  };
  const visit = (node) => {
    for (const child of node.children.values()) {
      if (child.depth > reach + 1) continue;
      pen.globalAlpha = Math.min(1, reach + 1 - child.depth) * 0.8;
      pen.strokeStyle = child.failed === 0 ? colors.lucky : child.failed === child.leaves ? colors.unlucky : colors.open;
      pen.lineWidth = child.failed === child.leaves ? thin * 1.4 : thin;
      edge(node, child);
      visit(child);
    }
  };
  visit(root);

  if (grown < 1) return;
  pen.globalAlpha = 1;
  const { path, failed } = timelines[chosen];
  pen.strokeStyle = colors.ink;
  pen.lineWidth = 3;
  for (let at = 1; at < path.length; at++) edge(path[at - 1], path[at]);
  pen.fillStyle = failed ? colors.unlucky : colors.lucky;
  pen.beginPath();
  pen.arc(x(path.at(-1)), y(path.at(-1)), 6, 0, Math.PI * 2);
  pen.fill();
}

let frame = 0;
function animate() {
  cancelAnimationFrame(frame);
  if (calm || document.hidden) {
    grown = 1;
    draw();
    return;
  }
  const start = performance.now();
  const tick = (now) => {
    grown = Math.min(1, Math.max(0, now - start) / 700);
    draw();
    if (grown < 1) frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}

/* ---------- One timeline ---------- */

function choose(index) {
  chosen = index;
  const { trace, failed, path } = timelines[index];
  $('slider').value = index + 1;
  $('slider').setAttribute('aria-valuetext', `Timeline ${index + 1}, ${failed ? 'breaks' : 'fine'}`);
  $('which').textContent = `Timeline ${(index + 1).toLocaleString('en')}`;
  $('outcome').textContent = failed ?? 'This one works out.';
  $('outcome').className = failed ? 'bad' : 'good';

  const tasks = [];
  for (const timeline of timelines) for (const step of timeline.trace) tasks[step.taskIndex] ??= step.task;
  const row = (cells, tag = 'td') => {
    const line = document.createElement('tr');
    for (const cell of cells) {
      const box = document.createElement(tag);
      box.append(...[cell].flat());
      line.append(box);
    }
    return line;
  };
  const lines = [row(['', ...tasks.map((name) => name ?? '')], 'th')];
  // The first step after which no timeline ends well.
  const lost = failed && everything ? path.findIndex((node) => node.failed === node.leaves) : -1;
  trace.forEach((step, at) => {
    const line = row([
      String(at + 1),
      ...tasks.map((_, task) => {
        if (task !== step.taskIndex) return '';
        const result = document.createElement('b');
        result.textContent = step.result && ` → ${step.result}`;
        return [step.label, result];
      }),
    ]);
    if (lost >= 0 && at + 1 >= lost) line.className = 'lost';
    lines.push(line);
    if (at + 1 === lost && lost < trace.length) {
      const note = document.createElement('tr');
      note.className = 'note lost';
      const box = document.createElement('td');
      box.colSpan = tasks.length + 1;
      box.textContent = 'No way back: from here, every order breaks.';
      note.append(box);
      lines.push(note);
    }
  });
  $('lanes').replaceChildren(...lines);
}

function pick(index) {
  cancelAnimationFrame(frame);
  grown = 1;
  choose(index);
  draw();
}

/* ---------- Controls ---------- */

function load() {
  $('story').textContent = scenario.story;
  $('source').value = scenario[version];
  for (const name of ['broken', 'fixed']) $(name).setAttribute('aria-pressed', String(name === version));
  for (const button of $('scenarios').children) button.setAttribute('aria-current', String(button.dataset.id === scenario.id));
  run();
}

for (const item of scenarios) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = item.title;
  button.dataset.id = item.id;
  button.onclick = () => {
    scenario = item;
    version = 'broken';
    history.replaceState(null, '', `#${item.id}`);
    load();
  };
  $('scenarios').append(button);
}
addEventListener('hashchange', () => {
  scenario = scenarios.find(({ id }) => `#${id}` === location.hash) ?? scenario;
  version = 'broken';
  load();
});
for (const name of ['broken', 'fixed'])
  $(name).onclick = () => {
    version = name;
    load();
  };
$('run').onclick = run;
$('reduce').onchange = run;
$('source').oninput = () => $('run').classList.add('changed');
$('source').onkeydown = (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) run();
};
$('slider').oninput = () => pick(Number($('slider').value) - 1);
$('next').onclick = () => {
  for (let step = 1; step <= timelines.length; step++) {
    const index = (chosen + step) % timelines.length;
    if (timelines[index].failed) return pick(index);
  }
};
canvas.onpointerdown = canvas.onpointermove = (event) => {
  if (!root || (event.type === 'pointermove' && event.pointerType !== 'mouse' && !event.buttons)) return;
  const share = (event.offsetY - 10) / (canvas.clientHeight - 20);
  const index = Math.round(share * (timelines.length - 1));
  pick(Math.max(0, Math.min(timelines.length - 1, index)));
};
new ResizeObserver(draw).observe(canvas);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', draw);
load();

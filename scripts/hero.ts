// Draws docs/hero.svg from a real run, so the picture in the README is true.
import { writeFileSync } from 'node:fs';
// @ts-expect-error: plain JavaScript, shared with the demo page
import { compile, scenarios } from '../docs/scenarios.js';
import { explore } from '../src/index.ts';

interface Node { children: Map<string, Node>; depth: number; y: number; leaves: number; failed: number }
const node = (depth: number): Node => ({ children: new Map(), depth, y: 0, leaves: 0, failed: 0 });
const root = node(0);
let count = 0;
let deepest = 0;
const { failures } = await explore(compile(scenarios[0].broken), {
  reduce: false,
  keepGoing: true,
  onTimeline: ({ schedule, failure }) => {
    let at = root;
    const path = [root];
    for (const pick of schedule.split(' ')) {
      let next = at.children.get(pick);
      if (!next) at.children.set(pick, (next = node(at.depth + 1)));
      path.push((at = next));
    }
    at.y = count++;
    deepest = Math.max(deepest, at.depth);
    for (const step of path) {
      step.leaves++;
      if (failure) step.failed++;
    }
  },
});

const x = (n: Node) => Math.round(560 + (n.depth / deepest) * 670);
const y = (n: Node) => Math.round((40 + (n.y / (count - 1)) * 560) * 10) / 10;
const place = (n: Node): void => {
  const below = [...n.children.values()];
  below.forEach(place);
  if (below.length) n.y = (below[0]!.y + below.at(-1)!.y) / 2;
};
place(root);
const lines: string[] = [];
const draw = (from: Node): void => {
  for (const to of from.children.values()) {
    const color = to.failed === 0 ? '#3fc4a8' : to.failed === to.leaves ? '#ff7a5c' : '#9aa7bf';
    const middle = (x(from) + x(to)) / 2;
    lines.push(`<path stroke="${color}" d="M${x(from)} ${y(from)}C${middle} ${y(from)} ${middle} ${y(to)} ${x(to)} ${y(to)}"/>`);
    draw(to);
  }
};
draw(root);

writeFileSync(
  new URL('../docs/hero.svg', import.meta.url),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 640" width="1280" height="640" role="img" aria-label="Three people buy the last ticket. ${failures} of ${count} possible orders sell it twice or more.">
<rect width="1280" height="640" fill="#10151f"/>
<g fill="none" stroke-width="2.4">${lines.join('')}</g>
<g font-family="Helvetica Neue, Helvetica, Arial, sans-serif" fill="#e6ebf5">
<text x="56" y="190" font-size="64" font-weight="700" letter-spacing="-2">unlucky</text>
<text x="56" y="262" font-size="30">One ticket. Three buyers.</text>
<text x="56" y="304" font-size="30">${count} ways it can play out.</text>
<text x="56" y="346" font-size="30" fill="#ff7a5c">${failures} of them oversell.</text>
<text x="56" y="452" font-size="21" fill="#9aa7bf">Your tests saw one of these lines.</text>
</g>
</svg>
`,
);

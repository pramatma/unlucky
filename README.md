# unlucky

**Your async code isn't correct. It's just been lucky.**

unlucky runs your async JavaScript in *every possible order* and shows you the one that breaks it.

[![One ticket and three buyers: a tree of all 66 possible orders, 60 of which sell the ticket more than once](docs/hero.svg)](https://pramatma.github.io/unlucky/)

**[Try it in your browser](https://pramatma.github.io/unlucky/)**: six classic bugs, each with its fix. The code is editable.

[![CI](https://github.com/pramatma/unlucky/actions/workflows/ci.yml/badge.svg)](https://github.com/pramatma/unlucky/actions/workflows/ci.yml)
![No runtime dependencies](https://img.shields.io/badge/runtime_dependencies-0-0b7f6b)
![MIT licence](https://img.shields.io/badge/licence-MIT-152036)

## The problem

This passes every test you write for it:

```js
async function buy() {
  const left = await tickets.get();
  if (left > 0) await tickets.set(left - 1);
}
```

Then two people press Buy at the same moment, and you sell one ticket twice. Your tests ran one order. Production runs all of them, sooner or later.

## What unlucky does

```js
import { check } from 'unlucky';

await check((world) => {
  const tickets = world.value('tickets', 1);
  let sold = 0;

  const buy = async () => {
    const left = await tickets.get();
    if (left > 0) {
      await tickets.set(left - 1);
      sold++;
    }
  };

  world.task('Asha', buy);
  world.task('Ben', buy);

  return () => {
    if (sold > 1) throw new Error(`sold ${sold} tickets, had 1`);
  };
});
```

It fails every time, and tells you exactly how it happened:

```
Broken rule: sold 2 tickets, had 1

     Asha               │  Ben
     ─────────────────  │  ─────────────────
  1  read tickets → 1   │
  2                     │  read tickets → 1
  3                     │  write tickets = 0
  4  write tickets = 0  │

  Interruptions needed: 1 (no simpler timeline fails this way)
  Run it again: replay(scenario, '0.1 1.1 1.2 0.2')
```

- **Every order, not random ones.** When `check` passes, no order of those steps breaks your rule.
- **The simplest failure.** It looks for the timeline with the fewest interruptions, so there is less to read.
- **Repeatable.** Each failure has a short schedule that replays it exactly.
- **Finds deadlocks**, and says who is waiting for whom.
- **Explores failures too.** `world.choose('network', ['fine', 'reply lost'])` tries both.
- **Small.** No runtime dependencies. Works in Node and in browsers, with any test runner.

## Install

unlucky is not on npm yet. Install it from GitHub:

```bash
npm install --save-dev github:pramatma/unlucky
```

It needs Node 20 or later.

## Test your real code

Your code does not need to know about unlucky. Pass it a fake database and `wrap` it: every method call becomes a moment when another task may cut in.

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from 'unlucky';
import { withdraw } from './wallet.js';

test('two withdrawals at once', () =>
  check((world) => {
    const store = new MemoryAccounts({ balance: 100 });
    const accounts = world.wrap('accounts', store, { reads: ['balance'] });

    world.task('phone', () => withdraw(accounts, 30));
    world.task('laptop', () => withdraw(accounts, 50));

    return () => assert.equal(store.now, 20);
  }));
```

There is a complete version in [`examples/wallet.test.ts`](examples/wallet.test.ts).

## API

### Running

| Function | What it does |
| --- | --- |
| `check(scenario, options?)` | Tries every order. Throws a readable report if one fails, or if `maxRuns` was reached first |
| `explore(scenario, options?)` | The same, but returns the result instead of throwing |
| `replay(scenario, schedule)` | Runs one timeline again |
| `report(result)` | The table shown above, as text |
| `mermaid(failure)` | The failing timeline as a Mermaid diagram, which GitHub draws in issues and pull requests |

| Option | Default | Meaning |
| --- | --- | --- |
| `maxRuns` | 100,000 | Stop after this many timelines |
| `maxSteps` | 1,000 | Longest timeline allowed, to catch endless loops |
| `reduce` | `true` | Skip orders that cannot end differently from one already tried |
| `simplify` | `true` | After a failure, look for one with fewer interruptions |
| `keepGoing` | `false` | Count every failure instead of stopping at the first (`explore` only) |
| `onTimeline` | | Called with every finished timeline |

### Inside a scenario

The scenario runs once per timeline, so create all state inside it. Return a function to check the result at the end.

| Method | What it is |
| --- | --- |
| `world.task(name, fn)` | Something that runs at the same time as the other tasks |
| `world.value(name, initial)` | Shared state, with `get`, `set`, an atomic `update`, and `peek` for checks |
| `world.mutex(name)` | A lock, with `lock`, `unlock` and `hold(fn)` |
| `world.signal(name)` | Lets one task `wait` until another has called `send` |
| `world.step(label, fn, touches?)` | Your own uninterruptible step. `touches` is `{ reads, writes }`, lists of names |
| `world.choose(label, options)` | Tries every option |
| `world.wrap(name, object, { reads })` | Turns every method of an object into a step |
| `world.always(label, fn)` | A rule that must hold after every step, not only at the end |

## How it works

**Taking control.** JavaScript only switches tasks at an `await`. Every unlucky step returns a promise that stays pending until the explorer picks it. The explorer resolves one, lets all promise callbacks finish, then picks again. That turns timing into a plain list of choices.

**Trying everything.** Promises cannot be rewound, so each timeline runs from the start. A depth-first search changes the last choice that still has something left to try, until nothing is left.

**Skipping repeats.** The number of orders explodes, but most are the same story told differently: if two neighbouring steps touch different things, swapping them changes nothing. unlucky uses *sleep sets* (Godefroid, 1996) to run one of each such group:

| Scenario | Possible orders | Run in full | Dropped early |
| --- | ---: | ---: | ---: |
| 3 tasks, 2 private steps each | 90 | 1 | 8 |
| 3 tasks, 2 private steps, then 1 shared | 1,680 | 6 | 14 |
| 4 tasks, 2 private steps each | 2,520 | 1 | 26 |
| 4 tasks, 2 private steps, then 1 shared | 369,600 | 24 | 90 |

Run `npm run bench` to get this table yourself.

**Checking the checker.** A tool that skips orders had better skip the right ones. The tests generate 300 random programs out of reads, writes, locks and choices, run each with and without skipping, and require exactly the same set of outcomes and deadlocks.

## Limits

- **It only sees its own steps.** Timers, network calls and real databases are outside its control, and it tells you when a task is stuck waiting for one. A very short timer can finish before it looks, and then it goes unnoticed. Test with fakes.
- **Shared state must go through a step.** If two tasks change a plain variable that also decides what happens next, unlucky may skip an order that matters. Use `world.value`, or pass `reduce: false`.
- **It models your fake, not your database.** Real isolation levels can behave in ways that a simple fake does not.
- **Keep scenarios small.** Two or three tasks with a few steps each find most bugs. Beyond that, the number of orders grows very quickly.

## Related work

- [Coyote](https://github.com/microsoft/coyote) does this for C#, and [Loom](https://github.com/tokio-rs/loom) for Rust.
- [fast-check](https://github.com/dubzzz/fast-check) has a scheduler that tries *random* orders in JavaScript. It suits larger scenarios that cannot be covered completely.

## Contributing

You need Node 22.18 or later, which runs TypeScript directly.

```bash
npm ci
npm test
npm run typecheck
npm run site    # rebuild the library used by the demo page in docs/
npm run deploy  # maintainers: publish the committed docs/ folder to the gh-pages branch
```

Bug reports are welcome, above all a scenario where `check` passes and should not. A new classic bug for the demo is a good first contribution: add it to [`docs/scenarios.js`](docs/scenarios.js), and the tests check that it breaks and that its fix holds.

## Licence

[MIT](LICENSE)

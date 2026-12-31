import assert from 'node:assert/strict';
import { explore } from '../src/index.ts';

const PROGRAMS = 75;
/** Brute force has to finish too, so skip programs with more orders than this. */
const MOST_ORDERS = 2_000;
/** How many steps each kind of action takes. */
const STEPS = [1, 1, 1, 3, 1, 5];

/**
 * Make random programs out of reads, writes, locks and choices, and check that
 * the reduced search reaches exactly the outcomes that brute force does.
 */
export async function compareWithBruteForce(seed: number): Promise<void> {
  const random = (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >>> 8) % below;
  };
  const makePlan = () =>
    Array.from({ length: 2 + random(2) }, () =>
      Array.from({ length: 1 + random(3) }, () => ({ kind: random(6), on: random(2), other: random(2) })),
    );
  type Plan = ReturnType<typeof makePlan>;

  let saved = 0;
  let failing = 0;
  for (let program = 0; program < PROGRAMS; program++) {
    let plan = makePlan();
    while (orders(plan) > MOST_ORDERS) plan = makePlan();
    const all = await outcomes(plan, false);
    const reduced = await outcomes(plan, true);
    assert.deepEqual(reduced.seen, all.seen, JSON.stringify(plan));
    assert.ok(reduced.runs <= all.runs);
    saved += all.runs - reduced.runs;
    if (all.failures) failing++;
  }
  assert.ok(saved > 1_000, `reduction saved only ${saved} timelines`);
  assert.ok(failing >= 5, `only ${failing} programs could deadlock`);

  function orders(plan: Plan): number {
    let total = 0;
    let count = 1;
    for (const actions of plan) {
      const steps = actions.reduce((sum, { kind }) => sum + STEPS[kind]!, 0);
      for (let step = 1; step <= steps; step++) count = (count * ++total) / step;
      count *= 2 ** actions.filter(({ kind }) => kind === 4).length;
    }
    return count;
  }

  async function outcomes(plan: Plan, reduce: boolean) {
    const seen = new Set<string>();
    let state = () => '';
    const { complete, runs, failures } = await explore(
      (world) => {
        const values = [world.value('x', 0), world.value('y', 0)];
        const locks = [world.mutex('m'), world.mutex('n')];
        const memory = plan.map(() => 1);
        plan.forEach((actions, t) =>
          world.task(`t${t}`, async () => {
            for (const { kind, on, other } of actions) {
              const value = values[on]!;
              if (kind === 0) {
                const got = await value.get();
                memory[t] = memory[t]! * 10 + got;
              }
              if (kind === 1) await value.set(memory[t]! + t);
              if (kind === 2) await value.update((n) => n * 2 + t + 1);
              if (kind === 3) await locks[on]!.hold(() => value.update((n) => n + 3));
              if (kind === 4) memory[t]! += await world.choose('coin', [0, 5]);
              if (kind === 5) await locks[on]!.hold(() => locks[other]!.hold(() => value.set(memory[t]!)));
            }
          }),
        );
        state = () => JSON.stringify([values.map((value) => value.peek()), memory]);
      },
      {
        reduce,
        keepGoing: true,
        simplify: false,
        // Equivalent orders can list the stuck tasks in a different order, so sort them.
        onTimeline: ({ failure }) =>
          seen.add(state() + (failure ? failure.message.slice(0, -1).split('. ').sort().join() : '')),
      },
    );
    assert.equal(complete, true);
    return { seen: [...seen].sort(), runs, failures };
  }
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, explore, mermaid, replay, report, UnluckyError, type Scenario } from '../src/index.ts';

const lastTicket: Scenario = (world) => {
  const tickets = world.value('tickets', 1);
  let sold = 0;
  for (const name of ['Asha', 'Ben'])
    world.task(name, async () => {
      const left = await tickets.get();
      if (left > 0) {
        await tickets.set(left - 1);
        sold++;
      }
    });
  return () => assert.ok(sold <= 1, `sold ${sold} tickets, had 1`);
};

test('finds a lost update, with one interruption', async () => {
  const { ok, failure } = await explore(lastTicket);
  assert.equal(ok, false);
  assert.equal(failure?.kind, 'broken-rule');
  assert.equal(failure.message, 'sold 2 tickets, had 1');
  assert.equal(failure.interruptions, 1);
  assert.equal(failure.simplest, true);
});

test('an atomic update is fine in every order', async () => {
  const result = await check((world) => {
    const count = world.value('count', 0);
    for (const name of ['a', 'b', 'c']) world.task(name, () => count.update((n) => n + 1));
    return () => assert.equal(count.peek(), 3);
  });
  assert.equal(result.runs, 6);
  assert.equal(result.complete, true);
});

test('without reduction it runs exactly every interleaving', async () => {
  const steps = (tasks: number, each: number): Scenario => (world) => {
    for (let t = 0; t < tasks; t++)
      world.task(`t${t}`, async () => {
        for (let s = 0; s < each; s++) await world.step(`s${s}`, undefined, { writes: [`own${t}`] });
      });
  };
  // (tasks × each)! / (each!)^tasks
  for (const [tasks, each, expected] of [[2, 3, 20], [3, 2, 90], [2, 5, 252], [4, 2, 2520]] as const) {
    const all = await explore(steps(tasks, each), { reduce: false });
    assert.equal(all.runs, expected);
    // These tasks share nothing, so one order stands for all of them.
    assert.equal((await explore(steps(tasks, each))).runs, 1);
  }
});

test('finds a deadlock and says who waits for what', async () => {
  const { failure } = await explore((world) => {
    const a = world.mutex('account A');
    const b = world.mutex('account B');
    world.task('Asha', () => a.hold(() => b.hold(() => {})));
    world.task('Ben', () => b.hold(() => a.hold(() => {})));
  });
  assert.equal(failure?.kind, 'deadlock');
  assert.match(failure.message, /Asha waits for account B, held by Ben/);
  assert.match(failure.message, /Ben waits for account A, held by Asha/);
});

test('choose tries every option', async () => {
  const seen = new Set<string>();
  const result = await explore(
    (world) => {
      let got = '';
      world.task('t', async () => {
        got = (await world.choose('network', ['ok', 'timeout'])) + (await world.choose('disk', [1, 2, 3]));
      });
      return () => void seen.add(got);
    },
  );
  assert.equal(result.runs, 6);
  assert.equal(seen.size, 6);
});

test('replay repeats a failure exactly', async () => {
  const { failure } = await explore(lastTicket);
  const again = await replay(lastTicket, failure!.schedule);
  assert.deepEqual(again.trace, failure!.trace);
  assert.equal(again.failure?.message, failure!.message);
  await assert.rejects(replay(lastTicket, '7.7'), /does not fit/);
});

test('wrap runs real code unchanged', async () => {
  class Repo {
    #balance = 100;
    async read() {
      return this.#balance;
    }
    async write(value: number) {
      this.#balance = value;
    }
  }
  const withdraw = async (repo: Pick<Repo, 'read' | 'write'>, amount: number) => {
    const balance = await repo.read();
    if (balance >= amount) await repo.write(balance - amount);
  };
  const { failure } = await explore((world) => {
    const real = new Repo();
    const repo = world.wrap('repo', real, { reads: ['read'] });
    world.task('phone', () => withdraw(repo, 30));
    world.task('laptop', () => withdraw(repo, 50));
    return async () => assert.equal(await real.read(), 20);
  });
  assert.equal(failure?.kind, 'broken-rule');
  assert.ok(failure.trace.some((step) => step.label === 'repo.write(70)'));
});

test('always catches a state that is repaired by the end', async () => {
  const { failure } = await explore((world) => {
    const a = world.value('a', 50);
    const b = world.value('b', 50);
    world.task('move', async () => {
      await a.update((n) => n - 10);
      await b.update((n) => n + 10);
    });
    world.always('money is never missing', () => assert.equal(a.peek() + b.peek(), 100));
  });
  assert.equal(failure?.kind, 'broken-rule');
  assert.equal(failure.trace.length, 1);
});

test('signals let one task wait for another', async () => {
  await check((world) => {
    const ready = world.signal<string>('ready');
    let got = '';
    world.task('waits', async () => void (got = await ready.wait()));
    world.task('sends', () => ready.send('hello'));
    return () => assert.equal(got, 'hello');
  });
});

test('steps in parallel inside one task are explored too', async () => {
  const seen = new Set<string>();
  await check((world) => {
    const log: string[] = [];
    world.task('t', () => Promise.all(['a', 'b', 'c'].map((name) => world.step(name, () => void log.push(name)))));
    return () => void seen.add(log.join(''));
  });
  assert.equal(seen.size, 6);
});

test('explains things it cannot control', async () => {
  // Not a real timer: on a slow machine a short one can finish before anyone looks.
  const outside = await explore((world) => {
    world.task('t', () => new Promise(() => {}));
  });
  assert.equal(outside.failure?.kind, 'uncontrolled');

  let runs = 0;
  await assert.rejects(
    explore((world) => {
      runs++;
      for (const name of ['a', 'b']) world.task(name, () => world.step(`run ${runs}`));
    }),
    /did not do the same thing twice/,
  );

  const endless = await explore((world) => {
    world.task('t', async () => {
      for (;;) await world.step('spin');
    });
  }, { maxSteps: 20 });
  assert.equal(endless.failure?.kind, 'endless');
});

test('a task may catch an error thrown by a step', async () => {
  await check((world) => {
    let caught = '';
    world.task('t', () =>
      world.step('boom', () => { throw new Error('no'); }).catch((error: Error) => void (caught = error.message)),
    );
    return () => assert.equal(caught, 'no');
  });
  const { failure } = await explore((world) => {
    world.task('t', () => world.step('boom', () => { throw new Error('no'); }));
  });
  assert.equal(failure?.kind, 'task-error');
});

test('check throws a readable report, and refuses to pass unfinished', async () => {
  await assert.rejects(check(lastTicket), (error: unknown) => {
    assert.ok(error instanceof UnluckyError);
    assert.match(error.message, /Asha\s+│\s+Ben/);
    assert.match(error.message, /replay\(scenario, '/);
    assert.match(mermaid(error.failure), /^sequenceDiagram\n {2}participant T0 as Asha/);
    assert.equal(error.message, report(error.result));
    return true;
  });
  await assert.rejects(
    check((world) => {
      for (const name of ['a', 'b', 'c']) world.task(name, () => world.step('x'));
    }, { maxRuns: 2 }),
    /there are more to try/,
  );
});

test('misuse gets a clear message', async () => {
  await assert.rejects(explore(() => {}), /no tasks/);
  await assert.rejects(explore((world) => { world.value('x', 1); world.mutex('x'); }), /Two things are called "x"/);
  await assert.rejects(explore((world) => { void world.value('x', 1).get(); }), /outside a task/);
  const peeked = await explore((world) => {
    const x = world.value('x', 1);
    world.task('t', () => x.peek());
  });
  assert.match(peeked.failure!.message, /inside a task/);
});

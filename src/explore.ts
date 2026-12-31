import { report } from './report.ts';
import { run, type Pick, type Run, type Scenario } from './run.ts';
import type { Failure, Options, Result, Timeline } from './types.ts';
import type { Op, World } from './world.ts';

/** A moment where the next step had to be picked, and what is left to try there. */
interface Fork {
  candidates: Op[];
  at: number;
  option: number;
  /** Steps that need no trying here, because another branch covers them. */
  asleep: Op[];
  /** Interruptions used before this fork, and the task that ran last. */
  used: number;
  last: number | null;
}

interface Limits {
  reduce: boolean;
  /** Most interruptions allowed, or Infinity. */
  interruptions: number;
}

/** Would swapping these two neighbours leave everything the same? */
function independent(a: Op, b: Op): boolean {
  if (a.task === b.task || a.touchesAll || b.touchesAll) return false;
  const clash = (writes: string[], other: Op) =>
    writes.some((name) => other.writes.includes(name) || other.reads.includes(name));
  return !clash(a.writes, b) && !clash(b.writes, a);
}

/**
 * Depth-first search over every order. Promises cannot be rewound, so each
 * timeline runs from the start: it follows `forks` as far as they go, then
 * makes new ones.
 *
 * Reduction uses sleep sets (Godefroid, 1996). Once every timeline that starts
 * with step A is done, a sibling branch starting with B leaves A asleep for as
 * long as the steps taken are independent of A, because A-then-B was covered.
 */
class Search {
  readonly #forks: Fork[] = [];
  readonly #limits: Limits;
  finished = false;

  constructor(limits: Limits) {
    this.#limits = limits;
  }

  async next(scenario: Scenario, maxSteps: number): Promise<Run> {
    let depth = 0;
    const result = await run(
      scenario,
      (ready, world) => {
        const fork = this.#forks[depth];
        const pick = fork ? this.#follow(fork, ready) : this.#open(ready, world);
        depth++;
        return pick;
      },
      maxSteps,
    );
    if (depth < this.#forks.length) throw changed();
    this.#advance();
    return result;
  }

  #follow(fork: Fork, ready: Op[]): Pick {
    const planned = fork.candidates[fork.at]!;
    const op = ready.find((other) => other.id === planned.id);
    if (!op || op.label !== planned.label || op.options?.length !== planned.options?.length) throw changed();
    return { op, option: fork.option };
  }

  #open(ready: Op[], world: World): Pick | null {
    const parent = this.#forks.at(-1);
    let asleep: Op[] = [];
    let used = 0;
    let last: number | null = null;
    if (parent) {
      const taken = parent.candidates[parent.at]!;
      last = taken.task;
      used = parent.used + this.#cost(parent, taken);
      // A rule checked after every step can see the difference between any two orders.
      if (this.#limits.reduce && world.rules.length === 0)
        asleep = [...parent.asleep, ...parent.candidates.slice(0, parent.at)].filter((op) => independent(op, taken));
    }
    const fork: Fork = { candidates: [], at: 0, option: 0, asleep, used, last };
    // Staying with the same task first means simple timelines are tried first.
    const ordered = [...ready.filter((op) => op.task === last), ...ready.filter((op) => op.task !== last)];
    const interrupts = ready.some((op) => op.task === last);
    fork.candidates = ordered.filter(
      (op) =>
        !asleep.some((other) => other.id === op.id) &&
        used + (interrupts && op.task !== last ? 1 : 0) <= this.#limits.interruptions,
    );
    const op = fork.candidates[0];
    if (!op) return null;
    this.#forks.push(fork);
    return { op, option: 0 };
  }

  /** Same-task steps come first, so one at the front means leaving it is an interruption. */
  #cost(fork: Fork, taken: Op): number {
    return fork.last !== null && taken.task !== fork.last && fork.candidates[0]!.task === fork.last ? 1 : 0;
  }

  #advance(): void {
    for (let fork = this.#forks.at(-1); fork; fork = this.#forks.at(-1)) {
      const options = fork.candidates[fork.at]!.options?.length ?? 1;
      if (++fork.option < options) return;
      fork.option = 0;
      if (++fork.at < fork.candidates.length) return;
      this.#forks.pop();
    }
    this.finished = true;
  }
}

function changed(): Error {
  return new Error(
    'The scenario did not do the same thing twice, so its timelines cannot be explored. ' +
      'Look for Math.random(), Date.now(), or state created outside the scenario.',
  );
}

/** Try every order the tasks can run in, and report what happened. */
export async function explore(scenario: Scenario, options: Options = {}): Promise<Result> {
  const { maxRuns = 100_000, maxSteps = 1_000, reduce = true, keepGoing = false, simplify = true, onTimeline } = options;
  const search = new Search({ reduce, interruptions: Infinity });
  const result: Result = { ok: true, runs: 0, skipped: 0, failures: 0, complete: false };

  while (!search.finished && result.runs + result.skipped < maxRuns) {
    const timeline = await search.next(scenario, maxSteps);
    if (timeline.dropped) {
      result.skipped++;
      continue;
    }
    result.runs++;
    onTimeline?.(toTimeline(timeline));
    if (!timeline.failure) continue;
    result.ok = false;
    result.failures++;
    result.failure ??= timeline.failure;
    if (!keepGoing) break;
  }
  result.complete = search.finished;
  if (result.failure && simplify) result.failure = await simplest(scenario, result.failure, maxSteps);
  return result;
}

/** Allow 0 interruptions, then 1, and so on, until the same kind of failure shows up. */
async function simplest(scenario: Scenario, found: Failure, maxSteps: number): Promise<Failure> {
  let budget = 5_000;
  for (let interruptions = 0; interruptions < found.interruptions; interruptions++) {
    const search = new Search({ reduce: false, interruptions });
    while (!search.finished) {
      if (budget-- === 0) return found;
      const { failure } = await search.next(scenario, maxSteps);
      if (failure?.kind === found.kind) return { ...failure, simplest: true };
    }
  }
  return { ...found, simplest: true };
}

/** Run one timeline again, using the `schedule` of a failure. */
export async function replay(scenario: Scenario, schedule: string, options: { maxSteps?: number } = {}): Promise<Timeline> {
  const plan = schedule.split(' ').filter(Boolean);
  let at = 0;
  const timeline = await run(
    scenario,
    (ready) => {
      const [id, option = '0'] = (plan[at++] ?? '').split('=');
      const op = ready.find((other) => other.id === id);
      if (!op || Number(option) >= (op.options?.length ?? 1))
        throw new Error(`This schedule does not fit the scenario (step ${at}). The scenario may have changed since.`);
      return { op, option: Number(option) };
    },
    options.maxSteps ?? 1_000,
  );
  return toTimeline(timeline);
}

/** `explore` for tests: throws a readable report unless every order is fine. */
export async function check(scenario: Scenario, options: Omit<Options, 'keepGoing'> = {}): Promise<Result> {
  const result = await explore(scenario, options);
  if (result.failure) throw new UnluckyError(result);
  if (!result.complete)
    throw new Error(
      `No failure in ${result.runs} timelines, but there are more to try. ` +
        'Use fewer tasks or steps, say what each step touches, or raise maxRuns.',
    );
  return result;
}

export class UnluckyError extends Error {
  override name = 'UnluckyError';
  readonly failure: Failure;
  readonly result: Result;

  constructor(result: Result) {
    super(report(result), { cause: result.failure!.error });
    this.failure = result.failure!;
    this.result = result;
  }
}

function toTimeline({ trace, schedule, failure }: Run): Timeline {
  return failure ? { trace, schedule, failure } : { trace, schedule };
}

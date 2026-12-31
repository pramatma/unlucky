import { report } from './report.js';
import { run } from './run.js';
/** Would swapping these two neighbours leave everything the same? */
function independent(a, b) {
    if (a.task === b.task || a.touchesAll || b.touchesAll)
        return false;
    const clash = (writes, other) => writes.some((name) => other.writes.includes(name) || other.reads.includes(name));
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
    #forks = [];
    #limits;
    finished = false;
    constructor(limits) {
        this.#limits = limits;
    }
    async next(scenario, maxSteps) {
        let depth = 0;
        const result = await run(scenario, (ready, world) => {
            const fork = this.#forks[depth];
            const pick = fork ? this.#follow(fork, ready) : this.#open(ready, world);
            depth++;
            return pick;
        }, maxSteps);
        if (depth < this.#forks.length)
            throw changed();
        this.#advance();
        return result;
    }
    #follow(fork, ready) {
        const planned = fork.candidates[fork.at];
        const op = ready.find((other) => other.id === planned.id);
        if (!op || op.label !== planned.label || op.options?.length !== planned.options?.length)
            throw changed();
        return { op, option: fork.option };
    }
    #open(ready, world) {
        const parent = this.#forks.at(-1);
        let asleep = [];
        let used = 0;
        let last = null;
        if (parent) {
            const taken = parent.candidates[parent.at];
            last = taken.task;
            used = parent.used + this.#cost(parent, taken);
            // A rule checked after every step can see the difference between any two orders.
            if (this.#limits.reduce && world.rules.length === 0)
                asleep = [...parent.asleep, ...parent.candidates.slice(0, parent.at)].filter((op) => independent(op, taken));
        }
        const fork = { candidates: [], at: 0, option: 0, asleep, used, last };
        // Staying with the same task first means simple timelines are tried first.
        const ordered = [...ready.filter((op) => op.task === last), ...ready.filter((op) => op.task !== last)];
        const interrupts = ready.some((op) => op.task === last);
        fork.candidates = ordered.filter((op) => !asleep.some((other) => other.id === op.id) &&
            used + (interrupts && op.task !== last ? 1 : 0) <= this.#limits.interruptions);
        const op = fork.candidates[0];
        if (!op)
            return null;
        this.#forks.push(fork);
        return { op, option: 0 };
    }
    /** Same-task steps come first, so one at the front means leaving it is an interruption. */
    #cost(fork, taken) {
        return fork.last !== null && taken.task !== fork.last && fork.candidates[0].task === fork.last ? 1 : 0;
    }
    #advance() {
        for (let fork = this.#forks.at(-1); fork; fork = this.#forks.at(-1)) {
            const options = fork.candidates[fork.at].options?.length ?? 1;
            if (++fork.option < options)
                return;
            fork.option = 0;
            if (++fork.at < fork.candidates.length)
                return;
            this.#forks.pop();
        }
        this.finished = true;
    }
}
function changed() {
    return new Error('The scenario did not do the same thing twice, so its timelines cannot be explored. ' +
        'Look for Math.random(), Date.now(), or state created outside the scenario.');
}
/** Try every order the tasks can run in, and report what happened. */
export async function explore(scenario, options = {}) {
    const { maxRuns = 100_000, maxSteps = 1_000, reduce = true, keepGoing = false, simplify = true, onTimeline } = options;
    const search = new Search({ reduce, interruptions: Infinity });
    const result = { ok: true, runs: 0, skipped: 0, failures: 0, complete: false };
    while (!search.finished && result.runs + result.skipped < maxRuns) {
        const timeline = await search.next(scenario, maxSteps);
        if (timeline.dropped) {
            result.skipped++;
            continue;
        }
        result.runs++;
        onTimeline?.(toTimeline(timeline));
        if (!timeline.failure)
            continue;
        result.ok = false;
        result.failures++;
        result.failure ??= timeline.failure;
        if (!keepGoing)
            break;
    }
    result.complete = search.finished;
    if (result.failure && simplify)
        result.failure = await simplest(scenario, result.failure, maxSteps);
    return result;
}
/** Allow 0 interruptions, then 1, and so on, until the same kind of failure shows up. */
async function simplest(scenario, found, maxSteps) {
    let budget = 5_000;
    for (let interruptions = 0; interruptions < found.interruptions; interruptions++) {
        const search = new Search({ reduce: false, interruptions });
        while (!search.finished) {
            if (budget-- === 0)
                return found;
            const { failure } = await search.next(scenario, maxSteps);
            if (failure?.kind === found.kind)
                return { ...failure, simplest: true };
        }
    }
    return { ...found, simplest: true };
}
/** Run one timeline again, using the `schedule` of a failure. */
export async function replay(scenario, schedule, options = {}) {
    const plan = schedule.split(' ').filter(Boolean);
    let at = 0;
    const timeline = await run(scenario, (ready) => {
        const [id, option = '0'] = (plan[at++] ?? '').split('=');
        const op = ready.find((other) => other.id === id);
        if (!op || Number(option) >= (op.options?.length ?? 1))
            throw new Error(`This schedule does not fit the scenario (step ${at}). The scenario may have changed since.`);
        return { op, option: Number(option) };
    }, options.maxSteps ?? 1_000);
    return toTimeline(timeline);
}
/** `explore` for tests: throws a readable report unless every order is fine. */
export async function check(scenario, options = {}) {
    const result = await explore(scenario, options);
    if (result.failure)
        throw new UnluckyError(result);
    if (!result.complete)
        throw new Error(`No failure in ${result.runs} timelines, but there are more to try. ` +
            'Use fewer tasks or steps, say what each step touches, or raise maxRuns.');
    return result;
}
export class UnluckyError extends Error {
    name = 'UnluckyError';
    failure;
    result;
    constructor(result) {
        super(report(result), { cause: result.failure.error });
        this.failure = result.failure;
        this.result = result;
    }
}
function toTimeline({ trace, schedule, failure }) {
    return failure ? { trace, schedule, failure } : { trace, schedule };
}

import { show } from './show.js';
const STEP_TIMEOUT = 5_000;
export class World {
    /** @internal */ tasks = [];
    /** @internal */ pending = [];
    /** @internal */ rules = [];
    /** @internal */ current = null;
    /** @internal */ started = false;
    #insideStep = false;
    #names = new Set();
    /** Add something that runs at the same time as the other tasks. */
    task(name, work) {
        if (this.started)
            throw new Error(`Add task "${name}" while setting up, not from inside a running task.`);
        this.tasks.push({ name, start: work, state: 'waiting', steps: 0 });
    }
    /** A rule that must hold after every single step, not only at the end. */
    always(label, check) {
        if (this.started)
            throw new Error(`Add rule "${label}" while setting up.`);
        this.rules.push({ label, check });
    }
    /**
     * A moment when other tasks may run first. `work` then runs without interruption.
     * Say what it `touches` to let unlucky skip orders that cannot matter.
     */
    step(label, work, touches) {
        return this.#queue(label, work ?? (() => undefined), touches);
    }
    /** Try every option: a payment that works or times out, a server that is up or down. */
    choose(label, options) {
        if (options.length === 0)
            throw new Error(`choose("${label}") needs at least one option.`);
        return this.#queue(label, (option) => options[option], {}, { options: options.map(show) });
    }
    /** A piece of shared state: a database row, a cache entry, a variable. */
    value(name, initial) {
        this.#claim(name);
        // Copies go in and out, as with a real store, so nothing changes without a step.
        let current = structuredClone(initial);
        return {
            get: () => this.#queue(`read ${name}`, () => structuredClone(current), { reads: [name] }),
            set: (next) => {
                const copy = structuredClone(next);
                return this.#queue(`write ${name} = ${show(copy)}`, () => void (current = copy), { writes: [name] });
            },
            update: (change) => this.#queue(`update ${name}`, () => structuredClone((current = structuredClone(change(structuredClone(current))))), { writes: [name] }),
            peek: () => {
                if (this.current !== null)
                    throw new Error(`Use "await ${name}.get()" inside a task. peek() is for checks.`);
                return structuredClone(current);
            },
        };
    }
    /** A lock that one task can hold at a time. */
    mutex(name) {
        this.#claim(name);
        let owner = null;
        const touches = { writes: [name] };
        const lock = () => this.#queue(`lock ${name}`, () => void (owner = this.current), touches, {
            ready: () => owner === null,
            waitingFor: () => `${name}, held by ${owner === null ? 'nobody' : this.tasks[owner].name}`,
        });
        const unlock = () => this.#queue(`unlock ${name}`, () => {
            if (owner !== this.current)
                throw new Error(`${this.#who()} unlocked ${name} without holding it.`);
            owner = null;
        }, touches);
        return {
            lock,
            unlock,
            hold: async (work) => {
                await lock();
                try {
                    return await work();
                }
                finally {
                    await unlock();
                }
            },
        };
    }
    /** Lets tasks wait for something another task does. */
    signal(name) {
        this.#claim(name);
        let sent = null;
        return {
            wait: () => this.#queue(`wait for ${name}`, () => sent.value, { reads: [name] }, {
                ready: () => sent !== null,
                waitingFor: () => `${name}, which nobody has sent`,
            }),
            send: (value) => this.#queue(`send ${name}`, () => void (sent ??= { value }), { writes: [name] }),
        };
    }
    /**
     * Turn every method of an object into a step, so real code can run against it unchanged.
     * Name the methods that only read, and unlucky can skip more orders.
     */
    wrap(name, target, options = {}) {
        this.#claim(name);
        const readers = new Set(options.reads);
        return new Proxy(target, {
            get: (object, key) => {
                const member = Reflect.get(object, key, object);
                if (typeof member !== 'function' || typeof key === 'symbol')
                    return member;
                return (...args) => this.#queue(`${name}.${key}(${args.map(show).join(', ')})`, () => member.apply(object, args), readers.has(key) ? { reads: [name] } : { writes: [name] });
            },
        });
    }
    /** @internal */
    async take(op, option) {
        this.pending = this.pending.filter((other) => other !== op);
        this.current = op.task;
        this.#insideStep = true;
        let result = '';
        try {
            let value = op.run(option);
            if (isPromise(value))
                value = await inTime(value, op.label);
            result = op.describe(value);
            op.resolve(value);
        }
        catch (error) {
            result = `threw ${error instanceof Error ? error.message : show(error)}`;
            op.reject(error);
        }
        this.#insideStep = false;
        return result;
    }
    #who() {
        return this.current === null ? 'Nobody' : this.tasks[this.current].name;
    }
    #claim(name) {
        if (this.#names.has(name))
            throw new Error(`Two things are called "${name}". Give each its own name.`);
        this.#names.add(name);
    }
    #queue(label, run, touches, extra = {}) {
        const index = this.current;
        if (index === null)
            throw new Error(`"${label}" ran outside a task. Take steps inside world.task(), and use peek() in checks.`);
        if (this.#insideStep)
            throw new Error(`"${label}" ran inside another step. A step cannot contain steps.`);
        const task = this.tasks[index];
        return new Promise((resolve, reject) => {
            this.pending.push({
                id: `${index}.${++task.steps}`,
                task: index,
                label,
                reads: touches?.reads ?? [],
                writes: touches?.writes ?? [],
                touchesAll: touches === undefined,
                options: extra.options ?? null,
                ready: extra.ready ?? (() => true),
                waitingFor: extra.waitingFor ?? (() => label),
                run,
                describe: (value) => (value === undefined ? '' : show(value)),
                resolve: resolve,
                reject,
            });
        });
    }
}
function isPromise(value) {
    return typeof value?.then === 'function';
}
function inTime(work, label) {
    let timer;
    const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Step "${label}" did not finish within ${STEP_TIMEOUT / 1000} s.`)), STEP_TIMEOUT);
    });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

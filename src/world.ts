import type { Touches } from './types.ts';
import { show } from './show.ts';

/** A step a task wants to take, held back until the explorer picks it. */
export interface Op {
  /** `<task>.<nth step of that task>`: the same in every run with the same past. */
  id: string;
  task: number;
  label: string;
  reads: string[];
  writes: string[];
  /** True when we do not know what it touches, so it may affect everything. */
  touchesAll: boolean;
  options: string[] | null;
  ready: () => boolean;
  waitingFor: () => string;
  run: (option: number) => unknown;
  describe: (value: unknown) => string;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

export interface Task {
  name: string;
  start: () => unknown;
  state: 'waiting' | 'done' | 'failed';
  error?: unknown;
  steps: number;
}

export interface Value<T> {
  /** Read it. Another task may run before this and after it. */
  get(): Promise<T>;
  /** Overwrite it. */
  set(next: T): Promise<void>;
  /** Read and write in one step that nothing can interrupt. Returns the new value. */
  update(change: (current: T) => T): Promise<T>;
  /** Look without taking a step. For checks only: tasks must use `get`. */
  peek(): T;
}

export interface Mutex {
  lock(): Promise<void>;
  unlock(): Promise<void>;
  /** Lock, run, and always unlock. */
  hold<T>(work: () => Promise<T> | T): Promise<T>;
}

export interface Signal<T> {
  /** Wait until it is sent. Returns at once if it already was. */
  wait(): Promise<T>;
  send(value: T): Promise<void>;
}

type AsyncMethods<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : T[K];
};

const STEP_TIMEOUT = 5_000;

export class World {
  /** @internal */ readonly tasks: Task[] = [];
  /** @internal */ pending: Op[] = [];
  /** @internal */ readonly rules: { label: string; check: () => void }[] = [];
  /** @internal */ current: number | null = null;
  /** @internal */ started = false;
  #insideStep = false;
  #names = new Set<string>();

  /** Add something that runs at the same time as the other tasks. */
  task(name: string, work: () => unknown): void {
    if (this.started) throw new Error(`Add task "${name}" while setting up, not from inside a running task.`);
    this.tasks.push({ name, start: work, state: 'waiting', steps: 0 });
  }

  /** A rule that must hold after every single step, not only at the end. */
  always(label: string, check: () => void): void {
    if (this.started) throw new Error(`Add rule "${label}" while setting up.`);
    this.rules.push({ label, check });
  }

  /**
   * A moment when other tasks may run first. `work` then runs without interruption.
   * Say what it `touches` to let unlucky skip orders that cannot matter.
   */
  step<T>(label: string, work?: () => T | Promise<T>, touches?: Touches): Promise<T> {
    return this.#queue<T>(label, work ?? (() => undefined as T), touches);
  }

  /** Try every option: a payment that works or times out, a server that is up or down. */
  choose<const T>(label: string, options: readonly T[]): Promise<T> {
    if (options.length === 0) throw new Error(`choose("${label}") needs at least one option.`);
    return this.#queue<T>(label, (option) => options[option] as T, {}, { options: options.map(show) });
  }

  /** A piece of shared state: a database row, a cache entry, a variable. */
  value<T>(name: string, initial: T): Value<T> {
    this.#claim(name);
    // Copies go in and out, as with a real store, so nothing changes without a step.
    let current = structuredClone(initial);
    return {
      get: () => this.#queue(`read ${name}`, () => structuredClone(current), { reads: [name] }),
      set: (next) => {
        const copy = structuredClone(next);
        return this.#queue<void>(`write ${name} = ${show(copy)}`, () => void (current = copy), { writes: [name] });
      },
      update: (change) =>
        this.#queue(
          `update ${name}`,
          () => structuredClone((current = structuredClone(change(structuredClone(current))))),
          { writes: [name] },
        ),
      peek: () => {
        if (this.current !== null) throw new Error(`Use "await ${name}.get()" inside a task. peek() is for checks.`);
        return structuredClone(current);
      },
    };
  }

  /** A lock that one task can hold at a time. */
  mutex(name: string): Mutex {
    this.#claim(name);
    let owner: number | null = null;
    const touches = { writes: [name] };
    const lock = () =>
      this.#queue<void>(
        `lock ${name}`,
        () => void (owner = this.current),
        touches,
        {
          ready: () => owner === null,
          waitingFor: () => `${name}, held by ${owner === null ? 'nobody' : this.tasks[owner]!.name}`,
        },
      );
    const unlock = () =>
      this.#queue<void>(
        `unlock ${name}`,
        () => {
          if (owner !== this.current) throw new Error(`${this.#who()} unlocked ${name} without holding it.`);
          owner = null;
        },
        touches,
      );
    return {
      lock,
      unlock,
      hold: async (work) => {
        await lock();
        try {
          return await work();
        } finally {
          await unlock();
        }
      },
    };
  }

  /** Lets tasks wait for something another task does. */
  signal<T = void>(name: string): Signal<T> {
    this.#claim(name);
    let sent: { value: T } | null = null;
    return {
      wait: () =>
        this.#queue<T>(`wait for ${name}`, () => sent!.value, { reads: [name] }, {
          ready: () => sent !== null,
          waitingFor: () => `${name}, which nobody has sent`,
        }),
      send: (value) => this.#queue<void>(`send ${name}`, () => void (sent ??= { value }), { writes: [name] }),
    };
  }

  /**
   * Turn every method of an object into a step, so real code can run against it unchanged.
   * Name the methods that only read, and unlucky can skip more orders.
   */
  wrap<T extends object>(name: string, target: T, options: { reads?: (keyof T & string)[] } = {}): AsyncMethods<T> {
    this.#claim(name);
    const readers = new Set<string>(options.reads);
    return new Proxy(target, {
      get: (object, key) => {
        const member = Reflect.get(object, key, object);
        if (typeof member !== 'function' || typeof key === 'symbol') return member;
        return (...args: unknown[]) =>
          this.#queue(
            `${name}.${key}(${args.map(show).join(', ')})`,
            () => member.apply(object, args),
            readers.has(key) ? { reads: [name] } : { writes: [name] },
          );
      },
    }) as AsyncMethods<T>;
  }

  /** @internal */
  async take(op: Op, option: number): Promise<string> {
    this.pending = this.pending.filter((other) => other !== op);
    this.current = op.task;
    this.#insideStep = true;
    let result = '';
    try {
      let value = op.run(option);
      if (isPromise(value)) value = await inTime(value, op.label);
      result = op.describe(value);
      op.resolve(value);
    } catch (error) {
      result = `threw ${error instanceof Error ? error.message : show(error)}`;
      op.reject(error);
    }
    this.#insideStep = false;
    return result;
  }

  #who(): string {
    return this.current === null ? 'Nobody' : this.tasks[this.current]!.name;
  }

  #claim(name: string): void {
    if (this.#names.has(name)) throw new Error(`Two things are called "${name}". Give each its own name.`);
    this.#names.add(name);
  }

  #queue<T>(
    label: string,
    run: (option: number) => unknown,
    touches?: Touches,
    extra: { options?: string[]; ready?: () => boolean; waitingFor?: () => string } = {},
  ): Promise<T> {
    const index = this.current;
    if (index === null)
      throw new Error(`"${label}" ran outside a task. Take steps inside world.task(), and use peek() in checks.`);
    if (this.#insideStep) throw new Error(`"${label}" ran inside another step. A step cannot contain steps.`);
    const task = this.tasks[index]!;
    return new Promise<T>((resolve, reject) => {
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
        resolve: resolve as (value: unknown) => void,
        reject,
      });
    });
  }
}

function isPromise(value: unknown): value is Promise<unknown> {
  return typeof (value as { then?: unknown } | null | undefined)?.then === 'function';
}

function inTime(work: Promise<unknown>, label: string): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Step "${label}" did not finish within ${STEP_TIMEOUT / 1000} s.`)), STEP_TIMEOUT);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

import type { Failure, FailureKind, TraceStep } from './types.ts';
import { World, type Op } from './world.ts';

export type Check = () => unknown;
/** Builds a fresh world. It runs once per timeline, so create all state inside it. */
export type Scenario = (world: World) => Check | void | Promise<Check | void>;

export interface Pick {
  op: Op;
  option: number;
}

export interface Run {
  trace: TraceStep[];
  schedule: string;
  failure?: Failure;
  /** True when the picker gave up because this timeline repeats another. */
  dropped: boolean;
}

// A macrotask runs only once every promise callback has, so after this
// each task is either finished or waiting for its next step.
const settle: () => Promise<void> =
  typeof setImmediate === 'function'
    ? () => new Promise((resolve) => setImmediate(resolve))
    : (() => {
        const channel = new MessageChannel();
        const waiting: (() => void)[] = [];
        channel.port1.onmessage = () => waiting.shift()?.();
        return () =>
          new Promise<void>((resolve) => {
            waiting.push(resolve);
            channel.port2.postMessage(0);
          });
      })();

/** Run one timeline from the start. `choose` decides which ready step goes next. */
export async function run(
  scenario: Scenario,
  choose: (ready: Op[], world: World) => Pick | null,
  maxSteps: number,
): Promise<Run> {
  const world = new World();
  const trace: TraceStep[] = [];
  const picks: string[] = [];
  let interruptions = 0;
  let last: number | null = null;

  const end = (kind?: FailureKind, message = '', error?: unknown): Run => {
    const schedule = picks.join(' ');
    if (!kind) return { trace, schedule, dropped: false };
    const tasks = world.tasks.map((task) => task.name);
    return {
      trace,
      schedule,
      dropped: false,
      failure: { kind, message, error, trace, tasks, schedule, interruptions, simplest: false },
    };
  };

  /** Let one task run up to its next step, then see what became of it. */
  const problemAfter = async (index: number): Promise<Run | null> => {
    await settle();
    world.current = null;
    const task = world.tasks[index]!;
    if (task.state === 'failed') return end('task-error', `${task.name} failed: ${messageOf(task.error)}`, task.error);
    if (task.state === 'waiting' && !world.pending.some((op) => op.task === index))
      return end(
        'uncontrolled',
        `${task.name} is waiting for something unlucky does not control, such as a timer, a network call or another task's promise. ` +
          'Put it in world.step(), or use world.signal() to wait for another task.',
      );
    for (const rule of world.rules) {
      try {
        rule.check();
      } catch (error) {
        return end('broken-rule', `${rule.label}: ${messageOf(error)}`, error);
      }
    }
    return null;
  };

  const check = await scenario(world);
  if (world.tasks.length === 0) throw new Error('The scenario has no tasks. Add at least one with world.task().');
  world.started = true;

  for (const [index, task] of world.tasks.entries()) {
    world.current = index;
    void (async () => task.start())().then(
      () => void (task.state = 'done'),
      (error) => {
        task.state = 'failed';
        task.error = error;
      },
    );
    const problem = await problemAfter(index);
    if (problem) return problem;
  }

  while (world.pending.length > 0) {
    const ready = world.pending.filter((op) => op.ready());
    if (ready.length === 0) {
      const stuck = world.pending.map((op) => `${world.tasks[op.task]!.name} waits for ${op.waitingFor()}`);
      return end('deadlock', `Nobody can continue. ${stuck.join('. ')}.`);
    }
    if (trace.length >= maxSteps)
      return end('endless', `Still running after ${maxSteps} steps. Raise maxSteps if that is expected.`);

    const pick = choose(ready, world);
    if (!pick) return { trace, schedule: picks.join(' '), dropped: true };
    const { op, option } = pick;
    if (last !== null && op.task !== last && ready.some((other) => other.task === last)) interruptions++;
    last = op.task;
    picks.push(op.options ? `${op.id}=${option}` : op.id);

    const step: TraceStep = { task: world.tasks[op.task]!.name, taskIndex: op.task, label: op.label, result: '' };
    trace.push(step);
    step.result = await world.take(op, option);
    const problem = await problemAfter(op.task);
    if (problem) return problem;
  }

  try {
    await check?.();
  } catch (error) {
    return end('broken-rule', messageOf(error), error);
  }
  return end();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

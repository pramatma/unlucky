/** What a step touches. Two steps that touch nothing in common can swap places freely. */
export interface Touches {
  reads?: string[];
  writes?: string[];
}

/** One thing that happened in a timeline. */
export interface TraceStep {
  /** Name of the task that took the step. */
  task: string;
  taskIndex: number;
  label: string;
  /** What came back, ready to print. Empty when there is nothing useful to show. */
  result: string;
}

export type FailureKind =
  /** The check returned by your scenario, or an `always` rule, threw. */
  | 'broken-rule'
  /** A task threw an error it did not catch. */
  | 'task-error'
  /** Every unfinished task is waiting for another one. */
  | 'deadlock'
  /** A task awaited something unlucky does not control. */
  | 'uncontrolled'
  /** The timeline went past `maxSteps`. */
  | 'endless';

export interface Failure {
  kind: FailureKind;
  message: string;
  /** The original error, when there was one. */
  error?: unknown;
  trace: TraceStep[];
  tasks: string[];
  /** Pass this to `replay` to run exactly this timeline again. */
  schedule: string;
  /** How often one task had to interrupt another. */
  interruptions: number;
  /** True when no failing timeline of this kind has fewer interruptions. */
  simplest: boolean;
}

export interface Timeline {
  trace: TraceStep[];
  schedule: string;
  failure?: Failure;
}

export interface Options {
  /** Give up after this many timelines. Default 100,000. */
  maxRuns?: number;
  /** Longest timeline allowed. Default 1,000 steps. */
  maxSteps?: number;
  /** Skip orders that cannot differ from one already tried. Default true. */
  reduce?: boolean;
  /** Carry on after the first failure, to count them all. Default false. */
  keepGoing?: boolean;
  /** After a failure, look for one with fewer interruptions. Default true. */
  simplify?: boolean;
  /** Called with every finished timeline. */
  onTimeline?: (timeline: Timeline) => void;
}

export interface Result {
  ok: boolean;
  /** Timelines run to the end. */
  runs: number;
  /** Timelines dropped part-way because they repeated one already tried. */
  skipped: number;
  failures: number;
  /** True when every possible order was covered. */
  complete: boolean;
  failure?: Failure;
}

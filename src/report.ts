import type { Failure, Result, TraceStep } from './types.ts';

const TITLES: Record<Failure['kind'], string> = {
  'broken-rule': 'Broken rule',
  'task-error': 'Task failed',
  deadlock: 'Deadlock',
  uncontrolled: 'Lost control',
  endless: 'Never ends',
};

const text = (step: TraceStep) => (step.result ? `${step.label} → ${step.result}` : step.label);

/** The failing timeline as a table: one column per task, time going down. */
export function report(result: Result): string {
  const { failure } = result;
  if (!failure)
    return `Fine in all ${result.runs} timelines${result.complete ? '' : ' tried, but there are more'}.`;

  const { tasks, trace } = failure;
  const widths = tasks.map((name, index) =>
    Math.max(name.length, ...trace.filter((step) => step.taskIndex === index).map((step) => text(step).length)),
  );
  const gutter = String(trace.length).length;
  const row = (number: string, cells: string[]) =>
    `  ${number.padStart(gutter)}  ${cells.map((cell, index) => cell.padEnd(widths[index]!)).join('  │  ')}`.trimEnd();

  return [
    `${TITLES[failure.kind]}: ${failure.message}`,
    '',
    row('', tasks),
    row('', widths.map((width) => '─'.repeat(width))),
    ...trace.map((step, at) => row(String(at + 1), tasks.map((_, index) => (index === step.taskIndex ? text(step) : '')))),
    '',
    `  Interruptions needed: ${failure.interruptions}${failure.simplest ? ' (no simpler timeline fails this way)' : ''}`,
    `  Run it again: replay(scenario, '${failure.schedule}')`,
  ].join('\n');
}

/** The failing timeline as a Mermaid diagram, which GitHub draws in issues and pull requests. */
export function mermaid(failure: Failure): string {
  const clean = (value: string) => value.replace(/[;#\n]/g, ' ');
  return [
    'sequenceDiagram',
    ...failure.tasks.map((name, index) => `  participant T${index} as ${clean(name)}`),
    ...failure.trace.map((step) => `  Note over T${step.taskIndex}: ${clean(text(step))}`),
    `  Note over T0${failure.tasks.length > 1 ? `,T${failure.tasks.length - 1}` : ''}: ❌ ${clean(failure.message)}`,
  ].join('\n');
}

// Prints the table in the README: how many timelines reduction saves.
import { explore, type Scenario } from '../src/index.ts';

const workers = (count: number, shared: boolean): Scenario => (world) => {
  const total = world.value('total', 0);
  for (let t = 0; t < count; t++) {
    const own = world.value(`own ${t}`, 0);
    world.task(`t${t}`, async () => {
      await own.set(1);
      await own.update((n) => n + 1);
      if (shared) await total.update((n) => n + 1);
    });
  }
};

const cases: [string, Scenario][] = [
  ['3 tasks, 2 private steps each', workers(3, false)],
  ['3 tasks, 2 private steps, then 1 shared', workers(3, true)],
  ['4 tasks, 2 private steps each', workers(4, false)],
  ['4 tasks, 2 private steps, then 1 shared', workers(4, true)],
];
// Interleavings of equal tasks: (tasks × steps)! / (steps!)^tasks
const factorial = (n: number): number => (n < 2 ? 1 : n * factorial(n - 1));

console.log('| Scenario | Every order | Orders run | Dropped early | Time |\n| --- | ---: | ---: | ---: | ---: |');
for (const [name, scenario] of cases) {
  const tasks = Number(name[0]);
  const steps = name.includes('shared') ? 3 : 2;
  const every = factorial(tasks * steps) / factorial(steps) ** tasks;
  const start = performance.now();
  const { runs, skipped, complete } = await explore(scenario);
  if (!complete) throw new Error(`${name} did not finish`);
  console.log(`| ${name} | ${every.toLocaleString('en')} | ${runs} | ${skipped} | ${Math.ceil(performance.now() - start)} ms |`);
}

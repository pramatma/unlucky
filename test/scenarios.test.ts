import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error: plain JavaScript, shared with the demo page
import { compile, scenarios } from '../docs/scenarios.js';
import { explore } from '../src/index.ts';

for (const { title, broken, fixed } of scenarios) {
  test(`demo: ${title}`, async () => {
    const all = { keepGoing: true, reduce: false };
    const before = await explore(compile(broken), all);
    assert.ok(before.failures > 0 && before.failures < before.runs, `${before.failures} of ${before.runs} broke`);
    const after = await explore(compile(fixed), all);
    assert.equal(after.failure?.message, undefined);
    assert.ok(after.complete);
    // The page offers to skip orders, so that must not hide the bug.
    assert.equal((await explore(compile(broken))).failure?.kind, before.failure?.kind);
    console.log(`${title}: ${before.failures}/${before.runs} break, fixed ${after.runs}`);
  });
}

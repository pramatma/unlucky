import { explore } from './lib/index.js';
import { compile } from './scenarios.js';

const LIMIT = 4000;

// Edited code runs here, so an endless loop cannot freeze the page.
self.onmessage = async ({ data }) => {
  try {
    const timelines = [];
    const result = await explore(compile(data.source), {
      reduce: data.reduce,
      keepGoing: true,
      simplify: true,
      maxRuns: LIMIT,
      maxSteps: 200,
      onTimeline: ({ trace, schedule, failure }) =>
        timelines.push({ trace, schedule, failed: failure ? failure.message : null }),
    });
    self.postMessage({
      timelines,
      complete: result.complete,
      failures: result.failures,
      simplest: result.failure?.schedule ?? null,
    });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};

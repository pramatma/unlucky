import { test } from 'node:test';
import { compareWithBruteForce } from './random-programs.ts';

// Split over several files because Node runs test files in parallel.
test('reduction matches brute force, random programs 4 of 4', () => compareWithBruteForce(424242));

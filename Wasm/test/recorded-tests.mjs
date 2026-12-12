// Runs the recorded tests (.mtp files) found in a folder, e.g. the "NES" folder of
// https://github.com/nesdev-org/MesenTests, and compares the result to the desktop version's.
//
// Usage: node test/recorded-tests.mjs <folder>

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createMesenNes } from '../dist/mesen-nes.js';

const folder = process.argv[2];
if(!folder) {
	console.error('Usage: node test/recorded-tests.mjs <folder that contains .mtp files>');
	process.exit(2);
}

const tests = readdirSync(folder, { recursive: true })
	.filter((file) => file.endsWith('.mtp'))
	.map((file) => join(folder, file))
	.sort();

const emu = await createMesenNes();
const counts = { passed: 0, passedWithWarnings: 0, failed: 0 };
const start = performance.now();

for(const test of tests) {
	const result = emu.runRecordedTest(readFileSync(test));
	counts[result]++;
	if(result !== 'passed') {
		console.log(`${result === 'failed' ? 'FAILED' : 'warning'}: ${relative(folder, test)}`);
	}
}

console.log(`\n${tests.length} tests in ${((performance.now() - start) / 1000).toFixed(1)}s - passed: ${counts.passed}, passed with warnings: ${counts.passedWithWarnings}, failed: ${counts.failed}`);
process.exit(counts.failed > 0 || tests.length === 0 ? 1 : 0);

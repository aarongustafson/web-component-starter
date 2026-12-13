import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('runs CI for pull requests targeting any branch, including stacked PRs', () => {
	const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
	const trigger = workflow.match(
		/^ {4}pull_request:([^\n]*(?:\n {8}[^\n]*)*)/m,
	);
	expect(trigger).not.toBeNull();
	expect(trigger[1].trim()).toBe('');
});

it('matches the CI browser image to all locked Playwright packages', () => {
	const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
	const image = workflow.match(
		/image: mcr\.microsoft\.com\/playwright:v([\d.]+)-noble\b/,
	);
	expect(
		image,
		'A version-matched browser image is required.',
	).not.toBeNull();
	const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
	for (const name of ['@playwright/test', 'playwright', 'playwright-core'])
		expect(image[1], name).toBe(
			lock.packages[`node_modules/${name}`].version,
		);
});

it('allows browser diagnostics to finish before the CI job timeout', () => {
	const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
	const browserJob = workflow.split(/^ {4}browser:\s*$/m)[1];
	const jobMinutes = browserJob.match(/timeout-minutes: (\d+)/);
	const suiteMs = browserJob.match(/--global-timeout=(\d+)/);
	expect(jobMinutes, 'The browser job needs a timeout.').not.toBeNull();
	expect(suiteMs, 'The browser suite needs a timeout.').not.toBeNull();
	expect(Number(suiteMs[1])).toBeGreaterThan(0);
	expect(Number(suiteMs[1])).toBeLessThan(Number(jobMinutes[1]) * 60 * 1000);
});

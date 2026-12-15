import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { serveDemo } from './demo-fixture.js';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const tag = pkg.name.split('/').at(-1).toLowerCase();

test.beforeAll(() => {
	execFileSync(process.execPath, ['scripts/build-pages.js']);
});

test('staged generated examples keep source, native content, and compact copied snippets', async ({
	page,
}) => {
	await serveDemo(page);
	await page.goto('http://code-demo.test/_site/demo/index.html');
	const content = page.locator(`#basic-example .demo ${tag}`);
	await expect(content).toHaveText('Content goes here');
	await expect
		.poll(() =>
			page.evaluate((name) => Boolean(customElements.get(name)), tag),
		)
		.toBe(true);
	const code = page.locator('#basic-example pre code');
	await expect(code).toContainText('Content goes here');
	await page
		.locator('#basic-example')
		.getByRole('button', { name: 'Copy', exact: true })
		.click();
	await expect
		.poll(() => page.evaluate(() => window.copiedSnippet))
		.toBe(
			`<${pkg.name.split('/').at(-1)}>\n  <p>Content goes here</p>\n</${pkg.name.split('/').at(-1)}>`,
		);
	await page.setViewportSize({ width: 320, height: 800 });
	await expect
		.poll(() =>
			page.evaluate(
				() => document.documentElement.scrollWidth <= innerWidth,
			),
		)
		.toBe(true);
});

test('staged generated examples retain their source and content without JavaScript', async ({
	browser,
}) => {
	const context = await browser.newContext({ javaScriptEnabled: false });
	try {
		const page = await context.newPage();
		await serveDemo(page);
		await page.goto('http://code-demo.test/_site/demo/index.html');
		await expect(page.locator(`#basic-example .demo ${tag}`)).toHaveText(
			'Content goes here',
		);
		await expect(page.locator('#basic-example pre')).toContainText(
			'Content goes here',
		);
		await page.locator('#basic-example pre').focus();
		await expect(page.locator('#basic-example pre')).toBeFocused();
	} finally {
		await context.close();
	}
});

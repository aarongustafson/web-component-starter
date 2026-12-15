import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { serveDemo } from './demo-fixture.js';
import { buildExamples } from '../../scripts/build-examples.js';
import { buildPages } from '../../scripts/build-pages.js';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const tag = pkg.name.split('/').at(-1).toLowerCase();
let documentRoot;

test.beforeAll(async () => {
	execFileSync(process.execPath, ['scripts/build-pages.js']);
	documentRoot = await mkdtemp(join(tmpdir(), 'starter-document-demo-'));
	for (const file of [
		'examples',
		'demo',
		'package.json',
		'README.md',
		'LICENSE',
		'index.js',
		'define.js',
		`${pkg.name.split('/').at(-1)}.js`,
		'custom-elements.json',
	])
		await cp(file, join(documentRoot, file), { recursive: true });
	const path = join(documentRoot, 'examples/basic/example.json');
	const metadata = JSON.parse(await readFile(path, 'utf8'));
	metadata.live.context = 'document';
	metadata.live.registration = 'registration.html';
	metadata.frame = {
		title: 'Independent example',
		openLabel: 'Open example separately',
		height: 240,
	};
	await writeFile(path, JSON.stringify(metadata));
	await writeFile(
		join(documentRoot, 'examples/basic/registration.html'),
		'<script type="module" src="../../define.js"></script>',
	);
	await buildExamples({ cwd: documentRoot });
	await buildPages({ cwd: documentRoot });
});

test.afterAll(async () => {
	if (documentRoot) await rm(documentRoot, { recursive: true, force: true });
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

for (const javaScriptEnabled of [true, false]) {
	test(`document examples reflow at 320px with JavaScript ${javaScriptEnabled ? 'enabled' : 'disabled'}`, async ({
		browser,
	}) => {
		const context = await browser.newContext({
			javaScriptEnabled,
			viewport: { width: 320, height: 800 },
		});
		try {
			const page = await context.newPage();
			await serveDemo(page);
			await page.route(
				'http://code-demo.test/document-fixture/**',
				async (route) => {
					const path = new URL(route.request().url()).pathname.slice(
						'/document-fixture/'.length,
					);
					const contentType = path.endsWith('.js')
						? 'text/javascript'
						: path.endsWith('.css')
							? 'text/css'
							: 'text/html';
					await route.fulfill({
						body: await readFile(join(documentRoot, '_site', path)),
						contentType,
					});
				},
			);
			await page.goto(
				'http://code-demo.test/document-fixture/demo/index.html',
			);
			const frame = page.locator('#basic-example iframe');
			await expect(frame).toHaveAttribute('title', 'Independent example');
			await expect(
				page.frameLocator('#basic-example iframe').locator(tag),
			).toHaveText('Content goes here');
			await expect
				.poll(() =>
					frame.evaluate((element) => {
						const box = element.getBoundingClientRect();
						const parent =
							element.parentElement.getBoundingClientRect();
						return (
							box.left >= parent.left &&
							box.right <= parent.right &&
							document.documentElement.scrollWidth <= innerWidth
						);
					}),
				)
				.toBe(true);
			const link = page.getByRole('link', {
				name: 'Open example separately',
			});
			await link.focus();
			await expect(link).toBeFocused();
			await page.keyboard.press('Enter');
			await expect(page).toHaveURL(
				/examples\/documents\/basic-example\.html$/,
			);
			await expect(page.locator(tag)).toHaveText('Content goes here');
		} finally {
			await context.close();
		}
	});
}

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

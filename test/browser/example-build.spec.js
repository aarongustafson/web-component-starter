import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { expectPairLayout, serveDemo } from './demo-fixture.js';
import { buildExamples } from '../../scripts/build-examples.js';
import { buildPages } from '../../scripts/build-pages.js';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const tag = pkg.name.split('/').at(-1).toLowerCase();
let documentRoot;
let behaviorRoot;
let mixedPages;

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
	const mixedIndexPath = join(documentRoot, 'examples/index.json');
	const mixedIndexSource = await readFile(mixedIndexPath, 'utf8');
	const mixedIndex = JSON.parse(mixedIndexSource);
	mixedIndex.pages[0].codeLiveTabs = false;
	mixedIndex.pages[1].registration = mixedIndex.pages[0].registration;
	await writeFile(mixedIndexPath, JSON.stringify(mixedIndex));
	mixedPages = await buildExamples({ cwd: documentRoot, write: false });
	await writeFile(mixedIndexPath, mixedIndexSource);
	await cp(
		join(documentRoot, 'examples/basic'),
		join(documentRoot, 'examples/documents/scrolling'),
		{ recursive: true },
	);
	const path = join(
		documentRoot,
		'examples/documents/scrolling/example.json',
	);
	const metadata = JSON.parse(await readFile(path, 'utf8'));
	metadata.live.context = 'document';
	metadata.live.registration = 'registration.html';
	metadata.live.behavior = { file: 'behavior.js', export: 'mount' };
	metadata.live.styles = ['document.css'];
	metadata.storybook = false;
	metadata.frame = {
		title: 'Independent example',
		openLabel: 'Open example separately',
		height: 240,
	};
	await writeFile(path, JSON.stringify(metadata));
	await writeFile(
		join(documentRoot, 'examples/documents/scrolling/registration.html'),
		'<script type="module" src="../../define.js"></script>',
	);
	await writeFile(
		join(documentRoot, 'examples/documents/scrolling/behavior.js'),
		'export function mount(root) { root.dataset.documentMounted = "true"; return () => {}; }\n',
	);
	const fragmentPath = join(
		documentRoot,
		'examples/documents/scrolling/example.html',
	);
	await writeFile(
		fragmentPath,
		`${await readFile(fragmentPath, 'utf8')}\n<img src="../assets/document-image.svg" alt="Synthetic square">\n`,
	);
	await writeFile(
		join(documentRoot, 'examples/documents/scrolling/document.css'),
		'body { background-image: url("../assets/document-background.svg"); }\n',
	);
	await writeFile(
		join(documentRoot, 'examples/document-asset.svg'),
		'<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="black"/></svg>',
	);
	await writeFile(
		join(documentRoot, 'runtime-helper.js'),
		'globalThis.stagedRuntimeDependencyLoaded = true;\n',
	);
	const componentPath = join(
		documentRoot,
		`${pkg.name.split('/').at(-1)}.js`,
	);
	await writeFile(
		componentPath,
		`import './runtime-helper.js';\n${await readFile(componentPath, 'utf8')}`,
	);
	const indexPath = join(documentRoot, 'examples/index.json');
	const index = JSON.parse(await readFile(indexPath, 'utf8'));
	index.pages[0].sections[0].example = 'documents/scrolling/example.json';
	index.publicFiles.push('runtime-helper.js');
	index.assets = [
		{
			file: 'document-asset.svg',
			output: 'examples/assets/document-image.svg',
		},
		{
			file: 'document-asset.svg',
			output: 'examples/assets/document-background.svg',
		},
	];
	await writeFile(indexPath, JSON.stringify(index));
	const translatedPath = join(
		documentRoot,
		'examples/attribute/example.json',
	);
	const translated = JSON.parse(await readFile(translatedPath, 'utf8'));
	translated.lang = 'ar';
	translated.dir = 'rtl';
	translated.labels = { code: 'مثال الشفرة', live: 'مثال مباشر' };
	await writeFile(translatedPath, JSON.stringify(translated));
	await writeFile(
		join(documentRoot, 'examples/attribute/example.html'),
		`<${tag}><p>مثال</p></${tag}>`,
	);
	await writeFile(
		join(documentRoot, 'README.md'),
		`# Example reference\n\n| Setting | Meaning |\n| --- | --- |\n| ${'WideTableValue'.repeat(12)} | A deliberately wide table cell. |\n\n## Another table\n\n| Setting | Meaning |\n| --- | --- |\n| Short | Another setting. |\n`,
	);
	await buildExamples({ cwd: documentRoot });
	await buildPages({ cwd: documentRoot });
	behaviorRoot = await mkdtemp(join(tmpdir(), 'starter-behavior-demo-'));
	await cp(documentRoot, behaviorRoot, { recursive: true });
	const behaviorIndexPath = join(behaviorRoot, 'examples/index.json');
	const behaviorIndex = JSON.parse(await readFile(behaviorIndexPath, 'utf8'));
	behaviorIndex.pages[0].sections[1] = {
		id: 'manual-registration',
		title: 'Legacy group alias',
		description: 'attribute/description.html',
		examples: ['attribute/example.json'],
	};
	behaviorIndex.pages[0].sections.push({ example: 'unpkg/example.json' });
	await writeFile(behaviorIndexPath, JSON.stringify(behaviorIndex));
	for (const folder of ['attribute', 'esm', 'unpkg']) {
		const path = join(behaviorRoot, `examples/${folder}/example.json`);
		const metadata = JSON.parse(await readFile(path, 'utf8'));
		metadata.live.behavior = { file: 'behavior.js', export: 'mount' };
		await writeFile(path, JSON.stringify(metadata));
		await writeFile(
			join(behaviorRoot, `examples/${folder}/behavior.js`),
			'export function mount(root) { root.dataset.mountCount = String(Number(root.dataset.mountCount ?? 0) + 1); return () => {}; }\n',
		);
	}
	await buildExamples({ cwd: behaviorRoot });
	await buildPages({ cwd: behaviorRoot });
});

test.afterAll(async () => {
	if (documentRoot) await rm(documentRoot, { recursive: true, force: true });
	if (behaviorRoot) await rm(behaviorRoot, { recursive: true, force: true });
});

async function serveBehaviorFixture(page) {
	await serveDemo(page);
	await page.route(
		'http://code-demo.test/behavior-fixture/**',
		async (route) => {
			const path = new URL(route.request().url()).pathname.slice(
				'/behavior-fixture/'.length,
			);
			await route.fulfill({
				body: await readFile(join(behaviorRoot, '_site', path)),
				contentType: path.endsWith('.js')
					? 'text/javascript'
					: path.endsWith('.css')
						? 'text/css'
						: path.endsWith('.svg')
							? 'image/svg+xml'
							: 'text/html',
			});
		},
	);
}

for (const mode of ['light', 'dark', 'forced-colors']) {
	test(`staged README keeps readable code and keyboard focus in ${mode}`, async ({
		page,
	}) => {
		await page.emulateMedia({
			colorScheme: mode === 'dark' ? 'dark' : 'light',
			forcedColors: mode === 'forced-colors' ? 'active' : 'none',
		});
		await serveDemo(page);
		await page.goto('http://code-demo.test/_site/index.html');
		const code = page.locator('pre').first();
		await expect(code).toHaveAttribute('tabindex', '0');
		await code.focus();
		await expect(code).toBeFocused();
		const contrasts = await page
			.locator('body, pre')
			.evaluateAll((nodes) => {
				const luminance = (color) => {
					const channels = color
						.match(/[\d.]+/g)
						.slice(0, 3)
						.map((value) => {
							const channel = Number(value) / 255;
							return channel <= 0.04045
								? channel / 12.92
								: ((channel + 0.055) / 1.055) ** 2.4;
						});
					return (
						channels[0] * 0.2126 +
						channels[1] * 0.7152 +
						channels[2] * 0.0722
					);
				};
				return nodes.map((node) => {
					const style = getComputedStyle(node);
					const foreground = luminance(style.color);
					const background = luminance(style.backgroundColor);
					return (
						(Math.max(foreground, background) + 0.05) /
						(Math.min(foreground, background) + 0.05)
					);
				});
			});
		for (const ratio of contrasts)
			expect(ratio).toBeGreaterThanOrEqual(4.5);
	});
}

test('landing tables scroll by keyboard without overflowing a 320px page', async ({
	page,
}) => {
	await page.setViewportSize({ width: 320, height: 800 });
	await serveBehaviorFixture(page);
	await page.goto('http://code-demo.test/behavior-fixture/index.html');
	const table = page.locator('table').first();
	await expect(table).toBeVisible();
	const scroller = page.getByRole('region', { name: 'Scrollable table 1' });
	await expect(scroller).toBeVisible();
	await expect(scroller.getByRole('table')).toHaveCount(1);
	const dimensions = await scroller.evaluate((element) => ({
		tableOverflows: element.scrollWidth > element.clientWidth,
		pageOverflows: document.documentElement.scrollWidth > innerWidth,
		overflowX: getComputedStyle(element).overflowX,
	}));
	expect(dimensions.tableOverflows).toBe(true);
	expect(dimensions.overflowX).toBe('auto');
	expect(dimensions.pageOverflows).toBe(false);
	await page.keyboard.press('Tab');
	await expect(scroller).toBeFocused();
	const outline = await scroller.evaluate((element) => {
		const style = getComputedStyle(element);
		return { style: style.outlineStyle, width: style.outlineWidth };
	});
	expect(outline.style).toBe('solid');
	expect(parseFloat(outline.width)).toBeGreaterThanOrEqual(2);
	await page.keyboard.press('ArrowRight', { delay: 100 });
	await expect
		.poll(() => scroller.evaluate((element) => element.scrollLeft))
		.toBeGreaterThan(0);
	await page.keyboard.press('Tab');
	await expect(
		page.getByRole('region', { name: 'Scrollable table 2' }),
	).toBeFocused();
});

test('mounts only an example’s own live root, not a legacy group alias', async ({
	page,
}) => {
	const requests = [];
	page.on('request', (request) => {
		if (request.url().endsWith('/examples/esm/behavior.js'))
			requests.push(request.url());
	});
	await serveBehaviorFixture(page);
	await page.goto('http://code-demo.test/behavior-fixture/demo/index.html');
	await expect(page.locator('#attribute-example .demo')).toHaveAttribute(
		'data-mount-count',
		'1',
	);
	expect(requests).toEqual([]);
});

test('initializes independent examples while an optional behavior is still loading', async ({
	page,
}) => {
	await serveBehaviorFixture(page);
	let release;
	const blocked = new Promise((resolve) => {
		release = resolve;
	});
	await page.route('**/examples/unpkg/behavior.js', async (route) => {
		await blocked;
		await route.fallback();
	});
	await page.goto('http://code-demo.test/behavior-fixture/demo/index.html', {
		waitUntil: 'commit',
	});
	try {
		await expect(page.locator('#attribute-example .demo')).toHaveAttribute(
			'data-mount-count',
			'1',
		);
	} finally {
		release();
		await page.waitForLoadState('load');
	}
	await expect(page.locator('#automatic-registration .demo')).toHaveAttribute(
		'data-mount-count',
		'1',
	);
});

test('reports a failed behavior without preventing other examples from initializing', async ({
	page,
}) => {
	const errors = [];
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(message.text());
	});
	await serveBehaviorFixture(page);
	await page.route('**/examples/unpkg/behavior.js', (route) =>
		route.abort('failed'),
	);
	await page.goto('http://code-demo.test/behavior-fixture/demo/index.html');
	await expect(page.locator('#attribute-example .demo')).toHaveAttribute(
		'data-mount-count',
		'1',
	);
	await expect
		.poll(() =>
			errors.some((message) =>
				message.includes('Example behavior could not load:'),
			),
		)
		.toBe(true);
});

test('a shared shell keeps static pages quiet and other pages’ tabs operable', async ({
	page,
}) => {
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(message.text());
	});
	await serveDemo(page, { tabs: true });
	await page.route('http://code-demo.test/demo/*.html', (route) => {
		const path = new URL(route.request().url()).pathname.slice(1);
		const html = mixedPages.get(path);
		if (!html) throw new Error(`Missing generated fixture: ${path}`);
		return route.fulfill({ contentType: 'text/html', body: html });
	});
	await page.goto('http://code-demo.test/demo/index.html');
	await expect(page.locator('[data-demo-tabs]')).toHaveCount(0);
	await expect(
		page.locator('#demo-tabs-controls, #demo-tabs-status'),
	).toHaveCount(0);
	await expect(
		page.locator('#basic-example micro-lighter').getByRole('button'),
	).toBeVisible();
	for (const width of [320, 1400]) {
		await page.setViewportSize({ width, height: 900 });
		await expectPairLayout(page.locator('.code-demo-pair').first(), width);
	}
	await page.goto('http://code-demo.test/demo/esm.html');
	const toggle = page.locator('#demo-tabs-controls button');
	await expect(toggle).toHaveAttribute('aria-pressed', 'true');
	await toggle.focus();
	await page.keyboard.press('Space');
	await expect(toggle).toHaveAttribute('aria-pressed', 'false');
	await expectPairLayout(page.locator('.code-demo-pair').first(), 1400);
	await expect(page.locator('#demo-tabs-status')).toBeHidden();
	expect(errors).toEqual([]);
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
	for (const container of [
		page.locator('#basic-example pre'),
		page.locator('#basic-example .demo'),
	]) {
		await expect(container).not.toHaveAttribute('lang');
		await expect(container).not.toHaveAttribute('dir');
		expect(
			await container.evaluate((element) => element.matches(':lang(en)')),
		).toBe(true);
		await expect(container).toHaveCSS('direction', 'ltr');
	}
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
			const assetStatuses = new Map();
			page.on('response', (response) => {
				if (/document-(?:image|background)\.svg$/.test(response.url()))
					assetStatuses.set(
						response.url().split('/').at(-1),
						response.status(),
					);
			});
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
							: path.endsWith('.svg')
								? 'image/svg+xml'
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
			const translated = page.locator('#attribute-example');
			await expect(translated.locator('pre')).toHaveAttribute(
				'lang',
				'ar',
			);
			await expect(translated.locator('pre')).toHaveAttribute(
				'data-language',
				'html',
			);
			await expect(translated.locator('.demo')).toHaveAttribute(
				'lang',
				'ar',
			);
			await expect(translated.locator('.demo')).toHaveCSS(
				'direction',
				'rtl',
			);
			await expect(translated.locator(`.demo ${tag}`)).toHaveText('مثال');
			expect(
				await translated
					.locator('h2')
					.evaluate((element) => element.matches(':lang(en)')),
			).toBe(true);
			await expect(translated.locator('pre code')).not.toContainText(
				'lang=',
			);
			await expect(translated.locator('pre code')).not.toContainText(
				'dir=',
			);
			const frame = page.locator('#basic-example iframe');
			await expect(frame).toHaveAttribute('title', 'Independent example');
			await expect(
				page.frameLocator('#basic-example iframe').locator(tag),
			).toHaveText('Content goes here');
			await expect(
				page.frameLocator('#basic-example iframe').locator('html'),
			).toHaveAttribute('lang', 'en');
			await expect(
				page.frameLocator('#basic-example iframe').locator('body'),
			).toHaveAttribute('data-demo-page', 'embedded');
			const image = page
				.frameLocator('#basic-example iframe')
				.getByRole('img', { name: 'Synthetic square' });
			await expect(image).toBeVisible();
			await expect
				.poll(() => image.evaluate((element) => element.naturalWidth))
				.toBe(1);
			await expect
				.poll(() => assetStatuses.get('document-image.svg'))
				.toBe(200);
			await expect
				.poll(() => assetStatuses.get('document-background.svg'))
				.toBe(200);
			if (javaScriptEnabled) {
				await expect(
					page.frameLocator('#basic-example iframe').locator('body'),
				).toHaveAttribute('data-document-mounted', 'true');
				await expect
					.poll(() =>
						page
							.frameLocator('#basic-example iframe')
							.locator('body')
							.evaluate(
								(_, name) =>
									Boolean(customElements.get(name)) &&
									window.stagedRuntimeDependencyLoaded ===
										true,
								tag,
							),
					)
					.toBe(true);
			}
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

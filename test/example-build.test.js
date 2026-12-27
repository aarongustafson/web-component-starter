import { execFileSync } from 'node:child_process';
import {
	cp,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { format, resolveConfig } from 'prettier';
import { buildExamples, selectSource } from '../scripts/build-examples.js';
import { buildPages } from '../scripts/build-pages.js';

const temporary = [];
afterEach(async () => {
	for (const root of temporary.splice(0))
		await rm(root, { recursive: true, force: true });
});

it('preserves a localized page shell and language scopes without changing sibling pages', async () => {
	const root = await fixture();
	const baseline = await buildExamples({ cwd: root, write: false });
	const path = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(path, 'utf8'));
	index.pages[1].shell = 'esm/page-fr.html';
	await writeFile(path, JSON.stringify(index));
	await writeFile(
		join(root, 'examples/esm/page-fr.html'),
		'<!doctype html><html lang="fr"><head><title>{{title}}</title></head><body><a href="#main">Aller aux exemples</a><main id="main">{{content}}</main>{{registration}}</body></html>',
	);
	const examplePath = join(root, 'examples/esm/example.json');
	const example = JSON.parse(await readFile(examplePath, 'utf8'));
	example.lang = 'fr';
	await writeFile(examplePath, JSON.stringify(example));
	const outputs = await buildExamples({ cwd: root, write: false });
	const page = new DOMParser().parseFromString(
		outputs.get('demo/esm.html'),
		'text/html',
	);
	expect(page.documentElement.lang).toBe('fr');
	expect(page.querySelector('a').textContent).toBe('Aller aux exemples');
	expect(page.querySelector('.demo').lang).toBe('');
	expect(page.querySelector('micro-lighter').lang).toBe('en');
	expect(page.querySelector('pre').lang).toBe('fr');
	expect(outputs.get('demo/index.html')).toBe(
		baseline.get('demo/index.html'),
	);
	expect(outputs.get('demo/index.html')).toContain('<html lang="en">');
	expect(outputs.get('demo/index.html')).not.toContain('Aller aux exemples');
});

it.each(['', null, 42, 'missing.html', '../../outside.html'])(
	'rejects invalid, missing, or escaping per-page shell %s before writing',
	async (shell) => {
		const root = await fixture();
		const path = join(root, 'examples/index.json');
		const index = JSON.parse(await readFile(path, 'utf8'));
		index.pages[1].shell = shell;
		await writeFile(path, JSON.stringify(index));
		await writeFile(join(root, 'demo/index.html'), 'Retained output');
		await expect(buildExamples({ cwd: root })).rejects.toThrow();
		expect(await readFile(join(root, 'demo/index.html'), 'utf8')).toBe(
			'Retained output',
		);
	},
);

it('rejects symlinked per-page shells before writing output', async () => {
	const root = await fixture();
	const path = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(path, 'utf8'));
	index.pages[1].shell = 'esm/symlink.html';
	await writeFile(path, JSON.stringify(index));
	await symlink(
		join(root, 'examples/page.html'),
		join(root, 'examples/esm/symlink.html'),
	);
	await expect(buildExamples({ cwd: root })).rejects.toThrow(/ordinary/);
});

it('confines optional per-page head inputs and emits them before styles without leaking to siblings', async () => {
	const root = await fixture();
	const indexPath = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(indexPath, 'utf8'));
	index.pages[1].head = 'esm/head.html';
	await writeFile(indexPath, JSON.stringify(index));
	await writeFile(
		join(root, 'examples/esm/head.html'),
		'<script>globalThis.styleResults = new WeakMap();</script>',
	);
	const shell = await readFile(join(root, 'examples/page.html'), 'utf8');
	await writeFile(
		join(root, 'examples/page.html'),
		shell.replace('<head>', '<head>{{head}}'),
	);
	const outputs = await buildExamples({ cwd: root, write: false });
	const html = outputs.get('demo/esm.html');
	expect(html.match(/globalThis\.styleResults/g)).toHaveLength(1);
	expect(html.indexOf('globalThis.styleResults')).toBeLessThan(
		html.indexOf('rel="stylesheet"'),
	);
	expect(outputs.get('demo/index.html')).not.toContain(
		'globalThis.styleResults',
	);
	index.pages[1].head = 'esm/missing.html';
	await writeFile(indexPath, JSON.stringify(index));
	await expect(buildExamples({ cwd: root, write: false })).rejects.toThrow(
		/ENOENT/,
	);
	index.pages[1].head = '../../outside.html';
	await writeFile(indexPath, JSON.stringify(index));
	await expect(buildExamples({ cwd: root, write: false })).rejects.toThrow(
		/escapes/,
	);
});

async function fixture() {
	const root = await mkdtemp(join(tmpdir(), 'starter-examples-'));
	temporary.push(root);
	for (const file of [
		'examples',
		'demo',
		'package.json',
		'README.md',
		'LICENSE',
		'index.js',
		'define.js',
		'COMPONENT-NAME.js',
		'custom-elements.json',
	])
		await cp(file, join(root, file), { recursive: true });
	return root;
}

async function documentFixture(output) {
	const root = await fixture();
	const path = join(root, 'examples/basic/example.json');
	const metadata = JSON.parse(await readFile(path, 'utf8'));
	metadata.live = {
		html: 'example.html',
		context: 'document',
		registration: 'empty-registration.html',
		output,
	};
	metadata.frame = {
		title: 'Native form',
		openLabel: 'Open native form',
		height: 400,
	};
	metadata.storybook = false;
	await writeFile(path, JSON.stringify(metadata));
	await writeFile(join(root, 'examples/basic/empty-registration.html'), '');
	await writeFile(
		join(root, 'examples/basic/example.html'),
		'<dialog id="native-form" open><form method="dialog"><fieldset><legend>Contact</legend><input required></fieldset><fieldset><legend>Notes</legend><textarea></textarea></fieldset><button>Send</button></form></dialog>',
	);
	return root;
}

it('keeps the staged README readable with native light, dark, and forced-color pairs', async () => {
	const root = await fixture();
	await buildExamples({ cwd: root });
	const output = await buildPages({ cwd: root });
	const html = await readFile(join(output, 'index.html'), 'utf8');
	expect(html).toContain('color-scheme:light dark');
	expect(html).toContain('color:CanvasText;background:Canvas');
	expect(html).toContain('color:LinkText');
	expect(html).toContain('color:VisitedText');
	expect(html).toContain('pre code{background:none;color:inherit');
	expect(html).not.toContain('#f4f4f4');
	expect(html).toContain('<pre tabindex="0">');
	expect(html).not.toContain('<pre>');
});

it('preserves grouped examples in the top-level styled walkthrough order', async () => {
	const root = await fixture();
	const path = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(path, 'utf8'));
	index.pages[0].sections[1] = {
		id: 'labels',
		title: 'Labels',
		description: 'attribute/description.html',
		examples: [index.pages[0].sections[1].example],
	};
	await writeFile(path, JSON.stringify(index));
	const outputs = await buildExamples({ cwd: root, write: false });
	const template = document.createElement('template');
	template.innerHTML = outputs.get('demo/index.html');
	expect(
		Array.from(
			template.content.querySelectorAll('main > .demo-section'),
			(section) => section.id,
		),
	).toEqual(['basic-example', 'labels']);
});

it('keeps embedded grid styles stable under the project HTML formatter', async () => {
	const root = await documentFixture('demo/no-script.html');
	await cp('.prettierrc', join(root, '.prettierrc'));
	await writeFile(
		join(root, 'examples/styles.css'),
		'[data-controls] {\n\tgrid-template-columns: minmax(4.5rem, 1fr) minmax(0, 2fr) minmax(\n\t\t4.5rem,\n\t\t1fr\n\t);\n}\n',
	);
	const outputs = await buildExamples({ cwd: root, write: false });
	const html = outputs.get('demo/no-script.html');
	expect(
		await format(html, {
			...(await resolveConfig(join(root, 'package.json'))),
			parser: 'html',
		}),
	).toBe(html);
});

it('keeps source coordinates and highlighting while using two-space indentation', () => {
	const source = selectSource(
		'<div>\n\t<x-test\n\t\tdata-value="a\tb"></x-test>\n</div>\n',
		{ language: 'html', include: ['L2-L3'], highlight: ['L3'] },
		'x-test',
	);
	expect(source.code).toBe('<x-test\n  data-value="a\tb"></x-test>');
	expect(source.marked).toContain('<mark>');
	expect(source.marked.replace(/<\/?mark>/g, '')).toContain('  data-value=');
});

it('highlights HTML component tags regardless of authored casing without changing source', () => {
	const html = '<X-Test data-value="unchanged">Content</X-TEST>';
	const source = selectSource(html, { language: 'html' }, 'x-test');
	expect(source.code).toBe(html);
	expect(source.marked).toBe(
		'<mark>&lt;X-Test data-value=&quot;unchanged&quot;&gt;</mark>Content<mark>&lt;/X-TEST&gt;</mark>',
	);
});

it.each([
	{
		root: '<html lang="en">',
		lang: 'en',
		dir: 'ltr',
		outputLang: null,
		codeLang: null,
		controlLang: null,
		outputDir: null,
	},
	{
		root: '<html lang="en">',
		lang: 'es',
		dir: 'ltr',
		outputLang: 'es',
		codeLang: 'es',
		controlLang: null,
		outputDir: null,
	},
	{
		root: '<html lang="en">',
		lang: 'ar',
		dir: 'rtl',
		outputLang: 'ar',
		codeLang: 'ar',
		controlLang: null,
		outputDir: 'rtl',
	},
	{
		root: '<html lang="ar" dir="rtl">',
		lang: 'en',
		dir: 'ltr',
		outputLang: 'en',
		codeLang: null,
		controlLang: 'en',
		outputDir: 'ltr',
	},
	{
		root: "<html lang = 'AR' dir = 'RTL'>",
		lang: 'ar',
		dir: 'rtl',
		outputLang: null,
		codeLang: 'ar',
		controlLang: 'en',
		outputDir: null,
	},
])(
	'separates English controls from $lang/$dir code and live scopes under $root',
	async ({
		root: htmlRoot,
		lang,
		dir,
		outputLang,
		outputDir,
		codeLang,
		controlLang,
	}) => {
		const root = await fixture();
		const shellPath = join(root, 'examples/page.html');
		await writeFile(
			shellPath,
			(await readFile(shellPath, 'utf8')).replace(
				'<html lang="en">',
				htmlRoot,
			),
		);
		const metadataPath = join(root, 'examples/basic/example.json');
		const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
		metadata.lang = lang;
		metadata.dir = dir;
		await writeFile(metadataPath, JSON.stringify(metadata));
		const outputs = await buildExamples({ cwd: root, write: false });
		const template = document.createElement('template');
		template.innerHTML = outputs.get('demo/index.html');
		const example = template.content.querySelector('#basic-example');
		expect(example.querySelector('pre').getAttribute('lang')).toBe(
			codeLang,
		);
		expect(
			example.querySelector('micro-lighter').getAttribute('lang'),
		).toBe(controlLang);
		expect(example.querySelector('pre').getAttribute('data-language')).toBe(
			'html',
		);
		expect(example.querySelector('.demo').getAttribute('lang')).toBe(
			outputLang,
		);
		expect(example.querySelector('.demo').getAttribute('dir')).toBe(
			outputDir,
		);
		expect(example.querySelector('h2').hasAttribute('lang')).toBe(false);
		const catalog = JSON.parse(outputs.get('examples/catalog.json'));
		expect(catalog.examples[0].lang).toBe(lang);
		expect(catalog.examples[0].dir).toBe(dir);
	},
);

it('can keep a page’s code and live examples together without outer tabs', async () => {
	const root = await fixture();
	const indexPath = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(indexPath, 'utf8'));
	index.pages[0].codeLiveTabs = false;
	await writeFile(indexPath, JSON.stringify(index));
	const outputs = await buildExamples({ cwd: root, write: false });
	const template = document.createElement('template');
	template.innerHTML = outputs.get('demo/index.html');
	expect(template.content.querySelector('[data-demo-tabs]')).toBeNull();
	expect(
		template.content.querySelector(
			'#demo-tabs-controls, #demo-tabs-status',
		),
	).toBeNull();
	const pairs = template.content.querySelectorAll('.code-demo-pair');
	expect(pairs.length).toBeGreaterThan(0);
	for (const pair of pairs) {
		expect(pair.children.length).toBe(2);
		expect(pair.children[0].matches('micro-lighter')).toBe(true);
		expect(pair.children[1].matches('.demo')).toBe(true);
		expect(pair.querySelector('pre code').textContent).toContain(
			'<COMPONENT-NAME',
		);
		expect(pair.querySelector('.demo COMPONENT-NAME')).not.toBeNull();
	}
	expect(outputs.get('demo/esm.html')).toContain('data-demo-tabs');
	template.innerHTML = outputs.get('demo/esm.html');
	expect(
		template.content.querySelector('#demo-tabs-controls button'),
	).not.toBeNull();
	expect(template.content.querySelector('#demo-tabs-status')).not.toBeNull();
});

it('rejects invalid page layout choices before replacing generated files', async () => {
	const root = await fixture();
	const indexPath = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(indexPath, 'utf8'));
	index.pages[1].codeLiveTabs = 'false';
	await writeFile(indexPath, JSON.stringify(index));
	const previous = await readFile(join(root, 'demo/index.html'));
	await expect(buildExamples({ cwd: root })).rejects.toThrow(
		'codeLiveTabs must be a boolean',
	);
	expect(await readFile(join(root, 'demo/index.html'))).toEqual(previous);
});

it('keeps generated examples current and the native fragment separate from display snippets', async () => {
	const outputs = await buildExamples({ write: false });
	for (const [file, contents] of outputs)
		expect(await readFile(file), file).toEqual(Buffer.from(contents));
	const catalog = JSON.parse(outputs.get('examples/catalog.json'));
	expect(catalog.publicFiles).toContain('COMPONENT-NAME.js');
	expect(catalog.publicFiles).toContain('custom-elements.json');
	const example = catalog.examples.find(({ id }) => id === 'basic-example');
	expect(example.html).toContain('<p>Content goes here</p>');
	expect(example.sources[0].code).toContain('  <p>Content goes here</p>');
	expect(example.sources[0].marked).toContain(
		'<mark>&lt;COMPONENT-NAME&gt;</mark>',
	);
	expect(outputs.get('demo/index.html')).toContain('presentation="linear"');
	expect(outputs.get('demo/esm.html')).toContain('id="manual-registration"');
	expect(outputs.get('demo/unpkg.html')).toContain(
		'id="automatic-registration"',
	);
});

it('stages only declared public files, not authoring inputs or development dependencies', async () => {
	const root = await fixture();
	await writeFile(
		join(root, 'README.md'),
		`${await readFile(join(root, 'README.md'), 'utf8')}\n[Setup](SETUP.md)\n[Guide](demo/README.md)\n[Live demo](demo/index.html)\n`,
	);
	await buildExamples({ cwd: root });
	const output = await buildPages({ cwd: root });
	expect(await readFile(join(output, 'COMPONENT-NAME.js'), 'utf8')).toBe(
		await readFile('COMPONENT-NAME.js', 'utf8'),
	);
	for (const file of [
		'package.json',
		'examples/catalog.json',
		'examples/index.json',
		'node_modules/prettier/package.json',
	])
		await expect(readFile(join(output, file))).rejects.toMatchObject({
			code: 'ENOENT',
		});
	const readme = await readFile(join(output, 'index.html'), 'utf8');
	const { repository } = JSON.parse(
		await readFile(join(root, 'examples/index.json'), 'utf8'),
	);
	expect(readme).toContain('<!DOCTYPE html>');
	expect(readme).toContain(
		`https://github.com/${repository}/blob/main/SETUP.md`,
	);
	expect(readme).toContain(
		`https://github.com/${repository}/blob/main/demo/README.md`,
	);
	expect(readme).not.toContain('href="demo/README.md"');
	expect(readme).toContain('href="demo/index.html"');
});

it('stages the authored page set without requiring an unconfigured CDN page', async () => {
	const root = await fixture();
	const path = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(path, 'utf8'));
	const sharedPage = index.pages.find(
		(page) => page.output === 'demo/unpkg.html',
	);
	sharedPage.output = 'demo/shared-labels.html';
	sharedPage.title = 'Shared labels & wording';
	await writeFile(path, JSON.stringify(index));
	await buildExamples({ cwd: root });
	await rm(join(root, 'demo/unpkg.html'));
	const output = await buildPages({ cwd: root });
	expect(await readFile(join(output, 'demo/index.html'), 'utf8')).toContain(
		'<a href="./shared-labels.html">Shared labels &amp; wording</a>',
	);
	expect(
		await readFile(join(output, 'demo/shared-labels.html'), 'utf8'),
	).toContain('automatic-registration');
	await expect(
		readFile(join(output, 'demo/unpkg.html')),
	).rejects.toMatchObject({ code: 'ENOENT' });
});

it('preserves a script-free document at its existing public demo URL', async () => {
	const root = await documentFixture('demo/no-script.html');
	const outputs = await buildExamples({ cwd: root });
	expect(outputs.get('demo/index.html')).toContain('src="no-script.html"');
	const child = outputs.get('demo/no-script.html');
	expect(child).toContain('<body data-demo-page="embedded">');
	const template = document.createElement('template');
	template.innerHTML = child;
	expect(template.content.querySelectorAll('script')).toHaveLength(0);
	expect(
		template.content.querySelectorAll('#native-form fieldset'),
	).toHaveLength(2);
	const output = await buildPages({ cwd: root });
	expect(await readFile(join(output, 'demo/no-script.html'), 'utf8')).toBe(
		child,
	);
});

it('redirects README fragment links to rendered GitHub headings', async () => {
	const root = await fixture();
	await writeFile(
		join(root, 'README.md'),
		'# Component\n\n[Localization](#localization-i18n)\n[Behavior](#behavior-and-completion)\n\n## Localization (i18n)\n\n## Behavior and completion\n',
	);
	await buildExamples({ cwd: root });
	const output = await buildPages({ cwd: root });
	const readme = await readFile(join(output, 'index.html'), 'utf8');
	for (const fragment of ['localization-i18n', 'behavior-and-completion'])
		expect(readme).toContain(
			`href="https://github.com/aarongustafson/web-component-starter/blob/main/README.md#${fragment}"`,
		);
});

it('keeps an authored document footer outside main and confines its source', async () => {
	const root = await documentFixture('demo/footer.html');
	const path = join(root, 'examples/basic/example.json');
	const metadata = JSON.parse(await readFile(path, 'utf8'));
	metadata.live.footer = 'footer.html';
	await writeFile(path, JSON.stringify(metadata));
	await writeFile(
		join(root, 'examples/basic/footer.html'),
		'<footer><a href="./index.html">All examples</a></footer>',
	);
	const outputs = await buildExamples({ cwd: root, write: false });
	const child = outputs.get('demo/footer.html');
	const parsed = new DOMParser().parseFromString(child, 'text/html');
	expect(parsed.querySelector('main footer')).toBeNull();
	expect(parsed.querySelector('body > footer a').textContent).toBe(
		'All examples',
	);
	expect(
		JSON.parse(outputs.get('examples/catalog.json')).examples[0].footer,
	).toContain('<footer>');
	metadata.live.footer = '../footer.html';
	await writeFile(path, JSON.stringify(metadata));
	await expect(buildExamples({ cwd: root, write: false })).rejects.toThrow(
		'escapes',
	);
});

it('runs authored document head content before styles and leaves registration after markup', async () => {
	const root = await documentFixture('demo/early.html');
	const path = join(root, 'examples/basic/example.json');
	const metadata = JSON.parse(await readFile(path, 'utf8'));
	metadata.live.head = 'head.html';
	await writeFile(path, JSON.stringify(metadata));
	await writeFile(
		join(root, 'examples/basic/head.html'),
		'<script>document.documentElement.dataset.theme = localStorage.getItem("saved-theme") || "system";</script>',
	);
	await writeFile(
		join(root, 'examples/basic/empty-registration.html'),
		'<script type="module" src="../define.js"></script>',
	);
	const outputs = await buildExamples({ cwd: root, write: false });
	const child = outputs.get('demo/early.html');
	expect(child.indexOf('localStorage.getItem')).toBeGreaterThan(-1);
	expect(child.indexOf('localStorage.getItem')).toBeLessThan(
		child.indexOf('<style>'),
	);
	expect(child.indexOf('src="../define.js"')).toBeGreaterThan(
		child.indexOf('</main>'),
	);
	const catalog = JSON.parse(outputs.get('examples/catalog.json'));
	expect(catalog.examples[0].head).toContain('localStorage.getItem');
});

it('keeps legacy document output byte-identical when no head content is supplied', async () => {
	const root = await documentFixture('demo/early.html');
	const baseline = await buildExamples({ cwd: root, write: false });
	const path = join(root, 'examples/basic/example.json');
	const metadata = JSON.parse(await readFile(path, 'utf8'));
	metadata.live.head = 'head.html';
	await writeFile(path, JSON.stringify(metadata));
	await writeFile(join(root, 'examples/basic/head.html'), '');
	const outputs = await buildExamples({ cwd: root, write: false });
	expect(outputs.get('demo/early.html')).toBe(
		baseline.get('demo/early.html'),
	);
	expect(
		JSON.parse(baseline.get('examples/catalog.json')).examples[0],
	).not.toHaveProperty('head');
});

it.each(['', null, 42, 'missing.html', '../../../outside.html'])(
	'rejects invalid, missing, or escaping document head source %s before writing',
	async (head) => {
		const root = await documentFixture('demo/early.html');
		const original = await readFile(join(root, 'demo/index.html'), 'utf8');
		const path = join(root, 'examples/basic/example.json');
		const metadata = JSON.parse(await readFile(path, 'utf8'));
		metadata.live.head = head;
		await writeFile(path, JSON.stringify(metadata));
		await expect(buildExamples({ cwd: root })).rejects.toThrow();
		expect(await readFile(join(root, 'demo/index.html'), 'utf8')).toBe(
			original,
		);
	},
);

it('rejects document head declarations on inline examples', async () => {
	const root = await fixture();
	const path = join(root, 'examples/basic/example.json');
	const metadata = JSON.parse(await readFile(path, 'utf8'));
	metadata.live.head = 'head.html';
	await writeFile(path, JSON.stringify(metadata));
	await expect(buildExamples({ cwd: root })).rejects.toThrow(/head/i);
});

it.each(['../outside.html', 'demo/../outside.html', 'demo/index.html'])(
	'rejects unsafe or conflicting document output %s before writing',
	async (output) => {
		const root = await documentFixture(output);
		const original = await readFile(join(root, 'demo/index.html'), 'utf8');
		await expect(buildExamples({ cwd: root })).rejects.toThrow(
			/document.*output|collision/i,
		);
		expect(await readFile(join(root, 'demo/index.html'), 'utf8')).toBe(
			original,
		);
	},
);

it.each(['../outside.html', 'package.json'])(
	'rejects an invalid authored page output %s before replacing a previous stage',
	async (output) => {
		const root = await fixture();
		await buildExamples({ cwd: root });
		const path = join(root, 'examples/index.json');
		const index = JSON.parse(await readFile(path, 'utf8'));
		index.pages[0].output = output;
		await writeFile(path, JSON.stringify(index));
		await mkdir(join(root, '_site'));
		await writeFile(
			join(root, '_site/previous.txt'),
			'Keep the previous site',
		);
		await expect(buildPages({ cwd: root })).rejects.toThrow(/page output/i);
		expect(await readFile(join(root, '_site/previous.txt'), 'utf8')).toBe(
			'Keep the previous site',
		);
	},
);

it('reuses a declared public runtime stylesheet without duplicating its source', async () => {
	const root = await fixture();
	const path = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(path, 'utf8'));
	index.publicFiles.push('component.css');
	index.styles.unshift('../component.css');
	await writeFile(path, JSON.stringify(index));
	const css = '.runtime-control { display: flex; }\n';
	await writeFile(join(root, 'component.css'), css);
	const outputs = await buildExamples({ cwd: root });
	expect(JSON.parse(outputs.get('examples/catalog.json')).styles).toContain(
		css,
	);
	expect(outputs.get('demo/styles.css').replace(/\s+/g, ' ')).toContain(
		css.replace(/\s+/g, ' '),
	);
	const output = await buildPages({ cwd: root });
	expect(await readFile(join(output, 'component.css'), 'utf8')).toBe(css);
	expect(await readFile(join(root, 'component.css'), 'utf8')).toBe(css);
});

it.each(['../private.css', '../README.md'])(
	'refuses parent style input %s outside the declared public CSS contract',
	async (file) => {
		const root = await fixture();
		const path = join(root, 'examples/index.json');
		const index = JSON.parse(await readFile(path, 'utf8'));
		index.styles.push(file);
		await writeFile(path, JSON.stringify(index));
		await writeFile(
			join(root, 'private.css'),
			'.private { display: none; }',
		);
		await expect(buildExamples({ cwd: root })).rejects.toThrow();
	},
);

it('keeps child styles, behavior, and binary assets out of the parent context', async () => {
	const root = await fixture();
	const indexPath = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(indexPath, 'utf8'));
	index.assets = [
		{ file: 'sample.bin', output: 'examples/assets/sample.bin' },
	];
	await writeFile(indexPath, JSON.stringify(index));
	const bytes = Buffer.from([255, 0, 128, 10]);
	await writeFile(join(root, 'examples/sample.bin'), bytes);
	const metadataPath = join(root, 'examples/basic/example.json');
	const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
	metadata.live = {
		...metadata.live,
		context: 'document',
		registration: 'registration.html',
		styles: ['document.css'],
		behavior: { file: 'behavior.js', export: 'mount' },
	};
	metadata.frame = {
		title: 'Independent example',
		openLabel: 'Open separately',
		height: 480,
	};
	metadata.storybook = false;
	await writeFile(metadataPath, JSON.stringify(metadata));
	await writeFile(
		join(root, 'examples/basic/registration.html'),
		'<script type="module" src="../../define.js"></script>',
	);
	await writeFile(
		join(root, 'examples/basic/document.css'),
		'.child-only { color: CanvasText; }',
	);
	await writeFile(
		join(root, 'examples/basic/behavior.js'),
		'export function mount() { return () => {}; }\n',
	);
	const outputs = await buildExamples({ cwd: root });
	expect(outputs.get('demo/index.html')).toContain(
		'src="../examples/documents/basic-example.html"',
	);
	expect(outputs.get('demo/index.html')).not.toContain('srcdoc=');
	expect(outputs.get('demo/styles.css')).not.toContain('.child-only');
	expect(outputs.get('demo/example-behaviors.js')).not.toContain(
		'basic/behavior.js',
	);
	const child = outputs.get('examples/documents/basic-example.html');
	expect(child).toContain('.child-only');
	expect(child).toContain('../basic/behavior.js');
	expect(child).toContain('mount(document.body)');
	expect(outputs.get('examples/assets/sample.bin')).toEqual(bytes);
	const output = await buildPages({ cwd: root });
	expect(await readFile(join(output, 'examples/assets/sample.bin'))).toEqual(
		bytes,
	);
	expect(
		await readFile(
			join(output, 'examples/documents/basic-example.html'),
			'utf8',
		),
	).toBe(child);
});

it('rejects unsafe and missing public inputs before replacing a previous stage', async () => {
	const root = await fixture();
	await mkdir(join(root, '_site'));
	await writeFile(join(root, '_site/retained.txt'), 'Previous working site.');
	const indexPath = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(indexPath, 'utf8'));
	for (const path of [
		'../package.json',
		'node_modules/prettier/package.json',
		'examples/index.json',
		'package.json',
		'missing.js',
	]) {
		index.publicFiles = [path];
		await writeFile(indexPath, JSON.stringify(index));
		await expect(buildExamples({ cwd: root })).rejects.toThrow();
		expect(await readFile(join(root, '_site/retained.txt'), 'utf8')).toBe(
			'Previous working site.',
		);
	}
});

it.each(['demo/esm.html', 'demo/modules.html', null])(
	'version updates rebuild catalog and registration with esm output %s while retaining publishing hooks',
	async (esmOutput) => {
		const root = await fixture();
		const indexPath = join(root, 'examples/index.json');
		const index = JSON.parse(await readFile(indexPath, 'utf8'));
		index.pages = index.pages.flatMap((page) =>
			page.output !== 'demo/esm.html'
				? [page]
				: esmOutput
					? [{ ...page, output: esmOutput }]
					: [],
		);
		await writeFile(indexPath, JSON.stringify(index));
		if (esmOutput !== 'demo/esm.html')
			await rm(join(root, 'demo/esm.html'));
		await mkdir(join(root, 'scripts'));
		for (const file of ['build-examples.js', 'update-demo-versions.js'])
			await cp(`scripts/${file}`, join(root, 'scripts', file));
		const registrationPath = join(root, 'examples/esm/registration.html');
		const originalPackage = JSON.parse(
			await readFile(join(root, 'package.json'), 'utf8'),
		);
		await writeFile(
			registrationPath,
			(await readFile(registrationPath, 'utf8')).replace(
				`@${originalPackage.version}/`,
				'@0.0.2-beta.0+build.1/',
			),
		);
		const metadataPath = join(root, 'examples/basic/example.json');
		const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
		metadata.live = {
			...metadata.live,
			context: 'document',
			registration: 'registration.html',
		};
		metadata.sources = [{ file: 'registration.html', language: 'html' }];
		await cp(
			registrationPath,
			join(root, 'examples/basic/registration.html'),
		);
		metadata.frame = {
			title: 'Versioned document',
			openLabel: 'Open separately',
			height: 480,
		};
		await writeFile(metadataPath, JSON.stringify(metadata));
		execFileSync('git', ['init', '--quiet'], { cwd: root });
		await buildExamples({ cwd: root });
		execFileSync('git', ['add', '.'], { cwd: root });
		const pkg = JSON.parse(
			await readFile(join(root, 'package.json'), 'utf8'),
		);
		pkg.version = '0.0.2';
		await writeFile(join(root, 'package.json'), JSON.stringify(pkg));
		execFileSync(process.execPath, ['scripts/update-demo-versions.js'], {
			cwd: root,
		});

		const outputs = await buildExamples({ cwd: root, stage: true });
		expect(
			await readFile(
				join(root, 'examples/esm/registration.html'),
				'utf8',
			),
		).toContain('@0.0.2/');
		expect(
			JSON.parse(
				await readFile(join(root, 'examples/catalog.json'), 'utf8'),
			).component.version,
		).toBe('0.0.2');
		expect(pkg.scripts.version).toContain('git add');
		expect(pkg.scripts.version).toContain('examples:build');
		expect(pkg.scripts.version).toContain('--stage');
		expect(pkg.scripts.postversion).toBe('git push --follow-tags');
		for (const file of [
			'demo/index.html',
			...(esmOutput ? [esmOutput] : []),
			'examples/documents/basic-example.html',
			'examples/catalog.json',
		]) {
			const staged = execFileSync('git', ['show', `:${file}`], {
				cwd: root,
				encoding: 'utf8',
			});
			expect(staged).toBe(outputs.get(file));
			expect(staged).toContain('@0.0.2/');
			expect(staged).not.toContain('beta');
		}
	},
);

it('refreshes prerelease URLs in generated snippets independently of authored source updates', async () => {
	const root = await fixture();
	const packagePath = join(root, 'package.json');
	const pkg = JSON.parse(await readFile(packagePath, 'utf8'));
	const path = join(root, 'examples/esm/registration.html');
	await writeFile(
		path,
		(await readFile(path, 'utf8')).replace(
			`@${pkg.version}/`,
			'@9.8.7-rc.2+build.3/',
		),
	);
	pkg.version = '2.3.4';
	await writeFile(packagePath, JSON.stringify(pkg));
	const outputs = await buildExamples({ cwd: root });
	expect(outputs.get('demo/esm.html')).not.toContain('rc.2');
	expect(outputs.get('demo/esm.html')).toContain('@2.3.4/');
});

it('refuses symlinked public runtime files instead of staging their targets', async () => {
	const root = await fixture();
	await rm(join(root, 'COMPONENT-NAME.js'));
	await symlink(join(root, 'define.js'), join(root, 'COMPONENT-NAME.js'));
	await expect(buildExamples({ cwd: root })).rejects.toThrow(
		/ordinary files/,
	);
});

it('mounts only behavior roots present on the current demo page', async () => {
	const root = await fixture();
	for (const name of ['basic', 'attribute']) {
		const path = join(root, `examples/${name}/example.json`);
		const metadata = JSON.parse(await readFile(path, 'utf8'));
		metadata.live.behavior = { file: 'behavior.js', export: 'mount' };
		await writeFile(path, JSON.stringify(metadata));
		await writeFile(
			join(root, `examples/${name}/behavior.js`),
			'export function mount(root) { root.mounts++; globalThis.behaviorMounted?.(); }\n',
		);
	}
	await buildExamples({ cwd: root });
	execFileSync(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			`import assert from 'node:assert/strict';
import { Window } from ${JSON.stringify(pathToFileURL(createRequire(resolve('package.json')).resolve('happy-dom')).href)};
const window = new Window();
globalThis.document = window.document;
document.body.innerHTML = '<section id="attribute-example"><div class="code-demo-pair"><div class="demo"></div></div></section>';
const root = document.querySelector('.demo');
root.mounts = 0;
const mounted = new Promise((resolve) => { globalThis.behaviorMounted = resolve; });
await import('./demo/example-behaviors.js');
await mounted;
assert.equal(root.mounts, 1);
await window.happyDOM.abort();`,
		],
		{ cwd: root },
	);
});

it('retains a legacy catalog without publicFiles but refuses generic staging before writes', async () => {
	const root = await fixture();
	const path = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(path, 'utf8'));
	delete index.publicFiles;
	await writeFile(path, JSON.stringify(index));
	const outputs = await buildExamples({ cwd: root });
	expect(JSON.parse(outputs.get('examples/catalog.json'))).not.toHaveProperty(
		'publicFiles',
	);
	await mkdir(join(root, '_site'));
	await writeFile(join(root, '_site/retained.txt'), 'Previous working site.');
	await expect(buildPages({ cwd: root })).rejects.toThrow(/publicFiles/);
	expect(await readFile(join(root, '_site/retained.txt'), 'utf8')).toBe(
		'Previous working site.',
	);
});

it('accepts an explicitly empty publicFiles array without discovering runtime files', async () => {
	const root = await fixture();
	const path = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(path, 'utf8'));
	index.publicFiles = [];
	await writeFile(path, JSON.stringify(index));
	await writeFile(join(root, 'examples/register-local.html'), '');
	const outputs = await buildExamples({ cwd: root });
	expect(
		JSON.parse(outputs.get('examples/catalog.json')).publicFiles,
	).toEqual([]);
	const output = await buildPages({ cwd: root });
	expect(await readFile(join(output, 'demo/index.html'), 'utf8')).toContain(
		'Content goes here',
	);
	await expect(readFile(join(output, 'index.js'))).rejects.toMatchObject({
		code: 'ENOENT',
	});
});

it.each([
	'demo/styles.css',
	'examples/basic/behavior.js',
	'examples/assets/sample.js',
])(
	'refuses symlinked staged input %s before replacing a previous stage',
	async (file) => {
		const root = await fixture();
		const indexPath = join(root, 'examples/index.json');
		const index = JSON.parse(await readFile(indexPath, 'utf8'));
		index.assets = [
			{ file: 'sample.js', output: 'examples/assets/sample.js' },
		];
		await writeFile(indexPath, JSON.stringify(index));
		await writeFile(
			join(root, 'examples/sample.js'),
			'export const value = 1;',
		);
		const path = join(root, 'examples/basic/example.json');
		const metadata = JSON.parse(await readFile(path, 'utf8'));
		metadata.live.behavior = { file: 'behavior.js', export: 'mount' };
		await writeFile(path, JSON.stringify(metadata));
		await writeFile(
			join(root, 'examples/basic/behavior.js'),
			'export function mount() { return () => {}; }',
		);
		await buildExamples({ cwd: root });
		await mkdir(join(root, '_site'));
		await writeFile(
			join(root, '_site/retained.txt'),
			'Previous working site.',
		);
		const external = await mkdtemp(
			join(tmpdir(), 'starter-external-input-'),
		);
		temporary.push(external);
		await writeFile(
			join(external, 'synthetic.js'),
			'export const outside = true;',
		);
		await rm(join(root, file));
		await symlink(join(external, 'synthetic.js'), join(root, file));
		await expect(buildPages({ cwd: root })).rejects.toThrow(
			/ordinary files/,
		);
		expect(await readFile(join(root, '_site/retained.txt'), 'utf8')).toBe(
			'Previous working site.',
		);
	},
);

it.each([false, true])(
	'preflights authored behavior and asset output collisions (same-file declaration: %s)',
	async (sameFile) => {
		const root = await fixture();
		await cp(join(root, 'examples/basic'), join(root, 'examples/assets'), {
			recursive: true,
		});
		const path = join(root, 'examples/assets/example.json');
		const metadata = JSON.parse(await readFile(path, 'utf8'));
		metadata.live.behavior = { file: 'behavior.js', export: 'mount' };
		await writeFile(path, JSON.stringify(metadata));
		const behaviorPath = join(root, 'examples/assets/behavior.js');
		const behavior = 'export function mount() { return () => {}; }\n';
		await writeFile(behaviorPath, behavior);
		await writeFile(
			join(root, 'examples/replacement.js'),
			'export const unrelated = true;',
		);
		const indexPath = join(root, 'examples/index.json');
		const index = JSON.parse(await readFile(indexPath, 'utf8'));
		index.pages[0].sections[0].example = 'assets/example.json';
		const asset = {
			file: sameFile ? 'assets/behavior.js' : 'replacement.js',
			output: 'examples/assets/behavior.js',
		};
		index.assets = sameFile ? [asset, asset] : [asset];
		await writeFile(indexPath, JSON.stringify(index));
		const previousDemo = await readFile(
			join(root, 'demo/index.html'),
			'utf8',
		);
		if (sameFile) {
			await buildExamples({ cwd: root });
			const output = await buildPages({ cwd: root });
			expect(await readFile(join(output, asset.output), 'utf8')).toBe(
				behavior,
			);
		} else {
			await expect(buildExamples({ cwd: root })).rejects.toThrow(
				/collision/i,
			);
			expect(await readFile(join(root, 'demo/index.html'), 'utf8')).toBe(
				previousDemo,
			);
		}
		expect(await readFile(behaviorPath, 'utf8')).toBe(behavior);
	},
);

it('refuses symlinked compiler destinations before writing any generated output', async () => {
	const root = await fixture();
	const external = await mkdtemp(join(tmpdir(), 'starter-external-output-'));
	temporary.push(external);
	const target = join(external, 'synthetic.css');
	await writeFile(target, 'Retain this external file.');
	const previousDemo = await readFile(join(root, 'demo/index.html'), 'utf8');
	await rm(join(root, 'demo/styles.css'));
	await symlink(target, join(root, 'demo/styles.css'));
	await expect(buildExamples({ cwd: root })).rejects.toThrow(
		/ordinary files/,
	);
	expect(await readFile(target, 'utf8')).toBe('Retain this external file.');
	expect(await readFile(join(root, 'demo/index.html'), 'utf8')).toBe(
		previousDemo,
	);
});

it.each([false, true])(
	'refuses ancestor asset-file collisions before output writes (child first: %s)',
	async (childFirst) => {
		const root = await fixture();
		const indexPath = join(root, 'examples/index.json');
		const index = JSON.parse(await readFile(indexPath, 'utf8'));
		const assets = [
			{ file: 'parent.bin', output: 'examples/assets/folder' },
			{ file: 'child.bin', output: 'examples/assets/folder/image.bin' },
		];
		index.assets = childFirst ? assets.toReversed() : assets;
		await writeFile(indexPath, JSON.stringify(index));
		await writeFile(join(root, 'examples/parent.bin'), Buffer.from([1]));
		await writeFile(join(root, 'examples/child.bin'), Buffer.from([2]));
		const previousDemo = await readFile(
			join(root, 'demo/index.html'),
			'utf8',
		);
		await expect(buildExamples({ cwd: root })).rejects.toThrow(
			/collision/i,
		);
		expect(await readFile(join(root, 'demo/index.html'), 'utf8')).toBe(
			previousDemo,
		);
		await expect(
			readFile(join(root, 'examples/assets/folder')),
		).rejects.toMatchObject({
			code: 'ENOENT',
		});
	},
);

it('refuses runtime paths nested under a generated Pages file before replacing the stage', async () => {
	const root = await fixture();
	await mkdir(join(root, 'index.html'));
	await writeFile(
		join(root, 'index.html/helper.js'),
		'export const value = 1;',
	);
	const indexPath = join(root, 'examples/index.json');
	const index = JSON.parse(await readFile(indexPath, 'utf8'));
	index.publicFiles.push('index.html/helper.js');
	await writeFile(indexPath, JSON.stringify(index));
	await buildExamples({ cwd: root });
	await mkdir(join(root, '_site'));
	await writeFile(join(root, '_site/retained.txt'), 'Previous working site.');
	await expect(buildPages({ cwd: root })).rejects.toThrow(/collision/i);
	expect(await readFile(join(root, '_site/retained.txt'), 'utf8')).toBe(
		'Previous working site.',
	);
});

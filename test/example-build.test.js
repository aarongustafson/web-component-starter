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
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { buildExamples, selectSource } from '../scripts/build-examples.js';
import { buildPages } from '../scripts/build-pages.js';

const temporary = [];
afterEach(async () => {
	for (const root of temporary.splice(0))
		await rm(root, { recursive: true, force: true });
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

it('version updates rebuild catalog and registration while retaining publishing hooks', async () => {
	const root = await fixture();
	await mkdir(join(root, 'scripts'));
	for (const file of ['build-examples.js', 'update-demo-versions.js'])
		await cp(`scripts/${file}`, join(root, 'scripts', file));
	const registrationPath = join(root, 'examples/esm/registration.html');
	await writeFile(
		registrationPath,
		(await readFile(registrationPath, 'utf8')).replace(
			'@0.0.1/',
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
	await cp(registrationPath, join(root, 'examples/basic/registration.html'));
	metadata.frame = {
		title: 'Versioned document',
		openLabel: 'Open separately',
		height: 480,
	};
	await writeFile(metadataPath, JSON.stringify(metadata));
	execFileSync('git', ['init', '--quiet'], { cwd: root });
	await buildExamples({ cwd: root });
	execFileSync('git', ['add', '.'], { cwd: root });
	const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
	pkg.version = '0.0.2';
	await writeFile(join(root, 'package.json'), JSON.stringify(pkg));
	execFileSync(process.execPath, ['scripts/update-demo-versions.js'], {
		cwd: root,
	});

	const outputs = await buildExamples({ cwd: root, stage: true });
	expect(
		await readFile(join(root, 'examples/esm/registration.html'), 'utf8'),
	).toContain('@0.0.2/');
	expect(
		JSON.parse(await readFile(join(root, 'examples/catalog.json'), 'utf8'))
			.component.version,
	).toBe('0.0.2');
	expect(pkg.scripts.version).toContain('git add');
	expect(pkg.scripts.version).toContain('examples:build');
	expect(pkg.scripts.version).toContain('--stage');
	expect(pkg.scripts.postversion).toBe('git push --follow-tags');
	for (const file of [
		'demo/index.html',
		'demo/esm.html',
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
});

it('refreshes prerelease URLs in generated snippets independently of authored source updates', async () => {
	const root = await fixture();
	const path = join(root, 'examples/esm/registration.html');
	await writeFile(
		path,
		(await readFile(path, 'utf8')).replace(
			'@0.0.1/',
			'@0.0.1-rc.2+build.3/',
		),
	);
	const outputs = await buildExamples({ cwd: root });
	expect(outputs.get('demo/esm.html')).not.toContain('rc.2');
	expect(outputs.get('demo/esm.html')).toContain('@0.0.1/');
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
			'export function mount(root) { root.mounts++; }\n',
		);
	}
	await buildExamples({ cwd: root });
	execFileSync(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			`import assert from 'node:assert/strict';
const root = { mounts: 0 };
globalThis.document = {
	querySelector(selector) {
		return selector === '#attribute-example .demo' ? root : null;
	},
};
await import('./demo/example-behaviors.js');
assert.equal(root.mounts, 1);`,
		],
		{ cwd: root },
	);
});

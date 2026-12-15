import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildExamples } from '../scripts/build-examples.js';
import { buildPages } from '../scripts/build-pages.js';

vi.mock('node:path', async (importOriginal) => {
	const paths = await importOriginal();
	return {
		...paths,
		relative: (...args) => paths.relative(...args).replaceAll('/', '\\'),
	};
});

it('keeps compiler and staged references portable with Windows-native relative paths', async () => {
	const root = await mkdtemp(join(tmpdir(), 'starter-windows-paths-'));
	try {
		const pkg = JSON.parse(await readFile('package.json', 'utf8'));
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
			await cp(file, join(root, file), { recursive: true });
		const path = join(root, 'examples/basic/example.json');
		const metadata = JSON.parse(await readFile(path, 'utf8'));
		metadata.live = {
			...metadata.live,
			context: 'document',
			registration: 'registration.html',
			behavior: { file: 'behavior.js', export: 'mount' },
		};
		metadata.frame = {
			title: 'Portable document',
			openLabel: 'Open separately',
			height: 240,
		};
		await writeFile(path, JSON.stringify(metadata));
		await writeFile(
			join(root, 'examples/basic/registration.html'),
			'<script type="module" src="../../define.js"></script>',
		);
		await writeFile(
			join(root, 'examples/basic/behavior.js'),
			'export function mount() { return () => {}; }\n',
		);
		const outputs = await buildExamples({ cwd: root });
		const child = 'examples/documents/basic-example.html';
		expect(outputs.get(child)).toContain('../basic/behavior.js');
		const catalog = JSON.parse(outputs.get('examples/catalog.json'));
		expect(catalog.examples[0].documentPath).toBe(
			'../examples/documents/basic-example.html',
		);
		const output = await buildPages({ cwd: root });
		expect(await readFile(join(output, child), 'utf8')).toBe(
			outputs.get(child),
		);
		expect(
			await readFile(join(output, 'examples/basic/behavior.js'), 'utf8'),
		).toContain('export function mount');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

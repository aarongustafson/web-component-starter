import { execFileSync, spawn } from 'node:child_process';
import {
	cp,
	copyFile,
	mkdtemp,
	mkdir,
	readFile,
	rm,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildExamples } from '../scripts/build-examples.js';
import { buildPages } from '../scripts/build-pages.js';

it('substitutes the generated element name in the retained styling guide', async () => {
	const root = await mkdtemp(join(tmpdir(), 'starter-guide-'));
	try {
		await mkdir(join(root, 'scripts'));
		await mkdir(join(root, 'test'));
		await mkdir(join(root, 'demo'));
		await mkdir(join(root, '.github/instructions'), { recursive: true });
		await mkdir(join(root, '.github/workflows'));
		await mkdir(join(root, '.git'));
		await cp('examples', join(root, 'examples'), { recursive: true });
		await cp('demo', join(root, 'demo'), { recursive: true });
		await cp('share-card', join(root, 'share-card'), { recursive: true });
		const retainedCiFiles = [
			'.github/workflows/ci.yml',
			'test/ci.test.js',
			'playwright.config.js',
			'package-lock.json',
		];
		for (const file of [
			'scripts/setup.js',
			'WEB-COMPONENTS-BEST-PRACTICES.md',
			'CONTRIBUTING.md',
			'COMPONENT-NAME.js',
			'COMPONENT-NAME.d.ts',
			'index.js',
			'define.js',
			'custom-elements.json',
			'README.tpl',
			'LICENSE',
			'.prettierrc',
			'test/COMPONENT-NAME.test.js',
			'test/setup-guide.test.js',
			'test/example-build.test.js',
			'AGENTS.md',
			'demo/README.md',
			'demo/shared-files.json',
			'.github/instructions/demo.instructions.md',
			...retainedCiFiles,
		]) {
			await copyFile(file, join(root, file));
		}
		await writeFile(
			join(root, 'package.json'),
			await readFile('package.json', 'utf8'),
		);
		await writeFile(
			join(root, 'skip-install.cjs'),
			`const childProcess = require('node:child_process');
childProcess.execSync = (command) => {
	if (!['npm install', 'npm run examples:build'].includes(command)) throw new Error('Unexpected command: ' + command);
	require('node:fs').appendFileSync('setup-commands.txt', command + '\\n');
};
require('node:module').syncBuiltinESMExports();
`,
		);
		await new Promise((resolve, reject) => {
			const child = spawn(
				process.execPath,
				['--require', './skip-install.cjs', 'scripts/setup.js'],
				{ cwd: root, stdio: ['pipe', 'pipe', 'pipe'] },
			);
			let output = '';
			let named = false;
			let described = false;
			child.on('error', reject);
			child.stdout.on('data', (data) => {
				output += data;
				if (!named && output.includes('Component name (')) {
					named = true;
					child.stdin.write('form-guide-fixture\n');
				}
				if (!described && output.includes('Component description:')) {
					described = true;
					child.stdin.write('A styling guide fixture.\n');
				}
			});
			child.stderr.on('data', (data) => {
				output += data;
			});
			child.on('close', (code) => {
				if (code !== 0) reject(new Error(output));
				else resolve();
			});
		});
		const guide = await readFile(
			join(root, 'WEB-COMPONENTS-BEST-PRACTICES.md'),
			'utf8',
		);
		const captureGuide = await readFile(
			join(root, 'share-card/README.md'),
			'utf8',
		);
		expect(captureGuide).toContain('servers:start -- form-guide-fixture');
		expect(captureGuide).not.toContain('COMPONENT-NAME');
		expect(
			await readFile(join(root, 'share-card/capture-core.mjs'), 'utf8'),
		).toBe(await readFile('share-card/capture-core.mjs', 'utf8'));
		expect(await readFile(join(root, 'setup-commands.txt'), 'utf8')).toBe(
			'npm install\nnpm run examples:build\n',
		);
		const examples = JSON.parse(
			await readFile(join(root, 'examples/index.json'), 'utf8'),
		);
		expect(examples.component.tagName).toBe('form-guide-fixture');
		expect(examples.repository).toBe('aarongustafson/form-guide-fixture');
		expect(examples.publicFiles).toContain('form-guide-fixture.js');
		expect(
			await readFile(join(root, 'examples/basic/example.html'), 'utf8'),
		).toContain('<form-guide-fixture>');
		expect(
			await readFile(
				join(root, 'examples/esm/registration.html'),
				'utf8',
			),
		).toContain('FormGuideFixtureElement');
		expect(
			await readFile(join(root, 'test/example-build.test.js'), 'utf8'),
		).not.toContain('COMPONENT-NAME');
		const compiled = await buildExamples({ cwd: root });
		const catalog = JSON.parse(compiled.get('examples/catalog.json'));
		expect(catalog.component.package).toBe(
			'@aarongustafson/form-guide-fixture',
		);
		expect(catalog.publicFiles).toContain('form-guide-fixture.js');
		expect(compiled.get('demo/index.html')).toContain(
			'<form-guide-fixture>',
		);
		expect(compiled.get('demo/esm.html')).toContain(
			'FormGuideFixtureElement',
		);
		const site = await buildPages({ cwd: root });
		expect(
			await readFile(join(site, 'form-guide-fixture.js'), 'utf8'),
		).toContain('FormGuideFixtureElement');
		const packResult = JSON.parse(
			execFileSync(
				'npm',
				['pack', '--dry-run', '--json', '--ignore-scripts'],
				{
					cwd: root,
					encoding: 'utf8',
				},
			),
		);
		const packages = Array.isArray(packResult)
			? packResult
			: Object.values(packResult);
		expect(packages).toHaveLength(1);
		const [packed] = packages;
		expect(packed.name).toBe('@aarongustafson/form-guide-fixture');
		const published = packed.files.map(({ path }) => path);
		expect(published).toContain('examples/catalog.json');
		expect(published).toContain('form-guide-fixture.js');
		expect(published).not.toContain('examples/index.json');
		expect(published.some((path) => path.startsWith('_site/'))).toBe(false);
		expect(guide).toContain('form-guide-fixture {');
		expect(guide).toContain('form-guide-fixture[hidden] {');
		expect(guide).toContain('"package": "global:"');
		expect(guide).toContain('"name": "lang"');
		expect(guide).toContain('Native attribute provenance');
		expect(guide).not.toContain('COMPONENT-NAME');
		const instructions = await readFile(join(root, 'AGENTS.md'), 'utf8');
		expect(instructions).toContain('demo/README.md');
		expect(instructions).toContain('manifest');
		expect(instructions).not.toContain('This repository is a template');
		const contributing = await readFile(
			join(root, 'CONTRIBUTING.md'),
			'utf8',
		);
		expect(contributing).toContain('Custom Elements Manifest');
		expect(contributing).toContain('inheritedFrom');
		expect(contributing).toContain('contract test');
		expect(await readFile(join(root, 'demo/README.md'), 'utf8')).toContain(
			'Managed files',
		);
		expect(
			await readFile(
				join(root, '.github/instructions/demo.instructions.md'),
				'utf8',
			),
		).toContain('../../demo/README.md');
		await expect(
			readFile(join(root, 'test/setup-guide.test.js')),
		).rejects.toMatchObject({ code: 'ENOENT' });
		for (const file of retainedCiFiles)
			expect(await readFile(join(root, file), 'utf8'), file).toBe(
				await readFile(file, 'utf8'),
			);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

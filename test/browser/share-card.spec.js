import { createServer } from 'node:http';
import filesystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect } from '@playwright/test';
import { captureCard } from '../../share-card/capture-core.mjs';

test.skip(
	({ browserName }) => browserName !== 'chromium',
	'The share-card exporter deliberately uses Chromium.',
);

async function fixture(body, respond = () => false) {
	const directory = await mkdtemp(join(tmpdir(), 'share card exports-'));
	const server = createServer((request, response) => {
		if (respond(request, response)) return;
		response.writeHead(request.url === '/missing.png' ? 404 : 200, {
			'content-type': 'text/html',
		});
		response.end(`<!doctype html><html lang="en"><title>Card fixture</title>
			<link rel="icon" href="data:,">
			<style>html,body{margin:0;width:1280px;height:640px;background:#e7eff2}</style>
			<body>${body}</body></html>`);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		directory,
		options: {
			baseURL: `http://127.0.0.1:${server.address().port}`,
			outputDirectory: pathToFileURL(`${directory}/`),
			altText: 'A title field containing Weekend plans.',
			fonts: [],
			setup: async (page) => {
				await page
					.getByRole('textbox', { name: 'Title' })
					.fill('Weekend plans');
				await expect(page.getByRole('textbox')).toHaveValue(
					'Weekend plans',
				);
			},
		},
		async close() {
			server.closeAllConnections();
			await new Promise((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve())),
			);
			await rm(directory, { recursive: true, force: true });
		},
	};
}

test('exports a real interacted state at all three required sizes', async () => {
	const card = await fixture('<label>Title <input></label>');
	try {
		const result = await captureCard(card.options);
		expect(result.altText).toBe(card.options.altText);
		for (const [name, width, height] of [
			['hero@2x.png', 2560, 1280],
			['hero.png', 1280, 640],
			['preview.png', 640, 320],
		]) {
			const bytes = await readFile(join(card.directory, name));
			expect(bytes.readUInt32BE(16)).toBe(width);
			expect(bytes.readUInt32BE(20)).toBe(height);
			if (name === 'hero.png')
				expect(bytes.length).toBeLessThan(1_000_000);
		}
	} finally {
		await card.close();
	}
});

test('preserves the previous export set when an output is a directory', async () => {
	const card = await fixture('<label>Title <input></label>');
	try {
		await writeFile(join(card.directory, 'hero@2x.png'), 'Previous master');
		await writeFile(join(card.directory, 'hero.png'), 'Previous hero');
		await mkdir(join(card.directory, 'preview.png'));
		await writeFile(
			join(card.directory, 'preview.png/keep.txt'),
			'Keep me',
		);
		await expect(captureCard(card.options)).rejects.toThrow();
		expect(
			await readFile(join(card.directory, 'hero@2x.png'), 'utf8'),
		).toBe('Previous master');
		expect(await readFile(join(card.directory, 'hero.png'), 'utf8')).toBe(
			'Previous hero',
		);
		expect(
			await readFile(
				join(card.directory, 'preview.png/keep.txt'),
				'utf8',
			),
		).toBe('Keep me');
		expect((await readdir(card.directory)).sort()).toEqual([
			'hero.png',
			'hero@2x.png',
			'preview.png',
		]);
	} finally {
		await card.close();
	}
});

for (const existing of [true, false]) {
	test(`rolls back a failed final replacement (${existing ? 'existing exports' : 'new exports'})`, async () => {
		const card = await fixture('<label>Title <input></label>');
		const originalRename = filesystem.rename;
		const names = ['hero@2x.png', 'hero.png', 'preview.png'];
		try {
			if (existing)
				for (const name of names)
					await writeFile(
						join(card.directory, name),
						`Previous ${name}`,
					);
			filesystem.rename = async (source, destination) => {
				if (
					destination.href ===
						pathToFileURL(join(card.directory, 'preview.png'))
							.href &&
					source.href.endsWith('/preview.png')
				)
					throw new Error('Injected final replacement failure');
				return originalRename(source, destination);
			};
			syncBuiltinESMExports();
			await expect(captureCard(card.options)).rejects.toThrow(
				/Injected final replacement failure/,
			);
			expect((await readdir(card.directory)).sort()).toEqual(
				existing ? [...names].sort() : [],
			);
			if (existing)
				for (const name of names)
					expect(
						await readFile(join(card.directory, name), 'utf8'),
					).toBe(`Previous ${name}`);
		} finally {
			filesystem.rename = originalRename;
			syncBuiltinESMExports();
			await card.close();
		}
	});
}

for (const [name, body, options] of [
	['page errors', '<script>throw new Error("Broken example")</script>', {}],
	['missing assets', '<img src="/missing.png" alt="Example">', {}],
	[
		'external assets',
		'<img src="https://invalid.example/card.png" alt="Example">',
		{},
	],
	[
		'missing fonts',
		'',
		{ fonts: ['400 26px "Unavailable Share Card Font"'] },
	],
	['overflow', '<div style="width:1400px">Too wide</div>', {}],
]) {
	test(`refuses to export after ${name}`, async () => {
		const card = await fixture(body);
		try {
			if (name === 'missing fonts')
				await writeFile(
					join(card.directory, 'hero.png'),
					'Existing artwork',
				);
			await expect(
				captureCard({
					...card.options,
					setup: async () => {},
					...options,
				}),
			).rejects.toThrow(
				name === 'missing assets'
					? /missing\.png/
					: name === 'external assets'
						? /invalid\.example/
						: /.+/,
			);
			if (name === 'missing fonts') {
				expect(
					await readFile(join(card.directory, 'hero.png'), 'utf8'),
				).toBe('Existing artwork');
				expect(await readdir(card.directory)).toEqual(['hero.png']);
			} else expect(await readdir(card.directory)).toEqual([]);
		} finally {
			await card.close();
		}
	});
}

test('rejects corrupt images inside nested open shadow roots', async () => {
	const card = await fixture(
		`<div id="host"></div><script>
			const outer = document.getElementById('host').attachShadow({ mode: 'open' });
			outer.innerHTML = '<div id="nested"></div>';
			outer.getElementById('nested').attachShadow({ mode: 'open' }).innerHTML =
				'<img src="/corrupt.png" alt="Example">';
		</script>`,
		(request, response) => {
			if (request.url !== '/corrupt.png') return false;
			response.writeHead(200, { 'content-type': 'image/png' });
			response.end('Not a PNG');
			return true;
		},
	);
	try {
		await expect(
			captureCard({
				...card.options,
				setup: async () => {},
			}),
		).rejects.toThrow(/Image could not be decoded:.*corrupt\.png/);
		expect(await readdir(card.directory)).toEqual([]);
	} finally {
		await card.close();
	}
});

for (const status of [200, 500, null]) {
	test(`settles setup requests before capture or fails explicitly (${status ?? 'never finishes'})`, async () => {
		let timer;
		let finished = false;
		let notifyRequest;
		const started = new Promise((resolve) => {
			notifyRequest = resolve;
		});
		const card = await fixture('', (request, response) => {
			if (request.url !== '/delayed') return false;
			notifyRequest();
			if (status !== null)
				timer = setTimeout(() => {
					response.writeHead(status, {
						'content-type': 'text/plain',
					});
					response.end('Delayed fixture response');
					finished = true;
				}, 1500);
			return true;
		});
		try {
			if (status !== 200)
				await writeFile(
					join(card.directory, 'hero.png'),
					'Existing artwork',
				);
			const capture = captureCard({
				...card.options,
				async setup(page) {
					await page.evaluate(() => {
						void fetch('/delayed');
					});
					await started;
					if (status === 200) {
						const screenshot = page.screenshot.bind(page);
						page.screenshot = (...args) => {
							expect(
								finished,
								'Requests must settle before the screenshot.',
							).toBe(true);
							return screenshot(...args);
						};
					}
				},
			});
			if (status === 200) {
				await capture;
				expect((await readdir(card.directory)).length).toBe(3);
			} else {
				await expect(capture).rejects.toThrow(
					status === 500
						? /HTTP 500:.*\/delayed/
						: /Timed out[\s\S]*\/delayed/,
				);
				expect(
					await readFile(join(card.directory, 'hero.png'), 'utf8'),
				).toBe('Existing artwork');
				expect(await readdir(card.directory)).toEqual(['hero.png']);
			}
		} finally {
			clearTimeout(timer);
			await card.close();
		}
	});
}

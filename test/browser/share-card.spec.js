import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect } from '@playwright/test';
import { captureCard } from '../../share-card/capture-core.mjs';

test.skip(
	({ browserName }) => browserName !== 'chromium',
	'The share-card exporter deliberately uses Chromium.',
);

async function fixture(body) {
	const directory = await mkdtemp(join(tmpdir(), 'share card exports-'));
	const server = createServer((request, response) => {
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

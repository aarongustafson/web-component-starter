import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import filesystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	symlink,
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

async function fixture(body, respond = () => false, headers = {}) {
	const directory = await mkdtemp(join(tmpdir(), 'share card exports-'));
	const server = createServer((request, response) => {
		if (respond(request, response)) return;
		response.writeHead(request.url === '/missing.png' ? 404 : 200, {
			'content-type': 'text/html',
			...headers,
		});
		response.end(`<!doctype html><html lang="en"><title>Card fixture</title>
			<link rel="icon" href="data:,">
			<style>html,body{margin:0;width:1280px;height:640px;background:#e7eff2}</style>
			<body>${body}</body></html>`);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		directory,
		server,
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

test('blocks external WebSocket connections before contacting the server', async () => {
	const card = await fixture('');
	const endpoint = await fixture('');
	let connections = 0;
	endpoint.server.on('upgrade', (request, socket) => {
		connections++;
		socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
	});
	try {
		const url = `${endpoint.options.baseURL.replace('http:', 'ws:')}/stream`;
		await expect(
			captureCard({
				...card.options,
				setup: async (page) =>
					page.evaluate(
						(address) =>
							new Promise((resolve) => {
								const socket = new WebSocket(address);
								socket.onerror = () => resolve();
								socket.onclose = () => resolve();
							}),
						url,
					),
			}),
		).rejects.toThrow(`External requests are not allowed: ${url}`);
		expect(connections).toBe(0);
		expect(await readdir(card.directory)).toEqual([]);
	} finally {
		await card.close();
		await endpoint.close();
	}
});

test('preserves same-origin WebSocket messages during setup', async () => {
	const card = await fixture('');
	const sockets = new Set();
	let connections = 0;
	card.server.on('upgrade', (request, socket) => {
		connections++;
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
		const accept = createHash('sha1')
			.update(
				`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
			)
			.digest('base64');
		socket.write(
			`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
		);
		socket.once('data', () => socket.end(Buffer.from([0x88, 0])));
		socket.write(Buffer.from([0x81, 5, ...Buffer.from('ready')]));
	});
	try {
		await captureCard({
			...card.options,
			setup: async (page) => {
				const message = await page.evaluate(
					() =>
						new Promise((resolve) => {
							const socket = new WebSocket(
								`${location.origin.replace('http:', 'ws:')}/stream`,
							);
							socket.onmessage = (event) => {
								resolve(event.data);
								socket.close();
							};
							socket.onerror = () => resolve('error');
						}),
				);
				expect(message).toBe('ready');
			},
		});
		expect(connections).toBe(1);
		expect((await readdir(card.directory)).sort()).toEqual([
			'hero.png',
			'hero@2x.png',
			'preview.png',
		]);
	} finally {
		for (const socket of sockets) socket.destroy();
		await card.close();
	}
});

for (const kind of ['dedicated', 'shared']) {
	for (const external of [false, true]) {
		test(`${kind} workers are refused before ${external ? 'external' : 'same-origin'} WebSockets connect`, async () => {
			const card = await fixture(
				'',
				(request, response) => {
					if (request.url !== '/worker.js') return false;
					response.writeHead(200, {
						'content-type': 'text/javascript',
					});
					response.end(`
					function connect(port) {
						port.onmessage = ({ data }) => {
							const socket = new WebSocket(data);
							socket.onmessage = (event) => {
								port.postMessage(event.data);
								socket.close();
							};
							socket.onerror = () => port.postMessage('error');
							socket.onclose = () => port.postMessage('closed');
						};
						port.start?.();
					}
					if ('onconnect' in self)
						self.onconnect = (event) => connect(event.ports[0]);
					else connect(self);
				`);
					return true;
				},
				{ 'content-security-policy': "worker-src 'self'" },
			);
			const endpoint = external ? await fixture('') : card;
			const sockets = new Set();
			let connections = 0;
			endpoint.server.on('upgrade', (request, socket) => {
				connections++;
				sockets.add(socket);
				socket.on('close', () => sockets.delete(socket));
				const accept = createHash('sha1')
					.update(
						`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
					)
					.digest('base64');
				socket.write(
					`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
				);
				socket.once('data', () => socket.end(Buffer.from([0x88, 0])));
				socket.write(Buffer.from([0x81, 5, ...Buffer.from('ready')]));
			});
			try {
				const url = `${endpoint.options.baseURL.replace('http:', 'ws:')}/stream`;
				const capture = captureCard({
					...card.options,
					setup: async (page) => {
						const message = await page.evaluate(
							async ({ kind, url }) => {
								const worker =
									kind === 'shared'
										? new SharedWorker('/worker.js')
										: new Worker('/worker.js');
								const port = worker.port ?? worker;
								let timer;
								try {
									return await new Promise(
										(resolve, reject) => {
											timer = setTimeout(
												() =>
													reject(
														new Error(
															'Worker socket did not settle.',
														),
													),
												5000,
											);
											worker.onerror = (event) =>
												resolve(event.message);
											port.onmessage = (event) =>
												resolve(event.data);
											port.start?.();
											port.postMessage(url);
										},
									);
								} finally {
									clearTimeout(timer);
								}
							},
							{ kind, url },
						);
						expect(message).not.toBe('ready');
					},
				});
				await expect(capture).rejects.toThrow(/worker-src 'none'/);
				expect(connections).toBe(0);
				expect(await readdir(card.directory)).toEqual([]);
			} finally {
				for (const socket of sockets) socket.destroy();
				await card.close();
				if (external) await endpoint.close();
			}
		});
	}
}

test('rejects redirects before contacting another origin', async () => {
	let externalRequests = 0;
	const external = await fixture('', (request, response) => {
		externalRequests++;
		response.writeHead(200, { 'content-type': 'text/plain' });
		response.end('External response');
		return true;
	});
	const destination = `${external.options.baseURL}/redirected`;
	const card = await fixture('', (request, response) => {
		if (request.url !== '/redirect') return false;
		response.writeHead(302, { location: destination });
		response.end();
		return true;
	});
	try {
		await expect(
			captureCard({
				...card.options,
				setup: async (page) =>
					page.evaluate(async () => {
						await fetch('/redirect', { mode: 'no-cors' }).catch(
							() => {},
						);
					}),
			}),
		).rejects.toThrow(
			`Redirects are not allowed: ${card.options.baseURL}/redirect -> ${destination}`,
		);
		expect(externalRequests).toBe(0);
		expect(await readdir(card.directory)).toEqual([]);
	} finally {
		await card.close();
		await external.close();
	}
});

test('rejects an initial popup redirect before contacting another origin', async () => {
	let externalRequests = 0;
	const external = await fixture('', (request, response) => {
		externalRequests++;
		response.end('External response');
		return true;
	});
	let notifyRequest;
	const started = new Promise((resolve) => {
		notifyRequest = resolve;
	});
	const destination = `${external.options.baseURL}/redirected`;
	const card = await fixture('', (request, response) => {
		if (request.url !== '/popup') return false;
		response.writeHead(302, { location: destination });
		response.end();
		notifyRequest();
		return true;
	});
	try {
		await expect(
			captureCard({
				...card.options,
				setup: async (page) => {
					await page.evaluate(() => {
						window.open('/popup');
					});
					await started;
				},
			}),
		).rejects.toThrow(
			`Redirects are not allowed: ${card.options.baseURL}/popup -> ${destination}`,
		);
		expect(externalRequests).toBe(0);
		expect(await readdir(card.directory)).toEqual([]);
	} finally {
		await card.close();
		await external.close();
	}
});

for (const status of [404, 500]) {
	test(`rejects popup HTTP ${status} without relying on console messages`, async () => {
		const card = await fixture('', (request, response) => {
			if (request.url !== '/popup') return false;
			response.writeHead(status, { 'content-type': 'text/html' });
			response.end('<!doctype html><title>Failed popup</title>');
			return true;
		});
		try {
			await expect(
				captureCard({
					...card.options,
					setup: async (page) => {
						// Exercise the HTTP guard independently of browser console noise.
						page.context().removeAllListeners('console');
						const opened = page.waitForEvent('popup');
						await page.evaluate(() => {
							window.open('/popup');
						});
						const popup = await opened;
						await popup.waitForLoadState();
					},
				}),
			).rejects.toThrow(`HTTP ${status}: ${card.options.baseURL}/popup`);
			expect(await readdir(card.directory)).toEqual([]);
		} finally {
			await card.close();
		}
	});
}

test('closes a timed-out upstream fetch while setup is still running', async () => {
	test.setTimeout(20_000);
	let closed = false;
	let notifyRequest;
	const started = new Promise((resolve) => {
		notifyRequest = resolve;
	});
	const card = await fixture('', (request, response) => {
		if (request.url !== '/stalled') return false;
		response.on('close', () => {
			closed = true;
		});
		notifyRequest();
		return true;
	});
	try {
		await expect(
			captureCard({
				...card.options,
				setup: async (page) => {
					await page.evaluate(() => {
						void fetch('/stalled').catch(() => {});
					});
					await started;
					await expect
						.poll(() => closed, { timeout: 12_000 })
						.toBe(true);
				},
			}),
		).rejects.toThrow(/Timed out[\s\S]*\/stalled/);
		expect(closed).toBe(true);
		expect(await readdir(card.directory)).toEqual([]);
	} finally {
		await card.close();
	}
});

test('exports without allowing data images in the composition CSP', async () => {
	const card = await fixture('', (request, response) => {
		if (request.url === '/favicon.ico') {
			response.writeHead(204);
			response.end();
			return true;
		}
		response.writeHead(200, {
			'content-type': 'text/html',
			'content-security-policy': "img-src 'self'",
		});
		response.end(`<!doctype html><html lang="en"><title>Card fixture</title>
			<link rel="icon" href="/favicon.ico">
			<style>html,body{margin:0;width:1280px;height:640px;background:#e7eff2}</style>
			<body><label>Title <input></label></body></html>`);
		return true;
	});
	try {
		await captureCard(card.options);
		expect((await readdir(card.directory)).sort()).toEqual([
			'hero.png',
			'hero@2x.png',
			'preview.png',
		]);
	} finally {
		await card.close();
	}
});

test('bounds navigation and identifies the unfinished stylesheet', async () => {
	test.setTimeout(20_000);
	const card = await fixture(
		'<link rel="stylesheet" href="/unfinished.css">',
		(request) => request.url === '/unfinished.css',
	);
	const started = Date.now();
	try {
		await expect(
			captureCard({ ...card.options, setup: async () => {} }),
		).rejects.toThrow(/Navigation[\s\S]*10000[\s\S]*unfinished\.css/);
		expect(Date.now() - started).toBeLessThan(15_000);
		expect(await readdir(card.directory)).toEqual([]);
	} finally {
		await card.close();
	}
});

test('ignores hidden lazy images that are not used in the artwork', async () => {
	const card = await fixture(
		'<img hidden loading="lazy" src="/unused.png" alt="Unused">',
	);
	try {
		await captureCard({ ...card.options, setup: async () => {} });
		expect((await readdir(card.directory)).length).toBe(3);
	} finally {
		await card.close();
	}
});

test('bounds visible image decoding and identifies the unfinished image', async () => {
	test.setTimeout(20_000);
	const card = await fixture(
		`<img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/%3E" alt="Example">
		<script>HTMLImageElement.prototype.decode = () => new Promise(() => {});</script>`,
	);
	const started = Date.now();
	try {
		await expect(
			captureCard({ ...card.options, setup: async () => {} }),
		).rejects.toThrow(/Image decoding[\s\S]*10000[\s\S]*data:image\/svg/);
		expect(Date.now() - started).toBeLessThan(15_000);
		expect(await readdir(card.directory)).toEqual([]);
	} finally {
		await card.close();
	}
});

test('preserves the hover state asserted by setup through the screenshot', async () => {
	const card = await fixture(
		`<style>#trigger{position:absolute;left:200px;top:200px;width:200px;height:80px}
		#detail{display:none}#trigger:hover #detail{display:block}</style>
		<div id="trigger">Details<span id="detail">Expanded details</span></div>`,
	);
	try {
		await captureCard({
			...card.options,
			setup: async (page) => {
				await page.locator('#trigger').hover();
				await expect(page.locator('#detail')).toBeVisible();
				const screenshot = page.screenshot.bind(page);
				page.screenshot = async (...args) => {
					await expect(page.locator('#detail')).toBeVisible();
					return screenshot(...args);
				};
			},
		});
	} finally {
		await card.close();
	}
});

test('exports a real interacted state at all three required sizes', async () => {
	const card = await fixture('<label>Title <input></label>');
	try {
		for (const name of ['hero@2x.png', 'hero.png', 'preview.png'])
			await writeFile(join(card.directory, name), `Previous ${name}`);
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

test('rejects a symlink export without changing its target or existing exports', async () => {
	const card = await fixture('<label>Title <input></label>');
	try {
		await writeFile(join(card.directory, 'hero@2x.png'), 'Previous master');
		await writeFile(join(card.directory, 'outside.txt'), 'Keep target');
		await symlink('outside.txt', join(card.directory, 'hero.png'));
		await expect(captureCard(card.options)).rejects.toThrow(
			/Export target must be a regular file/,
		);
		expect(
			await readFile(join(card.directory, 'hero@2x.png'), 'utf8'),
		).toBe('Previous master');
		expect(
			await readFile(join(card.directory, 'outside.txt'), 'utf8'),
		).toBe('Keep target');
		expect((await readdir(card.directory)).sort()).toEqual([
			'hero.png',
			'hero@2x.png',
			'outside.txt',
		]);
	} finally {
		await card.close();
	}
});

test('reports cleanup warnings without rejecting completed exports', async () => {
	const card = await fixture('<label>Title <input></label>');
	const originalRm = filesystem.rm;
	const originalWarn = console.warn;
	const warnings = [];
	try {
		for (const name of ['hero@2x.png', 'hero.png', 'preview.png'])
			await writeFile(join(card.directory, name), `Previous ${name}`);
		filesystem.rm = async (target, options) => {
			if (
				target instanceof URL &&
				/\/\.capture-[^/]+\/$/.test(target.pathname)
			)
				throw new Error('Injected staging cleanup failure');
			return originalRm(target, options);
		};
		console.warn = (message) => warnings.push(message);
		syncBuiltinESMExports();
		const result = await captureCard(card.options);
		const staging = (await readdir(card.directory)).find((name) =>
			name.startsWith('.capture-'),
		);
		expect(staging).toBeTruthy();
		expect(warnings).toEqual([
			expect.stringContaining(
				pathToFileURL(`${join(card.directory, staging)}/`).href,
			),
		]);
		expect(warnings[0]).toContain('Injected staging cleanup failure');
		for (const output of result.outputs) {
			const bytes = await readFile(join(card.directory, output.name));
			expect(bytes.length).toBe(output.bytes);
			expect(bytes.subarray(1, 4).toString()).toBe('PNG');
		}
	} finally {
		filesystem.rm = originalRm;
		console.warn = originalWarn;
		syncBuiltinESMExports();
		await card.close();
	}
});

test('retains recoverable backups when replacement and rollback both fail', async () => {
	const card = await fixture('<label>Title <input></label>');
	const originalRename = filesystem.rename;
	try {
		for (const name of ['hero@2x.png', 'hero.png', 'preview.png'])
			await writeFile(join(card.directory, name), `Previous ${name}`);
		filesystem.rename = async (source, destination) => {
			if (
				(source.href.endsWith('/preview.png') &&
					destination.href ===
						pathToFileURL(join(card.directory, 'preview.png'))
							.href) ||
				source.href.endsWith('/hero.png.previous')
			)
				throw new Error('Injected replacement or rollback failure');
			return originalRename(source, destination);
		};
		syncBuiltinESMExports();
		await expect(captureCard(card.options)).rejects.toThrow(
			/rollback was incomplete\. Recovery files remain at/,
		);
		const recovery = (await readdir(card.directory)).find((name) =>
			name.startsWith('.capture-'),
		);
		expect(recovery).toBeTruthy();
		expect(
			await readFile(
				join(card.directory, recovery, 'hero.png.previous'),
				'utf8',
			),
		).toBe('Previous hero.png');
		expect(
			await readFile(join(card.directory, 'hero@2x.png'), 'utf8'),
		).toBe('Previous hero@2x.png');
		expect(
			await readFile(join(card.directory, 'preview.png'), 'utf8'),
		).toBe('Previous preview.png');
	} finally {
		filesystem.rename = originalRename;
		syncBuiltinESMExports();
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

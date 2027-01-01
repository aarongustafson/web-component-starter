import { lstat, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

async function replaceOutputs(directory, outputs) {
	const stagingPath = await mkdtemp(new URL('.capture-', directory));
	const staging = pathToFileURL(`${stagingPath}/`);
	const files = outputs.map(([name, bytes]) => ({
		name,
		bytes,
		target: new URL(name, directory),
		staged: new URL(name, staging),
		backup: new URL(`${name}.previous`, staging),
		backedUp: false,
		installed: false,
	}));
	try {
		for (const file of files) {
			await writeFile(file.staged, file.bytes);
			try {
				const previous = await lstat(file.target);
				if (!previous.isFile())
					throw new Error(
						`Export target must be a regular file: ${file.target.href}`,
					);
				file.exists = true;
			} catch (error) {
				if (error.code !== 'ENOENT') throw error;
			}
		}
		for (const file of files) {
			if (file.exists) {
				await rename(file.target, file.backup);
				file.backedUp = true;
			}
			await rename(file.staged, file.target);
			file.installed = true;
		}
	} catch (cause) {
		const errors = [cause];
		for (const file of [...files].reverse()) {
			try {
				if (file.installed) await rm(file.target);
				if (file.backedUp) await rename(file.backup, file.target);
			} catch (error) {
				errors.push(error);
			}
		}
		if (errors.length > 1)
			throw new AggregateError(
				errors,
				`Export failed and rollback was incomplete. Recovery files remain at ${staging.href}`,
			);
		await rm(staging, { recursive: true });
		throw new Error(`Could not replace card exports: ${cause.message}`, {
			cause,
		});
	}
	try {
		await rm(staging, { recursive: true });
	} catch (error) {
		console.warn(
			`Card exports were replaced, but staging cleanup failed at ${staging.href}: ${error.message}`,
		);
	}
}

export async function captureCard({
	baseURL,
	outputDirectory,
	altText,
	fonts,
	setup,
}) {
	const base = new URL(baseURL);
	if (
		base.protocol !== 'http:' ||
		base.hostname !== '127.0.0.1' ||
		base.username ||
		base.password ||
		base.pathname !== '/' ||
		base.search ||
		base.hash
	)
		throw new Error('Use the local server root: http://127.0.0.1:PORT');
	if (typeof setup !== 'function')
		throw new Error(
			'Provide a setup function that asserts real component readiness and state.',
		);
	if (typeof altText !== 'string' || !altText.trim())
		throw new Error('Provide meaningful alt text for the card.');
	if (
		!Array.isArray(fonts) ||
		fonts.some((font) => typeof font !== 'string' || !font.trim())
	)
		throw new Error(
			'Declare font specifications, or [] for artwork without text.',
		);
	const directory = new URL(outputDirectory);
	if (directory.protocol !== 'file:' || !directory.pathname.endsWith('/'))
		throw new Error(
			'The output directory must be a trailing-slash file URL.',
		);

	const browser = await chromium.launch();
	try {
		const context = await browser.newContext({
			viewport: { width: 1280, height: 640 },
			deviceScaleFactor: 2,
			locale: 'en-US',
			timezoneId: 'UTC',
			colorScheme: 'light',
			reducedMotion: 'reduce',
			serviceWorkers: 'block',
		});
		await context.grantPermissions(['local-network-access'], {
			origin: base.origin,
		});
		const page = await context.newPage();
		const failures = [];
		const pending = new Set();
		context.on('request', (request) => {
			pending.add(request);
			if (new URL(request.url()).origin !== base.origin)
				failures.push(
					`External requests are not allowed: ${request.url()}`,
				);
		});
		context.on('requestfinished', (request) => pending.delete(request));
		context.on('weberror', (error) => failures.push(error.error().message));
		context.on('console', (message) => {
			if (message.type() === 'error') failures.push(message.text());
		});
		context.on('requestfailed', (request) => {
			pending.delete(request);
			failures.push(`${request.url()}: ${request.failure()?.errorText}`);
		});
		async function withinDeadline(label, action) {
			let timer;
			try {
				return await Promise.race([
					action(),
					new Promise((resolve, reject) => {
						timer = setTimeout(
							() =>
								reject(
									new Error(
										`Timed out during ${label} after 10000 ms.`,
									),
								),
							10_000,
						);
					}),
				]);
			} catch (cause) {
				const message =
					cause.name === 'TimeoutError' ||
					/\bTimeout \d+ms exceeded\b/.test(cause.message)
						? `Timed out during ${label} after 10000 ms.`
						: cause.message;
				throw new Error(
					`${label} failed: ${message}\nPending requests:\n${[...pending].map((request) => request.url()).join('\n')}`,
					{ cause },
				);
			} finally {
				clearTimeout(timer);
			}
		}
		async function settleRequests() {
			const deadline = Date.now() + 10_000;
			const timeoutError = () =>
				new Error(
					`Timed out waiting for capture requests after 10000 ms:\n${[...pending].map((request) => request.url()).join('\n')}`,
				);
			while (pending.size) {
				const remaining = deadline - Date.now();
				if (remaining <= 0) throw timeoutError();
				await new Promise((resolve, reject) => {
					const cleanup = () => {
						clearTimeout(timer);
						context.off('requestfinished', settled);
						context.off('requestfailed', settled);
					};
					const settled = () => {
						cleanup();
						resolve();
					};
					const timer = setTimeout(() => {
						cleanup();
						reject(timeoutError());
					}, remaining);
					context.once('requestfinished', settled);
					context.once('requestfailed', settled);
				});
			}
		}
		context.on('response', (response) => {
			if (response.status() >= 400)
				failures.push(`HTTP ${response.status()}: ${response.url()}`);
		});
		await context.route('**/*', async (route) => {
			if (new URL(route.request().url()).origin !== base.origin) {
				failures.push(
					`External requests are not allowed: ${route.request().url()}`,
				);
				return route.abort();
			}
			let response;
			try {
				response = await withinDeadline('Request', () =>
					route.fetch({
						maxRedirects: 0,
						timeout: 10_000,
					}),
				);
			} catch (cause) {
				failures.push(
					`Request failed: ${route.request().url()}: ${cause.message}`,
				);
				return route.abort();
			}
			try {
				if (
					response.status() >= 300 &&
					response.status() < 400 &&
					response.status() !== 304
				) {
					failures.push(
						`Redirects are not allowed: ${route.request().url()} -> ${response.headers().location ?? '(no location)'}`,
					);
					return await route.abort();
				}
				const headers = response.headers();
				const policy = headers['content-security-policy'];
				headers['content-security-policy'] = policy
					? `${policy}, worker-src 'none'`
					: "worker-src 'none'";
				return await route.fulfill({ response, headers });
			} finally {
				await response.dispose();
			}
		});
		await context.routeWebSocket('**/*', (socket) => {
			const target = new URL(socket.url());
			target.protocol = target.protocol === 'wss:' ? 'https:' : 'http:';
			if (target.origin !== base.origin) {
				failures.push(
					`External requests are not allowed: ${socket.url()}`,
				);
				return socket.close({
					code: 1008,
					reason: 'External requests are not allowed.',
				});
			}
			return socket.connectToServer();
		});
		await withinDeadline('Navigation', () =>
			page.goto(new URL('/share-card/', base).href, {
				timeout: 10_000,
			}),
		);
		await withinDeadline('Font readiness', () =>
			page.evaluate(async (specifications) => {
				await document.fonts.ready;
				for (const specification of specifications) {
					const loaded = await document.fonts.load(specification);
					if (
						!loaded.length ||
						loaded.some((font) => font.status !== 'loaded')
					)
						throw new Error(
							`Required local font is unavailable: ${specification}`,
						);
				}
			}, fonts),
		);
		await page.mouse.move(16, 16);
		await setup(page);
		await settleRequests();
		await withinDeadline('Font readiness', () =>
			page.evaluate(() => document.fonts.ready.then(() => undefined)),
		);
		await page.evaluate(async () => {
			const images = [];
			const roots = [document];
			while (roots.length)
				for (const element of roots.pop().querySelectorAll('*')) {
					if (
						element instanceof HTMLImageElement &&
						element.checkVisibility({
							checkOpacity: true,
							checkVisibilityCSS: true,
						})
					) {
						const bounds = element.getBoundingClientRect();
						if (
							bounds.width > 0 &&
							bounds.height > 0 &&
							bounds.right > 0 &&
							bounds.bottom > 0 &&
							bounds.left < innerWidth &&
							bounds.top < innerHeight
						)
							images.push(element);
					}
					if (element.shadowRoot) roots.push(element.shadowRoot);
				}
			const pendingImages = new Set(images);
			let timer;
			try {
				await Promise.race([
					Promise.all(
						images.map(async (image) => {
							try {
								await image.decode();
							} catch (cause) {
								throw new Error(
									`Image could not be decoded: ${image.currentSrc || image.src}`,
									{ cause },
								);
							}
							if (!image.naturalWidth)
								throw new Error(
									`Image did not load: ${image.currentSrc || image.src}`,
								);
							pendingImages.delete(image);
						}),
					),
					new Promise((resolve, reject) => {
						timer = setTimeout(
							() =>
								reject(
									new Error(
										`Image decoding timed out after 10000 ms:\n${[...pendingImages].map((image) => image.currentSrc || image.src).join('\n')}`,
									),
								),
							10_000,
						);
					}),
				]);
			} finally {
				clearTimeout(timer);
			}
			if (
				document.documentElement.scrollWidth !== 1280 ||
				document.documentElement.scrollHeight !== 640
			)
				throw new Error(
					'The artwork must fit 1280 x 640 without scrolling.',
				);
		});
		await settleRequests();
		const master = await page.screenshot({
			type: 'png',
			animations: 'disabled',
		});
		const exportPage = await context.newPage();
		const encoded = await exportPage.evaluate(
			async (data) => {
				const image = new Image();
				image.src = data;
				await image.decode();
				if (image.width !== 2560 || image.height !== 1280)
					throw new Error('The master must be 2560 x 1280.');
				function resize(source, width, height) {
					const canvas = document.createElement('canvas');
					canvas.width = width;
					canvas.height = height;
					const context = canvas.getContext('2d');
					context.imageSmoothingQuality = 'high';
					context.drawImage(source, 0, 0, width, height);
					const pixels = context.getImageData(
						0,
						0,
						width,
						height,
					).data;
					for (let index = 3; index < pixels.length; index += 4)
						if (pixels[index] !== 255)
							throw new Error('Card exports must be opaque.');
					return canvas;
				}
				resize(image, 2560, 1280);
				const final = resize(image, 1280, 640);
				return [
					final.toDataURL('image/png'),
					resize(final, 640, 320).toDataURL('image/png'),
				];
			},
			`data:image/png;base64,${master.toString('base64')}`,
		);
		await exportPage.close();
		await settleRequests();
		if (failures.length)
			throw new Error(`Capture failed:\n${failures.join('\n')}`);
		const outputs = [
			['hero@2x.png', master, 2560, 1280],
			[
				'hero.png',
				Buffer.from(encoded[0].split(',')[1], 'base64'),
				1280,
				640,
			],
			[
				'preview.png',
				Buffer.from(encoded[1].split(',')[1], 'base64'),
				640,
				320,
			],
		];
		if (outputs[1][1].length >= 1_000_000)
			throw new Error(
				`Final card exceeds the byte limit: ${outputs[1][1].length}.`,
			);
		for (const [name, bytes, width, height] of outputs)
			if (
				bytes.readUInt32BE(16) !== width ||
				bytes.readUInt32BE(20) !== height
			)
				throw new Error(`Incorrect exported dimensions: ${name}.`);
		await replaceOutputs(directory, outputs);
		return {
			browser: browser.version(),
			altText,
			opaque: true,
			outputs: outputs.map(([name, bytes, width, height]) => ({
				name,
				width,
				height,
				bytes: bytes.length,
			})),
		};
	} finally {
		await browser.close();
	}
}

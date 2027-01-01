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
	await rm(staging, { recursive: true });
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
		const page = await context.newPage();
		const failures = [];
		const pending = new Set();
		page.on('request', (request) => pending.add(request));
		page.on('requestfinished', (request) => pending.delete(request));
		page.on('pageerror', (error) => failures.push(error.message));
		page.on('console', (message) => {
			if (message.type() === 'error') failures.push(message.text());
		});
		page.on('requestfailed', (request) => {
			pending.delete(request);
			failures.push(`${request.url()}: ${request.failure()?.errorText}`);
		});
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
						page.off('requestfinished', settled);
						page.off('requestfailed', settled);
					};
					const settled = () => {
						cleanup();
						resolve();
					};
					const timer = setTimeout(() => {
						cleanup();
						reject(timeoutError());
					}, remaining);
					page.once('requestfinished', settled);
					page.once('requestfailed', settled);
				});
			}
		}
		page.on('response', (response) => {
			if (response.status() >= 400)
				failures.push(`HTTP ${response.status()}: ${response.url()}`);
		});
		await page.route('**/*', (route) => {
			if (new URL(route.request().url()).origin !== base.origin) {
				failures.push(
					`External requests are not allowed: ${route.request().url()}`,
				);
				return route.abort();
			}
			return route.continue();
		});
		await page.goto(new URL('/share-card/', base).href);
		await page.evaluate(async (specifications) => {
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
		}, fonts);
		await setup(page);
		await settleRequests();
		await page.evaluate(async () => {
			await document.fonts.ready;
			const images = [];
			const roots = [document];
			while (roots.length)
				for (const element of roots.pop().querySelectorAll('*')) {
					if (element instanceof HTMLImageElement)
						images.push(element);
					if (element.shadowRoot) roots.push(element.shadowRoot);
				}
			await Promise.all(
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
				}),
			);
			if (
				document.documentElement.scrollWidth !== 1280 ||
				document.documentElement.scrollHeight !== 640
			)
				throw new Error(
					'The artwork must fit 1280 x 640 without scrolling.',
				);
		});
		await page.mouse.move(16, 16);
		await settleRequests();
		const master = await page.screenshot({
			type: 'png',
			animations: 'disabled',
		});
		const encoded = await page.evaluate(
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

import { captureCard } from './capture-core.mjs';

console.log(
	await captureCard({
		baseURL: process.argv[2],
		outputDirectory: new URL('./', import.meta.url),
		altText: 'Describe the meaningful component state shown in this card.',
		fonts: ['400 26px "Share Card Arial"', '700 26px "Share Card Arial"'],
		async setup() {
			throw new Error(
				'Author component-specific interactions and readiness assertions in share-card/capture.mjs before exporting.',
			);
		},
	}),
);

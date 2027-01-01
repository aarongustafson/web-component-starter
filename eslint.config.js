import eslintConfig from '@open-wc/eslint-config';
import eslintConfigPrettier from 'eslint-config-prettier';

export default [
	...eslintConfig,
	eslintConfigPrettier,
	{
		files: [
			'scripts/build-examples.js',
			'scripts/build-pages.js',
			'share-card/*.mjs',
		],
		rules: {
			'import-x/no-extraneous-dependencies': [
				'error',
				{ devDependencies: true },
			],
		},
	},
	{
		ignores: ['node_modules/**', '_site/**', 'coverage/**', 'demo/**'],
	},
];

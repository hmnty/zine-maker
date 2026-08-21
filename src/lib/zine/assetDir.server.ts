/**
 * Where the zine font files live, at runtime.
 *
 * NOT resolved relative to this file's own location — Vite bundles server
 * routes into build/server/chunks/, so a relative hop that is correct in the
 * source tree lands somewhere else in the build. Walking up from this file's
 * directory for a known marker (Inter-Regular.ttf under static/fonts) is
 * stable under both layouts. ZINE_ASSET_DIR overrides for a deploy that ships
 * the fonts somewhere else entirely.
 */

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '$env/dynamic/private';

const CANDIDATES = [
	// Source tree (dev, and `vite preview`).
	'static/fonts',
	// adapter-node output: the build dir sits beside the repo root's static/.
	'../static/fonts'
];

let cached: string | null = null;

export function zineAssetDir(): string {
	if (cached) return cached;

	const override = env.ZINE_ASSET_DIR?.trim();
	if (override) return (cached = override);

	let dir = dirname(fileURLToPath(import.meta.url));
	for (let i = 0; i < 10; i++) {
		for (const rel of CANDIDATES) {
			const candidate = resolve(dir, rel);
			if (existsSync(resolve(candidate, 'Inter-Regular.ttf'))) {
				return (cached = candidate);
			}
		}
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}

	throw new Error(
		'Could not locate the zine font assets (Inter-Regular.ttf). ' +
			'Set ZINE_ASSET_DIR to the directory holding them.'
	);
}

/**
 * Zine layout endpoint.
 *
 * The browser posts a ZineDoc, the server computes Page[] with real fontkit
 * metrics and returns it. One layout engine, one set of font metrics — the
 * editor preview and the exported PDF both render the frames this produces,
 * so they cannot disagree about where text wraps.
 *
 * Pure computation: no auth-sensitive data, no writes, no network.
 */

import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { loadZineFonts } from '$lib/zine/metrics.server.js';
import { zineAssetDir } from '$lib/zine/assetDir.server.js';
import { exifSeparator } from '$lib/zine/text.js';
import {
	computePages, pageFor, DEFAULT_TYPE, MAX_PAGES,
	type PhotoInput, type LayoutOpts,
} from '$lib/zine/layout.js';
import { toPageSpecs } from '$lib/zine/spec.js';
import { PUBLIC_APP_NAME } from '$env/static/public';
import type { LayoutRequest, LayoutResponse } from '$lib/zine/types.js';

/** Below this, a photo prints soft. Surfaced in the editor, not enforced. */
const LOW_DPI = 200;

export const POST: RequestHandler = async ({ request }) => {
	const body = (await request.json().catch(() => null)) as LayoutRequest | null;
	if (!body?.doc || !Array.isArray(body.photos)) throw error(400, 'Missing doc / photos');

	const { doc, photos } = body;
	if (doc.pages.length > MAX_PAGES) throw error(400, `A zine can hold at most ${MAX_PAGES} pages.`);

	const byId = new Map<string, PhotoInput>();
	for (const p of photos) {
		if (!p?.id || !(p.width > 0) || !(p.height > 0)) continue;
		byId.set(p.id, { id: p.id, width: p.width, height: p.height, exif: p.exif });
	}

	const fonts = loadZineFonts(zineAssetDir());
	const orientation = doc.orientation === 'landscape' ? 'landscape' : 'portrait';
	const geometry = pageFor(orientation);
	const opts: LayoutOpts = {
		page: geometry,
		orientation,
		type: DEFAULT_TYPE,
		bodyFont: fonts.body,
		blackFont: fonts.black,
		semiboldFont: fonts.semibold,
		metaFont: fonts.meta,
		exifSep: exifSeparator(fonts.meta),
		creditLabel: PUBLIC_APP_NAME,
	};

	const specs = toPageSpecs(doc.pages, (id) => byId.get(id), doc.exifFields);
	const pages = computePages(specs, opts);

	const lowDpi: LayoutResponse['lowDpi'] = [];
	for (const pg of pages) {
		for (const f of pg.frames) {
			if (f.kind === 'image' && f.effectiveDpi < LOW_DPI) {
				lowDpi.push({ photoId: f.photoId, dpi: f.effectiveDpi, page: pg.index });
			}
		}
	}

	return json({ pages, geometry, lowDpi } satisfies LayoutResponse);
};

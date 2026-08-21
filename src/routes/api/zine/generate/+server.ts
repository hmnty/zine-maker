/**
 * Render a zine to PDF and return the bytes.
 *
 * Owns the session check and nothing else. The render itself
 * ($lib/zine/renderJob.js) is credential-free: it fetches public photo blobs
 * and hands bytes back. NOTHING IS PERSISTED here — the PDF lives in memory
 * for the length of the request and is streamed back as base64. Whether it
 * ends up as a plain download or gets uploaded to the author's own PDS
 * happens entirely in the browser afterwards, with the author's own OAuth
 * session — this endpoint never touches a PDS.
 */

import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runZineRender, validateZineDoc, RenderInputError, type RenderPhoto } from '$lib/zine/renderJob.js';
import { zineAssetDir } from '$lib/zine/assetDir.server.js';
import { MAX_DPI, MIN_DPI } from '$lib/zine/quality.js';
import { PUBLIC_APP_NAME } from '$env/static/public';
import type { ZineDoc } from '$lib/zine/types.js';

/**
 * Concurrent in-process renders allowed. Each holds sharp's single-lane
 * pipeline for a few seconds and peaks a couple hundred MB.
 */
const MAX_CONCURRENT = 2;
let active = 0;

interface GenerateBody {
	doc: ZineDoc;
	photos: RenderPhoto[];
	dpi?: number;
	jpegQuality?: number;
}

export const POST: RequestHandler = async ({ request, locals }) => {
	const session = locals.session;
	if (!session?.did) throw error(401, 'Sign in to generate a zine.');

	if (active >= MAX_CONCURRENT) {
		throw error(503, 'Zine generation is busy right now. Try again in a moment.');
	}

	const body = (await request.json().catch(() => null)) as GenerateBody | null;
	if (!body?.doc || !Array.isArray(body.photos)) throw error(400, 'Missing doc / photos');

	try {
		validateZineDoc(body.doc);
	} catch (e) {
		if (e instanceof RenderInputError) throw error(e.status as 400, e.message);
		throw e;
	}

	active++;
	try {
		const result = await runZineRender({
			doc: body.doc,
			photos: body.photos,
			assetDir: zineAssetDir(),
			dpi: clampDpi(body.dpi),
			jpegQuality: clampQuality(body.jpegQuality),
			creditLabel: PUBLIC_APP_NAME,
		});

		return json({
			pdf: Buffer.from(result.pdf).toString('base64'),
			bytes: result.pdf.length,
			dpi: result.dpi,
			quality: result.quality,
			pages: result.pages,
			photoCount: result.photoCount,
			missing: result.missing,
		});
	} catch (e) {
		if (e instanceof RenderInputError) throw error(e.status as 400, e.message);
		throw e;
	} finally {
		active--;
	}
};

function clampDpi(raw: unknown): number | undefined {
	const n = Number(raw);
	if (!Number.isFinite(n) || n <= 0) return undefined;
	return Math.round(Math.min(MAX_DPI, Math.max(MIN_DPI, n)));
}

function clampQuality(raw: unknown): number | undefined {
	const n = Number(raw);
	if (!Number.isFinite(n) || n <= 0) return undefined;
	return Math.round(Math.min(100, Math.max(1, n)));
}

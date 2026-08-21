/**
 * The zine render, as one credential-free function.
 *
 * This is the whole CPU-heavy half of publishing: fetch the referenced blobs,
 * lay the pages out, and draw the PDF. It takes a document and public blob
 * refs and returns bytes. It reads no session, touches no database, and
 * holds nothing that could write to a user's PDS.
 *
 * NOTHING IS PERSISTED. The bytes live in memory for the length of the call
 * and are handed back. The only filesystem reads in this path are font files.
 */

import { loadZineFonts } from './metrics.server.js';
import { exifSeparator } from './text.js';
import {
	computePages, pageFor, DEFAULT_TYPE, MAX_PAGES,
	type LayoutOpts,
} from './layout.js';
import { toPageSpecs } from './spec.js';
import { renderZinePdf, type PhotoSource } from './render.server.js';
import { fetchOriginalBytes } from './blobs.js';
import type { ZineDoc, ZinePhoto } from './types.js';

/** A photo the document references, with enough to fetch the original. */
export type RenderPhoto = Pick<ZinePhoto, 'id' | 'width' | 'height' | 'exif'> & {
	did: string;
	cid: string;
};

export interface RenderJobInput {
	doc: ZineDoc;
	photos: RenderPhoto[];
	/** Font/asset directory. Differs between the web bundle and a split-out render service. */
	assetDir: string;
	/**
	 * Print resolution the author chose. Omitted falls back to the standard
	 * preset; out-of-range values are clamped by the renderer rather than
	 * rejected, since this crosses a network boundary.
	 */
	dpi?: number;
	/** JPEG quality for photo encodes. Omitted derives from `dpi`'s rung. */
	jpegQuality?: number;
	/** Small text credit printed on the back cover and page footers. */
	creditLabel?: string;
}

export interface RenderJobResult {
	/** Raw bytes; the caller decides how to encode them for the wire. */
	pdf: Uint8Array;
	dpi: number;
	quality: number;
	pages: number;
	photoCount: number;
	/** Photo ids whose bytes could not be fetched; they are dropped, not fatal. */
	missing: string[];
}

/** Thrown for input the caller should reject with a 4xx rather than retry. */
export class RenderInputError extends Error {
	constructor(message: string, readonly status = 400) {
		super(message);
		this.name = 'RenderInputError';
	}
}

/**
 * Validate a document's shape.
 *
 * Separate from the render so the caller can reject bad input BEFORE spending
 * a network hop or a fetch of every referenced photo.
 */
export function validateZineDoc(doc: ZineDoc | undefined | null): void {
	if (!doc?.pages?.length) throw new RenderInputError('A zine needs at least one page.');
	if (doc.pages.length > MAX_PAGES) {
		throw new RenderInputError(`A zine can hold at most ${MAX_PAGES} pages.`);
	}
	// Title and byline are required. The editor checks these too, but that copy
	// exists to give a usable message and jump to the field; this one is the rule.
	const front = doc.pages.find((p) => p.kind === 'front-cover');
	if (!front?.cover?.title?.trim()) throw new RenderInputError('Your cover needs a title.');
	if (!front?.cover?.author?.trim()) throw new RenderInputError('Your cover needs an author.');
}

export async function runZineRender(input: RenderJobInput): Promise<RenderJobResult> {
	const { doc, photos: photoRefs, assetDir, dpi } = input;
	validateZineDoc(doc);

	const byId = new Map(photoRefs.map((p) => [p.id, p]));

	// Only fetch what the pages actually reference — a user may have loaded a
	// large collection and used a handful of photos.
	const used = new Set<string>();
	for (const p of doc.pages) for (const id of p.photoIds ?? []) used.add(id);

	const photos: Record<string, PhotoSource> = {};
	const missing: string[] = [];
	// Sequential: each original is multi-MB and sharp is single-lane anyway, so
	// parallel fetching would just buffer more bytes at once.
	for (const id of used) {
		const p = byId.get(id);
		if (!p?.did || !p.cid) { missing.push(id); continue; }
		const bytes = await fetchOriginalBytes(p.did, p.cid);
		if (!bytes) { missing.push(id); continue; }
		photos[id] = { bytes: new Uint8Array(bytes) };
	}
	if (Object.keys(photos).length === 0) {
		throw new RenderInputError('Could not fetch any of the photos for this zine.', 502);
	}

	const fonts = loadZineFonts(assetDir);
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
		creditLabel: input.creditLabel ?? '',
	};

	// Same builder the layout endpoint uses, so the PDF cannot disagree with the
	// preview about covers, captions, or slot assignment. Photos whose bytes
	// failed to fetch are treated as missing and dropped.
	const specs = toPageSpecs(doc.pages, (id) => {
		const x = byId.get(id);
		if (!x || !photos[id]) return undefined;
		return { id: x.id, width: x.width, height: x.height, exif: x.exif };
	}, doc.exifFields);

	const pages = computePages(specs, opts);
	const result = await renderZinePdf({
		pages,
		geometry,
		photos,
		fonts: {
			bodyPath: fonts.paths.body,
			blackPath: fonts.paths.black,
			semiboldPath: fonts.paths.semibold,
			metaPath: fonts.paths.meta,
		},
		dpi,
		jpegQuality: input.jpegQuality,
		title: doc.title,
		creator: input.creditLabel,
	});

	const photoCount = specs.reduce((n, s) => n + s.photos.length, 0);

	return {
		pdf: result.bytes,
		dpi: result.dpi,
		quality: result.quality,
		pages: pages.length,
		photoCount,
		missing,
	};
}

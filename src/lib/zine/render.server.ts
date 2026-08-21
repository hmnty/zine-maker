/**
 * Page[] -> PDF bytes. The second renderer; ZinePage.svelte is the first.
 *
 * Draws the SAME frames computePages() produced. Nothing is measured or laid
 * out here — the only work is coordinate-space conversion (pdf-lib's origin is
 * bottom-left, ours is top-left) and getting photo bytes to the right pixel
 * size. That is what makes the editor preview trustworthy.
 *
 * Quality is GIVEN, not negotiated. A zine is a printable object the author
 * downloads, so the resolution is theirs to choose: this renders at exactly the
 * DPI it was handed and returns however many bytes that takes. There is no size
 * budget and no quality ladder — those existed to squeeze a PDF under a PDS blob
 * limit, and the PDF no longer goes to a PDS. The editor predicts the size from
 * the same frame geometry (see quality.ts) and shows it before the author waits,
 * which is the honest version of what the ladder was doing silently.
 *
 * NOTHING IS WRITTEN TO DISK. The only filesystem reads here are font files; the
 * PDF exists as a Uint8Array for the length of the call and is handed back to
 * the caller. Adding a temp file or a cache here would break the promise the
 * download dialog makes to the author.
 */

import { PDFDocument, PDFName, PDFString, rgb } from 'pdf-lib';
import fontkitPdf from '@pdf-lib/fontkit';
import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import {
	PAGE_DPI,
	markPaths,
	type Page, type PageGeometry,
} from './layout.js';
import { DEFAULT_QUALITY, MAX_DPI, MIN_DPI, QUALITY_BY_DPI, presetFor } from './quality.js';

// Match compose.ts: sharp's cache and worker pool are process-wide, and an
// unbounded pool on a shared box starves everything else.
sharp.cache(false);
sharp.concurrency(1);

export interface PhotoSource {
	/** Raw original bytes, already fetched. */
	bytes: Uint8Array;
}

export interface RenderOpts {
	pages: Page[];
	geometry: PageGeometry;
	/** photoId -> original bytes. */
	photos: Record<string, PhotoSource>;
	fonts: { bodyPath: string; blackPath?: string; semiboldPath?: string; metaPath: string };
	/** Output resolution. Defaults to the standard preset; clamped to the offered range. */
	dpi?: number;
	/** JPEG quality for photo encodes. Defaults to the rung matching `dpi`. */
	jpegQuality?: number;
	title?: string;
	/** PDF Creator/Producer metadata. Defaults to a generic label. */
	creator?: string;
}

export interface RenderResult {
	bytes: Uint8Array;
	/** What this was actually rendered at. Surfaced to the author as provenance. */
	dpi: number;
	quality: number;
}

/** Template units -> PDF points (72 per inch). */
const toPt = (units: number) => (units / PAGE_DPI) * 72;

/**
 * True for CFF/PostScript-flavoured OpenType (sfnt version 'OTTO').
 *
 * pdf-lib's subsetter only handles TrueType outlines; run it over a CFF face
 * and the drawn text becomes mojibake. Detected from the bytes rather than the
 * filename so swapping the EXIF face later can't silently reintroduce this.
 */
function isCffFont(bytes: Uint8Array): boolean {
	return bytes.length >= 4 &&
		bytes[0] === 0x4f && bytes[1] === 0x54 && bytes[2] === 0x54 && bytes[3] === 0x4f;
}

/** Source rect in natural pixels, for cover-fitted (cropped) frames. */
type CropRect = { x: number; y: number; width: number; height: number };

/**
 * Encode a photo to the pixel width a frame can actually show at `dpi`.
 * Anything larger is bytes the reader can never see.
 *
 * `crop` is applied FIRST, in natural pixel space, because the layout engine
 * computed it against the photo's natural dimensions. Cropping after a resize
 * would apply those coordinates to the wrong pixel grid.
 */
async function encodePhoto(
	src: Uint8Array,
	frameWidthUnits: number,
	dpi: number,
	quality: number,
	crop?: CropRect,
): Promise<Buffer> {
	const maxPx = Math.max(1, Math.ceil((frameWidthUnits / PAGE_DPI) * dpi));
	// .rotate() must come before extract: EXIF-rotated sources report their
	// PRE-rotation pixel grid, and the crop rect was computed from the
	// post-rotation dimensions the layout engine was given.
	let pipeline = sharp(src).rotate();
	if (crop) {
		const meta = await sharp(src).rotate().metadata();
		const natW = meta.width ?? 0;
		const natH = meta.height ?? 0;
		// Clamp: the client supplies natural dimensions, and if they disagree with
		// the real file sharp throws "extract_area: bad extract area".
		const left = Math.max(0, Math.min(Math.round(crop.x), Math.max(0, natW - 1)));
		const top = Math.max(0, Math.min(Math.round(crop.y), Math.max(0, natH - 1)));
		const width = Math.max(1, Math.min(Math.round(crop.width), natW - left));
		const height = Math.max(1, Math.min(Math.round(crop.height), natH - top));
		if (natW > 0 && natH > 0) pipeline = pipeline.extract({ left, top, width, height });
	}
	return pipeline
		.resize({ width: maxPx, withoutEnlargement: true })
		.jpeg({ quality, mozjpeg: true, progressive: false })
		.toBuffer();
}

export async function renderZinePdf(o: RenderOpts): Promise<RenderResult> {
	// Render at what was asked for. Clamped rather than trusted — this runs on the
	// render service, which takes its input over HTTP, and an unbounded DPI would
	// let one request pin the sharp lane for minutes.
	const fallback = presetFor(DEFAULT_QUALITY);
	const dpi = Math.round(
		Math.min(MAX_DPI, Math.max(MIN_DPI, Number(o.dpi) || fallback.dpi)),
	);
	// Pair the JPEG quality to the requested rung when the caller did not name
	// one, so "Draft" is cheap in both dimensions rather than only in resolution.
	const jpegQuality = Math.min(
		100,
		Math.max(
			1,
			Math.round(
				Number(o.jpegQuality) ||
					(QUALITY_BY_DPI.get(dpi) ?? fallback.jpegQuality),
			),
		),
	);
	const chosen = { dpi, quality: jpegQuality };

	const doc = await PDFDocument.create();
	doc.registerFontkit(fontkitPdf);
	if (o.title) doc.setTitle(o.title);
	doc.setCreator(o.creator ?? 'zine-maker');
	doc.setProducer(o.creator ?? 'zine-maker');

	const [bodyBytes, metaBytes] = await Promise.all([
		readFile(o.fonts.bodyPath),
		readFile(o.fonts.metaPath),
	]);
	// Inter is TrueType-flavoured and subsets correctly (~11 KB of a 300 KB face).
	const bodyFont = await doc.embedFont(bodyBytes, { subset: true });
	// F5.6 is a CFF/PostScript-flavoured OTF. pdf-lib's subsetter corrupts the
	// glyph mapping for those — text comes out as `!"!MS %'()` because glyph
	// INDICES get written as character codes. Embedding whole is correct and
	// costs 11 KB, which is nothing beside the photographs.
	const metaFont = await doc.embedFont(metaBytes, { subset: !isCffFont(metaBytes) });

	/**
	 * Cover weights, embedded ONLY when a frame actually uses them — each is
	 * ~344 KB whole, and an interior-only zine should not carry a face it never
	 * draws.
	 *
	 * Embedded WHOLE, never subsetted: pdf-lib's subsetter drops glyphs from
	 * these faces ("Winter Morning" comes out as "r Mor"). Same failure as
	 * Inter-Bold.otf, but caused by the subsetter rather than the CFF format —
	 * these are TrueType and render perfectly when embedded entire.
	 */
	const usesRole = (role: string) =>
		o.pages.some((pg) => pg.frames.some((f) => f.kind === 'text' && f.role === role));

	let blackFont = bodyFont;
	if (o.fonts.blackPath && usesRole('cover-title')) {
		try {
			blackFont = await doc.embedFont(await readFile(o.fonts.blackPath), { subset: false });
		} catch { /* fall back to regular */ }
	}

	let semiboldFont = bodyFont;
	const needsSemibold = ['cover-author', 'wordmark'].some(usesRole);
	if (o.fonts.semiboldPath && needsSemibold) {
		try {
			semiboldFont = await doc.embedFont(await readFile(o.fonts.semiboldPath), { subset: false });
		} catch { /* fall back to regular */ }
	}


	const pageW = toPt(o.geometry.width);
	const pageH = toPt(o.geometry.height);

	// The same photo can appear on multiple pages; embed each size once.
	const embedded = new Map<string, any>();
	// Collected while drawing, attached after: an annotation has to be added to
	// the page's /Annots array, which is cleaner to build once per page than to
	// re-read for every line.
	const linkAnnotations: { page: any; rect: readonly [number, number, number, number]; url: string }[] = [];

	for (const pg of o.pages) {
		const page = doc.addPage([pageW, pageH]);

		for (const f of pg.frames) {
			if (f.kind === 'image') {
				const src = o.photos[f.photoId];
				if (!src) continue;
				// The crop is part of the identity: the same photo can appear
				// full-bleed on the cover and letterboxed inside, and those are
				// different encodes.
				const cropKey = f.crop
					? `#${Math.round(f.crop.x)},${Math.round(f.crop.y)},${Math.round(f.crop.width)},${Math.round(f.crop.height)}`
					: '';
				const key = `${f.photoId}@${Math.round(f.width)}x${Math.round(f.height)}${cropKey}`;
				let img = embedded.get(key);
				if (!img) {
					const jpg = await encodePhoto(src.bytes, f.width, chosen.dpi, chosen.quality, f.crop);
					img = await doc.embedJpg(jpg);
					embedded.set(key, img);
				}
				page.drawImage(img, {
					x: toPt(f.x),
					// Flip: our y measures from the top, pdf-lib's from the bottom.
					y: pageH - toPt(f.y + f.height),
					width: toPt(f.width),
					height: toPt(f.height),
				});
			} else if (f.kind === 'rule') {
				page.drawRectangle({
					x: toPt(f.x),
					y: pageH - toPt(f.y + f.thickness),
					width: toPt(f.width),
					height: toPt(f.thickness),
					color: rgb(f.tone, f.tone, f.tone),
				});
			} else if (f.kind === 'mark') {
				// Vector, not a bitmap: the mark stays crisp at print resolution and
				// costs a few hundred bytes. drawSvgPath anchors at the path's top
				// and already flips SVG's y-down to PDF's y-up, so passing the
				// frame's top edge is correct.
				const art = markPaths(f);
				if (!art) continue;
				const paths = art.paths;
				const s = toPt(f.size) / art.h;
				// Both remaining symbols (a link's platform glyph, the film canister)
				// sit beside type on white paper and read as part of the text, so they
				// always print black regardless of the cover's own ink.
				const c = { r: 0, g: 0, b: 0 };
				for (const p of paths) {
					page.drawSvgPath(p.d, {
						x: toPt(f.x),
						y: pageH - toPt(f.y),
						scale: s,
						color: rgb(c.r, c.g, c.b),
						opacity: p.opacity ?? 1,
					});
				}
			} else {
				const font =
					f.role === 'exif' ? metaFont
					: f.role === 'cover-title' ? blackFont
					: f.role === 'cover-author' || f.role === 'wordmark' ? semiboldFont
					: bodyFont;
				const color = f.light
					? rgb(1, 1, 1)
					: f.role === 'exif'
						? rgb(0.42, 0.42, 0.42)
						: rgb(0.1, 0.1, 0.1);
				for (const line of f.lines) {
					if (!line.text) continue;
					const x = toPt(f.x + line.x);
					const y = pageH - toPt(f.y + line.baselineY);
					const size = toPt(f.fontSize);
					// Text over a photo carries its own shadow rather than the page
					// carrying a scrim: legibility without dimming the photograph.
					// Offset scales with type size so it reads the same at 92pt and 26pt.
					page.drawText(line.text, { x, y, size, font, color });

					if (f.kind === 'link') {
						// Underline, because a printed copy has no other way to show that
						// this run is an address, and a link colour would not survive
						// monochrome printing.
						const w = font.widthOfTextAtSize(line.text, size);
						const underlineY = y - size * 0.12;
						page.drawLine({
							start: { x, y: underlineY },
							end: { x: x + w, y: underlineY },
							thickness: Math.max(0.4, size * 0.05),
							color,
						});
						// The annotation makes it followable on screen. Sized to the drawn
						// text, not the frame, so the hit area matches what is visible.
						linkAnnotations.push({
							page,
							rect: [x, y - size * 0.28, x + w, y + size * 0.92] as const,
							url: f.href,
						});
					}
				}
			}
		}
	}

	attachLinkAnnotations(doc, linkAnnotations);

	const bytes = await doc.save({ useObjectStreams: true });
	return { bytes, dpi: chosen.dpi, quality: chosen.quality };
}

/**
 * Make the drawn link runs followable in a PDF reader.
 *
 * pdf-lib has no link helper, so the /Link annotations are built as raw
 * dictionaries and appended to each page's /Annots. Best-effort by design: the
 * address is already DRAWN and underlined, so a reader that ignores annotations
 * (or a printed page) still carries the information. A failure here must never
 * cost the author their PDF.
 */
function attachLinkAnnotations(
	doc: PDFDocument,
	links: { page: any; rect: readonly [number, number, number, number]; url: string }[],
) {
	if (links.length === 0) return;
	try {
		const byPage = new Map<any, typeof links>();
		for (const l of links) {
			const list = byPage.get(l.page) ?? [];
			list.push(l);
			byPage.set(l.page, list);
		}
		for (const [page, pageLinks] of byPage) {
			const refs = pageLinks.map((l) =>
				doc.context.register(
					doc.context.obj({
						Type: 'Annot',
						Subtype: 'Link',
						Rect: l.rect.map((n) => Math.round(n * 100) / 100),
						// No visible frame: the underline already marks the run, and a
						// reader-drawn border would print as a box around the text.
						Border: [0, 0, 0],
						A: { Type: 'Action', S: 'URI', URI: PDFString.of(l.url) },
					}),
				),
			);
			page.node.set(PDFName.of('Annots'), doc.context.obj(refs));
		}
	} catch (err) {
		// The PDF is still correct without them.
		console.error('[zine] link annotations skipped:', err);
	}
}


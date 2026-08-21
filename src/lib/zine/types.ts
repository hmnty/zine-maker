/**
 * Wire types shared by the editor (browser) and the layout endpoint (server).
 *
 * WHY THE SERVER LAYS OUT: wrapping needs real font metrics, and fontkit reads
 * font files from disk. Rather than ship a second measurement path to the
 * browser — which would be a different implementation, and therefore a source
 * of drift — the browser posts a ZineDoc and gets computed Page[] back. One
 * engine, one set of metrics, both renderers fed from the same frames.
 *
 * The editor debounces that call; layout is pure arithmetic and returns in a
 * few ms, so it stays interactive.
 */

import type { PageLayout, Orientation } from './layout.js';
import type { ExifField } from './text.js';

/** A photo as the editor knows it — resolved from the collection. */
export interface ZinePhoto {
	/** Stable id. Post URI + image index, so multi-image posts stay distinct. */
	id: string;
	/** Natural pixel dimensions (from the blob's aspectRatio or metadata). */
	width: number;
	height: number;
	/** Small preview URL for the editor. */
	thumb: string;
	/** Full-size URL, used at export time. */
	full: string;
	exif?: import('./text.js').Exif;
	/** Post this photo came from, for provenance at export time. */
	postUri: string;
	/** Author DID + blob CID, so the render service can fetch the original
	 *  itself rather than trusting a client-supplied URL. */
	did: string;
	cid: string;
}

/** One page as authored in the editor. */
export interface ZinePageSpec {
	/** Absent means 'content' — covers are explicit. */
	kind?: import('./layout.js').PageKind;
	layout: PageLayout;
	/** Photo ids, in slot order. Length ≤ SLOTS[layout]. */
	photoIds: string[];
	/**
	 * Captions are AUTHORED PER SLOT, not inherited from the post.
	 *
	 * A zine is an edited object: post text is written for a feed and reads
	 * wrong in print. Keying by slot index (not photo id) means the caption
	 * belongs to this position in the sequence — swapping the photo keeps the
	 * text, and the same photo can carry different text on different pages.
	 *
	 * A non-empty caption IS the switch: there is no separate "show captions"
	 * flag, because an empty box and a hidden box mean the same thing on paper.
	 */
	captions?: string[];
	/**
	 * Per-slot EXIF switch, parallel to `captions`.
	 *
	 * Per PHOTO rather than per page: on a 3-up page one frame may be worth
	 * annotating and the others not, and a page-level toggle forced all three
	 * to agree. Absent or false prints nothing.
	 */
	showExif?: boolean[];
	/** Front/back cover text. Only meaningful when `kind` is a cover. */
	cover?: import('./layout.js').CoverText;
}

/**
 * The whole document. This is what gets saved and what gets rendered.
 *
 * A zine is STANDALONE: photos may come from a collection, from individual
 * posts, or a mix. `sourceCollection` is provenance only — the zine is a
 * snapshot and does not track later changes to that collection.
 */
export interface ZineDoc {
	title: string;
	orientation: Orientation;
	pages: ZinePageSpec[];
	/**
	 * Which EXIF fields print, for photos with their own EXIF switch on.
	 * Document-wide: differing field sets between pages read as inconsistency
	 * rather than design. Absent means the default set.
	 */
	exifFields?: ExifField[];
	/** Optional AT-URI of the collection the photos were seeded from. */
	sourceCollection?: string;
}

/** POST /api/zine/layout request. */
export interface LayoutRequest {
	doc: ZineDoc;
	/** Only the fields layout needs; keeps the payload small. */
	photos: Pick<ZinePhoto, 'id' | 'width' | 'height' | 'exif'>[];
}

/** POST /api/zine/layout response. */
export interface LayoutResponse {
	pages: import('./layout.js').Page[];
	geometry: import('./layout.js').PageGeometry;
	/** Photos below print resolution, so the editor can warn. */
	lowDpi: { photoId: string; dpi: number; page: number }[];
}

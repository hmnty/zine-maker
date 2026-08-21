/**
 * Zine page layout — deterministic, DOM-free.
 *
 * Every frame is computed up front from KNOWN photo aspect ratios and font
 * metrics. Nothing is measured at render time, so the DOM preview and the
 * pdf-lib output are driven from one identical Page[]. (Same principle as
 * $lib/masonry.ts.)
 *
 * Layout is PER PAGE, not per document: a zine is an ordered list of pages,
 * each choosing its own layout and its own photos. A zine is therefore a
 * DOCUMENT, not a live rendering of a collection — adding a photo to the
 * collection later does not reflow an existing zine.
 *
 * Units are "template units" = pixels at PAGE_DPI. A5 @ 250 DPI = 1457x2065.
 * Everything is unit-relative, so the editor renders at any preview scale by
 * multiplying, and the PDF renders at print size from the same numbers.
 */

import {
	wrapText, formatExifLines, isFilm,
	type FontMetrics, type Exif, type ExifField,
} from './text.js';
import {
	PLATFORM_ICON_PATHS, PLATFORM_ICON_BOX, WEBSITE_ICON_PATH,
} from '../socialIconPaths.js';
import type { Line } from './text.js';

/** Design DPI for template units. Photo pixel targets derive from this. */
export const PAGE_DPI = 250;

/** Hard cap: keeps every zine under the 4.5 MB budget (see zine plan §2.7). */
export const MAX_PAGES = 32;

export type PageLayout = 'one' | 'two' | 'three';

/** Photo slots per layout. */
export const SLOTS: Record<PageLayout, number> = { one: 1, two: 2, three: 3 };

/**
 * Pages come in three kinds. Covers are structurally different from interior
 * pages — they carry authored TEXT (title, subtitle, byline, closing note)
 * rather than captions attached to photos — so they get their own frame roles
 * and their own compute functions instead of a flag on the photo grid.
 *
 * A zine has at most one front cover (always first) and one back cover (always
 * last). Both are optional; the interior stands alone.
 */
export type PageKind = 'front-cover' | 'content' | 'back-cover';

/**
 * Orientation is a ZEEN-level choice. It sets the page shape AND the stacking
 * axis together:
 *   portrait  -> tall page, photos stack top-to-bottom (rows, full width)
 *   landscape -> wide page, photos sit side-by-side (columns, full height)
 *
 * Measured, and counter-intuitive: a PORTRAIT zine renders LANDSCAPE photos
 * largest (~45% of the page at 2-up), and a LANDSCAPE zine renders PORTRAIT
 * photos largest. Matching page shape to photo shape shrinks them.
 */
export type Orientation = 'portrait' | 'landscape';

export interface PageGeometry {
	width: number;
	height: number;
	margin: number;
	/** Space between photo blocks along the stacking axis. */
	gutter: number;
}

/**
 * A5 @ 250 DPI, ~10 mm margins. ISO A5 is 148x210 mm.
 *
 * 148 mm = 5.827" -> 1457 px @ 250 DPI
 * 210 mm = 8.268" -> 2065 px @ 250 DPI
 */
export const PAGE_SIZE_LABEL = 'A5';
export const A5_PORTRAIT: PageGeometry = { width: 1457, height: 2065, margin: 103, gutter: 40 };
export const A5_LANDSCAPE: PageGeometry = { width: 2065, height: 1457, margin: 103, gutter: 40 };

export function pageFor(orientation: Orientation): PageGeometry {
	return orientation === 'landscape' ? A5_LANDSCAPE : A5_PORTRAIT;
}

export interface PhotoInput {
	/** Stable id — the renderer resolves bytes from it (blob CID / post URI). */
	id: string;
	/** Natural pixel dimensions, for aspect-correct fitting. */
	width: number;
	height: number;
	caption?: string;
	exif?: Exif;
	/** Print this photo's EXIF block. Per photo, not per page. */
	showExif?: boolean;
}

export interface PageSpec {
	/** Defaults to 'content' when absent, so existing specs keep working. */
	kind?: PageKind;
	layout: PageLayout;
	/** Photos on this page; trimmed to the layout's slot count. */
	photos: PhotoInput[];
	/**
	 * Which EXIF fields to print, for photos whose own `showExif` is on.
	 * A document-wide choice, not a per-page one — mixing field sets between
	 * pages reads as inconsistency rather than design.
	 */
	exifFields?: ExifField[];
	/** Front cover: title / subtitle / author. Back cover: closing text. */
	cover?: CoverText;
}

/** Authored text on a cover. Every field optional — covers can be photo-only. */
export interface CoverText {
	title?: string;
	subtitle?: string;
	author?: string;
	/** Back cover only: a free paragraph (bio, colophon, thanks, statement). */
	body?: string;
	/**
	 * Back cover only: the author's links, already reduced to a printable label
	 * and a target. Printed as text so a paper copy carries the address, and
	 * emitted as link frames so a PDF reader can follow them.
	 *
	 * `platform` selects the glyph drawn beside the label. Absent (a plain
	 * website) prints the label alone — the page has no generic globe, and an
	 * address needs no icon to be understood.
	 */
	links?: { label: string; url: string; platform?: string | null }[];
	/**
	 * Ink for cover type and the wordmark, CHOSEN BY THE AUTHOR.
	 *
	 * This used to be derived from the photo's mean brightness, which failed in
	 * both directions: a bright photo with a dark corner got unreadable white,
	 * and the sampled band often disagreed with how the image actually reads.
	 * The author is looking at the photograph — they can see which works.
	 *
	 * Absent means 'light', which suits most photographs and matches what
	 * existing zines were rendered with.
	 */
	ink?: 'light' | 'dark';
}

/**
 * Absolute print sizes per role, in template units (px at PAGE_DPI).
 *
 * Content-page values come from the Figma spec (see SPEC-layout.md), converted
 * at 1457/666 = 2.1877 — the factor between the design artboard's short edge
 * and A5's. They are recorded as measured numbers rather than round ones so a
 * later tweak is an explicit decision, not silent drift from the design.
 */
export interface TypeScale {
	caption: number;
	exif: number;
	captionLineHeight: number;
	/** Leading for the stacked EXIF block, as a multiple of exif size (spec: 2.0). */
	exifLineHeight: number;
	/** Cover roles. */
	coverTitle: number;
	coverSubtitle: number;
	coverAuthor: number;
	coverBody: number;
	/** Page footer: the app credit and the folio. */
	footer: number;
	/** Back cover: the "Publish, curate…" line. */
	promo: number;
	/** Cover wordmarks: small on the front, large in the back-cover band. */
	wordmarkSmall: number;
	wordmarkLarge: number;
}

export const DEFAULT_TYPE: TypeScale = {
	// 9px and 8px on the artboard.
	caption: 19.7,
	exif: 17.5,
	captionLineHeight: 1.4,
	exifLineHeight: 2.0,
	// Front cover, from Figma 773:2644: 80 / 20 / 20 on the artboard.
	coverTitle: 175,
	coverSubtitle: 43.8,
	coverAuthor: 43.8,
	// Back cover body, 14 on the artboard.
	coverBody: 30.6,
	// 8px on the artboard, same as EXIF.
	footer: 17.5,
	promo: 30.6,
	wordmarkSmall: 30.6,
	wordmarkLarge: 52.5,
};

/**
 * Luminance below which a cover prints LIGHT ink. Above it, dark.
 *
 * Set below the midpoint on purpose: white type holds up better on a mid-grey
 * than black does, so the bias favours white. Tuned against rendered covers.
 *
 * This threshold is now the ONLY thing keeping cover text legible — there is no
 * shadow and no scrim behind it — so it is load-bearing rather than cosmetic.
 */

/**
 * Cover geometry. Figma nodes 773:2644 (front) and 773:2660 (back), as
 * fractions of the page's SHORT edge so both orientations stay proportional.
 */
export const COVER_SPEC = {
	front: {
		/** Padding around the title block and the wordmark. 64/666. */
		padFraction: 0.0961,
		/** Title block width, fraction of the long edge. 771/1055. */
		blockFraction: 0.7308,
		/** Gap between title, subtitle, and byline. 10/666. */
		gapFraction: 0.015,
		/** Wordmark mark height, fraction of the short edge. 40/666. */
		markFraction: 0.0601,
	},
	back: {
		/** Top area height, fraction of page height. 544/666. */
		topFraction: 0.8168,
		/** Band height. 122/666. */
		bandFraction: 0.1832,
		/** Side padding in the top area. 52/666. */
		padFraction: 0.0781,
		/** Gap between the photo and the paragraph. 24/666. */
		gapFraction: 0.036,
		/** Square photo side, fraction of the short edge. 220/666. */
		photoFraction: 0.3303,
		/** Paragraph column width, fraction of the long edge. 325/1055. */
		textFraction: 0.3081,
		/** Band mark height. 64/666. */
		markFraction: 0.0961,
		/** Gap between the promo line and the wordmark lockup. 14/666. */
		bandGapFraction: 0.021,
		/** Gap, unused now the credit has no icon. Kept so the fraction table stays complete. 8/666. */
		lockupGapFraction: 0.012,
	},
} as const;

/**
 * Page-footer geometry. Figma node 773:2627, converted at 1457/666 = 2.1877.
 *
 * A filled band across the full trim width — NOT inset to the margin, so it
 * reads as page furniture rather than part of the content column.
 */
export const FOOTER_SPEC = {
	/** Band height, as a fraction of page height. 38/666 (12 + 14 + 12). */
	heightFraction: 0.0571,
	/** Horizontal padding inside the band, fraction of page height. 24/666. */
	padFraction: 0.036,
	/** Band tone: #f4f4f4. */
	tone: 0.957,
	/** Mark height as a multiple of the footer type size. 14/8. */
	markScale: 1.75,
	/** Gap between the mark and the wordmark, fraction of page height. 8/666. */
	gapFraction: 0.012,
} as const;

/**
 * Content-page geometry, as fractions of the page so it holds at any page size
 * or DPI. Figma numbers in comments are artboard px (666x1055 / 1055x666).
 */
export const UNIT_SPEC = {
	/** 105/666. Wider than the cover margin: content pages breathe. */
	marginFraction: 0.1577,
	/** Sidebar width as a fraction of the page's LONG edge. */
	sidebar: {
		/** 173/1055 — a lone photo affords a wider text column. */
		one: 0.164,
		/** 120/1055 — narrower, because the unit itself is narrower. */
		many: 0.1137,
	},
	/** Gap between image and sidebar, as a fraction of the long edge. */
	innerGap: {
		one: 0.0408, // 43/1055
		two: 0.0142, // 15/1055
		three: 0.0190, // 20/1055
	},
	/** Gap between units along the stacking axis, fraction of the long edge. */
	unitGap: {
		two: 0.0446, // 47/1055
		three: 0.0303, // 32/1055
	},
	/** 1-up portrait only, where text sits BELOW: gaps as multiples of caption size. */
	below: {
		/** 42px at 9px caption. */
		captionGap: 4.67,
		/** 75px from caption top to exif top. */
		exifOffset: 8.33,
		/** Caption runs wider than the sidebar there (311/666). */
		captionWidthFraction: 0.467,
	},
} as const;

export interface LayoutOpts {
	page: PageGeometry;
	orientation: Orientation;
	type: TypeScale;
	/** Body face (Inter Regular) — captions and cover text. */
	bodyFont: FontMetrics;
	/** Inter Black — cover titles. Defaults to bodyFont when absent. */
	blackFont?: FontMetrics;
	/** Inter SemiBold — bylines and wordmarks. Defaults to bodyFont. */
	semiboldFont?: FontMetrics;
	/** Meta face — EXIF lines. Falls back to bodyFont when EXIF is unused. */
	metaFont: FontMetrics;
	/** Separator between EXIF parts; derive with exifSeparator(metaFont). */
	exifSep?: string;
	/**
	 * Small text credit printed in the back-cover band and the content-page
	 * footer, e.g. an app name or URL. Empty string omits it entirely — there
	 * is no vector mark, only this text, so a fork can rebrand or silence it
	 * by changing one string.
	 */
	creditLabel: string;
}

export interface ImageFrame {
	kind: 'image';
	photoId: string;
	x: number; y: number; width: number; height: number;
	/** Effective print DPI at this size. Below ~200 looks soft. */
	effectiveDpi: number;
	/**
	 * Cover backgrounds COVER their box (crop to fill, bleeding to the trim
	 * edge); interior photos FIT theirs (letterbox, never crop). Renderers must
	 * honour this — a fitted cover would leave white bars at the page edge.
	 */
	fit?: 'contain' | 'cover';
	/** Source rect in natural pixels. Set when `fit` is 'cover'. */
	crop?: { x: number; y: number; width: number; height: number };
}

export type TextRole =
	| 'caption' | 'exif'
	| 'cover-title' | 'cover-subtitle' | 'cover-author' | 'cover-body'
	| 'footer'
	/** The back-cover "Made with…" line and the credit label on covers. */
	| 'promo' | 'wordmark';

export interface TextFrame {
	kind: 'text';
	role: TextRole;
	x: number; y: number; width: number; height: number;
	fontSize: number;
	lines: Line[];
	/**
	 * Print light ink (white) rather than dark. Set on cover text from the
	 * author's own choice (CoverText.ink), not inferred from the photo.
	 */
	light?: boolean;
}

/**
 * The film canister, for photos shot on film.
 *
 * Geometry matches /static/film-stocks/film-flat.svg — the same symbol the post
 * page and feed use — with its <rect>s expressed as paths so every renderer can
 * draw it from one source. Deliberately NOT the per-stock icon from the film
 * manifest: those are remote images, and fetching one inside the PDF render
 * path would put a network call between the author and their page, with the
 * preview and the PDF free to disagree whenever it failed.
 */
export const FILM_MARK_W = 24;
export const FILM_MARK_H = 24;
export const FILM_MARK_RATIO = FILM_MARK_W / FILM_MARK_H;
/**
 * Canister height as a multiple of the EXIF size, and the gap after it.
 *
 * Sized against the CAP HEIGHT of the type it labels, not the em: at 1.15em the
 * symbol stood 1.6x the height of the capitals beside it and read as an icon
 * pasted next to the text rather than as part of the line. A little taller than
 * the caps keeps the canister's spool legible without it dominating.
 */
export const FILM_MARK_SCALE = 0.85;
export const FILM_MARK_GAP = 0.38;
/**
 * Cap height as a fraction of the em, for vertically centring the canister on
 * the type beside it. FontMetrics does not expose capHeight, and 0.7 is the
 * usual value for a grotesque like F5.6 — close enough that the symbol reads as
 * level, which is all this is for.
 */
const CAP_HEIGHT_EM = 0.7;
/**
 * Link size relative to the back cover's body text. Slightly smaller: the bio
 * is the voice and the addresses are the footnote, so they should not compete.
 */
const LINK_SIZE_RATIO = 0.88;
/** Glyph height as a multiple of the link's type size, and the gap after it. */
const LINK_ICON_SCALE = 1.0;
const LINK_ICON_GAP = 0.5;
export const FILM_MARK_PATHS: { d: string; opacity?: number }[] = [
	{ d: 'M0 6H13V21H0Z' },
	{ d: 'M0 3H13V5H0Z' },
	{ d: 'M2 3H6V5H2Z' },
	{ d: 'M3 0H10V2H3Z' },
	{ d: 'M4 0H7V2H4Z' },
	{ d: 'M0 22H13V24H0Z' },
	{ d: 'M2 22H6V24H2Z' },
	{
		d: 'M24 14.9189H21.1387C18.1163 14.9191 15.6662 17.3692 15.666 20.3916C15.666 20.5971 15.6781 20.8004 15.7002 21H14V6H24V14.9189ZM15.4863 6.56152V7.6582H16.8262V6.56152H15.4863ZM18.166 6.56152V7.6582H19.5059V6.56152H18.166ZM20.8467 6.56152V7.6582H22.1865V6.56152H20.8467Z',
	},
];

/**
 * Paths + viewBox for a mark frame, whichever symbol it names.
 *
 * One resolver for all three renderers, so the DOM preview, the PDF and the
 * thumbnail cannot disagree about what a glyph looks like. Returns null for an
 * unknown platform: a missing icon shifts nothing (the label keeps its indent)
 * and is far better than a wrong one.
 */
export function markPaths(
	f: { symbol?: 'film' | 'platform'; platform?: string },
): { paths: { d: string; opacity?: number }[]; w: number; h: number } | null {
	if (f.symbol === 'film') {
		return { paths: FILM_MARK_PATHS, w: FILM_MARK_W, h: FILM_MARK_H };
	}
	if (f.symbol === 'platform') {
		const d = f.platform === 'website' ? WEBSITE_ICON_PATH : PLATFORM_ICON_PATHS[f.platform ?? ''];
		if (!d) return null;
		return { paths: [{ d }], w: PLATFORM_ICON_BOX, h: PLATFORM_ICON_BOX };
	}
	return null;
}

/** A filled band. Used for the page footer's background bar. */
export interface RuleFrame {
	kind: 'rule';
	x: number; y: number; width: number;
	/** Band height. */
	thickness: number;
	/** 0-1 grey level. */
	tone: number;
}

/** A vector symbol. `size` is the HEIGHT; width follows the symbol's ratio. */
export interface MarkFrame {
	kind: 'mark';
	x: number; y: number; size: number;
	ink?: 'light' | 'dark';
	/**
	 * 'platform' draws the glyph named by `platform` from the shared Simple Icons
	 * set — the same paths the profile renders, so a Bluesky link on paper
	 * carries the mark a reader already knows. 'film' draws the film-canister
	 * glyph beside a photo's stock line.
	 */
	symbol?: 'film' | 'platform';
	/** Which glyph, when symbol is 'platform'. */
	platform?: string;
}

/**
 * A text run that is ALSO a hyperlink.
 *
 * Carries the printed label as ordinary lines, so a paper copy still shows the
 * address, plus the target for renderers that can act on it: the PDF adds a
 * link annotation over the same box, the DOM preview an <a>. A renderer that
 * ignores `href` still draws correct, legible text — the link is an
 * enhancement, never the only way the information reaches the reader.
 */
export interface LinkFrame extends Omit<TextFrame, 'kind'> {
	kind: 'link';
	href: string;
}

export type Frame = ImageFrame | TextFrame | RuleFrame | MarkFrame | LinkFrame;

export interface Page {
	index: number;
	kind: PageKind;
	layout: PageLayout;
	frames: Frame[];
}

/** Fit inside a box preserving aspect ratio (letterbox, never crop). */
function fitBox(
	natW: number, natH: number,
	boxX: number, boxY: number, boxW: number, boxH: number,
): { x: number; y: number; width: number; height: number } {
	const natRatio = natW / natH;
	const boxRatio = boxW / boxH;
	let w: number, h: number;
	if (natRatio > boxRatio) { w = boxW; h = boxW / natRatio; }
	else { h = boxH; w = boxH * natRatio; }
	return { x: boxX + (boxW - w) / 2, y: boxY + (boxH - h) / 2, width: w, height: h };
}

/**
 * Centre-crop the source so it FILLS the box. Returns the source rect in
 * natural pixels; the frame itself is the box. Used for cover backgrounds,
 * which must bleed to the trim edge rather than letterbox.
 */
function coverCrop(
	natW: number, natH: number, boxW: number, boxH: number,
): { x: number; y: number; width: number; height: number } {
	const natRatio = natW / natH;
	const boxRatio = boxW / boxH;
	let w: number, h: number;
	if (natRatio > boxRatio) {
		// Source is wider: full height, crop the sides.
		h = natH; w = natH * boxRatio;
	} else {
		// Source is taller: full width, crop top and bottom.
		w = natW; h = natW / boxRatio;
	}
	return { x: (natW - w) / 2, y: (natH - h) / 2, width: w, height: h };
}

/**
 * Height of the content box on a page that carries a footer.
 *
 * The footer band is page furniture, not content, so the photo grid must be
 * centred in the space ABOVE it. Centring on the full page instead leaves the
 * top margin visibly larger than the gap to the band — measured at 85 vs 46 on
 * the Figma artboard, which is what this corrects.
 */
function contentHeightFor(page: PageGeometry, hasFooter: boolean): number {
	const footer = hasFooter ? page.height * FOOTER_SPEC.heightFraction : 0;
	return page.height - page.margin * 2 - footer;
}

function dpiAt(naturalPx: number, renderedUnits: number): number {
	if (renderedUnits <= 0) return 0;
	return (naturalPx / renderedUnits) * PAGE_DPI;
}

/**
 * Emit the credit label as plain text, vertically centred on `midY`. Returns
 * its width so callers can right-align or centre it. Empty `creditLabel`
 * emits nothing and returns 0 — a fork can silence the credit with one
 * string, with no layout branch to also change.
 *
 * Shared by both covers, which draw it at different sizes — small in the
 * front cover's corner, large in the back cover's band.
 */
function emitLockup(
	frames: Frame[],
	o: LayoutOpts,
	x: number, midY: number,
	fontSize: number,
	opts: { light: boolean },
): number {
	if (!o.creditLabel) return 0;
	const font = o.semiboldFont ?? o.bodyFont;
	const word = wrapText(o.creditLabel, {
		font, fontSize, maxWidth: Number.MAX_SAFE_INTEGER, lineHeight: 1, maxLines: 1,
	});

	frames.push({
		kind: 'text', role: 'wordmark',
		x,
		// Same optical centring as the page footer: the x-height band, not the
		// block, sits on the centreline.
		y: midY - fontSize / 2 - fontSize * 0.06,
		width: word.lines[0]?.width ?? 0, height: word.height,
		fontSize, lines: word.lines, light: opts.light,
	});

	return word.lines[0]?.width ?? 0;
}

/**
 * Front cover (Figma 773:2644): a full-bleed photo with the title block in the
 * bottom-left and the credit label in the bottom-right.
 *
 * Both sit on the same baseline row, inset by one padding unit. The text block
 * is laid out from the BOTTOM up, because a cover reads from its foot: the
 * byline sits a fixed distance off the bottom and the title grows upward from
 * it, so the composition stays put whether or not a subtitle is present.
 *
 * With no photo the page is plain white and the ink flips to black, so a
 * text-only cover is a legitimate design rather than a broken one.
 */
export function computeFrontCover(spec: PageSpec, index: number, o: LayoutOpts): Page {
	const { page, type } = o;
	const frames: Frame[] = [];
	const photo = spec.photos[0];
	const hasPhoto = !!photo;

	if (photo) {
		frames.push({
			kind: 'image',
			photoId: photo.id,
			x: 0, y: 0, width: page.width, height: page.height,
			effectiveDpi: Math.round(dpiAt(photo.width, page.width)),
			fit: 'cover',
			crop: coverCrop(photo.width, photo.height, page.width, page.height),
		});
	}

	// Ink is the AUTHOR's choice, not something we infer. With no photo there is
	// nothing to sit over, so type stays dark.
	const lightInk = hasPhoto && (spec.cover?.ink ?? 'light') === 'light';

	const c = spec.cover ?? {};
	const shortEdge = Math.min(page.width, page.height);
	const longEdge = Math.max(page.width, page.height);
	const pad = shortEdge * COVER_SPEC.front.padFraction;
	const gap = shortEdge * COVER_SPEC.front.gapFraction;
	const blockW = longEdge * COVER_SPEC.front.blockFraction;

	const lockupW = emitLockupWidth(o, type.wordmarkSmall);

	// The title block spans the full padded width; only the BYLINE shares the
	// wordmark's row, so only it needs to stop short. Capping the title too
	// would squeeze it to ~60% of the page in portrait and hard-break the
	// first word.
	const textW = Math.min(blockW, page.width - pad * 2);
	const bylineW = Math.max(1, page.width - pad * 2 - lockupW - gap * 2);

	// The title is specified at 80px against a 1055-wide artboard. On the
	// narrower portrait trim that leaves no room for a long word, so the size
	// scales with the page's own width rather than staying absolute.
	const titleSize = type.coverTitle * (page.width / 2065);

	// Build bottom-up, then emit top-down so frame order stays reading order.
	const stack: TextFrame[] = [];
	let cursor = page.height - pad;

	if (c.author?.trim()) {
		const wrapped = wrapText(c.author.trim(), {
			font: o.semiboldFont ?? o.bodyFont, fontSize: type.coverAuthor, maxWidth: bylineW,
			lineHeight: 1.3, maxLines: 1,
		});
		cursor -= wrapped.height;
		stack.unshift({
			kind: 'text', role: 'cover-author',
			x: pad, y: cursor, width: bylineW, height: wrapped.height,
			fontSize: type.coverAuthor, lines: wrapped.lines, light: lightInk,
		});
		cursor -= gap;
	}

	if (c.subtitle?.trim()) {
		const wrapped = wrapText(c.subtitle.trim(), {
			font: o.bodyFont, fontSize: type.coverSubtitle, maxWidth: bylineW,
			lineHeight: 1.3, maxLines: 2,
		});
		cursor -= wrapped.height;
		stack.unshift({
			kind: 'text', role: 'cover-subtitle',
			x: pad, y: cursor, width: bylineW, height: wrapped.height,
			fontSize: type.coverSubtitle, lines: wrapped.lines, light: lightInk,
		});
		cursor -= gap;
	}

	if (c.title?.trim()) {
		const wrapped = wrapText(c.title.trim(), {
			font: o.blackFont ?? o.bodyFont, fontSize: titleSize, maxWidth: textW,
			lineHeight: 1.05, maxLines: 3,
		});
		cursor -= wrapped.height;
		stack.unshift({
			kind: 'text', role: 'cover-title',
			x: pad, y: cursor, width: textW, height: wrapped.height,
			fontSize: titleSize, lines: wrapped.lines, light: lightInk,
		});
	}

	frames.push(...stack);

	// Credit, bottom-right, on the byline's own row. Follows the same
	// white-on-photo rule as the title — over a photo it must not print dark,
	// and on a plain white cover it must not print white.
	emitLockup(
		frames, o,
		page.width - pad - lockupW,
		page.height - pad - type.wordmarkSmall / 2,
		type.wordmarkSmall,
		{ light: lightInk },
	);

	return { index, kind: 'front-cover', layout: 'one', frames };
}

/** Credit-label width without emitting it — needed to reserve space before layout. */
function emitLockupWidth(o: LayoutOpts, fontSize: number): number {
	if (!o.creditLabel) return 0;
	const font = o.semiboldFont ?? o.bodyFont;
	return font.widthEm(o.creditLabel) * fontSize;
}
/**
 * Back cover (Figma 773:2660): a centred photo-and-paragraph row above a
 * full-width promo band.
 *
 * The photo is a SQUARE crop, not a fitted rectangle — it sits beside the text
 * as a fixed block, so the pair centres as a unit regardless of the photo's
 * native shape. The band below carries "Created with"
 * and the credit label, centred together.
 *
 * In portrait the row stacks: at A5's proportions a 220-unit square plus a
 * 325-unit text column does not fit side by side across the short edge.
 */
export function computeBackCover(spec: PageSpec, index: number, o: LayoutOpts): Page {
	const { page, type } = o;
	const frames: Frame[] = [];
	const s = COVER_SPEC.back;

	const shortEdge = Math.min(page.width, page.height);
	const longEdge = Math.max(page.width, page.height);

	const bandH = page.height * s.bandFraction;
	const topH = page.height - bandH;
	const pad = shortEdge * s.padFraction;
	const gap = shortEdge * s.gapFraction;
	const photoSide = shortEdge * s.photoFraction;

	const photo = spec.photos[0];
	const body = spec.cover?.body?.trim();

	// Stack when the row cannot fit across the page; the spec's side-by-side
	// proportions assume a landscape trim.
	const textW = Math.min(longEdge * s.textFraction, page.width - pad * 2);
	const sideBySide =
		photoSide + gap + textW <= page.width - pad * 2 && page.width > page.height;

	const bodyW = sideBySide ? textW : Math.min(textW, page.width - pad * 2);
	const wrapped = body
		? wrapText(body, {
				font: o.bodyFont, fontSize: type.coverBody,
				maxWidth: bodyW,
				lineHeight: 1.55, maxLines: 20,
			})
		: undefined;

	// Each link is its own line: they are addresses, and packing two onto a line
	// makes it ambiguous where one ends and the next begins.
	const linkSize = type.coverBody * LINK_SIZE_RATIO;
	// Space for the glyph, reserved on EVERY row so the labels align down a
	// single left edge. A link with no platform takes the globe: a bare website
	// beside an iconned handle would look like the icon had failed to load.
	const rawLinks = (spec.cover?.links ?? []).map((l) => ({
		...l,
		platform: l.platform || 'website',
	}));
	const iconSize = linkSize * LINK_ICON_SCALE;
	const linkIndent = rawLinks.length ? iconSize + linkSize * LINK_ICON_GAP : 0;
	const links = rawLinks
		.map((l) => ({
			...l,
			wrapped: wrapText(l.label, {
				font: o.bodyFont, fontSize: linkSize, maxWidth: bodyW - linkIndent,
				lineHeight: 1.5, maxLines: 1,
			}),
		}))
		.filter((l) => l.wrapped.lines.length > 0);
	const linksH = links.reduce((sum, l) => sum + l.wrapped.height, 0);
	const linksGap = links.length && wrapped ? type.coverBody * 0.9 : 0;
	const textH = (wrapped?.height ?? 0) + linksGap + linksH;

	/** Links stack under the paragraph, sharing its left edge. */
	const emitLinks = (x: number, top: number) => {
		let ly = top;
		for (const l of links) {
			if (l.platform) {
				// Centred on the label's cap height, like the film canister, so the
				// glyph sits level with the type rather than riding above it.
				const line = l.wrapped.lines[0];
				const capTop = ly + line.baselineY - linkSize * CAP_HEIGHT_EM;
				frames.push({
					kind: 'mark', symbol: 'platform', platform: l.platform,
					x,
					y: capTop + (linkSize * CAP_HEIGHT_EM - iconSize) / 2,
					size: iconSize,
				});
			}
			frames.push({
				kind: 'link', role: 'cover-body', href: l.url,
				x: x + linkIndent, y: ly, width: bodyW - linkIndent, height: l.wrapped.height,
				fontSize: linkSize, lines: l.wrapped.lines,
			});
			ly += l.wrapped.height;
		}
	};

	if (sideBySide) {
		const rowW = (photo ? photoSide + (wrapped ? gap : 0) : 0) + (wrapped ? textW : 0);
		const rowX = (page.width - rowW) / 2;
		const midY = topH / 2;

		if (photo) {
			frames.push({
				kind: 'image',
				photoId: photo.id,
				x: rowX, y: midY - photoSide / 2,
				width: photoSide, height: photoSide,
				effectiveDpi: Math.round(dpiAt(photo.width, photoSide)),
				fit: 'cover',
				crop: coverCrop(photo.width, photo.height, photoSide, photoSide),
			});
		}
		const textX = rowX + (photo ? photoSide + gap : 0);
		const textTop = midY - textH / 2;
		if (wrapped) {
			frames.push({
				kind: 'text', role: 'cover-body',
				x: textX, y: textTop,
				width: textW, height: wrapped.height,
				fontSize: type.coverBody, lines: wrapped.lines,
			});
		}
		emitLinks(textX, textTop + (wrapped?.height ?? 0) + linksGap);
	} else {
		// Stacked: photo above the paragraph, the pair centred in the top area.
		const stackH = (photo ? photoSide : 0) + (photo && wrapped ? gap : 0) + textH;
		let y = (topH - stackH) / 2;

		if (photo) {
			frames.push({
				kind: 'image',
				photoId: photo.id,
				x: (page.width - photoSide) / 2, y,
				width: photoSide, height: photoSide,
				effectiveDpi: Math.round(dpiAt(photo.width, photoSide)),
				fit: 'cover',
				crop: coverCrop(photo.width, photo.height, photoSide, photoSide),
			});
			y += photoSide + (wrapped ? gap : 0);
		}
		const textX = (page.width - textW) / 2;
		if (wrapped) {
			frames.push({
				kind: 'text', role: 'cover-body',
				x: textX, y, width: textW, height: wrapped.height,
				fontSize: type.coverBody, lines: wrapped.lines,
			});
			y += wrapped.height;
		}
		emitLinks(textX, y + linksGap);
	}

	// ── Promo band ──────────────────────────────────────────────────────────
	frames.push({
		kind: 'rule',
		x: 0, y: topH, width: page.width,
		thickness: bandH,
		tone: FOOTER_SPEC.tone,
	});

	if (o.creditLabel) {
		const bandMid = topH + bandH / 2;
		const bandGap = shortEdge * s.bandGapFraction;

		const promo = wrapText('Made with', {
			font: o.bodyFont, fontSize: type.promo,
			maxWidth: page.width - pad * 2, lineHeight: 1, maxLines: 1,
		});
		const promoW = promo.lines[0]?.width ?? 0;
		const lockupW = emitLockupWidth(o, type.wordmarkLarge);

		// The promo line and the credit centre as one unit.
		const totalW = promoW + bandGap + lockupW;
		const startX = (page.width - totalW) / 2;

		frames.push({
			kind: 'text', role: 'promo',
			x: startX, y: bandMid - type.promo / 2 - type.promo * 0.06,
			width: promoW, height: promo.height,
			fontSize: type.promo, lines: promo.lines,
		});

		emitLockup(
			frames, o,
			startX + promoW + bandGap, bandMid,
			type.wordmarkLarge,
			{ light: false },
		);
	}

	return { index, kind: 'back-cover', layout: 'one', frames };
}

/**
 * One photo's text column: caption at the top, EXIF pinned to the bottom.
 *
 * `formatExifLines` returns up to three lines (camera / lens / settings), each
 * wrapped independently so a long lens name cannot push the exposure values
 * onto an extra line and unbalance the block.
 */
function sidebarContent(p: PhotoInput, spec: PageSpec, o: LayoutOpts, width: number) {
	const { type } = o;
	// A non-empty caption is its own switch — no separate visibility flag.
	const caption =
		p.caption?.trim()
			? wrapText(p.caption.trim(), {
					font: o.bodyFont, fontSize: type.caption, maxWidth: width,
					lineHeight: type.captionLineHeight, maxLines: 8,
				})
			: undefined;

	// A film photo prints its stock where the settings would go, preceded by the
	// canister. The symbol takes real width, so the text column narrows by the
	// same amount BEFORE wrapping — measuring against the full width would let a
	// long stock name run under the symbol.
	const filmPhoto = !!p.showExif && isFilm(p.exif);
	const exifIndent = filmPhoto ? type.exif * (FILM_MARK_SCALE * FILM_MARK_RATIO + FILM_MARK_GAP) : 0;
	const textWidth = width - exifIndent;

	// The fitter lets formatExifLines break the exposure run between whole
	// VALUES. Without it the generic wrapper splits at the last word that fits
	// and orphans "400" from its "ISO" on the next line.
	const fits = (s: string) => o.metaFont.widthEm(s) * type.exif <= textWidth;
	const exifLines = p.showExif
		? formatExifLines(p.exif, spec.exifFields ?? [], o.exifSep, fits, o.metaFont)
		: [];
	const exif = exifLines.map((line) =>
		wrapText(line, {
			font: o.metaFont, fontSize: type.exif, maxWidth: textWidth,
			lineHeight: type.exifLineHeight, maxLines: 2,
		}),
	);
	// Sum the WRAPPED heights rather than assuming one step per logical line,
	// so a wrapped settings run still bottom-aligns correctly.
	const exifHeight = exif.reduce((s, l) => s + l.height, 0);

	return { caption, exif, exifHeight, isFilm: filmPhoto, exifIndent };
}

/**
 * Emit the frames for one unit: an image plus its text column.
 *
 * `boxY`/`boxH` describe the row (or column) the unit sits in. The unit's own
 * content is BOTTOM-ALIGNED inside that box — Figma frame 385 offsets the
 * shorter unit so both units' content ends on the same line, which is what
 * makes a mixed-shape page read as deliberate rather than ragged.
 */
function emitUnit(
	p: PhotoInput,
	spec: PageSpec,
	o: LayoutOpts,
	frames: Frame[],
	boxX: number, boxY: number, boxW: number, boxH: number,
	sidebarW: number, innerGap: number,
) {
	const { type } = o;
	const imageW = Math.max(1, boxW - sidebarW - innerGap);

	// The image is fitted into the box; its rendered height sets the unit's
	// height, and the sidebar stretches to match it.
	const box = fitBox(p.width, p.height, boxX, boxY, imageW, boxH);
	frames.push({
		kind: 'image',
		photoId: p.id,
		...box,
		effectiveDpi: Math.round(dpiAt(p.width, box.width)),
	});

	const sideX = box.x + box.width + innerGap;
	const content = sidebarContent(p, spec, o, sidebarW);

	if (content.caption) {
		frames.push({
			kind: 'text', role: 'caption',
			x: sideX, y: box.y, width: sidebarW, height: content.caption.height,
			fontSize: type.caption, lines: content.caption.lines,
		});
	}

	// Bottom-anchored: the block's LAST line sits on the image's bottom edge.
	if (content.exif.length > 0) {
		let y = box.y + box.height - content.exifHeight;
		for (const line of content.exif) {
			frames.push({
				kind: 'text', role: 'exif',
				x: sideX + content.exifIndent, y,
				width: sidebarW - content.exifIndent, height: line.height,
				fontSize: type.exif, lines: line.lines,
			});
			// Advance by the wrapped block's own height, not one line: a long
			// lens name wraps to two lines, and a fixed step drew the settings
			// run on top of it.
			y += line.height;
		}
	}
	emitFilmMark(frames, content, sideX, box.y + box.height - content.exifHeight, type.exif);
}

/**
 * The canister beside a film photo's stock line.
 *
 * Centred on the CAP HEIGHT of that line, not on its layout box. Text is drawn
 * from its baseline, and the box includes leading above the letters, so
 * centring on the box left the symbol visibly low against the type. The
 * letters actually occupy baseline-capHeight to baseline, and the canister is
 * centred on that band.
 */
function emitFilmMark(
	frames: Frame[],
	content: { isFilm: boolean; exif: { lines: Line[]; height: number }[]; exifIndent: number },
	x: number,
	blockTop: number,
	exifSize: number,
) {
	if (!content.isFilm || content.exif.length === 0) return;
	const first = content.exif[0].lines[0];
	if (!first) return;
	const size = exifSize * FILM_MARK_SCALE;
	const baseline = blockTop + first.baselineY;
	const capTop = baseline - exifSize * CAP_HEIGHT_EM;
	frames.push({
		kind: 'mark',
		symbol: 'film',
		x,
		// Centre the symbol's own box on the band the capitals occupy.
		y: capTop + (exifSize * CAP_HEIGHT_EM - size) / 2,
		size,
	});
}

/**
 * 1-up portrait: the one layout where text sits BELOW the photo.
 *
 * A single tall photo leaves no useful width beside it, so the caption runs
 * wider than a sidebar would (311/666 of the page) and the EXIF block sits
 * under it at a fixed offset. Figma frame 381.
 */
function computeSingleBelow(
	spec: PageSpec, index: number, o: LayoutOpts,
	folio?: number, folioTotal?: number,
): Page {
	const { page, type } = o;
	const frames: Frame[] = [];
	const p = spec.photos[0];

	const contentX = page.margin;
	const contentY = page.margin;
	const contentW = page.width - page.margin * 2;
	const contentH = contentHeightFor(page, folio !== undefined);

	const captionW = page.width * UNIT_SPEC.below.captionWidthFraction;
	const sidebarW = page.height * UNIT_SPEC.sidebar.one;

	const content = p ? sidebarContent(p, spec, o, captionW) : undefined;
	const captionH = content?.caption?.height ?? 0;
	const exifH = content?.exifHeight ?? 0;

	// Reserve the text band before fitting, so the photo shrinks rather than
	// the text overflowing the page.
	const gap = captionH > 0 ? type.caption * UNIT_SPEC.below.captionGap : type.caption * 2;
	const textBand = captionH > 0 || exifH > 0
		? gap + Math.max(captionH + (exifH > 0 ? type.caption * 2 : 0) + exifH, exifH)
		: 0;

	if (p) {
		const box = fitBox(p.width, p.height, contentX, contentY, contentW, Math.max(1, contentH - textBand));
		frames.push({
			kind: 'image',
			photoId: p.id,
			...box,
			effectiveDpi: Math.round(dpiAt(p.width, box.width)),
		});

		let y = box.y + box.height + gap;
		if (content?.caption) {
			frames.push({
				kind: 'text', role: 'caption',
				x: box.x, y, width: captionW, height: content.caption.height,
				fontSize: type.caption, lines: content.caption.lines,
			});
			y += content.caption.height + type.caption * 2;
		}
		if (content && content.exif.length > 0) {
			const filmTop = y;
			for (const line of content.exif) {
				frames.push({
					kind: 'text', role: 'exif',
					x: box.x + content.exifIndent, y,
					width: sidebarW - content.exifIndent, height: line.height,
					fontSize: type.exif, lines: line.lines,
				});
				// Advance by the wrapped block's own height, not one line: a long
			// lens name wraps to two lines, and a fixed step drew the settings
			// run on top of it.
			y += line.height;
			}
			emitFilmMark(frames, content, box.x, filmTop, type.exif);
		}
	}

	if (folio !== undefined) appendFooter(frames, folio, folioTotal ?? folio, o);

	return { index, kind: 'content', layout: spec.layout, frames };
}

/**
 * The page footer: a hairline rule with the app credit on the left and the
 * folio on the right.
 *
 * Appended to CONTENT pages only. A folio on a cover reads as an error, and a
 * credit line across the front cover would compete with the title.
 *
 * `folio` is the printed page number, which is not the array index: the front
 * cover is page 1 of the object but carries no number, so interior pages count
 * from 1 after it.
 */
function appendFooter(frames: Frame[], folio: number, total: number, o: LayoutOpts) {
	const { page, type } = o;
	const size = type.footer;

	const barH = page.height * FOOTER_SPEC.heightFraction;
	const barY = page.height - barH;
	const pad = page.height * FOOTER_SPEC.padFraction;
	const left = pad;
	const right = page.width - pad;

	frames.push({
		kind: 'rule',
		x: 0, y: barY, width: page.width,
		thickness: barH,
		tone: FOOTER_SPEC.tone,
	});

	// Everything in the bar shares one optical centreline.
	//
	// A text frame's `y` is its block TOP and the baseline sits `baselineY`
	// below it, so centring the block is not the same as centring the glyphs:
	// with lineHeight 1, baselineY lands at `size`, and the visible mass of the
	// type sits roughly between 0.25 and 1.0 of that. Offsetting by a third of
	// the cap height puts the x-height band on the centreline, which is what the
	// eye actually reads as centred.
	const midY = barY + barH / 2;
	const textY = midY - size / 2 - size * 0.06;

	const half = (right - left) / 2;
	if (o.creditLabel) {
		const credit = wrapText(o.creditLabel, {
			font: o.bodyFont, fontSize: size, maxWidth: half, lineHeight: 1, maxLines: 1,
		});
		frames.push({
			kind: 'text', role: 'footer',
			x: left, y: textY,
			width: half, height: credit.height,
			fontSize: size, lines: credit.lines,
		});
	}

	// "01/32" — zero-padded to the width of the total, so the folio does not
	// change width partway through a long zine and shift the right margin.
	const pad2 = (n: number) => String(n).padStart(String(total).length, '0');
	const folioText = wrapText(`${pad2(folio)}/${pad2(total)}`, {
		font: o.bodyFont, fontSize: size, maxWidth: half,
		lineHeight: 1, maxLines: 1, align: 'right',
	});
	frames.push({
		kind: 'text', role: 'footer',
		x: left + half, y: textY,
		width: half, height: folioText.height,
		fontSize: size, lines: folioText.lines,
	});
}

/**
 * @param folio printed page number. Omit to suppress the footer — useful for
 *        one-off layout probes; computePages always supplies it.
 */
export function computePage(
	spec: PageSpec, index: number, o: LayoutOpts,
	folio?: number, folioTotal?: number,
): Page {
	if (spec.kind === 'front-cover') return computeFrontCover(spec, index, o);
	if (spec.kind === 'back-cover') return computeBackCover(spec, index, o);

	const n = SLOTS[spec.layout];
	const photos = spec.photos.slice(0, n);

	// The single exception to the unit model (Figma frame 381).
	if (o.orientation === 'portrait' && n === 1) {
		return computeSingleBelow(spec, index, o, folio, folioTotal);
	}

	const { page } = o;
	const contentX = page.margin;
	const contentY = page.margin;
	const contentW = page.width - page.margin * 2;
	const contentH = contentHeightFor(page, folio !== undefined);
	const frames: Frame[] = [];

	// Stacking axis follows the zine's orientation: portrait stacks units
	// top-to-bottom, landscape places them side by side.
	const axis: 'rows' | 'columns' = o.orientation === 'landscape' ? 'columns' : 'rows';

	// Spec fractions are all against the page's LONG edge, so a landscape and a
	// portrait page give the sidebar the same physical width.
	const longEdge = Math.max(page.width, page.height);

	// With nothing to put in it, the sidebar becomes dead space and the photos
	// sit visibly off-centre. Decided PER PAGE rather than per photo: dropping
	// it for only the untexted units on a mixed page would render those photos
	// larger than their neighbours, which reads as a mistake.
	const hasSidebarText = photos.some(
		(p) => !!p.caption?.trim() || (p.showExif && formatExifLines(p.exif, spec.exifFields ?? [], o.exifSep).length > 0),
	);
	const sidebarW = hasSidebarText
		? longEdge * (n === 1 ? UNIT_SPEC.sidebar.one : UNIT_SPEC.sidebar.many)
		: 0;
	const innerGap = hasSidebarText
		? longEdge * (n === 1 ? UNIT_SPEC.innerGap.one : n === 2 ? UNIT_SPEC.innerGap.two : UNIT_SPEC.innerGap.three)
		: 0;
	const unitGap = n <= 1 ? 0 : longEdge * (n === 2 ? UNIT_SPEC.unitGap.two : UNIT_SPEC.unitGap.three);
	const gaps = unitGap * Math.max(0, n - 1);

	const boxW = axis === 'rows' ? contentW : (contentW - gaps) / n;
	const boxH = axis === 'rows' ? (contentH - gaps) / n : contentH;

	photos.forEach((p, i) => {
		const boxX = axis === 'rows' ? contentX : contentX + i * (boxW + unitGap);
		const boxY = axis === 'rows' ? contentY + i * (boxH + unitGap) : contentY;
		emitUnit(p, spec, o, frames, boxX, boxY, boxW, boxH, sidebarW, innerGap);
	});

	if (folio !== undefined) appendFooter(frames, folio, folioTotal ?? folio, o);

	return { index, kind: 'content', layout: spec.layout, frames };
}

export function computePages(specs: PageSpec[], o: LayoutOpts): Page[] {
	// The folio counts CONTENT pages only, so a zine with a front cover numbers
	// its first interior page 1 rather than 2. Covers carry no number at all.
	const total = specs.filter((s) => (s.kind ?? 'content') === 'content').length;
	let folio = 0;
	return specs.map((s, i) => {
		const isContent = (s.kind ?? 'content') === 'content';
		if (isContent) folio++;
		return computePage(s, i, o, isContent ? folio : undefined, total);
	});
}

/**
 * Suggest an initial page break-up.
 *
 * A page is balanced when its photos SHARE an orientation (measured spread
 * 1.0x); mixing shapes on one page produces a 2.2x area spread, because a
 * portrait in a wide band can only grow to the band's height. So the default
 * groups by shape. Users re-assign freely in the editor — this is a starting
 * point, not a constraint.
 */
export function suggestPages(
	photos: PhotoInput[],
	perPage: 1 | 2 | 3,
	opts?: {
		exifFields?: ExifField[];
		/**
		 * Keep the caller's photo order instead of grouping by shape.
		 *
		 * Shape grouping produces better-balanced pages, but it REORDERS. When a
		 * user adds a whole collection they are asking for their own sequence, so
		 * that path preserves order and accepts the imbalance.
		 */
		preserveOrder?: boolean;
		/** Cap on pages produced. Defaults to MAX_PAGES. */
		limit?: number;
	},
): PageSpec[] {
	const limit = opts?.limit ?? MAX_PAGES;
	const pageOpts = { exifFields: opts?.exifFields };
	const layoutForN = (n: number): PageLayout => (n >= 3 ? 'three' : n === 2 ? 'two' : 'one');

	if (opts?.preserveOrder) {
		const out: PageSpec[] = [];
		for (let i = 0; i < photos.length && out.length < limit; i += perPage) {
			const take = photos.slice(i, i + perPage);
			out.push({
				kind: 'content',
				layout: layoutForN(take.length),
				photos: take,
				...pageOpts,
			});
		}
		return out;
	}

	const shapeOf = (p: PhotoInput) => {
		const r = p.width / p.height;
		if (r > 1.15) return 'landscape';
		if (r < 0.87) return 'portrait';
		return 'square';
	};

	const groups: Record<string, PhotoInput[]> = { landscape: [], portrait: [], square: [] };
	for (const p of photos) groups[shapeOf(p)].push(p);

	const specs: PageSpec[] = [];
	const leftovers: PhotoInput[] = [];

	for (const key of ['landscape', 'portrait', 'square'] as const) {
		const g = groups[key];
		let i = 0;
		while (i + perPage <= g.length) {
			specs.push({
				kind: 'content',
				layout: layoutForN(perPage),
				photos: g.slice(i, i + perPage),
				...pageOpts,
			});
			i += perPage;
		}
		// Remainder stays same-shape rather than being padded with a different
		// shape, which is what causes the imbalance.
		if (i < g.length) leftovers.push(...g.slice(i));
	}

	let i = 0;
	while (i < leftovers.length) {
		const take = Math.min(perPage, leftovers.length - i);
		specs.push({
			kind: 'content',
			layout: layoutForN(take),
			photos: leftovers.slice(i, i + take),
			...pageOpts,
		});
		i += take;
	}

	return specs.slice(0, limit);
}

/** Frames that escape the page box. Should always be empty; used by tests. */
export function overflows(pages: Page[], page: PageGeometry): string[] {
	const bad: string[] = [];
	for (const pg of pages) {
		for (const f of pg.frames) {
			// Frame kinds carry different box fields: a rule has no height, a mark
			// is square. Normalise before the bounds check.
			const w = f.kind === 'mark' ? f.size : f.kind === 'rule' ? f.width : f.width;
			const h = f.kind === 'mark' ? f.size : f.kind === 'rule' ? f.thickness : f.height;
			const right = f.x + w;
			const bottom = f.y + h;
			if (f.x < -0.5 || f.y < -0.5 || right > page.width + 0.5 || bottom > page.height + 0.5) {
				const label =
					f.kind === 'image' ? `image ${f.photoId}`
					: f.kind === 'rule' ? 'rule'
					: f.kind === 'mark' ? 'mark'
					: f.role;
				bad.push(
					`page ${pg.index} ${label}: (${f.x.toFixed(0)},${f.y.toFixed(0)}) ` +
					`${w.toFixed(0)}x${h.toFixed(0)}`,
				);
			}
		}
	}
	return bad;
}

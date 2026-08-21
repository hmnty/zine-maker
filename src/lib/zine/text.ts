/**
 * Zine text measurement + wrapping. THE single source of wrap truth.
 *
 * Both renderers — the DOM editor preview and the pdf-lib output — call
 * wrapText() and lay out the returned lines verbatim. Neither measures text
 * itself. That is the mechanism by which the preview cannot lie: wrap points
 * are SHARED, not matched.
 *
 * Same discipline as $lib/masonry.ts — compute frames from known metrics up
 * front, never measure the DOM.
 *
 * Measurement comes from fontkit's layout(), which applies real shaping and
 * kerning, so a line's predicted width matches what pdf-lib draws.
 */

/**
 * Minimal surface we need from a font. Implemented over fontkit server-side
 * (see metrics.server.ts); kept as an interface so the layout engine itself
 * stays environment-free and unit-testable.
 */
export interface FontMetrics {
	/** Font design units per em (2048 for Inter). */
	unitsPerEm: number;
	/** Shaped advance width of a string, in em units. Multiply by font size. */
	widthEm(s: string): number;
	/** False when the face has no glyph for a codepoint (shows as .notdef). */
	hasGlyph(codePoint: number): boolean;
}

export interface Line {
	text: string;
	/** Offset from the slot's left edge (handles center/right alignment). */
	x: number;
	/** Baseline offset from the block's top edge. */
	baselineY: number;
	/** Rendered width in template units. */
	width: number;
}

export interface WrapOpts {
	font: FontMetrics;
	fontSize: number;
	maxWidth: number;
	/** Multiple of fontSize between baselines. Default 1.35. */
	lineHeight?: number;
	align?: 'left' | 'center' | 'right';
	/** Truncate beyond this many lines, appending an ellipsis. */
	maxLines?: number;
}

export interface WrappedText {
	lines: Line[];
	/** Total block height in template units. */
	height: number;
	/** True when maxLines forced truncation. */
	truncated: boolean;
}

const ELLIPSIS = '…';

export function wrapText(raw: string, o: WrapOpts): WrappedText {
	const lineHeight = o.lineHeight ?? 1.35;
	const align = o.align ?? 'left';
	const w = (s: string) => o.font.widthEm(s) * o.fontSize;

	const paragraphs = raw.replace(/\r\n?/g, '\n').split('\n');
	const out: string[] = [];

	for (const para of paragraphs) {
		if (para.trim() === '') { out.push(''); continue; }
		// Fast path: a line that already fits keeps its ORIGINAL spacing. The
		// word-splitting below normalises runs of whitespace to single spaces,
		// which is right for prose but would destroy a whitespace separator
		// (EXIF uses one, because F5.6 has no middot). Most EXIF lines and
		// short captions land here.
		if (w(para) <= o.maxWidth) { out.push(para); continue; }
		const words = para.split(/\s+/).filter(Boolean);
		let cur = '';
		for (const word of words) {
			const probe = cur ? `${cur} ${word}` : word;
			if (w(probe) <= o.maxWidth) { cur = probe; continue; }
			if (cur) out.push(cur);
			// A single word wider than the column: hard-break it by character.
			if (w(word) > o.maxWidth) {
				let chunk = '';
				for (const ch of word) {
					if (w(chunk + ch) > o.maxWidth && chunk) { out.push(chunk); chunk = ch; }
					else chunk += ch;
				}
				cur = chunk;
			} else cur = word;
		}
		if (cur) out.push(cur);
	}

	let lines = out;
	let truncated = false;
	if (o.maxLines && lines.length > o.maxLines) {
		truncated = true;
		lines = lines.slice(0, o.maxLines);
		let last = lines[lines.length - 1] ?? '';
		while (last && w(last + ELLIPSIS) > o.maxWidth) last = last.slice(0, -1);
		lines[lines.length - 1] = last.trimEnd() + ELLIPSIS;
	}

	const laid: Line[] = lines.map((text, i) => {
		const width = w(text);
		const x = align === 'left' ? 0 : align === 'right' ? o.maxWidth - width : (o.maxWidth - width) / 2;
		// Baseline sits inside the line box. Both renderers use this same
		// formula, so "baseline n" means the same place in the DOM and the PDF.
		const baselineY = (i + 1) * o.fontSize * lineHeight - (o.fontSize * (lineHeight - 1)) / 2;
		return { text, x, baselineY, width };
	});

	return { lines: laid, height: lines.length * o.fontSize * lineHeight, truncated };
}

// ── EXIF ───────────────────────────────────────────────────────────────────

/** The film stock a photo was shot on, as stored on app.photosky.postMeta. */
export interface FilmMeta {
	stockSlug?: string;
	stockName?: string;
}

/** Mirrors app.photosky.postMeta#exifData. */
export interface Exif {
	make?: string;
	model?: string;
	lens?: string;
	focalLength?: string;
	aperture?: string;
	iso?: number;
	shutter?: string;
	/** Present in the record but never printed — see ExifField. */
	takenAt?: string;
	software?: string;
	/**
	 * Set when the photo was shot on film. Its presence REPLACES the digital
	 * settings block, matching the post detail page: a scan's EXIF describes the
	 * scanner, not the exposure, so printing "ISO 400 f/8" beside a film frame
	 * would be a plausible-looking fiction.
	 */
	film?: FilmMeta;
}

/**
 * The line a film photo prints instead of camera settings.
 *
 * "Film" alone when no stock was chosen: on a printed page "Unknown Film Stock"
 * reads as a database gap rather than a caption, and the symbol beside it
 * already says what the medium is.
 *
 * `font` is the EXIF face. F5.6 is a 72-glyph Latin subset (A-Z a-z 0-9 and
 * - . / : _), and 49 of the ~280 real stock names use something outside it:
 * "Dubblefilm Daily black&white", "Film Washi 'X'", "Свема 64". Those
 * characters would print as .notdef boxes, so anything unprintable is
 * transliterated where there is an obvious equivalent and dropped otherwise —
 * and if that leaves nothing, the line falls back to "Film" rather than a run
 * of empty squares.
 */
export function formatFilm(e: Exif | undefined, font?: FontMetrics): string {
	const film = e?.film;
	if (!film) return '';
	// Some stock names arrive HTML-escaped ("Fomapan R&#160;100", "Acros&#160;II").
	// Decode first: otherwise the & below becomes "and" and the entity's digits
	// survive as literal text, printing "Fomapan R and 160100".
	const raw = decodeEntities((film.stockName ?? film.stockSlug ?? '').trim());
	if (!raw) return 'Film';
	if (!font) return raw;

	const drawable = [...raw]
		.map((ch) => {
			if (font.hasGlyph(ch.codePointAt(0)!)) return ch;
			// Any exotic space becomes a plain one. A non-breaking space is common
			// in these names ("Acros II") and F5.6 has no glyph for it, so
			// dropping it would weld the words together as "AcrosII".
			if (/\s/.test(ch)) return ' ';
			// Words, not symbols: "black&white" should read as "black and white",
			// not "blackwhite".
			if (ch === '&') return ' and ';
			if (ch === '+') return ' Plus ';
			// Soviet stocks carry Cyrillic model codes; romanise rather than lose
			// them, or "Svema Фoto 100" prints as "Svema oto 100".
			const cyr = CYRILLIC_LATIN[ch.toUpperCase()];
			if (cyr) return ch === ch.toUpperCase() ? cyr : cyr.toLowerCase();
			// Accents lose their marks rather than the whole letter.
			const folded = ch.normalize('NFD').replace(/\p{Diacritic}/gu, '');
			if (folded !== ch && [...folded].every((c) => font.hasGlyph(c.codePointAt(0)!))) {
				return folded;
			}
			return '';
		})
		.join('')
		.replace(/\s+/g, ' ')
		// "Argenti ARF+ Reporter Film Plus" would otherwise say Plus twice.
		.replace(/\bPlus\b(?=.*\bPlus\b)/, '')
		.replace(/\s+/g, ' ')
		.trim();

	return drawable || 'Film';
}

/**
 * Numeric and named HTML entities that appear in film stock names.
 *
 * The manifest stores a few names escaped, and a zine prints text rather than
 * parsing markup, so they have to be resolved here or the raw entity reaches
 * the page. Limited to the handful that actually occur plus the standard five;
 * this is not a general-purpose HTML decoder.
 */
/**
 * Cyrillic letters that appear in the film stock list, romanised.
 *
 * The Soviet stocks (Svema, Tasma) are catalogued with Cyrillic model codes —
 * "Svema Фoto 100", "Tasma НК-2Ш". F5.6 is Latin-only, so without this the
 * letters vanish and the name degrades to "Svema oto 100" or, worse, a bare
 * "-2". Romanising keeps the code legible and searchable.
 */
const CYRILLIC_LATIN: Record<string, string> = {
	А: 'A', Б: 'B', В: 'V', Г: 'G', Д: 'D', Е: 'E', Ж: 'Zh', З: 'Z', И: 'I',
	Й: 'Y', К: 'K', Л: 'L', М: 'M', Н: 'N', О: 'O', П: 'P', Р: 'R', С: 'S',
	Т: 'T', У: 'U', Ф: 'F', Х: 'Kh', Ц: 'Ts', Ч: 'Ch', Ш: 'Sh', Щ: 'Shch',
	Ы: 'Y', Э: 'E', Ю: 'Yu', Я: 'Ya',
};

function decodeEntities(s: string): string {
	if (!s.includes('&')) return s;
	return s
		.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
		.replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&apos;/gi, "'")
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>');
}

/** Was this photo shot on film? Drives the whole film branch. */
export function isFilm(e: Exif | undefined): boolean {
	return !!e?.film;
}

/**
 * Printable EXIF fields.
 *
 * Deliberately NO date and no location. A zine is an edited object rather than
 * a capture log: the date belongs to the post, and location is a privacy
 * disclosure the author should never make by ticking a formatting checkbox.
 * Dropping the date also keeps the settings line inside the sidebar — spelled
 * out it ran to roughly twice the column width.
 */
export type ExifField =
	| 'camera' | 'lens' | 'focalLength' | 'aperture' | 'shutter' | 'iso';

export const EXIF_FIELDS: { id: ExifField; label: string }[] = [
	{ id: 'camera', label: 'Camera' },
	{ id: 'lens', label: 'Lens' },
	{ id: 'focalLength', label: 'Focal length' },
	{ id: 'aperture', label: 'Aperture' },
	{ id: 'shutter', label: 'Shutter' },
	{ id: 'iso', label: 'ISO' },
];

/** Every printable field, in display order. Derived so the two can't drift. */
export const ALL_EXIF_FIELDS: ExifField[] = EXIF_FIELDS.map((f) => f.id);

/**
 * Separator between EXIF parts, chosen from what the EXIF face can actually
 * draw. F5.6 is a 72-glyph subset (A-Z a-z 0-9 and - . / : _) with NO middot,
 * bullet, or comma, so the usual "·" would render as .notdef boxes.
 *
 * The fallback is a WIDE SPACE, not punctuation: a slash collides visually
 * with the values themselves ("f/2 / 1/250s") and a hyphen reads as a minus
 * sign between numbers. Whitespace separates cleanly and suits the mechanical,
 * engraved feel of the face.
 */
export function exifSeparator(font?: FontMetrics): string {
	if (!font || font.hasGlyph(0x00b7)) return ' · ';
	if (font.hasGlyph(0x2022)) return ' • ';
	// Five spaces, not two or three: at EXIF size a narrower gap fails to group
	// the values and "X-T4 XF 35mm" reads as one run. Verified on a rendered
	// page — this is the width at which the parts separate visually.
	return '     ';
}

/**
 * Would any of `fields` actually print for this photo?
 *
 * Not the same as "the record has an exif object". A photo imported from
 * Bluesky usually carries no camera data at all, and one that does may only
 * have fields the zine never prints (`software`, `takenAt`) — in both cases the
 * EXIF block would come out empty. The editor uses this to disable the switch
 * rather than offer a toggle that silently does nothing.
 *
 * A film photo always has something to print — the stock, or "Film" — so it
 * qualifies regardless of which digital fields are selected.
 */
export function hasPrintableExif(e: Exif | undefined, fields: ExifField[] = ALL_EXIF_FIELDS): boolean {
	if (isFilm(e)) return true;
	return formatExif(e, fields, ' ').trim().length > 0;
}

/**
 * Format an EXIF subset into the one-line caption photographers expect:
 *   "Fujifilm X-T4 · 35mm · f/2 · 1/250s · ISO 400"
 * Missing fields are skipped rather than rendered blank.
 */
export function formatExif(e: Exif | undefined, fields: ExifField[], sep = ' · '): string {
	if (!e) return '';
	const parts: string[] = [];
	for (const f of fields) {
		switch (f) {
			case 'camera': {
				// "Fujifilm" + "X-T4", but avoid "Fujifilm Fujifilm X-T4".
				const make = e.make?.trim();
				const model = e.model?.trim();
				if (model && make && !model.toLowerCase().startsWith(make.toLowerCase())) {
					parts.push(`${make} ${model}`);
				} else if (model) parts.push(model);
				else if (make) parts.push(make);
				break;
			}
			case 'lens': if (e.lens) parts.push(e.lens.trim()); break;
			case 'focalLength': if (e.focalLength) parts.push(tidyDecimals(e.focalLength)); break;
			case 'aperture': if (e.aperture) parts.push(tidyDecimals(e.aperture)); break;
			case 'shutter': if (e.shutter) parts.push(e.shutter.trim()); break;
			case 'iso': if (e.iso) parts.push(`ISO ${e.iso}`); break;
		}
	}
	return parts.join(sep);
}

/**
 * Round the float noise out of a stored EXIF value.
 *
 * Cameras report aperture and focal length as rationals, and a JS float
 * round-trip turns 6.3 into "6.300000190736682". Older uploads stored the raw
 * value, so records in the wild carry that string — and print is exactly where
 * it looks worst.
 *
 * Rewrites the NUMBER inside whatever wrapper the value already has
 * ("f/6.3", "600mm"), so it works regardless of prefix or unit. Whole numbers
 * lose the decimal entirely: "600mm", not "600.0mm".
 */
export function tidyDecimals(raw: string): string {
	return raw.trim().replace(/\d+\.\d+/g, (n) => {
		const v = Number(n);
		if (!Number.isFinite(v)) return n;
		// Round FIRST, then decide whether a decimal is needed. Testing the raw
		// value instead would keep the ".0" on float noise like
		// "24.000000953674316", which is not an integer but rounds to one.
		const r = Math.round(v * 10) / 10;
		// One decimal is the photographic convention (f/6.3, 10.5mm); a whole
		// number keeps none.
		return Number.isInteger(r) ? String(r) : r.toFixed(1);
	});
}

/**
 * EXIF grouped into the three lines a photographer reads as a block:
 *
 *   SONY A7RV
 *   SONY 24-105 F/4 G OSS
 *   24MM    1/500    ISO 640
 *
 * Body (camera) and lens each get their own line because they are proper
 * names and wrap badly mid-string; the exposure values are short and read as
 * a set, so they share the third line separated by `sep`.
 *
 * Returns only the lines that have content, so a photo with no lens data
 * yields two lines rather than a blank one. Callers wrap each line
 * independently — that is what keeps a long lens name from pushing the
 * settings onto a second line.
 */
export function formatExifLines(
	e: Exif | undefined,
	fields: ExifField[],
	sep = ' · ',
	/**
	 * Optional fitter: returns true when a string fits the target column.
	 * Supplied by the layout engine, which knows the sidebar width and the
	 * meta font. Without it the settings are emitted as one line.
	 */
	fits?: (s: string) => boolean,
	/** The EXIF face, so a stock name can be checked for drawable glyphs. */
	font?: FontMetrics,
): string[] {
	if (!e) return [];
	// Film REPLACES the settings block rather than joining it. A scanned frame's
	// EXIF describes the scanner, so printing an aperture and a shutter speed
	// beside it would state an exposure nobody recorded. The stock is the one
	// fact the photographer actually chose.
	if (isFilm(e)) {
		const line = formatFilm(e, font);
		return line ? [line] : [];
	}
	const want = new Set(fields);
	const pick = (f: ExifField) => (want.has(f) ? formatExif(e, [f], sep) : '');

	const camera = pick('camera');
	const lens = pick('lens');

	// Focal length, aperture, shutter, ISO — the order a camera's own display
	// uses. They share a line because they read as one exposure.
	//
	// The separator is NARROWER here than between the block's other parts: at
	// full width these values overflow a narrow sidebar.
	const settingsSep = sep.trim() === '' ? sep.slice(0, Math.ceil(sep.length / 2)) : sep;
	const order = (['focalLength', 'aperture', 'shutter', 'iso'] as ExifField[]).filter((f) =>
		want.has(f),
	);
	const parts = order.map((f) => formatExif(e, [f], settingsSep)).filter((s) => s.length > 0);

	const out = [camera, lens].filter((s) => s.length > 0);
	if (parts.length === 0) return out;

	const oneLine = parts.join(settingsSep);
	if (!fits || fits(oneLine)) {
		out.push(oneLine);
		return out;
	}

	// Too wide for the column. Pack greedily into whole VALUES rather than
	// letting the wrapper break mid-value — "ISO" and "400" belong together,
	// and F5.6 has no non-breaking space to join them with.
	let cur = '';
	for (const part of parts) {
		const probe = cur ? cur + settingsSep + part : part;
		if (cur && !fits(probe)) {
			out.push(cur);
			cur = part;
		} else {
			cur = probe;
		}
	}
	if (cur) out.push(cur);
	return out;
}

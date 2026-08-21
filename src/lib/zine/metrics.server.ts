/**
 * FontMetrics over fontkit. Server-only: reads font files from disk.
 *
 * fontkit's layout() applies real shaping and kerning, so a width predicted
 * here matches what pdf-lib draws with the same face. That is what lets the
 * editor preview and the PDF agree on wrap points without either measuring.
 *
 * Faces are opened once and cached for the process lifetime — they are
 * read-only and the files never change at runtime.
 */

import { openSync } from 'fontkit';
import type { FontMetrics } from './text.js';

export interface ZineFonts {
	/** Inter Regular — captions and body copy. */
	body: FontMetrics;
	/** Inter Black — cover titles. Wraps with its OWN metrics: heavier is wider. */
	black: FontMetrics;
	/** Inter SemiBold — bylines and the back-cover credit. */
	semibold: FontMetrics;
	/** F5.6 — EXIF lines. Falls back to Inter when the file is absent. */
	meta: FontMetrics;
	/** Absolute paths, for pdf-lib embedding. */
	paths: { body: string; black: string; semibold: string; meta: string };
}

function wrap(path: string): FontMetrics {
	const font: any = openSync(path);
	const unitsPerEm: number = font.unitsPerEm;
	// Memoise: the same caption is re-measured on every editor keystroke.
	const cache = new Map<string, number>();
	return {
		unitsPerEm,
		widthEm(s: string): number {
			if (s === '') return 0;
			const hit = cache.get(s);
			if (hit !== undefined) return hit;
			const v = font.layout(s).advanceWidth / unitsPerEm;
			if (cache.size < 5000) cache.set(s, v);
			return v;
		},
		hasGlyph(cp: number): boolean {
			try { return font.hasGlyphForCodePoint(cp); } catch { return false; }
		},
	};
}

let cached: ZineFonts | null = null;

/**
 * @param assetDir absolute path to the directory holding the font files.
 */
export function loadZineFonts(assetDir: string): ZineFonts {
	if (cached) return cached;

	const bodyPath = `${assetDir}/Inter-Regular.ttf`;
	const blackPath = `${assetDir}/Inter-Black.ttf`;
	const semiboldPath = `${assetDir}/Inter-SemiBold.ttf`;

	// NOTE: Inter-Bold.otf also sits in this directory (the OG card renderer uses
	// it) but is deliberately NOT used here. It is CFF/PostScript-flavoured
	// ('OTTO'), and pdf-lib mis-renders that both ways. Black and SemiBold are
	// TrueType statics, which render correctly PROVIDED they are embedded whole —
	// pdf-lib's subsetter drops glyphs from them too (see render.server.ts).
	const body = wrap(bodyPath);
	// Fall back to Regular if a weight is missing, so a partial asset dir
	// degrades to wrong weight rather than a crash.
	let black = body;
	let semibold = body;
	try { black = wrap(blackPath); } catch { /* keep regular */ }
	try { semibold = wrap(semiboldPath); } catch { /* keep regular */ }

	// F5.6 (EXIF face) is a 72-glyph Latin subset: A-Z a-z 0-9 and - . / : _
	// Notably NO middot, bullet, or comma — exifSeparator() degrades for that.
	// Fall back to Inter if the file is missing so the editor still runs.
	let meta: FontMetrics = body;
	let resolvedMeta = bodyPath;
	for (const name of ['F5.6-Regular.otf', 'F5.6-Regular.ttf', 'F5.6.otf', 'F5.6.ttf']) {
		try {
			meta = wrap(`${assetDir}/${name}`);
			resolvedMeta = `${assetDir}/${name}`;
			break;
		} catch { /* try the next filename */ }
	}

	cached = {
		body, black, semibold, meta,
		paths: { body: bodyPath, black: blackPath, semibold: semiboldPath, meta: resolvedMeta },
	};
	return cached;
}

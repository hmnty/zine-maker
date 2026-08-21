/**
 * Print quality: what the author chooses, and what it will cost them.
 *
 * A zine is a PRINTABLE OBJECT, not a post. The output is a PDF the author
 * downloads and takes to a printer, so resolution is theirs to pick — the
 * renderer's job is to honour it and to say what it costs BEFORE they wait.
 *
 * This module is deliberately free of both `sharp` and the DOM so the editor and
 * the renderer share one definition of what "Print" means. Two tables would
 * drift, and the drift would show up as a dialog promising 16 MB for a file that
 * came back at 30.
 */

import { PAGE_DPI, type Page } from './layout.js';

export type QualityId = 'draft' | 'standard' | 'print' | 'compressed';

export interface QualityPreset {
	id: QualityId;
	label: string;
	dpi: number;
	/** JPEG quality for photo encodes at this rung. */
	jpegQuality: number;
	/** What this setting is FOR, in the author's terms. */
	blurb: string;
}

/**
 * The offered rungs.
 *
 * Capped at 300 — the print standard, and the point past which a home printer
 * cannot resolve the difference anyway. Beyond it the file grows with dpi² while
 * the visible gain goes to zero, and a 32-page zine at 400 DPI would hold the
 * single sharp lane for ~25s to produce ~28 MB nobody can see the benefit of.
 *
 * 150 is a genuine draft rung: it prints legibly for a proof copy and renders in
 * a third of the time, which matters when you are iterating on a layout.
 */
export const QUALITY_PRESETS: readonly QualityPreset[] = [
	{
		id: 'draft',
		label: 'Draft',
		dpi: 150,
		jpegQuality: 82,
		blurb: 'Fast proof copy. Fine on screen, soft in print.',
	},
	{
		id: 'standard',
		label: 'Standard',
		dpi: 250,
		jpegQuality: 88,
		blurb: 'Good on any home or office printer.',
	},
	{
		id: 'print',
		label: 'Print',
		dpi: 300,
		jpegQuality: 92,
		blurb: 'Full photo quality for a print shop.',
	},
] as const;

export const DEFAULT_QUALITY: QualityId = 'standard';

export function presetFor(id: string | undefined | null): QualityPreset {
	return (
		QUALITY_PRESETS.find((p) => p.id === id) ??
		QUALITY_PRESETS.find((p) => p.id === DEFAULT_QUALITY)!
	);
}

/**
 * Quality for a zine PUBLISHED to a PDS, as opposed to downloaded.
 *
 * A PDS blob upload has a size ceiling (5 MB is the common default). This
 * rung targets comfortably under that for a full-length zine — the PDS is
 * still the final authority on its own limit, so publishZine() also handles
 * an outright rejection, but this preset is chosen so that's the exception
 * rather than the rule.
 */
export const COMPRESSED_PRESET: QualityPreset = {
	id: 'compressed',
	label: 'Compressed',
	dpi: 110,
	jpegQuality: 62,
	blurb: 'Sized to fit a PDS upload. Good for screens, soft in print.',
};

/** Lowest and highest DPI the renderer will accept, for server-side clamping. */
export const MIN_DPI = Math.min(COMPRESSED_PRESET.dpi, ...QUALITY_PRESETS.map((p) => p.dpi));
export const MAX_DPI = Math.max(...QUALITY_PRESETS.map((p) => p.dpi));

/**
 * DPI -> the JPEG quality that rung is meant to carry.
 *
 * Lets the renderer pair encode quality to resolution when a caller sends only a
 * DPI, so "Draft" is cheap in both dimensions rather than a low-resolution file
 * encoded at print quality.
 */
export const QUALITY_BY_DPI: ReadonlyMap<number, number> = new Map(
	QUALITY_PRESETS.map((p) => [p.dpi, p.jpegQuality]),
);

/**
 * Bytes per rendered megapixel, by JPEG quality.
 *
 * MEASURED, not guessed. `scripts/zine-sample-pdf.ts` with ZINE_CALIBRATE=1
 * prints this figure for a real render; the anchors below come from that script
 * at each preset, using its deliberately grainy synthetic photographs:
 *
 *   q82 -> 151 KB/MP      q88 -> 120 KB/MP      q92 -> 167 KB/MP
 *
 * Those are an UPPER BOUND on real work. Film grain and sensor noise are the
 * hardest thing for JPEG to compress, and the test images are nothing but; the
 * same encoder on actual photographs from the repo measures 23–70 KB/MP. An
 * estimate that lands under is a good surprise and one that lands over reads as
 * broken, so the conservative end is the correct end to sit on.
 *
 * Interpolated rather than tabulated per preset so a rung added between the
 * named ones still gets a sane number. Re-run the calibration if the encoder
 * settings in render.server.ts change.
 */
function bytesPerMegapixel(jpegQuality: number): number {
	// Linear between the outer anchors. The measured q88 figure sits slightly
	// BELOW this line rather than on it, which is the harmless direction: the
	// middle rung is quoted a little high rather than a little low.
	const lo = { q: 82, bpm: 151 * 1024 };
	const hi = { q: 92, bpm: 167 * 1024 };
	const t = (jpegQuality - lo.q) / (hi.q - lo.q);
	return lo.bpm + (hi.bpm - lo.bpm) * Math.max(0, Math.min(1, t));
}

/** Font subset + PDF structure. Measured at 11–35 KB; 40 KB is a safe reserve. */
export const CHROME_BYTES = 40 * 1024;

/**
 * Total rendered megapixels across every image frame at a given DPI.
 *
 * This is the quantity BOTH cost models hinge on: file size is bytes per
 * megapixel times this, and encode time is roughly proportional to it. Frames
 * are measured in template units at PAGE_DPI, so converting to output pixels is
 * a straight ratio.
 *
 * Scales with dpi², which is the whole reason the picker is worth showing:
 * 150 → 300 is not twice the file, it is four times.
 */
export function renderedMegapixels(pages: Page[], dpi: number): number {
	let mp = 0;
	for (const pg of pages) {
		for (const f of pg.frames) {
			if (f.kind !== 'image') continue;
			const w = (f.width / PAGE_DPI) * dpi;
			const h = (f.height / PAGE_DPI) * dpi;
			mp += (w * h) / 1e6;
		}
	}
	return mp;
}

export interface CostEstimate {
	/** Predicted file size in bytes. Approximate by construction. */
	bytes: number;
	/** Predicted wall-clock seconds, queue included when known. */
	seconds: number;
}

/**
 * Fixed cost of any render, in seconds, regardless of size or resolution.
 *
 * Font loading, PDF assembly, and the source decode that happens once per photo
 * whatever it is scaled to. Measured at ~1.1s across the three presets; without
 * it the model predicts Draft at 0.36x Standard when it actually runs at 0.80x,
 * and quotes long documents at low quality as near-instant.
 */
const FIXED_RENDER_SECONDS = 1.1;

/** Seeded per-page rate at the 250 DPI reference, for the variable half. */
const SEED_SECONDS_PER_PAGE = 0.125;

/**
 * What this zine will cost at this quality.
 *
 * Time is modelled as FIXED + PER-PAGE work, with only the second half scaling
 * by dpi². Both terms were fitted against real renders (see
 * scripts/zine-sample-pdf.ts); a single per-page term cannot fit the three
 * presets at once, because a good part of a render does not care about
 * resolution at all.
 *
 * `secondsPerPageAt250` comes from the render service's rolling measurement of
 * real jobs, which is the term that adapts to the box and to how busy it is.
 * Absent — as it is when rendering happens in-process — the seeded rate keeps
 * the dialog honest enough to be worth showing.
 */
export function estimateCost(
	pages: Page[],
	preset: QualityPreset,
	secondsPerPageAt250 = SEED_SECONDS_PER_PAGE,
	queueSeconds = 0,
): CostEstimate {
	const mp = renderedMegapixels(pages, preset.dpi);
	const bytes = mp * bytesPerMegapixel(preset.jpegQuality) + CHROME_BYTES;

	// Pixel work scales with dpi²; the measured rate is anchored at 250.
	const dpiFactor = (preset.dpi / 250) ** 2;
	const seconds =
		queueSeconds +
		FIXED_RENDER_SECONDS +
		pages.length * secondsPerPageAt250 * dpiFactor;

	return { bytes, seconds };
}

/** "16.4 MB" / "820 KB" — sized for a sentence, not a table. */
export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	const kb = bytes / 1024;
	if (kb < 1024) return `${Math.round(kb)} KB`;
	const mb = kb / 1024;
	return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/**
 * "about 14 seconds" / "under a minute".
 *
 * Rounded UP and padded: an estimate that lands early is a good surprise, and
 * one that lands late reads as broken. Mirrors the padding the editor's progress
 * copy already applies, so the dialog and the wait cannot contradict each other.
 */
export function formatDuration(seconds: number): string {
	const padded = seconds * 1.3 + 2;
	if (padded < 10) return 'a few seconds';
	if (padded < 60) return `about ${Math.ceil(padded / 5) * 5} seconds`;
	const mins = Math.ceil(padded / 60);
	return mins === 1 ? 'about a minute' : `about ${mins} minutes`;
}

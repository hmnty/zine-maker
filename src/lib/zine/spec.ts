/**
 * ZinePageSpec[] (wire shape) -> PageSpec[] (layout-engine shape).
 *
 * Shared by /api/zine/layout and /api/zine/generate. Both MUST build specs
 * identically: the first drives the editor preview, the second drives the PDF,
 * and any difference between them is drift of exactly the kind the single
 * layout engine exists to prevent. Previously this was copy-pasted in both
 * endpoints and had already diverged.
 */

import { SLOTS, type PageSpec, type PhotoInput, type PageKind } from './layout.js';
import { ALL_EXIF_FIELDS, type ExifField } from './text.js';
import type { ZinePageSpec } from './types.js';

export function normalisePageKind(kind: unknown): PageKind {
	return kind === 'front-cover' || kind === 'back-cover' ? kind : 'content';
}

/**
 * @param lookup resolves a photo id to its dimensions/EXIF, or undefined when
 *        the client references a photo the server can't supply. Missing photos
 *        are DROPPED rather than failing the page, so one unavailable blob
 *        can't break the whole document.
 */
export function toPageSpecs(
	pages: ZinePageSpec[],
	lookup: (id: string) => PhotoInput | undefined,
	/** Document-wide EXIF field set. Defaults to all printable fields. */
	exifFields: ExifField[] = ALL_EXIF_FIELDS,
): PageSpec[] {
	return pages.map((p) => {
		const kind = normalisePageKind(p.kind);
		// Covers hold exactly one photo whatever the layout field says.
		const layout = kind === 'content' && p.layout in SLOTS ? p.layout : 'one';
		const slots = kind === 'content' ? SLOTS[layout] : 1;

		// Captions and the EXIF switch are keyed by SLOT INDEX, so they are read
		// against the id's original position — not its position after missing
		// photos are dropped.
		const photos: PhotoInput[] = [];
		(p.photoIds ?? []).slice(0, slots).forEach((id, slot) => {
			const base = lookup(id);
			if (!base) return;
			const caption = p.captions?.[slot]?.trim();
			photos.push({
				...base,
				...(caption ? { caption } : {}),
				showExif: !!p.showExif?.[slot],
			});
		});

		return {
			kind,
			layout,
			photos,
			exifFields,
			cover: p.cover,
		};
	});
}

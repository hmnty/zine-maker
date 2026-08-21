/**
 * The signed-in author's own photos, read straight from their PDS.
 *
 * No AppView, no indexer: `com.atproto.repo.listRecords` on the user's own
 * `app.bsky.feed.post` collection is a plain, unauthenticated PDS read, so
 * this has no dependency on Bluesky's (or anyone else's) centralized
 * indexing service. The cost is that the PDS can't filter for "posts with
 * images" server-side — every post record has to be fetched and inspected —
 * so this pages through raw records and keeps going until it has gathered
 * enough image posts to fill a page for the picker, or runs out of records.
 */

import type { ZinePhoto } from './types.js';

/** Photo dimensions we fall back to when a blob carries no aspectRatio. */
const FALLBACK_W = 2000;
const FALLBACK_H = 1500;

/** Records fetched from the PDS per underlying page. */
const FETCH_PAGE_SIZE = 50;
/** Underlying pages walked in one call before giving up and returning what we have. */
const MAX_FETCH_PAGES = 6;

function imagesFromEmbed(embed: any): any[] {
	if (!embed) return [];
	if (Array.isArray(embed.images)) return embed.images;
	// recordWithMedia — a quote-post with attached images.
	if (embed.media && Array.isArray(embed.media.images)) return embed.media.images;
	return [];
}

function blobRef(img: any): string | null {
	const b = img?.image ?? null;
	if (!b) return null;
	return b.ref?.$link ?? b.ref?.toString?.() ?? b.cid ?? null;
}

/** CDN URL for a blob, falling back to the author's own PDS if the CDN 404s. */
function cdnUrl(did: string, cid: string, size: 'feed_thumbnail' | 'feed_fullsize'): string {
	return `https://cdn.bsky.app/img/${size}/plain/${did}/${cid}@jpeg`;
}

function photosFromRecord(did: string, uri: string, record: any): ZinePhoto[] {
	const images = imagesFromEmbed(record?.embed);
	if (images.length === 0) return [];
	const out: ZinePhoto[] = [];
	images.forEach((img, idx) => {
		const cid = blobRef(img);
		if (!cid) return;
		const ar = img.aspectRatio;
		const width = Number(ar?.width) > 0 ? Number(ar.width) : FALLBACK_W;
		const height = Number(ar?.height) > 0 ? Number(ar.height) : FALLBACK_H;
		out.push({
			// Index-suffixed so multi-image posts stay distinct on a page.
			id: `${uri}#${idx}`,
			width,
			height,
			thumb: cdnUrl(did, cid, 'feed_thumbnail'),
			full: cdnUrl(did, cid, 'feed_fullsize'),
			postUri: uri,
			did,
			cid,
		});
	});
	return out;
}

export interface PhotosPage {
	photos: ZinePhoto[];
	/** Pass back as `cursor` to continue. Null when there is nothing more. */
	cursor: string | null;
}

/**
 * One page of the author's photos, newest first.
 *
 * @param pdsUrl the author's own PDS service endpoint (from resolvePdsEndpoint).
 */
export async function fetchOwnPhotos(
	did: string,
	pdsUrl: string,
	opts: { cursor?: string; limit?: number; fetchFn?: typeof fetch } = {},
): Promise<PhotosPage> {
	const fetchFn = opts.fetchFn ?? fetch;
	const wanted = opts.limit ?? 30;
	const photos: ZinePhoto[] = [];
	let cursor = opts.cursor;

	for (let page = 0; page < MAX_FETCH_PAGES && photos.length < wanted; page++) {
		const params = new URLSearchParams({
			repo: did,
			collection: 'app.bsky.feed.post',
			limit: String(FETCH_PAGE_SIZE),
			reverse: 'true', // newest first — TID rkeys sort chronologically
		});
		if (cursor) params.set('cursor', cursor);

		const res = await fetchFn(
			`${pdsUrl}/xrpc/com.atproto.repo.listRecords?${params}`,
			{ signal: AbortSignal.timeout(10_000) },
		).catch(() => null);
		if (!res?.ok) break;

		const data = await res.json().catch(() => null);
		const records: any[] = data?.records ?? [];
		cursor = typeof data?.cursor === 'string' ? data.cursor : undefined;

		for (const r of records) {
			if (!r?.uri || !r?.value) continue;
			photos.push(...photosFromRecord(did, r.uri, r.value));
		}

		if (!cursor) break; // reached the end of the repo
	}

	return { photos: photos.slice(0, wanted), cursor: cursor ?? null };
}

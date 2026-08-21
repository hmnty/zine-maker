import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { resolvePdsEndpoint } from '$lib/pds.js';
import { fetchOwnPhotos } from '$lib/zine/photos.js';
import { ZINE_NSID } from '$lib/zine/publish.js';
import { MAX_PAGES } from '$lib/zine/layout.js';
import type { ZineDoc, ZinePhoto } from '$lib/zine/types.js';

export const load: PageServerLoad = async ({ locals, url, fetch }) => {
	const session = locals.session;
	if (!session?.did) throw redirect(302, `/login?redirect=${encodeURIComponent(url.pathname + url.search)}`);

	const pds = await resolvePdsEndpoint(session.did, fetch);
	const [photosPage, existing] = await Promise.all([
		pds ? fetchOwnPhotos(session.did, pds, { limit: 30, fetchFn: fetch }) : { photos: [], cursor: null },
		loadExisting(session.did, pds, url.searchParams.get('rkey'), fetch),
	]);

	return {
		photos: photosPage.photos,
		photosCursor: photosPage.cursor,
		maxPages: MAX_PAGES,
		viewerDid: session.did,
		viewerHandle: session.handle,
		// Seeds the cover byline — a printed cover wants a name, not @handle.
		viewerName: session.displayName || null,
		profilePhoto: profilePhotoFrom(session.did, session.avatar),
		existing,
	};
};

/**
 * The session avatar as a pickable ZinePhoto, or null when there is none.
 *
 * The stored avatar is a CDN or PDS blob URL whose last path segment is the
 * blob CID; the renderer fetches by did+cid rather than trusting a client
 * URL, so anything that doesn't parse to a plausible CID is dropped rather
 * than guessed at.
 */
function profilePhotoFrom(did: string, avatar?: string): ZinePhoto | null {
	if (!avatar) return null;
	const cid = avatar.split('?')[0].split('/').filter(Boolean).at(-1);
	if (!cid || cid.length < 20) return null;
	return {
		id: `profile:${cid}`,
		width: 1000,
		height: 1000,
		thumb: `https://cdn.bsky.app/img/avatar/plain/${did}/${cid}@jpeg`,
		full: `https://cdn.bsky.app/img/avatar/plain/${did}/${cid}@jpeg`,
		postUri: '',
		did,
		cid,
	};
}

async function loadExisting(
	did: string,
	pds: string | null,
	rkey: string | null,
	fetchFn: typeof fetch,
): Promise<{ rkey: string; doc: ZineDoc } | null> {
	if (!rkey || !pds) return null;
	const res = await fetchFn(
		`${pds}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(did)}&collection=${ZINE_NSID}&rkey=${encodeURIComponent(rkey)}`,
		{ signal: AbortSignal.timeout(8_000) },
	).catch(() => null);
	if (!res?.ok) return null;
	const data = await res.json().catch(() => null);
	const raw = data?.value?.doc;
	if (typeof raw !== 'string') return null;
	try {
		const doc = JSON.parse(raw) as ZineDoc;
		if (!doc || !Array.isArray(doc.pages)) return null;
		return { rkey, doc };
	} catch {
		return null;
	}
}

import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { resolvePdsEndpoint } from '$lib/pds.js';
import { fetchOwnPhotos } from '$lib/zine/photos.js';
import { ZINE_NSID } from '$lib/zine/publish.js';
import type { ZineDoc } from '$lib/zine/types.js';

export const load: PageServerLoad = async ({ locals, url, fetch }) => {
	const session = locals.session;
	if (!session?.did) throw redirect(302, '/login');

	const pds = await resolvePdsEndpoint(session.did, fetch);
	const [photosPage, existing] = await Promise.all([
		pds ? fetchOwnPhotos(session.did, pds, { limit: 30, fetchFn: fetch }) : { photos: [], cursor: null },
		loadExisting(session.did, pds, url.searchParams.get('rkey'), fetch),
	]);

	return {
		photos: photosPage.photos,
		photosCursor: photosPage.cursor,
		viewerName: session.displayName || session.handle,
		existing,
	};
};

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
		return { rkey, doc: JSON.parse(raw) as ZineDoc };
	} catch {
		return null;
	}
}

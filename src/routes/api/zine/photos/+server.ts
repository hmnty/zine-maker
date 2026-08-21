/**
 * The signed-in author's own photos, for the editor's picker.
 *
 * Reads straight from their PDS (see $lib/zine/photos.ts) — no AppView. This
 * needs a session only to know WHOSE repo to read; the read itself is public
 * and needs no auth.
 */
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { resolvePdsEndpoint } from '$lib/pds.js';
import { fetchOwnPhotos } from '$lib/zine/photos.js';

export const GET: RequestHandler = async ({ url, locals, fetch }) => {
	const session = locals.session;
	if (!session?.did) throw error(401, 'Sign in to load photos.');

	const cursor = url.searchParams.get('cursor') ?? undefined;

	const pds = await resolvePdsEndpoint(session.did, fetch);
	if (!pds) throw error(502, 'Could not resolve your PDS.');

	const page = await fetchOwnPhotos(session.did, pds, { cursor, limit: 30, fetchFn: fetch });
	return json(page);
};

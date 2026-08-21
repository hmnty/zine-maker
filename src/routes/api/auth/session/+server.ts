import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { sign, SESSION_COOKIE, COOKIE_MAX_AGE } from '$lib/session.js';
import type { AuthSession } from '$lib/types.js';

/**
 * Sets the signed session cookie after a successful client-side OAuth flow.
 * The cookie carries only identity (did/handle/display info) — never a
 * token; the OAuth session itself lives in the browser's IndexedDB and this
 * server never sees it.
 */
export const POST: RequestHandler = async ({ request, cookies, url }) => {
	const body = await request.json().catch(() => null);
	const did = typeof body?.did === 'string' ? body.did : '';
	const handle = typeof body?.handle === 'string' ? body.handle : '';
	if (!did.startsWith('did:') || !handle) throw error(400, 'Missing did / handle');

	const session: AuthSession = {
		did,
		handle,
		displayName: typeof body?.displayName === 'string' ? body.displayName : undefined,
		avatar: typeof body?.avatar === 'string' ? body.avatar : undefined,
	};

	cookies.set(SESSION_COOKIE, sign(JSON.stringify(session)), {
		path: '/',
		httpOnly: true,
		secure: url.protocol === 'https:',
		sameSite: 'lax',
		maxAge: COOKIE_MAX_AGE,
	});

	return json({ ok: true });
};

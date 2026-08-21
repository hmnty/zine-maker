import type { Handle } from '@sveltejs/kit';
import type { AuthSession } from '$lib/types.js';
import { unsign, SESSION_COOKIE } from '$lib/session.js';

export const handle: Handle = async ({ event, resolve }) => {
	event.locals.session = null;

	const raw = event.cookies.get(SESSION_COOKIE);
	if (raw) {
		const payload = unsign(raw);
		if (payload) {
			try {
				const parsed = JSON.parse(payload) as Partial<AuthSession>;
				if (parsed.did && parsed.handle) event.locals.session = parsed as AuthSession;
			} catch {
				event.cookies.delete(SESSION_COOKIE, { path: '/' });
			}
		} else {
			event.cookies.delete(SESSION_COOKIE, { path: '/' });
		}
	}

	const response = await resolve(event);
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	return response;
};

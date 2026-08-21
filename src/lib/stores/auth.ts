import { writable, derived } from 'svelte/store';
import type { AuthSession } from '$lib/types.js';

// Populated from +layout.server.ts data and kept in sync after client-side OAuth.
export const authSession = writable<AuthSession | null>(null);

export const isAuthenticated = derived(authSession, ($s) => $s !== null);
export const currentDid = derived(authSession, ($s) => $s?.did ?? null);

/** localStorage key for the last signed-in handle, so /login can pre-fill it. */
export const LAST_HANDLE_KEY = 'zine_last_handle';

export function setSession(session: AuthSession) {
	authSession.set(session);
	if (typeof localStorage !== 'undefined' && session.handle) {
		try { localStorage.setItem(LAST_HANDLE_KEY, session.handle); } catch { /* ignore */ }
	}
}

export function clearSession() {
	authSession.set(null);
}

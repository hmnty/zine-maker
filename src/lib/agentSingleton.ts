/**
 * A thin wrapper around the ATProto OAuth session, scoped to what the zine
 * editor actually does: upload a blob, read/write/delete one record
 * collection. No feed reads, no social graph, no profile editing — those
 * belong to a full Bluesky client, not this tool.
 */
import { browser } from '$app/environment';
import { get } from 'svelte/store';
import { clearSession, authSession } from '$lib/stores/auth.js';

export interface AppAgent {
	readonly raw: any;
	uploadBlob(data: Uint8Array, opts: { encoding: string }): Promise<{ data: { blob: any } }>;
	putRecord(params: { repo: string; collection: string; rkey: string; validate?: boolean; record: any }): Promise<{ uri: string; cid: string }>;
	deleteRecord(params: { repo: string; collection: string; rkey: string }): Promise<void>;
}

class OAuthAppAgent implements AppAgent {
	raw: any;
	private did: string;

	constructor(agent: any, did: string) {
		this.raw = agent;
		this.did = did;
	}

	/**
	 * Wraps any agent call. On an auth error (usually a just-expired access
	 * token) this makes ONE attempt to force-refresh the OAuth session and
	 * retry before giving up. Only if the refresh itself fails (dead/revoked
	 * refresh token) do we sign out.
	 */
	private async call<T>(fn: () => Promise<T>): Promise<T> {
		try {
			return await fn();
		} catch (err) {
			if (!isAtprotoAuthError(err)) throw err;
			try {
				const { forceRefreshSession, getAgent } = await import('$lib/atproto.js');
				const session = await forceRefreshSession(this.did);
				if (session) {
					this.raw = await getAgent(session);
					clearSharedAgent(this.did);
					return await fn();
				}
			} catch {
				// Refresh failed too — fall through to sign-out below.
			}
			clearSharedAgent(this.did);
			autoSignOut({ reason: 'expired' });
			throw err;
		}
	}

	async uploadBlob(data: Uint8Array, opts: { encoding: string }) {
		return this.call<{ data: { blob: any } }>(() => this.raw.uploadBlob(data, opts));
	}

	async putRecord(params: { repo: string; collection: string; rkey: string; validate?: boolean; record: any }) {
		const res = await this.call<any>(() => this.raw.api.com.atproto.repo.putRecord(params));
		return { uri: res.data?.uri ?? res.uri, cid: res.data?.cid ?? res.cid };
	}

	async deleteRecord(params: { repo: string; collection: string; rkey: string }) {
		await this.call(() => this.raw.api.com.atproto.repo.deleteRecord(params));
	}
}

const _agents = new Map<string, Promise<AppAgent | null>>();

/** Returns a unified AppAgent for the current user, restoring the OAuth session from IndexedDB. */
export async function getSharedAgent(did: string): Promise<AppAgent | null> {
	if (!browser || !did) return null;

	if (!_agents.has(did)) {
		_agents.set(did, (async () => {
			try {
				const { restoreSession, getAgent } = await import('$lib/atproto.js');
				const session = await restoreSession(did);
				if (!session) { _agents.delete(did); autoSignOut({ reason: 'expired' }); return null; }
				const rawAgent = await getAgent(session);
				return new OAuthAppAgent(rawAgent, did);
			} catch {
				_agents.delete(did);
				autoSignOut({ reason: 'expired' });
				return null;
			}
		})());
	}
	return _agents.get(did)!;
}

export function clearSharedAgent(did?: string) {
	if (did) _agents.delete(did);
	else _agents.clear();
}

/** True if an ATProto API error is an auth/token error (400/401/403 / expired). */
export function isAtprotoAuthError(err: unknown): boolean {
	if (!err) return false;
	const status = (err as any)?.status
		?? (err as any)?.statusCode
		?? (err as any)?.cause?.status
		?? (err as any)?.cause?.statusCode
		?? (err as any)?.response?.status;
	if (status === 401) return true;
	// 403 on a repo write is almost always a dead/insufficient OAuth grant.
	if (status === 403) return true;
	if (status === 400) {
		const msg = String((err as any)?.message ?? '').toLowerCase();
		if (msg.includes('token') || msg.includes('auth') || msg.includes('session')) return true;
	}
	const msg = String((err as any)?.message ?? '').toLowerCase();
	return msg.includes('expired') || msg.includes('unauthorized') || msg.includes('invalid token');
}

let _signingOut = false;

export const SIGNOUT_REASON_KEY = 'zine_signout_reason';

export async function autoSignOut(opts?: { reason?: 'expired' }) {
	if (_signingOut) return;
	if (browser && sessionStorage.getItem('just_authed')) {
		sessionStorage.removeItem('just_authed');
		if (opts?.reason === 'expired') return;
	}
	_signingOut = true;
	try {
		const did = browser ? get(authSession)?.did : null;

		clearSharedAgent();
		if (browser && opts?.reason) {
			try { sessionStorage.setItem(SIGNOUT_REASON_KEY, opts.reason); } catch { /* ignore */ }
		}
		clearSession();

		await fetch('/auth/signout', { method: 'POST', keepalive: true }).catch(() => {});

		if (browser) window.dispatchEvent(new CustomEvent('zine:session-expired', { detail: { reason: opts?.reason ?? null } }));

		if (browser && did) {
			void Promise.race([
				import('$lib/atproto.js').then(({ signOut }) => signOut(did)).catch(() => {}),
				new Promise<void>((resolve) => setTimeout(resolve, 3_000)),
			]);
		}
	} finally {
		_signingOut = false;
	}
}

/**
 * Proactively checks whether the OAuth session is still valid — call before
 * any high-stakes action (rendering, publishing) so an expired session
 * surfaces before the author does the work.
 */
const HEALTH_TTL_MS = 60_000;
let _healthLastDid: string | null = null;
let _healthLastAt = 0;
let _healthInflight: Promise<boolean> | null = null;

export async function checkSessionHealth(did: string, opts?: { force?: boolean }): Promise<boolean> {
	if (!browser || !did) return false;
	const now = Date.now();
	if (!opts?.force && _healthLastDid === did && now - _healthLastAt < HEALTH_TTL_MS) return true;
	if (_healthInflight) return _healthInflight;

	_healthInflight = (async () => {
		clearSharedAgent(did);
		try {
			const { restoreSessionAuto } = await import('$lib/atproto.js');
			const session = await restoreSessionAuto(did);
			if (!session) {
				autoSignOut({ reason: 'expired' });
				return false;
			}
			await getSharedAgent(did);
			_healthLastDid = did;
			_healthLastAt = Date.now();
			return true;
		} catch (err) {
			if (isAtprotoAuthError(err)) {
				clearSharedAgent(did);
				autoSignOut({ reason: 'expired' });
				return false;
			}
			return true;
		} finally {
			_healthInflight = null;
		}
	})();
	return _healthInflight;
}

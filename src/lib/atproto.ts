/**
 * ATProto OAuth client — browser-only.
 *
 * Uses @atproto/oauth-client-browser, which manages PKCE, DPoP, session
 * persistence in IndexedDB, and token refresh.
 */

import { browser } from '$app/environment';
import { PUBLIC_APP_URL, PUBLIC_APP_NAME, PUBLIC_ZINE_NSID } from '$env/static/public';
import type { OAuthSession } from '@atproto/oauth-client-browser';
import { resolvePdsEndpoint, resolveHandleFromDidDoc } from '$lib/pds.js';

/**
 * Granular scopes: exactly what this app touches. `atproto` is the base
 * identity grant; the rest are the one record collection this app writes
 * (drafts + published zines) and the one blob type it uploads (the
 * compressed, published PDF).
 *
 * Bump CLIENT_METADATA_VERSION whenever this list changes — it is appended
 * to the client_id as ?v=N, which forces the auth server to treat this as a
 * new client and re-fetch metadata instead of serving a cached scope list.
 */
export const OAUTH_SCOPE = [
	'atproto',
	`repo:${PUBLIC_ZINE_NSID}`,
	'blob:application/pdf',
].join(' ');

const CLIENT_METADATA_VERSION = 1;

export function getClientMetadata() {
	const appUrl = PUBLIC_APP_URL;
	const clientId = `${appUrl}/client-metadata.json?v=${CLIENT_METADATA_VERSION}`;
	return {
		client_id: clientId,
		client_name: PUBLIC_APP_NAME,
		client_uri: appUrl,
		redirect_uris: [`${appUrl}/auth/callback`] as [string, ...string[]],
		scope: OAUTH_SCOPE,
		grant_types: ['authorization_code', 'refresh_token'] as ['authorization_code', 'refresh_token'],
		response_types: ['code'] as ['code'],
		application_type: 'web' as const,
		token_endpoint_auth_method: 'none' as const,
		dpop_bound_access_tokens: true as const,
	};
}

function isLocalhost(): boolean {
	return PUBLIC_APP_URL.startsWith('http://localhost') || PUBLIC_APP_URL.startsWith('http://127.');
}

let _clientPromise: Promise<import('@atproto/oauth-client-browser').BrowserOAuthClient> | null = null;
let _inCallback = false;

async function buildClient() {
	const { BrowserOAuthClient } = await import('@atproto/oauth-client-browser');

	const onDelete = async (_sub: string, cause: unknown) => {
		if (_inCallback) return;
		const name = (cause as any)?.constructor?.name ?? '';
		if (name !== 'TokenRefreshError' && name !== 'TokenInvalidError' && name !== 'TokenRevokedError') return;
		try {
			const { autoSignOut } = await import('$lib/agentSingleton.js');
			autoSignOut();
		} catch { /* best-effort */ }
	};

	if (isLocalhost()) {
		/**
		 * ATProto loopback client_id format (RFC 8252 §7.3):
		 *   http://localhost?redirect_uri=<loopback-uri-with-port>
		 * BrowserOAuthClient.load() parses this and derives correct metadata
		 * (application_type: 'native', scope: 'atproto', etc.) automatically.
		 */
		const port = window.location.port;
		const callbackUri = `http://127.0.0.1:${port}/auth/callback`;
		const clientId = `http://localhost?redirect_uri=${encodeURIComponent(callbackUri)}&scope=${encodeURIComponent(OAUTH_SCOPE)}`;
		return BrowserOAuthClient.load({ clientId, handleResolver: 'https://bsky.social', onDelete });
	}

	return new BrowserOAuthClient({
		clientMetadata: getClientMetadata(),
		handleResolver: 'https://bsky.social',
		onDelete,
	});
}

export function getOAuthClient() {
	if (!browser) throw new Error('ATProto OAuth client is browser-only');
	if (!_clientPromise) _clientPromise = buildClient();
	return _clientPromise;
}

export function invalidateOAuthClient(): void {
	_clientPromise = null;
	import('$lib/agentSingleton.js').then(({ clearSharedAgent }) => clearSharedAgent()).catch(() => {});
}

export async function signInWithBluesky(handle: string): Promise<void> {
	const client = await getOAuthClient();
	// signIn redirects the page; the promise only rejects on error.
	await client.signIn(handle.trim().replace(/^@/, ''), { signal: AbortSignal.timeout(30_000) });
}

/**
 * Completes the OAuth flow from the current page URL. Call on /auth/callback
 * after the PDS redirects back. Uses initCallback() (not callback()) because
 * BrowserOAuthClient defaults to responseMode:'fragment' — the PDS returns
 * params in the URL hash, not the query string — and initCallback() also
 * resolves the redirect_uri the token exchange requires.
 */
export async function handleOAuthCallback(): Promise<{ session: OAuthSession; did: string }> {
	const client = await getOAuthClient();
	_inCallback = true;
	try {
		const callbackPromise = client.initCallback();
		const timeoutPromise = new Promise<never>((_, reject) =>
			setTimeout(() => reject(new Error('Token exchange timed out. Please try again.')), 25_000),
		);
		const { session } = await Promise.race([callbackPromise, timeoutPromise]);
		return { session, did: session.did };
	} finally {
		setTimeout(() => { _inCallback = false; }, 2000);
	}
}

/** Restores an existing OAuth session by DID. Returns null if none exists. */
export async function restoreSession(did: string): Promise<OAuthSession | null> {
	try {
		const client = await getOAuthClient();
		return await client.restore(did);
	} catch (err: unknown) {
		const status = (err as any)?.status ?? (err as any)?.statusCode;
		if (typeof status === 'number') throw err;
		return null;
	}
}

/**
 * Forces a token refresh even if the current access token looks valid. Use
 * only to recover from a real 401 — refresh tokens are single-use, so
 * forcing a rotation on a healthy token can race another tab's lazy refresh.
 */
export async function forceRefreshSession(did: string): Promise<OAuthSession | null> {
	try {
		const client = await getOAuthClient();
		return await client.restore(did, true);
	} catch (err: unknown) {
		const status = (err as any)?.status ?? (err as any)?.statusCode;
		if (typeof status === 'number') throw err;
		return null;
	}
}

/** Liveness probe + lazy refresh, without forcing a rotation. */
export async function restoreSessionAuto(did: string): Promise<OAuthSession | null> {
	try {
		const client = await getOAuthClient();
		return await client.restore(did); // refresh: 'auto'
	} catch (err: unknown) {
		const status = (err as any)?.status ?? (err as any)?.statusCode;
		if (typeof status === 'number') throw err;
		return null;
	}
}

/** Returns an @atproto/api Agent backed by the active OAuth session. */
export async function getAgent(session: OAuthSession) {
	const { Agent } = await import('@atproto/api');
	return new Agent(session);
}

/**
 * Fetches the profile for a DID. Tries the authenticated agent first (fast,
 * works for anyone Bluesky's AppView knows), then falls back to reading the
 * user's own PDS directly, so an account on an independent, non-federated
 * PDS still resolves a handle and profile.
 */
export async function fetchProfile(
	session: OAuthSession,
	did: string,
): Promise<{ handle: string; displayName?: string; avatar?: string }> {
	try {
		const agent = await getAgent(session);
		const res = await agent.getProfile({ actor: did });
		if (res.data?.handle) {
			return { handle: res.data.handle, displayName: res.data.displayName, avatar: res.data.avatar };
		}
	} catch {
		// Not known to Bluesky's AppView — fall through to the PDS directly.
	}

	const [handle, pdsUrl] = await Promise.all([resolveHandleFromDidDoc(did), resolvePdsEndpoint(did)]);
	let displayName: string | undefined;
	let avatar: string | undefined;
	if (pdsUrl) {
		try {
			const res = await fetch(
				`${pdsUrl}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(did)}&collection=app.bsky.actor.profile&rkey=self`,
				{ signal: AbortSignal.timeout(5000) },
			);
			if (res.ok) {
				const rec = await res.json();
				const value = rec?.value ?? {};
				displayName = value.displayName ?? undefined;
				const avatarCid = value.avatar?.ref?.$link ?? value.avatar?.cid;
				if (avatarCid) avatar = `${pdsUrl}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(avatarCid)}`;
			}
		} catch { /* best-effort */ }
	}
	return { handle: handle ?? did, displayName, avatar };
}

/** Signs out — revokes the ATProto session token. */
export async function signOut(did: string): Promise<void> {
	try {
		const client = await getOAuthClient();
		await client.revoke(did);
	} catch {
		// Ignore revocation errors (token may already be expired).
	}
}

/** Wipes the ATProto OAuth IndexedDB database. Call when session state is corrupt. */
export async function clearOAuthStorage(): Promise<void> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.deleteDatabase('@atproto-oauth-client');
		request.onsuccess = () => { _clientPromise = null; resolve(); };
		request.onerror = () => reject(request.error);
		request.onblocked = () => { _clientPromise = null; resolve(); };
	});
}

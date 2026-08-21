/**
 * DID -> PDS service endpoint, via the PLC directory or a did:web document.
 *
 * Used everywhere this app needs to talk to a user's own repo directly —
 * there is no AppView in the loop, so every read of "the author's photos" or
 * "the author's zines" resolves this first.
 */
export async function resolvePdsEndpoint(
	did: string,
	fetchFn: typeof fetch = fetch,
): Promise<string | null> {
	const url = did.startsWith('did:web:')
		? `https://${did.slice('did:web:'.length)}/.well-known/did.json`
		: `https://plc.directory/${did}`;
	const res = await fetchFn(url, { signal: AbortSignal.timeout(8_000) }).catch(() => null);
	if (!res?.ok) return null;
	const doc = await res.json().catch(() => null);
	const svc = (doc?.service ?? []).find(
		(s: any) => s?.id === '#atproto_pds' || s?.type === 'AtprotoPersonalDataServer',
	);
	const endpoint = svc?.serviceEndpoint;
	return typeof endpoint === 'string' ? endpoint.replace(/\/$/, '') : null;
}

/** Resolves a DID's canonical handle from its DID document. */
export async function resolveHandleFromDidDoc(
	did: string,
	fetchFn: typeof fetch = fetch,
): Promise<string | null> {
	const url = did.startsWith('did:web:')
		? `https://${did.slice('did:web:'.length)}/.well-known/did.json`
		: `https://plc.directory/${did}`;
	const res = await fetchFn(url, { signal: AbortSignal.timeout(8_000) }).catch(() => null);
	if (!res?.ok) return null;
	const doc = await res.json().catch(() => null);
	const aka = doc?.alsoKnownAs?.find?.((s: string) => typeof s === 'string' && s.startsWith('at://'));
	return aka ? aka.slice('at://'.length) : null;
}

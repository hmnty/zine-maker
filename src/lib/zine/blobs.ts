/**
 * Fetch a photo's ORIGINAL bytes for printing.
 *
 * Separate from og/sources.ts on purpose, for two reasons.
 *
 * 1. Budgets. That module's timeouts and size cap are tuned for link-card
 *    crawlers, which abandon an og:image fetch after 3-5s — so it gives up fast
 *    and accepts a missing cell. A print render has a person waiting and one
 *    chance to get the photograph right: it should wait longer and accept a
 *    bigger file, because a dropped photo means a hole in a printed page.
 *
 * 2. Dependencies. og/sources.ts imports $lib/appview.js, which imports $env —
 *    both SvelteKit-only. The render service runs as a plain Node process, and
 *    nothing on this path needs the AppView anyway: a blob is fetched from the
 *    CDN or from the author's own PDS, neither of which the AppView mediates.
 */

const IMAGE_TIMEOUT_MS = 20_000;
const RESOLVE_TIMEOUT_MS = 6_000;
/**
 * Cap on a single original. Well above the ~8 MB a camera JPEG runs to, since a
 * zine prints at 250 DPI and wants the real file, but still bounded: a render
 * holds every photo it has fetched in memory at once.
 */
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

const PLC_TTL_MS = 60 * 60 * 1000;
const plcCache = new Map<string, { pds: string | null; expires: number }>();

async function tryFetch(url: string): Promise<Buffer | null> {
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
		if (!res.ok) return null;
		const ct = res.headers.get('content-type') ?? '';
		if (!ct.startsWith('image/')) return null;
		// sharp cannot decode HEIC/HEIF without a licensed build; a photo in that
		// format is better dropped than crashed on.
		if (ct.includes('heic') || ct.includes('heif')) return null;
		const buf = Buffer.from(await res.arrayBuffer());
		if (buf.byteLength > MAX_IMAGE_BYTES) return null;
		return buf;
	} catch {
		return null;
	}
}

/** DID doc -> PDS endpoint, cached: a zine's photos are usually one author's. */
async function resolvePds(did: string): Promise<string | null> {
	const hit = plcCache.get(did);
	if (hit && hit.expires > Date.now()) return hit.pds;

	let pds: string | null = null;
	try {
		const url = did.startsWith('did:web:')
			? `https://${did.slice('did:web:'.length)}/.well-known/did.json`
			: `https://plc.directory/${did}`;
		const res = await fetch(url, { signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS) });
		if (res.ok) {
			const doc = (await res.json()) as { service?: any[] };
			const svc = doc?.service?.find(
				(s) => s?.type === 'AtprotoPersonalDataServer' || s?.id === '#atproto_pds',
			);
			const endpoint = svc?.serviceEndpoint as string | undefined;
			if (endpoint) pds = endpoint.replace(/\/$/, '');
		}
	} catch { /* unreachable — cached as null below so we don't retry per photo */ }

	plcCache.set(did, { pds, expires: Date.now() + PLC_TTL_MS });
	return pds;
}

/**
 * Original bytes for a blob, or null if unreachable.
 *
 * CDN first: it is fast and already has the file for anyone in the Bluesky
 * federation crawl. Users on independent PDSes not federated with Bluesky 404 there, so the
 * author's own PDS is the fallback — that one always has the blob, since the
 * author uploaded it.
 */
export async function fetchOriginalBytes(did: string, cid: string): Promise<Buffer | null> {
	const cdn = await tryFetch(
		`https://cdn.bsky.app/img/feed_fullsize/plain/${did}/${cid}@jpeg`,
	);
	if (cdn) return cdn;

	const pds = await resolvePds(did);
	if (!pds) return null;
	return tryFetch(
		`${pds}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(cid)}`,
	);
}

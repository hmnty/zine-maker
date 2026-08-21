/**
 * Read a user's zines straight from their PDS.
 *
 * No AppView index: this lists `page.zine.doc` records from the repo
 * directly, which is why it needs no session — repo records are public.
 */

import { resolvePdsEndpoint } from '../pds.js';
import { ZINE_NSID } from './publish.js';

export interface ZineSummary {
	uri: string;
	rkey: string;
	title: string | null;
	pages: number;
	photoCount: number | null;
	orientation: 'portrait' | 'landscape';
	renderedDpi: number | null;
	status: 'draft' | 'published';
	createdAt: string;
	/** Same-origin link that previews a published zine's stored PDF, if any. */
	pdfUrl: string | null;
	/** Same-origin download link, via /api/zine/download, named "<title>.pdf". */
	downloadUrl: string | null;
}

function blobCid(pdf: unknown): string | null {
	const b = pdf as any;
	if (!b) return null;
	return b.ref?.$link ?? b.ref?.toString?.() ?? b.cid ?? null;
}

/** Page and photo counts read from the authored document, when unrendered. */
function countFromDoc(doc: unknown): { pages: number; photos: number } {
	if (typeof doc !== 'string' || !doc) return { pages: 0, photos: 0 };
	try {
		const parsed = JSON.parse(doc);
		const pages = Array.isArray(parsed?.pages) ? parsed.pages : [];
		let photos = 0;
		for (const p of pages) {
			if (Array.isArray(p?.photoIds)) photos += p.photoIds.length;
		}
		return { pages: pages.length, photos };
	} catch {
		return { pages: 0, photos: 0 };
	}
}

export async function getZines(opts: {
	did: string;
	fetchFn?: typeof fetch;
	limit?: number;
}): Promise<ZineSummary[]> {
	const fetchFn = opts.fetchFn ?? fetch;
	const pds = await resolvePdsEndpoint(opts.did, fetchFn);
	if (!pds) return [];

	const params = new URLSearchParams({
		repo: opts.did,
		collection: ZINE_NSID,
		limit: String(Math.min(opts.limit ?? 50, 100)),
		reverse: 'true', // newest first — TID rkeys sort chronologically
	});
	const res = await fetchFn(`${pds}/xrpc/com.atproto.repo.listRecords?${params}`, {
		signal: AbortSignal.timeout(8_000),
	}).catch(() => null);
	if (!res?.ok) return [];

	const data = await res.json().catch(() => null);
	const records: any[] = data?.records ?? [];

	const out: ZineSummary[] = [];
	for (const r of records) {
		const v = r?.value;
		if (!v || !r.uri) continue;
		const cid = blobCid(v.pdf);
		const counted = countFromDoc(v.doc);
		const rkey = r.uri.split('/').at(-1) ?? '';
		const title = typeof v.title === 'string' ? v.title : null;
		out.push({
			uri: r.uri,
			rkey,
			title,
			pages: Number(v.pages) || counted.pages,
			photoCount: Number.isFinite(v.photoCount) ? Number(v.photoCount) : counted.photos,
			orientation: v.orientation === 'landscape' ? 'landscape' : 'portrait',
			renderedDpi: Number.isFinite(v.renderedDpi) ? Number(v.renderedDpi) : null,
			status: v.status === 'draft' ? 'draft' : 'published',
			createdAt: typeof v.createdAt === 'string' ? v.createdAt : '',
			pdfUrl: cid
				? `/api/zine/download?did=${encodeURIComponent(opts.did)}&cid=${encodeURIComponent(cid)}` +
					`&name=${encodeURIComponent(title ?? 'zine')}&inline=1`
				: null,
			downloadUrl: cid
				? `/api/zine/download?did=${encodeURIComponent(opts.did)}&cid=${encodeURIComponent(cid)}` +
					`&name=${encodeURIComponent(title ?? 'zine')}`
				: null,
		});
	}
	return out;
}

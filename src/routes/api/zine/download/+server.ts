import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { resolvePdsEndpoint } from '$lib/pds.js';

/**
 * Stream a published zine's PDF with a real filename.
 *
 *   GET /api/zine/download?did=…&cid=…&name=My%20Zine
 *
 * The PDF lives on the author's PDS, served by com.atproto.sync.getBlob,
 * which sends no Content-Disposition — linking there directly makes the
 * browser save a bare CID with no extension. This proxies same-origin with
 * the right Content-Type and a filename. The blob is public (repo records
 * are readable by anyone with the URI), so this needs no session.
 */
function asciiName(title: string): string {
	const base = title.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60).toLowerCase();
	return `${base || 'zine'}.pdf`;
}

export const GET: RequestHandler = async ({ url, fetch }) => {
	const did = url.searchParams.get('did') ?? '';
	const cid = url.searchParams.get('cid') ?? '';
	const name = url.searchParams.get('name') ?? '';
	const inline = url.searchParams.get('inline') === '1';

	if (!did.startsWith('did:') || !cid) throw error(400, 'Missing did / cid');

	const pds = await resolvePdsEndpoint(did, fetch);
	if (!pds) throw error(502, 'Could not resolve that PDS.');

	const upstream = await fetch(
		`${pds}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(cid)}`,
		{ signal: AbortSignal.timeout(30_000) },
	).catch(() => null);

	if (!upstream?.ok || !upstream.body) throw error(502, 'Could not fetch that zine.');

	const ascii = asciiName(name);
	const utf8 = encodeURIComponent(name.trim() || 'zine').replace(/['()*]/g, escape);

	const headers: Record<string, string> = {
		'Content-Type': 'application/pdf',
		'Content-Disposition':
			`${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${utf8}.pdf`,
		'Cache-Control': 'public, max-age=31536000, immutable',
	};
	const len = upstream.headers.get('content-length');
	if (len) headers['Content-Length'] = len;

	return new Response(upstream.body, { headers });
};

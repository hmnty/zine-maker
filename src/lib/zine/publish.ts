/**
 * Save and publish a zine straight to the author's own PDS.
 *
 * Both operations run in the BROWSER, using the author's own OAuth session —
 * this module has no server counterpart. That is what keeps the render path
 * (renderJob.ts / the /api/zine/generate route) credential-free: it fetches
 * public blobs and hands back PDF bytes, and the upload + record write happen
 * here, after the bytes are back in the author's own tab.
 *
 * Two shapes of the same record, keyed by `status`:
 *   - draft:     `doc` only — the authored design, no rendered file yet.
 *   - published: `doc` plus a `pdf` blob — a compressed render sized to fit
 *     comfortably under a PDS's blob limit, so the zine lives in the
 *     author's own repo and can be fetched by anyone who has the URI.
 *
 * A regular high-resolution export never touches a PDS at all — that path is
 * a plain download (see renderClient / the generate endpoint) and is not
 * this module's concern.
 */

import type { AppAgent } from '../agentSingleton.js';
import { MAX_PAGES } from './layout.js';
import type { ZineDoc } from './types.js';
import { PUBLIC_ZINE_NSID } from '$env/static/public';

export const ZINE_NSID = PUBLIC_ZINE_NSID;

/** Matches the lexicon's maxLength for `doc`. */
const DOC_MAX_CHARS = 100_000;

/** ATProto record keys are TIDs; a timestamp-derived key is stable and sortable. */
function newRkey(): string {
	return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function requireDid(agent: AppAgent): string {
	const did: string = (agent as any)?.raw?.session?.did ?? (agent as any)?.raw?.did;
	if (!did) throw new Error('Not signed in.');
	return did;
}

export interface DraftResult {
	uri: string;
	cid: string;
	rkey: string;
}

/**
 * Save the authored document, unrendered. Cheap: no blob upload, so it never
 * competes with a publish for the render budget.
 *
 * Reuses the given rkey (or mints one) so a zine keeps one stable AT-URI from
 * first save through every later edit and publish.
 */
export async function saveZineDraft(
	agent: AppAgent,
	doc: ZineDoc,
	rkey?: string,
): Promise<DraftResult> {
	const did = requireDid(agent);

	const serialised = JSON.stringify(doc);
	if (serialised.length > DOC_MAX_CHARS) {
		throw new Error('This zine is too large to save. Try fewer pages.');
	}

	const key = rkey || newRkey();
	// Read first so re-saving preserves whatever a previous PUBLISH left behind
	// — notably its pdf blob. A draft-only write must not orphan a link the
	// author may already be sharing.
	const existing = await agent.raw.api.com.atproto.repo
		.getRecord({ repo: did, collection: ZINE_NSID, rkey: key })
		.then((r: any) => (r?.data?.value ?? {}) as Record<string, unknown>)
		.catch(() => ({}) as Record<string, unknown>);

	const record: Record<string, unknown> = {
		...existing,
		$type: ZINE_NSID,
		status: existing.pdf ? 'published' : 'draft',
		doc: serialised,
		orientation: doc.orientation,
		createdAt: (existing.createdAt as string) ?? new Date().toISOString(),
	};
	const title = doc.title?.trim().slice(0, 200);
	if (title) record.title = title;
	else delete record.title;

	const res = await agent.putRecord({
		repo: did,
		collection: ZINE_NSID,
		rkey: key,
		validate: false,
		record,
	});
	return { uri: res.uri, cid: res.cid, rkey: key };
}

export interface PublishInput {
	doc: ZineDoc;
	/** Compressed render bytes, sized to fit a PDS blob upload. */
	pdf: Uint8Array;
	pages: number;
	photoCount: number;
	renderedDpi: number;
	/** Reuse an existing rkey to replace that zine instead of adding one. */
	rkey?: string;
}

export interface PublishResult {
	uri: string;
	cid: string;
	rkey: string;
	/** The uploaded PDF blob's own CID — what a getBlob / download link needs. */
	pdfCid: string;
}

/**
 * Ceiling on the blob upload. Generous — several MB on a home uplink is
 * genuinely tens of seconds — but finite, so a stalled request fails with an
 * error instead of hanging forever.
 */
const UPLOAD_TIMEOUT_MS = 120_000;

async function uploadWithTimeout(
	agent: AppAgent,
	bytes: Uint8Array,
	encoding: string,
	timeoutMs: number,
): Promise<any> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(
				`Upload timed out after ${Math.round(timeoutMs / 1000)}s. ` +
				'Your connection may have dropped. The zine is still saved as a draft.',
			)),
			timeoutMs,
		);
	});
	try {
		return await Promise.race([agent.uploadBlob(bytes, { encoding }), timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Upload the compressed PDF to the author's PDS and record the zine as
 * published. The bytes are expected to already be sized for a blob upload —
 * see quality.ts's compressed preset — but the PDS is the final authority on
 * its own blob limit, so a rejection is still handled and explained.
 */
export async function publishZine(agent: AppAgent, input: PublishInput): Promise<PublishResult> {
	const did = requireDid(agent);
	if (input.pages < 1 || input.pages > MAX_PAGES) {
		throw new Error(`A zine must have between 1 and ${MAX_PAGES} pages.`);
	}

	let blob: unknown;
	try {
		const res = await uploadWithTimeout(agent, input.pdf, 'application/pdf', UPLOAD_TIMEOUT_MS);
		blob = res.data.blob;
	} catch (err) {
		if (isTooLarge(err)) {
			const mb = (input.pdf.length / 1024 / 1024).toFixed(1);
			throw new Error(`Your PDS rejected the ${mb} MB file as too large. Try fewer pages.`);
		}
		if (isAuthFailure(err)) {
			throw new Error(
				'Your sign-in needs refreshing before you can publish. ' +
				'Sign out and back in, then try again. Your work is saved as a draft.',
			);
		}
		throw err;
	}

	const rkey = input.rkey || newRkey();
	const record: Record<string, unknown> = {
		$type: ZINE_NSID,
		pdf: blob,
		pages: input.pages,
		orientation: input.doc.orientation,
		renderedDpi: input.renderedDpi,
		photoCount: input.photoCount,
		status: 'published',
		createdAt: new Date().toISOString(),
	};
	const title = input.doc.title?.trim().slice(0, 200);
	if (title) record.title = title;

	// The authored document, so the zine can be reopened and edited later — a
	// PDF cannot be decompiled back into pages/captions/cover text. Dropped
	// rather than failing the publish if it would blow the field's cap.
	const serialised = JSON.stringify(input.doc);
	if (serialised.length <= DOC_MAX_CHARS) record.doc = serialised;

	const res = await agent.putRecord({
		repo: did,
		collection: ZINE_NSID,
		rkey,
		validate: false,
		record,
	});

	const pdfCid = blobCid(blob) ?? '';
	return { uri: res.uri, cid: res.cid, rkey, pdfCid };
}

/** Extract a blob's CID string from the ref shape @atproto/api returns. */
function blobCid(blob: unknown): string | null {
	const b = blob as any;
	return b?.ref?.$link ?? b?.ref?.toString?.() ?? b?.cid ?? null;
}

/**
 * Delete a zine from the author's repo. Irreversible — the caller confirms.
 */
export async function deleteZine(agent: AppAgent, rkey: string): Promise<void> {
	const did = requireDid(agent);
	await agent.deleteRecord({ repo: did, collection: ZINE_NSID, rkey });
}

function isAuthFailure(err: unknown): boolean {
	const e = err as { status?: number; message?: string; error?: string };
	if (e?.status === 401 || e?.status === 403) return true;
	const text = `${e?.error ?? ''} ${e?.message ?? ''}`.toLowerCase();
	return (
		text.includes('scope') ||
		text.includes('unauthorized') ||
		text.includes('invalid_token') ||
		text.includes('invalid_grant')
	);
}

function isTooLarge(err: unknown): boolean {
	const e = err as { status?: number; message?: string; error?: string };
	if (e?.status === 413) return true;
	const text = `${e?.error ?? ''} ${e?.message ?? ''}`.toLowerCase();
	return text.includes('too large') || text.includes('blobtoolarge') || text.includes('payload');
}

/** The PDF blob's public URL on the author's PDS. */
export function zinePdfUrl(pdsUrl: string, did: string, cid: string): string {
	return `${pdsUrl.replace(/\/$/, '')}/xrpc/com.atproto.sync.getBlob` +
		`?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(cid)}`;
}

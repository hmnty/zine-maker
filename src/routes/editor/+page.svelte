<script lang="ts">
	/**
	 * Zine editor — WYSIWYG page designer.
	 *
	 * The preview renders the SAME Page[] the PDF renderer will consume, so what
	 * is on screen is what gets printed. Layout comes from /api/zine/layout
	 * because wrapping needs real font metrics (fontkit, server-side); shipping
	 * a second measurement path to the browser would reintroduce drift.
	 *
	 * A zine is a SEQUENCE: an optional front cover, content pages, an optional
	 * back cover. It starts empty — the user builds it rather than being handed
	 * an auto-generated document they have to dismantle.
	 */
	import { onMount } from 'svelte';
	import {
		Plus, Trash2, ChevronUp, ChevronDown, Loader2, AlertTriangle,
		ArrowLeft, Monitor, ImagePlus, Replace, X, Images, Globe, Check, Download,
		Upload, ExternalLink,
	} from 'lucide-svelte';
	import PlatformIcon from '$lib/components/PlatformIcon.svelte';
	import { getSharedAgent, checkSessionHealth, type AppAgent } from '$lib/agentSingleton.js';
	import { saveZineDraft, publishZine } from '$lib/zine/publish.js';
	import {
		QUALITY_PRESETS, DEFAULT_QUALITY, COMPRESSED_PRESET, estimateCost, formatBytes, formatDuration,
		presetFor, type QualityId,
	} from '$lib/zine/quality.js';
	import ZinePage from '$lib/zine/ZinePage.svelte';
	import PhotoPicker from '$lib/zine/PhotoPicker.svelte';
	import {
		SLOTS, PAGE_SIZE_LABEL, pageFor,
		type PageLayout, type Orientation, type Page, type PageGeometry, type PageKind,
	} from '$lib/zine/layout.js';
	import type { ZineDoc, ZinePageSpec, ZinePhoto, LayoutResponse } from '$lib/zine/types.js';

	let { data } = $props();

	const backHref = '/zines';

	// Photos the picker can offer, keyed by id. The avatar is seeded in too: it
	// is not one of `data.photos` (it lives on the profile, not in a post), and
	// the back cover starts holding it, so without this that page would render
	// an empty frame.
	let photoPool = $state<Record<string, ZinePhoto>>({
		...Object.fromEntries((data.photos as ZinePhoto[]).map((p) => [p.id, p])),
		...(data.profilePhoto ? { [data.profilePhoto.id]: data.profilePhoto as ZinePhoto } : {}),
	});
	const postPhotos: ZinePhoto[] = data.photos;
	/** Seeds the picker's own pagination; further pages are fetched inside it. */
	const postsCursor: string | null = data.photosCursor;
	const photoSrc = $derived(
		Object.fromEntries(Object.entries(photoPool).map(([id, p]) => [id, p.thumb])),
	);

	// ── Document state ────────────────────────────────────────────────────────
	const authorName = data.viewerName?.trim() ?? '';
	/** Reopened zine, if any: ?rkey= loaded its authored document server-side. */
	const existing = data.existing as { rkey: string; doc: ZineDoc } | null;
	let orientation = $state<Orientation>(existing?.doc?.orientation ?? 'landscape');

	function seedBackCover(p: ZinePageSpec): ZinePageSpec {
		const next = { ...p };
		if (data.profilePhoto && next.photoIds.length === 0) next.photoIds = [data.profilePhoto.id];
		return next;
	}

	let pages = $state<ZinePageSpec[]>(
		existing?.doc?.pages?.length
			? (existing.doc.pages as ZinePageSpec[]).map((p) => (p.kind === 'back-cover' ? seedBackCover(p) : p))
			: [
					{ kind: 'front-cover', layout: 'one', photoIds: [], captions: [], cover: { title: '', author: authorName } },
					{ kind: 'content', layout: 'one', photoIds: [], captions: [] },
					seedBackCover({ kind: 'back-cover', layout: 'one', photoIds: [], captions: [], cover: { body: '' } }),
				],
	);
	// Open on the front cover — it carries the title and byline, which are
	// required to generate, so starting anywhere else hides what will block it.
	let activePage = $state(0);

	const hasFrontCover = $derived(pages[0]?.kind === 'front-cover');
	const hasBackCover = $derived(pages.length > 1 && pages[pages.length - 1]?.kind === 'back-cover');
	const contentCount = $derived(pages.filter((p) => (p.kind ?? 'content') === 'content').length);

	const coverTitle = $derived(pages[0]?.cover?.title?.trim() ?? '');
	const coverAuthor = $derived(pages[0]?.cover?.author?.trim() ?? '');

	// ── Layout (server-computed) ──────────────────────────────────────────────
	let computed = $state<Page[]>([]);
	let geometry = $state<PageGeometry | null>(null);
	let lowDpi = $state<LayoutResponse['lowDpi']>([]);
	let laying = $state(false);
	let layoutError = $state<string | null>(null);

	const doc = $derived<ZineDoc>({
		// The cover title IS the zine's title — a second document-level field
		// could let the printed cover and the published record disagree.
		title: coverTitle,
		orientation,
		pages,
	});

	/** Placeholder cover text, shown ONLY in the editor preview — never in `doc`. */
	const COVER_PLACEHOLDER = { title: 'Untitled', subtitle: 'What is this about?', author: 'Your name' } as const;

	const previewDoc = $derived<ZineDoc>({
		...doc,
		pages: doc.pages.map((p) =>
			p.kind === 'front-cover'
				? {
						...p,
						cover: {
							...p.cover,
							title: p.cover?.title?.trim() || COVER_PLACEHOLDER.title,
							subtitle: p.cover?.subtitle?.trim() || COVER_PLACEHOLDER.subtitle,
							author: p.cover?.author?.trim() || COVER_PLACEHOLDER.author,
						},
					}
				: p,
		),
	});

	let layoutTimer: ReturnType<typeof setTimeout> | null = null;
	let layoutSeq = 0;

	function scheduleLayout() {
		if (layoutTimer) clearTimeout(layoutTimer);
		layoutTimer = setTimeout(runLayout, 160);
	}

	async function runLayout() {
		if (pages.length === 0) { computed = []; lowDpi = []; return; }
		const seq = ++layoutSeq;
		laying = true;
		try {
			const res = await fetch('/api/zine/layout', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					doc: previewDoc,
					photos: Object.values(photoPool).map((p) => ({ id: p.id, width: p.width, height: p.height })),
				}),
			});
			if (seq !== layoutSeq) return;
			if (!res.ok) { layoutError = `Layout failed (${res.status})`; return; }
			const body = (await res.json()) as LayoutResponse;
			if (seq !== layoutSeq) return;
			computed = body.pages;
			geometry = body.geometry;
			lowDpi = body.lowDpi;
			layoutError = null;
		} catch {
			if (seq === layoutSeq) layoutError = 'Could not reach the layout service.';
		} finally {
			if (seq === layoutSeq) laying = false;
		}
	}

	$effect(() => { void previewDoc; void photoPool; scheduleLayout(); });

	// ── Page operations ───────────────────────────────────────────────────────
	const atCap = $derived(pages.length >= data.maxPages);

	function blankPage(kind: PageKind = 'content'): ZinePageSpec {
		return { kind, layout: 'one', photoIds: [], captions: [] };
	}

	function addPage() {
		if (atCap) return;
		const limit = hasBackCover ? pages.length - 1 : pages.length;
		const at = Math.min(Math.max(activePage + 1, hasFrontCover ? 1 : 0), limit);
		pages = [...pages.slice(0, at), blankPage(), ...pages.slice(at)];
		activePage = at;
	}

	function canDelete(i: number): boolean {
		return (pages[i]?.kind ?? 'content') === 'content';
	}

	let railThumbs: HTMLElement[] = [];

	function removePage(i: number) {
		if (!canDelete(i)) return;
		pages = pages.filter((_, idx) => idx !== i);
		activePage = Math.max(0, Math.min(activePage, pages.length - 1));
		railThumbs.length = pages.length;
	}

	function onRailKey(e: KeyboardEvent) {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		if (picker) return;
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		const el = e.target as HTMLElement | null;
		const tag = el?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;

		const next = activePage + (e.key === 'ArrowDown' ? 1 : -1);
		if (next < 0 || next >= pages.length) return;
		e.preventDefault();
		const from = activePage;
		activePage = next;
		railThumbs[next]?.scrollIntoView({ block: 'nearest' });
		if (document.activeElement === railThumbs[from]) railThumbs[next]?.focus();
	}

	function canMove(i: number, delta: number): boolean {
		const p = pages[i];
		if (!p || p.kind === 'front-cover' || p.kind === 'back-cover') return false;
		const j = i + delta;
		if (j < 0 || j >= pages.length) return false;
		const target = pages[j];
		return target.kind !== 'front-cover' && target.kind !== 'back-cover';
	}

	function movePage(i: number, delta: number) {
		if (!canMove(i, delta)) return;
		const j = i + delta;
		const next = [...pages];
		[next[i], next[j]] = [next[j], next[i]];
		pages = next;
		activePage = j;
	}

	function setLayout(i: number, layout: PageLayout) {
		const next = [...pages];
		const want = SLOTS[layout];
		next[i] = {
			...next[i],
			layout,
			photoIds: next[i].photoIds.slice(0, want),
			captions: (next[i].captions ?? []).slice(0, want),
		};
		pages = next;
	}

	function setCaption(pageIdx: number, slot: number, text: string) {
		const next = [...pages];
		const caps = [...(next[pageIdx].captions ?? [])];
		caps[slot] = text;
		next[pageIdx] = { ...next[pageIdx], captions: caps };
		pages = next;
	}

	function setCover(pageIdx: number, patch: Partial<NonNullable<ZinePageSpec['cover']>>) {
		const next = [...pages];
		next[pageIdx] = { ...next[pageIdx], cover: { ...next[pageIdx].cover, ...patch } };
		pages = next;
	}

	function removePhoto(pageIdx: number, slot: number) {
		const next = [...pages];
		const ids = [...next[pageIdx].photoIds];
		const caps = [...(next[pageIdx].captions ?? [])];
		ids.splice(slot, 1);
		caps.splice(slot, 1);
		next[pageIdx] = { ...next[pageIdx], photoIds: ids, captions: caps };
		pages = next;
	}

	// ── Back-cover links ──────────────────────────────────────────────────────
	const PLATFORM_OPTIONS = [
		{ id: 'website', label: 'Website' },
		{ id: 'bluesky', label: 'Bluesky' },
		{ id: 'mastodon', label: 'Mastodon' },
		{ id: 'pixelfed', label: 'Pixelfed' },
		{ id: 'flickr', label: 'Flickr' },
		{ id: 'vsco', label: 'VSCO' },
		{ id: '500px', label: '500px' },
		{ id: 'behance', label: 'Behance' },
		{ id: 'youtube', label: 'YouTube' },
	] as const;
	let newLinkLabel = $state('');
	let newLinkUrl = $state('');
	let newLinkPlatform = $state<string>('website');

	function addLink() {
		const label = newLinkLabel.trim();
		const url = newLinkUrl.trim();
		if (!label || !url) return;
		const current = pages[activePage].cover?.links ?? [];
		setCover(activePage, {
			links: [...current, { label, url, platform: newLinkPlatform === 'website' ? null : newLinkPlatform }],
		});
		newLinkLabel = '';
		newLinkUrl = '';
	}

	function removeLink(i: number) {
		const current = [...(pages[activePage].cover?.links ?? [])];
		current.splice(i, 1);
		setCover(activePage, { links: current });
	}

	// ── Picker ────────────────────────────────────────────────────────────────
	let picker = $state<{ mode: 'add' | 'replace' | 'single'; page: number; slot: number } | null>(null);

	const placedIds = $derived(
		new Set(pages.filter((p) => (p.kind ?? 'content') === 'content').flatMap((p) => p.photoIds)),
	);

	function openAdd() {
		const kind = pages[activePage]?.kind ?? 'content';
		const isCover = kind === 'front-cover' || kind === 'back-cover';
		picker = { mode: isCover ? 'single' : 'add', page: activePage, slot: 0 };
	}
	function openReplace(pageIdx: number, slot: number) {
		activePage = pageIdx;
		picker = { mode: 'replace', page: pageIdx, slot };
	}

	function slotOfPhoto(pageIdx: number, photoId: string): number {
		const i = pages[pageIdx]?.photoIds.indexOf(photoId) ?? -1;
		return i < 0 ? 0 : i;
	}

	function handlePick(picked: ZinePhoto[], opts: { fillPages: boolean }) {
		if (!picker || picked.length === 0) return;

		const pool = { ...photoPool };
		for (const p of picked) pool[p.id] = p;
		photoPool = pool;

		if (picker.mode === 'replace') {
			const { page, slot } = picker;
			const next = [...pages];
			const ids = [...next[page].photoIds];
			ids[slot] = picked[0].id;
			next[page] = { ...next[page], photoIds: ids };
			pages = next;
			picker = null;
			return;
		}

		const target = pages[picker.page];
		const isCover = target?.kind === 'front-cover' || target?.kind === 'back-cover';

		if (isCover) {
			const next = [...pages];
			next[picker.page] = { ...next[picker.page], photoIds: [picked[0].id] };
			pages = next;
			picker = null;
			return;
		}

		const perPage = SLOTS[target?.layout ?? 'one'];

		if (opts.fillPages || picked.length > perPage - target.photoIds.length) {
			const built: ZinePageSpec[] = [];
			let queue = [...picked];

			const free = Math.max(0, perPage - target.photoIds.length);
			if (free > 0 && !opts.fillPages) {
				const head = queue.splice(0, free);
				const next = [...pages];
				next[picker.page] = { ...target, photoIds: [...target.photoIds, ...head.map((p) => p.id)] };
				pages = next;
			}

			for (let i = 0; i < queue.length; i += perPage) {
				built.push({ kind: 'content', layout: target?.layout ?? 'one', photoIds: queue.slice(i, i + perPage).map((p) => p.id), captions: [] });
			}

			const insertAt = hasBackCover ? pages.length - 1 : pages.length;
			const room = Math.max(0, data.maxPages - pages.length);
			const fitted = built.slice(0, room);
			pages = [...pages.slice(0, insertAt), ...fitted, ...pages.slice(insertAt)];
			if (fitted.length) activePage = insertAt;
			picker = null;
			return;
		}

		const next = [...pages];
		next[picker.page] = { ...target, photoIds: [...target.photoIds, ...picked.map((p) => p.id)].slice(0, perPage) };
		pages = next;
		picker = null;
	}

	// ── Preview scale ─────────────────────────────────────────────────────────
	let frameEl = $state<HTMLElement | null>(null);
	let frameWidth = $state(0);
	let frameHeight = $state(0);

	$effect(() => {
		if (!frameEl) return;
		const ro = new ResizeObserver(([entry]) => {
			frameWidth = entry.contentRect.width;
			frameHeight = entry.contentRect.height;
		});
		ro.observe(frameEl);
		return () => ro.disconnect();
	});

	const HINT_RESERVE = 34;
	const scale = $derived.by(() => {
		if (!geometry || frameWidth <= 0 || frameHeight <= 0) return 0.22;
		const byWidth = frameWidth / geometry.width;
		const byHeight = (frameHeight - HINT_RESERVE) / geometry.height;
		return Math.max(0.05, Math.min(1, byWidth, byHeight));
	});

	const lowDpiCount = $derived(new Set(lowDpi.map((d) => d.photoId)).size);

	let thumbW = $state(0);
	const thumbGeometry = $derived(geometry ?? pageFor(orientation));
	const thumbBox = $derived({ width: thumbW, height: thumbW * (thumbGeometry.height / thumbGeometry.width) });
	const thumbScale = $derived(
		geometry ? Math.min(thumbBox.width / geometry.width, thumbBox.height / geometry.height) : 0,
	);

	// ── Session ───────────────────────────────────────────────────────────────
	let agent = $state<AppAgent | null>(null);
	let sessionError = $state<string | null>(null);

	onMount(() => { void initAgent(); });
	async function initAgent() {
		try {
			const healthy = await checkSessionHealth(data.viewerDid, { force: true });
			if (!healthy) return; // autoSignOut is already routing to /login
			agent = await getSharedAgent(data.viewerDid);
			if (!agent) sessionError = 'Could not open your session. Try signing out and back in.';
		} catch {
			sessionError = 'Could not open your session. Try signing out and back in.';
		}
	}

	function b64ToBytes(b64: string): Uint8Array {
		const bin = atob(b64);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	}

	const placedCount = $derived(pages.reduce((n, p) => n + p.photoIds.length, 0));
	let draftRkey: string | null = existing?.rkey ?? null;

	// ── Save draft ────────────────────────────────────────────────────────────
	let savingDraft = $state(false);
	let draftSaved = $state(false);
	let draftSavedTimer: ReturnType<typeof setTimeout> | undefined;

	function flashDraftSaved() {
		clearTimeout(draftSavedTimer);
		draftSaved = true;
		draftSavedTimer = setTimeout(() => (draftSaved = false), 2500);
	}

	async function saveDraft() {
		if (savingDraft || busy || !agent) return;
		savingDraft = true;
		genError = null;
		try {
			const res = await saveZineDraft(agent, doc, draftRkey ?? undefined);
			draftRkey = res.rkey;
			flashDraftSaved();
		} catch (e) {
			genError = e instanceof Error ? e.message : 'Could not save the draft.';
		} finally {
			savingDraft = false;
		}
	}

	function missingCoverFields(): string | null {
		if (placedCount === 0) return 'Add at least one photo before continuing.';
		if (!coverTitle || !coverAuthor) {
			activePage = 0;
			return !coverTitle && !coverAuthor ? 'Your cover needs a title and an author.'
				: !coverTitle ? 'Your cover needs a title.' : 'Your cover needs an author.';
		}
		return null;
	}

	// ── Download ──────────────────────────────────────────────────────────────
	type Phase = 'idle' | 'choosing' | 'rendering' | 'done' | 'failed';
	let phase = $state<Phase>('idle');
	let quality = $state<QualityId>(DEFAULT_QUALITY);
	let lastDownload = $state<{ name: string; bytes: number; dpi: number; pages: number } | null>(null);
	let genError = $state<string | null>(null);
	let renderAbort: AbortController | null = null;

	function openDownload() {
		if (busy) return;
		genError = null;
		const missing = missingCoverFields();
		if (missing) { genError = missing; return; }
		phase = 'choosing';
	}

	async function downloadZine() {
		if (phase === 'rendering') return;
		genError = null;

		if (agent) {
			if (!(await checkSessionHealth(data.viewerDid))) return;
			agent = (await getSharedAgent(data.viewerDid)) ?? agent;
			try {
				const saved = await saveZineDraft(agent, doc, draftRkey ?? undefined);
				draftRkey = saved.rkey;
			} catch {
				// Not fatal: the download does not depend on the PDS.
			}
		}

		const preset = presetFor(quality);
		phase = 'rendering';
		try {
			renderAbort = new AbortController();
			const res = await fetch('/api/zine/generate', {
				method: 'POST',
				signal: renderAbort.signal,
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					doc,
					dpi: preset.dpi,
					jpegQuality: preset.jpegQuality,
					photos: Object.values(photoPool).map((p) => ({ id: p.id, width: p.width, height: p.height, did: p.did, cid: p.cid })),
				}),
			});
			if (!res.ok) {
				const raw = await res.text().catch(() => '');
				let msg = raw;
				try { msg = JSON.parse(raw)?.message ?? raw; } catch { /* plain text */ }
				genError = msg?.slice(0, 200) || `Could not make the file (${res.status}).`;
				phase = 'failed';
				return;
			}
			const wire = (await res.json()) as { pdf: string; bytes: number; dpi: number; pages: number };
			const pdf = b64ToBytes(wire.pdf);
			const name = pdfFilename(coverTitle);
			saveToDisk(pdf, name);
			lastDownload = { name, bytes: wire.bytes || pdf.length, dpi: wire.dpi, pages: wire.pages };
			phase = 'done';
		} catch (e) {
			if (e instanceof DOMException && e.name === 'AbortError') { phase = 'choosing'; return; }
			genError = e instanceof Error ? e.message : 'Something went wrong making the file.';
			phase = 'failed';
		} finally {
			renderAbort = null;
		}
	}

	function saveToDisk(bytes: Uint8Array, filename: string) {
		const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		a.rel = 'noopener';
		document.body.appendChild(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}

	function pdfFilename(title: string): string {
		const base = title.trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60).toLowerCase();
		return `${base || 'zine'}.pdf`;
	}

	function cancelRender() {
		if (phase !== 'rendering') return;
		renderAbort?.abort();
		renderAbort = null;
		phase = 'choosing';
		genError = null;
	}

	function dismissDownload() {
		phase = 'idle';
		genError = null;
	}

	// ── Publish to PDS ────────────────────────────────────────────────────────
	type PublishPhase = 'idle' | 'rendering' | 'uploading' | 'done' | 'failed';
	let publishPhase = $state<PublishPhase>('idle');
	let publishError = $state<string | null>(null);
	let publishedLink = $state<{ url: string; bytes: number } | null>(null);

	const busy = $derived(phase === 'rendering' || publishPhase === 'rendering' || publishPhase === 'uploading');

	const costs = $derived.by(() => {
		const out: Record<QualityId, { bytes: number; seconds: number } | null> = {
			draft: null, standard: null, print: null, compressed: null,
		};
		if (computed.length === 0) return out;
		for (const p of QUALITY_PRESETS) out[p.id] = estimateCost(computed, p);
		return out;
	});
	const chosenCost = $derived(costs[quality]);

	function openPublish() {
		if (busy) return;
		genError = null;
		const missing = missingCoverFields();
		if (missing) { genError = missing; return; }
		publishError = null;
		publishedLink = null;
		publishPhase = 'rendering';
		void publishFlow();
	}

	async function publishFlow() {
		try {
			const res = await fetch('/api/zine/generate', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					doc,
					dpi: COMPRESSED_PRESET.dpi,
					jpegQuality: COMPRESSED_PRESET.jpegQuality,
					photos: Object.values(photoPool).map((p) => ({ id: p.id, width: p.width, height: p.height, did: p.did, cid: p.cid })),
				}),
			});
			if (!res.ok) {
				const raw = await res.text().catch(() => '');
				let msg = raw;
				try { msg = JSON.parse(raw)?.message ?? raw; } catch { /* plain text */ }
				publishError = msg?.slice(0, 200) || `Could not make the file (${res.status}).`;
				publishPhase = 'failed';
				return;
			}
			const wire = (await res.json()) as { pdf: string; bytes: number; dpi: number; pages: number; photoCount: number };
			const pdf = b64ToBytes(wire.pdf);

			publishPhase = 'uploading';
			if (!(await checkSessionHealth(data.viewerDid))) {
				publishError = 'Your session expired. Sign in again.';
				publishPhase = 'failed';
				return;
			}
			agent = (await getSharedAgent(data.viewerDid)) ?? agent;
			if (!agent) {
				publishError = 'Could not open your session.';
				publishPhase = 'failed';
				return;
			}

			const result = await publishZine(agent, {
				doc, pdf, pages: wire.pages, photoCount: wire.photoCount, renderedDpi: wire.dpi,
				rkey: draftRkey ?? undefined,
			});
			draftRkey = result.rkey;
			publishedLink = {
				url: `/api/zine/download?did=${encodeURIComponent(data.viewerDid)}&cid=${encodeURIComponent(result.pdfCid)}&name=${encodeURIComponent(coverTitle)}&inline=1`,
				bytes: pdf.length,
			};
			publishPhase = 'done';
		} catch (e) {
			publishError = e instanceof Error ? e.message : 'Could not publish.';
			publishPhase = 'failed';
		}
	}

	function dismissPublish() {
		publishPhase = 'idle';
		publishError = null;
	}

	function pageLabel(p: ZinePageSpec, i: number): string {
		if (p.kind === 'front-cover') return 'Front cover';
		if (p.kind === 'back-cover') return 'Back cover';
		const before = pages.slice(0, i).filter((x) => x.kind === 'front-cover').length;
		return `Page ${i + 1 - before}`;
	}
</script>

<svelte:head>
	<title>{coverTitle || 'New zine'}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<svelte:window
	onkeydown={onRailKey}
	onbeforeunload={(e) => {
		if (!busy) return;
		e.preventDefault();
		return '';
	}}
/>

<div class="zn-ed-toosmall">
	<Monitor size={28} strokeWidth={1.5} />
	<h1>Open on a desktop</h1>
	<p>The zine editor needs a larger screen. Open this page on a desktop or laptop to design your zine.</p>
	<a class="zn-ed-toosmall-back" href={backHref}><ArrowLeft size={15} /> Back to your zines</a>
</div>

<div class="zn-ed">
	<header class="zn-ed-bar">
		<a class="zn-ed-back" href={backHref}><ArrowLeft size={18} /> Zines</a>
		<div class="zn-ed-bar-actions">
			{#if genError}<span class="zn-ed-bar-error" role="alert">{genError}</span>{/if}
			{#if sessionError}<span class="zn-ed-bar-error" role="alert">{sessionError}</span>{/if}
			{#if laying}<span class="zn-ed-bar-note"><Loader2 size={13} class="zn-spin" /></span>{/if}
			{#if draftSaved}
				<span class="zn-ed-bar-note zn-ed-saved" role="status"><Check size={13} /> Draft saved</span>
			{/if}
			<button type="button" class="zn-ed-btn" disabled={busy || savingDraft || !agent} onclick={saveDraft}>
				{savingDraft ? 'Saving…' : 'Save draft'}
			</button>
			<button type="button" class="zn-ed-btn" disabled={placedCount === 0 || busy} onclick={openPublish}>
				{#if publishPhase === 'rendering' || publishPhase === 'uploading'}
					<Loader2 size={14} class="zn-spin" /> Publishing…
				{:else}
					<Upload size={14} strokeWidth={2.5} /> Publish to PDS
				{/if}
			</button>
			<button type="button" class="zn-ed-btn zn-ed-btn-primary" disabled={placedCount === 0 || busy} onclick={openDownload}>
				{#if phase === 'rendering'}
					<Loader2 size={14} class="zn-spin" /> Making PDF…
				{:else}
					<Download size={14} strokeWidth={2.5} /> Download PDF
				{/if}
			</button>
		</div>
	</header>

	<div class="zn-ed-orient">
		<span class="zn-ed-orient-label">Orientation</span>
		<button type="button" class="zn-ed-pill" class:is-on={orientation === 'landscape'} onclick={() => (orientation = 'landscape')}>Landscape</button>
		<button type="button" class="zn-ed-pill" class:is-on={orientation === 'portrait'} onclick={() => (orientation = 'portrait')}>Portrait</button>
		<span class="zn-ed-orient-meta">{PAGE_SIZE_LABEL} · up to {data.maxPages} pages</span>
	</div>

	<div class="zn-ed-body">
		<aside class="zn-ed-rail">
			<div class="zn-ed-rail-head">PAGES {pages.length}/{data.maxPages}</div>
			<div class="zn-ed-rail-scroll">
				{#each pages as page, i (i)}
					{@const thumb = computed[i]}
					{#if page.kind === 'back-cover'}
						<button type="button" class="zn-ed-rail-add" onclick={addPage} disabled={atCap}>
							<Plus size={15} /> <span>Add page</span>
						</button>
					{/if}
					<div class="zn-ed-thumb-wrap" bind:clientWidth={thumbW}>
						<button
							type="button"
							class="zn-ed-thumb"
							bind:this={railThumbs[i]}
							class:is-active={i === activePage}
							style:aspect-ratio={`${thumbGeometry.width} / ${thumbGeometry.height}`}
							onclick={() => (activePage = i)}
							aria-label={pageLabel(page, i)}
							aria-current={i === activePage}
						>
							{#if thumb && geometry && thumbScale > 0}
								<div class="zn-ed-thumb-inner" style:width={`${geometry.width * thumbScale}px`} style:height={`${geometry.height * thumbScale}px`}>
									<ZinePage page={thumb} {geometry} scale={thumbScale} {photoSrc} />
								</div>
							{/if}
							{#if page.kind === 'front-cover' || page.kind === 'back-cover'}
								<span class="zn-ed-thumb-tag">{page.kind === 'front-cover' ? 'FRONT' : 'BACK'}</span>
							{/if}
						</button>
						{#if canDelete(i)}
							<div class="zn-ed-thumb-ops">
								<button type="button" onclick={() => movePage(i, -1)} disabled={!canMove(i, -1)} aria-label="Move page up"><ChevronUp size={13} /></button>
								<button type="button" onclick={() => movePage(i, 1)} disabled={!canMove(i, 1)} aria-label="Move page down"><ChevronDown size={13} /></button>
								<button type="button" class="zn-ed-del" onclick={() => removePage(i)} disabled={contentCount <= 1} aria-label={contentCount <= 1 ? 'A zine needs at least one page' : 'Delete page'}><Trash2 size={13} /></button>
							</div>
						{/if}
					</div>
				{/each}
				{#if !hasBackCover}
					<button type="button" class="zn-ed-rail-add" onclick={addPage} disabled={atCap}><Plus size={15} /> <span>Add page</span></button>
				{/if}
			</div>
		</aside>

		<div class="zn-ed-canvas" bind:this={frameEl}>
			{#if geometry && computed[activePage]}
				{@const spec = pages[activePage]}
				<div class="zn-ed-stage">
					<div class="zn-ed-sheet">
						<ZinePage page={computed[activePage]} {geometry} {scale} {photoSrc} onphotoclick={(id) => openReplace(activePage, slotOfPhoto(activePage, id))} />
					</div>
					{#if spec && spec.photoIds.length === 0}
						<button type="button" class="zn-ed-stage-empty" onclick={openAdd}><ImagePlus size={15} /> Add a photo to this page</button>
					{:else}
						<p class="zn-ed-stage-hint">Click a photo to replace it.</p>
					{/if}
				</div>
			{:else}
				<div class="zn-ed-loading"><Loader2 size={20} class="zn-spin" /></div>
			{/if}
		</div>

		<aside class="zn-ed-insp">
			{#if pages[activePage]}
				{@const p = pages[activePage]}
				{@const kind = p.kind ?? 'content'}
				<div class="zn-ed-insp-title">
					{kind === 'front-cover' ? 'Cover Page' : kind === 'back-cover' ? 'Back Cover' : `Page ${activePage + 1}`}
				</div>

				{#if kind === 'front-cover'}
					<section class="zn-ed-card">
						<div class="zn-ed-card-label">TITLE <span class="zn-ed-req">Required</span></div>
						<input class="zn-ed-input" class:is-missing={!coverTitle} value={p.cover?.title ?? ''} maxlength={120} placeholder="Untitled" oninput={(e) => setCover(activePage, { title: e.currentTarget.value })} />
						<div class="zn-ed-card-sublabel">SUBTITLE</div>
						<input class="zn-ed-input" value={p.cover?.subtitle ?? ''} maxlength={160} placeholder="What is this about?" oninput={(e) => setCover(activePage, { subtitle: e.currentTarget.value })} />
						<div class="zn-ed-card-sublabel">AUTHOR <span class="zn-ed-req">Required</span></div>
						<input class="zn-ed-input" class:is-missing={!coverAuthor} value={p.cover?.author ?? ''} maxlength={120} placeholder="Your name" oninput={(e) => setCover(activePage, { author: e.currentTarget.value })} />
					</section>

					<section class="zn-ed-card">
						<div class="zn-ed-card-label">PHOTO</div>
						{#if p.photoIds.length > 0}
							{@const ph = photoPool[p.photoIds[0]]}
							<div class="zn-ed-chosen">
								{#if ph}<img src={ph.thumb} alt="" />{/if}
								<button type="button" class="zn-ed-chosen-x" onclick={() => removePhoto(activePage, 0)} aria-label="Remove photo"><X size={13} /></button>
							</div>
						{/if}
						<button type="button" class="zn-ed-linkbtn" onclick={openAdd}>
							<Images size={17} /> <span>{p.photoIds.length ? 'Replace photo' : 'Add photo'}</span>
						</button>
						<p class="zn-ed-note">Fills the page edge to edge, cropped to the centre.</p>
						{#if p.photoIds.length > 0}
							<div class="zn-ed-card-sublabel">TEXT COLOUR</div>
							<div class="zn-ed-pills">
								<button type="button" class="zn-ed-pill" class:is-on={(p.cover?.ink ?? 'light') === 'light'} onclick={() => setCover(activePage, { ink: 'light' })}>White</button>
								<button type="button" class="zn-ed-pill" class:is-on={p.cover?.ink === 'dark'} onclick={() => setCover(activePage, { ink: 'dark' })}>Black</button>
							</div>
						{/if}
					</section>
				{:else if kind === 'back-cover'}
					<section class="zn-ed-card">
						<div class="zn-ed-card-label">PHOTO</div>
						{#if p.photoIds.length > 0}
							{@const ph = photoPool[p.photoIds[0]]}
							<div class="zn-ed-chosen">
								{#if ph}<img src={ph.thumb} alt="" />{/if}
								<button type="button" class="zn-ed-chosen-x" onclick={() => removePhoto(activePage, 0)} aria-label="Remove photo"><X size={13} /></button>
							</div>
						{/if}
						<button type="button" class="zn-ed-linkbtn" onclick={openAdd}>
							<Images size={17} /> <span>{p.photoIds.length ? 'Replace photo' : 'Add photo'}</span>
						</button>
					</section>

					<section class="zn-ed-card">
						<div class="zn-ed-card-label">BIO</div>
						<textarea class="zn-ed-input zn-ed-textarea" rows="6" maxlength={1200} placeholder="A short bio, a colophon, thanks, or a closing note." value={p.cover?.body ?? ''} oninput={(e) => setCover(activePage, { body: e.currentTarget.value })}></textarea>
					</section>

					<section class="zn-ed-card">
						<div class="zn-ed-card-label">LINKS</div>
						<p class="zn-ed-note">Printed under your bio, and clickable when the PDF is opened on screen.</p>
						{#each p.cover?.links ?? [] as link, i (i)}
							<div class="zn-ed-linkrow">
								<span class="zn-ed-linkrow-icon">
									{#if link.platform}<PlatformIcon platform={link.platform} size={16} />{:else}<Globe size={16} strokeWidth={2} />{/if}
								</span>
								<span class="zn-ed-linkrow-text"><span class="zn-ed-linkrow-label">{link.label}</span></span>
								<button type="button" class="zn-ed-slot-op zn-ed-del" onclick={() => removeLink(i)} aria-label="Remove link"><X size={14} /></button>
							</div>
						{/each}
						<div class="zn-ed-linkform">
							<select class="zn-ed-input zn-ed-select" bind:value={newLinkPlatform}>
								{#each PLATFORM_OPTIONS as opt (opt.id)}<option value={opt.id}>{opt.label}</option>{/each}
							</select>
							<input class="zn-ed-input" placeholder="Label (e.g. @you.bsky.social)" bind:value={newLinkLabel} maxlength={80} />
							<input class="zn-ed-input" placeholder="https://…" bind:value={newLinkUrl} maxlength={300} />
							<button type="button" class="zn-ed-btn" disabled={!newLinkLabel.trim() || !newLinkUrl.trim()} onclick={addLink}>Add link</button>
						</div>
					</section>
				{:else}
					<section class="zn-ed-card">
						<div class="zn-ed-card-label">PHOTOS</div>
						<button type="button" class="zn-ed-linkbtn" onclick={openAdd} disabled={p.photoIds.length >= SLOTS[p.layout]}>
							<Images size={17} /> <span>Add photo</span>
						</button>
					</section>

					{#each p.photoIds as id, slot (slot)}
						{@const ph = photoPool[id]}
						<section class="zn-ed-card">
							<div class="zn-ed-photo-head">
								{#if ph}<img src={ph.thumb} alt="" class="zn-ed-photo-thumb" />{/if}
								<span class="zn-ed-photo-n">Photo {slot + 1}</span>
								<button type="button" class="zn-ed-slot-op" onclick={() => openReplace(activePage, slot)} aria-label="Replace photo"><Replace size={14} /></button>
								<button type="button" class="zn-ed-slot-op zn-ed-del" onclick={() => removePhoto(activePage, slot)} aria-label="Remove photo"><X size={14} /></button>
							</div>
							<textarea class="zn-ed-input zn-ed-cap" rows="4" maxlength={400} placeholder="Caption" value={p.captions?.[slot] ?? ''} oninput={(e) => setCaption(activePage, slot, e.currentTarget.value)}></textarea>
						</section>
					{/each}

					<section class="zn-ed-card zn-ed-card-design">
						<div class="zn-ed-card-label">Design</div>
						<div class="zn-ed-group">
							<div class="zn-ed-card-sublabel">Columns</div>
							<div class="zn-ed-pills">
								{#each [['one', '1'], ['two', '2'], ['three', '3']] as [id, label] (id)}
									<button type="button" class="zn-ed-numpill" class:is-on={p.layout === id} onclick={() => setLayout(activePage, id as PageLayout)}>{label}</button>
								{/each}
							</div>
						</div>
					</section>
				{/if}
			{/if}

			{#if layoutError}<p class="zn-ed-error">{layoutError}</p>{/if}
			{#if lowDpiCount > 0}
				<p class="zn-ed-warn"><AlertTriangle size={14} /> {lowDpiCount} {lowDpiCount === 1 ? 'photo is' : 'photos are'} below 200 DPI at this size and will look soft in print.</p>
			{/if}
		</aside>
	</div>
</div>

{#if picker}
	<PhotoPicker
		{postPhotos}
		{postsCursor}
		profilePhoto={data.profilePhoto}
		mode={picker.mode}
		{placedIds}
		onpick={handlePick}
		onclose={() => (picker = null)}
	/>
{/if}

<!-- Download dialog: choose a quality, wait, done, or it broke. -->
{#if phase === 'choosing' || phase === 'rendering' || phase === 'done' || phase === 'failed'}
	<div class="zn-pub" role="dialog" aria-modal="true" aria-live="polite">
		<div class="zn-pub-card">
			{#if phase === 'choosing'}
				<h2 class="zn-pub-title">Download your zine</h2>
				<p class="zn-pub-note">{pages.length} page{pages.length === 1 ? '' : 's'} · {PAGE_SIZE_LABEL} · {orientation}</p>
				<div class="zn-q">
					{#each QUALITY_PRESETS as p (p.id)}
						{@const cost = costs[p.id]}
						<button type="button" class="zn-q-opt" class:is-on={quality === p.id} aria-pressed={quality === p.id} onclick={() => (quality = p.id)}>
							<span class="zn-q-head"><span class="zn-q-name">{p.label}</span><span class="zn-q-dpi">{p.dpi} DPI</span></span>
							<span class="zn-q-blurb">{p.blurb}</span>
							<span class="zn-q-cost">{#if cost}{formatBytes(cost.bytes)} · {formatDuration(cost.seconds)}{:else}Sizing…{/if}</span>
						</button>
					{/each}
				</div>
				<p class="zn-pub-privacy">Made when you ask for it and sent straight to your device. We keep no copy of it.</p>
				<div class="zn-pub-actions">
					<button type="button" class="zn-ed-btn" onclick={dismissDownload}>Cancel</button>
					<button type="button" class="zn-ed-btn zn-ed-btn-primary" onclick={downloadZine}>
						<Download size={14} strokeWidth={2.5} /> Download{chosenCost ? ` (${formatBytes(chosenCost.bytes)})` : ''}
					</button>
				</div>
			{:else if phase === 'done' && lastDownload}
				<Check size={28} strokeWidth={1.5} class="zn-pub-icon" />
				<h2 class="zn-pub-title">Saved to your device</h2>
				<p class="zn-pub-note">{lastDownload.name} · {lastDownload.pages} page{lastDownload.pages === 1 ? '' : 's'} · {formatBytes(lastDownload.bytes)} at {lastDownload.dpi} DPI</p>
				<p class="zn-pub-note">Check your downloads folder. Save it as a draft to reopen and print another copy later.</p>
				<div class="zn-pub-actions">
					<a class="zn-ed-btn" href={backHref}>Back to my zines</a>
					<button type="button" class="zn-ed-btn zn-ed-btn-primary" onclick={dismissDownload}>Keep editing</button>
				</div>
			{:else if phase === 'failed'}
				<AlertTriangle size={28} strokeWidth={1.5} class="zn-pub-icon-warn" />
				<h2 class="zn-pub-title">That did not work</h2>
				<p class="zn-pub-note">{genError}</p>
				<p class="zn-pub-note">Your zine is still open here. Save it as a draft before closing this window.</p>
				<div class="zn-pub-actions">
					<button type="button" class="zn-ed-btn" onclick={dismissDownload}>Back to editing</button>
					<button type="button" class="zn-ed-btn zn-ed-btn-primary" onclick={downloadZine}>Try again</button>
				</div>
			{:else}
				<Loader2 size={28} class="zn-spin zn-pub-icon" />
				<h2 class="zn-pub-title">Making your PDF</h2>
				<p class="zn-pub-note">{presetFor(quality).dpi} DPI{#if chosenCost}· {formatDuration(chosenCost.seconds)}{/if}</p>
				<p class="zn-pub-keep">Keep this window open.</p>
				<div class="zn-pub-actions"><button type="button" class="zn-ed-btn" onclick={cancelRender}>Cancel</button></div>
			{/if}
		</div>
	</div>
{/if}

<!-- Publish dialog: render a compressed copy, upload it to the author's PDS. -->
{#if publishPhase !== 'idle'}
	<div class="zn-pub" role="dialog" aria-modal="true" aria-live="polite">
		<div class="zn-pub-card">
			{#if publishPhase === 'done' && publishedLink}
				<Check size={28} strokeWidth={1.5} class="zn-pub-icon" />
				<h2 class="zn-pub-title">Published to your PDS</h2>
				<p class="zn-pub-note">{formatBytes(publishedLink.bytes)}. Anyone with the link below can view it — repo records are public.</p>
				<a class="zn-pub-link" href={publishedLink.url} target="_blank" rel="noopener noreferrer">
					<ExternalLink size={14} /> View the file
				</a>
				<div class="zn-pub-actions">
					<a class="zn-ed-btn" href={backHref}>Back to my zines</a>
					<button type="button" class="zn-ed-btn zn-ed-btn-primary" onclick={dismissPublish}>Keep editing</button>
				</div>
			{:else if publishPhase === 'failed'}
				<AlertTriangle size={28} strokeWidth={1.5} class="zn-pub-icon-warn" />
				<h2 class="zn-pub-title">Publishing failed</h2>
				<p class="zn-pub-note">{publishError}</p>
				<p class="zn-pub-note">Your zine is still open here. Save it as a draft before closing this window.</p>
				<div class="zn-pub-actions">
					<button type="button" class="zn-ed-btn" onclick={dismissPublish}>Back to editing</button>
					<button type="button" class="zn-ed-btn zn-ed-btn-primary" onclick={openPublish}>Try again</button>
				</div>
			{:else}
				<Loader2 size={28} class="zn-spin zn-pub-icon" />
				<h2 class="zn-pub-title">{publishPhase === 'uploading' ? 'Uploading to your PDS' : 'Rendering a compressed copy'}</h2>
				<p class="zn-pub-note">{COMPRESSED_PRESET.dpi} DPI, sized to fit a PDS upload.</p>
				<p class="zn-pub-keep">Keep this window open.</p>
			{/if}
		</div>
	</div>
{/if}

<style>
	.zn-ed {
		--zn-gutter: 24px;
		position: fixed; inset: 0; z-index: 60;
		display: flex; flex-direction: column;
		background: var(--c-surface-muted);
	}

	.zn-ed-bar {
		flex-shrink: 0;
		display: flex; align-items: center; justify-content: space-between;
		gap: 1rem; padding: 0.75rem var(--zn-gutter);
		background: var(--c-surface);
		border-bottom: 1px solid var(--c-surface-border);
	}
	.zn-ed-back {
		display: inline-flex; align-items: center; gap: 0.5rem;
		color: var(--c-text-primary); text-decoration: none;
		font-size: 0.875rem; font-weight: 700;
	}
	.zn-ed-bar-actions { display: flex; align-items: center; gap: 0.5rem; }
	.zn-ed-bar-note { display: inline-flex; color: var(--c-text-muted); }
	.zn-ed-saved { align-items: center; gap: 5px; font-size: 0.8125rem; font-weight: 600; color: var(--c-text-secondary); }
	.zn-ed-bar-error { font-size: 0.78rem; color: #e5484d; max-width: 38ch; line-height: 1.35; text-align: right; }
	.zn-ed-btn {
		display: inline-flex; align-items: center; gap: 0.4rem;
		padding: 0.625rem 1.125rem; border-radius: 33px;
		font-size: 0.875rem; font-weight: 500; line-height: 1;
		background: var(--c-surface-elevated); color: var(--c-text-secondary);
		border: 1px solid var(--c-surface-border); cursor: pointer;
		text-decoration: none;
	}
	.zn-ed-btn:hover { border-color: var(--c-input-border); }
	.zn-ed-btn-primary { background: var(--c-brand); color: var(--c-brand-contrast); border-color: transparent; font-weight: 700; }
	.zn-ed-btn-primary:hover { border-color: transparent; opacity: 0.92; }
	.zn-ed-btn:disabled { opacity: 0.5; cursor: not-allowed; }

	.zn-pub {
		position: fixed; inset: 0; z-index: 60;
		display: grid; place-items: center;
		padding: 24px;
		background: color-mix(in srgb, var(--c-bg) 88%, transparent);
		backdrop-filter: blur(6px);
	}
	.zn-pub-card {
		display: flex; flex-direction: column; align-items: center;
		gap: 10px; text-align: center;
		max-width: 420px; width: 100%;
		padding: 32px 28px;
		background: var(--c-surface-elevated);
		border: 1px solid var(--c-surface-border);
		border-radius: 16px;
		box-shadow: 0 12px 40px rgba(0, 0, 0, 0.16);
	}
	:global(.zn-pub-icon) { color: var(--c-brand-text); }
	:global(.zn-pub-icon-warn) { color: var(--c-text-secondary); }
	.zn-pub-title { font-size: 1.0625rem; font-weight: 700; color: var(--c-text-primary); }
	.zn-pub-note { font-size: 0.875rem; color: var(--c-text-secondary); line-height: 1.5; }
	.zn-pub-keep { margin-top: 4px; font-size: 0.8125rem; font-weight: 600; color: var(--c-text-primary); }
	.zn-pub-link {
		display: inline-flex; align-items: center; gap: 0.4rem;
		font-size: 0.875rem; font-weight: 600; color: var(--c-brand-text);
		text-decoration: none;
	}
	.zn-pub-link:hover { text-decoration: underline; }
	.zn-pub-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; margin-top: 8px; }
	.zn-pub-privacy {
		width: 100%; margin-top: 2px; padding-top: 12px;
		border-top: 1px solid var(--c-surface-border);
		font-size: 0.75rem; line-height: 1.5; color: var(--c-text-muted);
	}

	.zn-q { display: flex; flex-direction: column; gap: 8px; width: 100%; margin: 6px 0 2px; }
	.zn-q-opt {
		display: grid; grid-template-columns: 1fr auto; gap: 2px 12px;
		width: 100%; padding: 11px 13px; text-align: left;
		background: var(--c-surface); border: 1px solid var(--c-surface-border);
		border-radius: 12px; cursor: pointer;
		transition: border-color 0.12s ease, background 0.12s ease;
	}
	.zn-q-opt:hover { border-color: var(--c-text-muted); }
	.zn-q-opt.is-on { border-color: var(--c-brand); background: color-mix(in srgb, var(--c-brand) 7%, var(--c-surface)); }
	.zn-q-head { grid-column: 1; display: flex; align-items: baseline; gap: 7px; }
	.zn-q-name { font-size: 0.875rem; font-weight: 650; color: var(--c-text-primary); }
	.zn-q-dpi { font-size: 0.6875rem; font-weight: 600; color: var(--c-text-muted); font-variant-numeric: tabular-nums; }
	.zn-q-blurb { grid-column: 1; font-size: 0.75rem; line-height: 1.45; color: var(--c-text-secondary); }
	.zn-q-cost {
		grid-column: 2; grid-row: 1 / span 2; align-self: center; text-align: right;
		font-size: 0.75rem; font-weight: 600; color: var(--c-text-secondary);
		font-variant-numeric: tabular-nums; white-space: nowrap;
	}
	.zn-q-opt.is-on .zn-q-cost { color: var(--c-text-primary); }

	.zn-ed-orient { flex-shrink: 0; display: flex; align-items: center; gap: 10px; padding: 14px var(--zn-gutter); border-bottom: 1px solid var(--c-surface-border); }
	.zn-ed-orient-label { font-size: 12px; font-weight: 700; color: var(--c-text-secondary); }
	.zn-ed-orient-meta { margin-left: 4px; font-size: 12px; color: var(--c-text-muted); }
	.zn-ed-pill {
		padding: 10px 16px; border-radius: 35px; font-size: 12px; font-weight: 700; line-height: 1;
		background: var(--c-surface-elevated); color: var(--c-text-muted);
		border: 1px solid transparent; cursor: pointer;
	}
	.zn-ed-pill:hover { color: var(--c-text-primary); }
	.zn-ed-pill.is-on { background: var(--c-text-primary); color: var(--c-surface); }

	.zn-ed-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 146px minmax(0, 1fr) 320px; gap: var(--zn-gutter); padding: var(--zn-gutter); }
	.zn-ed-rail, .zn-ed-insp { background: var(--c-surface-elevated); border-radius: 12px; min-height: 0; }
	.zn-ed-canvas { min-height: 0; }

	.zn-ed-rail { display: flex; flex-direction: column; padding: 24px 20px 0; }
	.zn-ed-rail-head { flex-shrink: 0; font-size: 12px; font-weight: 700; color: var(--c-text-primary); margin-bottom: 6px; padding-left: 4px; }
	.zn-ed-rail-scroll { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; padding: 4px 4px 24px; }

	.zn-ed-rail-scroll, .zn-ed-insp { scrollbar-width: thin; scrollbar-color: transparent transparent; transition: scrollbar-color 0.2s ease; }
	.zn-ed-rail-scroll:hover, .zn-ed-rail-scroll:focus-within, .zn-ed-insp:hover, .zn-ed-insp:focus-within { scrollbar-color: var(--c-surface-border) transparent; }
	.zn-ed-rail-scroll::-webkit-scrollbar, .zn-ed-insp::-webkit-scrollbar { width: 8px; }
	.zn-ed-rail-scroll::-webkit-scrollbar-track, .zn-ed-insp::-webkit-scrollbar-track { background: transparent; }
	.zn-ed-rail-scroll::-webkit-scrollbar-thumb, .zn-ed-insp::-webkit-scrollbar-thumb { background: transparent; border-radius: 4px; transition: background 0.2s ease; }
	.zn-ed-rail-scroll:hover::-webkit-scrollbar-thumb, .zn-ed-insp:hover::-webkit-scrollbar-thumb { background: var(--c-surface-border); }
	.zn-ed-rail-scroll::-webkit-scrollbar-thumb:hover, .zn-ed-insp::-webkit-scrollbar-thumb:hover { background: var(--c-text-muted); }

	.zn-ed-thumb-wrap { position: relative; flex-shrink: 0; }
	.zn-ed-thumb {
		display: flex; align-items: center; justify-content: center;
		width: 100%; padding: 0; background: #fff; border-radius: 8px;
		box-shadow: 0 0 0 1px var(--c-surface-border), 0 1px 3px rgba(0, 0, 0, 0.10);
		cursor: pointer; position: relative; transition: box-shadow 0.12s ease;
	}
	.zn-ed-thumb:hover:not(.is-active) { box-shadow: 0 0 0 1px var(--c-text-secondary), 0 2px 6px rgba(0, 0, 0, 0.13); }
	.zn-ed-thumb.is-active { box-shadow: 0 0 0 3px var(--c-brand), 0 2px 8px rgba(0, 0, 0, 0.14); }
	.zn-ed-thumb-inner { position: relative; overflow: hidden; border-radius: 8px; pointer-events: none; }
	.zn-ed-thumb-tag { position: absolute; left: 4px; bottom: 4px; font-size: 8px; font-weight: 700; letter-spacing: 0.06em; padding: 2px 4px; border-radius: 3px; background: rgba(0, 0, 0, 0.62); color: #fff; }
	.zn-ed-thumb-ops { position: absolute; top: 4px; right: 4px; display: none; gap: 1px; padding: 2px; border-radius: 6px; background: var(--c-surface-elevated); box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16); }
	.zn-ed-thumb-wrap:hover .zn-ed-thumb-ops, .zn-ed-thumb-wrap:focus-within .zn-ed-thumb-ops { display: flex; }
	.zn-ed-thumb-ops button { display: flex; padding: 3px; border: none; border-radius: 4px; background: none; cursor: pointer; color: var(--c-text-muted); }
	.zn-ed-thumb-ops button:hover:not(:disabled) { background: var(--c-surface-muted); color: var(--c-text-primary); }
	.zn-ed-thumb-ops button:disabled { opacity: 0.3; cursor: not-allowed; }
	.zn-ed-del:hover:not(:disabled) { color: #e5484d !important; }
	.zn-ed-rail-add {
		flex-shrink: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
		padding: 14px 8px; border-radius: 8px; border: 1px dashed var(--c-surface-border);
		background: none; cursor: pointer; font-size: 11px; font-weight: 600; color: var(--c-text-muted);
	}
	.zn-ed-rail-add:hover:not(:disabled) { border-color: var(--c-brand-text); color: var(--c-brand-text); }
	.zn-ed-rail-add:disabled { opacity: 0.45; cursor: not-allowed; }

	.zn-ed-canvas { overflow: hidden; padding: 16px; display: flex; align-items: center; justify-content: center; }
	.zn-ed-stage { display: flex; flex-direction: column; align-items: center; gap: 14px; min-height: 0; }
	.zn-ed-sheet { border-radius: 4px; overflow: hidden; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.08), 0 8px 28px rgba(0, 0, 0, 0.14); }
	.zn-ed-stage-hint { margin: 0; font-size: 0.75rem; color: var(--c-text-muted); }
	.zn-ed-stage-empty {
		display: inline-flex; align-items: center; gap: 0.4rem;
		border: 1px dashed var(--c-surface-border); border-radius: 10px;
		background: none; cursor: pointer; padding: 0.5rem 0.9rem;
		font-size: 0.82rem; color: var(--c-text-secondary);
	}
	.zn-ed-stage-empty:hover { border-color: var(--c-brand-text); color: var(--c-brand-text); }
	.zn-ed-loading { display: grid; place-items: center; padding: 4rem; color: var(--c-text-muted); }

	.zn-ed-insp { overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
	.zn-ed-insp-title { font-size: 12px; font-weight: 700; color: var(--c-text-primary); padding: 2px 0 0; }
	.zn-ed-card {
		padding: 12px; border-radius: 8px; background: var(--c-surface-elevated);
		box-shadow: 0 0 12px rgba(0, 0, 0, 0.05); border: 1px solid var(--c-surface-border);
		display: flex; flex-direction: column; gap: 10px;
	}
	.zn-ed-card-design { gap: 20px; }
	.zn-ed-card-label { display: flex; align-items: center; gap: 0.35rem; font-size: 12px; font-weight: 700; color: var(--c-text-primary); }
	.zn-ed-card-sublabel { font-size: 12px; font-weight: 700; color: var(--c-text-muted); }
	.zn-ed-group { display: flex; flex-direction: column; gap: 10px; }
	.zn-ed-note { margin: 0; font-size: 0.72rem; line-height: 1.45; color: var(--c-text-muted); }
	.zn-ed-error { margin: 0; font-size: 0.78rem; color: #e5484d; }
	.zn-ed-warn { display: flex; align-items: flex-start; gap: 0.4rem; margin: 0; font-size: 0.72rem; color: var(--c-text-secondary); line-height: 1.45; }

	.zn-ed-input {
		width: 100%; min-height: 42px; padding: 6px 12px; font: inherit; font-size: 0.875rem; font-weight: 500;
		background: var(--c-surface-elevated); color: var(--c-text-primary);
		border: 1px solid var(--c-input-border); border-radius: 6px;
	}
	.zn-ed-input:focus { outline: none; border-color: var(--c-brand-text); }
	.zn-ed-input::placeholder { color: var(--c-text-muted); font-weight: 400; }
	.zn-ed-input.is-missing { border-style: dashed; }
	.zn-ed-req { float: right; font-size: 10px; font-weight: 600; letter-spacing: 0; color: var(--c-text-muted); text-transform: none; }
	.zn-ed-textarea, .zn-ed-cap { min-height: 0; padding: 10px 12px; resize: vertical; line-height: 1.5; }
	.zn-ed-select { cursor: pointer; }

	.zn-ed-linkbtn {
		display: flex; align-items: center; gap: 10px; width: 100%; min-height: 42px; padding: 6px 12px;
		background: none; border: 1px solid var(--c-input-border); border-radius: 6px;
		cursor: pointer; text-align: left; font-size: 0.875rem; font-weight: 700; color: var(--c-brand-text);
	}
	.zn-ed-linkbtn:hover:not(:disabled) { border-color: var(--c-brand-text); }
	.zn-ed-linkbtn:disabled { opacity: 0.45; cursor: not-allowed; }

	.zn-ed-linkrow { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 34px; }
	.zn-ed-linkrow-icon { display: flex; color: var(--c-text-muted); flex-shrink: 0; }
	.zn-ed-linkrow-text { flex: 1; min-width: 0; }
	.zn-ed-linkrow-label { display: block; font-size: 0.875rem; font-weight: 600; color: var(--c-text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.zn-ed-linkform { display: flex; flex-direction: column; gap: 6px; padding-top: 4px; border-top: 1px solid var(--c-surface-border); }

	.zn-ed-pills { display: flex; flex-wrap: wrap; gap: 10px; }
	.zn-ed-numpill {
		min-width: 32px; padding: 8px 12px; border-radius: 32px; font-size: 12px; font-weight: 700; line-height: 14px;
		background: var(--c-surface-muted); color: var(--c-text-primary); border: none; cursor: pointer;
	}
	.zn-ed-numpill.is-on { background: var(--c-text-primary); color: var(--c-surface); }

	.zn-ed-chosen { position: relative; width: 100%; }
	.zn-ed-chosen img { width: 100%; aspect-ratio: 3 / 2; object-fit: cover; border-radius: 6px; display: block; }
	.zn-ed-chosen-x { position: absolute; top: 6px; right: 6px; display: flex; padding: 4px; border: none; border-radius: 999px; background: rgba(0, 0, 0, 0.6); color: #fff; cursor: pointer; }

	.zn-ed-photo-head { display: flex; align-items: center; gap: 10px; }
	.zn-ed-photo-thumb { width: 34px; height: 34px; border-radius: 6px; object-fit: cover; flex-shrink: 0; }
	.zn-ed-photo-n { flex: 1; font-size: 0.9rem; font-weight: 600; color: var(--c-text-primary); }

	.zn-ed-slot-op { display: flex; border: none; background: none; cursor: pointer; padding: 0.3rem; border-radius: 6px; color: var(--c-text-muted); }
	.zn-ed-slot-op:hover { background: var(--c-surface-muted); color: var(--c-text-primary); }

	.zn-ed-toosmall { display: none; }
	@media (max-width: 1100px) {
		.zn-ed { display: none; }
		.zn-ed-toosmall {
			position: fixed; inset: 0; z-index: 60; display: flex; flex-direction: column;
			align-items: center; justify-content: center; gap: 0.75rem; padding: 2rem 1.75rem; text-align: center;
			background: var(--c-surface-muted); color: var(--c-text-muted);
		}
		.zn-ed-toosmall h1 { margin: 0.25rem 0 0; font-size: 1.05rem; font-weight: 600; color: var(--c-text-primary); }
		.zn-ed-toosmall p { margin: 0; font-size: 0.875rem; line-height: 1.55; max-width: 34ch; }
		.zn-ed-toosmall-back { display: inline-flex; align-items: center; gap: 0.4rem; margin-top: 0.5rem; font-size: 0.85rem; color: var(--c-text-secondary); text-decoration: none; }
	}

	:global(.zn-spin) { animation: zn-spin 1s linear infinite; }
	@keyframes zn-spin { to { transform: rotate(360deg); } }
</style>

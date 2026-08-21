<script lang="ts">
	/**
	 * Zine editor — basic version.
	 *
	 * Flow: pick photos from your own posts -> auto-arrange them into pages
	 * (front cover, N content pages, back cover) -> edit title/captions ->
	 * download a high-res PDF or publish a compressed copy to your PDS.
	 *
	 * The preview renders the SAME Page[] the PDF renderer consumes
	 * (/api/zine/layout), so what's on screen is what gets printed.
	 */
	import { authSession } from '$lib/stores/auth.js';
	import { getSharedAgent, checkSessionHealth } from '$lib/agentSingleton.js';
	import { saveZineDraft, publishZine } from '$lib/zine/publish.js';
	import {
		QUALITY_PRESETS, DEFAULT_QUALITY, COMPRESSED_PRESET, presetFor, formatBytes,
	} from '$lib/zine/quality.js';
	import ZinePage from '$lib/zine/ZinePage.svelte';
	import { SLOTS, suggestPages, pageFor, type PageLayout, type Orientation } from '$lib/zine/layout.js';
	import type { ZineDoc, ZinePageSpec, ZinePhoto, LayoutResponse } from '$lib/zine/types.js';

	let { data } = $props();

	let photoPool = $state<Record<string, ZinePhoto>>(
		Object.fromEntries((data.photos as ZinePhoto[]).map((p) => [p.id, p])),
	);
	let photosCursor = $state<string | null>(data.photosCursor);
	let loadingMore = $state(false);

	async function loadMorePhotos() {
		if (!photosCursor || loadingMore) return;
		loadingMore = true;
		try {
			const res = await fetch(`/api/zine/photos?cursor=${encodeURIComponent(photosCursor)}`);
			if (res.ok) {
				const body = await res.json();
				for (const p of body.photos as ZinePhoto[]) photoPool[p.id] = p;
				photosCursor = body.cursor;
			}
		} finally {
			loadingMore = false;
		}
	}

	// ── Document state ────────────────────────────────────────────────────────
	const existing = data.existing as { rkey: string; doc: ZineDoc } | null;
	let rkey = $state<string | undefined>(existing?.rkey);
	let title = $state(existing?.doc?.pages?.find((p) => p.kind === 'front-cover')?.cover?.title ?? '');
	let author = $state(
		existing?.doc?.pages?.find((p) => p.kind === 'front-cover')?.cover?.author ?? (data.viewerName ?? ''),
	);
	let backBody = $state(existing?.doc?.pages?.find((p) => p.kind === 'back-cover')?.cover?.body ?? '');
	let orientation = $state<Orientation>(existing?.doc?.orientation ?? 'landscape');
	let contentPages = $state<ZinePageSpec[]>(
		existing?.doc?.pages?.filter((p) => (p.kind ?? 'content') === 'content') ?? [],
	);

	let perPage = $state<PageLayout>('one');
	let selected = $state<string[]>([]);

	function toggleSelect(id: string) {
		selected = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
	}

	function addSelectedAsPages() {
		if (selected.length === 0) return;
		const photos = selected.map((id) => photoPool[id]).filter(Boolean);
		// suggestPages works in the layout engine's PageSpec shape (photos:
		// PhotoInput[]); convert to the wire ZinePageSpec shape (photoIds:
		// string[]) the editor and the API exchange.
		const specs = suggestPages(photos, SLOTS[perPage] as 1 | 2 | 3, { preserveOrder: true });
		const newPages: ZinePageSpec[] = specs.map((s) => ({
			kind: 'content',
			layout: s.layout,
			photoIds: s.photos.map((p) => p.id),
		}));
		contentPages = [...contentPages, ...newPages];
		selected = [];
	}

	function removePage(i: number) {
		contentPages = contentPages.filter((_, idx) => idx !== i);
	}

	function movePage(i: number, dir: -1 | 1) {
		const j = i + dir;
		if (j < 0 || j >= contentPages.length) return;
		const next = [...contentPages];
		[next[i], next[j]] = [next[j], next[i]];
		contentPages = next;
	}

	const doc = $derived<ZineDoc>({
		title,
		orientation,
		pages: [
			{
				kind: 'front-cover', layout: 'one', photoIds: [],
				cover: { title, author, ink: 'light' },
			},
			...contentPages,
			{
				kind: 'back-cover', layout: 'one', photoIds: [],
				cover: { body: backBody },
			},
		],
	});

	// ── Live layout preview ──────────────────────────────────────────────────
	let layout = $state<LayoutResponse | null>(null);
	let layoutError = $state<string | null>(null);

	$effect(() => {
		const snapshot = doc;
		const photos = Object.values(photoPool).map((p) => ({ id: p.id, width: p.width, height: p.height }));
		const timer = setTimeout(async () => {
			try {
				const res = await fetch('/api/zine/layout', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ doc: snapshot, photos }),
				});
				if (!res.ok) { layoutError = 'Could not lay out this zine.'; return; }
				layout = await res.json();
				layoutError = null;
			} catch {
				layoutError = 'Could not lay out this zine.';
			}
		}, 250);
		return () => clearTimeout(timer);
	});

	const geometry = $derived(layout?.geometry ?? pageFor(orientation));
	const previewScale = $derived(320 / Math.max(geometry.width, geometry.height));
	const photoSrc = $derived(Object.fromEntries(Object.entries(photoPool).map(([id, p]) => [id, p.thumb])));

	// ── Actions ───────────────────────────────────────────────────────────────
	let status = $state<string | null>(null);
	let busy = $state(false);

	function renderPhotoRefs() {
		return Object.values(photoPool).map((p) => ({
			id: p.id, width: p.width, height: p.height, did: p.did, cid: p.cid,
		}));
	}

	async function withAgent<T>(fn: (agent: NonNullable<Awaited<ReturnType<typeof getSharedAgent>>>) => Promise<T>) {
		const did = $authSession?.did;
		if (!did) { status = 'Sign in to continue.'; return; }
		const healthy = await checkSessionHealth(did);
		if (!healthy) { status = 'Your session expired. Sign in again.'; return; }
		const agent = await getSharedAgent(did);
		if (!agent) { status = 'Sign in to continue.'; return; }
		return fn(agent);
	}

	async function saveDraft() {
		busy = true; status = 'Saving…';
		try {
			await withAgent(async (agent) => {
				const res = await saveZineDraft(agent, doc, rkey);
				rkey = res.rkey;
				status = 'Draft saved.';
			});
		} catch (err) {
			status = err instanceof Error ? err.message : 'Could not save.';
		} finally {
			busy = false;
		}
	}

	let quality = $state(DEFAULT_QUALITY);

	async function download() {
		busy = true; status = 'Rendering…';
		try {
			const preset = presetFor(quality);
			const res = await fetch('/api/zine/generate', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ doc, photos: renderPhotoRefs(), dpi: preset.dpi, jpegQuality: preset.jpegQuality }),
			});
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? 'Render failed.');
			const body = await res.json();
			const bytes = Uint8Array.from(atob(body.pdf), (c) => c.charCodeAt(0));
			const blob = new Blob([bytes], { type: 'application/pdf' });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = `${(title || 'zine').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pdf`;
			a.click();
			URL.revokeObjectURL(url);
			status = `Downloaded (${formatBytes(body.bytes)}, ${body.dpi} DPI).`;
		} catch (err) {
			status = err instanceof Error ? err.message : 'Could not render.';
		} finally {
			busy = false;
		}
	}

	async function publish() {
		busy = true; status = 'Rendering compressed copy…';
		try {
			const res = await fetch('/api/zine/generate', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					doc, photos: renderPhotoRefs(),
					dpi: COMPRESSED_PRESET.dpi, jpegQuality: COMPRESSED_PRESET.jpegQuality,
				}),
			});
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? 'Render failed.');
			const body = await res.json();
			const pdf = Uint8Array.from(atob(body.pdf), (c) => c.charCodeAt(0));

			status = 'Publishing to your PDS…';
			await withAgent(async (agent) => {
				const result = await publishZine(agent, {
					doc, pdf, pages: body.pages, photoCount: body.photoCount, renderedDpi: body.dpi, rkey,
				});
				rkey = result.rkey;
				status = `Published (${formatBytes(body.bytes)}).`;
			});
		} catch (err) {
			status = err instanceof Error ? err.message : 'Could not publish.';
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head><title>{title || 'New zine'}</title></svelte:head>

<div class="max-w-6xl mx-auto px-4 py-6 grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-8">
	<div>
		<div class="grid grid-cols-2 gap-3 mb-4">
			<input bind:value={title} placeholder="Title" class="px-3 py-2 rounded-lg border bg-transparent" style="border-color: var(--c-border)" />
			<input bind:value={author} placeholder="Author" class="px-3 py-2 rounded-lg border bg-transparent" style="border-color: var(--c-border)" />
		</div>
		<div class="flex items-center gap-3 mb-4 text-sm">
			<label><input type="radio" bind:group={orientation} value="landscape" /> Landscape</label>
			<label><input type="radio" bind:group={orientation} value="portrait" /> Portrait</label>
		</div>
		<textarea
			bind:value={backBody}
			placeholder="Back cover note (bio, thanks, colophon…)"
			rows="2"
			class="w-full px-3 py-2 rounded-lg border bg-transparent mb-6"
			style="border-color: var(--c-border)"
		></textarea>

		<h2 class="font-medium mb-2">Your photos</h2>
		<div class="grid grid-cols-6 gap-2 mb-2">
			{#each Object.values(photoPool) as p (p.id)}
				<button
					type="button"
					onclick={() => toggleSelect(p.id)}
					class="relative aspect-square rounded overflow-hidden border-2"
					style:border-color={selected.includes(p.id) ? 'var(--c-brand)' : 'transparent'}
				>
					<img src={p.thumb} alt="" class="w-full h-full object-cover" />
				</button>
			{/each}
		</div>
		{#if photosCursor}
			<button onclick={loadMorePhotos} disabled={loadingMore} class="text-sm underline mb-4">
				{loadingMore ? 'Loading…' : 'Load more'}
			</button>
		{/if}

		<div class="flex items-center gap-3 mb-6 text-sm">
			<span>{selected.length} selected</span>
			<select bind:value={perPage} class="border rounded px-2 py-1 bg-transparent" style="border-color: var(--c-border)">
				<option value="one">1 per page</option>
				<option value="two">2 per page</option>
				<option value="three">3 per page</option>
			</select>
			<button
				onclick={addSelectedAsPages}
				disabled={selected.length === 0}
				class="px-3 py-1.5 rounded-lg text-white disabled:opacity-50"
				style="background: var(--c-brand)"
			>
				Add as pages
			</button>
		</div>

		<h2 class="font-medium mb-2">Pages ({contentPages.length})</h2>
		<ul class="space-y-2 mb-8">
			{#each contentPages as p, i (i)}
				<li class="flex items-center justify-between text-sm border rounded-lg px-3 py-2" style="border-color: var(--c-border)">
					<span>Page {i + 1} · {p.layout} · {p.photoIds.length} photo{p.photoIds.length === 1 ? '' : 's'}</span>
					<span class="flex items-center gap-2">
						<button onclick={() => movePage(i, -1)} disabled={i === 0} class="disabled:opacity-30">↑</button>
						<button onclick={() => movePage(i, 1)} disabled={i === contentPages.length - 1} class="disabled:opacity-30">↓</button>
						<button onclick={() => removePage(i)} class="text-red-500">Remove</button>
					</span>
				</li>
			{/each}
		</ul>

		<div class="flex flex-wrap items-center gap-3">
			<button onclick={saveDraft} disabled={busy} class="px-4 py-2 rounded-lg border disabled:opacity-50" style="border-color: var(--c-border)">
				Save draft
			</button>
			<select bind:value={quality} class="border rounded-lg px-2 py-2 bg-transparent" style="border-color: var(--c-border)">
				{#each QUALITY_PRESETS as q (q.id)}
					<option value={q.id}>{q.label} ({q.dpi} DPI)</option>
				{/each}
			</select>
			<button onclick={download} disabled={busy} class="px-4 py-2 rounded-lg text-white disabled:opacity-50" style="background: var(--c-brand)">
				Download PDF
			</button>
			<button onclick={publish} disabled={busy} class="px-4 py-2 rounded-lg border disabled:opacity-50" style="border-color: var(--c-border)">
				Publish to my PDS
			</button>
		</div>
		{#if status}<p class="mt-3 text-sm" style="color: var(--c-text-muted)">{status}</p>{/if}
		{#if layoutError}<p class="mt-1 text-sm text-red-500">{layoutError}</p>{/if}
	</div>

	<div class="lg:sticky lg:top-6 self-start space-y-4 overflow-y-auto max-h-[85vh]">
		<h2 class="font-medium">Preview</h2>
		{#if layout}
			{#each layout.pages as pg (pg.index)}
				<ZinePage page={pg} geometry={layout.geometry} scale={previewScale} {photoSrc} />
			{/each}
		{:else}
			<p class="text-sm" style="color: var(--c-text-muted)">Add a title and at least one page to preview.</p>
		{/if}
	</div>
</div>

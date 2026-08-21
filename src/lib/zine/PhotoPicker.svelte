<script lang="ts">
	/**
	 * Photo picker for the zine editor.
	 *
	 * One source of truth for photos: the author's own posts, paginated from
	 * their PDS (/api/zine/photos). Their profile picture is offered as a
	 * second, single-item source when one is available — a back cover
	 * commonly wants the author's own portrait, and that lives on the
	 * profile, not in any post.
	 *
	 * The picker is a pure chooser: it reports the photos it was given back
	 * to the editor and holds no document state.
	 */
	import { Loader2, Check, X, Images, UserRound } from 'lucide-svelte';
	import type { ZinePhoto } from './types.js';

	interface Props {
		/** Photos from the author's own posts, loaded with the page. */
		postPhotos: ZinePhoto[];
		postsCursor?: string | null;
		profilePhoto?: ZinePhoto | null;
		/** 'replace' picks exactly one; 'add' can take many; 'single' picks one for a cover. */
		mode: 'add' | 'replace' | 'single';
		/** Ids already placed, shown as such so the user isn't guessing. */
		placedIds?: Set<string>;
		onpick: (photos: ZinePhoto[], opts: { fillPages: boolean }) => void;
		onclose: () => void;
	}

	let {
		postPhotos, postsCursor = null, profilePhoto = null, mode,
		placedIds = new Set(), onpick, onclose,
	}: Props = $props();

	type Source = { kind: 'posts' } | { kind: 'profile' };
	let source = $state<Source>({ kind: 'posts' });

	let posts = $state<ZinePhoto[]>([...postPhotos]);
	let cursor = $state<string | null>(postsCursor);
	let postsLoading = $state(false);
	let loadError = $state<string | null>(null);

	const shown = $derived(source.kind === 'posts' ? posts : profilePhoto ? [profilePhoto] : []);
	const canLoadMore = $derived(source.kind === 'posts' && cursor !== null);

	async function loadMorePosts() {
		if (postsLoading || cursor === null) return;
		postsLoading = true;
		try {
			const res = await fetch(`/api/zine/photos?cursor=${encodeURIComponent(cursor)}`);
			if (!res.ok) { cursor = null; return; }
			const body = await res.json();
			const incoming: ZinePhoto[] = body.photos ?? [];
			const seen = new Set(posts.map((p) => p.id));
			posts = [...posts, ...incoming.filter((p) => !seen.has(p.id))];
			cursor = body.cursor ?? null;
		} catch {
			loadError = 'Could not reach the server.';
			cursor = null;
		} finally {
			postsLoading = false;
		}
	}

	function openSource(next: Source) {
		source = next;
		selected = [];
	}

	let selected = $state<string[]>([]);
	const selectedSet = $derived(new Set(selected));

	function toggle(id: string) {
		// One photo, taken on tap. A cover holds exactly one, so offering
		// multi-select then quietly keeping only the first was a lie.
		if (mode === 'replace' || mode === 'single') {
			const photo = shown.find((p) => p.id === id);
			if (photo) onpick([photo], { fillPages: false });
			return;
		}
		selected = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
	}

	function addSelected() {
		const order = new Map(selected.map((id, i) => [id, i]));
		const picked = shown
			.filter((p) => order.has(p.id))
			.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
		if (picked.length) onpick(picked, { fillPages: false });
	}

	/** Every photo in view, laid out across new pages in the loaded order. */
	function addAll() {
		if (shown.length) onpick(shown, { fillPages: true });
	}

	/**
	 * Load the next page when the sentinel at the end of the grid scrolls
	 * into view.
	 */
	let sentinel = $state<HTMLElement | null>(null);
	$effect(() => {
		if (!sentinel) return;
		const io = new IntersectionObserver(
			(entries) => { if (entries[0]?.isIntersecting) loadMorePosts(); },
			{ rootMargin: '400px' },
		);
		io.observe(sentinel);
		return () => io.disconnect();
	});
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') onclose(); }} />

<div
	class="zn-pick-backdrop"
	role="button"
	tabindex="-1"
	aria-label="Close picker"
	onclick={onclose}
></div>

<div class="zn-pick" role="dialog" aria-modal="true" aria-label="Choose photos">
	<header class="zn-pick-head">
		<h2>{mode === 'replace' ? 'Replace photo' : mode === 'single' ? 'Choose a photo' : 'Add photos'}</h2>
		<button type="button" class="zn-pick-x" onclick={onclose} aria-label="Close">
			<X size={17} />
		</button>
	</header>

	<div class="zn-pick-body" class:no-sources={!profilePhoto}>
		{#if profilePhoto}
			<nav class="zn-pick-sources" aria-label="Photo source">
				<button
					type="button"
					class="zn-pick-src"
					class:is-active={source.kind === 'posts'}
					onclick={() => openSource({ kind: 'posts' })}
				>
					<Images size={14} />
					<span>Your posts</span>
				</button>
				<button
					type="button"
					class="zn-pick-src"
					class:is-active={source.kind === 'profile'}
					onclick={() => openSource({ kind: 'profile' })}
				>
					<UserRound size={14} />
					<span>Profile picture</span>
				</button>
			</nav>
		{/if}

		<div class="zn-pick-grid-wrap">
			{#if loadError}
				<div class="zn-pick-state zn-pick-err">{loadError}</div>
			{:else if shown.length === 0}
				<div class="zn-pick-state">
					{source.kind === 'posts' ? 'No photos found in your posts yet.' : 'You have no profile picture set.'}
				</div>
			{:else}
				<div class="zn-pick-grid">
					{#each shown as p (p.id)}
						{@const isSel = selectedSet.has(p.id)}
						<button
							type="button"
							class="zn-pick-item"
							class:is-sel={isSel}
							class:is-placed={placedIds.has(p.id)}
							onclick={() => toggle(p.id)}
							aria-pressed={mode === 'add' ? isSel : undefined}
						>
							<img src={p.thumb} alt="" loading="lazy" />
							{#if isSel}
								<span class="zn-pick-tick"><Check size={13} strokeWidth={3} /></span>
							{:else if placedIds.has(p.id)}
								<span class="zn-pick-used">In zine</span>
							{/if}
						</button>
					{/each}
				</div>
				{#if canLoadMore}
					<div bind:this={sentinel} class="zn-pick-more">
						{#if postsLoading}<Loader2 size={18} class="zn-spin" />{/if}
					</div>
				{/if}
			{/if}
		</div>
	</div>

	{#if mode === 'add'}
		<footer class="zn-pick-foot">
			<span class="zn-pick-count">
				{selected.length > 0 ? `${selected.length} selected` : 'Tap photos to select'}
			</span>
			<div class="zn-pick-actions">
				{#if shown.length > 0}
					<button type="button" class="zn-pick-btn" onclick={addAll}>
						{canLoadMore ? `Add ${shown.length} loaded as pages` : `Add all ${shown.length} as pages`}
					</button>
				{/if}
				<button
					type="button"
					class="zn-pick-btn is-primary"
					disabled={selected.length === 0}
					onclick={addSelected}
				>
					Add {selected.length || ''}
				</button>
			</div>
		</footer>
	{/if}
</div>

<style>
	.zn-pick-backdrop {
		position: fixed; inset: 0; z-index: 80;
		background: rgba(0, 0, 0, 0.45);
		border: none; padding: 0;
	}
	.zn-pick {
		position: fixed; z-index: 81;
		top: 50%; left: 50%; transform: translate(-50%, -50%);
		width: min(920px, calc(100vw - 3rem));
		height: min(660px, calc(100vh - 4rem));
		display: flex; flex-direction: column;
		background: var(--c-surface);
		border: 1px solid var(--c-surface-border);
		border-radius: 16px; overflow: hidden;
		box-shadow: 0 24px 64px rgba(0, 0, 0, 0.28);
	}

	.zn-pick-head {
		flex-shrink: 0; display: flex; align-items: center; justify-content: space-between;
		padding: 0.9rem 1.1rem; border-bottom: 1px solid var(--c-surface-border);
	}
	.zn-pick-head h2 { margin: 0; font-size: 0.95rem; font-weight: 600; }
	.zn-pick-x {
		display: flex; border: none; background: none; cursor: pointer;
		padding: 0.35rem; border-radius: 8px; color: var(--c-text-muted);
	}
	.zn-pick-x:hover { background: var(--c-surface-muted); color: var(--c-text-primary); }

	.zn-pick-body {
		flex: 1; min-height: 0;
		display: grid;
		grid-template-columns: 180px minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr);
	}
	.zn-pick-body.no-sources { grid-template-columns: minmax(0, 1fr); }
	.zn-pick-body.no-sources .zn-pick-sources { display: none; }

	.zn-pick-sources {
		overflow-y: auto; padding: 0.6rem;
		border-right: 1px solid var(--c-surface-border);
		display: flex; flex-direction: column; gap: 2px;
	}
	.zn-pick-src {
		display: flex; align-items: center; gap: 0.5rem;
		width: 100%; text-align: left; cursor: pointer;
		border: none; background: none; border-radius: 8px;
		padding: 0.5rem 0.6rem; font-size: 0.83rem;
		color: var(--c-text-secondary);
	}
	.zn-pick-src:hover { background: var(--c-surface-muted); color: var(--c-text-primary); }
	.zn-pick-src.is-active { background: var(--c-surface-muted); color: var(--c-text-primary); font-weight: 600; }

	.zn-pick-grid-wrap { overflow-y: auto; padding: 0.8rem; }
	.zn-pick-more {
		display: flex; justify-content: center; align-items: center;
		min-height: 44px; padding: 0.5rem;
	}
	.zn-pick-grid {
		display: grid; gap: 6px;
		grid-template-columns: repeat(auto-fill, minmax(108px, 1fr));
	}
	.zn-pick-item {
		position: relative; aspect-ratio: 1; padding: 0; cursor: pointer;
		border: 2px solid transparent; border-radius: 8px; overflow: hidden;
		background: var(--c-surface-muted);
	}
	.zn-pick-item img { width: 100%; height: 100%; object-fit: cover; display: block; }
	.zn-pick-item:hover { border-color: var(--c-surface-border); }
	.zn-pick-item.is-sel { border-color: var(--c-brand-text); }
	.zn-pick-item.is-placed:not(.is-sel) img { opacity: 0.5; }
	.zn-pick-tick {
		position: absolute; top: 5px; right: 5px;
		display: grid; place-items: center;
		width: 20px; height: 20px; border-radius: 999px;
		background: var(--c-brand); color: var(--c-brand-contrast);
	}
	.zn-pick-used {
		position: absolute; left: 5px; bottom: 5px;
		font-size: 0.62rem; padding: 2px 5px; border-radius: 4px;
		background: rgba(0, 0, 0, 0.6); color: #fff;
	}

	.zn-pick-state {
		display: grid; place-items: center; padding: 3rem 1rem;
		color: var(--c-text-muted); font-size: 0.85rem; text-align: center;
	}
	.zn-pick-err { color: #e5484d; }

	.zn-pick-foot {
		flex-shrink: 0; display: flex; align-items: center; justify-content: space-between;
		gap: 0.75rem; padding: 0.75rem 1.1rem;
		border-top: 1px solid var(--c-surface-border);
	}
	.zn-pick-count { font-size: 0.8rem; color: var(--c-text-muted); }
	.zn-pick-actions { display: flex; gap: 0.5rem; }
	.zn-pick-btn {
		border: 1px solid var(--c-surface-border); border-radius: 10px;
		background: none; cursor: pointer; padding: 0.5rem 0.85rem;
		font-size: 0.82rem; color: var(--c-text-primary);
	}
	.zn-pick-btn:hover:not(:disabled) { border-color: var(--c-brand-text); color: var(--c-brand-text); }
	.zn-pick-btn.is-primary {
		background: var(--c-brand); border-color: var(--c-brand); color: var(--c-brand-contrast); font-weight: 600;
	}
	.zn-pick-btn.is-primary:hover:not(:disabled) { color: var(--c-brand-contrast); opacity: 0.92; }
	.zn-pick-btn:disabled { opacity: 0.45; cursor: not-allowed; }
</style>

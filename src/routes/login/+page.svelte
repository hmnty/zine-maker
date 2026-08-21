<script lang="ts">
	import { page } from '$app/state';
	import { LAST_HANDLE_KEY } from '$lib/stores/auth.js';
	import { onMount } from 'svelte';

	let handle = $state('');
	let loading = $state(false);
	let error = $state<string | null>(null);

	onMount(() => {
		try { handle = localStorage.getItem(LAST_HANDLE_KEY) ?? ''; } catch { /* ignore */ }
		if (page.url.searchParams.get('reason') === 'expired') {
			error = 'Your session expired. Sign in again.';
		}
	});

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (!handle.trim()) return;
		loading = true;
		error = null;
		try {
			const { signInWithBluesky } = await import('$lib/atproto.js');
			await signInWithBluesky(handle);
			// signIn() navigates the page away on success; if we get here it failed.
		} catch (err) {
			error = err instanceof Error ? err.message : 'Sign-in failed.';
			loading = false;
		}
	}
</script>

<svelte:head><title>Sign in</title></svelte:head>

<div class="max-w-sm mx-auto px-4 py-16">
	<h1 class="text-xl font-semibold mb-6">Sign in with your ATProto account</h1>
	<form onsubmit={submit} class="space-y-3">
		<input
			type="text"
			bind:value={handle}
			placeholder="you.bsky.social"
			autocomplete="username"
			class="w-full px-3 py-2 rounded-lg border bg-transparent"
			style="border-color: var(--c-border)"
		/>
		{#if error}
			<p class="text-sm text-red-500">{error}</p>
		{/if}
		<button
			type="submit"
			disabled={loading || !handle.trim()}
			class="w-full px-4 py-2 rounded-lg text-white disabled:opacity-50"
			style="background: var(--c-brand)"
		>
			{loading ? 'Redirecting…' : 'Continue'}
		</button>
	</form>
	<p class="mt-4 text-sm" style="color: var(--c-text-muted)">
		Works with any ATProto handle or DID — Bluesky's own PDS or a
		self-hosted one. You'll be redirected to your PDS to approve access.
	</p>
</div>

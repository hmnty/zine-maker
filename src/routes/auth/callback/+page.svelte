<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { setSession } from '$lib/stores/auth.js';

	let error = $state<string | null>(null);

	onMount(async () => {
		try {
			const { handleOAuthCallback, fetchProfile } = await import('$lib/atproto.js');
			const { session, did } = await handleOAuthCallback();
			const profile = await fetchProfile(session, did);

			const res = await fetch('/api/auth/session', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ did, handle: profile.handle, displayName: profile.displayName, avatar: profile.avatar }),
			});
			if (!res.ok) throw new Error('Could not start your session.');

			try { sessionStorage.setItem('just_authed', '1'); } catch { /* ignore */ }
			setSession({ did, handle: profile.handle, displayName: profile.displayName, avatar: profile.avatar });
			goto('/editor');
		} catch (err) {
			error = err instanceof Error ? err.message : 'Sign-in failed.';
		}
	});
</script>

<svelte:head><title>Signing in…</title></svelte:head>

<div class="max-w-sm mx-auto px-4 py-16 text-center">
	{#if error}
		<p class="text-red-500 mb-4">{error}</p>
		<a href="/login" class="underline">Try again</a>
	{:else}
		<p style="color: var(--c-text-muted)">Signing you in…</p>
	{/if}
</div>

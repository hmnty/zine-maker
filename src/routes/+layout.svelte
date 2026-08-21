<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { PUBLIC_APP_NAME } from '$env/static/public';
	import { authSession, setSession, clearSession } from '$lib/stores/auth.js';

	let { data, children } = $props();

	// Server-rendered session (from the cookie) seeds the client store whenever
	// the layout's server load re-runs (e.g. after a full navigation).
	$effect(() => {
		if (data.session) authSession.set(data.session);
	});

	onMount(() => {
		const onExpired = (e: Event) => {
			clearSession();
			const reason = (e as CustomEvent).detail?.reason;
			goto(`/login${reason === 'expired' ? '?reason=expired' : ''}`);
		};
		window.addEventListener('zine:session-expired', onExpired);
		return () => window.removeEventListener('zine:session-expired', onExpired);
	});

	async function signOut() {
		const { autoSignOut } = await import('$lib/agentSingleton.js');
		await autoSignOut();
		goto('/login');
	}
</script>

<div class="min-h-screen flex flex-col">
	<header class="border-b" style="border-color: var(--c-border)">
		<div class="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between">
			<a href="/" class="font-semibold">{PUBLIC_APP_NAME}</a>
			{#if $authSession}
				<nav class="flex items-center gap-4 text-sm">
					<a href="/zines" class="hover:underline">My zines</a>
					<a href="/editor" class="hover:underline">New zine</a>
					<span style="color: var(--c-text-muted)">@{$authSession.handle}</span>
					<button onclick={signOut} class="hover:underline">Sign out</button>
				</nav>
			{:else}
				<a href="/login" class="text-sm hover:underline">Sign in</a>
			{/if}
		</div>
	</header>
	<main class="flex-1">
		{@render children()}
	</main>
</div>

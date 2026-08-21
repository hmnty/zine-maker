<script lang="ts">
	import { PUBLIC_APP_NAME } from '$env/static/public';
	import { authSession } from '$lib/stores/auth.js';
</script>

<svelte:head><title>{PUBLIC_APP_NAME}</title></svelte:head>

<div class="max-w-2xl mx-auto px-4 py-16 text-center">
	<h1 class="text-3xl font-bold mb-4">{PUBLIC_APP_NAME}</h1>
	<p class="mb-8" style="color: var(--c-text-muted)">
		Turn your Bluesky photos into a printable zine. Sign in with your ATProto
		account, pick photos from your own posts, lay out pages, and either
		download a high-resolution PDF or publish a compressed copy straight to
		your own PDS.
	</p>
	{#if $authSession}
		<a href="/editor" class="inline-block px-5 py-2.5 rounded-lg text-white" style="background: var(--c-brand)">
			Start a new zine
		</a>
	{:else}
		<a href="/login" class="inline-block px-5 py-2.5 rounded-lg text-white" style="background: var(--c-brand)">
			Sign in with Bluesky
		</a>
	{/if}
</div>

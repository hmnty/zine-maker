<script lang="ts">
	let { data } = $props();
</script>

<svelte:head><title>My zines</title></svelte:head>

<div class="max-w-3xl mx-auto px-4 py-8">
	<div class="flex items-center justify-between mb-6">
		<h1 class="text-xl font-semibold">My zines</h1>
		<a href="/editor" class="text-sm px-3 py-1.5 rounded-lg text-white" style="background: var(--c-brand)">
			New zine
		</a>
	</div>

	{#if data.zines.length === 0}
		<p style="color: var(--c-text-muted)">You haven't made a zine yet.</p>
	{:else}
		<ul class="divide-y" style="border-color: var(--c-border)">
			{#each data.zines as z (z.uri)}
				<li class="py-4 flex items-center justify-between gap-4">
					<div>
						<a href={`/editor?rkey=${z.rkey}`} class="font-medium hover:underline">
							{z.title || 'Untitled zine'}
						</a>
						<p class="text-sm" style="color: var(--c-text-muted)">
							{z.status === 'draft' ? 'Draft' : 'Published'} ·
							{z.pages} page{z.pages === 1 ? '' : 's'} ·
							{z.orientation}
						</p>
					</div>
					<div class="flex items-center gap-3 text-sm shrink-0">
						{#if z.downloadUrl}
							<a href={z.downloadUrl} class="hover:underline">Download</a>
						{/if}
						<a href={`/editor?rkey=${z.rkey}`} class="hover:underline">Edit</a>
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</div>

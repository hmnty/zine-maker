<script lang="ts" module>
	// Paths live in $lib/socialIconPaths.ts: the zine layout core is DOM-free and
	// the PDF renderer is server-side, so neither can import this component, yet
	// both draw the same glyphs. Re-exported here so existing importers of
	// `PATHS` keep working.
	export { PLATFORM_ICON_PATHS as PATHS } from '$lib/socialIconPaths.js';
</script>

<script lang="ts">
	import { PLATFORM_ICON_PATHS } from '$lib/socialIconPaths.js';

	interface Props {
		platform: string;
		size?: number;
		class?: string;
	}
	let { platform, size = 16, class: cls = '' }: Props = $props();
	const path = $derived(PLATFORM_ICON_PATHS[platform]);
</script>

{#if path}
	<svg
		viewBox="0 0 24 24"
		width={size}
		height={size}
		fill="currentColor"
		class={cls}
		aria-hidden="true"
	>
		<path d={path} />
	</svg>
{/if}

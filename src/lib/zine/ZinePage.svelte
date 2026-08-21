<script lang="ts">
	/**
	 * Renders ONE computed zine page as DOM.
	 *
	 * This is the second renderer; render.pdf.ts is the first. Both consume the
	 * SAME Page[] from computePages() and lay the frames out verbatim — nothing
	 * here measures text or images. That is why the preview cannot drift from
	 * the PDF (guarded by scripts/zine-verify.ts).
	 *
	 * Template units are pixels at PAGE_DPI (A5 @ 250 DPI = 1457x2065). `scale`
	 * is a plain multiplier: the layout engine is unit-relative, so the same
	 * frames render at any preview size.
	 */
	import {
		markPaths,
		type Page, type PageGeometry,
	} from './layout.js';

	interface Props {
		page: Page;
		geometry: PageGeometry;
		/** Template units -> CSS px. */
		scale: number;
		/** id -> displayable image URL (thumb in the editor, full bytes in export). */
		photoSrc?: Record<string, string>;
		/** Flag photos that fall below print resolution. */
		lowDpiThreshold?: number;
		onphotoclick?: (photoId: string) => void;
	}

	let {
		page, geometry, scale, photoSrc = {},
		lowDpiThreshold = 200, onphotoclick,
	}: Props = $props();

	const u = (n: number) => `${n * scale}px`;
</script>

<div
	class="zine-page"
	style:width={u(geometry.width)}
	style:height={u(geometry.height)}
>
	{#each page.frames as frame, i (i)}
		{#if frame.kind === 'image'}
			{@const src = photoSrc[frame.photoId]}
			<div
				class="zine-img"
				class:is-low={frame.effectiveDpi < lowDpiThreshold}
				class:is-clickable={!!onphotoclick}
				style:left={u(frame.x)}
				style:top={u(frame.y)}
				style:width={u(frame.width)}
				style:height={u(frame.height)}
				role={onphotoclick ? 'button' : undefined}
				tabindex={onphotoclick ? 0 : undefined}
				onclick={() => onphotoclick?.(frame.photoId)}
				onkeydown={(e) => { if (onphotoclick && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onphotoclick(frame.photoId); } }}
			>
				{#if src}
					<!-- `cover` frames crop to fill (the PDF applies the same crop
					     rect); `contain` frames already match the photo's ratio, so
					     `fill` is exact and avoids sub-pixel letterboxing. -->
					<img
						{src}
						alt=""
						draggable="false"
						style:object-fit={frame.fit === 'cover' ? 'cover' : 'fill'}
					/>
				{:else}
					<div class="zine-img-empty"></div>
				{/if}
				{#if frame.effectiveDpi < lowDpiThreshold}
					<span class="zine-dpi">{frame.effectiveDpi} DPI</span>
				{/if}
			</div>
		{:else if frame.kind === 'rule'}
			<div
				class="zine-rule"
				style:left={u(frame.x)}
				style:top={u(frame.y)}
				style:width={u(frame.width)}
				style:height={u(frame.thickness)}
				style:background={`rgb(${frame.tone * 255} ${frame.tone * 255} ${frame.tone * 255})`}
			></div>
		{:else if frame.kind === 'mark'}
			{@const art = markPaths(frame)}
			{#if art}
				<!-- The same vector paths the PDF draws, so the mark cannot differ
				     between preview and print. Always black — see render.server.ts. -->
				<svg
					class="zine-mark"
					viewBox="0 0 {art.w} {art.h}"
					style:left={u(frame.x)}
					style:top={u(frame.y)}
					style:width={u(frame.size * (art.w / art.h))}
					style:height={u(frame.size)}
					aria-hidden="true"
				>
					{#each art.paths as p, pi (pi)}
						<path d={p.d} fill="currentColor" fill-opacity={p.opacity ?? 1} />
					{/each}
				</svg>
			{/if}
		{:else if frame.kind === 'link'}
			<!-- Same baseline placement as text, wrapped in an anchor so the
			     preview is clickable exactly where the PDF's annotation sits. -->
			{#each frame.lines as line, li (li)}
				<a
					class="zine-line zine-link"
					href={frame.href}
					target="_blank"
					rel="noopener noreferrer"
					style:left={u(frame.x + line.x)}
					style:top={u(frame.y + line.baselineY)}
					style:font-size={u(frame.fontSize)}
				>{line.text}</a>
			{/each}
		{:else}
			<!-- Text is positioned per LINE at its baseline, exactly as pdf-lib
			     draws it. Using a block with line-height would let the browser
			     re-break the text and reintroduce the drift we designed out. -->
			{#each frame.lines as line, li (li)}
				<span
					class="zine-line"
					class:is-exif={frame.role === 'exif'}
					class:is-black={frame.role === 'cover-title'}
					class:is-semibold={frame.role === 'cover-author' || frame.role === 'wordmark'}
					class:is-light={frame.light}
					style:left={u(frame.x + line.x)}
					style:top={u(frame.y + line.baselineY)}
					style:font-size={u(frame.fontSize)}
				>{line.text}</span>
			{/each}
		{/if}
	{/each}
</div>

<style>
	/* Fixed colours: black on white, no palette axis. Matches the PDF, which
	   has no theme. Deliberately NOT theme-aware — a zine page is paper. */
	.zine-page {
		position: relative;
		background: #fff;
		overflow: hidden;
		flex-shrink: 0;
	}

	.zine-img {
		position: absolute;
		overflow: hidden;
		background: #f4f4f5;
	}
	.zine-img img {
		width: 100%; height: 100%;
		object-fit: fill; /* the frame already matches the photo's ratio */
		display: block;
	}
	.zine-img-empty {
		width: 100%; height: 100%;
		background: repeating-linear-gradient(45deg, #efeff1 0 8px, #e6e6e9 8px 16px);
	}
	.zine-img.is-clickable { cursor: pointer; }
	.zine-img.is-clickable:hover { outline: 2px solid var(--c-brand); outline-offset: 2px; }
	.zine-img.is-low { outline: 1px dashed #e5484d; }


	.zine-dpi {
		position: absolute; right: 4px; bottom: 4px;
		font-size: 10px; line-height: 1;
		padding: 2px 4px; border-radius: 3px;
		background: rgba(229, 72, 77, 0.9); color: #fff;
		pointer-events: none;
	}

	/* Baseline-positioned: `top` IS the baseline, so no line-height guesswork. */
	.zine-line {
		position: absolute;
		white-space: pre;
		transform: translateY(-100%);
		transform-origin: left bottom;
		font-family: Inter, system-ui, sans-serif;
		color: #1a1a1a;
		line-height: 1;
	}
	.zine-line.is-exif {
		/* F5.6 when present; falls back to Inter, matching metrics.server.ts. */
		font-family: 'F5.6', Inter, system-ui, sans-serif;
		color: #6b6b6b;
	}
	/* Cover text carries NO shadow. A drop shadow behind type is a screen
	   convention that prints as a muddy artefact; legibility over a photo comes
	   from picking white or black ink to suit the image (see COVER_LUMA_THRESHOLD),
	   and the photograph itself is never dimmed. */
	.zine-line.is-light { color: #fff; }
	/* Weights the PDF really embeds (Inter Black / SemiBold, whole). The browser
	   resolves these from the app's own Inter, which is metrically identical —
	   and the LAYOUT is measured server-side from the same faces via fontkit, so
	   wrap points come from the print weights either way. */
	.zine-line.is-black { font-weight: 900; letter-spacing: -0.02em; }
	.zine-line.is-semibold { font-weight: 600; }
	/* Underlined, not coloured: the PDF has no link colour to match, and this
	   page is paper — an underline survives printing, a blue does not. */
	.zine-link { text-decoration: underline; text-underline-offset: 0.18em; }

	/* Footer. Colours match render.server.ts: rule 0.82, text and mark 0.55/0.45. */
	.zine-rule { position: absolute; }
	.zine-mark { position: absolute; color: #000; display: block; }
</style>

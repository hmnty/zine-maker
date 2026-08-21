import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import { resolve } from 'path';

export default defineConfig({
	plugins: [
		// @atproto/oauth-client-browser pulls in @atproto/jwk-jose (CJS,
		// require('jose')). Without this, Vite resolves 'jose' via the node/cjs
		// build, which calls util.promisify(crypto.generateKeyPair) — Node-only.
		// The alias below redirects every 'jose' import to its browser build
		// (Web Crypto / crypto.subtle) instead.
		nodePolyfills({
			include: ['util', 'buffer', 'events'],
			globals: { Buffer: true, global: true, process: true },
			protocolImports: true
		}),
		sveltekit()
	],
	resolve: {
		alias: {
			jose: resolve('node_modules/jose/dist/browser/index.js')
		}
	},
	ssr: {
		noExternal: ['@atproto/api', '@atproto/oauth-client-browser']
	},
	optimizeDeps: {
		exclude: ['sharp']
	},
	// Bind explicitly to 127.0.0.1 (IPv4) so the ATProto OAuth loopback
	// redirect (http://127.0.0.1:5173/auth/callback) resolves — macOS often
	// binds "localhost" to ::1 only, leaving 127.0.0.1 dead.
	server: {
		host: '127.0.0.1',
		port: 5173
	}
});

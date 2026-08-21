import type { AuthSession } from '$lib/types.js';

declare global {
	namespace App {
		interface Locals {
			session: AuthSession | null;
		}
	}
}

export {};

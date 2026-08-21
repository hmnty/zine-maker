import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getClientMetadata } from '$lib/atproto.js';

export const GET: RequestHandler = async () => {
	return json(getClientMetadata());
};

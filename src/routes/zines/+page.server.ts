import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getZines } from '$lib/zine/list.js';

export const load: PageServerLoad = async ({ locals, fetch }) => {
	if (!locals.session?.did) throw redirect(302, '/login');
	const zines = await getZines({ did: locals.session.did, fetchFn: fetch });
	return { zines };
};

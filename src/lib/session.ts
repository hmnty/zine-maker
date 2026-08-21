import { createHmac, timingSafeEqual } from 'crypto';
import { SESSION_SECRET } from '$env/static/private';

export const SESSION_COOKIE = 'zine_session';
export const COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

const SEP = '.';

/** Sign a payload string — returns `payload.hex_hmac` */
export function sign(payload: string): string {
	const mac = createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
	return `${payload}${SEP}${mac}`;
}

/** Verify and extract payload. Returns null if the signature is missing or invalid. */
export function unsign(value: string): string | null {
	const dot = value.lastIndexOf(SEP);
	if (dot === -1) return null;

	const payload = value.slice(0, dot);
	const mac = value.slice(dot + 1);
	const expected = createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');

	try {
		const a = Buffer.from(mac, 'hex');
		const b = Buffer.from(expected, 'hex');
		if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
	} catch {
		return null;
	}
	return payload;
}

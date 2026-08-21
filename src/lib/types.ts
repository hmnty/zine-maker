/** The signed-in user, as carried in the session cookie and the auth store. */
export interface AuthSession {
	did: string;
	handle: string;
	displayName?: string;
	avatar?: string;
}

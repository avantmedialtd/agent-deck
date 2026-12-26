/**
 * Shortens a session id for logging.
 * @param id Session id: a UUID for Claude Code, `ses_` and a string of characters for OpenCode.
 * @returns The first characters of the id, enough of them to tell sessions apart.
 */
export function shortId(id: string): string {
	return id.slice(0, id.startsWith("ses_") ? 12 : 8);
}

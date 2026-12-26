/** Helpers for reading JSON whose shape is only hoped for: what OpenCode's service sends is not under our control. */

/**
 * Reads a value as a JSON object.
 * @param value Value to read.
 * @returns The object, or an empty one when the value is not an object.
 */
export function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Reads a value as a list of JSON objects.
 * @param value Value to read.
 * @returns The objects in the list; none when the value is not a list.
 */
export function list(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? value.map(record) : [];
}

/**
 * Reads a value as a non-empty string.
 * @param value Value to read.
 * @returns The string, or `undefined` when the value is not one or is empty.
 */
export function text(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

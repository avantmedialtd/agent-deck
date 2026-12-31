/** An input of a monitor, as a key or a dial is set to it. */
export type InputSetting = {
	/** Its code. */
	input: number;

	/** What the user calls it; the input's name when they gave it none. */
	label: string;

	/** Its colour, as `#rrggbb`. */
	color: string;
};

/** The colour of an input that has not been given one. The settings pages have the same. */
const DEFAULT_COLOR = "#58a6ff";

/** What an input is called that has no label, by its code. 19 is what BenQ uses. */
const INPUT_NAMES: Record<number, string> = {
	15: "DP 1",
	16: "DP 2",
	17: "HDMI 1",
	18: "HDMI 2",
	19: "USB-C",
	27: "USB-C",
};

/**
 * Names an input by its code.
 * @param input The code.
 * @returns The name.
 */
export function nameOfInput(input: number): string {
	return INPUT_NAMES[input] ?? `INPUT ${input}`;
}

/**
 * Gets the fields of what may be an object.
 * @param value The value, from settings anything may have written.
 * @returns Its fields; none when it is no object.
 */
export function fieldsOf(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/**
 * Reads the serial number of a monitor.
 * @param value The setting.
 * @returns The serial number; `undefined` for what cannot be one. It goes to m1ddc as an argument, which cannot
 * hold just any character.
 */
export function readSerial(value: unknown): string | undefined {
	return typeof value === "string" && /^[\x21-\x7e][\x20-\x7e]{0,63}$/.test(value) ? value : undefined;
}

/**
 * Reads the code of an input.
 * @param value The setting.
 * @returns The code; `undefined` for what cannot be one.
 */
export function readCode(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65_535 ? value : undefined;
}

/**
 * Reads what the user calls an input.
 * @param value The setting.
 * @returns The label; empty for none.
 */
export function readLabel(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

/**
 * Reads a colour.
 * @param value The setting.
 * @returns The colour, or that of an input without one.
 */
export function readColor(value: unknown): string {
	return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : DEFAULT_COLOR;
}

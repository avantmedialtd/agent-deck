/**
 * Turns something on while at least one key that needs it is visible, and off when the last of them is gone.
 *
 * For actions that show different parts of one thing: each tells the switch about its own keys, and what they
 * share runs while any key of any of them is on a visible page.
 */
export class KeySwitch {
	readonly #on: () => void;
	readonly #off: () => void;

	/** Action ids of the visible keys. An id names one key on one page, whichever action it belongs to. */
	readonly #visible = new Set<string>();

	/**
	 * @param on Called when the first key appears.
	 * @param off Called when the last key disappears.
	 */
	constructor(on: () => void, off: () => void) {
		this.#on = on;
		this.#off = off;
	}

	/**
	 * Notes that a key has appeared.
	 * @param id Action id of the key.
	 */
	appear(id: string): void {
		const first = this.#visible.size === 0;
		this.#visible.add(id);
		if (first) {
			this.#on();
		}
	}

	/**
	 * Notes that a key has disappeared.
	 * @param id Action id of the key.
	 */
	disappear(id: string): void {
		if (this.#visible.delete(id) && this.#visible.size === 0) {
			this.#off();
		}
	}
}

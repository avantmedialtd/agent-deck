import type { SingletonAction } from "@elgato/streamdeck";

import type { Log } from "../server/hook-server";

/** One of an action's visible keys or dials. */
type VisibleAction = SingletonAction["actions"] extends Iterable<infer Visible> ? Visible : never;

/** Sends an action's image to its visible keys, leaving alone the keys that already show it. */
export class KeyPainter {
	readonly #log: Log;

	/** Image last sent to each visible key, by action id. */
	readonly #shown = new Map<string, string>();

	constructor(log: Log) {
		this.#log = log;
	}

	/**
	 * Forgets what a key shows: Stream Deck shows the manifest image on a key that appears until told otherwise,
	 * so such a key is always sent the image.
	 * @param id Action id of the key.
	 */
	forget(id: string): void {
		this.#shown.delete(id);
	}

	/**
	 * Sends an image to every key whose image is out of date.
	 * @param actions The visible actions.
	 * @param image The image, as a data URL.
	 */
	async paint(actions: SingletonAction["actions"], image: string): Promise<void> {
		for (const visible of actions) {
			await this.paintKey(visible, image);
		}
	}

	/**
	 * Sends an image to a key, unless it shows that image already. For actions whose keys each show something
	 * else.
	 * @param visible The visible action.
	 * @param image The image, as a data URL.
	 */
	async paintKey(visible: VisibleAction, image: string): Promise<void> {
		if (!visible.isKey() || this.#shown.get(visible.id) === image) {
			return;
		}

		this.#shown.set(visible.id, image);
		try {
			await visible.setImage(image);
		} catch (error) {
			this.#shown.delete(visible.id);
			this.#log.error("Failed to update the key image", error);
		}
	}
}

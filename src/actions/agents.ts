import { action, type KeyDownEvent, SingletonAction, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";

import { AGENTS_ACTION_UUID } from "../config";
import { focusSession } from "../focus/focus";
import { renderKeyImage, toDataUrl } from "../render/key-image";
import type { Log } from "../server/hook-server";
import type { SessionStore } from "../sessions/session-store";

/**
 * Key that shows how many Claude Code sessions are running and how many are waiting on the user. Pressing it
 * brings the terminal of the session that has waited the longest to the front.
 */
@action({ UUID: AGENTS_ACTION_UUID })
export class AgentsAction extends SingletonAction {
	readonly #store: SessionStore;
	readonly #log: Log;

	/** Image last sent to each visible key, by action id, so that unchanged keys are left alone. */
	readonly #shown = new Map<string, string>();

	constructor(store: SessionStore, log: Log) {
		super();
		this.#store = store;
		this.#log = log;
		store.subscribe(() => void this.#refresh());
	}

	/** @inheritdoc */
	override async onWillAppear(ev: WillAppearEvent): Promise<void> {
		// Stream Deck shows the manifest image until told otherwise, so always send the image to a key that appears.
		this.#shown.delete(ev.action.id);
		await this.#refresh();
	}

	/** @inheritdoc */
	override onWillDisappear(ev: WillDisappearEvent): void {
		this.#shown.delete(ev.action.id);
	}

	/** @inheritdoc */
	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		try {
			const result = await focusSession(this.#store.longestWaiting(), this.#log);
			if (result === "none") {
				await ev.action.showAlert();
			}
		} catch (error) {
			this.#log.error("Failed to focus the terminal", error);
			await ev.action.showAlert();
		}
	}

	/** Sends the current image to every visible key whose image is out of date. */
	async #refresh(): Promise<void> {
		const { counts } = this.#store.snapshot();
		const image = toDataUrl(renderKeyImage(counts));

		for (const visible of this.actions) {
			if (!visible.isKey() || this.#shown.get(visible.id) === image) {
				continue;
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
}

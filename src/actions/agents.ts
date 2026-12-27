import { action, type KeyDownEvent, SingletonAction, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";

import { AGENTS_ACTION_UUID } from "../config";
import { focusSession } from "../focus/focus";
import { renderKeyImage, toDataUrl } from "../render/key-image";
import type { Log } from "../server/hook-server";
import type { SessionStore } from "../sessions/session-store";
import { KeyPainter } from "./key-painter";

/**
 * Key that shows how many agent sessions are running, how many are waiting on the user, and how many hold a reply
 * nobody has looked at. Pressing it brings the session that has waited the longest to the front, in its terminal or
 * in the desktop app that shows it; with none waiting, the one whose reply has gone unseen the longest.
 */
@action({ UUID: AGENTS_ACTION_UUID })
export class AgentsAction extends SingletonAction {
	readonly #store: SessionStore;
	readonly #log: Log;
	readonly #painter: KeyPainter;

	constructor(store: SessionStore, log: Log) {
		super();
		this.#store = store;
		this.#log = log;
		this.#painter = new KeyPainter(log);
		store.subscribe(() => void this.#refresh());
	}

	/** @inheritdoc */
	override async onWillAppear(ev: WillAppearEvent): Promise<void> {
		this.#painter.forget(ev.action.id);
		await this.#refresh();
	}

	/** @inheritdoc */
	override onWillDisappear(ev: WillDisappearEvent): void {
		this.#painter.forget(ev.action.id);
	}

	/** @inheritdoc */
	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		try {
			// A prompt holds its session up, an unseen reply holds nothing up: waiting sessions come first.
			const session = this.#store.longestWaiting() ?? this.#store.unseen()[0];
			const result = await focusSession(session, this.#log);
			if (result === "none") {
				await ev.action.showAlert();
			}
		} catch (error) {
			this.#log.error("Failed to focus the session", error);
			await ev.action.showAlert();
		}
	}

	/** Sends the current image to every visible key whose image is out of date. */
	async #refresh(): Promise<void> {
		const { counts } = this.#store.snapshot();
		await this.#painter.paint(this.actions, toDataUrl(renderKeyImage(counts)));
	}
}

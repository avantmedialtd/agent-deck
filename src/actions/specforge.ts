import { action, type KeyDownEvent, SingletonAction, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";

import {
	SPECFORGE_ACTION_UUID,
	SPECFORGE_OPEN_PRS_ACTION_UUID,
	SPECFORGE_SPECS_ACTION_UUID,
	SPECFORGE_UPDATED_PRS_ACTION_UUID,
} from "../config";
import { toDataUrl } from "../render/key-image";
import { renderSpecForgeImage, type SpecForgeFace } from "../render/specforge-image";
import type { Log } from "../server/hook-server";
import type { OpenResult } from "../specforge/open";
import type { SpecForgeMonitor } from "../specforge/specforge-monitor";
import { KeyPainter } from "./key-painter";
import type { KeySwitch } from "./key-switch";

/** What the SpecForge keys share. */
export type SpecForgeKeys = {
	/** Keeps the numbers. */
	monitor: SpecForgeMonitor;

	/**
	 * Starts the monitor when the first SpecForge key of any kind appears, and stops it when the last is gone:
	 * SpecForge is only watched while one of them is visible.
	 */
	keys: KeySwitch;

	/** Brings SpecForge to the front, given the port of the server being watched. */
	open: (port: number | undefined) => Promise<OpenResult>;

	log: Log;
};

/**
 * Key that shows one face of what SpecForge counts. Pressing it brings SpecForge to the front.
 *
 * The four actions below differ in the face alone. They share one monitor, and so one connection to SpecForge,
 * however many of their keys are on the deck.
 */
class SpecForgeKeyAction extends SingletonAction {
	readonly #face: SpecForgeFace;
	readonly #monitor: SpecForgeMonitor;
	readonly #keys: KeySwitch;
	readonly #open: SpecForgeKeys["open"];
	readonly #log: Log;
	readonly #painter: KeyPainter;

	constructor(face: SpecForgeFace, { monitor, keys, open, log }: SpecForgeKeys) {
		super();
		this.#face = face;
		this.#monitor = monitor;
		this.#keys = keys;
		this.#open = open;
		this.#log = log;
		this.#painter = new KeyPainter(log);
		monitor.subscribe(() => void this.#refresh());
	}

	/** @inheritdoc */
	override async onWillAppear(ev: WillAppearEvent): Promise<void> {
		this.#painter.forget(ev.action.id);
		this.#keys.appear(ev.action.id);
		await this.#refresh();
	}

	/** @inheritdoc */
	override onWillDisappear(ev: WillDisappearEvent): void {
		this.#painter.forget(ev.action.id);
		this.#keys.disappear(ev.action.id);
	}

	/** @inheritdoc */
	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		// The press is the look, at what the key counts as it is pressed: opening takes a moment, in which the
		// key may leave the page and a pull request may change.
		const seen = this.#face === "updated" ? this.#monitor.look() : undefined;
		try {
			if ((await this.#open(this.#monitor.port())) === "none") {
				// A press that opened nothing showed nothing, and leaves the count as it is.
				await ev.action.showAlert();
			} else {
				seen?.();
			}
		} catch (error) {
			this.#log.error("Failed to open SpecForge", error);
			await ev.action.showAlert();
		}
	}

	/**
	 * Sends the current image to every visible key whose image is out of date. Never rejects: it runs off the
	 * monitor, where a failure nobody catches would end the plugin, the other keys with it.
	 */
	async #refresh(): Promise<void> {
		try {
			await this.#painter.paint(this.actions, toDataUrl(renderSpecForgeImage(this.#monitor.snapshot(), this.#face)));
		} catch (error) {
			this.#log.error("Failed to draw a SpecForge key", error);
		}
	}
}

/**
 * Key that shows how many changes SpecForge follows are in flight, and beside them how many pull requests are
 * waiting on the user.
 */
@action({ UUID: SPECFORGE_ACTION_UUID })
export class SpecForgeAction extends SpecForgeKeyAction {
	constructor(shared: SpecForgeKeys) {
		super("summary", shared);
	}
}

/** Key that shows how many changes SpecForge follows are in flight, and nothing else. */
@action({ UUID: SPECFORGE_SPECS_ACTION_UUID })
export class ActiveSpecsAction extends SpecForgeKeyAction {
	constructor(shared: SpecForgeKeys) {
		super("specs", shared);
	}
}

/**
 * Key that shows how many of the pull requests SpecForge lists have changed since the key was last pressed.
 * Pressing it also takes them all for seen.
 */
@action({ UUID: SPECFORGE_UPDATED_PRS_ACTION_UUID })
export class UpdatedPullRequestsAction extends SpecForgeKeyAction {
	constructor(shared: SpecForgeKeys) {
		super("updated", shared);
	}
}

/** Key that shows how many open pull requests SpecForge lists. */
@action({ UUID: SPECFORGE_OPEN_PRS_ACTION_UUID })
export class OpenPullRequestsAction extends SpecForgeKeyAction {
	constructor(shared: SpecForgeKeys) {
		super("open", shared);
	}
}

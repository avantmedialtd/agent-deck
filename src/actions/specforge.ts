import { action, type KeyDownEvent, SingletonAction, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";

import { SPECFORGE_ACTION_UUID } from "../config";
import { toDataUrl } from "../render/key-image";
import { renderSpecForgeImage } from "../render/specforge-image";
import type { Log } from "../server/hook-server";
import type { OpenResult } from "../specforge/open";
import type { SpecForgeMonitor } from "../specforge/specforge-monitor";
import { KeyPainter } from "./key-painter";

/**
 * Key that shows how many changes SpecForge follows are in flight, and how many pull requests are waiting on the
 * user. Pressing it brings SpecForge to the front.
 *
 * SpecForge is only watched while a key of the action is visible: putting the key on the deck is what turns the
 * watching on, and taking it off turns it off.
 */
@action({ UUID: SPECFORGE_ACTION_UUID })
export class SpecForgeAction extends SingletonAction {
	readonly #monitor: SpecForgeMonitor;
	readonly #open: (port: number | undefined) => Promise<OpenResult>;
	readonly #log: Log;
	readonly #painter: KeyPainter;

	/** Action ids of the visible keys. */
	readonly #visible = new Set<string>();

	/**
	 * @param monitor Keeps the numbers.
	 * @param open Brings SpecForge to the front, given the port of the server being watched.
	 * @param log Logger.
	 */
	constructor(monitor: SpecForgeMonitor, open: (port: number | undefined) => Promise<OpenResult>, log: Log) {
		super();
		this.#monitor = monitor;
		this.#open = open;
		this.#log = log;
		this.#painter = new KeyPainter(log);
		monitor.subscribe(() => void this.#refresh());
	}

	/** @inheritdoc */
	override async onWillAppear(ev: WillAppearEvent): Promise<void> {
		this.#painter.forget(ev.action.id);
		this.#visible.add(ev.action.id);
		this.#monitor.start();
		await this.#refresh();
	}

	/** @inheritdoc */
	override onWillDisappear(ev: WillDisappearEvent): void {
		this.#painter.forget(ev.action.id);
		this.#visible.delete(ev.action.id);
		if (this.#visible.size === 0) {
			this.#monitor.stop();
		}
	}

	/** @inheritdoc */
	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		try {
			if ((await this.#open(this.#monitor.port())) === "none") {
				await ev.action.showAlert();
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
			await this.#painter.paint(this.actions, toDataUrl(renderSpecForgeImage(this.#monitor.snapshot())));
		} catch (error) {
			this.#log.error("Failed to draw the SpecForge key", error);
		}
	}
}

import { action, type KeyDownEvent, SingletonAction, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";

import { CHATGPT_USAGE_ACTION_UUID, CLAUDE_USAGE_ACTION_UUID, USAGE_REDRAW_MS } from "../config";
import { toDataUrl } from "../render/key-image";
import { renderUsageImage } from "../render/usage-image";
import type { Log } from "../server/hook-server";
import type { UsageProvider } from "../usage/types";
import type { UsageMonitor } from "../usage/usage-monitor";
import { KeyPainter } from "./key-painter";

/**
 * Key that shows how much of a provider's usage limits is spent. Pressing it reads the usage again.
 *
 * The usage is only read while a key of the action is visible: putting the key on the deck is what turns the
 * reading on, and taking it off turns it off.
 */
class UsageAction extends SingletonAction {
	readonly #provider: UsageProvider;
	readonly #monitor: UsageMonitor;
	readonly #log: Log;
	readonly #painter: KeyPainter;

	/** Action ids of the visible keys. */
	readonly #visible = new Set<string>();

	/** Redraws the keys as time passes. */
	#clock?: NodeJS.Timeout;

	constructor(provider: UsageProvider, monitor: UsageMonitor, log: Log) {
		super();
		this.#provider = provider;
		this.#monitor = monitor;
		this.#log = log;
		this.#painter = new KeyPainter(log);
		monitor.subscribe(() => void this.#refresh());
	}

	/** @inheritdoc */
	override async onWillAppear(ev: WillAppearEvent): Promise<void> {
		this.#painter.forget(ev.action.id);
		this.#visible.add(ev.action.id);
		this.#monitor.start();
		if (this.#clock === undefined) {
			this.#clock = setInterval(() => void this.#refresh(), USAGE_REDRAW_MS);
			// Must not keep the process alive by itself; see HookServer.
			this.#clock.unref();
		}

		await this.#refresh();
	}

	/** @inheritdoc */
	override onWillDisappear(ev: WillDisappearEvent): void {
		this.#painter.forget(ev.action.id);
		this.#visible.delete(ev.action.id);
		if (this.#visible.size === 0) {
			this.#monitor.stop();
			clearInterval(this.#clock);
			this.#clock = undefined;
		}
	}

	/** @inheritdoc */
	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		try {
			if (await this.#monitor.refresh()) {
				await ev.action.showOk();
			} else {
				await ev.action.showAlert();
			}
		} catch (error) {
			this.#log.error("Failed to refresh the usage", error);
		}
	}

	/**
	 * Sends the current image to every visible key whose image is out of date. Never rejects: it runs off a timer
	 * and off the monitor, where a failure nobody catches would end the plugin, the Agents key with it.
	 */
	async #refresh(): Promise<void> {
		try {
			const image = toDataUrl(renderUsageImage(this.#provider, this.#monitor.snapshot(), Date.now()));
			await this.#painter.paint(this.actions, image);
		} catch (error) {
			this.#log.error("Failed to draw the usage key", error);
		}
	}
}

/** Key that shows the usage limits of the account Claude Code is signed in with. */
@action({ UUID: CLAUDE_USAGE_ACTION_UUID })
export class ClaudeUsageAction extends UsageAction {}

/** Key that shows the usage limits of the ChatGPT account the Codex CLI is signed in with. */
@action({ UUID: CHATGPT_USAGE_ACTION_UUID })
export class ChatGptUsageAction extends UsageAction {}

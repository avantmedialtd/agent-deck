import { action, type KeyDownEvent, SingletonAction, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";

import { ITERM_TAB_ACTION_UUID } from "../config";
import type { ITermMonitor } from "../iterm/iterm-monitor";
import type { SelectResult } from "../iterm/select";
import type { ITermTab } from "../iterm/tabs";
import { toDataUrl } from "../render/key-image";
import { renderTabImage, type TabFace } from "../render/tab-image";
import type { Log } from "../server/hook-server";
import { KeyPainter } from "./key-painter";
import { KeySwitch } from "./key-switch";

/** What the iTerm Tab keys are built from. */
export type ITermTabKeys = {
	/** Keeps what iTerm's tabs say. */
	monitor: ITermMonitor;

	/** Brings a tab to the front, given the id of its session; iTerm alone when given none. */
	select: (sessionId: string | undefined) => Promise<SelectResult>;

	log: Log;
};

/** Where a visible key is. */
export type KeyPlace = {
	/** Action id of the key. */
	id: string;

	/** Id of the device the key is on. */
	device: string;

	/** Where on the device, counted from 0; `undefined` for a key that has no place of its own. */
	row?: number;
	column?: number;
};

/**
 * Numbers the visible keys of each device in reading order, from 0: row by row, and from left to right within a
 * row. A key without a place of its own comes after those that have one.
 * @param keys The visible keys.
 * @returns The number of each key, by action id.
 */
export function numberKeys(keys: KeyPlace[]): Map<string, number> {
	const last = Number.MAX_SAFE_INTEGER;
	const ordered = [...keys].sort(
		(a, b) =>
			a.device.localeCompare(b.device) ||
			(a.row ?? last) - (b.row ?? last) ||
			(a.column ?? last) - (b.column ?? last) ||
			a.id.localeCompare(b.id),
	);

	const numbers = new Map<string, number>();
	let device: string | undefined;
	let next = 0;
	for (const key of ordered) {
		if (key.device !== device) {
			device = key.device;
			next = 0;
		}

		numbers.set(key.id, next++);
	}

	return numbers;
}

/**
 * Key that shows one tab of iTerm: its title, and what the tab says about itself (working, waiting, done, idle).
 * Pressing it brings that tab to the front.
 *
 * No key is tied to a tab. The keys of this action that are on the visible page show, in reading order, the tabs
 * that have a status, in the order of the tab bar: put four in a row and they are the first four such tabs. The
 * plugin has no settings to say otherwise in, and a tab has nothing lasting to be told by: its title changes with
 * what the agent in it is doing, and its place when another tab is closed.
 *
 * iTerm is only asked while one of these keys is visible.
 */
@action({ UUID: ITERM_TAB_ACTION_UUID })
export class ITermTabAction extends SingletonAction {
	readonly #monitor: ITermMonitor;
	readonly #select: ITermTabKeys["select"];
	readonly #log: Log;
	readonly #painter: KeyPainter;
	readonly #keys: KeySwitch;

	/** Whether something changed since the keys were last drawn, or while they were being drawn. */
	#stale = false;

	/** The drawing under way. */
	#drawing?: Promise<void>;

	constructor({ monitor, select, log }: ITermTabKeys) {
		super();
		this.#monitor = monitor;
		this.#select = select;
		this.#log = log;
		this.#painter = new KeyPainter(log);
		this.#keys = new KeySwitch(
			() => monitor.start(),
			() => monitor.stop(),
		);
		monitor.subscribe(() => void this.#refresh());
	}

	/** @inheritdoc */
	override async onWillAppear(ev: WillAppearEvent): Promise<void> {
		this.#painter.forget(ev.action.id);
		this.#keys.appear(ev.action.id);
		await this.#refresh();
	}

	/** @inheritdoc */
	override async onWillDisappear(ev: WillDisappearEvent): Promise<void> {
		this.#painter.forget(ev.action.id);
		this.#keys.disappear(ev.action.id);

		// The keys that stay move up to the tabs the one that left was showing. It is no longer among the visible.
		await this.#refresh();
	}

	/** @inheritdoc */
	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		try {
			const tab = this.#tabs().get(ev.action.id);
			if ((await this.#select(tab?.sessionId)) === "none") {
				await ev.action.showAlert();
			}
		} catch (error) {
			this.#log.error("Failed to bring the tab to the front", error);
			await ev.action.showAlert();
		}
	}

	/**
	 * Works out which tab each visible key shows.
	 * @returns The tab of each key that has one, by action id.
	 */
	#tabs(): Map<string, ITermTab> {
		const snapshot = this.#monitor.snapshot();
		const shown = new Map<string, ITermTab>();
		if (snapshot.status !== "ok") {
			return shown;
		}

		const places: KeyPlace[] = [];
		for (const visible of this.actions) {
			if (visible.isKey()) {
				places.push({ id: visible.id, device: visible.device.id, ...visible.coordinates });
			}
		}

		for (const [id, number] of numberKeys(places)) {
			const tab = snapshot.tabs[number];
			if (tab !== undefined) {
				shown.set(id, tab);
			}
		}

		return shown;
	}

	/**
	 * Draws every visible key whose image is out of date. Never rejects: it runs off the monitor, where a failure
	 * nobody catches would end the plugin, the other keys with it.
	 *
	 * Each key has an image of its own, sent one after the other. A change that arrives meanwhile does not start
	 * a second round beside the first, which could leave a key with the older of two images; the round is run
	 * again when it is through.
	 * @returns A promise that settles when the keys show what is known.
	 */
	#refresh(): Promise<void> {
		this.#stale = true;
		this.#drawing ??= (async () => {
			try {
				while (this.#stale) {
					this.#stale = false;
					await this.#draw();
				}
			} catch (error) {
				this.#log.error("Failed to draw an iTerm Tab key", error);
			} finally {
				this.#drawing = undefined;
			}
		})();
		return this.#drawing;
	}

	/** Sends each visible key its image. */
	async #draw(): Promise<void> {
		const snapshot = this.#monitor.snapshot();
		const tabs = this.#tabs();
		for (const visible of this.actions) {
			const tab = tabs.get(visible.id);
			const face: TabFace =
				snapshot.status === "unreadable"
					? { kind: "unreadable", denied: snapshot.denied }
					: tab === undefined
						? { kind: "none" }
						: { kind: "tab", title: tab.title, status: tab.status };
			await this.#painter.paintKey(visible, toDataUrl(renderTabImage(face)));
		}
	}
}

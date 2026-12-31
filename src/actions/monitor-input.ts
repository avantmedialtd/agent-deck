import {
	action,
	type DidReceiveSettingsEvent,
	type KeyDownEvent,
	SingletonAction,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";

import { MONITOR_INPUT_ACTION_UUID } from "../config";
import type { InputMonitor } from "../monitors/input-monitor";
import { fieldsOf, nameOfInput, readCode, readColor, readLabel, readSerial } from "../monitors/settings";
import { type InputFace, renderInputImage } from "../render/input-image";
import { toDataUrl } from "../render/key-image";
import type { Log } from "../server/hook-server";
import { KeyPainter } from "./key-painter";
import { answerMonitorList, type MessageEvent, type MonitorList } from "./monitor-list";

/** What the Monitor Input keys are built from. */
export type MonitorInputKeys = MonitorList & {
	/** Knows which input each monitor shows, and switches them. */
	monitor: InputMonitor;
};

/** What a key is set to. */
export type KeySettings = {
	/** Serial number of the monitor; `undefined` until one is chosen. */
	serial?: string;

	/** Code of the input; `undefined` until one is chosen. */
	input?: number;

	/** What the key says. */
	label: string;

	/** The key's colour, as `#rrggbb`. */
	color: string;
};

/**
 * Reads what a key is set to.
 * @param settings The settings, as Stream Deck keeps them for the key.
 * @returns What they say; what makes no sense is left out, or replaced by what a new key has.
 */
export function readSettings(settings: unknown): KeySettings {
	const { monitor, input, label, color } = fieldsOf(settings);
	const code = readCode(input);
	return {
		serial: readSerial(monitor),
		input: code,
		label: readLabel(label) || (code === undefined ? "" : nameOfInput(code)),
		color: readColor(color),
	};
}

/**
 * Key that switches a monitor to one of its inputs, and with it a monitor that has a KVM switch to the computer on
 * that input. It is filled in while the monitor shows that input. Which monitor and which input, and the key's
 * label and colour, are its settings: one key per input.
 *
 * A monitor is only asked for its input while a key that is set to it is visible.
 */
@action({ UUID: MONITOR_INPUT_ACTION_UUID })
export class MonitorInputAction extends SingletonAction {
	readonly #monitor: InputMonitor;
	readonly #list: MonitorList;
	readonly #log: Log;
	readonly #painter: KeyPainter;

	/** What each visible key is set to, by action id. */
	readonly #settings = new Map<string, KeySettings>();

	constructor({ monitor, list, reply, log }: MonitorInputKeys) {
		super();
		this.#monitor = monitor;
		this.#list = { list, reply, log };
		this.#log = log;
		this.#painter = new KeyPainter(log);
		monitor.subscribe(() => void this.#refresh());
	}

	/** @inheritdoc */
	override async onWillAppear(ev: WillAppearEvent): Promise<void> {
		this.#painter.forget(ev.action.id);
		await this.#take(ev.action.id, ev.payload.settings);
	}

	/** @inheritdoc */
	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent): Promise<void> {
		await this.#take(ev.action.id, ev.payload.settings);
	}

	/** @inheritdoc */
	override onWillDisappear(ev: WillDisappearEvent): void {
		this.#painter.forget(ev.action.id);
		this.#settings.delete(ev.action.id);
		this.#watch();
	}

	/** @inheritdoc */
	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		try {
			// Also when the monitor is thought to show the input already: it may have been switched since it was asked.
			const { serial, input } = readSettings(ev.payload.settings);
			if (serial === undefined || input === undefined || !(await this.#monitor.switchTo(serial, input))) {
				await ev.action.showAlert();
			}
		} catch (error) {
			this.#log.error("Failed to switch the monitor", error);
		}
	}

	/** @inheritdoc */
	override async onSendToPlugin(ev: MessageEvent): Promise<void> {
		await answerMonitorList(ev.payload, this.#list);
	}

	/**
	 * Takes in what a key is set to.
	 * @param id Action id of the key.
	 * @param settings The key's settings.
	 */
	async #take(id: string, settings: unknown): Promise<void> {
		this.#settings.set(id, readSettings(settings));
		this.#watch();
		await this.#refresh();
	}

	/** Has the monitors watched that the visible keys are set to, and no others. */
	#watch(): void {
		this.#monitor.watch(
			this,
			[...this.#settings.values()].flatMap(({ serial, input }) => (serial === undefined || input === undefined ? [] : [serial])),
		);
	}

	/**
	 * Works out what a key shows.
	 * @param settings What it is set to.
	 * @returns What to draw.
	 */
	#face({ serial, input, label, color }: KeySettings): InputFace {
		if (serial === undefined || input === undefined) {
			return { kind: "unset" };
		}

		const snapshot = this.#monitor.snapshot(serial);
		if (snapshot.status === "missing") {
			return { kind: "missing" };
		}

		const state =
			snapshot.status === "unavailable"
				? "unavailable"
				: snapshot.status === "loading" || snapshot.input !== input
					? "off"
					: snapshot.stale
						? "last"
						: "on";
		return { kind: "input", label, color, state };
	}

	/**
	 * Draws every visible key whose image is out of date. Never rejects: it runs off the monitor, where a failure
	 * nobody catches would end the plugin, the other keys with it.
	 */
	async #refresh(): Promise<void> {
		try {
			for (const visible of this.actions) {
				const settings = this.#settings.get(visible.id);
				if (settings !== undefined) {
					// Worked out as the key's turn comes, so that a round that began earlier never sends an older image.
					await this.#painter.paintKey(visible, toDataUrl(renderInputImage(this.#face(settings))));
				}
			}
		} catch (error) {
			this.#log.error("Failed to draw a Monitor Input key", error);
		}
	}
}

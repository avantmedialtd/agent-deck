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
import type { M1ddc } from "../monitors/m1ddc";
import { type InputFace, renderInputImage } from "../render/input-image";
import { toDataUrl } from "../render/key-image";
import type { Log } from "../server/hook-server";
import { KeyPainter } from "./key-painter";

/** The event of a message from a settings page. */
type MessageEvent = Parameters<NonNullable<SingletonAction["onSendToPlugin"]>>[0];

/** What a settings page can send and be sent. */
type JsonValue = MessageEvent["payload"];

/** What the Monitor Input keys are built from. */
export type MonitorInputKeys = {
	/** Knows which input each monitor shows, and switches them. */
	monitor: InputMonitor;

	/** Lists the monitors, for the settings page to offer. */
	list: M1ddc["list"];

	/** Sends something to the settings page that is open. */
	reply: (payload: JsonValue) => Promise<void>;

	log: Log;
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

/** The colour of a key that has not been given one. The settings page has the same. */
const DEFAULT_COLOR = "#58a6ff";

/** What a key says that has not been given a label: the input's name, by its code. 19 is what BenQ uses. */
const INPUT_NAMES: Record<number, string> = {
	15: "DP 1",
	16: "DP 2",
	17: "HDMI 1",
	18: "HDMI 2",
	19: "USB-C",
	27: "USB-C",
};

/**
 * Reads what a key is set to.
 * @param settings The settings, as Stream Deck keeps them for the key.
 * @returns What they say; what makes no sense is left out, or replaced by what a new key has.
 */
export function readSettings(settings: unknown): KeySettings {
	const { monitor, input, label, color } = (settings !== null && typeof settings === "object" ? settings : {}) as Record<string, unknown>;
	const code = typeof input === "number" && Number.isInteger(input) && input >= 1 && input <= 65_535 ? input : undefined;
	const named = typeof label === "string" ? label.trim() : "";
	return {
		// Goes to m1ddc as an argument, which cannot hold just any character.
		serial: typeof monitor === "string" && /^[\x21-\x7e][\x20-\x7e]{0,63}$/.test(monitor) ? monitor : undefined,
		input: code,
		label: named !== "" ? named : code === undefined ? "" : (INPUT_NAMES[code] ?? `INPUT ${code}`),
		color: typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color : DEFAULT_COLOR,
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
	readonly #list: MonitorInputKeys["list"];
	readonly #reply: MonitorInputKeys["reply"];
	readonly #log: Log;
	readonly #painter: KeyPainter;

	/** What each visible key is set to, by action id. */
	readonly #settings = new Map<string, KeySettings>();

	constructor({ monitor, list, reply, log }: MonitorInputKeys) {
		super();
		this.#monitor = monitor;
		this.#list = list;
		this.#reply = reply;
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
		const { payload } = ev;
		if (payload === null || typeof payload !== "object" || Array.isArray(payload) || payload.event !== "listMonitors") {
			return;
		}

		try {
			const answer = await this.#list();
			if (answer.kind === "failed") {
				this.#log.warn(`Could not list the monitors: ${answer.reason}`);
			}

			await this.#reply({ event: "monitors", outcome: answer.kind, monitors: answer.kind === "ok" ? answer.value : [] });
		} catch (error) {
			this.#log.error("Failed to tell the settings page about the monitors", error);
		}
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
		this.#monitor.watch([...this.#settings.values()].flatMap(({ serial, input }) => (serial === undefined || input === undefined ? [] : [serial])));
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

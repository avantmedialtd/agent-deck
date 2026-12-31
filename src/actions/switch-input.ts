import {
	action,
	type DialRotateEvent,
	type DialDownEvent,
	type DidReceiveSettingsEvent,
	SingletonAction,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";

import { SWITCH_INPUT_ACTION_UUID, SWITCH_INPUT_CHOICE_MS, SWITCH_INPUT_FAILED_MS } from "../config";
import type { InputMonitor } from "../monitors/input-monitor";
import { fieldsOf, type InputSetting, nameOfInput, readCode, readColor, readLabel, readSerial } from "../monitors/settings";
import { type InputDialFace, renderInputDialImage } from "../render/input-dial-image";
import { answerMonitorList, type MessageEvent, type MonitorList } from "./monitor-list";

/** What a dial is set to. */
export type DialSettings = {
	/** Serial number of the monitor; `undefined` until one is chosen. */
	serial?: string;

	/** The inputs the dial goes through, in order. */
	inputs: InputSetting[];
};

/** A visible dial. */
type Dial = {
	settings: DialSettings;

	/** The input the dial was turned to and that waits for a press; `sent` once it was pressed. */
	choice?: { index: number; sent: boolean };

	/** Whether the last switch failed a moment ago. */
	failed: boolean;

	/** Takes the choice, or word of the failure, off the touch strip again. */
	timer?: NodeJS.Timeout;

	/** The image the touch strip was last sent. */
	shown?: string;
};

/** The most inputs a dial goes through; the settings page offers no more. */
const MOST_INPUTS = 10;

/**
 * Reads what a dial is set to.
 * @param settings The settings, as Stream Deck keeps them for the dial.
 * @returns What they say. An input that is not filled in, or that is there already, is left out.
 */
export function readDialSettings(settings: unknown): DialSettings {
	const { monitor, inputs } = fieldsOf(settings);
	const read = new Map<number, InputSetting>();
	for (const entry of Array.isArray(inputs) ? inputs : []) {
		const { input, label, color } = fieldsOf(entry);
		const code = readCode(input);
		if (code !== undefined && !read.has(code) && read.size < MOST_INPUTS) {
			read.set(code, { input: code, label: readLabel(label) || nameOfInput(code), color: readColor(color) });
		}
	}

	return { serial: readSerial(monitor), inputs: [...read.values()] };
}

/**
 * Dial that goes through the inputs of a monitor. Turning it only shows them on the touch strip; pressing it switches
 * the monitor to the one shown. A choice that is not pressed is dropped after a while.
 *
 * Which monitor and which inputs, each with a label and a colour, are the dial's settings. The monitor is only asked
 * for its input while a dial or a key that is set to it is visible.
 */
@action({ UUID: SWITCH_INPUT_ACTION_UUID })
export class SwitchInputAction extends SingletonAction {
	readonly #monitor: InputMonitor;
	readonly #list: MonitorList;

	/** The visible dials, by action id. */
	readonly #dials = new Map<string, Dial>();

	/**
	 * @param monitor Knows which input each monitor shows, and switches them.
	 * @param list Tells the settings page about the monitors.
	 */
	constructor(monitor: InputMonitor, list: MonitorList) {
		super();
		this.#monitor = monitor;
		this.#list = list;
		monitor.subscribe(() => void this.#refresh());
	}

	/** @inheritdoc */
	override async onWillAppear(ev: WillAppearEvent): Promise<void> {
		await this.#take(ev.action.id, ev.payload.settings);
	}

	/** @inheritdoc */
	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent): Promise<void> {
		await this.#take(ev.action.id, ev.payload.settings);
	}

	/** @inheritdoc */
	override onWillDisappear(ev: WillDisappearEvent): void {
		clearTimeout(this.#dials.get(ev.action.id)?.timer);
		this.#dials.delete(ev.action.id);
		this.#watch();
	}

	/** @inheritdoc */
	override async onDialRotate(ev: DialRotateEvent): Promise<void> {
		const dial = this.#dials.get(ev.action.id);
		const { ticks } = ev.payload;
		if (dial === undefined || ticks === 0 || !this.#canChoose(dial.settings)) {
			return;
		}

		// From the input on screen, the first time. When that is none of the dial's, or not known, a turn to the right
		// begins with the first of them and one to the left with the last.
		const { inputs } = dial.settings;
		const from = dial.choice?.index ?? this.#onScreen(dial.settings)?.index ?? (ticks > 0 ? -1 : 0);
		const index = (((from + ticks) % inputs.length) + inputs.length) % inputs.length;
		dial.choice = { index, sent: false };
		dial.failed = false;
		this.#clearLater(dial, SWITCH_INPUT_CHOICE_MS);
		await this.#refresh();
	}

	/** @inheritdoc */
	override async onDialDown(ev: DialDownEvent): Promise<void> {
		const dial = this.#dials.get(ev.action.id);
		const { choice, settings } = dial ?? {};
		if (dial === undefined || choice === undefined || choice.sent || settings?.serial === undefined || !this.#canChoose(settings)) {
			// Nothing was chosen, or it is not what the touch strip shows, so there is nothing to confirm.
			return;
		}

		choice.sent = true;
		clearTimeout(dial.timer);
		let switched = false;
		try {
			// Also when it is thought to be on screen already: the monitor may have been switched since it was asked.
			switched = await this.#monitor.switchTo(settings.serial, settings.inputs[choice.index].input);
		} catch (error) {
			this.#list.log.error("Failed to switch the monitor", error);
		}

		// Unless the dial was turned on meanwhile, or is gone.
		if (dial.choice === choice && this.#dials.get(ev.action.id) === dial) {
			dial.choice = undefined;
			dial.failed = !switched;
			if (dial.failed) {
				this.#clearLater(dial, SWITCH_INPUT_FAILED_MS);
			}

			await this.#refresh();
		}
	}

	/** @inheritdoc */
	override async onSendToPlugin(ev: MessageEvent): Promise<void> {
		await answerMonitorList(ev.payload, this.#list);
	}

	/**
	 * Takes in what a dial is set to. What was being chosen on it is dropped.
	 * @param id Action id of the dial.
	 * @param settings The dial's settings.
	 */
	async #take(id: string, settings: unknown): Promise<void> {
		clearTimeout(this.#dials.get(id)?.timer);
		this.#dials.set(id, { settings: readDialSettings(settings), failed: false });
		this.#watch();
		await this.#refresh();
	}

	/** Has the monitors watched that the visible dials are set to, and no others. */
	#watch(): void {
		this.#monitor.watch(
			this,
			[...this.#dials.values()].flatMap(({ settings: { serial, inputs } }) => (serial === undefined || inputs.length === 0 ? [] : [serial])),
		);
	}

	/**
	 * Tells whether the touch strip shows what a dial is turned to, rather than what keeps it from working.
	 * @param settings What the dial is set to.
	 * @returns Whether it does.
	 */
	#canChoose({ serial, inputs }: DialSettings): boolean {
		return serial !== undefined && inputs.length > 0 && this.#monitor.snapshot(serial).status !== "missing";
	}

	/**
	 * Goes back to showing the input on screen after a while.
	 * @param dial The dial.
	 * @param delay How long until then, in milliseconds.
	 */
	#clearLater(dial: Dial, delay: number): void {
		clearTimeout(dial.timer);
		dial.timer = setTimeout(() => {
			dial.choice = undefined;
			dial.failed = false;
			void this.#refresh();
		}, delay);
		// Must not keep the process alive by itself; see HookServer.
		dial.timer.unref();
	}

	/**
	 * Finds which of a dial's inputs is on screen.
	 * @param settings What the dial is set to.
	 * @returns The input's place, and whether that is only what the monitor said last; `undefined` when it is none of
	 * them or not known.
	 */
	#onScreen({ serial, inputs }: DialSettings): { index: number; stale: boolean } | undefined {
		const snapshot = serial === undefined ? undefined : this.#monitor.snapshot(serial);
		if (snapshot?.status !== "ok") {
			return undefined;
		}

		const index = inputs.findIndex(({ input }) => input === snapshot.input);
		return index === -1 ? undefined : { index, stale: snapshot.stale };
	}

	/**
	 * Works out what the touch strip shows above a dial.
	 * @param dial The dial.
	 * @returns What to draw.
	 */
	#face({ settings, choice, failed }: Dial): InputDialFace {
		const { serial, inputs } = settings;
		if (serial === undefined || inputs.length === 0) {
			return { kind: "message", text: "SET UP", hint: "in Stream Deck" };
		}

		const snapshot = this.#monitor.snapshot(serial);
		if (snapshot.status === "missing") {
			return { kind: "message", text: "NO M1DDC", hint: "brew install m1ddc" };
		}

		if (failed) {
			return { kind: "message", text: "FAILED", hint: "not switched" };
		}

		const onScreen = this.#onScreen(settings);
		const count = inputs.length;
		if (choice !== undefined) {
			const { label, color } = inputs[choice.index];
			return { kind: "choosing", label, color, onScreen: onScreen?.index === choice.index && !onScreen.stale, index: choice.index, count };
		}

		if (onScreen !== undefined) {
			const { label, color } = inputs[onScreen.index];
			return { kind: "shown", label, color, stale: onScreen.stale, index: onScreen.index, count };
		}

		const text = snapshot.status === "ok" ? nameOfInput(snapshot.input) : snapshot.status === "unavailable" ? "NO ANSWER" : "INPUT";
		return { kind: "message", text, hint: "turn to choose" };
	}

	/** Draws on the touch strip above every dial whose image is out of date. Never rejects: it runs off timers too. */
	async #refresh(): Promise<void> {
		try {
			for (const visible of this.actions) {
				const dial = this.#dials.get(visible.id);
				if (dial === undefined || !visible.isDial()) {
					continue;
				}

				// Unlike a key, the touch strip is only documented to take an SVG in base64.
				const image = `data:image/svg+xml;base64,${Buffer.from(renderInputDialImage(this.#face(dial))).toString("base64")}`;
				if (dial.shown !== image) {
					dial.shown = image;
					await visible.setFeedback({ "full-canvas": image }).catch((error: unknown) => {
						dial.shown = undefined;
						throw error;
					});
				}
			}
		} catch (error) {
			this.#list.log.error("Failed to draw a Switch Input dial", error);
		}
	}
}

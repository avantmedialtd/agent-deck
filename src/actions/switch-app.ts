import {
	action,
	type DialDownEvent,
	type DialRotateEvent,
	type FeedbackPayload,
	SingletonAction,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";

import { SWITCH_ACTION_UUID } from "../config";
import type { Log } from "../server/hook-server";
import type { Switcher, SwitchFace } from "../switcher/switcher";
import { KeySwitch } from "./key-switch";

/** Shown while no application is, relative to the plugin's folder. The layout starts out with it as well. */
const GLYPH = "imgs/actions/switch-app/dial.png";

/** Dial that goes through the running applications, and brings the one it stops at to the front. */
@action({ UUID: SWITCH_ACTION_UUID })
export class SwitchAppAction extends SingletonAction {
	readonly #switcher: Switcher;
	readonly #log: Log;
	readonly #dials: KeySwitch;

	constructor(switcher: Switcher, log: Log) {
		super();
		this.#switcher = switcher;
		this.#log = log;
		this.#dials = new KeySwitch(
			() => switcher.start(),
			() => switcher.stop(),
		);
		switcher.subscribe((face) => void this.#show(face));
	}

	/** @inheritdoc */
	override async onWillAppear(ev: WillAppearEvent): Promise<void> {
		this.#dials.appear(ev.action.id);
		await this.#show({ kind: "idle" });
	}

	/** @inheritdoc */
	override onWillDisappear(ev: WillDisappearEvent): void {
		this.#dials.disappear(ev.action.id);
	}

	/** @inheritdoc */
	override onDialRotate(ev: DialRotateEvent): void {
		// Turning the dial while it is held down turns it all the same.
		this.#switcher.turn(ev.payload.ticks);
	}

	/** @inheritdoc */
	override onDialDown(_ev: DialDownEvent): void {
		this.#switcher.press();
	}

	/** Draws on the touch strip above every visible dial of the action. Never rejects: nobody waits for it. */
	async #show(face: SwitchFace): Promise<void> {
		try {
			const feedback = feedbackOf(face);
			await Promise.all([...this.actions].map((visible) => (visible.isDial() ? visible.setFeedback(feedback) : undefined)));
		} catch (error) {
			this.#log.error("Failed to draw the Switch App dial", error);
		}
	}
}

/** Tells what each item of `layouts/switch-app.json` is to show. */
function feedbackOf(face: SwitchFace): FeedbackPayload {
	if (face.kind === "idle" || face.kind === "failed") {
		return { app: GLYPH, name: face.kind === "idle" ? "Switch app" : "FAILED", previous: picture(), next: picture() };
	}

	const beside = face.kind === "choosing" ? face : undefined;
	return {
		app: face.app.large === undefined ? GLYPH : `data:image/png;base64,${face.app.large}`,
		name: face.app.name,
		previous: picture(beside?.previous?.small),
		next: picture(beside?.next?.small),
	};
}

/** Shows an image beside the middle one, or nothing. */
function picture(png?: string): { enabled: boolean; value?: string } {
	return png === undefined ? { enabled: false } : { enabled: true, value: `data:image/png;base64,${png}` };
}

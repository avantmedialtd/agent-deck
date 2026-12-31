import { action, type DialRotateEvent, SingletonAction, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";

import { TILE_ACTION_UUID, TILE_SHOW_MS } from "../config";
import { renderTileImage, type TileFace } from "../render/tile-image";
import type { Log } from "../server/hook-server";
import type { Tiler, TileResult } from "../tiling/tiler";
import { KeySwitch } from "./key-switch";

/** Dial that puts the active window in the half of the screen it is turned towards, and on to the next display. */
@action({ UUID: TILE_ACTION_UUID })
export class TileAction extends SingletonAction {
	readonly #tiler: Tiler;
	readonly #log: Log;
	readonly #dials: KeySwitch;

	/** Takes the outcome of the last turn off the touch strip again. */
	#clear?: NodeJS.Timeout;

	constructor(tiler: Tiler, log: Log) {
		super();
		this.#tiler = tiler;
		this.#log = log;
		this.#dials = new KeySwitch(
			() => tiler.start(),
			() => tiler.stop(),
		);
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
	override async onDialRotate(ev: DialRotateEvent): Promise<void> {
		const result = await this.#tiler.turn(ev.payload.ticks);
		clearTimeout(this.#clear);
		this.#clear = setTimeout(() => void this.#show({ kind: "idle" }), TILE_SHOW_MS);
		// Must not keep the process alive by itself; see HookServer.
		this.#clear.unref();
		await this.#show(faceOf(result));
	}

	/** Draws on the touch strip above every visible dial of the action. Never rejects: it runs off a timer too. */
	async #show(face: TileFace): Promise<void> {
		try {
			// Unlike a key, the touch strip is only documented to take an SVG in base64.
			const image = `data:image/svg+xml;base64,${Buffer.from(renderTileImage(face)).toString("base64")}`;
			for (const visible of this.actions) {
				if (visible.isDial()) {
					await visible.setFeedback({ "full-canvas": image });
				}
			}
		} catch (error) {
			this.#log.error("Failed to draw the Tile Window dial", error);
		}
	}
}

/** Tells what to show for the outcome of a turn. */
function faceOf(result: TileResult): TileFace {
	switch (result.kind) {
		case "tiled":
			return result;
		case "none":
			return { kind: "message", text: "NO WINDOW" };
		case "denied":
			return { kind: "message", text: "NO ACCESS", hint: "allow in Settings" };
		case "failed":
			return { kind: "message", text: "FAILED" };
	}
}

import { type Helper, helperCommand, type StartHelper } from "../osascript/helper";
import type { Rect } from "./plan";
import { TILE_SCRIPT } from "./script";

/** What is asked of the script; see {@link TILE_SCRIPT}. */
export type TileRequest = { do: "look" } | { do: "place"; frame: Rect; right: boolean };

/** What the script answers. */
export type TileAnswer = { window?: Rect; same?: boolean; screens?: Rect[]; none?: string; message?: string };

/** A running script. */
export type TileHelper = Helper<TileRequest, TileAnswer>;

/** Starts a helper; see {@link StartHelper}. */
export type StartTileHelper = StartHelper<TileRequest, TileAnswer>;

/**
 * Builds what starts {@link TILE_SCRIPT}.
 * @param timeoutMs How long an answer may take, in milliseconds, before the script is taken for stuck and ended.
 * @returns What starts the script.
 */
export function tileHelper(timeoutMs: number): StartTileHelper {
	return helperCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", TILE_SCRIPT], timeoutMs);
}

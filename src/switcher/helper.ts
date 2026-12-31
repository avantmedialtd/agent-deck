import { type Helper, helperCommand, type StartHelper } from "../osascript/helper";
import { SWITCH_SCRIPT } from "./script";

/** An application that runs. */
export type App = {
	pid: number;
	name: string;

	/** Absolute path of its bundle; `undefined` for a bare executable, such as a development build. */
	bundle?: string;
};

/** What an application looks like: PNG images in base64, for the middle of the touch strip and for beside it. */
export type AppIcon = { large?: string; small?: string };

/** What is asked of the script; see {@link SWITCH_SCRIPT}. */
export type SwitchRequest = { do: "list" } | { do: "icon"; pid: number };

/** What the script answers. */
export type SwitchAnswer = AppIcon & { apps?: App[]; front?: boolean; error?: string };

/** A running script. */
export type SwitchHelper = Helper<SwitchRequest, SwitchAnswer>;

/** Starts a helper; see {@link StartHelper}. */
export type StartSwitchHelper = StartHelper<SwitchRequest, SwitchAnswer>;

/**
 * Builds what starts {@link SWITCH_SCRIPT}.
 * @param timeoutMs How long an answer may take, in milliseconds, before the script is taken for stuck and ended.
 * @returns What starts the script.
 */
export function switchHelper(timeoutMs: number): StartSwitchHelper {
	return helperCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", SWITCH_SCRIPT], timeoutMs);
}

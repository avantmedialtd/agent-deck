import { activateProcess } from "../focus/activate";
import { run } from "../sessions/processes";
import type { App } from "./helper";

/**
 * Brings an application to the front, the way a click on it in the Dock does: a hidden one is shown, and one
 * without a window may open one.
 * @param app The application.
 * @param runCommand What to run commands with; replaced in tests.
 * @returns Whether it could be.
 */
export async function activateApp(app: App, runCommand: typeof run = run): Promise<boolean> {
	if (app.bundle !== undefined) {
		return (await runCommand("/usr/bin/open", ["-a", app.bundle], 3_000)).ok;
	}

	// `open` would run a bare executable a second time, in a terminal.
	const { ok, stdout } = await activateProcess(app.pid, runCommand);
	return ok && stdout.trim() === "app";
}

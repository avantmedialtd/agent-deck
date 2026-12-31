import type { CommandResult, run } from "../sessions/processes";

/**
 * Brings the application a process is to the front, whether or not it has a bundle: a development build of
 * SpecForge's app is a bare executable, which `open` would run a second time, in a terminal. Argument: the pid.
 * Prints `app` when it was activated, `failed` and the error's number when it could not be, and nothing when the
 * process is no application, as SpecForge's standalone server is none.
 *
 * It sends what `open` sends an application that runs: that it was reopened, at which SpecForge shows a window
 * that was closed to the menu bar, and that it is to come forward. `NSRunningApplication` has a method for the
 * second, which is of no use here: macOS ignores it when a program in the background calls it, and it answers
 * that it worked.
 */
const ACTIVATE_SCRIPT = `
ObjC.import("AppKit");

function run(argv) {
	const pid = Number(argv[0]);
	if ($.NSRunningApplication.runningApplicationWithProcessIdentifier(pid).isNil()) {
		return "";
	}

	const code = (name) => [...name].reduce((sum, letter) => sum * 256 + letter.charCodeAt(0), 0);
	const target = $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(pid);
	const send = (eventClass, eventId) => {
		const event = $.NSAppleEventDescriptor.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(
			code(eventClass), code(eventId), target, -1, 0);
		const error = Ref();
		const waitForReply = 3;
		return event.sendEventWithOptionsTimeoutError(waitForReply, 3, error).isNil() ? Number(error[0].code) : 0;
	};

	send("aevt", "rapp");
	const failure = send("misc", "actv");
	return failure === 0 ? "app" : "failed " + failure;
}
`;

/**
 * Brings the application a process is to the front, for one that `open` cannot: a program without a bundle.
 * May need the user's leave to control the application, for which macOS then asks.
 * @param pid The process.
 * @param runCommand What to run the script with.
 * @returns What came of the script, which prints `app` when the application was activated.
 */
export function activateProcess(pid: number, runCommand: typeof run): Promise<CommandResult> {
	return runCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", ACTIVATE_SCRIPT, "--", String(pid)], 8_000);
}

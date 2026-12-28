import { describe, expect, it } from "vitest";

import { FIELD_END, ROW_END } from "./script";
import { parseReport } from "./tabs";

/** Builds a report of sessions, each given as window, tab, session id, title and status. */
function report(...rows: (string | number)[][]): string {
	return ["on", ...rows.map((row) => row.join(FIELD_END))].join(ROW_END);
}

describe("parseReport", () => {
	it("lists the tabs that have a status, each with its title and the session to go to", () => {
		expect(parseReport(report([20, 1, "A", "Lighthouse (claude)", "done"], [20, 2, "B", "Paperwork (claude)", "working"]))).toEqual({
			kind: "tabs",
			tabs: [
				{ sessionId: "A", title: "Lighthouse (claude)", status: "done" },
				{ sessionId: "B", title: "Paperwork (claude)", status: "working" },
			],
		});
	});

	it("leaves out a tab that says nothing about itself, such as a shell", () => {
		expect(parseReport(report([20, 1, "A", "-zsh", ""], [20, 2, "B", "api (claude)", "idle"]))).toEqual({
			kind: "tabs",
			tabs: [{ sessionId: "B", title: "api (claude)", status: "idle" }],
		});
	});

	it("knows iTerm without windows, and with none that has a status", () => {
		expect(parseReport("on")).toEqual({ kind: "tabs", tabs: [] });
		expect(parseReport(report([1, 1, "A", "-zsh", ""]))).toEqual({ kind: "tabs", tabs: [] });
	});

	it("orders windows by when they were opened and tabs by the tab bar, whichever window is in front", () => {
		const tabs = parseReport(
			report([20, 2, "D", "four", "idle"], [20, 1, "C", "three", "idle"], [10, 2, "B", "two", "idle"], [10, 1, "A", "one", "idle"]),
		);
		expect(tabs).toMatchObject({ tabs: [{ title: "one" }, { title: "two" }, { title: "three" }, { title: "four" }] });
	});

	it("orders tabs by number, not by how the number is spelled", () => {
		const tabs = parseReport(report([1, 10, "B", "tenth", "idle"], [1, 9, "A", "ninth", "idle"]));
		expect(tabs).toMatchObject({ tabs: [{ title: "ninth" }, { title: "tenth" }] });
	});

	it("shows the most urgent status of a tab with several panes, and goes to the pane that has it", () => {
		const panes = (...statuses: string[]) =>
			parseReport(report(...statuses.map((status, index) => [1, 1, `pane-${index}`, "split", status])));

		expect(panes("idle", "working", "")).toMatchObject({ tabs: [{ sessionId: "pane-1", status: "working" }] });
		expect(panes("working", "error")).toMatchObject({ tabs: [{ sessionId: "pane-1", status: "error" }] });
		expect(panes("error", "done")).toMatchObject({ tabs: [{ sessionId: "pane-1", status: "done" }] });
		expect(panes("done", "idle", "waiting")).toMatchObject({ tabs: [{ sessionId: "pane-2", status: "waiting" }] });
	});

	it("goes to the first of two panes with the same status", () => {
		expect(parseReport(report([1, 1, "A", "split", "working"], [1, 1, "B", "split", "working"]))).toMatchObject({
			tabs: [{ sessionId: "A" }],
		});
	});

	it("keeps a status iTerm has no name for, below every one it has", () => {
		expect(parseReport(report([1, 1, "A", "build", "Compiling"]))).toMatchObject({ tabs: [{ status: "Compiling" }] });
		expect(parseReport(report([1, 1, "A", "split", "Compiling"], [1, 1, "B", "split", "idle"]))).toMatchObject({
			tabs: [{ sessionId: "B", status: "idle" }],
		});
	});

	it("tells a status by its name however it is capitalised, and shows it as it was set", () => {
		expect(parseReport(report([1, 1, "A", "split", "idle"], [1, 1, "B", "split", " Waiting "]))).toMatchObject({
			tabs: [{ sessionId: "B", status: "Waiting" }],
		});
	});

	it("keeps a title as it is, whatever is in it", () => {
		const title = "OC | docs review\n<&> (opencode)";
		expect(parseReport(report([1, 1, "A", title, "idle"]))).toMatchObject({ tabs: [{ title }] });
	});

	it("skips a row that is not what the script writes", () => {
		expect(
			parseReport(
				report(
					[1, 1, "A", `a title with a ${FIELD_END} in it`, "idle"],
					["x", 1, "B", "no window", "idle"],
					[1, "y", "C", "no tab", "idle"],
					[1, 2, "", "no session", "idle"],
					[1, 3, "D", "no status field"],
					[1, 4, "E", "fine", "idle"],
				),
			),
		).toEqual({ kind: "tabs", tabs: [{ sessionId: "E", title: "fine", status: "idle" }] });
	});

	it("skips a row whose session id is not an id, which a title with separators in it could have made up", () => {
		const tabs = parseReport(
			report(
				[1, 1, '-edo shell script "touch /tmp/pwned"', "forged", "waiting"],
				[1, 2, "-e", "forged", "waiting"],
				[1, 3, "a b", "forged", "waiting"],
				[1, 4, "0A1B2C3D-4E5F-4A6B-8C7D-0E1F2A3B4C5D", "real", "idle"],
			),
		);
		expect(tabs).toEqual({ kind: "tabs", tabs: [{ sessionId: "0A1B2C3D-4E5F-4A6B-8C7D-0E1F2A3B4C5D", title: "real", status: "idle" }] });
	});

	it("keeps the beginning of a title and of a status that go on and on", () => {
		const [tab] = (parseReport(report([1, 1, "A", "t".repeat(100_000), "s".repeat(100_000)])) as { tabs: { title: string; status: string }[] }).tabs;
		expect(tab.title).toBe("t".repeat(200));
		expect(tab.status).toBe("s".repeat(200));
	});

	it("knows that iTerm is not running", () => {
		expect(parseReport("off")).toEqual({ kind: "off" });
	});

	it("reads the number of an error, and takes one it cannot read for no number", () => {
		expect(parseReport(`error${ROW_END}-1743${FIELD_END}Not authorised to send Apple events to iTerm.`)).toEqual({
			kind: "error",
			number: -1743,
		});
		expect(parseReport("error")).toEqual({ kind: "error", number: 0 });
		expect(parseReport(`error${ROW_END}what`)).toEqual({ kind: "error", number: 0 });
	});

	it("does not take anything else for a report", () => {
		expect(parseReport("")).toBeUndefined();
		expect(parseReport("execution error: iTerm got an error")).toBeUndefined();
	});
});

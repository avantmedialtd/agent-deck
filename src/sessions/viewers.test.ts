import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readViewerRecord, SessionViewers } from "./viewers";

/** Builds the record of a background session, as Claude Code writes it while nobody has the session open. */
function record(fields: Record<string, unknown> = {}): string {
	return JSON.stringify({ pid: 100, sessionId: "s1", kind: "bg", startedAt: 1_000, status: "idle", unwatched: true, ...fields });
}

describe("readViewerRecord", () => {
	it("takes a background session for out of sight while its record says so", () => {
		expect(readViewerRecord(record())).toEqual({ sessionId: "s1", watched: false, startedAt: 1_000 });
	});

	it("takes it for open once the field is gone, or says otherwise", () => {
		expect(readViewerRecord(record({ unwatched: undefined }))).toMatchObject({ watched: true });
		expect(readViewerRecord(record({ unwatched: false }))).toMatchObject({ watched: true });
	});

	it("learns nothing from a session of another kind, or from a record without a session", () => {
		expect(readViewerRecord(record({ kind: "interactive", unwatched: undefined }))).toBeNull();
		expect(readViewerRecord(record({ sessionId: undefined }))).toBeNull();
		expect(readViewerRecord(record({ sessionId: "" }))).toBeNull();
		expect(readViewerRecord("[]")).toBeNull();
		expect(readViewerRecord("null")).toBeNull();
	});

	it("tells a record that is not whole from one that says nothing", () => {
		expect(readViewerRecord("")).toBeUndefined();
		expect(readViewerRecord(record().slice(0, 40))).toBeUndefined();
	});

	it("does without the start time", () => {
		expect(readViewerRecord(record({ startedAt: "yesterday" }))).toMatchObject({ startedAt: 0 });
	});
});

describe("SessionViewers", () => {
	let directory: string;
	const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

	beforeEach(async () => {
		directory = await mkdtemp(join(tmpdir(), "agent-deck-viewers-"));
		vi.clearAllMocks();
	});

	afterEach(async () => {
		await rm(directory, { recursive: true, force: true });
	});

	/** Builds viewers that read the temporary directory, and are only ever asked to read it. */
	function setup(at = directory) {
		const onWatched = vi.fn();
		const viewers = new SessionViewers({ directory: at, pollMs: 60_000, onWatched, log });
		return { viewers, onWatched };
	}

	it("knows nothing before the records are read", () => {
		expect(setup().viewers.isWatched("s1")).toBeUndefined();
	});

	it("tells which background sessions are open", async () => {
		await writeFile(join(directory, "100.json"), record());
		await writeFile(join(directory, "200.json"), record({ pid: 200, sessionId: "s2", unwatched: undefined }));
		await writeFile(join(directory, "300.json"), record({ pid: 300, sessionId: "s3", kind: "interactive", unwatched: undefined }));

		const { viewers, onWatched } = setup();
		await viewers.refresh();

		expect(viewers.isWatched("s1")).toBe(false);
		expect(viewers.isWatched("s2")).toBe(true);
		expect(viewers.isWatched("s3")).toBeUndefined();
		expect(viewers.isWatched("s4")).toBeUndefined();
		expect(onWatched).not.toHaveBeenCalled();
	});

	it("reports a session that somebody opens, once", async () => {
		const { viewers, onWatched } = setup();
		await writeFile(join(directory, "100.json"), record());
		await viewers.refresh();

		await writeFile(join(directory, "100.json"), record({ unwatched: undefined }));
		await viewers.refresh();
		await viewers.refresh();
		expect(onWatched.mock.calls).toEqual([["s1"]]);
		expect(viewers.isWatched("s1")).toBe(true);

		// Left again, and opened once more.
		await writeFile(join(directory, "100.json"), record());
		await viewers.refresh();
		expect(viewers.isWatched("s1")).toBe(false);
		await writeFile(join(directory, "100.json"), record({ unwatched: undefined }));
		await viewers.refresh();
		expect(onWatched).toHaveBeenCalledTimes(2);
	});

	it("reads only the records: files named after a pid", async () => {
		await writeFile(join(directory, "100.abc.key"), record());
		await writeFile(join(directory, "notes.json"), record());
		const { viewers } = setup();
		await viewers.refresh();
		expect(viewers.isWatched("s1")).toBeUndefined();
	});

	it("keeps what a record said while it is being rewritten", async () => {
		const { viewers, onWatched } = setup();
		await writeFile(join(directory, "100.json"), record());
		await viewers.refresh();

		await writeFile(join(directory, "100.json"), "");
		await viewers.refresh();
		expect(viewers.isWatched("s1")).toBe(false);

		await writeFile(join(directory, "100.json"), record().slice(0, 30));
		await viewers.refresh();
		expect(viewers.isWatched("s1")).toBe(false);
		expect(onWatched).not.toHaveBeenCalled();
	});

	it("forgets a session whose record is gone", async () => {
		const { viewers } = setup();
		await writeFile(join(directory, "100.json"), record());
		await viewers.refresh();

		await rm(join(directory, "100.json"));
		await viewers.refresh();
		expect(viewers.isWatched("s1")).toBeUndefined();
	});

	it("goes by the process that started last when two records name the same session", async () => {
		// The older process died while the session was open and left its record behind.
		await writeFile(join(directory, "100.json"), record({ unwatched: undefined, startedAt: 1_000 }));
		await writeFile(join(directory, "200.json"), record({ pid: 200, startedAt: 2_000 }));
		const { viewers } = setup();
		await viewers.refresh();
		expect(viewers.isWatched("s1")).toBe(false);
	});

	it("follows a record whose session changes, after /clear for example", async () => {
		const { viewers } = setup();
		await writeFile(join(directory, "100.json"), record());
		await viewers.refresh();

		await writeFile(join(directory, "100.json"), record({ sessionId: "s2" }));
		await viewers.refresh();
		expect(viewers.isWatched("s1")).toBeUndefined();
		expect(viewers.isWatched("s2")).toBe(false);
	});

	it("knows nothing, and says nothing, while Claude Code has no such directory", async () => {
		const { viewers } = setup(join(directory, "missing"));
		await viewers.refresh();
		expect(viewers.isWatched("s1")).toBeUndefined();
		expect(log.warn).not.toHaveBeenCalled();
	});

	it("warns once when the records cannot be read", async () => {
		await writeFile(join(directory, "file"), "");
		const { viewers } = setup(join(directory, "file"));
		await viewers.refresh();
		await viewers.refresh();
		expect(log.warn).toHaveBeenCalledTimes(1);
	});

	it("notices a change by itself once started", async () => {
		const onWatched = vi.fn();
		const viewers = new SessionViewers({ directory, pollMs: 60_000, onWatched, log });
		await writeFile(join(directory, "100.json"), record());
		viewers.start();
		try {
			await vi.waitFor(() => expect(viewers.isWatched("s1")).toBe(false));
			await writeFile(join(directory, "100.json"), record({ unwatched: undefined }));
			await vi.waitFor(() => expect(onWatched).toHaveBeenCalledWith("s1"), { timeout: 5_000 });
		} finally {
			viewers.stop();
		}
	});
});

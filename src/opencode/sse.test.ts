import { describe, expect, it } from "vitest";

import { SseParser } from "./sse";

/** Feeds chunks to a new parser and returns the data of every event they completed. */
function parse(...chunks: string[]): string[] {
	const parser = new SseParser();
	return chunks.flatMap((chunk) => parser.push(chunk));
}

describe("SseParser", () => {
	it("returns the data of each event", () => {
		expect(parse('event: message\ndata: {"a":1}\n\ndata: {"b":2}\n\n')).toEqual(['{"a":1}', '{"b":2}']);
	});

	it("waits for the blank line that ends an event", () => {
		const parser = new SseParser();
		expect(parser.push("data: one\n")).toEqual([]);
		expect(parser.push("\n")).toEqual(["one"]);
	});

	it("puts together an event that arrives in pieces, cut anywhere", () => {
		const stream = 'id: 1\ndata: {"type":"session.execution.started"}\n\n: heartbeat\n\ndata: two\n\n';
		for (let cut = 1; cut < stream.length; cut++) {
			expect(parse(stream.slice(0, cut), stream.slice(cut))).toEqual(['{"type":"session.execution.started"}', "two"]);
		}
	});

	it("drops comments, which serve as heartbeats", () => {
		expect(parse(": heartbeat\n\n: heartbeat\n\ndata: one\n\n")).toEqual(["one"]);
	});

	it("joins the data lines of one event", () => {
		expect(parse("data: one\ndata: two\n\n")).toEqual(["one\ntwo"]);
	});

	it("accepts every line ending, and data without a space after the colon", () => {
		expect(parse("data:one\r\n\r\ndata: two\r\rdata: three\n\n")).toEqual(["one", "two", "three"]);
	});

	it("does not split a CRLF that straddles two pieces", () => {
		expect(parse("data: one\r", "\n\r", "\ndata: two\r\n\r\n")).toEqual(["one", "two"]);
	});
});

describe("SseParser limits", () => {
	it("drops an event with a line that never ends, and carries on with the next", () => {
		const parser = new SseParser();
		const piece = "x".repeat(300_000);
		expect(parser.push(`data: ${piece}`)).toEqual([]);
		for (let i = 0; i < 4; i++) {
			expect(parser.push(piece)).toEqual([]);
		}

		expect(parser.push("tail\ndata: more of it\n\ndata: next\n\n")).toEqual(["next"]);
	});
});

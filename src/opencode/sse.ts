/**
 * Longest line that is kept, in characters. The events the plugin asks for are a few hundred characters long; a
 * line beyond this is not one of them, and must not be collected without end.
 */
const MAX_EVENT_LENGTH = 1024 * 1024;

/**
 * Splits a server-sent event stream into the data of its events.
 *
 * Only the `data` field is kept: OpenCode repeats the event's type inside the data, and the plugin never resumes a
 * stream, so `event`, `id` and `retry` have no use here. Comment lines, which OpenCode sends as a heartbeat, are
 * dropped.
 */
export class SseParser {
	/** Text received after the last complete line. */
	#rest = "";

	/** Whether the line being received has outgrown {@link MAX_EVENT_LENGTH} and is being skipped. */
	#skipping = false;

	/** Whether the event being received held such a line, and is dropped as a whole. */
	#discarding = false;

	/** `data` lines of the event being received. */
	#data: string[] = [];

	/**
	 * Feeds text from the stream.
	 * @param chunk The next piece of text, cut at any point.
	 * @returns The data of each event the text completed, in order.
	 */
	push(chunk: string): string[] {
		const events: string[] = [];
		const lines = (this.#rest + chunk).split(/\r\n|\n|\r/);

		// The last piece is an unfinished line; and a trailing CR may yet turn out to be half of a CRLF.
		this.#rest = lines.pop() ?? "";
		if (chunk.endsWith("\r") && lines.length > 0) {
			this.#rest = `${lines.pop()}\r`;
		}

		for (const line of lines) {
			if (this.#skipping) {
				// The end of the line that was too long. The event it belongs to goes with it.
				this.#skipping = false;
				this.#discarding = true;
			} else if (line === "") {
				if (this.#data.length > 0 && !this.#discarding) {
					events.push(this.#data.join("\n"));
				}

				this.#data = [];
				this.#discarding = false;
			} else if (line.startsWith("data:") && !this.#discarding) {
				this.#data.push(line.slice(line.charAt(5) === " " ? 6 : 5));
			}
		}

		if (this.#rest.length > MAX_EVENT_LENGTH) {
			this.#rest = "";
			this.#skipping = true;
		}

		return events;
	}
}

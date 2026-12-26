import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname } from "node:path";

import type { HookEvent } from "../sessions/types";

/** Largest request body that is parsed, in bytes. Tool responses can be large; anything bigger is dropped. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

/** Delay before trying to listen again after a failure, in milliseconds. */
const RETRY_LISTEN_MS = 5_000;

/** Minimal logger; satisfied by the Stream Deck logger. */
export type Log = {
	debug(...data: unknown[]): unknown;
	info(...data: unknown[]): unknown;
	warn(...data: unknown[]): unknown;
	error(...data: unknown[]): unknown;
};

/** A hook event together with what is known about its sender. */
export type HookRequest = {
	/** Payload sent by Claude Code. */
	event: HookEvent;

	/** Pid of the Claude Code process, when the sender reported one in the pid header. */
	reportedPid?: number;
};

/** Options of {@link HookServer}. */
export type HookServerOptions = {
	/** Absolute path of the Unix domain socket to listen on. Its directory is created for the user alone. */
	socketPath: string;
	/** Path that accepts hook events. */
	eventPath: string;
	/** Path that returns {@link HookServerOptions.getState} as JSON. */
	statePath: string;
	/** Name of the header that carries the sender's pid. */
	pidHeader: string;
	/** Handles a hook event. Must return quickly: the response waits for it, and Claude Code for the response. */
	onEvent: (request: HookRequest) => void;
	/** Gets the state to expose on the state path. */
	getState: () => unknown;
	log: Log;
};

/**
 * HTTP server that receives Claude Code hook events over a Unix domain socket.
 *
 * Hook payloads hold prompts and tool output, so who can reach the server matters. The socket lives in a
 * directory only the user can enter, which keeps every other user of the machine out, in both directions: they
 * can neither post events or read state, nor take the socket's place while the plugin is not running. Web pages
 * cannot reach a Unix socket at all.
 *
 * Claude Code waits for hooks, so the server answers as fast as it can and always with an empty `200`, which
 * Claude Code treats as "nothing to say". It never answers with a decision: this plugin only observes.
 */
export class HookServer {
	readonly #options: HookServerOptions;
	#server?: Server;
	#retry?: NodeJS.Timeout;
	#stopped = false;

	constructor(options: HookServerOptions) {
		this.#options = options;
	}

	/** Starts listening; when that fails, keeps trying in the background. */
	start(): void {
		this.#stopped = false;
		this.#listen();
	}

	/** Stops listening. */
	async stop(): Promise<void> {
		this.#stopped = true;
		clearTimeout(this.#retry);
		const server = this.#server;
		this.#server = undefined;
		if (server) {
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
		}
	}

	/** Creates the server and binds it. */
	#listen(): void {
		const { socketPath, log } = this.#options;
		const retry = (): void => {
			if (!this.#stopped) {
				this.#retry = setTimeout(() => this.#listen(), RETRY_LISTEN_MS);
				this.#retry.unref();
			}
		};

		try {
			prepareSocketPath(socketPath);
		} catch (error) {
			log.error(`Cannot prepare ${socketPath}: ${(error as Error).message}`);
			return retry();
		}

		const server = createServer((req, res) => {
			this.#handle(req, res).catch((error) => {
				log.error("Unhandled error while handling a request", error);
				respond(res, 200);
			});
		});

		server.on("error", (error: NodeJS.ErrnoException) => {
			log.error(`Hook server error (${error.code ?? "unknown"}): ${error.message}`);
			if (!server.listening) {
				this.#server = undefined;
				retry();
			}
		});

		server.listen(socketPath, () => {
			// The directory already keeps others out; this is for good measure.
			try {
				chmodSync(socketPath, 0o600);
			} catch (error) {
				log.warn(`Cannot restrict ${socketPath}: ${(error as Error).message}`);
			}
			log.info(`Hook server listening on ${socketPath}`);
		});

		// The connection to Stream Deck alone decides how long the plugin lives. If Stream Deck goes away without
		// stopping the plugin, the process must exit rather than linger.
		server.unref();
		this.#server = server;
	}

	/**
	 * Handles a request.
	 * @param req Request.
	 * @param res Response.
	 */
	async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const { eventPath, statePath, pidHeader, onEvent, getState, log } = this.#options;
		const path = (req.url ?? "").split("?")[0];

		// No authentication here: the socket's directory admits the user alone.
		if (req.method === "GET" && path === statePath) {
			return respond(res, 200, JSON.stringify(getState(), null, 2));
		}

		if (req.method !== "POST" || path !== eventPath) {
			req.resume();
			return respond(res, 404);
		}

		const body = await readBody(req);
		const event = parseEvent(body);
		if (event === undefined) {
			// Too large or not a hook payload. Not an error worth reporting to Claude Code.
			log.warn(`Ignored a hook request without a usable payload (${body === undefined ? "too large" : "invalid"})`);
			return respond(res, 200);
		}

		const reportedPid = Number.parseInt(String(req.headers[pidHeader] ?? ""), 10);
		try {
			onEvent({ event, reportedPid: Number.isInteger(reportedPid) && reportedPid > 1 ? reportedPid : undefined });
		} catch (error) {
			log.error(`Failed to handle ${event.hook_event_name}`, error);
		}

		respond(res, 200);
	}
}

/**
 * Makes sure the socket's directory exists and admits the user alone, and removes a socket left behind by an
 * earlier instance, which would otherwise make listening fail.
 * @param socketPath Absolute path of the socket.
 * @throws When the directory or the path is not what it should be; nothing is removed then.
 */
export function prepareSocketPath(socketPath: string): void {
	const directory = dirname(socketPath);
	mkdirSync(directory, { recursive: true, mode: 0o700 });

	// lstat, not stat: a link planted in place of the directory must not be followed.
	const directoryStat = lstatSync(directory);
	if (!directoryStat.isDirectory() || directoryStat.uid !== process.getuid?.()) {
		throw new Error(`${directory} is not a directory owned by the current user`);
	}
	chmodSync(directory, 0o700);

	const existing = lstatSync(socketPath, { throwIfNoEntry: false });
	if (existing) {
		if (!existing.isSocket()) {
			throw new Error(`${socketPath} exists and is not a socket`);
		}
		unlinkSync(socketPath);
	}
}

/**
 * Reads a request body.
 * @param req Request.
 * @returns The body, or `undefined` when it exceeds the size limit; the request is consumed either way.
 */
function readBody(req: IncomingMessage): Promise<string | undefined> {
	return new Promise((resolve) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let tooLarge = false;
		req.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				tooLarge = true;
				chunks.length = 0;
			} else if (!tooLarge) {
				chunks.push(chunk);
			}
		});
		req.on("end", () => resolve(tooLarge ? undefined : Buffer.concat(chunks).toString("utf8")));
		req.on("error", () => resolve(undefined));
	});
}

/**
 * Parses a hook payload.
 * @param body Request body.
 * @returns The event, or `undefined` when the body is not a hook payload.
 */
function parseEvent(body: string | undefined): HookEvent | undefined {
	if (body === undefined) {
		return undefined;
	}

	try {
		const value: unknown = JSON.parse(body);
		if (value !== null && typeof value === "object" && !Array.isArray(value)) {
			const event = value as Partial<HookEvent>;
			if (typeof event.session_id === "string" && typeof event.hook_event_name === "string") {
				return event as HookEvent;
			}
		}
	} catch {
		// Not JSON.
	}

	return undefined;
}

/**
 * Sends a response.
 * @param res Response.
 * @param status Status code.
 * @param json Body, as serialised JSON; empty when omitted.
 */
function respond(res: ServerResponse, status: number, json?: string): void {
	if (res.headersSent) {
		return;
	}

	const body = json ?? "";
	res.writeHead(status, {
		"Content-Length": Buffer.byteLength(body),
		...(json === undefined ? {} : { "Content-Type": "application/json" }),
	});
	res.end(body);
}

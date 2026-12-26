import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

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
	host: string;
	port: number;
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
 * HTTP server that receives Claude Code hook events.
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

	/** Starts listening; when the port is unavailable, keeps trying in the background. */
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
		const { host, port, log } = this.#options;
		const server = createServer((req, res) => {
			this.#handle(req, res).catch((error) => {
				log.error("Unhandled error while handling a request", error);
				respond(res, 200);
			});
		});

		server.on("error", (error: NodeJS.ErrnoException) => {
			log.error(`Hook server error (${error.code ?? "unknown"}): ${error.message}`);
			if (!server.listening && !this.#stopped) {
				// Typically EADDRINUSE: a previous instance of the plugin has not released the port yet.
				this.#server = undefined;
				this.#retry = setTimeout(() => this.#listen(), RETRY_LISTEN_MS);
				this.#retry.unref();
			}
		});

		server.listen(port, host, () => log.info(`Hook server listening on http://${host}:${port}`));

		// The connection to Stream Deck alone decides how long the plugin lives. If Stream Deck goes away without
		// stopping the plugin, the process must exit rather than linger and hold the port against its successor.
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

		// Only local programs may talk to the server. A web page can also reach a loopback port, so refuse anything
		// that carries an origin, and any host name that is not ours (DNS rebinding).
		if (req.headers.origin !== undefined || !this.#isOwnHost(req.headers.host)) {
			req.resume();
			return respond(res, 403);
		}

		if (req.method === "GET" && path === statePath) {
			return respond(res, 200, JSON.stringify(getState(), null, 2));
		}

		if (req.method !== "POST" || path !== eventPath) {
			req.resume();
			return respond(res, 404);
		}

		// A page cannot send this content type across origins without a preflight, which is never granted.
		if (!(req.headers["content-type"] ?? "").toLowerCase().includes("application/json")) {
			req.resume();
			return respond(res, 415);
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

	/**
	 * Determines whether a `Host` header names this server.
	 * @param hostHeader Value of the header.
	 * @returns `true` when it does.
	 */
	#isOwnHost(hostHeader: string | undefined): boolean {
		const { host, port } = this.#options;
		return hostHeader === `${host}:${port}` || hostHeader === `localhost:${port}`;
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

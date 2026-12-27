import { request as httpRequest, type IncomingMessage } from "node:http";
import { join } from "node:path";

import { record } from "../opencode/json";

/** The port SpecForge's server listens on unless told otherwise. */
export const DEFAULT_PORT = 4317;

/**
 * The address requests go to. SpecForge's desktop app serves on this address and no other, and so does its
 * standalone server unless started with `--bind`.
 */
const LOOPBACK = "127.0.0.1";

/**
 * Largest JSON answer that is read, in bytes. A list of pull requests takes about 600 bytes a row; an answer
 * beyond this is not one of those the plugin asks for.
 */
const MAX_JSON_BYTES = 8 * 1024 * 1024;

/** Why a server is not watched when what answers on the port is not SpecForge's. */
const OTHER_PROGRAM = "another program answers at its address";

/** What SpecForge's settings say about its server. */
export type ServerSettings = {
	/** The port the desktop app serves on. */
	port: number;

	/** Whether the desktop app serves at all; `undefined` when the settings could not be read. */
	enabled?: boolean;
};

/** A failure to reach SpecForge's server, with a message that completes "Not watching SpecForge: ...". */
export class SpecForgeError extends Error {
	/**
	 * - `refused`: nothing listens at the server's address.
	 * - `declined`: the server answered that it will not run the command, as an older SpecForge does for a
	 *   command it does not know.
	 * - `webOff`: nothing listens, and SpecForge's settings say why: its web UI is switched off.
	 */
	readonly code?: "refused" | "declined" | "webOff";

	constructor(message: string, code?: SpecForgeError["code"]) {
		super(message);
		this.code = code;
	}
}

/**
 * Locates SpecForge's settings file. Its desktop app, its terminal UI and its standalone server share one
 * configuration directory, named after the app's bundle id.
 * @param home The user's home directory.
 * @param bundleId Bundle id of the SpecForge desktop app.
 * @returns Absolute path of the file.
 */
export function settingsPath(home: string, bundleId: string): string {
	return join(home, "Library", "Application Support", bundleId, "settings.json");
}

/**
 * Reads from SpecForge's settings where its desktop app serves the web UI, and whether it does.
 *
 * Nothing else in the file is looked at. A file that cannot be read as settings says nothing: the server may
 * still be there, on the port it listens on by default.
 * @param content Content of the settings file; `undefined` when there is none.
 * @returns What the settings say.
 */
export function parseSettings(content: string | undefined): ServerSettings {
	let value: unknown;
	try {
		value = content === undefined ? undefined : JSON.parse(content);
	} catch {
		value = undefined;
	}

	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return { port: DEFAULT_PORT };
	}

	// SpecForge leaves the block out until the setting is touched, and reads a missing one as switched off.
	const { port, enabled } = record(record(value).web);
	return {
		port: typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : DEFAULT_PORT,
		enabled: enabled === true,
	};
}

/**
 * Builds the address of the web UI the server serves.
 * @param port The port the server listens on.
 * @returns The URL.
 */
export function webUiUrl(port: number): string {
	return `http://${LOOPBACK}:${port}/`;
}

/** A request to the server. */
type ServerRequest = {
	method: "GET" | "POST";
	path: string;

	/** Media type to ask for. */
	accept: string;

	/** JSON to send. */
	body?: string;
};

/**
 * Starts a request to the server.
 *
 * Nothing secret is sent: the server asks for no password, and trusts whoever reaches it on the loopback
 * interface under a host name of this machine. Like the connection to OpenCode's service, this one never keeps
 * the process alive by itself.
 * @param port The port the server listens on.
 * @param request What to ask.
 * @param signal Aborts the request, and the response while it is being read.
 * @returns The response, once its headers have arrived and whatever its status.
 * @throws {SpecForgeError} When the server cannot be reached or does not answer.
 */
function send(port: number, request: ServerRequest, signal: AbortSignal): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		const { method, path, accept, body } = request;
		const sent = httpRequest(new URL(path, webUiUrl(port)), {
			method,
			// A connection of its own, closed when the response ends: nothing is left behind in a pool.
			agent: false,
			headers: {
				Accept: accept,
				...(body === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }),
			},
			signal,
		});
		sent.on("socket", (socket) => socket.unref());
		sent.on("response", resolve);
		sent.on("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ECONNREFUSED") {
				reject(new SpecForgeError("it is not running", "refused"));
			} else if (signal.aborted) {
				const timedOut = (signal.reason as Error | undefined)?.name === "TimeoutError";
				reject(new SpecForgeError(timedOut ? "it did not answer in time" : "the request was cancelled"));
			} else if (error.code?.startsWith("HPE_")) {
				// What answered does not speak HTTP/1.1, which SpecForge's server does.
				reject(new SpecForgeError(OTHER_PROGRAM));
			} else {
				reject(new SpecForgeError(`the request failed (${error.code ?? error.name})`));
			}
		});
		// An answer that is neither a response nor an error would otherwise leave the caller waiting for good.
		// Does nothing once the promise has settled.
		sent.on("close", () => reject(new SpecForgeError("it closed the connection without an answer")));
		sent.end(body);
	});
}

/**
 * Opens the server's stream of events.
 *
 * Port 4317 is also where an OpenTelemetry collector listens by default. That one speaks gRPC, which fails as an
 * answer that is not HTTP/1.1; a web server that happens to be there answers, but not with a stream of events.
 * Either way the port is someone else's.
 * @param port The port the server listens on.
 * @param signal Ends the stream.
 * @returns The response, whose body is the stream.
 * @throws {SpecForgeError} When the server cannot be reached, or what answers is not SpecForge's server.
 */
export async function events(port: number, signal: AbortSignal): Promise<IncomingMessage> {
	const response = await send(port, { method: "GET", path: "/api/events", accept: "text/event-stream" }, signal);
	const type = response.headers["content-type"] ?? "";
	if (response.statusCode !== 200 || !type.toLowerCase().startsWith("text/event-stream")) {
		response.resume();
		throw new SpecForgeError(OTHER_PROGRAM);
	}

	return response;
}

/**
 * Asks the server to run one of its commands, as its own web UI does.
 * @param port The port the server listens on.
 * @param command Name of the command; only ones that read are ever asked for.
 * @param signal Aborts the request.
 * @returns What the command answered.
 * @throws {SpecForgeError} When the server cannot be reached, declines the command, or answers with something else.
 */
export async function invoke(port: number, command: string, signal: AbortSignal): Promise<unknown> {
	const request: ServerRequest = { method: "POST", path: "/api/invoke", accept: "application/json", body: JSON.stringify({ command }) };
	const response = await send(port, request, signal);
	if (response.statusCode !== 200) {
		response.resume();
		// How the server answers a command it does not know, or one that failed.
		const declined = response.statusCode === 422;
		throw new SpecForgeError(`it answered ${command} with status ${response.statusCode}`, declined ? "declined" : undefined);
	}

	const chunks: Buffer[] = [];
	let size = 0;
	try {
		for await (const chunk of response as AsyncIterable<Buffer>) {
			size += chunk.length;
			if (size > MAX_JSON_BYTES) {
				response.destroy();
				throw new SpecForgeError(`it answered ${command} with more than can be read`);
			}

			chunks.push(chunk);
		}

		return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
	} catch (error) {
		if (error instanceof SpecForgeError) {
			throw error;
		}

		throw new SpecForgeError(
			signal.aborted ? `it did not finish its answer to ${command} in time` : `it answered ${command} with something that could not be read`,
		);
	}
}

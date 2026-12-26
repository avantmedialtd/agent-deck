import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { join } from "node:path";

import { run } from "../sessions/processes";
import { record } from "./json";

/** Name the service expects in HTTP Basic authentication; the password is the secret. */
const SERVICE_USER = "opencode";

/**
 * Time limit of the check on which process listens at the service's address, in milliseconds. `lsof` answers in a
 * few hundredths of a second, but when it does not the service goes unwatched, so a busy machine gets some slack.
 */
const LISTENERS_TIMEOUT_MS = 10_000;

/** Largest JSON answer that is read, in bytes. The answers the plugin asks for are a few hundred bytes. */
const MAX_JSON_BYTES = 1024 * 1024;

/** Where OpenCode's background service can be reached, as it registers itself on disk. */
export type ServiceRegistration = {
	/** Base URL of the service, for example `http://127.0.0.1:49374`. */
	url: URL;

	/** Password the service asks for. */
	password: string;

	/** Process id of the service, when the registration names one. */
	pid?: number;

	/**
	 * The address the service was found listening on, once {@link verifyRegistration} has checked it. Requests
	 * connect to this address and no other, whatever the host name in the URL resolves to.
	 */
	address?: Listener;
};

/** A socket address a process listens on. */
export type Listener = {
	family: 4 | 6;

	/** The address, without brackets; `*` stands for every address of the family. */
	address: string;
};

/** A failure to reach the service, with a message that is safe to log: it never holds the password. */
export class ServiceError extends Error {}

/**
 * Locates the file in which OpenCode's background service registers itself. OpenCode keeps it in its state
 * directory, which follows the XDG convention on macOS too.
 * @param home The user's home directory.
 * @param env Environment variables.
 * @returns Absolute path of the file.
 */
export function registrationPath(home: string, env: NodeJS.ProcessEnv = process.env): string {
	// The XDG convention ignores a relative path.
	const configured = env.XDG_STATE_HOME;
	const stateHome = configured?.startsWith("/") ? configured : join(home, ".local", "state");
	return join(stateHome, "opencode", "service.json");
}

/**
 * Parses the service's registration file.
 *
 * The file names a URL and the password for it. The password is only ever sent to this machine: a file that points
 * anywhere else is refused, whatever put that address there.
 * @param content Content of the file.
 * @returns Where the service is.
 * @throws {ServiceError} When the file is not a registration, or points to another machine.
 */
export function parseRegistration(content: string): ServiceRegistration {
	let value: unknown;
	try {
		value = JSON.parse(content);
	} catch {
		throw new ServiceError("its registration file is not JSON");
	}

	const { url: address, password, pid } = record(value);
	if (typeof address !== "string" || typeof password !== "string" || password === "") {
		throw new ServiceError("its registration file names no URL or no password");
	}

	let url: URL;
	try {
		url = new URL(address);
	} catch {
		throw new ServiceError("its registration file names an invalid URL");
	}

	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new ServiceError(`its registration file names a ${url.protocol} URL`);
	}

	if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
		throw new ServiceError(`it is registered at ${url.hostname}, which is not this machine`);
	}

	if (url.username !== "" || url.password !== "") {
		throw new ServiceError("its registration file names a URL with credentials in it");
	}

	return { url, password, pid: typeof pid === "number" && Number.isInteger(pid) && pid > 1 ? pid : undefined };
}

/**
 * Lists the addresses on which a process listens on a TCP port.
 * @param pid Process id.
 * @param port Port number.
 * @returns The addresses, none when it does not listen on the port, or `undefined` when that could not be found out.
 */
async function listenersOf(pid: number, port: number): Promise<Listener[] | undefined> {
	// One field to a line: `t` is the type of the socket and `n` its name, such as `tIPv4` and `n127.0.0.1:49374`.
	const args = ["-nP", "-a", "-p", String(pid), `-iTCP:${port}`, "-sTCP:LISTEN", "-Ftn"];
	const { status, stdout } = await run("/usr/sbin/lsof", args, LISTENERS_TIMEOUT_MS);
	if (status === 1) {
		// How lsof says that it has nothing to list.
		return [];
	}

	return status === 0 ? parseListeners(stdout, port) : undefined;
}

/**
 * Reads the listening sockets out of what `lsof -Ftn` printed.
 * @param output Output of lsof.
 * @param port The port that was asked about.
 * @returns The address of each socket.
 */
export function parseListeners(output: string, port: number): Listener[] {
	const listeners: Listener[] = [];
	let family: 4 | 6 | undefined;
	for (const line of output.split("\n")) {
		if (line.startsWith("t")) {
			family = line === "tIPv4" ? 4 : line === "tIPv6" ? 6 : undefined;
		} else if (line.startsWith("n") && line.endsWith(`:${port}`) && family !== undefined) {
			const address = line.slice(1, -`:${port}`.length);
			listeners.push({ family, address: address.replace(/^\[(.*)\]$/, "$1") });
		}
	}

	return listeners;
}

/**
 * Lists the addresses a request to a host of this machine may be sent to.
 * @param hostname Host name of the service's URL; one of those {@link parseRegistration} accepts.
 * @returns The addresses, the preferred one first.
 */
function loopbackAddresses(hostname: string): Listener[] {
	const v4: Listener = { family: 4, address: "127.0.0.1" };
	const v6: Listener = { family: 6, address: "::1" };
	return hostname === "localhost" ? [v4, v6] : hostname === "[::1]" ? [v6] : [v4];
}

/**
 * Makes sure the service that registered itself is still the one listening at its address.
 *
 * The registration file outlives a service that dies. The port it names is then free for any program, of any user
 * of the machine, to listen on and be handed the password, which stays valid for the service's next run. So before
 * the password is sent anywhere, the process the file names has to be alive, belong to the user, and be found
 * listening at the very address the request will go to. `localhost` stands for two addresses, of which the
 * service may hold one and another program the other; the one the service holds is recorded, and requests are
 * sent there alone.
 *
 * What cannot be checked is refused: a registration that names no process, or a machine on which `lsof` gives no
 * answer. The monitor tries again in a few seconds, so nothing is lost but time.
 * @param registration Where the service says it is.
 * @param listeners Lists the addresses a process listens on for a port; replaceable for tests.
 * @returns The registration, with the address to send requests to.
 * @throws {ServiceError} When the registered process is gone, is not the one listening, or cannot be checked.
 */
export async function verifyRegistration(
	registration: ServiceRegistration,
	listeners: (pid: number, port: number) => Promise<Listener[] | undefined> = listenersOf,
): Promise<ServiceRegistration> {
	const { pid, url } = registration;
	if (pid === undefined) {
		throw new ServiceError("its registration file names no process to check the address against");
	}

	try {
		// Signal 0 delivers nothing; it only checks that the process exists and may be signalled by this user.
		process.kill(pid, 0);
	} catch {
		throw new ServiceError("it is not running");
	}

	const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number.parseInt(url.port, 10);
	const found = await listeners(pid, port);
	if (found === undefined) {
		throw new ServiceError("it could not be checked which program listens at the address it registered");
	}

	// A socket bound to every address of the family takes what is sent to the loopback address too.
	const address = loopbackAddresses(url.hostname).find((wanted) =>
		found.some((each) => each.family === wanted.family && (each.address === wanted.address || each.address === "*")),
	);
	if (address === undefined) {
		throw new ServiceError("it is not the program listening at the address it registered");
	}

	return { ...registration, address };
}

/**
 * Starts a GET request to the service.
 *
 * The connection never keeps the process alive by itself: the connection to Stream Deck alone decides how long the
 * plugin lives, and a stream that stays open for days must not stand in the way of it exiting.
 * @param registration Where the service is.
 * @param path Path and query to request.
 * @param signal Aborts the request, and the response while it is being read.
 * @param accept Media type to ask for.
 * @returns The response, once its headers have arrived and whatever its status.
 * @throws {ServiceError} When the service cannot be reached or does not answer.
 */
export function get(
	registration: ServiceRegistration,
	path: string,
	signal: AbortSignal,
	accept = "application/json",
): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		const url = new URL(path, registration.url);
		const credentials = Buffer.from(`${SERVICE_USER}:${registration.password}`).toString("base64");
		const { address } = registration;
		const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
			method: "GET",
			// A connection of its own, closed when the response ends: nothing is left behind in a pool.
			agent: false,
			// A host name goes to the address that was checked, not to whatever it resolves to. A literal address
			// in the URL is never looked up, and is the one that was checked.
			lookup: address === undefined ? undefined : pinnedTo(address),
			headers: { Accept: accept, Authorization: `Basic ${credentials}` },
			signal,
		});
		request.on("socket", (socket) => {
			socket.unref();
			// A host name with several addresses, as `localhost` has, gets a new handle for each one that is tried.
			socket.once("connect", () => socket.unref());
		});
		request.on("response", resolve);
		request.on("error", (error: NodeJS.ErrnoException) => {
			reject(new ServiceError(describeFailure(error, signal)));
		});
		// An answer that is neither a response nor an error (a protocol upgrade, for one) would otherwise leave the
		// caller waiting for good. Does nothing once the promise has settled.
		request.on("close", () => reject(new ServiceError("it closed the connection without an answer")));
		request.end();
	});
}

/**
 * Builds a replacement for the name lookup of a request that answers every name with one address.
 * @param pinned The address.
 * @returns The lookup function, as `net.connect` calls it.
 */
function pinnedTo({ address, family }: Listener): LookupFunction {
	return (_hostname, options, callback) => {
		if (options.all) {
			callback(null, [{ address, family }]);
		} else {
			callback(null, address, family);
		}
	};
}

/**
 * Describes why a request failed.
 * @param error The error the request reported.
 * @param signal The signal the request was started with.
 * @returns The reason; completes the sentence "Not watching OpenCode's service: ...".
 */
function describeFailure(error: NodeJS.ErrnoException, signal: AbortSignal): string {
	if (error.code === "ECONNREFUSED") {
		return "it is not running";
	}

	if (signal.aborted) {
		const timedOut = (signal.reason as Error | undefined)?.name === "TimeoutError";
		return timedOut ? "it did not answer in time" : "the request was cancelled";
	}

	return `the request failed (${error.code ?? error.name})`;
}

/**
 * Requests a JSON document from the service.
 * @param registration Where the service is.
 * @param path Path and query to request.
 * @param signal Aborts the request.
 * @returns The parsed document.
 * @throws {ServiceError} When the service cannot be reached, refuses, or answers with something else.
 */
export async function getJson(registration: ServiceRegistration, path: string, signal: AbortSignal): Promise<unknown> {
	const response = await get(registration, path, signal);
	if (response.statusCode !== 200) {
		response.resume();
		throw statusError(response.statusCode);
	}

	const chunks: Buffer[] = [];
	let size = 0;
	try {
		for await (const chunk of response as AsyncIterable<Buffer>) {
			size += chunk.length;
			if (size > MAX_JSON_BYTES) {
				response.destroy();
				throw new ServiceError("it sent an answer that is too large");
			}

			chunks.push(chunk);
		}

		return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
	} catch (error) {
		if (error instanceof ServiceError) {
			throw error;
		}

		throw new ServiceError(
			signal.aborted ? "it did not finish its answer in time" : "it sent an answer that could not be read",
		);
	}
}

/**
 * Describes an unexpected status.
 * @param status Status code of the response.
 * @returns The error to report.
 */
export function statusError(status: number | undefined): ServiceError {
	return new ServiceError(
		status === 401 ? "it rejected the password in its registration file" : `it answered with status ${status}`,
	);
}

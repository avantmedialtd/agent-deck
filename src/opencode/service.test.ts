import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { type AddressInfo, createServer as createTcpServer, type Server as TcpServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import {
	get,
	getJson,
	type Listener,
	parseListeners,
	parseRegistration,
	registrationPath,
	ServiceError,
	type ServiceRegistration,
	verifyRegistration,
} from "./service";

/** Builds the content of a registration file. */
function registration(fields: Record<string, unknown>): string {
	const defaults = { id: "3d8385e2", version: "2.6.6", pid: 1050, url: "http://127.0.0.1:49374", password: "secret" };
	return JSON.stringify({ ...defaults, ...fields });
}

describe("registrationPath", () => {
	it("is in OpenCode's state directory", () => {
		expect(registrationPath("/Users/me", {})).toBe("/Users/me/.local/state/opencode/service.json");
	});

	it("follows XDG_STATE_HOME when it is an absolute path", () => {
		expect(registrationPath("/Users/me", { XDG_STATE_HOME: "/var/state" })).toBe("/var/state/opencode/service.json");
		expect(registrationPath("/Users/me", { XDG_STATE_HOME: "relative" })).toBe(
			"/Users/me/.local/state/opencode/service.json",
		);
	});
});

describe("parseRegistration", () => {
	it("reads the URL, the password and the process id", () => {
		const { url, password, pid } = parseRegistration(registration({}));
		expect(url.href).toBe("http://127.0.0.1:49374/");
		expect(password).toBe("secret");
		expect(pid).toBe(1050);
	});

	it.each([undefined, "1050", 0, 1, -5, 10.5])("does without a process id of %j", (pid) => {
		expect(parseRegistration(registration({ pid })).pid).toBeUndefined();
	});

	it.each(["http://localhost:4096", "http://[::1]:4096", "https://127.0.0.1:4096"])("accepts %s", (url) => {
		expect(parseRegistration(registration({ url })).url.href).toBe(`${url}/`);
	});

	it.each([
		["another machine", "http://192.168.1.20:4096"],
		["a host name", "https://opencode.example.com"],
		["a look-alike of this machine", "http://127.0.0.1.example.com:4096"],
		["every interface", "http://0.0.0.0:4096"],
	])("refuses to send the password to %s", (_what, url) => {
		expect(() => parseRegistration(registration({ url }))).toThrow(/not this machine/);
	});

	it.each([
		["text that is not JSON", "not json"],
		["JSON that is not an object", "[]"],
		["no URL", registration({ url: undefined })],
		["no password", registration({ password: "" })],
		["an invalid URL", registration({ url: "nonsense" })],
		["another protocol", registration({ url: "file:///etc/passwd" })],
		["credentials in the URL", registration({ url: "http://user:pass@127.0.0.1:4096" })],
	])("refuses %s", (_what, content) => {
		expect(() => parseRegistration(content)).toThrow(ServiceError);
	});

	it("never mentions the password in what it reports", () => {
		const faults = [{ url: "http://192.168.1.20:4096" }, { url: "nonsense" }, { url: "ftp://127.0.0.1" }, { url: 7 }];
		for (const fields of faults) {
			let message = "";
			try {
				parseRegistration(registration({ password: "hunter2", ...fields }));
			} catch (error) {
				message = (error as Error).message;
			}

			expect(message).not.toBe("");
			expect(message).not.toContain("hunter2");
		}
	});
});

describe("parseListeners", () => {
	it("reads the family and the address of each socket", () => {
		const output = "p967\nf7\ntIPv4\nn127.0.0.1:49374\nf8\ntIPv6\nn[::1]:49374\nf9\ntIPv4\nn*:49374\nf10\ntIPv6\nn*:49374\n";
		expect(parseListeners(output, 49374)).toEqual([
			{ family: 4, address: "127.0.0.1" },
			{ family: 6, address: "::1" },
			{ family: 4, address: "*" },
			{ family: 6, address: "*" },
		]);
	});

	it("leaves out what is not a socket on the port", () => {
		expect(parseListeners("p967\nf7\ntIPv4\nn127.0.0.1:4937\nf8\ntREG\nn/tmp/x:49374\n", 49374)).toEqual([]);
		expect(parseListeners("", 49374)).toEqual([]);
	});
});

describe("verifyRegistration", () => {
	const here = (fields: Partial<ServiceRegistration> = {}): ServiceRegistration => ({
		url: new URL("http://127.0.0.1:49374"),
		password: "secret",
		pid: process.pid,
		...fields,
	});

	const v4: Listener = { family: 4, address: "127.0.0.1" };
	const v6: Listener = { family: 6, address: "::1" };

	it("accepts a process that listens at the registered address, and records that address", async () => {
		const asked: [number, number][] = [];
		const verified = await verifyRegistration(here(), async (pid, port) => {
			asked.push([pid, port]);
			return [v4];
		});
		expect(asked).toEqual([[process.pid, 49374]]);
		expect(verified).toEqual({ ...here(), address: v4 });
	});

	it.each([
		["http://localhost", 80],
		["https://localhost", 443],
		["https://localhost:8443", 8443],
	])("looks for %s on port %d", async (url, expected) => {
		let asked = 0;
		await verifyRegistration(here({ url: new URL(url) }), async (_pid, port) => {
			asked = port;
			return [v4];
		});
		expect(asked).toBe(expected);
	});

	it.each<[string, Listener[], Listener]>([
		["http://127.0.0.1:49374", [v4], v4],
		["http://127.0.0.1:49374", [{ family: 4, address: "*" }], v4],
		["http://[::1]:49374", [v6], v6],
		["http://[::1]:49374", [{ family: 6, address: "*" }], v6],
		["http://localhost:49374", [v4, v6], v4],
		// The name stands for two addresses; the one the service holds is the one to use.
		["http://localhost:49374", [v6], v6],
		["http://localhost:49374", [{ family: 6, address: "*" }], v6],
	])("sends requests for %s, with the service on %j, to %j", async (url, found, expected) => {
		const verified = await verifyRegistration(here({ url: new URL(url) }), async () => found);
		expect(verified.address).toEqual(expected);
	});

	it.each<[string, Listener[]]>([
		["http://127.0.0.1:49374", []],
		// The service holds another address than the one a request would go to, which is anyone's to take.
		["http://127.0.0.1:49374", [v6]],
		["http://127.0.0.1:49374", [{ family: 6, address: "*" }]],
		["http://[::1]:49374", [v4]],
		["http://127.0.0.1:49374", [{ family: 4, address: "192.168.1.20" }]],
		["http://localhost:49374", [{ family: 4, address: "192.168.1.20" }]],
	])("refuses %s when the process listens on %j", async (url, found) => {
		const check = verifyRegistration(here({ url: new URL(url) }), async () => found);
		await expect(check).rejects.toThrow("it is not the program listening at the address it registered");
	});

	it("refuses a process that has exited, without asking further", async () => {
		const gone = spawnSync("true").pid;
		const check = verifyRegistration(here({ pid: gone }), async () => {
			throw new Error("must not be asked");
		});
		await expect(check).rejects.toThrow("it is not running");
	});

	it("refuses what it cannot check", async () => {
		await expect(verifyRegistration(here(), async () => undefined)).rejects.toThrow(/could not be checked/);
		await expect(verifyRegistration(here({ pid: undefined }), async () => [v4])).rejects.toThrow(/names no process/);
	});

	// lsof as macOS ships it; the plugin runs nowhere else.
	describe.runIf(process.platform === "darwin")("with lsof", () => {
		let listening: TcpServer | undefined;

		afterEach(async () => {
			await new Promise((resolve) => (listening ? listening.close(resolve) : resolve(undefined)));
			listening = undefined;
		});

		/** Listens on an address with this process, and returns the port. */
		async function listen(host: string): Promise<number> {
			const server = createTcpServer();
			listening = server;
			await new Promise<void>((resolve) => server.listen(0, host, resolve));
			return (server.address() as AddressInfo).port;
		}

		it.each<[string, string, Listener]>([
			["127.0.0.1", "127.0.0.1", v4],
			["0.0.0.0", "127.0.0.1", v4],
			["::1", "[::1]", v6],
			["127.0.0.1", "localhost", v4],
			["::1", "localhost", v6],
		])("finds this process listening on %s for a service registered at %s", async (host, name, expected) => {
			const port = await listen(host);
			const verified = await verifyRegistration(here({ url: new URL(`http://${name}:${port}`) }));
			expect(verified.address).toEqual(expected);
		});

		it("refuses an address this process does not listen on", async () => {
			const port = await listen("::1");
			const elsewhere = verifyRegistration(here({ url: new URL(`http://127.0.0.1:${port}`) }));
			await expect(elsewhere).rejects.toThrow("it is not the program listening");

			// A process that is alive and the user's own, but not the one that listens.
			const other = verifyRegistration(here({ url: new URL(`http://[::1]:${port}`), pid: process.ppid }));
			await expect(other).rejects.toThrow("it is not the program listening");
		});
	});
});

describe("requests", () => {
	let server: Server | undefined;

	afterEach(async () => {
		server?.closeAllConnections();
		await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
		server = undefined;
	});

	/** Starts a server that answers every request with the given handler, and returns how to reach it. */
	async function serve(handler: Parameters<typeof createServer>[1]): Promise<ServiceRegistration> {
		const listening = createServer(handler);
		server = listening;
		await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
		const { port } = listening.address() as AddressInfo;
		return { url: new URL(`http://127.0.0.1:${port}`), password: "secret" };
	}

	const never = new AbortController().signal;

	it("asks with the service's user name and the password", async () => {
		let authorization: string | undefined;
		let path: string | undefined;
		const service = await serve((req, res) => {
			authorization = req.headers.authorization;
			path = req.url;
			res.end('{"data":{"ses_1":{"type":"running"}}}');
		});

		expect(await getJson(service, "/api/session/active", never)).toEqual({ data: { ses_1: { type: "running" } } });
		expect(path).toBe("/api/session/active");
		expect(Buffer.from(String(authorization).replace("Basic ", ""), "base64").toString()).toBe("opencode:secret");
	});

	it.each([
		[401, "it rejected the password in its registration file"],
		[500, "it answered with status 500"],
		[302, "it answered with status 302"],
	])("reports status %d, and follows no redirect", async (status, message) => {
		let requests = 0;
		const service = await serve((_req, res) => {
			requests++;
			res.writeHead(status, { Location: "http://192.168.1.20/" }).end("{}");
		});

		await expect(getJson(service, "/api/session/active", never)).rejects.toThrow(message);
		expect(requests).toBe(1);
	});

	it("connects to the address that was checked, whatever the name in the URL resolves to", async () => {
		const service = await serve((_req, res) => res.end('{"data":{}}'));
		const byName = { ...service, url: new URL(`http://localhost:${service.url.port}`) };

		// Nothing listens on the IPv6 address: a request that fell back on the name's other address would succeed.
		const pinned = { ...byName, address: { family: 6 as const, address: "::1" } };
		await expect(getJson(pinned, "/", never)).rejects.toThrow("it is not running");

		const right = { ...byName, address: { family: 4 as const, address: "127.0.0.1" } };
		expect(await getJson(right, "/", never)).toEqual({ data: {} });
	});

	it("reports an answer that is not JSON", async () => {
		const service = await serve((_req, res) => res.end("<!doctype html>"));
		await expect(getJson(service, "/", never)).rejects.toThrow("it sent an answer that could not be read");
	});

	it("gives up on an answer that is too large", async () => {
		const service = await serve((_req, res) => res.end(`"${"x".repeat(1024 * 1024)}"`));
		await expect(getJson(service, "/", never)).rejects.toThrow("it sent an answer that is too large");
	});

	it("gives up on a service that does not answer in time", async () => {
		const service = await serve(() => {});
		const waiting = getJson(service, "/", AbortSignal.timeout(50));
		await expect(waiting).rejects.toThrow("it did not answer in time");
	});

	it("gives up on an answer that stops halfway", async () => {
		const service = await serve((_req, res) => void res.write('{"data":'));
		// Long enough for the start of the answer to arrive first, even on a busy machine.
		const waiting = getJson(service, "/", AbortSignal.timeout(750));
		await expect(waiting).rejects.toThrow("it did not finish its answer in time");
	});

	it("reports a service that is not there", async () => {
		const service = await serve(() => {});
		server?.closeAllConnections();
		await new Promise((resolve) => server?.close(resolve));
		server = undefined;

		await expect(getJson(service, "/", never)).rejects.toThrow("it is not running");
	});

	it("does not wait for good on a connection that closes without a response", async () => {
		// A protocol upgrade nobody asked for: Node reports it neither as a response nor as an error.
		const upgrade = "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n";
		const raw = createTcpServer((socket) => socket.once("data", () => socket.end(upgrade)));
		await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
		const service = { url: new URL(`http://127.0.0.1:${(raw.address() as AddressInfo).port}`), password: "secret" };

		try {
			await expect(get(service, "/", AbortSignal.timeout(2_000))).rejects.toThrow(
				"it closed the connection without an answer",
			);
		} finally {
			await new Promise((resolve) => raw.close(resolve));
		}
	});

	it("never mentions the password in what it reports", async () => {
		const service = await serve((_req, res) => res.writeHead(500).end());
		const failure = await getJson({ ...service, password: "hunter2" }, "/", never).catch((error: Error) => error.message);
		expect(failure).not.toContain("hunter2");
	});
});

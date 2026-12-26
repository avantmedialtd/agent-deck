import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import {
	get,
	getJson,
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

describe("verifyRegistration", () => {
	const here = (fields: Partial<ServiceRegistration> = {}): ServiceRegistration => ({
		url: new URL("http://127.0.0.1:49374"),
		password: "secret",
		pid: process.pid,
		...fields,
	});

	it("accepts a process that listens on the registered port", async () => {
		const asked: [number, number][] = [];
		await verifyRegistration(here(), async (pid, port) => {
			asked.push([pid, port]);
			return true;
		});
		expect(asked).toEqual([[process.pid, 49374]]);
	});

	it.each([
		["http://localhost", 80],
		["https://localhost", 443],
		["https://localhost:8443", 8443],
	])("looks for %s on port %d", async (url, expected) => {
		let asked = 0;
		await verifyRegistration(here({ url: new URL(url) }), async (_pid, port) => {
			asked = port;
			return true;
		});
		expect(asked).toBe(expected);
	});

	it("refuses a process that has exited, without asking further", async () => {
		const gone = spawnSync(process.execPath, ["-e", ""]).pid;
		const check = verifyRegistration(here({ pid: gone }), async () => {
			throw new Error("must not be asked");
		});
		await expect(check).rejects.toThrow("it is not running");
	});

	it("refuses a process that does not listen on the registered port", async () => {
		await expect(verifyRegistration(here(), async () => false)).rejects.toThrow(/another program listens/);
	});

	it("lets through what it cannot check", async () => {
		await expect(verifyRegistration(here(), async () => undefined)).resolves.toBeUndefined();
		await expect(verifyRegistration(here({ pid: undefined }), async () => false)).resolves.toBeUndefined();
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
		await expect(getJson(service, "/", AbortSignal.timeout(50))).rejects.toThrow("it did not finish its answer in time");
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

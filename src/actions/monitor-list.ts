import type { SingletonAction } from "@elgato/streamdeck";

import type { M1ddc } from "../monitors/m1ddc";
import { fieldsOf } from "../monitors/settings";
import type { Log } from "../server/hook-server";

/** The event of a message from a settings page. */
export type MessageEvent = Parameters<NonNullable<SingletonAction["onSendToPlugin"]>>[0];

/** What is needed to tell a settings page which monitors there are. */
export type MonitorList = {
	/** Lists the monitors. */
	list: M1ddc["list"];

	/** Sends something to the settings page that is open. */
	reply: (payload: MessageEvent["payload"]) => Promise<void>;

	log: Log;
};

/**
 * Tells a settings page which monitors there are, if that is what it asked. Never rejects.
 * @param payload What the page sent.
 * @param options How to find out, and to answer.
 */
export async function answerMonitorList(payload: MessageEvent["payload"], { list, reply, log }: MonitorList): Promise<void> {
	if (fieldsOf(payload).event !== "listMonitors") {
		return;
	}

	try {
		const answer = await list();
		if (answer.kind === "failed") {
			log.warn(`Could not list the monitors: ${answer.reason}`);
		}

		await reply({ event: "monitors", outcome: answer.kind, monitors: answer.kind === "ok" ? answer.value : [] });
	} catch (error) {
		log.error("Failed to tell the settings page about the monitors", error);
	}
}

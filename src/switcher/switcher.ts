import type { Log } from "../server/hook-server";
import type { App, AppIcon, StartSwitchHelper, SwitchHelper } from "./helper";

/** An application, with what it looks like. */
export type AppFace = AppIcon & { name: string };

/** What there is to see of the switcher. */
export type SwitchFace =
	/** Nothing is being chosen. */
	| { kind: "idle" }
	/** This application is next to come to the front, and these are a step to either side of it. */
	| { kind: "choosing"; app: AppFace; previous?: AppFace; next?: AppFace }
	/** This application was brought to the front. */
	| { kind: "switched"; app: AppFace }
	/** The applications could not be listed, or the chosen one not be brought to the front. */
	| { kind: "failed" };

/** Construction options of {@link Switcher}. */
export type SwitcherOptions = {
	/** Starts the script that knows the applications. */
	startHelper: StartSwitchHelper;

	/** Brings an application to the front, and tells whether it could. */
	activate: (app: App) => Promise<boolean>;

	/** How long a choice stands before it is acted on, in milliseconds. */
	settleMs: number;

	/** How long the outcome is shown, in milliseconds. */
	showMs: number;

	log: Log;
};

/** The applications as they were when the dial was first turned, so that they stay put while one is chosen. */
type Choice = {
	apps: App[];

	/** Which one is chosen. */
	at: number;

	/** Whether the first one is the active application, for which nothing needs to be done. */
	front: boolean;
};

/**
 * Chooses among the running applications as a dial is turned, and brings the chosen one to the front once the dial
 * rests or is pressed; knows nothing about Stream Deck.
 */
export class Switcher {
	readonly #options: SwitcherOptions;
	#helper?: SwitchHelper;
	#listener: (face: SwitchFace) => void = () => {};

	/** By bundle, or by pid for an application without one. */
	readonly #icons = new Map<string | number, AppIcon>();

	#choice?: Choice;

	/** Ticks that have not been acted on: a dial turns faster than an application can be drawn. */
	#ticks = 0;

	/** Whether the choice is to be acted on as soon as no tick is left. */
	#accepted = false;
	#working = false;

	/** Acts on the choice, or takes the outcome out of sight. */
	#timer?: NodeJS.Timeout;

	/** Counts the stops, so that work which was under way at one can tell that it is no longer wanted. */
	#stops = 0;

	constructor(options: SwitcherOptions) {
		this.#options = options;
	}

	/**
	 * Tells who wants to know what there is to see.
	 * @param listener Called at every change.
	 */
	subscribe(listener: (face: SwitchFace) => void): void {
		this.#listener = listener;
	}

	/** Begins to note which applications are used, and gets ready for a turn. */
	start(): void {
		if (this.#helper !== undefined) {
			return;
		}

		const helper = this.#options.startHelper(() => {
			if (this.#helper === helper) {
				this.#helper = undefined;
			}
		});
		this.#helper = helper;
	}

	/** Lets go of what {@link start} began, and of a choice that has not been acted on. */
	stop(): void {
		this.#stops++;
		const helper = this.#helper;
		this.#helper = undefined;
		this.#reset();
		this.#icons.clear();
		helper?.stop();
	}

	/**
	 * Moves the choice on. The first turn starts from the active application.
	 * @param ticks How far the dial was turned: positive to applications used longer ago, negative back.
	 */
	turn(ticks: number): void {
		this.#ticks += ticks;
		void this.#work();
	}

	/** Acts on the choice at once. Does nothing while there is none. */
	press(): void {
		if (this.#choice !== undefined || this.#ticks !== 0) {
			this.#accepted = true;
			void this.#work();
		}
	}

	#reset(): void {
		clearTimeout(this.#timer);
		this.#choice = undefined;
		this.#ticks = 0;
		this.#accepted = false;
	}

	/** Does what is to be done, one thing after another. Never throws, and only runs once at a time. */
	async #work(): Promise<void> {
		clearTimeout(this.#timer);
		if (this.#working) {
			return;
		}

		this.#working = true;
		const stops = this.#stops;
		try {
			while (stops === this.#stops && (this.#ticks !== 0 || this.#accepted)) {
				const face = this.#ticks === 0 ? await this.#accept() : await this.#step();
				if (stops === this.#stops) {
					this.#listener(face);
				}
			}
		} catch (error) {
			if (stops === this.#stops) {
				this.#options.log.warn("Could not switch applications", error);
				this.#reset();
				this.#listener({ kind: "failed" });
			}
		}

		this.#working = false;
		if (stops !== this.#stops) {
			// The dial may have come back, and been turned, while this was still under way.
			if (this.#ticks !== 0) {
				void this.#work();
			}

			return;
		}

		if (this.#choice !== undefined) {
			this.#after(this.#options.settleMs, () => {
				this.#accepted = true;
				void this.#work();
			});
		} else {
			this.#after(this.#options.showMs, () => this.#listener({ kind: "idle" }));
		}
	}

	#after(ms: number, act: () => void): void {
		clearTimeout(this.#timer);
		this.#timer = setTimeout(act, ms);
		// Must not keep the process alive by itself; see HookServer.
		this.#timer.unref();
	}

	/** Makes the turns that have come in. */
	async #step(): Promise<SwitchFace> {
		// One that ended is started again by the turn that needs it.
		this.start();
		const helper = this.#helper as SwitchHelper;
		if (this.#choice === undefined) {
			const { apps, front, error } = await helper.ask({ do: "list" });
			if (apps === undefined || apps.length === 0) {
				throw new Error(error ?? "the script gave no applications");
			}

			this.#choice = { apps, front: front === true, at: 0 };
			if (!this.#choice.front && this.#ticks > 0) {
				// The active application is not among them, so the first one is already a step away.
				this.#ticks--;
			}
		}

		const { apps, at } = this.#choice;
		const wrap = (index: number): number => ((index % apps.length) + apps.length) % apps.length;
		const chosen = wrap(at + this.#ticks);
		this.#choice.at = chosen;
		this.#ticks = 0;

		const next = apps.length > 1 ? apps[wrap(chosen + 1)] : undefined;
		const previous = apps.length > 2 ? apps[wrap(chosen - 1)] : undefined;
		const face = (): SwitchFace => ({
			kind: "choosing",
			app: this.#faceOf(apps[chosen]),
			previous: previous && this.#faceOf(previous),
			next: next && this.#faceOf(next),
		});
		const unseen = [apps[chosen], next, previous].filter((app) => app !== undefined).filter((app) => !this.#icons.has(keyOf(app)));
		if (unseen.length > 0) {
			// The name need not wait for the icons.
			this.#listener(face());
		}

		for (const app of unseen) {
			const { large, small, error } = await helper.ask({ do: "icon", pid: app.pid });
			if (large !== undefined) {
				this.#icons.set(keyOf(app), { large, small });
			} else if (error !== undefined) {
				this.#options.log.warn(`Could not draw the icon of ${app.name}: ${error}`);
			}
		}

		return face();
	}

	/** Brings the chosen application to the front. */
	async #accept(): Promise<SwitchFace> {
		const choice = this.#choice;
		this.#accepted = false;
		this.#choice = undefined;
		if (choice === undefined || (choice.at === 0 && choice.front)) {
			return { kind: "idle" };
		}

		const app = choice.apps[choice.at];
		if (!(await this.#options.activate(app))) {
			throw new Error("the application did not come to the front");
		}

		return { kind: "switched", app: this.#faceOf(app) };
	}

	#faceOf(app: App): AppFace {
		return { name: app.name, ...this.#icons.get(keyOf(app)) };
	}
}

/** What an icon is remembered by: a pid may be given to another program later, a bundle stays what it is. */
function keyOf(app: App): string | number {
	return app.bundle ?? app.pid;
}

/**
 * The part of a script that stays: JavaScript for `osascript`, to go at the end of one that defines `answer(line)`,
 * which takes a line of its standard input and returns what to print for it as JSON. It needs AppKit and stdlib.
 *
 * It first calls `ready()`, for what has to be set up inside the application, and prints `{"ready":true}`. It ends
 * when its standard input closes.
 *
 * It runs as an application without a face, because AppKit only follows which application is active, and what the
 * displays look like, in a program that runs an event loop.
 */
export const SERVE_SCRIPT = `
function emit(answer) {
	$.NSFileHandle.fileHandleWithStandardOutput.writeData($(JSON.stringify(answer) + "\\n").dataUsingEncoding($.NSUTF8StringEncoding));
}

function run() {
	const application = $.NSApplication.sharedApplication;
	application.setActivationPolicy($.NSApplicationActivationPolicyProhibited);
	const input = $.NSFileHandle.fileHandleWithStandardInput;
	ObjC.registerSubclass({
		name: "AgentDeckInput",
		methods: {
			"arrived:": {
				types: ["void", ["id"]],
				implementation: function () {
					const data = input.availableData;
					// The plugin is gone, and nobody is left to answer.
					if (data.length == 0) $.exit(0);
					const text = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
					// A request is never in two pieces: it is short, and the next one waits for the answer.
					for (const line of text.split("\\n")) if (line) emit(answer(line));
					input.waitForDataInBackgroundAndNotify;
				},
			},
		},
	});
	const observer = $.AgentDeckInput.alloc.init;
	$.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(observer, "arrived:", $.NSFileHandleDataAvailableNotification, input);
	input.waitForDataInBackgroundAndNotify;
	ready();
	emit({ ready: true });
	application.run;
}
`;

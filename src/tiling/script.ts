/**
 * Finds and moves the active window, for as long as its standard input stays open. JavaScript for `osascript`.
 *
 * It first prints `{"ready":true}`. Then it takes one JSON request per line, and answers each with one line:
 *
 * - `{"do":"look"}`: which window is active. Answers `{"window":rect,"same":boolean,"screens":[rect]}`: its frame,
 *   whether it is the window of the previous look, and the part of each display that is not taken up by the menu
 *   bar or the Dock. Or `{"none":"denied"}` when macOS does not let Stream Deck control windows, and
 *   `{"none":"window"}` when there is no window to move, or only one in full screen.
 * - `{"do":"place","frame":rect,"right":boolean}`: puts the window of the last look there. With `right`, a window
 *   that stays wider than asked keeps its right edge in place, not its left. Answers `{"window":rect}`, the frame
 *   it then has, or `{"none":"window"}`.
 *
 * One script that stays, since starting one takes a third of a second, which is felt at the dial. It runs as an
 * application without a face, because AppKit only follows which application is active, and what the displays look
 * like, in a program that runs an event loop.
 *
 * The windows are reached through the accessibility API itself, not System Events, which takes half a second to
 * answer and asks for a permission of its own.
 */
export const TILE_SCRIPT = `
ObjC.import("AppKit");
ObjC.import("ApplicationServices");
ObjC.import("stdlib");
ObjC.bindFunction("AXUIElementCreateApplication", ["id", ["int"]]);
ObjC.bindFunction("AXUIElementCopyAttributeValue", ["int", ["id", "id", "id*"]]);
ObjC.bindFunction("AXUIElementSetAttributeValue", ["int", ["id", "id", "id"]]);
ObjC.bindFunction("AXUIElementSetMessagingTimeout", ["int", ["id", "float"]]);
ObjC.bindFunction("AXValueCreate", ["id", ["int", "void*"]]);
ObjC.bindFunction("CFEqual", ["bool", ["id", "id"]]);

const POINT = 1, SIZE = 2;
let target = null;
let asked = false;

function emit(answer) {
	$.NSFileHandle.fileHandleWithStandardOutput.writeData($(JSON.stringify(answer) + "\\n").dataUsingEncoding($.NSUTF8StringEncoding));
}

function get(element, name) {
	const value = Ref();
	return $.AXUIElementCopyAttributeValue(element, $(name), value) === 0 ? value[0] : null;
}

// An AXValue is opaque to this bridge, but its description holds the numbers.
function pair(value) {
	const numbers = ObjC.unwrap(value.description).match(/\\b[xywh]:-?[\\d.]+/g);
	return numbers.map((text) => Number(text.slice(2)));
}

function setPair(name, type, a, b) {
	const bytes = $.NSMutableData.dataWithLength(16);
	const value = type === POINT ? $.NSValue.valueWithPoint($.NSMakePoint(a, b)) : $.NSValue.valueWithSize($.NSMakeSize(a, b));
	value.getValue(bytes.mutableBytes);
	return $.AXUIElementSetAttributeValue(target, $(name), $.AXValueCreate(type, bytes.mutableBytes)) === 0;
}

function frame() {
	const position = get(target, "AXPosition");
	const size = position && get(target, "AXSize");
	if (!size) return null;
	const [x, y] = pair(position);
	const [width, height] = pair(size);
	return { x, y, width, height };
}

// AppKit counts upwards from the bottom of the main display, the accessibility API downwards from its top.
function screens() {
	const all = $.NSScreen.screens;
	const found = [];
	let top = 0;
	for (let index = 0; index < all.count; index++) {
		const screen = all.objectAtIndex(index);
		if (index === 0) top = screen.frame.size.height;
		const { origin, size } = screen.visibleFrame;
		found.push({ x: origin.x, y: top - origin.y - size.height, width: size.width, height: size.height });
	}
	return found;
}

function look() {
	if (!$.AXIsProcessTrusted()) {
		// Makes macOS say where to allow it; once, not at every turn.
		if (!asked) $.AXIsProcessTrustedWithOptions($({ AXTrustedCheckOptionPrompt: true }));
		asked = true;
		return { none: "denied" };
	}
	const former = target;
	target = null;
	const active = $.NSWorkspace.sharedWorkspace.frontmostApplication;
	if (active.isNil()) return { none: "window" };
	const application = $.AXUIElementCreateApplication(active.processIdentifier);
	// An application that hangs would hold this up for six seconds at every question.
	$.AXUIElementSetMessagingTimeout(application, 1);
	let found = get(application, "AXFocusedWindow");
	const role = found && get(found, "AXRole");
	// A sheet has the focus while it is open; it is its window that can be moved.
	if (!role || ObjC.unwrap(role) !== "AXWindow") found = get(application, "AXMainWindow");
	if (!found) return { none: "window" };
	$.AXUIElementSetMessagingTimeout(found, 1);
	const fullScreen = get(found, "AXFullScreen");
	if (fullScreen && ObjC.unwrap(fullScreen)) return { none: "window" };
	target = found;
	const window = frame();
	if (!window) return { none: "window" };
	return { window, same: former !== null && $.CFEqual(former, target), screens: screens() };
}

function place(wanted, right) {
	if (!target) return { none: "window" };
	// The size goes first, so that the window fits where it is going, and again after, since a window may be
	// refused a size that does not fit the display it comes from.
	setPair("AXSize", SIZE, wanted.width, wanted.height);
	if (!setPair("AXPosition", POINT, wanted.x, wanted.y)) return { none: "window" };
	setPair("AXSize", SIZE, wanted.width, wanted.height);
	let window = frame();
	if (window && right && window.width > wanted.width) {
		setPair("AXPosition", POINT, wanted.x + wanted.width - window.width, wanted.y);
		window = frame();
	}
	return window ? { window } : { none: "window" };
}

function answer(line) {
	try {
		const request = JSON.parse(line);
		return request.do === "look" ? look() : place(request.frame, request.right);
	} catch (error) {
		return { none: "error", message: String(error) };
	}
}

function run() {
	const application = $.NSApplication.sharedApplication;
	application.setActivationPolicy($.NSApplicationActivationPolicyProhibited);
	const input = $.NSFileHandle.fileHandleWithStandardInput;
	ObjC.registerSubclass({
		name: "AgentDeckTileInput",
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
	const observer = $.AgentDeckTileInput.alloc.init;
	$.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(observer, "arrived:", $.NSFileHandleDataAvailableNotification, input);
	input.waitForDataInBackgroundAndNotify;
	emit({ ready: true });
	application.run;
}
`;

import { SERVE_SCRIPT } from "../osascript/serve";

/**
 * Knows which applications run and in which order they were last used, for as long as its standard input stays
 * open. JavaScript for `osascript`.
 *
 * It first prints `{"ready":true}`. Then it takes one JSON request per line, and answers each with one line:
 *
 * - `{"do":"list"}`: the applications that are in the Dock, the last used first. Answers
 *   `{"apps":[{"pid":number,"name":string,"bundle":string}],"front":boolean}`: `bundle` is left out for a program
 *   that has none, and `front` tells whether the first of them is the active application, which it is not while
 *   the active one has no place in the Dock.
 * - `{"do":"icon","pid":number}`: what an application looks like. Answers `{"large":string,"small":string}`, two
 *   PNG images in base64, or `{}` when it no longer runs.
 *
 * What went wrong is answered as `{"error":string}`.
 *
 * macOS keeps the order to itself, so the script notes which application becomes active while it runs. What came
 * before it started is taken from the order in which the windows lie on top of one another. Neither needs a
 * permission: only the names and the contents of windows do, and those are not asked for.
 */
export const SWITCH_SCRIPT = `
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.import("stdlib");

const LARGE = 56, SMALL = 32;
const inDock = $.NSPredicate.predicateWithFormat("activationPolicy == 0 AND terminated == NO");
let used = [];
// Kept here because the notification centre does not keep it: without this it is soon garbage collected.
let activations;

function noteActive(pid) {
	used = [pid, ...used.filter((other) => other !== pid)];
}

function windowOwners() {
	const onScreenOnly = 1, withoutDesktop = 16;
	const windows = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(onScreenOnly | withoutDesktop, 0));
	const owners = [];
	for (let index = 0; index < windows.count; index++) {
		const window = windows.objectAtIndex(index);
		// The menu bar and whatever else floats above the windows is on a layer of its own.
		if (ObjC.unwrap(window.objectForKey("kCGWindowLayer")) === 0) owners.push(ObjC.unwrap(window.objectForKey("kCGWindowOwnerPID")));
	}
	return [...new Set(owners)];
}

function list() {
	const active = $.NSWorkspace.sharedWorkspace.frontmostApplication;
	const activePid = active.isNil() ? -1 : active.processIdentifier;
	if (activePid !== -1) noteActive(activePid);
	// AppKit does the picking, and hands over each property for all of them at once: going through the hundred and
	// more processes from here takes long enough to be felt at the dial.
	const regular = $.NSWorkspace.sharedWorkspace.runningApplications.filteredArrayUsingPredicate(inDock);
	const all = (key) => ObjC.deepUnwrap(regular.valueForKeyPath(key));
	const names = all("localizedName");
	const paths = all("bundleURL.path");
	const apps = all("processIdentifier").map((pid, index) => {
		const path = paths[index];
		// A bare executable is given as its own bundle.
		const bundle = typeof path === "string" && path.endsWith(".app") ? path : undefined;
		return { pid, name: names[index] || "?", bundle };
	});
	const rank = new Map(used.map((pid, index) => [pid, index]));
	const rankOf = (app) => rank.has(app.pid) ? rank.get(app.pid) : used.length;
	apps.sort((a, b) => rankOf(a) - rankOf(b));
	used = used.filter((pid) => apps.some((app) => app.pid === pid));
	return { apps, front: apps.length > 0 && apps[0].pid === activePid };
}

function png(image, size) {
	const bitmap = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
		null, size, size, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
	const over = 2, asPng = 4;
	$.NSGraphicsContext.saveGraphicsState;
	$.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(bitmap));
	image.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, size, size), $.NSZeroRect, over, 1);
	$.NSGraphicsContext.restoreGraphicsState;
	return ObjC.unwrap(bitmap.representationUsingTypeProperties(asPng, $({})).base64EncodedStringWithOptions(0));
}

function icon(pid) {
	const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
	if (app.isNil() || app.icon.isNil()) return {};
	return { large: png(app.icon, LARGE), small: png(app.icon, SMALL) };
}

function answer(line) {
	try {
		const request = JSON.parse(line);
		return request.do === "list" ? list() : icon(request.pid);
	} catch (error) {
		return { error: String(error) };
	}
}

function ready() {
	used = windowOwners();
	// The first time takes longest, and this is before anybody waits for it.
	list();
	ObjC.registerSubclass({
		name: "AgentDeckActivations",
		methods: {
			"activated:": {
				types: ["void", ["id"]],
				implementation: function (notification) {
					noteActive(notification.userInfo.objectForKey("NSWorkspaceApplicationKey").processIdentifier);
				},
			},
		},
	});
	activations = $.AgentDeckActivations.alloc.init;
	// $() is nil, for any sender. null is not: with it, nothing ever arrives.
	$.NSWorkspace.sharedWorkspace.notificationCenter.addObserverSelectorNameObject(
		activations, "activated:", "NSWorkspaceDidActivateApplicationNotification", $());
}
${SERVE_SCRIPT}`;

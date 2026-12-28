import { ITERM_BUNDLE_ID } from "../config";

/** Ends a field of a row in what {@link WATCH_SCRIPT} reports. */
export const FIELD_END = "\u001f";

/** Ends a row. */
export const ROW_END = "\u001e";

/** Ends a report. Not a line feed: a tab's title is whatever a program made it. */
export const REPORT_END = "\u001d";

/**
 * Reports what iTerm's tabs say about themselves, again and again, until it is stopped or fails. Argument: the
 * pause between two reports, in milliseconds.
 *
 * A report is one of:
 *
 * - `off`: iTerm is not running. It is never started to be asked.
 * - `on`, and after it a row per session: the id of its window, the position of its tab in that window, the id of
 *   the session, the title of the tab, and the session's status, which is empty for a session that has none.
 *   The separators are taken out of every value first: a title is whatever a program in the tab made it.
 * - `error`, and after it one row with the error's number and its message: iTerm could not be asked, twice in a
 *   row. The script ends with that, since a script that goes on after its application went away may hold on to
 *   the one that is gone.
 *
 * One script that stays, rather than one run per reading: starting `osascript` costs several times what a reading
 * does. What a reading costs is its Apple events, so a window's titles and session ids are each asked for in one;
 * the status is a command, which iTerm takes for one session at a time.
 *
 * The status is iTerm's own `status` variable of a session, the one its tab bar and its Session Status tool show:
 * set by a program through OSC 7501 or OSC 21337, or by a trigger.
 */
export const WATCH_SCRIPT = `
use framework "Foundation"
use scripting additions

property fieldEnd : character id 31
property rowEnd : character id 30
property reportEnd : character id 29

on emit(theText)
	set theData to (current application's NSString's stringWithString:(theText & reportEnd))'s dataUsingEncoding:(current application's NSUTF8StringEncoding)
	current application's NSFileHandle's fileHandleWithStandardOutput()'s writeData:theData
end emit

-- A title and a status are whatever a program in the tab made them. One that held a separator could make a row
-- of its own, with a session id of its choosing, so the separators are taken out of every value.
on withoutSeparators(theValue)
	if theValue is missing value then return ""
	set theText to theValue as text
	if theText does not contain fieldEnd and theText does not contain rowEnd and theText does not contain reportEnd then return theText
	set formerDelimiters to AppleScript's text item delimiters
	set AppleScript's text item delimiters to {fieldEnd, rowEnd, reportEnd}
	set theParts to text items of theText
	set AppleScript's text item delimiters to " "
	set theText to theParts as text
	set AppleScript's text item delimiters to formerDelimiters
	return theText
end withoutSeparators

on listing()
	if application id "${ITERM_BUNDLE_ID}" is not running then return "off"
	set theReport to "on"
	with timeout of 10 seconds
		tell application id "${ITERM_BUNDLE_ID}"
			set windowIds to id of every window
			repeat with windowNumber from 1 to count of windowIds
				set windowId to item windowNumber of windowIds
				set theWindow to window id windowId
				set tabTitles to title of every tab of theWindow
				set sessionIds to id of every session of every tab of theWindow
				if (count of tabTitles) is not (count of sessionIds) then error "the tabs changed while they were read"
				repeat with tabNumber from 1 to count of tabTitles
					set tabSessions to item tabNumber of sessionIds
					repeat with sessionNumber from 1 to count of tabSessions
						set sessionStatus to missing value
						tell session sessionNumber of tab tabNumber of theWindow to set sessionStatus to (variable named "status")
						set theReport to theReport & rowEnd & windowId & fieldEnd & tabNumber & fieldEnd & my withoutSeparators(item sessionNumber of tabSessions) & fieldEnd & my withoutSeparators(item tabNumber of tabTitles) & fieldEnd & my withoutSeparators(sessionStatus)
					end repeat
				end repeat
			end repeat
		end tell
	end timeout
	return theReport
end listing

on run argv
	set pauseSeconds to ((item 1 of argv) as integer) / 1000
	repeat
		set theReport to ""
		try
			set theReport to listing()
		on error
			-- A tab that is closed while the tabs are read makes a reading fail; the next one will not.
			try
				set theReport to listing()
			on error errorText number errorNumber
				emit("error" & rowEnd & errorNumber & fieldEnd & withoutSeparators(errorText))
				return
			end try
		end try
		emit(theReport)
		current application's NSThread's sleepForTimeInterval:pauseSeconds
	end repeat
end run
`;

/**
 * Selects the iTerm session with a given id, with its tab and window, and brings iTerm to the front. Argument: the
 * session's id. Prints `session` when it was found, and nothing otherwise. The id is passed as an argument, never
 * spliced into the script; whoever runs it puts `--` before the id, or `osascript` takes one that begins with a
 * dash for an option, `-e` and a script of its own among them.
 */
export const SELECT_SCRIPT = `
on run argv
	set targetId to item 1 of argv
	tell application id "${ITERM_BUNDLE_ID}"
		repeat with w in windows
			repeat with t in tabs of w
				repeat with s in sessions of t
					if ((id of s) as text) is targetId then
						tell w to select
						tell t to select
						tell s to select
						activate
						return "session"
					end if
				end repeat
			end repeat
		end repeat
	end tell
	return ""
end run
`;

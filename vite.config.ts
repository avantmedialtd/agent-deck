import { execFile } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig, type Plugin } from "vite";

const sdPlugin = "uk.avantmedia.claude-agents.sdPlugin";
const pluginUuid = "uk.avantmedia.claude-agents";

/**
 * Finishes the bundle the way Stream Deck needs it, and keeps the running plugin current while watching.
 * @returns The Vite plugin.
 */
function streamDeck(): Plugin {
	return {
		name: "stream-deck",
		apply: "build",

		buildStart() {
			// The manifest is not imported by anything, yet a change to it calls for a restart too.
			this.addWatchFile(`${sdPlugin}/manifest.json`);
		},

		generateBundle() {
			// Stream Deck runs bin/plugin.js with Node; this makes Node load it as an ES module.
			this.emitFile({ type: "asset", fileName: "package.json", source: `{ "type": "module" }` });
		},

		closeBundle() {
			if (this.meta.watchMode) {
				execFile("npx", ["streamdeck", "restart", pluginUuid], (error, stdout, stderr) => {
					console.log((stdout + stderr).trim() || (error ? `Restart failed: ${error.message}` : "Restarted"));
				});
			}
		},
	};
}

export default defineConfig(({ command }) => {
	const isWatching = process.argv.includes("--watch") || process.argv.includes("-w");

	return {
		plugins: [streamDeck()],
		publicDir: false,
		build: {
			// A program for Node, not a page: one file, built from the plugin's entry point.
			ssr: "src/plugin.ts",
			target: "node24",
			outDir: `${sdPlugin}/bin`,
			emptyOutDir: true,
			minify: !isWatching,
			// While watching, map the bundle back to the sources so that a debugger shows them.
			sourcemap: isWatching,
			rolldownOptions: {
				output: {
					format: "es",
					entryFileNames: "plugin.js",
					codeSplitting: false,
					// Stream Deck reaches the bundle through a link, from where relative paths to the sources
					// lead nowhere; absolute ones always resolve.
					sourcemapPathTransform: (source, sourcemapPath) =>
						pathToFileURL(path.resolve(path.dirname(sourcemapPath), source)).href,
				},
			},
		},
		// Stream Deck runs the bundle from a folder without node_modules, so every dependency goes into it.
		// Only for the build: tests load dependencies from node_modules as usual.
		ssr: command === "build" ? { noExternal: true } : {},
	};
});

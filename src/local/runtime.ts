/**
 * The runtime floor for the local server. The bundle is built for Node 22 (`--target=node22`, and `engines.node` in
 * package.json says so); on an older Node the server used to sit there doing nothing, which reads as a hang in an MCP
 * client. These two functions turn that into one clear line on stderr and a non-zero exit.
 */

/** The oldest Node the bundle is built and tested for. */
export const MIN_NODE_MAJOR = 22;

/**
 * The message to show for `version` (a `process.versions.node` string), or null when the version is fine.
 * An unparseable version is not a reason to refuse to start.
 */
export function nodeVersionProblem(version: string, min: number = MIN_NODE_MAJOR): string | null {
	const major = Number(String(version).split(".")[0]);
	if (!Number.isFinite(major)) return null;
	if (major >= min) return null;
	return `Node.js ${version} is too old: this server needs Node ${min} or newer. Check with \`node -v\`; `
		+ "upgrade Node, or point the MCP client at a newer one (for example \"command\": \"node22\"). "
		+ "The same line is in README.md and README.ar.md under Requirements.";
}

/** Minimal `.dev.vars` / `.env` reader for the local entry point: KEY=VALUE, # comments, optional quotes. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Loads `.dev.vars` and `.env` from the repository root and from the current directory. A value already present in
 * the environment wins, so `ARCGIS_PORTAL_URL=... node dist/local.mjs` overrides the file.
 */
export function loadEnvFiles(): string[] {
	const here = dirname(fileURLToPath(import.meta.url));
	const roots = [join(here, "..", ".."), process.cwd()];
	const loaded: string[] = [];
	for (const root of roots) {
		for (const name of [".dev.vars", ".env"]) {
			const file = join(root, name);
			if (!existsSync(file)) continue;
			loaded.push(file);
			for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
				const trimmed = line.trim();
				if (!trimmed || trimmed.startsWith("#")) continue;
				const eq = trimmed.indexOf("=");
				if (eq < 1) continue;
				const key = trimmed.slice(0, eq).trim().replace(/^export\s+/, "");
				let value = trimmed.slice(eq + 1).trim();
				if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) {
					value = value.slice(1, -1);
				}
				if (!(key in process.env)) process.env[key] = value;
			}
		}
	}
	return loaded;
}

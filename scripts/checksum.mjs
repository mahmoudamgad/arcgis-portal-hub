#!/usr/bin/env node
/**
 * Writes dist/local.mjs.sha256: the checksum an air-gapped install verifies before it runs the bundle. One line, in the
 * shape `sha256sum -c` reads, so the operator's check is `sha256sum -c local.mjs.sha256` and nothing else.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const file = "dist/local.mjs";
const bytes = readFileSync(file);
const digest = createHash("sha256").update(bytes).digest("hex");
const line = `${digest}  local.mjs\n`;
writeFileSync("dist/local.mjs.sha256", line);
process.stdout.write(line);

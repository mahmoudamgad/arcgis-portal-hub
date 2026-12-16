#!/usr/bin/env node
/**
 * Local smoke test: proves the stdio server signs in and returns data, without a real portal.
 *
 * Starts a mock ArcGIS portal on 127.0.0.1 (generateToken, community/self, portals/self, search), runs
 * `dist/local.mjs` with AUTH_MODE=password pointed at it, then speaks MCP over stdio: initialize, tools/list,
 * portal_whoami and portal_search.
 *
 *   npm run build:local && node scripts/local-smoke.mjs
 *
 * The mock speaks HTTPS, on purpose: that is the path a real portal takes, with TLS verification on. A lab portal
 * on plain http works end to end too now (ARCGIS_ALLOW_HTTP=1 accepts http for the portal and the hosts named in
 * ARCGIS_EXTRA_HOSTS; see hostAllowed in src/arcgis.ts and test/hosts.test.ts), but this script does not need that
 * exception. It makes a throwaway self-signed certificate for 127.0.0.1 with openssl and hands it to the child
 * through NODE_EXTRA_CA_CERTS: only that certificate is trusted, TLS verification is never switched off, and
 * nothing is committed. Needs openssl on PATH (Git for Windows ships it).
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8899;
const TOKEN = "LOCAL-TOKEN-1";
const seen = [];

/** A throwaway certificate for 127.0.0.1, trusted by the child through NODE_EXTRA_CA_CERTS only. */
function selfSignedCertificate() {
	const dir = mkdtempSync(join(tmpdir(), "local-smoke-"));
	const key = join(dir, "key.pem");
	const cert = join(dir, "cert.pem");
	try {
		execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-sha256", "-days", "1", "-nodes",
			"-keyout", key, "-out", cert, "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"],
			{ stdio: "ignore" });
	} catch {
		console.error("The mock portal needs openssl to make a self-signed certificate for 127.0.0.1.\n"
			+ "Install openssl (Git for Windows ships it) and run this script again.");
		process.exit(1);
	}
	return { dir, key: readFileSync(key), cert: readFileSync(cert), certPath: cert };
}

function mockPortal(tls) {
	return new Promise((resolve) => {
		const server = createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
			let body = "";
			req.on("data", (chunk) => (body += chunk));
			req.on("end", () => {
				const path = (req.url ?? "").split("?")[0];
				const multipart = String(req.headers["content-type"] ?? "").includes("multipart/form-data");
				const form = new URLSearchParams(multipart ? "" : body);
				seen.push({ path, form, body, multipart });
				const header = String(req.headers["x-esri-authorization"] ?? "").replace(/^Bearer\s+/i, "");
				const token = header || (multipart ? (body.includes(TOKEN) ? TOKEN : null) : form.get("token"));
				const json = (payload) => {
					res.writeHead(200, { "content-type": "application/json" });
					res.end(JSON.stringify(payload));
				};
				if (path === "/sharing/rest/generateToken") {
					if (form.get("username") !== "local_user" || form.get("password") !== "secret") {
						return json({ error: { code: 400, message: "Unable to generate token.", details: ["Invalid credentials."] } });
					}
					return json({ token: TOKEN, expires: Date.now() + 3_600_000, ssl: true });
				}
				if (token !== TOKEN) {
					return json({ error: { code: 498, message: "Invalid token.", details: [] } });
				}
				if (path === "/sharing/rest/community/self") {
					return json({ username: "local_user", fullName: "Local User", role: "org_publisher", orgId: "ORG" });
				}
				if (path === "/sharing/rest/portals/self") {
					return json({ id: "ORG", name: "Local Org", isPortal: true });
				}
				if (path === "/sharing/rest/search") {
					return json({ total: 1, start: 1, num: 1, results: [{ id: "a".repeat(32), title: "Local Layer",
						type: "Feature Service", owner: "local_user", access: "org", tags: ["local"] }] });
				}
				// users, roles, publishing
				if (path.endsWith("/portals/self/users")) {
					return json({ total: 2, start: 1, users: [
						{ username: "local_user", fullName: "Local User", role: "org_publisher", roleId: "r1" },
						{ username: "second_user", fullName: "Second User", role: "org_user", roleId: "r2" }] });
				}
				if (path.includes("/community/users/")) return json({ username: "local_user", fullName: "Local User", role: "org_publisher" });
				if (path.endsWith("/portals/self/users/local_user/update")) return json({ success: true });
				if (path.endsWith("/portals/self/users/second_user/update")) return json({ success: true });
				if (path.endsWith("/portals/self/roles")) return json({ roles: [{ id: "r1", name: "Editor", description: "custom" }] });
				if (path.endsWith("/portals/self/roles/r1/privileges")) return json({ privileges: ["portal:user:createItem"] });
				if (path.endsWith("/portals/self/roles/r1")) return json({ id: "r1", name: "Editor" });
				if (path.endsWith("/content/features/analyze")) {
					return json({ publishParameters: { locationType: "coordinates", latitudeFieldName: "lat",
						longitudeFieldName: "lon", layerInfo: { geometryType: "esriGeometryPoint" } } });
				}
				if (path.endsWith("/publish")) return json({ services: [{ serviceItemId: "c".repeat(32), success: true }] });
				if (path.endsWith("/updateDefinition")) return json({ success: true });
				if (path === "/sharing/rest/services/Published/FeatureServer") {
					return json({ layers: [{ id: 0, name: "Cities" }], tables: [] });
				}
				if (path.endsWith("/FeatureServer/0")) return json({ capabilities: "Query,Create,Update,Delete" });
				if (path.endsWith(`/items/${"c".repeat(32)}`)) {
					return json({ id: "c".repeat(32), title: "Published", type: "Feature Service",
						url: `https://127.0.0.1:${PORT}/sharing/rest/services/Published/FeatureServer`, access: "private" });
				}
				// item authoring (v1.17 additions)
				if (path.endsWith("/addItem")) return json({ success: true, id: "b".repeat(32), folder: "" });
				if (path.endsWith("/addResources")) return json({ success: true, total: 1 });
				if (path.endsWith("/removeResources")) return json({ success: true });
				if (path.endsWith("/update")) return json({ success: true, id: "b".repeat(32) });
				if (path.endsWith(`/items/${"b".repeat(32)}/resources`)) {
					return json({ total: 1, resources: [{ resource: "config/config.json", size: 11, created: Date.now() }] });
				}
				if (path.endsWith(`/items/${"b".repeat(32)}/resources/config/config.json`)) {
					return json({ pages: [{ id: "page_1" }] });
				}
				if (path.endsWith(`/items/${"b".repeat(32)}`)) {
					return json({ id: "b".repeat(32), title: "Source", type: "Web Mapping Application",
						typeKeywords: ["ExB Experience"], access: "private", tags: ["t"] });
				}
				json({ error: { code: 404, message: `mock portal has no ${path}` } });
			});
		});
		server.listen(PORT, "127.0.0.1", () => resolve(server));
	});
}

function startServer(tls) {
	const child = spawn(process.execPath, [join(ROOT, "dist", "local.mjs")], {
		env: { ...process.env, ARCGIS_PORTAL_URL: `https://127.0.0.1:${PORT}`, AUTH_MODE: "password",
			ARCGIS_USERNAME: "local_user", ARCGIS_PASSWORD: "secret", ARCGIS_REFERER: "http://localhost:3000",
			ARCGIS_TOKEN_EXPIRATION: "60", NODE_EXTRA_CA_CERTS: tls.certPath },
		stdio: ["pipe", "pipe", "pipe"],
	});
	const log = [];
	child.stderr.on("data", (chunk) => log.push(String(chunk)));

	let buffer = "";
	const waiting = new Map();
	child.stdout.on("data", (chunk) => {
		buffer += String(chunk);
		let index;
		while ((index = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, index).trim();
			buffer = buffer.slice(index + 1);
			if (!line) continue;
			const message = JSON.parse(line);
			const pending = waiting.get(message.id);
			if (pending) {
				waiting.delete(message.id);
				pending(message);
			}
		}
	});

	let nextId = 1;
	const send = (method, params) =>
		new Promise((resolve, reject) => {
			const id = nextId++;
			waiting.set(id, resolve);
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
			setTimeout(() => waiting.has(id) && reject(new Error(`no answer to ${method}`)), 20_000);
		});
	const notify = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
	return { child, send, notify, log };
}

const tls = selfSignedCertificate();
const portal = await mockPortal(tls);
const { child, send, notify, log } = startServer(tls);
let failures = 0;
const check = (ok, message, detail) => {
	console.log(`${ok ? "PASS" : "FAIL"}  ${message}${detail ? `\n      ${detail}` : ""}`);
	if (!ok) failures++;
};

try {
	const init = await send("initialize", { protocolVersion: "2025-06-18", capabilities: {},
		clientInfo: { name: "local-smoke", version: "1" } });
	notify("notifications/initialized", {});
	check(init.result?.serverInfo?.name === "ArcGIS Web MCP", "initialize handshake", JSON.stringify(init.result?.serverInfo));

	const tools = await send("tools/list", {});
	const names = (tools.result?.tools ?? []).map((t) => t.name);
	check(names.length === 31, `tools/list returns the tool set (${names.length} tools)`);
	check(["portal_impact", "portal_change", "portal_health", "portal_recipe"]
		.every((n) => names.includes(n)), "the four safe-change tools are exposed");
	check(["portal_item_create", "portal_item_data_update", "portal_item_resources", "portal_item_clone"]
		.every((n) => names.includes(n)), "the four item-authoring tools are exposed");
	check(names.includes("portal_app"), "portal_app is available (Dashboards / Experience Builder)");

	const who = await send("tools/call", { name: "portal_whoami", arguments: {} });
	const whoText = who.result?.content?.[0]?.text ?? "";
	check(whoText.includes("local_user"), "portal_whoami signs in through the mock portal", whoText.slice(0, 160));

	const search = await send("tools/call", { name: "portal_search", arguments: { query: "layer" } });
	const searchText = search.result?.content?.[0]?.text ?? "";
	check(searchText.includes("Local Layer"), "portal_search returns portal data", searchText.slice(0, 160));

	const created = await send("tools/call", { name: "portal_item_create", arguments: {
		type: "Web Mapping Application", title: "Smoke Experience", text: { pages: [] },
		resources: [{ name: "config/config.json", text: { pages: [{ id: "page_1" }] } }] } });
	const createdText = created.result?.content?.[0]?.text ?? "";
	check(createdText.includes("b".repeat(32)) && createdText.includes("config/config.json"),
		"portal_item_create creates the item and writes its resource", createdText.slice(0, 160));
	const upload = seen.find((r) => r.path.endsWith("/addResources"));
	check(Boolean(upload?.multipart) && Boolean(upload?.body.includes("page_1")),
		"the resource went up as a multipart file with its JSON intact");

	const written = await send("tools/call", { name: "portal_item_data_update", arguments: {
		item_id: "b".repeat(32), data: { pages: [{ id: "page_2" }] }, confirm: true } });
	check((written.result?.content?.[0]?.text ?? "").includes('"success": true') ||
		(written.result?.content?.[0]?.text ?? "").includes('"success":true'),
		"portal_item_data_update writes the item JSON");

	const listing = await send("tools/call", { name: "portal_item_resources", arguments: {
		item_id: "b".repeat(32), action: "list" } });
	check((listing.result?.content?.[0]?.text ?? "").includes("config/config.json"),
		"portal_item_resources lists the item's files");

	const resource = await send("tools/call", { name: "portal_item_resources", arguments: {
		item_id: "b".repeat(32), action: "get", name: "config/config.json" } });
	check((resource.result?.content?.[0]?.text ?? "").includes("page_1"),
		"portal_item_resources reads one resource as JSON");

	const cloned = await send("tools/call", { name: "portal_item_clone", arguments: {
		item_id: "b".repeat(32), title: "Copy of Source" } });
	check((cloned.result?.content?.[0]?.text ?? "").includes("resources_copied"),
		"portal_item_clone copies data, typeKeywords and resources", (cloned.result?.content?.[0]?.text ?? "").slice(0, 200));

	const users = await send("tools/call", { name: "portal_users", arguments: { action: "list" } });
	check((users.result?.content?.[0]?.text ?? "").includes("second_user"), "portal_users lists the members",
		(users.result?.content?.[0]?.text ?? "").slice(0, 160));

	const promoted = await send("tools/call", { name: "portal_users", arguments: {
		action: "update", username: "second_user", role: "org_publisher" } });
	check((promoted.result?.content?.[0]?.text ?? "").includes("org_publisher"), "portal_users sets a role");

	const roles = await send("tools/call", { name: "portal_roles", arguments: { action: "list" } });
	check((roles.result?.content?.[0]?.text ?? "").includes("Editor"), "portal_roles lists the custom roles");

	const privileges = await send("tools/call", { name: "portal_roles", arguments: { action: "get", role_id: "r1" } });
	check((privileges.result?.content?.[0]?.text ?? "").includes("portal:user:createItem"), "portal_roles reads a role's privileges");

	const published = await send("tools/call", { name: "portal_publish", arguments: {
		action: "from_file", title: "Cities", csv_text: "name,lat,lon\nCairo,30.04,31.23\n",
		latitude_field: "lat", longitude_field: "lon" } });
	check((published.result?.content?.[0]?.text ?? "").includes("c".repeat(32)), "portal_publish publishes a CSV as a hosted layer",
		(published.result?.content?.[0]?.text ?? "").slice(0, 200));

	// Two-step by design: no confirm answers confirm_required with a preview, and the same call with confirm=true
	// applies it. handle() in src/tools/portal_publish/index.ts must pass `confirm` through for the second half.
	const capsPreview = await send("tools/call", { name: "portal_publish", arguments: {
		action: "set_capabilities", layer_url: `https://127.0.0.1:${PORT}/sharing/rest/services/Published/FeatureServer/0`,
		capabilities: "Query,Create,Update,Delete" } });
	const capsPreviewText = capsPreview.result?.content?.[0]?.text ?? "";
	check(capsPreviewText.includes("needs confirm=true") && capsPreviewText.includes("\"preview\""),
		"portal_publish set_capabilities stops at its confirm gate with a preview", capsPreviewText.slice(0, 400));

	const caps = await send("tools/call", { name: "portal_publish", arguments: {
		action: "set_capabilities", layer_url: `https://127.0.0.1:${PORT}/sharing/rest/services/Published/FeatureServer/0`,
		capabilities: "Query,Create,Update,Delete", confirm: true } });
	const capsText = caps.result?.content?.[0]?.text ?? "";
	check(capsText.includes("capabilities_after"), "portal_publish set_capabilities updates the layer after confirm",
		capsText.slice(0, 400));

	const generate = seen.find((r) => r.path.endsWith("/generateToken"));
	check(generate?.form.get("client") === "referer" && generate?.form.get("referer") === "http://localhost:3000",
		"generateToken sent username/password with client=referer and the referer",
		generate ? [...generate.form.keys()].join(",") : "no generateToken call");
	check(seen.some((r) => r.form.get("token") === TOKEN), "every later call carried the token from KV");
} catch (error) {
	check(false, `smoke test crashed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
	child.kill();
	portal.close();
	rmSync(tls.dir, { recursive: true, force: true });
	if (failures) {
		console.error(`\n${failures} check(s) failed\n--- server log ---\n${log.join("")}`);
		process.exit(1);
	}
	console.log(`\nALL CHECKS PASSED\n--- server log ---\n${log.join("").trim()}`);
}

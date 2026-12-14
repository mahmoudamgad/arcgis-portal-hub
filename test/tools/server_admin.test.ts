/** portal_server: what a server runs, and the three calls that change it - with the trust and token rules it reuses. */
import { describe, expect, it } from "vitest";
import { serverAdmin } from "../../src/tools/portal_server/handler";
import { serverAuth, serverRoots, servicePath } from "../../src/tools/shared/server";
import { fakeCtx, props, silence } from "../helpers";

const SERVER = "https://gis.example.com/server";
const REST = `${SERVER}/rest/services`;
const ADMIN = `${SERVER}/rest/admin/services`;
const portalProps = { ...props, portal: SERVER, isPortal: true, trustedHosts: ["gis.example.com"] };
const auth = serverAuth(undefined, undefined);

describe("server URLs", () => {
	it("finds the REST and admin roots from the server root or from any URL inside it", () => {
		expect(serverRoots(SERVER)).toEqual({ root: SERVER, rest: REST, admin: ADMIN });
		expect(serverRoots(`${REST}/Parcels/MapServer`).rest).toBe(REST);
		expect(serverRoots("https://host/arcgis/").rest).toBe("https://host/arcgis/rest/services");
	});

	it("accepts name/Type and folder/name/Type, and refuses anything else", () => {
		expect(servicePath("Parcels/MapServer")).toBe("Parcels/MapServer");
		expect(servicePath("/Hosted/Parcels/FeatureServer/")).toBe("Hosted/Parcels/FeatureServer");
		expect(() => servicePath("Parcels")).toThrow(/name\/Type/);
		expect(() => servicePath("a/b/c/d")).toThrow(/name\/Type/);
		expect(() => servicePath("Parcels/MapServer/../../x")).toThrow(/service must be a path/);
		expect(() => servicePath("Parcels/Thing")).toThrow(/not a service type/);
	});
});

describe("portal_server", () => {
	it("lists the services on the server, and one folder", async () => {
		silence();
		const { ctx, calls } = fakeCtx({
			"/rest/services": () => ({ folders: ["Hosted"], services: [{ name: "Parcels", type: "MapServer" }] }),
			"/rest/services/Utilities": () => ({ folders: [], services: [{ name: "PrintingTools", type: "GPServer" }] }),
		}, portalProps);
		const root: any = await serverAdmin(ctx, { action: "services", server: SERVER }, auth);
		expect(root.services).toEqual([{ name: "Parcels", type: "MapServer", folder: null, url: `${REST}/Parcels/MapServer` }]);
		expect(root.folders).toEqual(["Hosted"]);
		const inFolder: any = await serverAdmin(ctx, { action: "services", server: SERVER, folder: "Utilities" }, auth);
		expect(inFolder.services[0]).toMatchObject({ name: "PrintingTools", folder: "Utilities" });
		expect(calls.every((c) => c.via === "get")).toBe(true); // reads are GETs, with the token in the header
	});

	it("describes a service and reports its state", async () => {
		silence();
		const { ctx } = fakeCtx({
			"/rest/services/Parcels/MapServer": () => ({ serviceDescription: "Parcels", capabilities: "Map,Query",
				maxRecordCount: 2000, layers: [{ id: 0, name: "Parcels" }], tables: [] }),
			"/rest/admin/services/Parcels/MapServer": () => ({ serviceName: "Parcels", configuredState: "STARTED",
				status: { realTimeState: "STARTED" } }),
		}, portalProps);
		const described: any = await serverAdmin(ctx, { action: "describe", server: SERVER, service: "Parcels/MapServer" }, auth);
		expect(described).toMatchObject({ service: "Parcels/MapServer", capabilities: "Map,Query", max_record_count: 2000,
			layers: [{ id: 0, name: "Parcels" }], tables: [] });
		const status: any = await serverAdmin(ctx, { action: "status", server: SERVER, service: "Parcels/MapServer" }, auth);
		expect(status).toMatchObject({ configured_state: "STARTED", exists: true });
	});

	it("confirms before stopping, sends nothing while the answer is pending, and re-reads the state after", async () => {
		silence();
		let state = "STARTED";
		const { ctx, calls } = fakeCtx({
			"/rest/admin/services/Parcels/MapServer": () => ({ serviceName: "Parcels", configuredState: state }),
			"/rest/admin/services/Parcels/MapServer/stop": () => {
				state = "STOPPED";
				return { success: true };
			},
		}, portalProps);
		const refused: any = await serverAdmin(ctx, { action: "stop", server: SERVER, service: "Parcels/MapServer" }, auth)
			.catch((e) => e);
		expect(refused.code).toBe("confirm_required");
		expect(refused.preview).toMatchObject({ service: "Parcels/MapServer", before: "STARTED", after: "STOPPED" });
		expect(calls.some((c) => c.url.endsWith("/stop"))).toBe(false); // nothing was stopped
		const done: any = await serverAdmin(ctx, { action: "stop", server: SERVER, service: "Parcels/MapServer", confirm: true }, auth);
		expect(done).toMatchObject({ before: "STARTED", after: "STOPPED", success: true });
		expect(calls.find((c) => c.url.endsWith("/stop"))!.via).toBe("request"); // a POST, not a GET with a side effect
	});

	it("confirms deleting, and says what deleting means", async () => {
		silence();
		const { ctx, calls } = fakeCtx({
			"/rest/admin/services/Hosted/Parcels/FeatureServer": () => ({ serviceName: "Parcels", configuredState: "STARTED" }),
			"/rest/admin/services/Hosted/Parcels/FeatureServer/delete": () => ({ status: "success" }),
		}, portalProps);
		const refused: any = await serverAdmin(ctx, { action: "delete", server: SERVER, service: "Hosted/Parcels/FeatureServer" }, auth)
			.catch((e) => e);
		expect(refused.code).toBe("confirm_required");
		expect(String(refused.hint)).toContain("published again");
		expect(calls.some((c) => c.url.endsWith("/delete"))).toBe(false);
		const done: any = await serverAdmin(ctx, { action: "delete", server: SERVER, service: "Hosted/Parcels/FeatureServer", confirm: true }, auth);
		expect(done).toMatchObject({ deleted: true, before: "STARTED" });
	});

	it("refuses a server host that is not the portal's, a federated one, or in ARCGIS_EXTRA_HOSTS", async () => {
		silence();
		const { ctx, calls } = fakeCtx({}, portalProps);
		await expect(serverAdmin(ctx, { action: "services", server: "https://someone-else.example.com/server" }, auth))
			.rejects.toMatchObject({ code: "host_not_allowed" });
		expect(calls).toHaveLength(0);
	});

	it("uses the server's own token in standalone mode, and the portal sign-in otherwise", async () => {
		silence();
		const { ctx, calls } = fakeCtx({ "/rest/services": () => ({ services: [], folders: [] }) }, portalProps);
		await serverAdmin(ctx, { action: "services", server: SERVER, mode: "standalone", server_token: "SERVER-TOKEN" },
			serverAuth("standalone", "SERVER-TOKEN"));
		const sent = calls.at(-1)!;
		expect(sent.via).toBe("public"); // no portal token attached by the context
		expect(sent.params).toMatchObject({ token: "SERVER-TOKEN" });
		// and a standalone call without a token is refused before anything is sent
		expect(() => serverAuth("standalone", undefined)).toThrow(/server_token/);
		expect(() => serverAuth("portal", "SERVER-TOKEN")).toThrow(/mode=portal/);
	});
});

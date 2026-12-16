import { describe, expect, it } from "vitest";
import { ArcGISError } from "../../src/arcgis";
import { operationOf, rest, restUrl } from "../../src/tools/portal_rest/handler";
import { fakeCtx, ID, silence, SVC, USER } from "../helpers";

describe("portal_rest", () => {
	it("resolves paths, reads the operation, and gates writes", async () => {
		silence();
		expect(restUrl("https://www.arcgis.com", "/portals/self")).toBe("https://www.arcgis.com/sharing/rest/portals/self");
		expect(operationOf(`${SVC}/0/query/`)).toBe("query");
		const { ctx, calls } = fakeCtx({
			"/portals/self": () => ({ id: "ORG" }),
			[`${SVC}/0/query`]: () => ({ features: [], exceededTransferLimit: false }),
			[`${USER}/items/${ID}/delete`]: () => ({ success: true }),
		});
		expect(await rest(ctx, { path: "portals/self" })).toMatchObject({ method: "GET", response: { id: "ORG" } });
		expect(calls.at(-1)!.via).toBe("get");
		await rest(ctx, { path: `${SVC}/0/query`, method: "POST", params: { where: "1=1" } });
		await expect(rest(ctx, { path: `content/users/jdoe_gis/items/${ID}/delete`, method: "POST" }))
			.rejects.toMatchObject({ code: "confirm_required" });
		expect(calls.some((c) => c.url.endsWith("/delete"))).toBe(false);
		await expect(rest(ctx, { path: "https://evil.example.com/arcgis/rest/info" })).rejects.toMatchObject({ code: "host_not_allowed" });
	});

	it("confirms a GET on an admin endpoint, because the admin API changes state through GET", async () => {
		silence();
		const { ctx, calls } = fakeCtx({
			"/stop": () => ({ success: true }),
			"/info": () => ({ currentVersion: 11 }),
		});
		const refused: any = await rest(ctx, { path: "admin/services/pts.FeatureServer/stop" }).catch((e) => e);
		expect(refused.code).toBe("confirm_required");
		expect(String(refused.preview.url)).toContain("/admin/services/pts.FeatureServer/stop");
		expect(calls.some((c) => c.url.endsWith("/stop"))).toBe(false); // nothing was stopped
		// a read-only admin GET is not confirmed: only the operations that change something are
		expect(await rest(ctx, { path: "admin/services/pts.FeatureServer/info" })).toMatchObject({ method: "GET" });
		await rest(ctx, { path: "admin/services/pts.FeatureServer/stop", confirm: true });
		expect(calls.some((c) => c.url.endsWith("/stop"))).toBe(true);
	});

	it("confirms a GET that submits work, audits it, and says so in the answer", async () => {
		const log = silence();
		const gp = "https://services1.arcgis.com/ORG/arcgis/rest/services/Clip/GPServer/Clip";
		const { ctx, calls } = fakeCtx({
			"/submitJob": () => ({ jobId: "j1", jobStatus: "esriJobSubmitted" }),
			"/execute": () => ({ results: {} }),
			[`${SVC}/0/query`]: () => ({ features: [] }),
		});
		// a read-only GET is untouched: no confirm, and not one extra field in the answer
		const read = await rest(ctx, { path: `${SVC}/0/query` });
		expect(read).toEqual({ url: `${SVC}/0/query`, method: "GET", chars: expect.any(Number), next: null,
			response: { features: [] } });
		// the job is not submitted without confirm, and nothing reaches the portal
		const refused: any = await rest(ctx, { path: `${gp}/submitJob` }).catch((e) => e);
		expect(refused.code).toBe("confirm_required");
		expect(String(refused.preview.url)).toContain("/submitJob");
		expect(calls.some((c) => c.url.endsWith("/submitJob"))).toBe(false);
		// with confirm it runs, the answer says a job was submitted, and the write is audited like any other
		const ran = await rest(ctx, { path: `${gp}/submitJob`, confirm: true });
		expect(ran).toMatchObject({ submitted: true, job_id: "j1", job_status: "esriJobSubmitted" });
		const audited = log.mock.calls.map((c) => String(c[0])).filter((line) => line.includes('"submit_job"'));
		expect(audited).toHaveLength(1);
		expect(JSON.parse(audited[0]).audit).toMatchObject({ tool: "portal_rest", action: "submit_job", ok: true,
			details: { operation: "submitjob", job_id: "j1" } });
		// execute is the same gate
		await expect(rest(ctx, { path: `${gp}/execute` })).rejects.toMatchObject({ code: "confirm_required" });
		expect(await rest(ctx, { path: `${gp}/execute`, confirm: true })).toMatchObject({ submitted: true });
		// and a deployment that runs read-only refuses it outright, before any request is sent
		const before = calls.length;
		ctx.policy = { readOnly: true, allow: null } as any;
		await expect(rest(ctx, { path: `${gp}/submitJob`, confirm: true })).rejects.toMatchObject({ code: "read_only" });
		expect(calls.length).toBe(before);
	});

	it("gates a GPServer task only, not an item resource or a group named execute", async () => {
		const log = silence();
		const { ctx } = fakeCtx({
			"/resources/execute": () => ({ resource: "execute" }),
			"/resources/submitJob": () => ({ resource: "submitJob" }),
			"content/groups/execute": () => ({ results: [] }),
			"/submitJob": () => ({ jobId: "j2", jobStatus: "esriJobSubmitted" }),
			"/execute": () => ({ results: {} }),
		});
		const rest_ = `${ctx.props.portal}/sharing/rest`;
		// three GETs whose last segment looks like a job submission but read something else: no confirm, no
		// "submitted" field, no audit line
		for (const path of [`${rest_}/content/items/${ID}/resources/execute`,
			`${rest_}/content/items/${ID}/resources/submitJob`, `${rest_}/content/groups/execute`]) {
			expect(await rest(ctx, { path })).not.toHaveProperty("submitted");
		}
		expect(log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('"submit_job"'))).toHaveLength(0);
		// the geoprocessing task itself is still gated, and still audited once it runs
		const gp = "https://services1.arcgis.com/ORG/arcgis/rest/services/Clip/GPServer/Clip";
		await expect(rest(ctx, { path: `${gp}/submitJob` })).rejects.toMatchObject({ code: "confirm_required" });
		await expect(rest(ctx, { path: `${gp}/execute` })).rejects.toMatchObject({ code: "confirm_required" });
		expect(await rest(ctx, { path: `${gp}/submitJob`, confirm: true })).toMatchObject({ submitted: true, job_id: "j2" });
		expect(log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('"submit_job"'))).toHaveLength(1);
	});

	it("sends a picture's bytes when the file is given as base64, and refuses text and bytes together", async () => {
		silence();
		const addItem = `${USER}/addItem`;
		const { ctx, calls } = fakeCtx({ [addItem]: () => ({ success: true, id: ID }) });
		const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
		await rest(ctx, { path: "content/users/jdoe_gis/addItem", method: "POST", confirm: true,
			params: { title: "Logo", type: "Image" }, file: { name: "logo.png", base64: Buffer.from(png).toString("base64") } });
		const sent: any = calls.at(-1);
		expect(sent.via).toBe("upload");
		// bytes, not text: the picture is not mangled on the way
		expect([...sent.file.content]).toEqual(png);
		expect(sent.file.type).toBe("image/png");
		expect(sent.params).toEqual({ title: "Logo", type: "Image" });
		// a data URL is accepted too, and both at once is refused before anything is sent
		await rest(ctx, { path: "content/users/jdoe_gis/addItem", method: "POST", confirm: true,
			file: { name: "logo.png", base64: `data:image/png;base64,${Buffer.from(png).toString("base64")}` } });
		expect([...(calls.at(-1) as any).file.content]).toEqual(png);
		await expect(rest(ctx, { path: "content/users/jdoe_gis/addItem", method: "POST", confirm: true,
			file: { name: "logo.png", content: "text", base64: "AAAA" } })).rejects.toMatchObject({ code: "bad_argument" });
		await expect(rest(ctx, { path: "content/users/jdoe_gis/addItem", method: "POST", confirm: true,
			file: { name: "logo.png" } })).rejects.toMatchObject({ code: "bad_argument" });
	});

	it("sends a file as multipart with a POST, and reads a file that is not JSON as text", async () => {
		silence();
		const resource = `${USER}/items/${ID}/updateResources`;
		const { ctx, calls } = fakeCtx({
			[resource]: () => ({ success: true }),
			[`/items/${ID}/resources/config/config.json`]: () => { throw new ArcGISError("Not a JSON response (HTTP 200).", "not_json", 200, "<p>x"); },
		});
		const config = { widgets: { widget_1: { config: { text: '<p style="color: red;"><exp data-x="1">n</exp></p>' } } } };
		const args = { path: resource, method: "POST" as const, params: { resourcesPrefix: "config", fileName: "config.json" },
			file: { name: "config.json", content: config } };
		await expect(rest(ctx, args)).rejects.toMatchObject({ code: "confirm_required" });
		expect(await rest(ctx, { ...args, confirm: true })).toMatchObject({ response: { success: true } });
		const sent: any = calls.at(-1);
		expect(sent.via).toBe("upload");
		expect(sent.params).toEqual({ resourcesPrefix: "config", fileName: "config.json" });
		expect(sent.file).toEqual({ name: "config.json", type: "application/json", content: JSON.stringify(config) });
		await expect(rest(ctx, { path: resource, file: { name: "a.json", content: "{}" } })).rejects.toMatchObject({ code: "bad_argument" });
		expect(await rest(ctx, { path: `content/items/${ID}/resources/config/config.json` }))
			.toMatchObject({ raw: true, chars: 4, response: "<p>x" });
	});
});

/** portal_geoprocessing: list, describe, run a task as a job, poll it, read its results. */
import { describe, expect, it } from "vitest";
import { geoprocessing } from "../../src/tools/portal_gp/handler";
import { serverAuth } from "../../src/tools/shared/server";
import { fakeCtx, props, silence } from "../helpers";

const SERVER = "https://gis.example.com/server";
const REST = `${SERVER}/rest/services`;
const GP = "Utilities/PrintingTools/GPServer";
const portalProps = { ...props, portal: SERVER, isPortal: true, trustedHosts: ["gis.example.com"] };
const auth = serverAuth(undefined, undefined);

describe("portal_geoprocessing", () => {
	it("lists only GP services, and describes one with its tasks", async () => {
		silence();
		const { ctx } = fakeCtx({
			"/rest/services": () => ({ folders: [], services: [{ name: "Parcels", type: "MapServer" },
				{ name: "PrintingTools", type: "GPServer" }] }),
			[`/rest/services/${GP}`]: () => ({ serviceDescription: "Printing", executionType: "esriExecutionTypeAsynchronous",
				tasks: ["Export Web Map", "Get Layout Templates Info"] }),
		}, portalProps);
		const list: any = await geoprocessing(ctx, { action: "services", server: SERVER }, auth);
		expect(list.services).toEqual([{ name: "PrintingTools", folder: null, url: `${REST}/PrintingTools/GPServer` }]);
		const described: any = await geoprocessing(ctx, { action: "describe", server: SERVER, service: GP }, auth);
		expect(described).toMatchObject({ execution_type: "esriExecutionTypeAsynchronous", count: 2 });
		expect(described.tasks[0]).toMatchObject({ name: "Export Web Map" });
	});

	it("reads a task's parameters", async () => {
		silence();
		const { ctx } = fakeCtx({
			[`/rest/services/${GP}/${encodeURIComponent("Export Web Map")}`]: () => ({ displayName: "Export Web Map",
				parameters: [{ name: "Web_Map_as_JSON", dataType: "GPString", direction: "esriGPParameterDirectionInput",
					parameterType: "esriGPParameterTypeRequired" }] }),
		}, portalProps);
		const out: any = await geoprocessing(ctx, { action: "task", server: SERVER, service: GP, task: "Export Web Map" }, auth);
		expect(out.parameters).toEqual([{ name: "Web_Map_as_JSON", display_name: null, direction: "esriGPParameterDirectionInput",
			data_type: "GPString", required: true }]);
	});

	it("confirms before submitting, sends nothing while pending, then reports the job id", async () => {
		silence();
		const { ctx, calls } = fakeCtx({
			[`/rest/services/${GP}/Export/submitJob`]: () => ({ jobId: "j123abc", jobStatus: "esriJobSubmitted" }),
		}, portalProps);
		const refused: any = await geoprocessing(ctx, { action: "submit", server: SERVER, service: GP, task: "Export",
			params: { Web_Map_as_JSON: "{}" } }, auth).catch((e) => e);
		expect(refused.code).toBe("confirm_required");
		expect(refused.preview).toMatchObject({ service: GP, task: "Export", params: { Web_Map_as_JSON: "{}" } });
		expect(calls).toHaveLength(0); // nothing ran on the server
		const done: any = await geoprocessing(ctx, { action: "submit", server: SERVER, service: GP, task: "Export",
			params: { Web_Map_as_JSON: "{}" }, confirm: true }, auth);
		expect(done).toMatchObject({ job_id: "j123abc", status: "esriJobSubmitted" });
		expect(calls.at(-1)!.via).toBe("request"); // a POST
	});

	it("polls a job and reads each result", async () => {
		silence();
		const { ctx } = fakeCtx({
			[`/rest/services/${GP}/jobs/j123abc`]: () => ({ jobStatus: "esriJobSucceeded",
				messages: [{ type: "esriJobMessageTypeInformative", description: "Done" }],
				results: { Output_File: { paramUrl: "results/Output_File" }, Count: { paramUrl: "results/Count" } } }),
			[`/rest/services/${GP}/jobs/j123abc/results/Output_File`]: () => ({ paramUrl: "results/Output_File" }),
			[`/rest/services/${GP}/jobs/j123abc/results/Count`]: () => ({ paramUrl: "results/Count", value: 12 }),
		}, portalProps);
		const status: any = await geoprocessing(ctx, { action: "status", server: SERVER, service: GP, job_id: "j123abc" }, auth);
		expect(status).toMatchObject({ status: "esriJobSucceeded", results: ["Output_File", "Count"] });
		expect(status.messages).toEqual(["esriJobMessageTypeInformative Done"]);
		const result: any = await geoprocessing(ctx, { action: "result", server: SERVER, service: GP, job_id: "j123abc" }, auth);
		expect(result.results).toEqual({ Output_File: { url: `${REST}/${GP}/jobs/j123abc/results/Output_File` }, Count: 12 });
	});

	it("refuses a non-GP service, a bad task, and a bad job id before any request", async () => {
		silence();
		const { ctx, calls } = fakeCtx({}, portalProps);
		await expect(geoprocessing(ctx, { action: "describe", server: SERVER, service: "Parcels/MapServer" }, auth))
			.rejects.toMatchObject({ code: "bad_argument" });
		await expect(geoprocessing(ctx, { action: "task", server: SERVER, service: GP, task: "../x" }, auth))
			.rejects.toThrow(/task is a task name/);
		await expect(geoprocessing(ctx, { action: "status", server: SERVER, service: GP, job_id: "a b" }, auth))
			.rejects.toThrow(/job_id is the id/);
		expect(calls).toHaveLength(0);
	});

	it("keeps the host rule: a server that is not the portal's is refused", async () => {
		silence();
		const { ctx, calls } = fakeCtx({}, portalProps);
		await expect(geoprocessing(ctx, { action: "services", server: "https://elsewhere.example.com/arcgis" }, auth))
			.rejects.toMatchObject({ code: "host_not_allowed" });
		expect(calls).toHaveLength(0);
	});
});

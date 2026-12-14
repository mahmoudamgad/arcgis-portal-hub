import { afterEach, describe, expect, it, vi } from "vitest";
import { publish, readCapped, serviceName } from "../../src/tools/portal_publish/handler";
import { Budget } from "../../src/tools/shared/context";
import { tool } from "../../src/tools/portal_publish/index";
import { fakeCtx, ID, ID2, props, silence, SVC, USER } from "../helpers";

const routes = (statuses: string[]) => ({
	[`${USER}/addItem`]: () => ({ id: ID, success: true }),
	"/content/features/analyze": () => ({ publishParameters: { name: "x", locationType: "none" } }),
	"/portals/ORG/isServiceNameAvailable": () => ({ available: true }),
	[`${USER}/publish`]: () => ({ services: [{ serviceItemId: ID2, jobId: "j1", serviceurl: SVC }] }),
	[`${USER}/items/${ID2}/status`]: () => ({ status: statuses.shift() ?? "completed" }),
	[`/content/items/${ID2}`]: () => ({ id: ID2, title: "Cities", type: "Feature Service", owner: "jdoe_gis", url: SVC }),
	"/FeatureServer": () => ({ layers: [{ id: 0, name: "cities" }] }),
	[`${USER}/items/${ID}/delete`]: () => ({ success: true }),
});

describe("portal_publish", () => {
	it("uploads the CSV as a file, publishes by coordinates and waits for the job", async () => {
		silence();
		const { ctx, calls } = fakeCtx(routes(["processing", "completed"]));
		const out: any = await publish(ctx, { title: "mcp test cities!", csv_text: "NAME,LAT,LON\nA,30,31\nB,29,30",
			latitude_field: "LAT", longitude_field: "LON" });
		const upload = calls.find((c) => c.via === "upload")!;
		expect(upload.params).toMatchObject({ type: "CSV", title: "mcp test cities!" });
		expect(upload.file).toMatchObject({ name: "mcp_test_cities.csv", type: "text/csv" });
		expect(calls.find((c) => c.url.endsWith("/publish"))!.params).toMatchObject({ itemid: ID, filetype: "csv",
			publishParameters: { name: "mcp_test_cities", locationType: "coordinates", latitudeFieldName: "LAT",
				longitudeFieldName: "LON" } });
		expect(calls.filter((c) => c.url.endsWith("/status"))).toHaveLength(2);
		expect(out).toMatchObject({ source_item_id: ID, status: "completed", layers: [{ url: `${SVC}/0` }] });
	});

	it("stops polling when the call's requests run low, and answers 'still processing'", async () => {
		silence();
		const { ctx, calls } = fakeCtx(routes(Array(30).fill("processing")));
		ctx.budget = new Budget(20);
		const request = ctx.request;
		const upload = ctx.upload!;
		ctx.request = async (url, params) => (ctx.budget!.take(), request(url, params));
		ctx.upload = async (url, params, file) => (ctx.budget!.take(), upload(url, params, file));
		const out: any = await publish(ctx, { title: "t", csv_text: "NAME,LAT,LON\nA,30,31", latitude_field: "LAT", longitude_field: "LON" });
		expect(out.status).toMatch(/^still processing/);
		expect(calls.length).toBeLessThanOrEqual(17);
	});

	it("asks before geocoding addresses - and before uploading anything", async () => {
		const { ctx, calls } = fakeCtx(routes([]));
		await expect(publish(ctx, { title: "t", csv_text: "ADDR\n1 Main St\n2 Main St", address_fields: { Address: "ADDR" } }))
			.rejects.toMatchObject({ code: "confirm_required", preview: { estimated_credits: 0.08 } });
		expect(calls).toHaveLength(0);
	});

	it("removes its upload when analyze finds addresses and there is no confirm", async () => {
		const withAddresses = { ...routes([]), "/content/features/analyze": () => ({ publishParameters: { locationType: "address" } }) };
		const { ctx, urls } = fakeCtx(withAddresses);
		await expect(publish(ctx, { title: "t", csv_text: "ADDR\n1 Main St" })).rejects.toMatchObject({ code: "confirm_required" });
		expect(urls().at(-1)).toMatch(new RegExp(`/items/${ID}/delete$`));
		expect(urls().some((u) => u.endsWith("/publish"))).toBe(false);
	});

	it("wait=false starts the job and returns it without polling", async () => {
		silence();
		const { ctx, calls } = fakeCtx(routes(["processing", "completed"]));
		const out: any = await publish(ctx, { title: "t", csv_text: "NAME,LAT,LON\nA,30,31", latitude_field: "LAT", longitude_field: "LON",
			wait: false });
		expect(calls.filter((c) => c.url.endsWith("/status"))).toHaveLength(0);
		expect(out.status).toMatch(/^still processing \(check it with portal_item action=job_status/);
		expect(out.job).toEqual({ item_id: ID2, job_id: expect.any(String), job_type: "publish" });
		expect(out.layers).toEqual([]);
	});

	it("validates the source before any request", async () => {
		const { ctx, calls } = fakeCtx({});
		await expect(publish(ctx, { title: "t" })).rejects.toMatchObject({ code: "bad_argument" });
		await expect(publish(ctx, { title: "t", csv_text: "a", geojson_text: "{}" })).rejects.toMatchObject({ code: "bad_argument" });
		await expect(publish(ctx, { title: "t", url: "http://example.com/a.csv" })).rejects.toThrow(/https/);
		expect(calls).toHaveLength(0);
		expect(serviceName("  Cairo / Schools (2026) ")).toBe("Cairo_Schools_2026");
	});

	describe("url downloads", () => {
		afterEach(() => vi.unstubAllGlobals());

		/** A body of `chunks` pieces of `size` bytes each; counts how many were pulled. */
		const stream = (chunks: number, size: number) => {
			let pulled = 0;
			const body = new ReadableStream<Uint8Array>({
				pull(c) {
					if (pulled++ < chunks) c.enqueue(new Uint8Array(size).fill(65));
					else c.close();
				},
			});
			return { body, pulled: () => pulled };
		};

		it("refuses by Content-Length before reading anything", async () => {
			const s = stream(5, 10);
			const res = new Response(s.body, { headers: { "Content-Length": "999" } });
			await expect(readCapped(res, "example.com", 100)).rejects.toMatchObject({ code: "too_large" });
			expect(s.pulled()).toBe(0);
		});

		it("stops reading once a stream passes the limit", async () => {
			const s = stream(1000, 10);
			await expect(readCapped(new Response(s.body), "example.com", 100)).rejects.toMatchObject({ code: "too_large" });
			expect(s.pulled()).toBeLessThan(20);
			expect(await readCapped(new Response(stream(3, 10).body), "example.com", 100)).toBe("A".repeat(30));
		});

		it("publish refuses a huge url without creating anything", async () => {
			vi.stubGlobal("fetch", async () => new Response("x", { headers: { "Content-Length": String(100_000_000) } }));
			const { ctx, calls } = fakeCtx({});
			await expect(publish(ctx, { title: "t", url: "https://example.com/big.csv" })).rejects.toMatchObject({ code: "too_large" });
			expect(calls).toHaveLength(0);
		});
	});
});

describe("portal_publish: set_capabilities", () => {
	const LAYER = `${SVC}/0`;
	it("passes confirm through: with confirm=true it reaches updateDefinition", async () => {
		const { ctx, calls } = fakeCtx({
			[`/admin/services/pts/FeatureServer/updateDefinition`]: () => ({ success: true }),
			[`${SVC}/0`]: () => ({ capabilities: "Query,Create,Update,Delete", name: "pts" }),
		}, { ...props, trustedHosts: ["services1.arcgis.com"] } as any);
		const out: any = await tool.handle(ctx, { action: "set_capabilities", layer_url: LAYER,
			capabilities: "Query,Create,Update,Delete", confirm: true });
		expect(out.capabilities_after).toBe("Query,Create,Update,Delete");
		expect(calls.some((c) => c.url.includes("/admin/services/pts/FeatureServer/updateDefinition"))).toBe(true);
	});
	it("still previews without confirm", async () => {
		const { ctx, calls } = fakeCtx({
			[`${SVC}/0`]: () => ({ capabilities: "Query", name: "pts" }),
		}, { ...props, trustedHosts: ["services1.arcgis.com"] } as any);
		await expect(tool.handle(ctx, { action: "set_capabilities", layer_url: LAYER, capabilities: "Query,Create" }))
			.rejects.toMatchObject({ code: "confirm_required" });
		expect(calls.some((c) => c.url.includes("/updateDefinition"))).toBe(false);
	});
});

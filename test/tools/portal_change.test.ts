/**
 * portal_change: the write side of the impact report. It must not change a field without a preview the user approved,
 * without a backup written first, or while the impact report says a map would break - and undo must put the field back
 * from that backup, not from memory.
 */
import { describe, expect, it, vi } from "vitest";
import { assertExposed } from "../../src/tools/policy";
import { change } from "../../src/tools/portal_change/handler";
import { tool as portalChange } from "../../src/tools/portal_change";
import { fakeCtx, ID, props, silence, SVC } from "../helpers";

const MAP = "1".repeat(32);
const LAYER = `${SVC}/0`;
const FIELDS = [
	{ name: "OBJECTID", alias: "Object ID", type: "esriFieldTypeOID", visible: true, editable: false },
	{ name: "PARCEL_ID", alias: "PARCEL_ID", type: "esriFieldTypeString", visible: true, editable: true },
];

/** A portal whose layer has one field that a web map's popup reads, and one that nothing reads. */
function portal(overrides: Record<string, any> = {}) {
	return fakeCtx({
		"/search": () => ({ results: [{ id: ID, title: "Parcels", type: "Feature Service", owner: "jdoe_gis", url: SVC }] }),
		[`${LAYER}?f=json`]: () => ({ fields: FIELDS, objectIdField: "OBJECTID" }),
		[`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [
			{ id: MAP, title: "Parcels map", type: "Web Map", owner: "jdoe_gis" },
		] }),
		[`/content/items/${ID}/data`]: () => ({ layers: [] }),
		[`/content/items/${MAP}/data`]: () => ({ operationalLayers: [{ url: SVC }],
			popupInfo: { fieldInfos: [{ fieldName: "PARCEL_ID" }] } }),
		[`/content/users/jdoe_gis/items/${ID}/addResources`]: () => ({ success: true, item: { id: ID } }),
		[`/rest/admin/services/pts/FeatureServer/0/updateDefinition`]: () => ({ success: true }),
		[`/rest/admin/services/pts/FeatureServer/0/deleteFromDefinition`]: () => ({ success: true }),
		[`/rest/admin/services/pts/FeatureServer/0/addToDefinition`]: () => ({ success: true }),
		[`/content/items/${ID}/resources`]: () => ({ resources: [{ resource: "change-2026-01-01T00-00-00-000Z.json" }] }),
		[`/content/items/${ID}/resources/backup-layer-0-2026-01-01T00-00-00-000Z.json`]: () => JSON.stringify({
			layer_url: LAYER, field: "PARCEL_ID", before: FIELDS[1], deleted: false }),
		[`/content/items/${ID}/resources/change-2026-01-01T00-00-00-000Z.json`]: () => JSON.stringify({
			tool: "portal_change", action: "update_field", field: "PARCEL_ID" }),
		...overrides,
	});
}

const callsTo = (calls: { url: string; params: Record<string, unknown>; file?: unknown }[], suffix: string) =>
	calls.filter((c) => c.url.endsWith(suffix));
/** The text a resource write carried, whether the fake context took it as a form field or as a multipart file. */
const bodyOf = (call: { params: Record<string, unknown>; file?: unknown }) =>
	String(call.params.text ?? (call.file as { content?: unknown } | undefined)?.content ?? "");

describe("portal_change", () => {
	it("previews what would change and what would break, and writes nothing", async () => {
		silence();
		const { ctx, calls } = portal();
		const preview: any = await change(ctx, { layer_url: LAYER, field: "PARCEL_ID", change: { alias: "Parcel number" } });
		expect(preview).toMatchObject({ field: "PARCEL_ID", before: { alias: "PARCEL_ID" }, after: { alias: "Parcel number" } });
		// the map's popup reads the field: an alias change dents it, it does not break it
		expect(preview.impact.counts).toMatchObject({ will_break: 0, will_degrade: 1 });
		expect(preview.impact.references[0]).toMatchObject({ item_id: MAP, path: "popupInfo.fieldInfos[0].fieldName" });
		expect(callsTo(calls, "/addResources")).toHaveLength(0);
		expect(callsTo(calls, "/updateDefinition")).toHaveLength(0);
	});

	it("will not apply without the user's confirmation, and will not apply while a map would break", async () => {
		silence();
		const { ctx, calls } = portal();
		await expect(change(ctx, { action: "apply", layer_url: LAYER, field: "PARCEL_ID", change: { alias: "x" } }))
			.rejects.toMatchObject({ code: "confirm_required" });
		// confirmed, but the impact report says the map breaks: still no write, and the refusal names the item
		const blocked: any = await change(ctx, { action: "apply", layer_url: LAYER, field: "PARCEL_ID", change: { delete: true },
			confirm: true }).catch((e) => e);
		expect(blocked.code).toBe("impact_blocks"); // deleting the field breaks the popup that reads it
		expect(blocked.message).toContain("Parcels map");
		expect(callsTo(calls, "/addResources")).toHaveLength(0);
		expect(callsTo(calls, "/updateDefinition")).toHaveLength(0);
	});

	it("applies with force: backup first, then the change, then the record - and answers with the undo call", async () => {
		silence();
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const { ctx, calls } = portal();
		const result: any = await change(ctx, { action: "apply", layer_url: LAYER, field: "PARCEL_ID",
			change: { alias: "Parcel number", visible: true }, confirm: true, force: true });
		expect(result).toMatchObject({ applied: true, field: "PARCEL_ID", after: { alias: "Parcel number", visible: true } });
		expect(result.backup).toMatch(/^backup-layer-0-.*\.json$/);
		expect(result.undo).toContain("action=undo");
		// the order is the guarantee: a backup on disk before the definition is touched
		const order = calls.map((c) => c.url);
		const backupAt = order.findIndex((u) => u.endsWith("/addResources"));
		const changeAt = order.findIndex((u) => u.endsWith("/updateDefinition"));
		expect(backupAt).toBeGreaterThanOrEqual(0);
		expect(changeAt).toBeGreaterThan(backupAt);
		// and the audit line records it, with the backup name and no field values
		const line = log.mock.calls.map((c) => JSON.parse(String(c[0]))).find((l) => l.audit);
		expect(line.audit).toMatchObject({ tool: "portal_change", action: "update_field", ok: true });
		expect(line.audit.details.backup).toBe(result.backup);
		expect(JSON.stringify(line)).not.toContain("Parcel number");
		// the audit line is what an auditor reads: it names the actor and carries the time
		expect(line.audit.user).toBe("jdoe_gis");
		expect(Number.isNaN(Date.parse(line.audit.time))).toBe(false);
		// and so does the change record kept next to the backup, which outlives the log
		const record = callsTo(calls, "/addResources").map(bodyOf).find((t) => t.includes("update_field"));
		const saved = JSON.parse(record!);
		expect(saved).toMatchObject({ tool: "portal_change", action: "update_field", user: "jdoe_gis" });
		expect(Number.isNaN(Date.parse(saved.at))).toBe(false);
	});

	it("says plainly that a delete takes the values with it - in the description, the schema, the preview and the hint", async () => {
		silence();
		// the defect was the promise, not the delete: every place a caller reads must agree that the column comes back empty
		expect(portalChange.description).toContain("undo only re-creates the field, empty");
		const changeSchema: any = (portalChange.schema.shape as any).change.unwrap();
		expect(changeSchema.shape.delete.description).toContain("the values are gone");
		const { ctx, calls } = portal();
		const preview: any = await change(ctx, { layer_url: LAYER, field: "PARCEL_ID", change: { delete: true }, force: true });
		expect(preview).toMatchObject({ deleted: true, values_lost: true });
		// apply without confirm answers with the preview, and its hint says what cannot be recovered
		const refused: any = await change(ctx, { action: "apply", layer_url: LAYER, field: "PARCEL_ID", change: { delete: true },
			force: true }).catch((e) => e);
		expect(refused.code).toBe("confirm_required");
		expect(refused.preview.values_lost).toBe(true);
		expect(refused.hint).toContain("cannot be recovered");
		expect(callsTo(calls, "/deleteFromDefinition")).toHaveLength(0);
	});

	it("undoing a delete re-creates the field empty, and says the values are not in the backup", async () => {
		silence();
		const deleted = portal({ [`/content/items/${ID}/resources/backup-layer-0-2026-01-01T00-00-00-000Z.json`]:
			() => JSON.stringify({ layer_url: LAYER, field: "PARCEL_ID", before: FIELDS[1], deleted: true,
				values_backed_up: false }) });
		const refused: any = await change(deleted.ctx, { action: "undo", layer_url: LAYER, field: "PARCEL_ID",
			backup: "backup-layer-0-2026-01-01T00-00-00-000Z.json" }).catch((e) => e);
		expect(refused.code).toBe("confirm_required");
		expect(refused.preview.values_lost).toBe(true);
		expect(refused.hint).toContain("not in the backup");
		const back: any = await change(deleted.ctx, { action: "undo", layer_url: LAYER, field: "PARCEL_ID", confirm: true,
			backup: "backup-layer-0-2026-01-01T00-00-00-000Z.json" });
		expect(back).toMatchObject({ undone: true, values_restored: false });
	});

	it("undo restores the saved definition, and re-adds a field that was deleted", async () => {
		silence();
		const { ctx, calls } = portal();
		const restored: any = await change(ctx, { action: "undo", layer_url: LAYER, field: "PARCEL_ID", confirm: true,
			backup: "backup-layer-0-2026-01-01T00-00-00-000Z.json" });
		expect(restored).toMatchObject({ undone: true, field: "PARCEL_ID", restored: { alias: "PARCEL_ID" } });
		expect(callsTo(calls, "/updateDefinition")[0].params).toMatchObject({ updateDefinition: { fields: [FIELDS[1]] } });
		// a deleted field comes back through addToDefinition, not updateDefinition
		const deleted = portal({ [`/content/items/${ID}/resources/backup-layer-0-2026-01-01T00-00-00-000Z.json`]:
			() => JSON.stringify({ layer_url: LAYER, field: "PARCEL_ID", before: FIELDS[1], deleted: true }) });
		const back = await change(deleted.ctx, { action: "undo", layer_url: LAYER, field: "PARCEL_ID", confirm: true,
			backup: "backup-layer-0-2026-01-01T00-00-00-000Z.json" });
		expect(back).toMatchObject({ undone: true });
		expect(callsTo(deleted.calls, "/addToDefinition")[0].params).toMatchObject({ addToDefinition: { fields: [FIELDS[1]] } });
	});

	it("undo needs a backup that holds this field, and says so", async () => {
		silence();
		const { ctx } = portal();
		await expect(change(ctx, { action: "undo", layer_url: LAYER, field: "AREA", confirm: true,
			backup: "backup-layer-0-2026-01-01T00-00-00-000Z.json" })).rejects.toMatchObject({ code: "bad_argument" });
		await expect(change(ctx, { action: "undo", layer_url: LAYER, field: "PARCEL_ID", confirm: true }))
			.rejects.toMatchObject({ code: "bad_argument" });
	});

	it("refuses to change a field with no item to hold the backup: no backup, no write", async () => {
		silence();
		const { ctx, calls } = portal({ "/search": () => ({ results: [] }) });
		await expect(change(ctx, { action: "apply", layer_url: LAYER, field: "PARCEL_ID", change: { alias: "x" },
			confirm: true, force: true })).rejects.toMatchObject({ code: "no_backup" });
		expect(callsTo(calls, "/updateDefinition")).toHaveLength(0);
	});

	it("refuses a field the layer does not have, and a call that changes nothing", async () => {
		silence();
		const { ctx } = portal();
		await expect(change(ctx, { layer_url: LAYER, field: "NOPE" })).rejects.toMatchObject({ code: "field_not_found" });
		await expect(change(ctx, { layer_url: LAYER, field: "PARCEL_ID", change: { alias: "PARCEL_ID" } }))
			.rejects.toMatchObject({ code: "bad_argument" });
	});

	it("lists the changes recorded on the service item", async () => {
		silence();
		const { ctx } = portal();
		const list: any = await change(ctx, { action: "list", layer_url: LAYER, field: "PARCEL_ID" });
		expect(list.count).toBe(1);
		expect(list.changes[0]).toMatchObject({ record: "change-2026-01-01T00-00-00-000Z.json", action: "update_field" });
	});

	it("in a read-only deployment, preview and list run and apply does not", () => {
		const readOnly = { readOnly: true, allow: null };
		expect(() => assertExposed(portalChange, readOnly, {})).not.toThrow(); // default action is preview
		expect(() => assertExposed(portalChange, readOnly, { action: "list" })).not.toThrow();
		const refused: any = (() => { try { assertExposed(portalChange, readOnly, { action: "apply" }); } catch (e) { return e; } })();
		expect(refused.code).toBe("read_only");
		expect(() => assertExposed(portalChange, readOnly, { action: "undo" })).toThrow();
		// and the props it would act as are the signed-in user's, not a shared account
		expect(props.username).toBe("jdoe_gis");
	});
});

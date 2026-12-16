/**
 * portal_change: the write side of portal_impact. It changes one field of a hosted layer, and it refuses to do it
 * silently: the impact report runs first, anything that would break another item stops the call unless the caller says
 * force, the current definition is saved as an item resource before the change, and the change is recorded next to the
 * backup. Undo is a real action here, not a procedure in a document: it reads the backup and restores the field. A delete
 * is the one change the backup cannot fully undo - ArcGIS drops the column's values with the column, and this tool does
 * not copy them out - so the preview, the schema and the docs all say that plainly instead of promising a way back.
 */
import { adminUrl, ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { addResource } from "../shared/items";
import { base, requireAllowed } from "../shared/lookup";
import { audit, requireConfirm } from "../shared/safety";
import { type ImpactReport, impact, parseLayerUrl, serviceItem } from "../portal_impact/handler";

export type FieldChange = { alias?: string; visible?: boolean; editable?: boolean; delete?: boolean };

export type ChangeArgs = {
	action?: "preview" | "apply" | "undo" | "list";
	layer_url: string;
	field: string;
	change?: FieldChange;
	/** apply: go ahead even though other items would break. */
	force?: boolean;
	/** undo: the backup resource name the apply answered with. */
	backup?: string;
	confirm?: boolean;
};

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** The layer's own definition: fields, their types and their editing rules. */
async function definition(ctx: Ctx, layerUrl: string): Promise<{ url: string; fields: any[]; objectIdField: string | null }> {
	await requireAllowed(ctx, layerUrl);
	const info = await ctx.request(`${layerUrl}?f=json`);
	if (!Array.isArray(info?.fields)) {
		throw new ArcGISError(`${layerUrl} answered without a field list: is it a layer URL (…/FeatureServer/0)?`, "bad_layer");
	}
	return { url: layerUrl, fields: info.fields, objectIdField: info.objectIdField ?? null };
}

/** The field as it is now, or a clear refusal: changing a field that does not exist is a typo, not a change. */
export function fieldOf(fields: any[], name: string): any {
	const field = fields.find((f) => String(f.name).toLowerCase() === name.trim().toLowerCase());
	if (!field) {
		throw new ArcGISError(`The layer has no field "${name}". Fields: ${fields.map((f) => f.name).join(", ")}.`,
			"field_not_found");
	}
	return field;
}

/** What the field becomes: only the keys the caller named, everything else left exactly as it is. */
export function changedField(before: any, change: FieldChange): any {
	const after = { ...before };
	if (change.alias !== undefined) after.alias = change.alias;
	if (change.visible !== undefined) after.visible = change.visible;
	if (change.editable !== undefined) after.editable = change.editable;
	return after;
}

/** The item that holds the backup and the change record; without one there is no undo, so there is no write. */
async function backupHost(ctx: Ctx, layerUrl: string): Promise<any> {
	const { service } = parseLayerUrl(layerUrl);
	const owner = await serviceItem(ctx, service);
	if (!owner?.id) {
		throw new ArcGISError(`No portal item owns ${service}, so there is nowhere to keep the backup that makes this change `
			+ "undoable. Point the change at a hosted layer that has an item, or change it in its own admin tools.",
			"no_backup");
	}
	return owner;
}

/** A call that would change nothing is a mistake worth naming, not a write to perform. */
function assertSomethingToChange(before: any, after: any, deleting: boolean): void {
	if (!deleting && JSON.stringify(after) === JSON.stringify(before)) {
		throw new ArcGISError("Nothing to change: give change.alias, change.visible, change.editable or change.delete=true.",
			"bad_argument");
	}
}

/**
 * The impact report, and the refusal when it says something would break: safe by default, force to override. Deleting a
 * field is held to a stricter line than changing it - a popup that reads the field stops working once the field is gone,
 * while the same popup only loses a label when the alias changes - so a delete is blocked by a degrade as well.
 */
async function gate(ctx: Ctx, layerUrl: string, field: string, force: boolean | undefined,
	deleting: boolean): Promise<ImpactReport> {
	const report = await impact(ctx, { layer_url: layerUrl, field });
	const blocking = report.references.filter((r) => r.severity === "will_break"
		|| (deleting && r.severity === "will_degrade"));
	if (blocking.length && !force) {
		const names = blocking.slice(0, 5).map((r) => `${r.title ?? r.item_id} (${r.path})`).join("; ");
		throw new ArcGISError(`${blocking.length} item(s) would break if "${field}" ${deleting ? "is deleted" : "changes"}: `
			+ `${names}. Nothing was changed. Read the impact report (portal_impact), then repeat with force=true if that `
			+ "is what you want.", "impact_blocks");
	}
	return report;
}

async function applyChange(ctx: Ctx, args: ChangeArgs) {
	const host = await backupHost(ctx, args.layer_url);
	const before = await definition(ctx, args.layer_url);
	const field = fieldOf(before.fields, args.field);
	const deleting = args.change?.delete === true;
	const after = changedField(field, args.change ?? {});
	assertSomethingToChange(field, after, deleting);
	const report = await gate(ctx, args.layer_url, args.field, args.force, deleting);
	// the preview is the whole decision: what changes, what breaks, and where the undo lives
	requireConfirm(args.confirm, `${deleting ? "Delete" : "Change"} field "${field.name}" on ${args.layer_url}`, {
		layer_url: args.layer_url, field: field.name, before: field, after: deleting ? null : after,
		...(deleting ? { values_lost: true } : {}),
		impact: { counts: report.counts, summary: report.summary,
			will_break: report.references.filter((r) => r.severity === "will_break").slice(0, 10) },
		backup_item: host.id,
	}, deleting
		? "The field definition is saved on the service item first. The delete then removes the field and every value in it: "
			+ "portal_change action=undo re-creates the field empty, and the values cannot be recovered."
		: "The current definition is saved on the service item first, and portal_change action=undo restores it.");

	// the backup is written BEFORE the change: if it cannot be written, the change does not happen
	const backupName = `backup-layer-${before.url.split("/").pop() ?? "0"}-${stamp()}.json`;
	await addResource(ctx, host.id, backupName, JSON.stringify({ layer_url: args.layer_url, field: field.name,
		before: field, deleted: deleting, values_backed_up: !deleting, at: new Date().toISOString() }), "private");
	try {
		if (deleting) {
			await ctx.request(`${adminUrl(args.layer_url)}/deleteFromDefinition`,
				{ deleteFromDefinition: { fields: [{ name: field.name }] } });
		} else {
			await ctx.request(`${adminUrl(args.layer_url)}/updateDefinition`, { updateDefinition: { fields: [after] } });
		}
	} catch (error) {
		// the change failed: the backup is still there, and the answer says so rather than pretending nothing happened
		const reason = error instanceof Error ? error.message : String(error);
		throw new ArcGISError(`The change failed and nothing was altered: ${reason}. The backup is ${backupName} on item `
			+ `${host.id}, in case the layer was touched before the failure.`, "change_failed");
	}
	const recordName = `change-${stamp()}.json`;
	await addResource(ctx, host.id, recordName, JSON.stringify({ tool: "portal_change", action: deleting ? "delete_field" : "update_field",
		layer_url: args.layer_url, field: field.name, before: field, after: deleting ? null : after, backup: backupName,
		impact: report.counts, forced: Boolean(args.force), at: new Date().toISOString(), user: ctx.props.username }), "private");
	audit(ctx.props, { tool: "portal_change", action: deleting ? "delete_field" : "update_field", target: `${args.layer_url}#${field.name}`,
		ok: true, details: { backup: backupName, record: recordName, forced: Boolean(args.force) } });
	return { layer_url: args.layer_url, field: field.name, applied: true, deleted: deleting, before: field,
		after: deleting ? null : after, backup: backupName, change_record: recordName, impact: report.counts,
		...(deleting ? { values_lost: true } : {}),
		undo: `portal_change action=undo layer_url=${args.layer_url} field=${field.name} backup=${backupName}` };
}

async function undo(ctx: Ctx, args: ChangeArgs) {
	if (!args.backup) throw new ArcGISError("undo needs backup: the name the apply answered with (backup-layer-*.json).", "bad_argument");
	const host = await backupHost(ctx, args.layer_url);
	const stored = await ctx.request(`${base(ctx)}/content/items/${host.id}/resources/${encodeURIComponent(args.backup)}`);
	const saved = typeof stored === "string" ? JSON.parse(stored) : stored;
	if (!saved?.before || String(saved.field ?? "").toLowerCase() !== args.field.trim().toLowerCase()) {
		throw new ArcGISError(`${args.backup} does not hold a saved definition of "${args.field}".`, "bad_argument");
	}
	requireConfirm(args.confirm, `Restore field "${saved.field}" on ${args.layer_url} from ${args.backup}`,
		{ layer_url: args.layer_url, field: saved.field, restore_to: saved.before, backup: args.backup,
			...(saved.deleted ? { values_lost: true } : {}) },
		saved.deleted
			? "The field is re-created from the saved definition, empty: the values it held were removed by the delete and are "
				+ "not in the backup, so they cannot be restored."
			: "The layer's definition is replaced with the one saved before the change.");
	try {
		if (saved.deleted) {
			await ctx.request(`${adminUrl(args.layer_url)}/addToDefinition`, { addToDefinition: { fields: [saved.before] } });
		} else {
			await ctx.request(`${adminUrl(args.layer_url)}/updateDefinition`, { updateDefinition: { fields: [saved.before] } });
		}
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new ArcGISError(`The undo failed: ${reason}. The backup ${args.backup} is unchanged, so it can be retried.`, "undo_failed");
	}
	const recordName = `change-${stamp()}.json`;
	await addResource(ctx, host.id, recordName, JSON.stringify({ tool: "portal_change", action: "undo", layer_url: args.layer_url,
		field: saved.field, restored: saved.before, backup: args.backup, at: new Date().toISOString(), user: ctx.props.username }), "private");
	audit(ctx.props, { tool: "portal_change", action: "undo", target: `${args.layer_url}#${saved.field}`, ok: true,
		details: { backup: args.backup, record: recordName } });
	return { layer_url: args.layer_url, field: saved.field, undone: true, restored: saved.before, change_record: recordName,
		...(saved.deleted ? { values_lost: true, values_restored: false } : {}) };
}

/** The changes recorded on the service item, newest first: what was changed, by whom, and which backup undoes it. */
async function listChanges(ctx: Ctx, args: ChangeArgs) {
	const host = await backupHost(ctx, args.layer_url);
	const res = await ctx.request(`${base(ctx)}/content/items/${host.id}/resources`, { f: "json" });
	const names: string[] = (res?.resources ?? []).map((r: any) => String(r.resource)).filter((n: string) => n.startsWith("change-"));
	names.sort().reverse();
	const out: any[] = [];
	for (const name of names.slice(0, 20)) {
		const stored = await ctx.request(`${base(ctx)}/content/items/${host.id}/resources/${encodeURIComponent(name)}`).catch(() => null);
		const record = typeof stored === "string" ? (() => { try { return JSON.parse(stored); } catch { return null; } })() : stored;
		if (record) out.push({ record: name, ...record });
	}
	return { item_id: host.id, layer_url: args.layer_url, count: out.length, changes: out };
}

export async function change(ctx: Ctx, args: ChangeArgs) {
	const action = args.action ?? "preview";
	if (action === "list") return listChanges(ctx, args);
	if (action === "undo") return undo(ctx, args);
	if (action === "apply") return applyChange(ctx, args);
	// preview: the same checks and the same report, but it stops at the preview instead of writing
	const before = await definition(ctx, args.layer_url);
	const field = fieldOf(before.fields, args.field);
	const deleting = args.change?.delete === true;
	const after = changedField(field, args.change ?? {});
	assertSomethingToChange(field, after, deleting);
	const report = await gate(ctx, args.layer_url, args.field, args.force, deleting);
	return { layer_url: args.layer_url, field: field.name, before: field, after: deleting ? null : after,
		deleted: deleting, ...(deleting ? { values_lost: true } : {}),
		impact: { counts: report.counts, summary: report.summary, references: report.references },
		next: `portal_change action=apply layer_url=${args.layer_url} field=${field.name} confirm=true` };
}

import { z } from "zod";
import { base } from "../shared/lookup";
import { DESTRUCTIVE, WRITES, confirm, defineTool } from "../shared/mcp";

export const tool = defineTool({
	name: "portal_roles",
	title: "Roles and privileges",
	description: "Custom roles and the privileges they carry: list | get (one role with its privileges) | privileges "
		+ "(the catalogue of privilege names to choose from) | create (name, description, privileges[]) | update "
		+ "(privileges[] replaces the set, name/description optional) | delete. Privilege names are the ArcGIS ones, "
		+ "e.g. 'portal:user:createItem', 'portal:user:shareToGroup', 'features:user:edit'. Changing roles needs an "
		+ "administrator; a custom role is how you give a builder exactly the share and publish rights they need.",
	schema: z.object({
		action: z.enum(["list", "get", "privileges", "create", "update", "delete"]).optional().describe("Default list"),
		role_id: z.string().optional().describe("For get/update/delete"),
		name: z.string().optional().describe("For create/update"),
		description: z.string().optional(),
		privileges: z.array(z.string()).optional().describe("For create/update: the full privilege list"),
		confirm,
	}),
	annotations: DESTRUCTIVE,
	handle: async (ctx, args) => {
		const action = args.action ?? "list";
		const root = `${base(ctx)}/portals/self`;
		if (action === "list") {
			const res = await ctx.request(`${root}/roles`);
			return { roles: (res?.roles ?? []).map((r: any) => ({ id: r.id, name: r.name, description: r.description ?? null,
				isDefault: r.isDefault ?? null })) };
		}
		if (action === "privileges") {
			const res = await ctx.request(`${root}/privileges`);
			return { privileges: (res?.privileges ?? []).map((p: any) => ({ name: p.name, category: p.category ?? null,
				displayName: p.displayName ?? null })) };
		}
		if (action === "create") {
			if (!args.name || !args.privileges?.length) throw new Error("name and privileges are required");
			const res = await ctx.request(`${root}/roles/add`, { name: args.name, description: args.description,
				privileges: JSON.stringify(args.privileges) });
			return { created: true, id: res?.id ?? null, name: args.name, privileges: args.privileges.length, result: res };
		}
		if (!args.role_id) throw new Error("role_id is required for get, update and delete");
		if (action === "get") {
			const [role, privileges] = await Promise.all([
				ctx.request(`${root}/roles/${args.role_id}`),
				ctx.request(`${root}/roles/${args.role_id}/privileges`),
			]);
			return { role: { id: args.role_id, name: role?.name ?? null, description: role?.description ?? null },
				privileges: privileges?.privileges ?? [] };
		}
		if (action === "update") {
			if (!args.privileges && args.name === undefined && args.description === undefined) {
				throw new Error("Pass privileges, name or description");
			}
			const changes: Record<string, unknown> = {};
			if (args.name !== undefined) changes.name = args.name;
			if (args.description !== undefined) changes.description = args.description;
			if (args.privileges) changes.privileges = JSON.stringify(args.privileges);
			const res = await ctx.request(`${root}/roles/${args.role_id}/update`, changes);
			return { role_id: args.role_id, updated: true, privileges: args.privileges?.length ?? null, result: res };
		}
		const res = await ctx.request(`${root}/roles/${args.role_id}/delete`);
		return { role_id: args.role_id, deleted: true, result: res };
	},
});

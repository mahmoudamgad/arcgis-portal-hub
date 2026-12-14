import { z } from "zod";
import { base } from "../shared/lookup";
import { DESTRUCTIVE, WRITES, confirm, defineTool } from "../shared/mcp";
import { audit, requireConfirm } from "../shared/safety";

const userCard = (u: any) => ({
	username: u?.username, fullName: u?.fullName ?? null, email: u?.email ?? null, role: u?.role ?? null,
	roleId: u?.roleId ?? null, userType: u?.userType ?? null, disabled: u?.disabled ?? null,
	level: u?.level ?? null, groups: Array.isArray(u?.groups) ? u.groups.length : undefined,
});

export const tool = defineTool({
	name: "portal_users",
	title: "Users: list, search, inspect, set role",
	description: "The organization's members: list (paged) | search (text, e.g. a name or an email) | get (one user: "
		+ "role, user type, level, groups) | update (role by name or id, full name, email, description, and "
		+ "disable=true/false) | roles (the roles a user can be given). Setting a role needs the administrator role or "
		+ "the organization:admin:updateUsers privilege; it is a write and is reported with the before/after role.",
	schema: z.object({
		action: z.enum(["list", "search", "get", "update", "roles"]).optional().describe("Default list"),
		query: z.string().optional().describe("For search: text or ArcGIS query, e.g. name:\"Sara\" or email:*@corp.com"),
		username: z.string().optional().describe("For get and update"),
		role: z.string().optional().describe("For update: role name ('org_user', 'org_publisher', 'org_admin') or a custom role id"),
		fullname: z.string().optional(),
		email: z.string().optional(),
		description: z.string().optional(),
		disabled: z.boolean().optional().describe("For update: disable or re-enable the account"),
		start: z.number().int().min(1).optional().describe("For list/search; default 1"),
		num: z.number().int().min(1).max(100).optional().describe("For list/search; default 25"),
		confirm,
	}),
	annotations: DESTRUCTIVE,
	// the actions that only read: a read-only deployment lists these and refuses the rest
	readActions: ["list", "search", "get", "roles"],
	defaultAction: "list",
	handle: async (ctx, args) => {
		const action = args.action ?? "list";
		if (action === "list" || action === "search") {
			const res = await ctx.request(`${base(ctx)}/portals/self/users`, {
				q: action === "search" ? args.query?.trim() || "*" : undefined,
				start: args.start ?? 1,
				num: args.num ?? 25,
			});
			return { total: res?.total ?? 0, start: res?.start ?? 1, users: (res?.users ?? []).map(userCard) };
		}
		if (action === "roles") {
			const res = await ctx.request(`${base(ctx)}/portals/self/roles`);
			return { roles: (res?.roles ?? []).map((r: any) => ({ id: r.id, name: r.name, description: r.description ?? null })) };
		}
		if (!args.username) throw new Error("username is required for get and update");
		if (action === "get") {
			const user = await ctx.request(`${base(ctx)}/community/users/${encodeURIComponent(args.username)}`);
			return { user: userCard(user), raw: user };
		}
		const before = await ctx.request(`${base(ctx)}/community/users/${encodeURIComponent(args.username)}`);
		const changes: Record<string, unknown> = {};
		if (args.role !== undefined) changes.role = args.role;
		if (args.fullname !== undefined) changes.fullname = args.fullname;
		if (args.email !== undefined) changes.email = args.email;
		if (args.description !== undefined) changes.description = args.description;
		if (args.disabled !== undefined) changes.disabled = String(args.disabled);
		if (!Object.keys(changes).length) throw new Error("Pass at least one of role, fullname, email, description, disabled");
		const preview = { username: args.username, changes,
			before: { role: before?.role ?? null, disabled: before?.disabled ?? null } };
		requireConfirm(args.confirm, `Change ${args.username}`, preview,
			"A user's role decides what they can do in the organization. The result reports the role read back after the change.");
		const res = await ctx.request(`${base(ctx)}/portals/self/users/${encodeURIComponent(args.username)}/update`, changes);
		// read back: the portal is the answer, not the arguments we sent
		const readBack = await ctx.request(`${base(ctx)}/community/users/${encodeURIComponent(args.username)}`).catch(() => null);
		audit(ctx.props, { tool: "portal_users", action: "update", target: args.username, ok: Boolean(res?.success ?? true),
			details: { changes } });
		return {
			username: args.username,
			before: { role: before?.role ?? null, disabled: before?.disabled ?? null },
			after: { role: readBack?.role ?? null, disabled: readBack?.disabled ?? null, fullname: readBack?.fullName ?? null,
				email: readBack?.email ?? null },
			success: res?.success ?? true,
		};
	},
});

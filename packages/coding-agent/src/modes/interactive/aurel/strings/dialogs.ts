/** Permission asks, plan proposals and confirmations. */
export const DIALOG_STRINGS = {
	titles: {
		permission: "permission",
		plan: "plan",
		confirm: "confirm",
	},
	choices: {
		allow: "allow",
		allowAlways: "allow always",
		deny: "deny",
		denyEsc: "deny (esc)",
		start: "start",
		keepPlanning: "keep planning",
		yes: "yes",
		no: "no (esc)",
	},
	permissionPrompt: (tool: string) => `run ${tool}`,
	permissionBody: (detail: string) => detail,
	planBody: "review this plan. start when you are ready.",
	confirmBody: (question: string) => question,
} as const;

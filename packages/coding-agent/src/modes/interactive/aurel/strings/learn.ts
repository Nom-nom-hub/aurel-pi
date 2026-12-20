/** Copy for learned skills and project notes cards. */
export const LEARN_STRINGS = {
	title: "learned skill",
	editHint: (slug: string) => `edit: /self edit ${slug} · remove: /self remove ${slug}`,
	noBody: "skill body is empty",
} as const;

export const NOTES_STRINGS = {
	title: "project notes",
	count: (count: number) => `${count} ${count === 1 ? "note" : "notes"}`,
	empty: "no project notes yet. user edits to your work are learned before the next turn.",
	hint: "/notes add <text> · /notes edit <id> · /notes delete <id>",
} as const;

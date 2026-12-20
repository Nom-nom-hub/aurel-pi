import type { ExtensionAPI } from "@aurel/cli";

export default function widgetPlacementExtension(aurel: ExtensionAPI) {
	aurel.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		ctx.ui.setWidget("widget-above", ["Above editor widget"]);
		ctx.ui.setWidget("widget-below", ["Below editor widget"], { placement: "belowEditor" });
	});
}

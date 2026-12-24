sap.ui.define(["sap/ui/core/Control"], (Control) => {
	"use strict";

	const PARTS = ["leased", "reserved", "unavailable"];

	/**
	 * How a building's area is used, as one bar. What stays empty is vacant.
	 * The numbers are always written beside it, so nothing depends on telling the colors apart.
	 */
	return Control.extend("lease.ui.base.OccupancyBar", {
		metadata: {
			properties: {
				/** Shares by status, as numbers in text: { leased: "62.5", … } */
				percent: { type: "object", defaultValue: null },
				/** The same in words, for screen readers and as a tooltip. */
				description: { type: "string", defaultValue: "" }
			}
		},
		renderer: {
			apiVersion: 2,
			render(rm, bar) {
				const percent = bar.getPercent() || {};
				rm.openStart("div", bar).class("leaseBar").attr("role", "img").attr("aria-label", bar.getDescription()).attr("title", bar.getDescription()).openEnd();
				for (const part of PARTS) {
					if (!Number(percent[part])) continue;
					rm.openStart("div").class("leaseBarPart").class(`leaseIs-${part}`).style("width", `${Number(percent[part])}%`).openEnd().close("div");
				}
				rm.close("div");
			}
		}
	});
});

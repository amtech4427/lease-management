sap.ui.define(["sap/ui/core/Control", "lease/ui/model/floors"], (Control, floors) => {
	"use strict";

	/** A building drawn small: its floors, and how they are used. The drawing repeats what the text says, so screen readers skip it. */
	return Control.extend("lease.ui.base.BuildingTower", {
		metadata: {
			properties: {
				title: { type: "string", defaultValue: "" },
				text: { type: "string", defaultValue: "" },
				/** Its spaces: { floor, level, area, status } */
				spaces: { type: "object", defaultValue: null }
			},
			events: { press: {} }
		},
		renderer: {
			apiVersion: 2,
			render(rm, tower) {
				const rows = floors(tower.getSpaces() ?? []);
				rm.openStart("button", tower).class("leaseTower").attr("type", "button").openEnd();
				rm.openStart("span").class("leaseTowerFloors").class(rows.length > 20 ? "leaseTowerHigh" : "leaseTowerLow").attr("aria-hidden", "true").openEnd();
				for (const row of rows) {
					rm.openStart("span").class("leaseTowerFloor").style("width", `${row.width}%`).openEnd();
					for (const space of row.spaces) rm.openStart("span").class(`leaseIs-${space.status}`).style("flex-grow", String(Number(space.area ?? 0))).openEnd().close("span");
					rm.close("span");
				}
				rm.close("span");
				rm.openStart("span").class("leaseTowerTitle").openEnd().text(tower.getTitle()).close("span");
				rm.openStart("span").class("leaseTowerText").openEnd().text(tower.getText()).close("span");
				rm.close("button");
			}
		},
		onclick() { this.firePress(); }
	});
});

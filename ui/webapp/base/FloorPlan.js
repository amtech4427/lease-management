sap.ui.define(["sap/ui/core/Control", "sap/ui/core/delegate/ItemNavigation", "lease/ui/model/floors"], (Control, ItemNavigation, floors) => {
	"use strict";

	/**
	 * A building as its stack of floors, each space as wide as its area. Every space names its use in words, so nothing depends on color.
	 * The plan is one stop for the Tab key; arrow keys move between spaces.
	 */
	return Control.extend("lease.ui.base.FloorPlan", {
		metadata: {
			properties: {
				/** { id, code, status, floor, level, area, note, description }: `note` is the second line, `description` says everything in words. */
				spaces: { type: "object", defaultValue: null },
				label: { type: "string", defaultValue: "" },
				noFloorText: { type: "string", defaultValue: "" }
			},
			events: { press: { parameters: { id: { type: "int" } } } }
		},
		renderer: {
			apiVersion: 2,
			render(rm, plan) {
				rm.openStart("div", plan).class("leasePlan").attr("role", "group").attr("aria-label", plan.getLabel()).openEnd();
				for (const row of floors(plan.getSpaces() ?? [])) {
					const name = row.name ?? plan.getNoFloorText();
					rm.openStart("div").class("leasePlanFloor").attr("role", "group").attr("aria-label", name).openEnd();
					rm.openStart("div").class("leasePlanName").attr("aria-hidden", "true").openEnd().text(name).close("div");
					rm.openStart("div").class("leasePlanStrip").openEnd();
					rm.openStart("div").class("leasePlanSpaces").style("width", `${row.width}%`).style("min-width", `min(100%, ${row.spaces.length * 4.75}rem)`).openEnd();
					for (const space of row.spaces) {
						rm.openStart("button").class("leasePlanSpace").class(`leaseIs-${space.status}`).attr("type", "button").attr("data-space", space.id)
							.attr("title", space.description).attr("aria-label", space.description).style("flex-grow", String(Number(space.area ?? 0))).openEnd();
						rm.openStart("span").class("leasePlanTitle").openEnd().text(space.code).close("span");
						rm.openStart("span").class("leasePlanNote").openEnd().text(space.note).close("span");
						rm.close("button");
					}
					rm.close("div");
					rm.close("div");
					rm.close("div");
				}
				rm.close("div");
			}
		},

		onAfterRendering() {
			if (!this._navigation) {
				this._navigation = new ItemNavigation();
				this._navigation.setCycling(false);
				this._navigation.setDisabledModifiers({ sapnext: ["alt", "meta", "ctrl"], sapprevious: ["alt", "meta", "ctrl"] });
				this.addDelegate(this._navigation);
			}
			this._navigation.setRootDomRef(this.getDomRef());
			const spaces = [...this.getDomRef().querySelectorAll(".leasePlanSpace")];
			this._navigation.setItemDomRefs(spaces);
			// Without a stop of its own, the Tab key would pass the plan until someone clicked it.
			if (spaces.length) this._navigation.setFocusedIndex(Math.min(Math.max(this._navigation.getFocusedIndex(), 0), spaces.length - 1));
		},

		exit() {
			if (!this._navigation) return;
			this.removeDelegate(this._navigation);
			this._navigation.destroy();
		},

		onclick(event) {
			const space = event.target.closest(".leasePlanSpace");
			if (space) this.firePress({ id: Number(space.dataset.space) });
		}
	});
});

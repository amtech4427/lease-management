sap.ui.define([
	"lease/ui/base/LiveController", "lease/ui/model/assign", "lease/ui/model/formatter", "lease/ui/base/FloorPlan", "lease/ui/base/OccupancyBar"
], (LiveController, assign, formatter) => {
	"use strict";

	/** The spaces of one building by floor, with what holds them on a day. */
	return LiveController.extend("lease.ui.controller.BuildingOccupancy", {
		onInit() { this.startPage("buildingOccupancy", { on: "", plan: [], percent: null, area: null, name: "", code: "" }); },

		show({ id, "?query": query }) {
			this._id = id;
			assign(this.getModel("list"), { on: query?.on ?? "", onState: "None", items: [], plan: [], percent: null, area: null, name: "", code: "", title: "" });
			this.load();
		},

		async load() {
			if (!this.getResource("buildings")) { this.getRouter().navTo("home", {}, true); return; }
			const id = this._id;
			const result = await this.fetchPage(`api/occupancy/${encodeURIComponent(id)}?${new URLSearchParams(this.dayQuery())}`);
			if (!result || id !== this._id) return;
			const floors = [...new Set(result.items.map((space) => space.floor))];
			assign(this.getModel("list"), {
				...result, items: result.items.map((space) => ({ ...space, floorOrder: floors.indexOf(space.floor) })),
				plan: result.items.map((space) => {
					const [status, held] = [this.spaceStatusText(space.status), space.tenant || space.reason];
					return { ...space, note: held || status, description: [space.name, status, held, this.areaText(space.area)].filter(Boolean).join(", ") };
				}),
				title: this.getText("listTitle", [this.getText("res_spaces"), result.items.length])
			});
		},

		floorGroup(context) { return { key: context.getProperty("floorOrder"), text: context.getProperty("floor") ?? this.getText("noFloor") }; },
		holderText(tenant, reason) { return tenant || reason || "–"; },
		untilText(status, heldTo, freeUntil) {
			if (status === "vacant") return freeUntil ? formatter.date(freeUntil) : "–";
			return heldTo ? formatter.date(heldTo) : this.getText("untilFurther");
		},
		onOpen(event) { this.openRecord("spaces", event.getSource().getBindingContext("list").getProperty("id")); },
		onSpace(event) { this.openRecord("spaces", event.getParameter("id")); },
		onHolder(event) {
			const { contractId, offerId } = event.getSource().getBindingContext("list").getObject();
			this.getRouter().navTo(contractId ? "contract" : "offer", { id: contractId || offerId });
		},
		onBuilding() { this.openRecord("buildings", this._id); },
		onBack() { this.getRouter().navTo("occupancy"); }
	});
});

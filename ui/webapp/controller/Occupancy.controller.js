sap.ui.define(["lease/ui/base/LiveController", "lease/ui/model/assign", "lease/ui/base/OccupancyBar"], (LiveController, assign) => {
	"use strict";

	/** How much of each building is leased on any day. */
	return LiveController.extend("lease.ui.controller.Occupancy", {
		onInit() { this.startPage("occupancy", { on: "", percent: null, area: null, buildings: [] }); },
		companyPage() { return "occupancy"; },

		async load() {
			if (!this.getResource("buildings")) { this.getRouter().navTo("home", {}, true); return; }
			const result = await this.fetchPage(`api/occupancy?${this.companyQuery(this.dayQuery())}`);
			if (result) assign(this.getModel("list"), { ...result, title: this.getText("listTitle", [this.getText("res_buildings"), result.buildings.length]) });
		},

		onOpen(event) {
			const { id } = event.getSource().getBindingContext("list").getObject();
			this.getRouter().navTo("buildingOccupancy", { id, "?query": { on: this.getModel("list").getProperty("/on") } });
		},
		onDownload() { this.downloadDay(false); }
	});
});

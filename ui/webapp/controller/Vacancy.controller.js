sap.ui.define(["lease/ui/base/LiveController", "lease/ui/model/assign"], (LiveController, assign) => {
	"use strict";

	/** Spaces nothing holds on a day, with the way to an offer. */
	return LiveController.extend("lease.ui.controller.Vacancy", {
		onInit() { this.startPage("vacancy", { on: "", canOffer: false }); },
		companyPage() { return "vacancy"; },

		async load() {
			if (!this.getResource("buildings")) { this.getRouter().navTo("home", {}, true); return; }
			const result = await this.fetchPage(`api/vacancy?${this.companyQuery(this.dayQuery())}`);
			if (result) assign(this.getModel("list"), {
				...result, canOffer: Boolean(this.getResource("offers")?.canCreate), title: this.getText("listTitle", [this.getText("vacancy"), result.items.length])
			});
		},

		placeText(code, buildingName) { return code ? `${code} · ${buildingName}` : ""; },
		onOpen(event) { this.openRecord("spaces", event.getSource().getBindingContext("list").getProperty("id")); },
		onOffer(event) {
			const { id, companyCodeId } = event.getSource().getBindingContext("list").getObject();
			this.getRouter().navTo("offer", { id: "new", "?query": { space: id, companyCode: companyCodeId } });
		},
		onDownload() { this.downloadDay(true); }
	});
});

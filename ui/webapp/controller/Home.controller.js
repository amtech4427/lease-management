sap.ui.define([
	"lease/ui/base/LiveController", "lease/ui/base/api", "lease/ui/base/workItems", "lease/ui/model/assign", "lease/ui/model/formatter", "sap/ui/model/json/JSONModel"
], (LiveController, api, workItems, assign, formatter, JSONModel) => {
	"use strict";

	const EMPTY = { occupancy: null, permits: null, leases: null, rent: null, isLoaded: false };

	/** The start page: work that waits, and dates that come closer. The server leaves out what a user may not see. */
	return LiveController.extend("lease.ui.controller.Home", {
		...workItems,

		onInit() {
			this.setModel(new JSONModel({ kinds: [], total: 0, isLoaded: false }), "work");
			this.startPage("home", EMPTY);
		},

		async load() {
			const todo = api.get("api/action-items");
			// Its error is shown below, once the page itself has loaded.
			todo.catch(() => {});
			const result = await this.fetchPage("api/home");
			if (!result) return;
			assign(this.getModel("list"), { ...EMPTY, ...result, isLoaded: true });
			try {
				const { items: kinds, total } = await todo;
				assign(this.getModel("work"), { kinds: this.withKind(kinds), total, isLoaded: true });
			} catch (error) {
				this.showError(error);
			}
		},

		countText(items, total) { return items && total > items.length ? this.getText("countOf", [items.length, total]) : ""; },
		permitsText(expired, expiring) { return expired === undefined ? "" : this.getText("cardPermitsText", [expired, expiring]); },
		daysText(key, days) { return days ? this.getText(key, [days]) : ""; },
		vacantText(area, count) { return area ? this.getText("cardVacantText", [this.areaText(area), count]) : ""; },
		buildingVacancy(area, count) { return area && count ? this.getText("vacantIn", [this.areaText(area.vacant), count.vacant]) : ""; },
		moneyText(amount, decimals, currency) { return amount ? formatter.money(amount, decimals, currency) : ""; },
		permitText(building, code) { return building ? `${building} · ${code}` : ""; },
		permitDate(status, validTo) { return validTo ? this.getText(status === "expired" ? "expiredOn" : "expiresOn", [formatter.date(validTo)]) : ""; },
		endText(endDate, daysLeft) { return endDate ? this.getText("endsOn", [formatter.date(endDate), daysLeft]) : ""; },
		dueText(code, dueDate) { return dueDate ? this.getText("dueOn", [code, formatter.date(dueDate)]) : ""; },

		// The cards count all company codes, so the pages behind them start with all.
		onOccupancy() { this.keepCompanies("all", "occupancy"); this.getRouter().navTo("occupancy"); },
		onPermits() { this.openAll("permits"); },
		onContracts() { this.openAll("contracts"); },
		idOf(event, name = "id") { return event.getSource().getBindingContext("list").getProperty(name); },
		onBuilding(event) { this.getRouter().navTo("buildingOccupancy", { id: this.idOf(event) }); },
		onPermit(event) { this.openRecord("permits", this.idOf(event)); },
		onContract(event) { this.getRouter().navTo("contract", { id: this.idOf(event) }); }
	});
});

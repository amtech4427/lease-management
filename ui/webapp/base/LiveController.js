sap.ui.define([
	"lease/ui/base/BaseController",
	"lease/ui/base/api",
	"lease/ui/base/companyPages",
	"lease/ui/model/assign",
	"lease/ui/model/formatter",
	"sap/ui/model/json/JSONModel"
], (BaseController, api, companyPages, assign, formatter, JSONModel) => {
	"use strict";

	/**
	 * A page that shows current data and changes nothing: the start page, occupancy, approvals.
	 * It loads again whenever it is opened or its company codes change. Pages override `load`.
	 */
	return BaseController.extend("lease.ui.base.LiveController", {
		...companyPages,

		/** @param {string} route name of the route @param {object} data what the page shows before anything is loaded */
		startPage(route, data = {}) {
			const model = new JSONModel({ items: [], busy: false, title: "", onState: "None", ...data });
			model.setSizeLimit(10000);
			this.setModel(model, "list");
			this._isShown = false;
			this.getRouter().attachRouteMatched((event) => {
				this._isShown = event.getParameter("name") === route;
				if (this._isShown) this.show(event.getParameter("arguments"));
			});
		},

		async show() { if (await this.readyCompanies()) this.load(); },

		/** Loads the page's data. Answers to older requests are ignored, and `undefined` says there is nothing to show. */
		async fetchPage(path) {
			const list = this.getModel("list");
			this._request = (this._request || 0) + 1;
			const request = this._request;
			list.setProperty("/busy", true);
			try {
				const result = await api.get(path);
				return request === this._request ? result : undefined;
			} catch (error) {
				if (request === this._request) this.showError(error);
				return undefined;
			} finally {
				if (request === this._request) list.setProperty("/busy", false);
			}
		},

		// ---- Pages for a day --------------------------------------------------------------

		/** The day to ask for; empty means today, which the server knows. */
		dayQuery() {
			const on = this.getModel("list").getProperty("/on");
			return on ? { on } : {};
		},

		onDay(event) {
			const isValid = event.getParameter("valid") && Boolean(event.getSource().getValue());
			assign(this.getModel("list"), { onState: isValid ? "None" : "Error" });
			if (isValid) this.load();
		},

		async downloadDay(vacantOnly) {
			const list = this.getModel("list");
			const query = this.companyQuery({ ...this.dayQuery(), ...(vacantOnly ? { vacantOnly: "true" } : {}) });
			try {
				await api.download(`api/occupancy/file?${query}`, `${vacantOnly ? "vacant-spaces" : "occupancy"}-${list.getProperty("/on")}.xlsx`);
			} catch (error) {
				this.showError(error);
			}
		},

		// ---- Texts ------------------------------------------------------------------------

		areaText(value) { return value === undefined || value === null ? "–" : `${formatter.rate(value)} ${this.getSession().getProperty("/areaUnit") || ""}`.trim(); },
		percentText(value) { return value === undefined || value === null ? "–" : `${value}%`; },
		/** One part of the occupancy in words, for example "Leased 62.5% · 1,250.00 sqm". */
		shareText(status, percent, area) {
			return percent && area ? this.getText("shareText", [this.getText(`enum_spaceStatus_${status}`), this.percentText(percent[status]), this.areaText(area[status])]) : "";
		},
		spaceStatusText(status) { return status ? this.getText(`enum_spaceStatus_${status}`) : ""; },
		approvalText(code, revisionNo, changeKind) {
			if (!code) return "";
			return changeKind ? `${code}, ${this.getText(`enum_changeKind_${changeKind}`)}` : this.getText("offerSubtitle", [code, revisionNo]);
		},
		openApproval({ offerId, contractId, versionNo }) {
			// Version 1 is the contract itself.
			if (contractId && versionNo === 1) this.getRouter().navTo("contract", { id: contractId });
			else if (contractId) this.getRouter().navTo("contractChange", { id: contractId, no: versionNo });
			else this.getRouter().navTo("offer", { id: offerId });
		},
		openRecord(resource, id) { this.getRouter().navTo("record", { resource, id }); }
	});
});

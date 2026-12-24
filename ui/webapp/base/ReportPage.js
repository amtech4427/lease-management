sap.ui.define(["lease/ui/base/LiveController", "lease/ui/base/api", "lease/ui/model/assign", "lease/ui/model/report"], (LiveController, api, assign, report) => {
	"use strict";

	const NOTHING = { content: null, hasResult: false, isMixed: false, isPartial: false, note: "", shortened: "", problem: "" };

	/** What the report page and the builder share: running a layout and showing its figures, on the model `list`. */
	return LiveController.extend("lease.ui.base.ReportPage", {
		/** Both pages keep one choice, so changing the layout of a report does not ask again. */
		companyPage() { return "reports"; },

		bundle() { return this.getOwnerComponent().getModel("i18n").getResourceBundle(); },
		fieldText(name) { return name ? report.fieldText(this.bundle(), name) : ""; },

		/** The fields reports can use. They do not change while the application is open. */
		async loadMeta() {
			this._meta ??= await api.get("api/reports/sources");
			return this._meta;
		},

		onOpenFigure(event) { this.openRecordOf(event.getParameter("resource"), event.getParameter("recordId")); },

		runBody(definition) {
			const companyCodeIds = this.companyIds();
			return { definition, ...(companyCodeIds ? { companyCodeIds } : {}) };
		},

		/** Shows the figures of a layout. Answers to older requests are ignored. */
		async run(definition) {
			const list = this.getModel("list");
			this._request = (this._request || 0) + 1;
			const request = this._request;
			list.setProperty("/isRunning", true);
			try {
				const result = await api.post("api/reports/run", this.runBody(definition));
				if (request !== this._request) return;
				const hasMoney = result.columns.some((c) => c.type === "money");
				assign(list, {
					content: report.content(this.bundle(), result, this._meta.sources, (resource, id) => `#/${this.getRouter().getURL(...this.placeOf(resource, id))}`), hasResult: result.rowCount > 0 || Boolean(result.total), problem: "", isMixed: result.isMixed, isPartial: result.isPartial,
					note: hasMoney && result.currencyCode ? this.getText("currencyNote", [result.currencyCode]) : "",
					shortened: result.isShortened ? this.getText("shortened", [result.rows.length, result.rowCount]) : ""
				});
			} catch (error) {
				if (request !== this._request) return;
				// A layout in progress can be too large or incomplete. That belongs beside it, not in a dialog.
				if (error.status === 400) assign(list, { ...NOTHING, problem: error.message });
				else this.showError(error);
			} finally {
				if (request === this._request) list.setProperty("/isRunning", false);
			}
		},
		showNothing() {
			this._request = (this._request || 0) + 1;
			assign(this.getModel("list"), { ...NOTHING, isRunning: false });
		},

		async downloadReport(name, definition) {
			try {
				await api.download("api/reports/file", `${name.replace(/[^\p{L}\p{N} _-]+/gu, " ").trim() || "report"}.xlsx`, { name, ...this.runBody(definition) });
			} catch (error) {
				this.showError(error);
			}
		}
	});
});

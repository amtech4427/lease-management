sap.ui.define(["lease/ui/base/FinancePage", "lease/ui/base/StepDialog", "lease/ui/base/api", "lease/ui/model/assign", "sap/m/MessageToast"], (FinancePage, openStepDialog, api, assign, MessageToast) => {
	"use strict";

	/** Hands journals to the ERP as a file, and keeps what the ERP answered. */
	return FinancePage.extend("lease.ui.controller.Export", {
		onInit() { this.startFinancePage("export", "exports"); },

		startNew() {
			assign(this.getModel("list"), { postedUpTo: this.today(), hasCodes: true, noEntries: this.getText("nothingToExport") });
			this.preview();
		},

		input() {
			const { companyCodeId, postedUpTo } = this.getModel("list").getData();
			return { companyCodeId, postedUpTo: postedUpTo || null };
		},

		onInput(event) {
			const isValid = event.getParameter("valid") !== false;
			if (event.getSource().setValueState) event.getSource().setValueState(isValid ? "None" : "Error").setValueStateText(isValid ? "" : this.getText("badDate"));
			if (isValid) this.preview();
			else assign(this.getModel("list"), { canExport: false });
		},

		async preview() {
			this._request = (this._request || 0) + 1;
			const request = this._request;
			assign(this.getModel("list"), { canExport: false });
			const result = await this.run(() => api.post("api/exports/preview", this.input()));
			if (!result || request !== this._request) return;
			const { entries, problems, currencyCode, decimals, isHeld } = result;
			assign(this.getModel("list"), { noEntries: this.getText(isHeld ? "onlyHeldBack" : "nothingToExport"), entries, currencyCode, decimals, problems: this.showProblems(problems), canExport: entries.length > 0 && !problems.length });
		},

		async onCreate() {
			const made = await this.run(() => api.post("api/exports", this.input()));
			if (!made) return;
			MessageToast.show(this.getText("exportCreated", [made.code]));
			this.getRouter().navTo("export", { id: made.id }, true);
		},

		async download(format) {
			await this.run(() => api.download(`api/exports/${this._id}/file?format=${format}`, `${this.getModel("list").getProperty("/code")}.${format}`));
		},
		onCsv() { this.download("csv"); },
		onExcel() { this.download("xlsx"); },

		async answer(path, body, message) {
			const isDone = await this.run(() => api.post(`api/exports/${this._id}/${path}`, body));
			if (!isDone) return;
			MessageToast.show(this.getText(message));
			this.load();
		},
		onAccepted() {
			this.confirm(this.getText("markAcceptedConfirm", [this.getModel("list").getProperty("/code")]), this.getText("markAccepted"), () => this.answer("answer", { accepted: true }, "exportAnswered"));
		},
		onRejected() {
			openStepDialog(this, {
				title: this.getText("markRejected"), text: this.getText("markRejectedText"), action: this.getText("save"), label: this.getText("field_reason"), field: "message", required: true,
				send: (message) => api.post(`api/exports/${this._id}/answer`, { accepted: false, message }),
				onDone: () => { MessageToast.show(this.getText("exportAnswered")); this.load(); }
			});
		},
		onCancelExport() {
			this.confirm(this.getText("cancelExportConfirm", [this.getModel("list").getProperty("/code")]), this.getText("cancelExport"), () => this.answer("cancel", undefined, "exportCancelled"));
		},

		exportStatusText(status) { return status ? this.getText(`enum_exportStatus_${status}`) : ""; }
	});
});

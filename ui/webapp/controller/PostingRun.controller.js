sap.ui.define(["lease/ui/base/FinancePage", "lease/ui/base/api", "lease/ui/model/assign", "lease/ui/model/formatter", "sap/m/MessageToast"], (FinancePage, api, assign, formatter, MessageToast) => {
	"use strict";

	/** Posts what is billed in a period: first a simulation, then the posting itself. Later the page shows what was posted. */
	return FinancePage.extend("lease.ui.controller.PostingRun", {
		onInit() { this.startFinancePage("postingRun", "posting-runs"); },

		startNew() {
			assign(this.getModel("list"), { billedFrom: this.monthStart(), billedTo: this.monthEnd(), postingDate: "", hint: this.getText("simulateFirst") });
		},

		input() {
			const { companyCodeId, billedFrom, billedTo, postingDate } = this.getModel("list").getData();
			return { companyCodeId, billedFrom, billedTo, postingDate: postingDate || null };
		},

		/** Other entries need a new simulation. What was shown no longer applies. */
		onInput(event) {
			const isValid = event.getParameter("valid") !== false;
			if (event.getSource().setValueState) event.getSource().setValueState(isValid ? "None" : "Error").setValueStateText(isValid ? "" : this.getText("badDate"));
			this._request = (this._request || 0) + 1;
			assign(this.getModel("list"), { canPost: false, entries: [], accounts: [], problems: [], earlierText: "", hint: this.getText("simulateFirst") });
		},

		async onSimulate() {
			if (["billedFrom", "billedTo", "postingDate"].some((id) => this.byId(id).getValueState() === "Error")) return;
			this._request = (this._request || 0) + 1;
			const request = this._request;
			const result = await this.run(() => api.post("api/posting-runs/preview", this.input()));
			if (!result || request !== this._request) return;
			const { entries, accounts, problems, entryCount, totalAmount, fingerprint, currencyCode, decimals, earlierCount } = result;
			assign(this.getModel("list"), {
				entries, accounts, currencyCode, decimals, problems: this.showProblems(problems), expected: { entryCount, totalAmount, fingerprint }, canPost: entryCount > 0 && !problems.length,
				hint: entryCount || problems.length ? "" : this.getText("nothingToPost"), earlierText: earlierCount ? this.getText("earlierLines", [earlierCount]) : ""
			});
		},

		onPost() {
			const { expected, currencyCode, decimals } = this.getModel("list").getData();
			const post = this.getText("postRun");
			this.confirm(this.getText("postConfirm", [expected.entryCount, formatter.money(expected.totalAmount, decimals, currencyCode)]), post, async () => {
				const run = await this.run(() => api.post("api/posting-runs", { ...this.input(), expected }));
				if (!run) return;
				MessageToast.show(this.getText("runPosted", [run.code]));
				this.getRouter().navTo("postingRun", { id: run.id }, true);
			});
		},

		onReverse() {
			const latest = this.getModel("list").getProperty("/entries").filter((e) => !e.reversalId).reduce((last, e) => (e.postingDate > last ? e.postingDate : last), "");
			this.openReverse(this.getText("reverseRun"), this.getText("reverseRunText"), latest, () => this.load());
		},

		creatorText(name) { return name || this.getText("system"); }
	});
});

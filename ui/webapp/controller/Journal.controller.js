sap.ui.define(["lease/ui/base/FinancePage", "lease/ui/base/api", "lease/ui/model/formatter"], (FinancePage, api, formatter) => {
	"use strict";

	/** One journal. Nobody can edit it; a mistake is reversed. */
	return FinancePage.extend("lease.ui.controller.Journal", {
		onInit() { this.startFinancePage("journal", "journals"); },
		startNew() { this.toList(); },

		lineText(text, withholding, decimals) {
			return [text, Number(withholding) ? this.getText("withholdingNote", [formatter.money(withholding, decimals)]) : ""].filter(Boolean).join("\n");
		},
		centersText: (cost, profit) => [cost, profit].filter(Boolean).join(" · ") || "–",
		reversedByText(code) { return code ? this.getText("reversedByText", [code]) : ""; },
		reversesText(code, reason) { return code ? `${this.getText("reversesText", [code])}: ${reason}` : ""; },

		onPrint() { api.openPage(`api/journals/${this._id}/statement`); },
		onReverse() {
			this.openReverse(this.getText("reverse"), this.getText("reverseText"), this.getModel("list").getProperty("/postingDate"), ({ id }) => this.openJournal(id));
		},
		onOpenReversal() { this.openJournal(this.getModel("list").getProperty("/reversedBy/id")); },
		onOpenOriginal() { this.openJournal(this.getModel("list").getProperty("/reverses/id")); },
		onOpenContract() { if (this.getResource("contracts")) this.getRouter().navTo("contract", { id: this.getModel("list").getProperty("/contractId") }); },
		onOpenRun() { this.getRouter().navTo("postingRun", { id: this.getModel("list").getProperty("/runId") }); },
		onOpenExport() { this.getRouter().navTo("export", { id: this.getModel("list").getProperty("/export/id") }); }
	});
});

sap.ui.define(["lease/ui/base/LiveController", "lease/ui/model/assign"], (LiveController, assign) => {
	"use strict";

	/** Offers and contract changes waiting for this user's decision. They decide on its page, where they see all of it. */
	return LiveController.extend("lease.ui.controller.Approvals", {
		onInit() { this.startPage("approvals"); },

		async load() {
			if (!this.getResource("offers") && !this.getResource("contracts")) { this.getRouter().navTo("home", {}, true); return; }
			const result = await this.fetchPage("api/approvals");
			if (result) assign(this.getModel("list"), { items: result.items, title: this.getText("listTitle", [this.getText("approvalsWaiting"), result.items.length]) });
		},

		onOpen(event) { this.openApproval(event.getSource().getBindingContext("list").getObject()); }
	});
});

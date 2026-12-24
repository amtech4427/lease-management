sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/EnterText", "sap/ui/test/actions/Press", "lease/test/steps"], (Opa5, EnterText, Press, steps) => {
	"use strict";

	const opa = new Opa5();
	const page = () => steps.view("contractChange");
	const change = (path) => page()?.getModel("lease").getProperty(path);
	const contract = (path) => steps.view("contract")?.getModel("lease").getProperty(path);
	const idle = (name) => !steps.view(name).getModel("view").getProperty("/busy");
	const BUTTONS = ["approveButton", "returnButton", "rejectButton", "submitButton", "editButton", "activateButton", "signedButton", "printButton", "cancelChangeButton"];

	/** Steps on the page of a contract change. */
	return {
		page, change, contract,
		seeStatus: (status) => steps.see(`change ${status}`, () => change("/status") === status && idle("contractChange")),
		seeButtons: (visible) => steps.then(() => {
			for (const id of BUTTONS) Opa5.assert.strictEqual(page().byId(id).getVisible(), visible.includes(id), `${id} ${visible.includes(id) ? "shown" : "hidden"}`);
		}),
		seeContract: (description, check) => steps.see(description, () => contract("/id") && idle("contract") && check()),
		/** Opens the running lease of a tenant from the list. */
		openLease(tenant) {
			steps.goTo("#/contracts");
			steps.seeRow(tenant);
			steps.then(() => {
				const row = steps.view("list").getModel("list").getProperty("/items").find((i) => i.name.startsWith(tenant) && i.contractStatus === "active");
				window.location.hash = `#/contracts/${row.id}`;
			});
			steps.see(`the lease of ${tenant}`, () => contract("/partnerName")?.startsWith(tenant) && contract("/status") === "active" && idle("contract"));
		},
		enterInDialog: (controlType, text) => opa.waitFor({ controlType, searchOpenDialogs: true, actions: new EnterText({ text }), errorMessage: "No entry field in the dialog" }),
		seeDialogError: (controlType, text) => opa.waitFor({
			controlType, searchOpenDialogs: true, matchers: (c) => c.getValueState() === "Error" && c.getValueStateText().includes(text),
			success: () => Opa5.assert.ok(true, `told: ${text}`), errorMessage: `No message "${text}"`
		}),
		addSignedCopy() {
			opa.waitFor({
				controlType: "sap.ui.unified.FileUploader", searchOpenDialogs: true,
				success: ([uploader]) => uploader.fireChange({ files: [new File(["%PDF-1.7 signed"], "signed-change.pdf")], newValue: "signed-change.pdf" })
			});
			steps.pressInDialog("Add");
			steps.noDialog();
		},
		pressRow: (viewName, id, index) => opa.waitFor({ viewName, id, success: (table) => new Press().executeOn(table.getItems()[index]) })
	};
});

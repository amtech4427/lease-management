sap.ui.define([
	"sap/ui/test/Opa5", "sap/ui/test/actions/EnterText", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"
], (Opa5, EnterText, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const opa = new Opa5();
	const lease = (page, path) => steps.view(page)?.getModel("lease").getProperty(path);
	const idle = (page) => !steps.view(page).getModel("view").getProperty("/busy");
	const seeStatus = (page, status) => steps.see(`${page} ${status}`, () => lease(page, "/status") === status && idle(page));
	const seeButtons = (page, all, visible) => steps.then(() => {
		for (const id of all) Opa5.assert.strictEqual(steps.view(page).byId(id).getVisible(), visible.includes(id), `${id} ${visible.includes(id) ? "shown" : "hidden"}`);
	});
	const OFFER = ["approveButton", "returnButton", "rejectButton", "acceptButton", "convertButton", "reviseButton", "withdrawButton"];
	const CONTRACT = ["activateButton", "printButton", "scheduleButton", "cancelContractButton", "addDocument"];
	const menuText = (key) => {
		const list = sap.ui.require("sap/ui/core/Element").getElementById("lease---app--navigationList");
		return list.getItems().flatMap((group) => group.getItems()).find((item) => item.getKey() === key)?.getText();
	};
	/** Fills the only entry field of the open dialog. */
	const enterInDialog = (controlType, text) => opa.waitFor({ controlType, searchOpenDialogs: true, actions: new EnterText({ text }), errorMessage: "No entry field in the dialog" });
	const seeDialogError = (controlType, text) => opa.waitFor({
		controlType, searchOpenDialogs: true, matchers: (c) => c.getValueState() === "Error" && c.getValueStateText().includes(text),
		success: () => Opa5.assert.ok(true, `told: ${text}`), errorMessage: `No message "${text}"`
	});
	const openAddress = (press, expected) => {
		steps.then(() => { window.realOpen = window.open; window.openedUrl = ""; window.open = (url) => { window.openedUrl = url; }; });
		press();
		steps.see(`the page ${expected()}`, () => window.openedUrl === expected());
		steps.then(() => { window.open = window.realOpen; });
	};

	QUnit.module("Leasing manager from approval to a signed contract");
	opaTest("sees what waits for them", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.see("two approvals in the menu", () => menuText("approvals") === "Approvals (2)");
		steps.goTo("#/approvals");
		steps.seeRow("Bayanihan Coffee Roasters, Inc.");
		steps.seeRow("Leasing manager");
		steps.seeRow("Renewal");
		opa.waitFor({ viewName: "Approvals", id: "table", success: (table) => new Press().executeOn(table.getItems()[0]) });
		seeStatus("offer", "submitted");
		seeButtons("offer", OFFER, ["approveButton", "returnButton", "rejectButton", "reviseButton", "withdrawButton"]);
	});

	opaTest("must say why an offer goes back", () => {
		steps.pressId("Offer", "returnButton");
		steps.pressInDialog("Return");
		seeDialogError("sap.m.TextArea", "required");
		steps.pressInDialog("Cancel");
		steps.noDialog();
	});

	opaTest("approves with a comment", () => {
		steps.pressId("Offer", "approveButton");
		enterInDialog("sap.m.TextArea", "Good tenant");
		steps.pressInDialog("Approve");
		seeStatus("offer", "approved");
		steps.seeRow("Good tenant");
		seeButtons("offer", OFFER, ["acceptButton", "reviseButton", "withdrawButton"]);
		steps.see("one less in the menu", () => menuText("approvals") === "Approvals (1)");
	});

	opaTest("records the acceptance and creates the contract", () => {
		steps.pressId("Offer", "acceptButton");
		steps.pressInDialog("Tenant accepted");
		seeDialogError("sap.ui.unified.FileUploader", "required");
		opa.waitFor({
			controlType: "sap.ui.unified.FileUploader", searchOpenDialogs: true,
			success: ([uploader]) => uploader.fireChange({ files: [new File(["%PDF-1.7 signed"], "signed-letter.pdf")], newValue: "signed-letter.pdf" })
		});
		steps.pressInDialog("Tenant accepted");
		steps.noDialog();
		seeStatus("offer", "accepted");
		seeButtons("offer", OFFER, ["convertButton", "withdrawButton"]);
		steps.seeRow("signed-letter.pdf");
		steps.pressId("Offer", "convertButton");
		steps.pressInDialog("Create contract");
		steps.see("the new contract", () => /^LC-\d{5}$/.test(lease("contract", "/code") ?? ""));
		seeStatus("contract", "draft");
		seeButtons("contract", CONTRACT, ["printButton", "scheduleButton", "cancelContractButton", "addDocument"]);
		steps.see("what to do next", () => steps.view("contract").byId("nextStep").getText().includes("have it signed"));
		steps.see("menu on contracts", () => sap.ui.require("sap/ui/core/Element").getElementById("lease---app--navigation").getSelectedKey() === "contracts");
	});

	opaTest("prints the contract and its schedule", () => {
		openAddress(() => steps.pressId("Contract", "printButton"), () => `api/contracts/${lease("contract", "/id")}/print`);
		openAddress(() => steps.pressId("Contract", "scheduleButton"), () => `api/contracts/${lease("contract", "/id")}/schedule`);
	});

	opaTest("adds the signed copy and is told when a file is not what it claims", () => {
		const choose = (content, name) => opa.waitFor({
			controlType: "sap.ui.unified.FileUploader", searchOpenDialogs: true,
			success: ([uploader]) => uploader.fireChange({ files: [new File([content], name)], newValue: name })
		});
		steps.pressId("Contract", "addDocument");
		steps.pressInDialog("Add");
		seeDialogError("sap.ui.unified.FileUploader", "required");
		choose("not really", "signed.pdf");
		steps.pressInDialog("Add");
		seeDialogError("sap.ui.unified.FileUploader", "Only PDF");
		choose("%PDF-1.7 signed", "signed.pdf");
		steps.pressInDialog("Add");
		steps.noDialog();
		steps.seeRow("signed.pdf");
		seeButtons("contract", CONTRACT, CONTRACT);
	});

	opaTest("activates the contract with its signing date", () => {
		steps.pressId("Contract", "activateButton");
		enterInDialog("sap.m.DatePicker", "Jan 1, 2099");
		steps.pressInDialog("Activate");
		seeDialogError("sap.m.DatePicker", "earlier date");
		enterInDialog("sap.m.DatePicker", "Jan 5, 2026");
		steps.pressInDialog("Activate");
		seeStatus("contract", "active");
		seeButtons("contract", CONTRACT, ["printButton", "scheduleButton", "addDocument"]);
		steps.see("the signing date", () => lease("contract", "/signedOn") === "2026-01-05");
		steps.then(() => Opa5.assert.notOk(steps.view("contract").byId("documentsTable").getItems()[0].getCells()[4].getVisible(), "the signed copy stays"));
	});

	opaTest("goes to the offer and back", () => {
		// The links are in the header, which folds away while reading further down.
		steps.then(() => { steps.view("contract").byId("objectPage").setSelectedSection(null); });
		steps.pressId("Contract", "offerLink");
		seeStatus("offer", "converted");
		seeButtons("offer", OFFER, []);
		steps.pressId("Offer", "contractLink");
		seeStatus("contract", "active");
	});

	opaTest("cancels another draft with a reason", () => {
		steps.goTo("#/contracts");
		steps.seeRow("Luntian Pharmacy Corp.");
		steps.then(() => {
			Opa5.assert.notOk(steps.view("list").byId("createButton").getVisible(), "no Create button");
			const row = steps.view("list").getModel("list").getProperty("/items").find((i) => i.name.startsWith("Luntian"));
			window.location.hash = `#/contracts/${row.id}`;
		});
		seeStatus("contract", "draft");
		steps.pressId("Contract", "cancelContractButton");
		steps.pressInDialog("Cancel contract");
		seeDialogError("sap.m.TextArea", "required");
		enterInDialog("sap.m.TextArea", "Tenant changed plans");
		steps.pressInDialog("Cancel contract");
		seeStatus("contract", "cancelled");
		seeButtons("contract", CONTRACT, ["printButton", "scheduleButton"]);
		steps.stop();
	});
});

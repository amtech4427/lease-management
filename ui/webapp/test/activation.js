sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/EnterText", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, EnterText, opaTest, steps) => {
	"use strict";
	/* global QUnit */
	const opa = new Opa5();
	const page = () => steps.view("contract");
	const lease = (path) => page()?.getModel("lease").getProperty(path);
	const idle = () => page() && !page().getModel("view").getProperty("/busy");
	const seeStatus = (text) => steps.see(`status ${text}`, () => idle() && page().byId("status").getText() === text);
	const BUTTONS = ["approveButton", "returnButton", "submitButton", "activateButton", "takeBackButton", "cancelContractButton"];
	const seeButtons = (...wanted) => steps.see(`only ${wanted}`, () => idle() && BUTTONS.filter((id) => page().byId(id).getVisible()).join() === wanted.join());
	/** What a colleague does elsewhere; then this page is opened again. */
	const colleague = (action, more = {}) => {
		steps.then(() => opa.iWaitForPromise(window.actAs("manager@example.test", "POST", `/api/contracts/${lease("/id")}/${action}`, { version: lease("/version"), ...more })
			.then((status) => { Opa5.assert.equal(status, 200, `the manager can ${action}`); page().getController().load(); })));
	};

	QUnit.module("Leasing officer with approval before activation");
	opaTest("is told what comes first", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.then(() => opa.iWaitForPromise(fetch("/api/data/contracts?contractStatus=draft").then((r) => r.json()).then(({ items }) => { window.location.hash = `#/contracts/${items[0].id}`; })));
		seeStatus("Draft");
		seeButtons("cancelContractButton");
		steps.see("sign and submit", () => page().byId("nextStep").getText().includes("submit it for approval"));
		steps.see("the steps to come", () => page().byId("planCanvas").getDomRef()?.innerText.includes("Check before activation"));
	});

	opaTest("submits the signed copy", () => {
		steps.pressId("Contract", "addDocument");
		opa.waitFor({ controlType: "sap.ui.unified.FileUploader", searchOpenDialogs: true, success: ([uploader]) => uploader.fireChange({ files: [new File(["%PDF-1.7 signed"], "signed.pdf")], newValue: "signed.pdf" }) });
		steps.pressInDialog("Add");
		steps.noDialog();
		seeButtons("submitButton", "cancelContractButton");
		steps.pressId("Contract", "submitButton");
		steps.pressInDialog("Submit");
		seeStatus("For approval");
		seeButtons("takeBackButton", "cancelContractButton");
		steps.see("the signed copy is locked", () => !page().byId("documentsTable").getItems()[0].getCells()[4].getVisible());
	});

	opaTest("reads why it came back, and submits it again", () => {
		colleague("return", { comment: "Page 3 is missing" });
		seeStatus("Returned");
		steps.see("the reason", () => page().byId("approvalTable").getDomRef()?.innerText.includes("Page 3 is missing"));
		steps.pressId("Contract", "submitButton");
		steps.pressInDialog("Submit");
		seeStatus("For approval");
	});

	opaTest("takes it back and submits it once more", () => {
		steps.pressId("Contract", "takeBackButton");
		steps.pressInDialog("Take back");
		seeStatus("Draft");
		steps.pressId("Contract", "submitButton");
		steps.pressInDialog("Submit");
		seeStatus("For approval");
	});

	opaTest("activates it after the approval", () => {
		colleague("approve");
		seeStatus("Approved");
		seeButtons("activateButton", "takeBackButton", "cancelContractButton");
		steps.pressId("Contract", "activateButton");
		opa.waitFor({ controlType: "sap.m.DatePicker", searchOpenDialogs: true, actions: new EnterText({ text: "Jan 5, 2026" }) });
		steps.pressInDialog("Activate");
		seeStatus("Active");
		seeButtons();
		steps.stop();
	});
});

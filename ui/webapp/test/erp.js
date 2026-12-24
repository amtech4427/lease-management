sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const facts = () => steps.view("record")?.byId("facts").getDomRef()?.innerText ?? "";
	const remembered = {};

	QUnit.module("Administrator connecting an ERP");
	opaTest("adds a program", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.goTo("#/api-clients");
		steps.pressId("Erp", "addClient");
		steps.enter("Name", "Test ERP");
		steps.choose("Role", "ERP interface");
		steps.pressInDialog("Create");
		steps.seeTitle("Test ERP");
	});

	opaTest("gets a token once, and it works", () => {
		steps.pressId("Record", "tokenButton");
		steps.see("the token", () => /^lm_/.test(document.querySelector(".sapMDialogOpen input")?.value));
		steps.then(() => {
			remembered.token = document.querySelector(".sapMDialogOpen input").value;
			Opa5.assert.ok(document.querySelector(".sapMDialogOpen").innerText.includes("/api/v1/openapi.json"), "where the interface is described");
		});
		steps.pressInDialog("Close");
		steps.noDialog();
		steps.then(() => {
			fetch("api/v1/master-data/partners", { headers: { Authorization: `Bearer ${remembered.token}` }, credentials: "omit" }).then((r) => { remembered.status = r.status; });
		});
		steps.see("an answer from the interface", () => remembered.status === 200);
		steps.see("that a token exists", () => steps.view("record").byId("removeTokenButton").getVisible() && facts().includes("Token created"));
	});

	opaTest("removes the token", () => {
		steps.pressId("Record", "removeTokenButton");
		steps.pressInDialog("Remove token");
		steps.see("no token", () => !steps.view("record").byId("removeTokenButton").getVisible() && !steps.view("record").getModel("view").getProperty("/busy"));
	});

	opaTest("assigns accounts that fit", () => {
		steps.goTo("#/account-determinations");
		steps.seeRow("410300 – Rental income – warehouse");
		steps.pressId("List", "createButton");
		steps.choose("Chart of accounts", "PH01 – Philippine sample chart of accounts");
		steps.choose("Purpose", "Output tax");
		steps.choose("Tax code", "V0 – VAT exempt or zero-rated");
		steps.see("accounts of the chart", () => steps.component());
		steps.choose("Account", "410100 – Rental income – office");
		steps.pressInDialog("Create");
		steps.seeError("Account", "liability");
		steps.choose("Account", "220100 – Output VAT payable");
		steps.pressInDialog("Create");
		steps.seeTitle("V0 – VAT exempt or zero-rated");
		steps.stop();
	});
});

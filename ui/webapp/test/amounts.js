sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const words = (id) => steps.view(id).getDomRef().innerText;
	const loaded = (id) => { const { title, busy } = steps.view(id)?.getModel("view").getData() ?? {}; return title && !busy; };

	QUnit.module("Someone whose role shows no amounts");
	opaTest("sees Home and the lists without amounts", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.then(() => Opa5.assert.notOk(steps.view("home").byId("rentCard").getVisible(), "no card with rent due"));
		steps.goTo("#/contracts");
		steps.see("contracts", () => steps.view("list")?.getController()._name === "contracts" && steps.view("list").getModel("list").getProperty("/items").length > 0);
		steps.then(() => {
			Opa5.assert.notOk(words("list").includes("Total rent"), "no column for the total rent");
			window.location.hash = `#/contracts/${steps.view("list").getModel("list").getProperty("/items/0/id")}`;
		});
	});
	opaTest("sees a contract that says what is left out", () => {
		steps.see("the contract", () => loaded("contract") && steps.view("contract").byId("hiddenAmounts")?.getDomRef());
		steps.then(() => {
			const page = steps.view("contract");
			for (const id of ["printButton", "scheduleButton"]) Opa5.assert.notOk(page.byId(id).getVisible(), `no ${id}`);
			Opa5.assert.ok(words("contract").includes("Not included in your role"), "the terms say so");
			Opa5.assert.notOk(/Total rent|First billing/.test(words("contract")), "no totals");
		});
	});
	opaTest("sees an offer the same way", () => {
		steps.goTo("#/offers/1");
		steps.see("the offer", () => loaded("offer") && steps.view("offer").byId("hiddenAmounts")?.getDomRef());
		steps.then(() => Opa5.assert.notOk(steps.view("offer").byId("letterButton").getVisible(), "no letter"));
	});
	opaTest("sees spaces without asking rents", () => {
		steps.goTo("#/vacancy");
		steps.see("vacant spaces", () => steps.view("vacancy")?.getModel("list").getProperty("/items")?.length > 0);
		steps.then(() => Opa5.assert.notOk(words("vacancy").includes("Asking rent"), "no column for asking rents"));
		steps.goTo("#/spaces/1");
		steps.see("the space", () => steps.view("record")?.getController()._name === "spaces" && steps.view("record").byId("facts").getDomRef()?.innerText.includes("Not included in your role"));
	});
	opaTest("sees reports without amounts", () => {
		steps.goTo("#/reports");
		steps.see("reports", () => steps.view("list")?.getController()._name === "reports" && !steps.view("list").getModel("list").getProperty("/busy"));
		// One of the supplied reports uses the total rent.
		steps.then(() => { window.location.hash = `#/reports/${steps.view("list").getModel("list").getProperty("/items").find((r) => r.name === "Rent roll").id}/design`; });
		steps.see("why it does not open", () => document.querySelector(".sapMMessageBoxError")?.innerText.includes("Your role does not show amounts in reports"));
		steps.stop();
	});
});

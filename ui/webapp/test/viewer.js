sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/opaQunit", "lease/test/steps", "lease/test/everyPage"], (Opa5, opaTest, steps, everyPage) => {
	"use strict";
	/* global QUnit */

	QUnit.module("Viewer of one company code");
	opaTest("sees only their company code and no user administration", () => {
		steps.start();
		// The address of the page someone had open before signing out.
		steps.goTo("#/buildings");
		steps.signIn();
		steps.seeHome();
		steps.see("Home in the address", () => window.location.hash.replace(/^#\/?/, "") === "");
		steps.then(() => {
			const home = steps.view("home");
			Opa5.assert.ok(home.byId("workCard").getDomRef().innerText.includes("Nothing to do right now"), "no work for someone who only looks");
			for (const id of ["permitsCard", "occupancyCard", "rentCard", "leasesCard"]) Opa5.assert.ok(home.byId(id).getVisible(), id);
		});
		steps.goTo("#/buildings");
		steps.seeRow("Calamba Logistics Park");
		steps.then(() => {
			const { items } = steps.view("list").getModel("list").getData();
			Opa5.assert.deepEqual([...new Set(items.map((i) => i.companyCode))], ["2000"]);
			Opa5.assert.notOk(steps.component().resources.users, "users are not offered");
			Opa5.assert.notOk(steps.view("list").byId("createButton").getVisible(), "no Create button");
			Opa5.assert.notOk(steps.view("list").byId("uploadButton").getVisible(), "no Upload button");
		});
	});
	opaTest("cannot open a page by typing its address", () => {
		for (const address of ["users", "company-codes", "roles", "roles/new"]) {
			steps.goTo(`#/${address}`);
			steps.see("the start page instead", () => window.location.hash === "#/" || window.location.hash === "" || window.location.hash === "#");
		}
	});
	everyPage(["permits", "permit-types", "offers", "contracts", "spaces", "partners", "charts-of-accounts", "gl-accounts", "profit-centers", "cost-centers", "payment-terms", "tax-codes", "space-types", "measurement-types", "contract-types", "condition-types", "document-templates", "buildings"]);
	opaTest("gets no way to change a record", () => {
		steps.then(() => {
			const page = steps.view("record");
			for (const id of ["editButton", "blockButton"]) Opa5.assert.notOk(page.byId(id).getVisible(), `no ${id}`);
			Opa5.assert.notOk([...page.getDomRef().querySelectorAll("button")].some((b) => b.innerText.trim() === "Add"), "no Add button");
		});
		steps.stop();
	});
});

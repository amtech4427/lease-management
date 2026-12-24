sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/opaQunit", "lease/test/steps", "lease/test/everyPage"], (Opa5, opaTest, steps, everyPage) => {
	"use strict";
	/* global QUnit */

	QUnit.module("Administrator on a phone");
	opaTest("signs in", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
	});
	for (const page of ["", "occupancy", "occupancy/2", "vacancy", "configuration", "reports/1", "reports/1/design", "api-clients"]) {
		opaTest(`fits "${page || "home"}" on the screen`, () => {
			steps.goTo(`#/${page}`);
			steps.see("the page with its data", () => {
				const name = { "": "home", "occupancy/2": "buildingOccupancy", "reports/1": "report", "reports/1/design": "reportBuilder", "api-clients": "erp" }[page] ?? page;
				const data = steps.view(name)?.getModel("list").getData();
				return data && !data.busy && (data.isLoaded || data.on || data.areas?.length || data.hasResult || data.endpoints?.length);
			});
			steps.then(() => Opa5.assert.notOk(document.scrollingElement.scrollWidth > window.innerWidth, "nothing is wider than the screen"));
		});
	}
	everyPage(["permits", "contracts", "buildings", "spaces", "partners", "gl-accounts", "account-determinations", "posting-runs", "journals", "tax-codes", "company-codes", "users", "roles", "workflows", "document-templates", "document-types"]);
	opaTest("fits a lease offer on the screen", () => {
		steps.goTo("#/offers/1");
		steps.see("the offer with its schedule", () => steps.view("offer")?.getModel("schedule").getProperty("/items")?.length > 0 && !steps.view("offer").getModel("view").getProperty("/busy"));
		steps.then(() => Opa5.assert.notOk(document.scrollingElement.scrollWidth > window.innerWidth, "nothing is wider than the screen"));
	});
	opaTest("asks for company codes in a window that fits", () => {
		steps.then(() => steps.component().getModel("session").setProperty("/selection", {}));
		steps.goTo("#/offers");
		steps.see("the window", () => document.querySelector(".sapMDialogOpen")?.innerText.includes("Choose one or more company codes"));
		steps.then(() => { const { left, right } = document.querySelector(".sapMDialogOpen").getBoundingClientRect(); Opa5.assert.ok(left >= 0 && right <= window.innerWidth, "it is not wider than the screen"); });
		steps.showCompanies("1000", "2000");
		steps.see("the choice while the filters are folded", () => { const list = steps.view("list").getModel("list").getData(); return !list.busy && list.items.length > 0 && list.filterSummary === "1000, 2000"; });
	});
	opaTest("shows the menu on request", () => {
		steps.pressId("App", "menuButton");
		steps.see("the menu", () => document.querySelector(".sapTntSideNavigation")?.innerText.includes("Business partners"));
		steps.stop();
	});
});

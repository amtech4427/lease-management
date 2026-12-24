sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const list = () => steps.view("list")?.getModel("list").getData() ?? {};
	const line = (name) => steps.view(name).findAggregatedObjects(true, (c) => c.isA("lease.ui.base.CompanySelection"))[0].getDomRef();

	QUnit.module("Someone with one company code");
	opaTest("is never asked and sees nothing to choose", () => {
		steps.start();
		steps.signIn();
		steps.see("the start page", () => steps.view("home")?.getModel("list").getProperty("/isLoaded"));
		steps.goTo("#/buildings");
		steps.see("the buildings", () => list().heading === "Buildings" && !list().busy && list().items.length > 0);
		steps.then(() => Opa5.assert.notOk(line("list"), "no line above the list"));
		steps.noDialog();
	});

	opaTest("sees occupancy at once", () => {
		steps.goTo("#/occupancy");
		steps.see("occupancy", () => steps.view("occupancy")?.getModel("list").getProperty("/buildings").length > 0);
		steps.then(() => Opa5.assert.notOk(line("occupancy"), "no line above occupancy"));
		steps.noDialog();
	});

	opaTest("starts an offer at once", () => {
		steps.goTo("#/offers");
		steps.see("the offers", () => list().heading === "Lease offers" && !list().busy);
		steps.pressId("List", "createButton");
		steps.see("the page with the company code", () => {
			const offer = steps.view("offer");
			return offer && !offer.getModel("view").getProperty("/busy") && offer.byId("companyCode").getText().startsWith("1000");
		});
		steps.noDialog();
		steps.then(() => steps.view("offer").getController().watchChanges(null));
		steps.stop();
	});
});

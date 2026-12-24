sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */
	const opa = new Opa5();
	const page = (name) => steps.view(name);
	const lease = (name, path) => page(name)?.getModel("lease").getProperty(path);
	const idle = (name) => page(name) && !page(name).getModel("view").getProperty("/busy");
	const partner = () => page("record")?.getModel("rec").getProperty("/name");
	const related = (name) => page(name).findAggregatedObjects(true, (c) => c.isA("sap.m.Table") && c.getModel("related"))[0];
	const pressDocument = (name, text) => {
		steps.see(`${text} among the related documents`, () => related(name)?.getItems().some((i) => i.getDomRef()?.innerText.includes(text) || i.getCells()[0].getText() === text));
		steps.then(() => related(name).getItems().find((i) => i.getCells()[0].getText() === text).firePress());
	};
	let name;

	QUnit.module("Administrator following a lease from record to record");
	opaTest("goes from the list of contracts to the partner", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.goTo("#/contracts");
		steps.see("the contracts", () => page("list")?.getModel("list").getProperty("/items")?.length > 0 && page("list").getModel("list").getProperty("/items/0").contractStatus);
		steps.then(() => {
			const [title] = page("list").findAggregatedObjects(true, (c) => c.isA("sap.m.ObjectIdentifier") && c.getTitleActive());
			name = title.getTitle();
			title.fireTitlePress({ domRef: title.getDomRef() });
		});
		steps.see("the partner", () => partner() === name);
	});

	opaTest("goes on to an offer, its contract and back to the partner", () => {
		pressDocument("record", "Lease offer");
		steps.see("the offer", () => idle("offer") && lease("offer", "/partnerName") === name);
		steps.goTo("#/contracts");
		steps.then(() => opa.iWaitForPromise(fetch("/api/data/contracts?contractStatus=active").then((r) => r.json()).then(({ items }) => { window.location.hash = `#/contracts/${items[0].id}`; name = items[0].name; })));
		steps.see("a contract", () => idle("contract") && lease("contract", "/partnerName") === name);
		pressDocument("contract", "Lease offer");
		steps.see("its offer", () => idle("offer") && lease("offer", "/partnerName") === name && lease("offer", "/status") === "converted");
		pressDocument("offer", "Lease contract");
		steps.see("the contract again", () => idle("contract") && lease("contract", "/partnerName") === name);
		steps.pressId("Contract", "partnerLink");
		steps.see("the partner of the contract", () => partner() === name);
	});

	opaTest("opens a record from a report", () => {
		steps.goTo("#/reports/new/design");
		steps.then(() => opa.iWaitForPromise(fetch("/api/data/reports").then((r) => r.json()).then(async ({ items }) => {
			for (const { id } of items) {
				const { definition } = await fetch(`/api/reports/${id}`).then((r) => r.json());
				if (definition.rows.some((r) => r.field === "contract" || r.field === "partner")) { window.location.hash = `#/reports/${id}`; return; }
			}
			throw new Error("No report about contracts");
		})));
		const link = () => page("report")?.getDomRef()?.querySelector("a.leaseLink");
		steps.see("links in the figures", () => /^#\/(contracts|partners)\/\d+$/.test(link()?.getAttribute("href")));
		steps.then(() => link().click());
		steps.see("the record", () => /^#\/(contracts|partners)\/\d+$/.test(window.location.hash) && (idle("contract") || partner()));
		steps.stop();
	});
});

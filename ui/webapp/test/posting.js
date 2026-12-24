sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/EnterText", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, EnterText, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const opa = new Opa5();
	const data = (page) => steps.view(page)?.getModel("list").getData() ?? {};
	const shows = (page, text) => steps.see(text, () => !data(page).busy && steps.view(page)?.getDomRef()?.innerText.includes(text));
	const openFirst = (viewName) => opa.waitFor({
		viewName, controlType: "sap.m.ColumnListItem", matchers: (row) => row.getType() === "Navigation", success: ([row]) => new Press().executeOn(row), errorMessage: `No journal on ${viewName}`
	});
	const enterReason = (text) => opa.waitFor({ controlType: "sap.m.TextArea", searchOpenDialogs: true, actions: new EnterText({ text }) });
	const remembered = {};

	QUnit.module("Finance officer posting rent");
	opaTest("simulates the current month", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.goTo("#/posting-runs");
		steps.pressId("List", "createButton");
		steps.see("the empty form with their company code", () => data("postingRun").isNew && data("postingRun").companyCodeIdText?.startsWith("1000"));
		steps.then(() => Opa5.assert.notOk(steps.view("postingRun").byId("postButton").getVisible(), "nothing can be posted yet"));
		steps.pressId("PostingRun", "simulateButton");
		shows("postingRun", "410200 – Rental income – retail");
		shows("postingRun", "Northwind Legal Partners");
		shows("postingRun", "earlier payments are not posted");
	});

	opaTest("asks to simulate again after a change", () => {
		steps.then(() => {
			const from = steps.view("postingRun").byId("billedFrom");
			remembered.from = from.getValue();
			from.fireChange({ value: remembered.from, valid: true });
		});
		steps.see("no button to post", () => !steps.view("postingRun").byId("postButton").getVisible() && !data("postingRun").entries.length);
	});

	opaTest("posts it and opens a journal", () => {
		steps.pressId("PostingRun", "simulateButton");
		steps.pressId("PostingRun", "postButton");
		steps.pressInDialog("Post");
		steps.see("the posted run", () => /^PR-\d+$/.test(data("postingRun").code) && !data("postingRun").isNew && data("postingRun").entries.length === 2);
		steps.then(() => { remembered.run = data("postingRun").id; });
		openFirst("PostingRun");
		steps.see("a balanced journal", () => {
			const { lines, isNew } = data("journal");
			const total = (side) => lines.reduce((sum, line) => sum + Math.round(Number(line[side]) * 100), 0);
			return !isNew && lines?.length > 3 && total("debit") === total("credit");
		});
		shows("journal", "Expected withholding");
		shows("journal", "Not exported");
	});

	opaTest("follows the journal to its contract and back", () => {
		steps.pressId("Journal", "contractLink");
		steps.see("a posted payment in the schedule", () => steps.view("contract")?.getModel("schedule").getProperty("/hasPosted"));
		steps.then(() => window.history.back());
		steps.see("the journal", () => window.location.hash.startsWith("#/journals/") && !data("journal").busy);
	});

	opaTest("reverses the journal", () => {
		steps.pressId("Journal", "reverseButton");
		steps.pressInDialog("Reverse");
		steps.see("that a reason is needed", () => document.querySelector(".sapMDialogOpen")?.innerText.includes("Reason"));
		enterReason("Wrong period");
		steps.pressInDialog("Reverse");
		steps.see("the reversal", () => data("journal").journalKind === "reversal" && !data("journal").busy);
		shows("journal", "Wrong period");
		shows("journal", "Not needed");
		steps.noDialog();
	});

	opaTest("exports the rest and records the answer", () => {
		steps.goTo("#/exports/new");
		steps.see("journals to export", () => data("export").canExport && data("export").entries.length > 0);
		steps.pressId("Export", "createButton");
		steps.see("the export", () => /^EX-\d+$/.test(data("export").code) && data("export").status === "sent" && !data("export").busy);
		shows("export", "Load the file into your ERP");
		steps.pressId("Export", "acceptButton");
		steps.pressInDialog("Accepted by ERP");
		steps.see("everything accepted", () => data("export").status === "accepted" && data("export").entries.every((e) => e.erpStatus === "accepted"));
		steps.goTo("#/journals");
		steps.seeRow("Accepted");
		steps.stop();
	});
});

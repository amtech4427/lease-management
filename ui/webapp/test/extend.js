sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const opa = new Opa5();
	const list = () => steps.view("list")?.getModel("list").getData() ?? {};
	const record = () => steps.view("record")?.getModel("view").getData() ?? {};
	const extensions = () => steps.view("record")?.byId("extensionTable")?.getModel("ext").getProperty("/items") ?? [];
	/** Narrows the list with the button above it. */
	const chooseCompany = (code) => {
		steps.then(() => steps.view("list").getController().onChangeCompanies());
		steps.showCompanies(code);
	};
	/** Marks company codes in the dialog and confirms it. */
	const extendTo = (...codes) => {
		opa.waitFor({
			controlType: "sap.m.MultiComboBox", searchOpenDialogs: true,
			success: ([box]) => box.setSelectedKeys(box.getItems().filter((i) => codes.includes(i.getText().slice(0, 4))).map((i) => i.getKey()))
		});
		steps.pressInDialog("Extend");
		steps.noDialog();
	};

	QUnit.module("Client administrator extending records");
	opaTest("starts at Home", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.then(() => Opa5.assert.notOk(document.querySelector(".sapTntToolHeader .sapMSlt"), "no dropdown in the top bar"));
	});

	opaTest("creates a payment term, extends it and withdraws it", () => {
		steps.goTo("#/payment-terms");
		steps.seeRow("NET30");
		steps.pressId("List", "createButton");
		steps.enter("Code", "NET45");
		steps.enter("Name", "Within 45 days");
		steps.enter("Days until due", "45");
		steps.pressInDialog("Create");
		steps.seeTitle("Within 45 days");
		steps.see("that nobody can use it yet", () => record().isUnusable && steps.view("record").byId("unusable").getDomRef());
		steps.pressId("Record", "extendButton");
		extendTo("1000", "2000");
		steps.see("two company codes", () => extensions().length === 2 && !record().isUnusable);
		steps.seeRow("Extended");
		opa.waitFor({ viewName: "Record", controlType: "sap.m.Button", matchers: (b) => b.getTooltip_AsString() === "Withdraw", success: ([button]) => new Press().executeOn(button) });
		steps.pressInDialog("Withdraw");
		steps.see("one company code", () => extensions().length === 1 && extensions()[0].code === "2000");
	});

	opaTest("extends several entries at once from the list", () => {
		steps.goTo("#/payment-terms");
		steps.see("the list", () => list().items?.length >= 4 && !list().busy);
		opa.waitFor({ viewName: "List", id: "extendButton", enabled: false, success: (button) => Opa5.assert.notOk(button.getEnabled(), "nothing chosen yet") });
		steps.then(() => {
			const table = steps.view("list").byId("table");
			table.getItems().filter((i) => i.getBindingContext("list").getProperty("code") === "NET45").forEach((i) => { table.setSelectedItem(i, true, true); });
		});
		steps.pressId("List", "extendButton");
		extendTo("1000", "2000", "3000");
		steps.see("nothing chosen any more", () => !list().busy && list().selectedCount === 0);
		steps.goTo("#/charts-of-accounts/1");
		steps.pressId("Record", "extendAllButton");
		steps.pressInDialog("Cancel");
		steps.noDialog();
	});

	opaTest("creates a partner for a company code, with a warning about a possible duplicate", () => {
		steps.goTo("#/partners");
		steps.seeRow("Dalisay Reyes");
		steps.pressId("List", "createButton");
		steps.enter("Name", "dalisay reyes");
		steps.choose("Partner type", "Person");
		steps.pressInDialog("Create");
		steps.seeError("For company code", "required");
		steps.choose("For company code", "3000 – Sample Retail Centers, Inc.");
		steps.pressInDialog("Create");
		steps.see("the warning", () => document.querySelector(".sapMMessageBoxWarning")?.innerText.includes("P00005"));
		steps.pressInDialog("Create anyway");
		steps.seeTitle("dalisay reyes");
		steps.see("its company code", () => steps.view("record").getModel("parts").getProperty("/partner-companies/items").length === 1 && !record().isUnusable);
		steps.pressId("Record", "deleteButton");
		steps.pressInDialog("Delete");
		steps.see("the list without it", () => list().items?.length === 5 && !list().busy);
	});

	opaTest("finds what is extended to no company code whatever company code was chosen", () => {
		steps.goTo("#/payment-terms");
		steps.see("the list", () => list().items?.length >= 4 && !list().busy);
		chooseCompany("1000");
		steps.pressId("List", "createButton");
		steps.enter("Code", "NET60");
		steps.enter("Name", "Within 60 days");
		steps.enter("Days until due", "60");
		steps.pressInDialog("Create");
		steps.seeTitle("Within 60 days");
		steps.goTo("#/payment-terms");
		steps.see("the list without it", () => !list().busy && list().items.length && !list().items.some((i) => i.code === "NET60") && list().filterSummary.startsWith("1000"));
		steps.then(() => { steps.view("list").getModel("list").setProperty("/filters/notExtended", "true"); steps.view("list").getController().onFilter(); });
		steps.see("only the new one", () => !list().busy && list().items.length === 1 && list().items[0].code === "NET60");
		steps.then(() => steps.view("list").getController().onClear());
		steps.see("what belongs to the company code chosen before", () => !list().busy && list().items.length >= 3 && !list().items.some((i) => i.code === "NET60") && list().filterSummary === "1000");
	});

	opaTest("gives creating, changing and deleting partners separately", () => {
		steps.goTo("#/roles");
		opa.waitFor({ viewName: "List", controlType: "sap.m.ColumnListItem", matchers: (row) => row.getDomRef()?.innerText.includes("LEASING_OFFICER"), success: ([row]) => new Press().executeOn(row) });
		steps.see("the activities for partners", () => {
			const partner = steps.view("role")?.getModel("list").getProperty("/activities")?.find((a) => a.area === "partner");
			return partner?.create && partner.write && !partner.remove;
		});
		steps.stop();
	});
});

sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/EnterText", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, EnterText, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */
	const opa = new Opa5();
	const data = () => steps.view("role")?.getModel("list").getData() ?? {};
	const seeStrip = (text) => steps.see(`the finding "${text}"`, () => steps.view("role").byId("findings").getDomRef()?.innerText.includes(text));
	const row = (area) => steps.view("role").byId("activities").getItems().find((i) => i.getBindingContext("list").getProperty("area") === area);
	const tick = (area, kind) => opa.waitFor({ viewName: "Role", id: "activities", success: () => new Press().executeOn(row(area).getCells().find((c) => c.data("kind") === kind)) });
	const input = (object) => steps.view("role").byId("objects").getItems().find((i) => i.getBindingContext("list").getProperty("object") === object).getItems()[1];
	const tokens = (object) => input(object).getTokens().map((t) => t.getText());
	/** Types into the field of an object and chooses the entry it offers. */
	const add = (object, search, text) => {
		opa.waitFor({ viewName: "Role", id: "objects", success: () => new EnterText({ text: search, keepFocus: true }).executeOn(input(object)) });
		opa.waitFor({
			controlType: "sap.m.StandardListItem", searchOpenDialogs: true, matchers: (item) => item.getTitle() === text,
			actions: new Press(), errorMessage: `"${text}" is not offered`
		});
		steps.see(`${text} is chosen`, () => tokens(object).includes(text));
	};

	QUnit.module("Administrator designing a role");
	opaTest("finds company codes and roles in the configuration, not in the menu", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.pressId("App", "configurationButton");
		steps.see("the areas", () => steps.view("configuration")?.getModel("list").getData().areas?.map((a) => a.key).join() === "enterprise,leasing,property,finance,access");
		opa.waitFor({ viewName: "Configuration", controlType: "sap.f.cards.Header", matchers: (h) => h.getTitle() === "Company codes", actions: new Press() });
		steps.seeRow("Sample Properties, Inc.");
		steps.pressId("App", "configurationButton");
		opa.waitFor({ viewName: "Configuration", controlType: "sap.f.cards.Header", matchers: (h) => h.getTitle() === "Roles", actions: new Press() });
		steps.seeRow("ADMIN");
	});

	opaTest("starts a role with everything allowed as *", () => {
		steps.pressId("List", "createButton");
		steps.see("the new role", () => data().isNew && !data().busy && data().objects.length === 5);
		steps.then(() => Opa5.assert.deepEqual(["company_code", "building", "space", "contract_type", "permit_type"].map(tokens), Array(5).fill(["* (all)"])));
		steps.enter("Code", "north", false);
		steps.enter("Name", "Leasing, one building", false);
		tick("offer", "write");
		steps.see("whoever changes also sees", () => data().activities.find((a) => a.area === "offer").read);
	});

	opaTest("says what does not work together, and does not save it", () => {
		steps.pressId("Role", "checkButton");
		seeStrip("Preparing offers needs a tenant to choose");
		add("company_code", "1000", "1000 – Sample Properties, Inc.");
		steps.then(() => Opa5.assert.deepEqual(tokens("company_code"), ["1000 – Sample Properties, Inc."], "the entry replaces *"));
		add("company_code", "2000", "2000 – Sample Industrial Estates Corp.");
		steps.pressId("Role", "saveButton");
		steps.pressInDialog("Close");
		steps.then(() => Opa5.assert.ok(data().isNew && data().findings.some((f) => f.type === "Error"), "not saved"));
		steps.then(() => Opa5.assert.ok(data().findings.every((f) => !f.text.startsWith("undefined")), "findings say where"));
	});

	opaTest("saves after a warning was seen", () => {
		for (const area of ["partner", "building", "contract", "rent", "deposit", "rate"]) tick(area, "read");
		add("building", "Fort", "BGC-01 – Fort Terraces");
		steps.pressId("Role", "saveButton");
		steps.pressInDialog("Save anyway");
		steps.see("the saved role", () => !data().isNew && data().code === "NORTH" && data().title === "Leasing, one building" && data().changes.length === 1);
		steps.then(() => Opa5.assert.deepEqual(tokens("building"), ["BGC-01 – Fort Terraces"]));
	});

	opaTest("takes * by typing it, and asks before losing it", () => {
		opa.waitFor({ viewName: "Role", id: "objects", success: () => new EnterText({ text: "*", pressEnterKey: true }).executeOn(input("building")) });
		steps.see("* instead of the building", () => tokens("building").join() === "* (all)");
		steps.pressId("App", "configurationButton");
		steps.pressInDialog("Keep editing");
		steps.pressId("Role", "checkButton");
		steps.see("no findings", () => data().isChecked && data().findings.length === 0);
		steps.pressId("Role", "saveButton");
		steps.see("the change in the history", () => data().changes.length === 2 && data().changes[0].changesText.includes("Building: BGC-01 – Fort Terraces → *"));
	});

	opaTest("copies a role and deletes it", () => {
		steps.pressId("Role", "copyButton");
		steps.see("a copy without code", () => data().isNew && !data().busy && data().code === "" && data().activities.find((a) => a.area === "offer").write);
		steps.goTo("#/roles");
		opa.waitFor({ controlType: "sap.m.ColumnListItem", matchers: (r) => r.getDomRef()?.innerText.includes("NORTH"), actions: new Press() });
		steps.see("the role", () => data().code === "NORTH" && !data().busy);
		steps.pressId("Role", "deleteButton");
		steps.pressInDialog("Delete");
		steps.see("the list without it", () => { const list = steps.view("list").getModel("list").getData(); return !list.busy && list.items.length > 0 && !list.items.some((i) => i.code === "NORTH"); });
	});

	opaTest("keeps the administrator role as it is", () => {
		opa.waitFor({ controlType: "sap.m.ColumnListItem", matchers: (r) => r.getDomRef()?.innerText.includes("ADMIN"), actions: new Press() });
		steps.see("the fixed role", () => data().code === "ADMIN" && !data().busy && steps.view("role").byId("fixedHint").getVisible());
		steps.then(() => Opa5.assert.notOk(steps.view("role").byId("saveButton").getVisible(), "no Save"));
		steps.stop();
	});
});

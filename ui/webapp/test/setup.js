sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/EnterText", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, EnterText, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const opa = new Opa5();
	const data = (page) => steps.view(page)?.getModel("list").getData() ?? {};
	const editor = () => steps.view("template").byId("editor");
	const offered = () => [...editor().getDomRef("list").children].map((row) => row.querySelector("code").textContent);
	const preview = () => steps.view("template").byId("preview").getDomRef()?.querySelector("iframe")?.contentDocument?.body?.innerText ?? "";
	const openRow = (text) => opa.waitFor({ controlType: "sap.m.ColumnListItem", matchers: (row) => row.getDomRef()?.innerText.includes(text), success: ([row]) => new Press().executeOn(row), errorMessage: `No row ${text}` });
	/** Types at the end of the text, as the keyboard would. */
	const type = (text) => steps.then(() => {
		const field = editor().text();
		field.focus();
		field.setSelectionRange(field.value.length, field.value.length);
		field.setRangeText(text, field.value.length, field.value.length, "end");
		field.dispatchEvent(new InputEvent("input", { bubbles: true }));
	});
	const key = (name, more = {}) => steps.then(() => editor().text().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...more })));

	QUnit.module("Administrator setting things up");
	opaTest("opens a template beside its preview", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.goTo("#/document-templates");
		openRow("Standard offer letter");
		steps.see("the finished document with example data", () => data("template").title === "Standard offer letter" && /made-up data/.test(preview()));
		steps.then(() => Opa5.assert.strictEqual(data("template").problems.length, 0, "nothing to correct"));
		steps.then(() => Opa5.assert.strictEqual(editor().getDomRef("text").spellcheck, false, "the browser does not underline fields as misspelled"));
	});
	opaTest("suggests fields while typing, by name and by label", () => {
		type("\n\nKind regards to {{partner.c");
		steps.see("the fitting field", () => !editor().getDomRef("list").hidden && offered()[0] === "partner.contact");
		key("Enter");
		steps.see("the field in the text", () => editor().getValue().endsWith("Kind regards to {{partner.contact}}") && editor().getDomRef("list").hidden);
		type(" at {{");
		steps.see("every field", () => offered().length === data("template").fields.length);
		key("ArrowDown"); key("ArrowUp"); key("Escape");
		steps.see("no list", () => editor().getDomRef("list").hidden);
		type("tenant a");
		key(" ", { ctrlKey: true });
		steps.then(() => Opa5.assert.ok(!editor().getDomRef("list").hidden, "opens with Ctrl+Space"));
		key("Escape");
		steps.see("the new sentence in the preview", () => preview().includes("Kind regards to"));
	});
	opaTest("points out a wrong field and corrects it", () => {
		steps.then(() => { const text = editor().text(); text.value = text.value.replace(/ at \{\{tenant a$/, ""); text.dispatchEvent(new InputEvent("input", { bubbles: true })); });
		type(" {{partner.nam}}");
		steps.see("what is wrong", () => data("template").problems[0]?.suggestion === "{{partner.name}}" && editor().getDomRef("marks").querySelector(".leaseMarkWrong"));
		opa.waitFor({ viewName: "Template", controlType: "sap.m.Link", matchers: (l) => l.getText() === "Use {{partner.name}}", actions: new Press() });
		steps.see("the right field", () => data("template").problems.length === 0 && data("template").body.endsWith("{{partner.contact}} {{partner.name}}"));
	});
	opaTest("inserts a table on its own line from the list of fields", () => {
		steps.then(() => { steps.view("template").getModel("list").setProperty("/side", "fields"); });
		opa.waitFor({ viewName: "Template", id: "search", actions: new EnterText({ text: "table of sp" }) });
		opa.waitFor({ viewName: "Template", controlType: "sap.m.StandardListItem", matchers: (i) => i.getTitle() === "Table of spaces", success: ([i]) => new Press().executeOn(i) });
		steps.see("the table", () => data("template").body.endsWith("\n\n{{spaces}}") && data("template").problems.length === 0);
	});
	opaTest("asks before losing the text, then saves it", () => {
		steps.pressId("App", "configurationButton");
		steps.pressInDialog("Keep editing");
		steps.pressId("Template", "saveButton");
		steps.see("the change in the history", () => data("template").changes.length > 0 && !data("template").busy && !steps.component().hasUnsavedChanges?.());
		steps.pressId("Template", "copyButton");
		steps.see("a copy without a name", () => data("template").isNew && data("template").name === "" && data("template").body.includes("{{spaces}}"));
		steps.pressId("App", "configurationButton");
		steps.pressInDialog("Discard");
		opa.waitFor({ viewName: "Configuration", controlType: "sap.f.cards.Header", matchers: (h) => h.getTitle() === "Document types", success: ([header]) => new Press().executeOn(header) });
	});

	opaTest("adds a document type", () => {
		steps.seeRow("Signed copy");
		steps.pressId("List", "createButton");
		steps.enter("Code", "insurance");
		steps.enter("Name", "Insurance policy");
		steps.field("Contracts", (box) => new Press().executeOn(box));
		steps.pressInDialog("Create");
		steps.seeTitle("Insurance policy");
		steps.pressId("Record", "extendButton");
		opa.waitFor({ controlType: "sap.m.MultiComboBox", searchOpenDialogs: true, success: ([box]) => box.setSelectedKeys(box.getItems().map((i) => i.getKey())) });
		steps.pressInDialog("Extend");
		steps.see("its company codes", () => steps.view("record").byId("extensionTable").getModel("ext").getProperty("/items").length === 3);
		steps.goTo("#/contracts/1");
		steps.see("the contract", () => steps.view("contract")?.getModel("lease").getProperty("/code"));
		steps.pressId("Contract", "addDocument");
		opa.waitFor({ controlType: "sap.m.Select", searchOpenDialogs: true, matchers: (s) => s.getItems().some((i) => i.getText() === "Insurance policy"), success: () => Opa5.assert.ok(true, "it can be chosen for a contract") });
		steps.pressInDialog("Cancel");
	});

	opaTest("finds a business partner in a search dialog of a form", () => {
		steps.goTo("#/permits");
		steps.goTo("#/contracts");
		steps.see("the filter", () => data("list").items?.length > 0 && !data("list").busy);
		opa.waitFor({ viewName: "List", controlType: "lease.ui.base.LookupInput", success: ([input]) => input.fireValueHelpRequest() });
		opa.waitFor({ controlType: "sap.m.SearchField", searchOpenDialogs: true, actions: new EnterText({ text: "no such partner" }) });
		opa.waitFor({ controlType: "sap.m.Table", searchOpenDialogs: true, matchers: (table) => table.getItems().length === 0 && table.getDomRef().innerText.includes("Nothing found"), success: () => Opa5.assert.ok(true, "says that nothing fits") });
		steps.pressInDialog("Cancel");
		steps.noDialog();
	});

	opaTest("shows the API library on the page of the ERP access", () => {
		steps.goTo("#/api-clients");
		steps.see("the calls", () => data("erp").endpoints?.length > 10 && !data("erp").busy);
		steps.then(() => {
			const answers = data("erp").endpoints.find((e) => e.path.endsWith("/answers"));
			Opa5.assert.ok(answers.example.includes("Bearer YOUR_TOKEN") && answers.body.some((f) => f.name === "answers[].accepted" || f.name === "answers.accepted"), JSON.stringify(answers.body.map((f) => f.name)));
			Opa5.assert.ok(data("erp").endpoints.every((e) => !/undefined|NaN/.test(JSON.stringify(e))), "every call is complete");
		});
		opa.waitFor({ viewName: "Erp", id: "search", actions: new EnterText({ text: "answers" }) });
		opa.waitFor({ viewName: "Erp", controlType: "sap.m.Panel", success: ([panel]) => { panel.setExpanded(true); } });
		steps.see("its example", () => steps.view("erp").getDomRef().innerText.includes("curl -X POST"));
	});
	opaTest("works without an ERP, and connects it again", () => {
		steps.pressId("Erp", "erpEnabled");
		steps.pressId("Erp", "saveButton");
		steps.pressInDialog("Switch off");
		const menu = () => document.querySelector(".sapTntSideNavigation").innerText;
		steps.see("no exports in the menu", () => !data("erp").erpEnabled && !data("erp").busy && !steps.component().resources.exports && !menu().includes("Exports"));
		steps.goTo("#/journals");
		steps.see("journals without the ERP", () => data("list").items && !data("list").busy && !steps.view("list").getDomRef().innerText.includes("ERP"));
		steps.goTo("#/api-clients");
		steps.see("the page", () => data("erp").saved?.erpEnabled === false && !data("erp").busy);
		steps.pressId("Erp", "erpEnabled");
		steps.pressId("Erp", "saveButton");
		steps.see("exports are back", () => steps.component().resources.exports && menu().includes("Exports"));
		steps.stop();
	});
});

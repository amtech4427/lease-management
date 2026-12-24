sap.ui.define([
	"sap/ui/test/Opa5",
	"sap/ui/test/actions/EnterText",
	"sap/ui/test/actions/Press",
	"sap/ui/test/opaQunit"
], (Opa5, EnterText, Press) => {
	"use strict";

	Opa5.extendConfig({ autoWait: true, timeout: 10, viewNamespace: "lease.ui.view.", asyncPolling: true });
	const opa = new Opa5();
	const texts = () => sap.ui.require("sap/ui/core/Component").getComponentById("lease").getModel("i18n").getResourceBundle();

	/** Steps in the words of the person using the screens. Fields are found by their label. */
	const steps = {
		text: (key, args) => texts().getText(key, args),
		component: () => sap.ui.require("sap/ui/core/Component").getComponentById("lease"),

		start: () => opa.iStartMyUIComponent({ componentConfig: { name: "lease.ui", id: "lease" }, hash: "" }),
		signIn() {
			opa.waitFor({ viewName: "Login", id: "email", actions: new EnterText({ text: window.testUser.email }) });
			opa.waitFor({ viewName: "Login", id: "password", actions: new EnterText({ text: window.testUser.password }) });
			opa.waitFor({ viewName: "Login", id: "signIn", actions: new Press() });
		},

		goTo: (hash) => opa.waitFor({ success: () => { window.location.hash = hash; } }),
		pressId: (viewName, id) => opa.waitFor({ viewName, id, actions: new Press(), errorMessage: `Could not press ${id}` }),
		pressInDialog: (text) => opa.waitFor({
			controlType: "sap.m.Button", searchOpenDialogs: true, matchers: (b) => b.getText() === text, actions: new Press(), errorMessage: `No button "${text}" in the dialog`
		}),
		pressButton: (text, inDialog = false) => opa.waitFor({
			controlType: "sap.m.Button", searchOpenDialogs: inDialog, matchers: (b) => b.getText() === text || b.getTooltip_AsString() === text,
			success: (buttons) => new Press().executeOn(buttons[0]), errorMessage: `No button "${text}"`
		}),

		/** Finds the entry field behind a label and passes it to `use`. */
		field(label, use, inDialog = true) {
			opa.waitFor({
				controlType: "sap.m.Label", searchOpenDialogs: inDialog,
				// A matcher that returns an object would replace the control, so this answers yes or no.
				matchers: (l) => l.getText() === label && l.getParent().isA("sap.ui.layout.form.FormElement") && Boolean(l.getParent().getFields()[0]?.getDomRef()),
				success: (labels) => use(labels[0].getParent().getFields()[0]), errorMessage: `No field "${label}"`
			});
		},
		enter: (label, text, inDialog) => steps.field(label, (control) => new EnterText({ text }).executeOn(control), inDialog),
		choose: (label, text, inDialog) => steps.field(label, (control) => {
			const item = control.getItems().find((i) => i.getText() === text);
			Opa5.assert.ok(item, `"${text}" can be chosen for ${label}`);
			if (!item) return;
			control.setSelectedItem(item);
			control.fireChange({ selectedItem: item, value: text });
		}, inDialog),

		/** Finds an entry in a search dialog and chooses it. */
		lookUp(label, search, text, inDialog) {
			steps.field(label, (control) => control.fireValueHelpRequest(), inDialog);
			const title = texts().getText("lookupTitle", [label]);
			opa.waitFor({ controlType: "sap.m.SearchField", searchOpenDialogs: true, matchers: (f) => f.getParent().getParent().getTitle?.() === title, actions: new EnterText({ text: search }), errorMessage: `No search dialog for ${label}` });
			opa.waitFor({
				controlType: "sap.m.ColumnListItem", searchOpenDialogs: true, matchers: (row) => row.getDomRef()?.innerText.includes(text),
				success: ([row]) => new Press().executeOn(row), errorMessage: `"${text}" was not found`
			});
			steps.field(label, (control) => Opa5.assert.ok(control.getValue().includes(text), `${label} is ${text}`), inDialog);
		},

		see(description, check, options = {}) {
			opa.waitFor({ ...options, check, success: () => Opa5.assert.ok(true, description), errorMessage: `Not seen: ${description}` });
		},
		seeTitle: (title) => steps.see(`title ${title}`, () => steps.view("record")?.getModel("view").getProperty("/title") === title),
		seeRow: (text) => opa.waitFor({
			controlType: "sap.m.ColumnListItem", matchers: (row) => row.getDomRef()?.innerText.includes(text),
			success: () => Opa5.assert.ok(true, `row with ${text}`), errorMessage: `No row with "${text}"`
		}),
		/** The start page with its cards, after signing in. */
		seeHome() {
			steps.see("the start page", () => {
				const home = steps.view("home")?.getModel("list").getData();
				return home?.isLoaded && !home.busy;
			});
			steps.then(() => steps.showAllCompanies());
		},
		/** As if every page had been opened before with all company codes. The suite "company" has the window itself. */
		showAllCompanies() {
			const pages = ["occupancy", "vacancy", "reports", ...Object.keys(steps.component().resources).map((name) => `list-${name}`)];
			steps.component().getModel("session").setProperty("/selection", Object.fromEntries(pages.map((page) => [page, "all"])));
		},
		/** Answers the window for one company code. */
		chooseCompany(code) {
			opa.waitFor({
				controlType: "sap.m.StandardListItem", searchOpenDialogs: true, matchers: (item) => item.getTitle().startsWith(code),
				success: ([item]) => new Press().executeOn(item), errorMessage: `Company code ${code} cannot be chosen`
			});
		},
		/** Ticks entries in the window for several company codes, by the start of their text, and shows them. */
		showCompanies(...codes) {
			for (const code of codes) steps.tickCompany(code);
			steps.pressInDialog("Show");
			steps.noDialog();
		},
		tickCompany: (code) => opa.waitFor({
			controlType: "sap.m.StandardListItem", searchOpenDialogs: true, matchers: (item) => item.getTitle().startsWith(code),
			success: ([item]) => new Press().executeOn(item.getMultiSelectControl()), errorMessage: `Company code ${code} cannot be ticked`
		}),
		seeError: (label, text, inDialog) => steps.field(label, (control) => Opa5.assert.ok(control.getValueState() === "Error" && control.getValueStateText().includes(text), `${label}: ${text}`), inDialog),
		noDialog: () => steps.see("no dialog left open", () => !document.querySelector(".sapMDialogOpen")),

		view: (id) => sap.ui.require("sap/ui/core/Element").getElementById(`lease---app--content`)?.getPages().find((p) => p.getId().endsWith(id)),
		then: (work) => opa.waitFor({ success: work }),
		fetchJson: (path) => opa.iWaitForPromise(fetch(path).then((r) => r.json())),
		stop: () => opa.iTeardownMyApp()
	};
	return steps;
});

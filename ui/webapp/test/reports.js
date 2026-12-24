sap.ui.define([
	"sap/ui/test/Opa5", "sap/ui/test/actions/Drag", "sap/ui/test/actions/Drop", "sap/ui/test/actions/EnterText", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"
], (Opa5, Drag, Drop, EnterText, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const opa = new Opa5();
	const builder = () => steps.view("reportBuilder");
	const data = (page = "reportBuilder") => steps.view(page)?.getModel("list").getData() ?? {};
	const inZone = (name) => (data()[name] ?? []).map((item) => item.field);
	const figures = (page = "reportBuilder") => (data(page).isRunning ? "" : steps.view(page)?.byId("figures")?.getDomRef()?.innerText ?? "");
	const titled = (title) => (item) => item.getTitle() === title && Boolean(item.getDomRef());
	const drag = (listId, title) => opa.waitFor({ viewName: "ReportBuilder", controlType: "sap.m.StandardListItem", matchers: (item) => item.getParent().getId().endsWith(listId) && titled(title)(item), actions: new Drag(), errorMessage: `Cannot drag ${title}` });
	const dropOn = (zone) => opa.waitFor({ viewName: "ReportBuilder", id: `zone_${zone}`, actions: new Drop(), errorMessage: `Cannot drop on ${zone}` });
	const dropBefore = (zone, title) => opa.waitFor({
		viewName: "ReportBuilder", controlType: "sap.m.StandardListItem", matchers: (item) => item.getParent().getId().endsWith(`zone_${zone}`) && titled(title)(item), actions: new Drop({ before: true })
	});
	const see = (zone, fields) => steps.see(`${zone}: ${fields.join(", ")}`, () => inZone(zone).join() === fields.join());
	const pressItem = (viewName, controlType, matcher) => opa.waitFor({ viewName, controlType, matchers: matcher, success: ([item]) => new Press().executeOn(item), errorMessage: `No such ${controlType} on ${viewName}` });
	const setSelect = (key) => opa.waitFor({
		controlType: "sap.m.Select", searchOpenDialogs: true, matchers: (select) => Boolean(select.getItemByKey(key)),
		success: ([select]) => { select.setSelectedKey(key); select.fireChange({ selectedItem: select.getSelectedItem() }); }
	});
	const number = (text) => Number(text.replace(/,/g, ""));

	QUnit.module("Finance and the new places of things");
	opaTest("finds master data, transactions and reports in the menu, in this order", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.then(() => {
			const groups = sap.ui.require("sap/ui/core/Element").getElementById("lease---app--navigationList").getItems().filter((i) => i.isA("sap.tnt.NavigationListGroup"));
			Opa5.assert.deepEqual(groups.map((g) => g.getText()), ["Master data", "Transactional data", "Reporting"]);
			const keys = groups.flatMap((g) => g.getItems().map((i) => i.getKey()));
			Opa5.assert.ok(keys.includes("buildings") && keys.includes("reports") && keys.includes("reportBuilder"), "buildings, reports and the report builder are there");
			Opa5.assert.notOk(keys.includes("company-codes") || keys.includes("document-templates") || keys.includes("account-determinations"), "setup is not");
		});
	});
	opaTest("reaches the setup through the gear", () => {
		steps.pressId("App", "configurationButton");
		steps.see("the areas", () => data("configuration").areas?.map((a) => a.key).join() === "leasing,property,finance");
		steps.then(() => {
			const selected = document.querySelectorAll(".sapTntSideNavigation .sapTntNLISelected");
			Opa5.assert.strictEqual(selected.length, 0, "no menu entry is marked");
		});
		pressItem("Configuration", "sap.f.cards.Header", (h) => h.getTitle() === "Account assignment");
		steps.see("the list with a way back", () => steps.view("list")?.byId("breadcrumbs").getVisible() && data("list").items?.length > 0);
		pressItem("List", "sap.m.Link", (l) => l.getText() === "Configuration");
		opa.waitFor({ controlType: "sap.tnt.NavigationListItem", matchers: (i) => i.getKey() === "reportBuilder", success: ([item]) => new Press().executeOn(item) });
		steps.see("the subjects", () => data().sources?.length === 6 && data().saved.length === 7);
	});

	opaTest("drags a report together", () => {
		pressItem("ReportBuilder", "sap.f.cards.Header", (h) => h.getTitle() === "Payment schedule");
		drag("palette", "Tenant"); dropOn("rows"); see("rows", ["partner"]);
		drag("palette", "Net"); dropOn("values"); see("values", ["net"]);
		steps.see("the figures", () => figures().includes("Bayanihan") && figures().includes("Amounts") === false && data().note === "Amounts in PHP");
		steps.then(() => Opa5.assert.deepEqual([inZone("rows"), inZone("values")], [["partner"], ["net"]], "each drop counts once"));
		steps.then(() => { window.netTotal = figures().trim().split(/\s/).pop(); Opa5.assert.ok(number(window.netTotal) > 0, `total ${window.netTotal}`); });
		drag("palette", "Billing date"); dropOn("across"); see("across", ["billingDate"]);
		steps.see("a column for each month", () => data().content?.heads[0].length > 12);
		pressItem("ReportBuilder", "sap.m.StandardListItem", (i) => i.getParent().getId().endsWith("zone_across"));
		setSelect("year");
		steps.pressInDialog("Close");
		steps.see("a column for each year and the same total", () => /\b2027\b/.test(figures()) && figures().trim().split(/\s/).pop() === window.netTotal);
	});
	opaTest("moves fields, and refuses what makes no sense", () => {
		drag("palette", "Contract"); dropBefore("rows", "Tenant"); see("rows", ["contract", "partner"]);
		drag("zone_rows", "Contract"); dropOn("rows"); see("rows", ["partner", "contract"]);
		drag("palette", "Net"); dropOn("rows"); see("rows", ["partner", "contract"]);
		drag("palette", "Tenant"); dropOn("rows"); see("rows", ["partner", "contract"]);
		drag("zone_rows", "Contract"); dropOn("across"); see("across", ["contract"]); see("rows", ["partner"]);
		opa.waitFor({ viewName: "ReportBuilder", controlType: "sap.m.StandardListItem", matchers: (i) => i.getParent().getId().endsWith("zone_across"), actions: new Drag() });
		opa.waitFor({ viewName: "ReportBuilder", id: "palette", actions: new Drop() });
		see("across", []);
	});
	opaTest("does the same without dragging", () => {
		pressItem("ReportBuilder", "sap.m.StandardListItem", (i) => i.getParent().getId().endsWith("palette") && i.getTitle() === "Purpose");
		steps.pressInDialog("Add to filters");
		see("filters", ["conditionKind"]);
		pressItem("ReportBuilder", "sap.m.StandardListItem", (i) => i.getParent().getId().endsWith("zone_filters"));
		opa.waitFor({ controlType: "sap.m.MultiComboBox", searchOpenDialogs: true, success: ([box]) => { box.setSelectedKeys(["rent"]); box.fireSelectionFinish({ selectedItems: box.getSelectedItems() }); } });
		steps.pressInDialog("Close");
		steps.see("less than before", () => figures() && number(figures().trim().split(/\s/).pop()) < number(window.netTotal) && data().filters[0].values[0] === "rent");
		pressItem("ReportBuilder", "sap.m.StandardListItem", (i) => i.getParent().getId().endsWith("palette") && i.getTitle() === "Contract");
		steps.pressInDialog("Add to rows");
		see("rows", ["partner", "contract"]);
		opa.waitFor({ viewName: "ReportBuilder", id: "subtotals", actions: new Press() });
		steps.see("subtotals", () => figures().includes("Total: "));
	});
	opaTest("saves the report and opens it", () => {
		steps.pressId("ReportBuilder", "saveButton");
		steps.pressInDialog("Save");
		opa.waitFor({ controlType: "sap.m.Input", searchOpenDialogs: true, matchers: (i) => i.getValueState() === "Error", success: ([i]) => new EnterText({ text: "Rent by tenant" }).executeOn(i) });
		steps.pressInDialog("Save");
		steps.noDialog();
		steps.see("its own address", () => /reports\/\d+\/design$/.test(window.location.hash) && data().heading === "Rent by tenant");
		steps.pressId("ReportBuilder", "openButton");
		steps.see("the report with its figures and filter", () => figures("report").includes("Total: ") && steps.view("report").byId("filters").getItems().length === 1);
		steps.see("in the list", () => { window.location.hash = "#/reports"; return data("list").items?.some((r) => r.name === "Rent by tenant"); });
	});
	opaTest("changes a filter for a look, then deletes the report", () => {
		steps.seeRow("Rent by tenant");
		opa.waitFor({ controlType: "sap.m.ColumnListItem", matchers: (row) => row.getDomRef()?.innerText.includes("Rent by tenant"), success: ([row]) => new Press().executeOn(row) });
		steps.see("the figures", () => figures("report").includes("Total: "));
		steps.pressId("Report", "deleteButton");
		steps.pressInDialog("Delete");
		steps.see("gone from the list", () => window.location.hash === "#/reports" && !data("list").busy && data("list").items.length === 7);
	});
	for (const name of ["Rent by month", "Expected collections", "Rent roll", "Income by month", "Account totals", "Output tax", "Area by building"]) {
		opaTest(`opens "${name}"`, () => {
			opa.waitFor({ controlType: "sap.m.ColumnListItem", matchers: (row) => row.getDomRef()?.innerText.includes(name), success: ([row]) => new Press().executeOn(row) });
			steps.see("figures under its name", () => data("report").name === name && figures("report").length > 30);
			steps.then(() => Opa5.assert.notOk(document.scrollingElement.scrollWidth > window.innerWidth, "nothing is wider than the screen"));
			steps.goTo("#/reports");
		});
	}
	opaTest("asks before losing a layout", () => {
		steps.goTo("#/reports/1/design");
		steps.see("the saved layout", () => inZone("rows").length === 2 && builder().byId("figures").getDomRef());
		drag("palette", "Tax"); dropOn("values"); see("values", ["net", "tax"]);
		steps.pressId("App", "configurationButton");
		steps.pressInDialog("Keep editing");
		see("values", ["net", "tax"]);
		steps.pressId("App", "configurationButton");
		steps.pressInDialog("Discard");
		steps.see("the configuration", () => window.location.hash === "#/configuration");
		steps.stop();
	});
});

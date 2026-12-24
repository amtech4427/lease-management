sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const list = () => steps.view("list")?.getModel("list").getData() ?? {};
	const page = (name) => steps.view(name)?.getModel("list").getData() ?? {};
	const codes = (rows) => [...new Set((rows ?? []).map((r) => r.companyCode ?? r.companyCodeIdText?.slice(0, 4)))].sort().join();
	const line = (name) => steps.view(name)?.findAggregatedObjects(true, (c) => c.isA("lease.ui.base.CompanySelection"))[0]?.getDomRef()?.innerText ?? "";
	const titles = () => [...document.querySelectorAll(".sapMDialogOpen .sapMSLITitleOnly, .sapMDialogOpen .sapMSLITitle")].map((e) => e.innerText);
	const ticked = () => [...document.querySelectorAll(".sapMDialogOpen .sapMLIBSelected")].map((e) => e.innerText.trim().slice(0, 4).trim()).join();
	const window_ = (text, check = () => true) => steps.see(text, () => titles().length > 1 && check());
	const hash = (text) => steps.see(`address ${text}`, () => window.location.hash.replace(/^#\/?/, "") === text);
	/** Chooses an entry of the menu, as someone would. */
	const menu = (key) => steps.then(() => {
		const app = sap.ui.require("sap/ui/core/Element").getElementById("lease---app");
		const item = app.byId("navigationList").getItems().flatMap((i) => [i, ...i.getItems()]).find((i) => i.getKey?.() === key);
		app.byId("navigation").fireItemSelect({ item });
	});
	const buildings = (wanted) => steps.see(`the buildings of ${wanted}`, () => !list().busy && list().heading === "Buildings" && codes(list().items) === wanted);

	QUnit.module("Company codes of lists");
	opaTest("Home shows everything and offers nothing to choose", () => {
		steps.start();
		steps.signIn();
		steps.see("the start page", () => page("home").isLoaded && !page("home").busy);
		steps.then(() => Opa5.assert.strictEqual(line("home"), "", "no company code on Home"));
	});

	opaTest("a list asks, with nothing ticked, and shows what was chosen", () => {
		menu("buildings");
		window_("the window", () => ticked() === "" && titles()[0] === "All company codes" && titles().length === 4);
		steps.then(() => {
			const show = steps.view("list").findAggregatedObjects(true, (c) => c.isA("sap.m.Button") && c.getText() === "Show")[0];
			Opa5.assert.notOk(show.getEnabled(), "nothing chosen, nothing to show");
			Opa5.assert.strictEqual(list().items.length, 0, "nothing loaded yet");
		});
		steps.showCompanies("1000", "3000");
		buildings("1000,3000");
		steps.see("the line above the list", () => line("list").includes("1000, 3000"));
		steps.then(() => Opa5.assert.strictEqual(list().filterSummary, "1000, 3000", "also while the filters are folded"));
	});

	opaTest("each page keeps its own choice", () => {
		menu("spaces");
		window_("the window of another list", () => ticked() === "");
		steps.showCompanies("All");
		steps.see("all spaces", () => list().heading === "Spaces" && !list().busy && list().items.length > 20 && line("list").includes("All company codes"));
		steps.then(() => window.history.back());
		buildings("1000,3000");
		steps.noDialog();
	});

	opaTest("the filters of a list offer what belongs to its company codes", () => {
		const offered = () => list().options?.buildingId ?? [];
		menu("spaces");
		window_("the window", () => ticked() === "All");
		steps.showCompanies("2000");
		steps.see("the buildings of 2000", () => !list().busy && offered().length > 0 && offered().length < 4);
		steps.then(() => { window.chosenBuilding = offered()[0]; steps.view("list").getModel("list").setProperty("/filters/buildingId", offered()[0].key); steps.view("list").getController().onFilter(); });
		menu("spaces");
		steps.tickCompany("2000");
		steps.showCompanies("3000");
		steps.see("nothing, and why", () => !list().busy && list().items.length === 0 && offered().some((o) => o.key === window.chosenBuilding.key) && list().filterSummary.includes(window.chosenBuilding.text));
		steps.then(() => steps.view("list").getController().onClear());
		steps.goTo("#/buildings");
	});

	opaTest("the menu asks again, also on the page that is open", () => {
		menu("buildings");
		window_("the last choice ticked", () => ticked() === "1000,3000");
		steps.pressInDialog("Cancel");
		steps.noDialog();
		buildings("1000,3000");
		menu("buildings");
		window_("the window again", () => ticked() === "1000,3000");
		steps.tickCompany("All");
		steps.see("all instead of single ones", () => ticked() === "All");
		steps.tickCompany("2000");
		steps.see("a single one instead of all", () => ticked() === "2000");
		steps.pressInDialog("Show");
		buildings("2000");
	});

	opaTest("clearing the filters keeps the company codes", () => {
		steps.then(() => { steps.view("list").getModel("list").setProperty("/filters/search", "nothing like this"); steps.view("list").getController().onFilter(); });
		steps.see("an empty list", () => !list().busy && list().items.length === 0);
		steps.then(() => steps.view("list").getController().onClear());
		buildings("2000");
		steps.pressId("List", "createButton");
		steps.field("Company code", (control) => Opa5.assert.strictEqual(control.getSelectedItem()?.getText().slice(0, 4), "2000", "filled in, because it is the only one chosen"));
		steps.pressInDialog("Cancel");
		steps.noDialog();
	});

	opaTest("closing the first question leads Home, and going elsewhere closes it", () => {
		menu("occupancy");
		window_("the window");
		steps.pressInDialog("Cancel");
		hash("");
		menu("vacancy");
		window_("the window");
		steps.goTo("#/buildings");
		buildings("2000");
		steps.noDialog();
		menu("contracts");
		window_("the window of a list");
		steps.goTo("#/buildings");
		buildings("2000");
		steps.noDialog();
	});

	opaTest("occupancy and vacancy ask", () => {
		menu("occupancy");
		steps.showCompanies("1000", "2000");
		steps.see("their buildings", () => !page("occupancy").busy && codes(page("occupancy").buildings) === "1000,2000");
		menu("vacancy");
		window_("nothing taken over from occupancy", () => ticked() === "");
		steps.showCompanies("2000");
		steps.see("their spaces", () => !page("vacancy").busy && codes(page("vacancy").items) === "2000");
		steps.stop();
	});
});

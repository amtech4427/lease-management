sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const opa = new Opa5();
	const data = (page) => steps.view(page)?.getModel("list").getData() ?? {};
	const pressItem = (viewName, controlType, matcher) => opa.waitFor({
		viewName, controlType, matchers: matcher, success: ([item]) => new Press().executeOn(item), errorMessage: `No such ${controlType} on ${viewName}`
	});
	const menuText = (key) => {
		const list = sap.ui.require("sap/ui/core/Element").getElementById("lease---app--navigationList");
		return list.getItems().flatMap((group) => [group, ...group.getItems()]).find((item) => item.getKey?.() === key)?.getText();
	};

	QUnit.module("Leasing manager looking after buildings");
	opaTest("sees on the start page what needs attention", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.then(() => {
			const home = steps.view("home");
			for (const id of ["workCard", "permitsCard", "occupancyCard", "rentCard", "leasesCard"]) Opa5.assert.ok(home.byId(id).getVisible(), id);
			const shown = home.getDomRef().innerText;
			for (const text of ["Action items", "1 expired, 3 running out", "Fire safety certificate", "Northwind Legal Partners", "of the area is leased"]) Opa5.assert.ok(shown.includes(text), text);
		});
		steps.see("the approvals among the open work", () => /Approve or return \(\d+\)/.test(steps.view("home").byId("workCard").getDomRef().innerText));
		// This role sees permits but cannot renew them.
		steps.then(() => Opa5.assert.notOk(steps.view("home").byId("workCard").getDomRef().innerText.includes("Renew permits"), "no work for someone else"));
		steps.see("the same number of permits in the menu", () => menuText("permits") === "Permits (4)");
	});

	opaTest("opens a permit from its card", () => {
		pressItem("Home", "sap.m.StandardListItem", (item) => item.getTitle() === "Fire safety certificate");
		steps.seeTitle("Fire safety certificate");
		steps.see("that it is expired", () => steps.view("record").byId("facts").getDomRef().innerText.includes("Expired"));
	});

	opaTest("sees how a building is used, floor by floor", () => {
		steps.goTo("#/occupancy");
		steps.see("the buildings", () => data("occupancy").buildings?.length > 3 && !data("occupancy").busy);
		steps.then(() => Opa5.assert.ok(/Leased [\d.]+% · [\d,.]+ sqm/.test(steps.view("occupancy").getDomRef().innerText), "the shares in words"));
		pressItem("Occupancy", "sap.m.ColumnListItem", (row) => row.getDomRef()?.innerText.includes("MKT-01"));
		steps.see("the spaces with their floors", () => steps.view("buildingOccupancy")?.getDomRef()?.innerText.includes("Ground floor"));
		steps.seeRow("Renovation");
		steps.seeRow("Northwind Legal Partners");
	});

	opaTest("opens a space from the floor plan", () => {
		const plan = () => steps.view("buildingOccupancy")?.byId("plan")?.getDomRef();
		steps.then(() => {
			const names = [...plan().querySelectorAll(".leasePlanName")].map((name) => name.textContent);
			Opa5.assert.strictEqual(names.at(-1), "Ground floor", "the building stands on its ground floor");
			Opa5.assert.strictEqual(plan().querySelectorAll(".leasePlanSpace").length, data("buildingOccupancy").items.length, "every space is drawn");
			Opa5.assert.strictEqual(plan().querySelectorAll(".leasePlanSpace[tabindex='0']").length, 1, "one stop for the Tab key");
			Opa5.assert.ok(/^Unit 201, Leased, Northwind Legal Partners, [\d.]+ sqm$/.test(plan().querySelector(".leaseIs-leased").getAttribute("aria-label")), "a space in words");
			const first = plan().querySelector(".leasePlanSpace");
			first.focus();
			first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", code: "ArrowRight", keyCode: 39, which: 39, bubbles: true }));
			Opa5.assert.strictEqual(document.activeElement, plan().querySelectorAll(".leasePlanSpace")[1], "arrow keys move to the next space");
			Opa5.assert.strictEqual(plan().querySelectorAll(".leasePlanSpace[tabindex='0']").length, 1, "still one stop");
			plan().querySelector(".leaseIs-leased").click();
		});
		steps.seeTitle("Unit 201");
		steps.then(() => window.history.back());
		steps.see("the building again", () => plan() && !data("buildingOccupancy").busy);
	});

	opaTest("looks at another day", () => {
		steps.then(() => {
			const day = steps.view("buildingOccupancy").byId("day");
			day.setValue("2060-01-01");
			day.fireChange({ value: "2060-01-01", valid: true });
		});
		steps.see("everything vacant", () => data("buildingOccupancy").on === "2060-01-01" && data("buildingOccupancy").percent.vacant === "100" && !data("buildingOccupancy").busy);
	});

	opaTest("starts an offer from a vacant space", () => {
		steps.goTo("#/vacancy");
		steps.see("vacant spaces", () => data("vacancy").items?.length > 10 && !data("vacancy").busy);
		pressItem("Vacancy", "sap.m.Button", (button) => button.getText() === "Make an offer");
		steps.see("the offer with that space and its rent", () => {
			const terms = steps.view("offer")?.getModel("lease").getProperty("/terms");
			return terms?.spaces.length === 1 && terms.spaces[0].spaceId === data("vacancy").items[0].id && terms.conditions.length === 1;
		});
		steps.stop();
	});
});

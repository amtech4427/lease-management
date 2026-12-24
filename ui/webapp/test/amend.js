sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps", "lease/test/changeSteps"], (Opa5, Press, opaTest, steps, on) => {
	"use strict";
	/* global QUnit */

	const opa = new Opa5();
	const schedule = () => on.page().getModel("schedule").getProperty("/items");
	const isReady = () => !on.page().getModel("view").getProperty("/calculating") && !on.page().getModel("view").getProperty("/busy");
	const rent = () => on.change("/terms/conditions").findIndex((c) => c.kind === "rent" && !c.isOver);

	QUnit.module("Leasing officer changes a running lease");
	opaTest("starts an amendment with a date and a reason", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		on.openLease("Bayanihan");
		steps.then(() => {
			for (const id of ["amendButton", "renewButton", "terminateButton"]) Opa5.assert.ok(steps.view("contract").byId(id).getVisible(), `${id} shown`);
			Opa5.assert.notOk(steps.view("contract").byId("versions").getVisible(), "no list of versions while there is only one");
		});
		steps.pressId("Contract", "amendButton");
		steps.pressInDialog("Start");
		on.seeDialogError("sap.m.TextArea", "required");
		on.enterInDialog("sap.m.TextArea", "Lower rent agreed");
		steps.pressInDialog("Start");
		on.seeStatus("draft");
		on.seeButtons(["submitButton", "editButton", "printButton", "cancelChangeButton"]);
		steps.see("that nothing differs yet", () => on.page().byId("comparisonTable").getDomRef()?.innerText.includes("still the same as before"));
	});

	opaTest("must change something before submitting", () => {
		steps.pressId("ContractChange", "submitButton");
		steps.pressInDialog("Submit");
		steps.see("told why", () => document.querySelector(".sapMDialogOpen")?.innerText.includes("still the same as before"));
		steps.pressInDialog("Close");
		steps.noDialog();
	});

	opaTest("edits the rent as it is on that day, and keeps what is over", () => {
		steps.pressId("ContractChange", "editButton");
		steps.see("editing", () => on.page().getModel("view").getProperty("/editing") && isReady());
		steps.then(() => {
			const items = on.page().byId("conditionsTable").getItems();
			const deposit = on.change("/terms/conditions").findIndex((c) => c.kind === "deposit");
			Opa5.assert.strictEqual(items[deposit].getType(), "Inactive", "the deposit is over and cannot be opened");
			Opa5.assert.strictEqual(items[rent()].getType(), "Navigation", "the rent can be opened");
			Opa5.assert.strictEqual(on.page().byId("endDate").getEditable(), false, "an amendment keeps the last day");
			new Press().executeOn(items[rent()]);
		});
		steps.field("Valid from", (control) => Opa5.assert.strictEqual(control.getValue(), on.change("/effectiveFrom"), "starts on the day of the change"));
		steps.field("First increase on", (control) => Opa5.assert.ok(control.getValue() > on.change("/effectiveFrom"), "keeps the date of the next increase"));
		steps.enter("Amount per month", "1500");
		steps.pressInDialog("Apply");
		steps.noDialog();
		steps.see("the lower rent in the schedule", () => isReady() && schedule().some((i) => i.net === "68,250.00") && schedule().some((i) => i.net === "81,900.00"));
	});

	opaTest("keeps a condition that was only looked at", () => {
		const common = () => on.change("/terms/conditions").findIndex((c) => c.kind === "charge");
		steps.then(() => { window.commonBefore = JSON.stringify(on.change(`/terms/conditions/${common()}`)); new Press().executeOn(on.page().byId("conditionsTable").getItems()[common()]); });
		steps.pressInDialog("Apply");
		steps.noDialog();
		steps.then(() => Opa5.assert.strictEqual(on.change(`/terms/conditions/${common()}/validFrom`), JSON.parse(window.commonBefore).validFrom, "it runs on as agreed"));
	});

	opaTest("saves, compares and submits", () => {
		steps.pressId("ContractChange", "saveButton");
		steps.see("saved", () => !on.page().getModel("view").getProperty("/editing") && isReady());
		steps.see("only the rent differs", () => {
			const [conditions, total, ...rest] = on.page().getModel("view").getProperty("/comparison");
			return conditions.name === "Conditions" && conditions.to.includes("1500 per area") && !conditions.to.includes("\n") && total.name === "Rent over the term" && !rest.length;
		});
		steps.pressId("ContractChange", "submitButton");
		steps.pressInDialog("Submit");
		on.seeStatus("submitted");
		on.seeButtons(["printButton", "cancelChangeButton"]);
		steps.seeRow("Leasing manager");
	});

	opaTest("shows the open change on the contract", () => {
		steps.then(() => { on.page().byId("objectPage").setSelectedSection(null); });
		steps.pressId("ContractChange", "contractLink");
		on.seeContract("the notice", () => on.contract("/change/versionNo") === 2 && steps.view("contract").byId("openChange").getText().includes("For approval"));
		steps.then(() => {
			for (const id of ["amendButton", "renewButton", "terminateButton"]) Opa5.assert.notOk(steps.view("contract").byId(id).getVisible(), `${id} hidden`);
			Opa5.assert.strictEqual(steps.view("contract").byId("versionsTable").getItems().length, 2, "two versions");
		});
		steps.pressId("Contract", "changeLink");
		on.seeStatus("submitted");
	});

	opaTest("cancels it with a reason", () => {
		steps.pressId("ContractChange", "cancelChangeButton");
		steps.pressInDialog("Cancel change");
		on.seeDialogError("sap.m.TextArea", "required");
		on.enterInDialog("sap.m.TextArea", "Tenant withdrew");
		steps.pressInDialog("Cancel change");
		on.seeStatus("cancelled");
		on.seeButtons(["printButton"]);
	});

	opaTest("prepares an early end with a fee", () => {
		on.openLease("Bayanihan");
		steps.pressId("Contract", "terminateButton");
		on.enterInDialog("sap.m.DatePicker", "Jan 1, 2020");
		on.enterInDialog("sap.m.TextArea", "Shop closes");
		steps.pressInDialog("Start");
		on.seeDialogError("sap.m.DatePicker", "Choose a date from");
		steps.then(() => {
			const now = new Date();
			window.lastDay = new Date(now.getFullYear(), now.getMonth() + 4, 0);
		});
		opa.waitFor({
			controlType: "sap.m.DatePicker", searchOpenDialogs: true,
			success: ([picker]) => { picker.setDateValue(window.lastDay); }
		});
		steps.pressInDialog("Start");
		on.seeStatus("draft");
		steps.pressId("ContractChange", "editButton");
		steps.see("editing", () => on.page().getModel("view").getProperty("/editing") && isReady());
		steps.then(() => {
			Opa5.assert.notOk(on.page().byId("addSpaces").getVisible(), "spaces stay");
			Opa5.assert.ok(on.page().byId("addCondition").getVisible(), "a condition can be added");
		});
		steps.pressId("ContractChange", "cancelButton");
		steps.see("reading again", () => !on.page().getModel("view").getProperty("/editing") && isReady());
		// With this many steps to choose from, the button is in the overflow menu.
		steps.then(() => { on.page().byId("cancelChangeButton").firePress(); });
		on.enterInDialog("sap.m.TextArea", "Shop stays");
		steps.pressInDialog("Cancel change");
		on.seeStatus("cancelled");
	});

	opaTest("says when a change reaches into posted months", () => {
		on.openLease("Bayanihan");
		steps.pressId("Contract", "amendButton");
		on.enterInDialog("sap.m.TextArea", "Lower rent from an earlier month");
		steps.then(() => {
			const now = new Date();
			// The sample data posted the month before last.
			window.postedDay = new Date(now.getFullYear(), now.getMonth() - 2, 1);
		});
		opa.waitFor({
			controlType: "sap.m.DatePicker", searchOpenDialogs: true,
			success: ([picker]) => { picker.setDateValue(window.postedDay); }
		});
		steps.pressInDialog("Start");
		on.seeStatus("draft");
		steps.then(() => Opa5.assert.notOk(on.page().byId("posted").getVisible(), "nothing to say while the terms are the same"));
		steps.pressId("ContractChange", "editButton");
		steps.see("editing", () => on.page().getModel("view").getProperty("/editing") && isReady());
		steps.then(() => { new Press().executeOn(on.page().byId("conditionsTable").getItems()[rent()]); });
		steps.enter("Amount per month", "1500");
		steps.pressInDialog("Apply");
		steps.noDialog();
		steps.see("the warning while entering", () => isReady() && on.page().byId("posted").getVisible() && on.page().byId("posted").getText().includes("affects 1 line that is already posted"));
		steps.pressId("ContractChange", "saveButton");
		steps.see("the warning on the saved change", () => !on.page().getModel("view").getProperty("/editing") && isReady() && on.page().byId("posted").getVisible());
		steps.then(() => { on.page().byId("objectPage").setSelectedSection(null); });
		steps.see("it at the top of the page", () => on.page().byId("posted").getDomRef()?.innerText.includes("Finance must reverse it"));
		steps.stop();
	});
});

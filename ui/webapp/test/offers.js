sap.ui.define([
	"sap/ui/test/Opa5", "sap/ui/test/actions/EnterText", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"
], (Opa5, EnterText, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const opa = new Opa5();
	const page = () => steps.view("offer");
	const offer = (path) => page().getModel("lease").getProperty(path);
	const schedule = () => page().getModel("schedule").getProperty("/items");
	const seeTotal = (text) => steps.see(`total rent ${text}`, () => page()?.getModel("view").getProperty("/totals/rent") === text);
	const seeStatus = (status, revisionNo = 1) => steps.see(`${status}, revision ${revisionNo}`, () => offer("/status") === status && offer("/revisionNo") === revisionNo);
	const seeButtons = (visible) => steps.then(() => {
		for (const id of ["editButton", "submitButton", "reviseButton", "withdrawButton"]) {
			Opa5.assert.strictEqual(page().byId(id).getVisible(), visible.includes(id), `${id} ${visible.includes(id) ? "shown" : "hidden"}`);
		}
	});
	const openRow = (table, index) => opa.waitFor({
		viewName: "Offer", id: table, matchers: (t) => t.getItems().length > index, success: (t) => new Press().executeOn(t.getItems()[index])
	});

	QUnit.module("Leasing officer making an offer");
	opaTest("sees the offers of their company code", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.goTo("#/offers");
		steps.seeRow("Bayanihan Coffee Roasters, Inc.");
		steps.then(() => {
			const { items } = steps.view("list").getModel("list").getData();
			Opa5.assert.deepEqual([...new Set(items.map((i) => i.companyCode))], ["1000"]);
			Opa5.assert.notOk(steps.view("list").byId("uploadButton").getVisible(), "no Upload button");
		});
	});

	opaTest("starts an offer and is told what is missing", () => {
		steps.pressId("List", "createButton");
		steps.see("the only company code filled in", () => page()?.getModel("lease").getProperty("/companyKey") && page().getModel("choices").getProperty("/spaces").length > 0);
		steps.pressId("Offer", "saveButton");
		steps.seeError("Business partner", "required", false);
	});

	opaTest("fills in rent and taxes from the space and the tenant", () => {
		steps.lookUp("Business partner", "bayani", "Bayanihan Coffee Roasters, Inc.", false);
		steps.enter("Lease start", "Jan 1, 2027", false);
		steps.enter("Lease end", "Dec 31, 2028", false);
		steps.pressId("Offer", "addSpaces");
		opa.waitFor({
			controlType: "sap.m.StandardListItem", searchOpenDialogs: true, matchers: (item) => item.getDescription().startsWith("MKT-01/101"),
			actions: new Press(), errorMessage: "Space not offered"
		});
		steps.pressInDialog("Select");
		steps.noDialog();
		steps.seeRow("MKT-01/101");
		steps.seeRow("1,890.00 per sqm per month");
		// 45.5 sqm x 1,890 = 85,995 a month for 24 months.
		seeTotal("2,063,880.00");
		steps.see("tax codes of the tenant", () => offer("/terms/conditions/0/outputTaxCodeIdText")?.startsWith("V12") && offer("/paymentTermKey") !== "");
	});

	opaTest("recalculates when an increase is entered, with help for mistakes", () => {
		openRow("conditionsTable", 0);
		steps.choose("Increase", "Percentage");
		steps.enter("Every (months)", "12");
		steps.pressInDialog("Apply");
		steps.seeError("Increase by", "required");
		steps.enter("Increase by", "10");
		steps.pressInDialog("Apply");
		steps.noDialog();
		// The second year costs 10% more.
		seeTotal("2,167,074.00");
	});

	opaTest("adds a security deposit in months of rent", () => {
		steps.pressId("Offer", "addCondition");
		steps.field("Applies to", (control) => Opa5.assert.strictEqual(control.getSelectedItem()?.getText(), "All spaces", "applies to all spaces at first"));
		steps.choose("Condition type", "Security deposit");
		steps.enter("Number of months", "3");
		steps.pressInDialog("Add");
		steps.noDialog();
		steps.seeRow("3 × monthly rent");
		steps.see("deposit in the schedule", () => schedule().some((i) => i.name === "Security deposit" && i.toCollect === "257,985.00"));
		seeTotal("2,167,074.00");
	});

	opaTest("follows a changed area", () => {
		opa.waitFor({
			viewName: "Offer", id: "spacesTable",
			success: (table) => new EnterText({ text: "100" }).executeOn(table.getItems()[0].getCells()[3].getItems()[1])
		});
		seeTotal("4,762,800.00");
	});

	opaTest("saves the offer and asks before losing later changes", () => {
		steps.pressId("Offer", "saveButton");
		steps.see("a saved draft with a number", () => /^LO-\d{5}$/.test(offer("/code") ?? "") && offer("/status") === "draft" && !page().getModel("view").getProperty("/busy"));
		seeButtons(["editButton", "submitButton", "withdrawButton"]);
		seeTotal("4,762,800.00");
		steps.pressId("Offer", "editButton");
		steps.enter("Notes", "Subject to fit-out plans", false);
		steps.pressId("Offer", "cancelButton");
		steps.pressInDialog("Keep editing");
		steps.pressId("Offer", "saveButton");
		steps.see("saved notes", () => !page().getModel("view").getProperty("/editing") && offer("/notes") === "Subject to fit-out plans");
	});

	opaTest("opens the letter of the revision shown", () => {
		steps.then(() => {
			window.realOpen = window.open;
			window.open = (url) => { window.openedUrl = url; };
		});
		steps.pressId("Offer", "letterButton");
		steps.see("the letter address", () => window.openedUrl === `api/offers/${offer("/id")}/letter?revision=1`);
		steps.then(() => { window.open = window.realOpen; });
	});

	opaTest("submits, starts a revision and looks back at the first one", () => {
		steps.pressId("Offer", "submitButton");
		steps.pressInDialog("Submit");
		seeStatus("submitted");
		steps.see("not busy", () => !page().getModel("view").getProperty("/busy"));
		seeButtons(["reviseButton", "withdrawButton"]);
		steps.pressId("Offer", "reviseButton");
		steps.pressInDialog("New revision");
		seeStatus("draft", 2);
		steps.pressId("Offer", "editButton");
		steps.see("the tenant can no longer change", () => page().byId("partnerId").getEditable() === false && page().byId("notes").getEditable());
		steps.pressId("Offer", "cancelButton");
		steps.see("reading again", () => !page().getModel("view").getProperty("/editing") && !page().getModel("view").getProperty("/busy"));
		steps.then(() => { window.location.hash = `#/offers/${offer("/id")}?revision=1`; });
		steps.see("the first revision with a note", () => offer("/revisionNo") === 1 && page().byId("oldRevision").getVisible() && !page().getModel("view").getProperty("/busy"));
		seeButtons([]);
	});

	opaTest("removes a space together with its rent", () => {
		steps.then(() => { window.location.hash = `#/offers/${offer("/id")}`; });
		seeStatus("draft", 2);
		steps.pressId("Offer", "editButton");
		opa.waitFor({ viewName: "Offer", id: "spacesTable", success: (table) => new Press().executeOn(table.getItems()[0].getCells()[4]) });
		steps.pressInDialog("Remove");
		steps.see("only the deposit is left", () => offer("/terms/spaces").length === 0 && offer("/terms/conditions").length === 1);
		steps.see("the reason there is no schedule", () => page().byId("scheduleProblem").getVisible() && schedule().length === 0);
		steps.pressId("Offer", "cancelButton");
		steps.pressInDialog("Discard");
		steps.see("everything back", () => offer("/terms/spaces").length === 1 && offer("/terms/conditions").length === 2);
	});

	opaTest("withdraws the offer", () => {
		steps.pressId("Offer", "withdrawButton");
		steps.pressInDialog("Withdraw");
		seeStatus("withdrawn", 2);
		seeButtons([]);
		steps.stop();
	});
});

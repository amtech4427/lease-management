sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	QUnit.module("Administrator changing data");
	opaTest("signs in and sees the buildings", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
	});

	opaTest("creates a building, with help for missing fields", () => {
		steps.goTo("#/buildings");
		steps.seeRow("Fort Terraces");
		steps.pressId("List", "createButton");
		steps.pressInDialog("Create");
		steps.seeError("Company code", "required");
		steps.seeError("Name", "required");
		steps.choose("Company code", "1000 – Sample Properties, Inc.");
		steps.enter("Name", "Test Tower");
		steps.choose("Cost center", "CC-COMM – Commercial leasing operations");
		steps.enter("Year built", "1200");
		steps.pressInDialog("Create");
		steps.seeError("Year built", "1500 to 2200");
		steps.enter("Year built", "2025");
		steps.pressInDialog("Create");
		steps.seeTitle("Test Tower");
		steps.see("an automatic number", () => steps.view("record").getModel("view").getProperty("/subtitle") === "B0001");
		steps.see("the country of the company code", () => steps.view("record").getModel("rec").getProperty("/countryCodeText") === "Philippines");
	});

	opaTest("asks before losing changes, then saves them", () => {
		steps.pressId("Record", "editButton");
		steps.enter("Name", "Test Tower Two", false);
		steps.pressId("Record", "cancelButton");
		steps.pressInDialog("Keep editing");
		steps.pressId("Record", "saveButton");
		steps.seeTitle("Test Tower Two");
		steps.seeRow("Name: Test Tower → Test Tower Two");
	});

	opaTest("adds a floor and a space, then deletes an unused floor", () => {
		steps.pressButton("New: Floor");
		steps.enter("Code", "g");
		steps.enter("Name", "Ground");
		steps.enter("Level", "1");
		steps.pressInDialog("Create");
		steps.noDialog();
		steps.seeRow("Floor: created");
		steps.pressButton("New: Space");
		steps.enter("Code", "101");
		steps.enter("Name", "Corner shop");
		steps.choose("Floor", "G – Ground");
		steps.choose("Space type", "Retail");
		steps.pressInDialog("Create");
		steps.noDialog();
		steps.seeRow("Corner shop");
		steps.pressButton("Delete");
		steps.pressInDialog("Delete");
		steps.pressInDialog("Close");
		steps.noDialog();
	});

	opaTest("ends the earlier rent when a new one starts", () => {
		steps.goTo("#/spaces/1");
		steps.seeTitle("Shop 101");
		steps.see("rates are loaded", () => steps.view("record").getModel("parts").getProperty("/space-rates/items").length === 2);
		steps.pressButton("New: Asking rent");
		steps.choose("Rent basis", "Per unit of area");
		steps.enter("Amount per month", "2,000.50");
		steps.enter("Valid from", "Jan 1, 2027");
		steps.pressInDialog("Create");
		steps.noDialog();
		steps.see("three periods without gaps", () => {
			const rates = steps.view("record").getModel("parts").getProperty("/space-rates/items");
			return rates.length === 3 && rates[1].validTo === "2026-12-31" && rates[2].amount === "2000.5000";
		});
	});

	opaTest("keeps a blocked choice when something else is edited", () => {
		steps.goTo("#/profit-centers/1");
		steps.seeTitle("Commercial leasing");
		steps.pressId("Record", "blockButton");
		steps.pressInDialog("Block");
		steps.see("blocked", () => steps.view("record").getModel("rec").getProperty("/isBlocked") === true);
		steps.goTo("#/cost-centers/1");
		steps.seeTitle("Commercial leasing operations");
		steps.pressId("Record", "editButton");
		steps.enter("Name", "Leasing operations", false);
		steps.pressId("Record", "saveButton");
		steps.seeTitle("Leasing operations");
		steps.see("profit center kept", () => steps.view("record").getModel("rec").getProperty("/profitCenterId") === 1);
	});

	opaTest("checks an uploaded file before saving it", () => {
		steps.goTo("#/gl-accounts");
		steps.seeRow("Cash in bank");
		steps.pressId("List", "uploadButton");
		steps.then(() => {
			new Opa5().iWaitForPromise(fetch("api/files/gl-accounts").then((r) => r.blob()).then((blob) => { window.testFile = new File([blob], "x.xlsx"); }));
		});
		new Opa5().waitFor({
			controlType: "sap.ui.unified.FileUploader", searchOpenDialogs: true,
			success: ([uploader]) => uploader.fireChange({ files: [window.testFile] })
		});
		new Opa5().waitFor({
			controlType: "sap.m.MessageStrip", searchOpenDialogs: true, matchers: (strip) => strip.getText() === "The file contains no changes.",
			success: () => Opa5.assert.ok(true, "says there is nothing to save")
		});
		steps.pressInDialog("Cancel");
		steps.noDialog();
	});

	opaTest("offers uploads for the parts of a list", () => {
		steps.goTo("#/spaces");
		steps.seeRow("Shop 102");
		steps.pressId("List", "uploadButton");
		steps.pressInDialog("Asking rents");
		new Opa5().waitFor({
			controlType: "sap.m.Dialog", searchOpenDialogs: true, matchers: (dialog) => dialog.getTitle() === "Upload: Asking rents",
			success: () => Opa5.assert.ok(true, "the upload dialog for asking rents")
		});
		steps.pressInDialog("Cancel");
		steps.noDialog();
	});

	opaTest("creates a user and gives them a role", () => {
		steps.goTo("#/users");
		steps.seeRow("Sample Viewer");
		steps.pressId("List", "createButton");
		steps.enter("Name", "New Person");
		steps.enter("Email", "person@example.test");
		steps.enter("Starting password", "short");
		steps.pressInDialog("Create");
		steps.seeError("Starting password", "12 characters");
		steps.enter("Starting password", "a-long-test-password");
		steps.pressInDialog("Create");
		steps.seeTitle("New Person");
		steps.pressButton("New: Role");
		steps.choose("Role", "Finance");
		steps.pressInDialog("Create");
		steps.noDialog();
		steps.see("the role on the page", () => steps.view("record").getModel("rec").getProperty("/roles") === "Finance");
		steps.stop();
	});
});

sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/opaQunit", "lease/test/steps", "lease/test/changeSteps"], (Opa5, opaTest, steps, on) => {
	"use strict";
	/* global QUnit */

	QUnit.module("Leasing manager puts a renewal into force");
	opaTest("opens it from the start page", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.then(() => {
			const items = steps.view("home").byId("workCard").findAggregatedObjects(true, (c) => c.isA("sap.m.StandardListItem"));
			const renewal = items.find((item) => item.getDescription().includes("Renewal"));
			Opa5.assert.ok(renewal, "the renewal waits on the start page");
			renewal.firePress();
		});
		on.seeStatus("submitted");
		on.seeButtons(["approveButton", "returnButton", "rejectButton", "printButton", "cancelChangeButton"]);
		steps.see("the new last day compared with the old one", () => on.page().getModel("view").getProperty("/comparison").some((row) => row.name === "Lease end" && row.from !== row.to));
	});

	opaTest("must say why a change goes back, then approves it", () => {
		steps.pressId("ContractChange", "returnButton");
		steps.pressInDialog("Return");
		on.seeDialogError("sap.m.TextArea", "required");
		steps.pressInDialog("Cancel");
		steps.noDialog();
		steps.pressId("ContractChange", "approveButton");
		steps.pressInDialog("Approve");
		on.seeStatus("approved");
		on.seeButtons(["signedButton", "printButton", "cancelChangeButton"]);
	});

	opaTest("prints the agreement", () => {
		steps.then(() => { window.realOpen = window.open; window.openedUrl = ""; window.open = (url) => { window.openedUrl = url; }; });
		steps.pressId("ContractChange", "printButton");
		steps.see("the printed page", () => window.openedUrl === `api/contracts/${on.change("/id")}/changes/2/print`);
		steps.then(() => { window.open = window.realOpen; });
	});

	opaTest("adds the signed copy and puts it into force", () => {
		steps.pressId("ContractChange", "signedButton");
		on.addSignedCopy();
		steps.see("signed", () => on.change("/isSigned") === true);
		steps.see("not busy", () => !on.page().getModel("view").getProperty("/busy"));
		on.seeButtons(["activateButton", "printButton", "cancelChangeButton"]);
		steps.pressId("ContractChange", "activateButton");
		on.enterInDialog("sap.m.DatePicker", "Jan 5, 2026");
		steps.pressInDialog("Put into force");
		on.seeStatus("active");
		on.seeButtons(["printButton"]);
	});

	opaTest("shows the renewed contract with both versions", () => {
		steps.then(() => { on.page().byId("objectPage").setSelectedSection(null); });
		steps.pressId("ContractChange", "contractLink");
		on.seeContract("version 2", () => on.contract("/versionNo") === 2 && on.contract("/terms/endDate") === on.change("/terms/endDate"));
		steps.seeRow("Earlier version");
		steps.seeRow("Signed copy, version 2");
		steps.then(() => {
			const texts = steps.view("contract").getModel("view").getProperty("/changes").map((c) => `${c.actionText}: ${c.changesText}`).join("\n");
			Opa5.assert.ok(texts.includes("Change in force") && texts.includes("Kind: – → Renewal"), "the steps in the history");
			const missing = texts.match(/.*(undefined|enum_|field_|action_).*/g);
			Opa5.assert.notOk(missing, `every entry has a text ${missing ?? ""}`);
		});
		on.pressRow("Contract", "versionsTable", 0);
		on.seeStatus("active");
		steps.stop();
	});
});

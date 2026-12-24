sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const opa = new Opa5();
	const record = () => steps.view("record")?.getModel("rec").getData() ?? {};
	const idle = () => !steps.view("record").getModel("view").getProperty("/busy");
	const shown = (id) => steps.view("record").byId(id).getVisible();

	QUnit.module("Data officer keeping permits and documents");
	opaTest("adds a permit that runs out soon", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.goTo("#/permits");
		steps.seeRow("Business permit");
		steps.pressId("List", "createButton");
		steps.pressInDialog("Create");
		steps.seeError("Building", "required");
		steps.choose("Building", "MKT-02 – Legazpi Exchange");
		steps.choose("Permit type", "Elevator certificate");
		steps.enter("Permit number", "TEST-1");
		steps.enter("Valid from", "Jan 1, 2026");
		steps.then(() => {
			const soon = new Date(Date.now() + 5 * 86400000);
			steps.enter("Valid to", soon.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }));
		});
		steps.pressInDialog("Create");
		steps.noDialog();
		steps.seeTitle("Elevator certificate");
		steps.see("that it runs out soon", () => record().permitStatus === "expiring" && idle());
		steps.then(() => { Opa5.assert.ok(shown("renewButton"), "can be renewed"); Opa5.assert.ok(shown("deleteButton"), "can be deleted"); });
	});

	opaTest("attaches the certificate", () => {
		steps.pressId("Record", "addDocument");
		opa.waitFor({
			controlType: "sap.ui.unified.FileUploader", searchOpenDialogs: true,
			success: ([uploader]) => uploader.fireChange({ files: [new File(["%PDF-1.7 certificate"], "certificate.pdf")], newValue: "certificate.pdf" })
		});
		steps.pressInDialog("Add");
		steps.noDialog();
		steps.seeRow("certificate.pdf");
		steps.seeRow("Document added");
	});

	opaTest("renews it, which settles the old one", () => {
		let oldId;
		steps.then(() => { oldId = record().id; steps.view("record").byId("objectPage").setSelectedSection(null); });
		steps.pressId("Record", "renewButton");
		steps.enter("Permit number", "TEST-2");
		steps.enter("Valid to", "Dec 31, 2098");
		steps.pressInDialog("Create");
		steps.noDialog();
		steps.see("the new permit", () => record().permitNo === "TEST-2" && record().replacesId === oldId && record().permitStatus === "valid" && idle());
		steps.then(() => { window.location.hash = `#/permits/${oldId}`; });
		steps.see("the old one renewed", () => record().id === oldId && record().permitStatus === "replaced" && idle());
		steps.then(() => Opa5.assert.notOk(shown("renewButton"), "cannot be renewed twice"));
	});

	opaTest("takes a space out of use, and cannot change what a contract holds", () => {
		let ids;
		steps.then(() => opa.iWaitForPromise(fetch("api/data/spaces?top=200").then((r) => r.json()).then(({ items }) => {
			ids = Object.fromEntries(items.map((space) => [`${space.buildingIdText.slice(0, 6)}/${space.code}`, space.id]));
			window.location.hash = `#/spaces/${ids["MKT-01/203"]}`;
		})));
		steps.see("the vacant space", () => record().code === "203" && record().spaceStatus === "vacant" && idle());
		steps.pressButton("New: Period out of use");
		steps.enter("Valid from", "Jan 1, 2026");
		steps.enter("Reason", "Water damage");
		steps.pressInDialog("Create");
		steps.noDialog();
		steps.seeRow("Water damage");
		steps.see("the space is unavailable", () => record().spaceStatus === "unavailable" && idle());
		steps.then(() => { window.location.hash = `#/spaces/${ids["MKT-01/201"]}`; });
		steps.see("the leased space", () => record().code === "201" && record().spaceStatus === "leased" && idle());
		steps.then(() => {
			const { items } = steps.view("record").getModel("parts").getProperty("/space-occupancy");
			Opa5.assert.deepEqual(items.map((i) => [i.allocationKind, i.canEdit]), [["leased", false]]);
		});
		steps.stop();
	});
});

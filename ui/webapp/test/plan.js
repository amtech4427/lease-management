sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */
	const opa = new Opa5();
	const page = () => steps.view("offer");
	const plan = () => page()?.getModel("lease").getProperty("/plan");
	const idle = () => !page().getModel("view").getProperty("/busy");
	const names = (id) => [...(page().byId(id)?.getDomRef()?.querySelectorAll(".leaseFlowStep") ?? [])].map((n) => n.querySelector(".leaseFlowName").textContent).join();
	const press = (id) => opa.waitFor({ viewName: "Offer", id: `plan--${id}`, searchOpenDialogs: true, actions: new Press(), errorMessage: `Could not press ${id}` });

	QUnit.module("Leasing manager changing the approval of a draft");
	opaTest("sees the workflow of the draft", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.then(() => opa.iWaitForPromise(fetch("/api/data/offers?top=100").then((r) => r.json()).then(({ items }) => { window.location.hash = `#/offers/${items.find((o) => o.offerStatus === "draft").id}`; })));
		steps.see("the standard steps", () => plan() && idle() && names("planCanvas") === "Leasing manager");
	});

	opaTest("adds a step, but cannot change a mandatory one", () => {
		steps.pressId("Offer", "changePlan");
		steps.see("the editor", () => names("plan--canvas") === "Leasing manager");
		steps.then(() => page().byId("plan--canvas").getDomRef().querySelector(".leaseFlowStep").click());
		steps.see("the mandatory step is locked", () => page().byId("plan--settings").getVisible() && !page().byId("plan--stepName").getEditable() && !page().byId("plan--remove").getDomRef());
		steps.then(() => [...page().byId("plan--canvas").getDomRef().querySelectorAll(".leaseFlowNew")].find((n) => n.textContent === "Administrator").click());
		press("earlier");
		steps.see("the step in front", () => names("plan--canvas") === "Administrator,Leasing manager");
		steps.pressInDialog("Save");
		steps.noDialog();
		steps.see("the draft has its own steps", () => plan().isOwn && idle() && names("planCanvas") === "Administrator,Leasing manager");
		steps.see("and says what is different", () => page().byId("planDifferences").getDomRef()?.innerText.includes("Administrator (added)"));
	});

	opaTest("goes back to the standard", () => {
		steps.pressId("Offer", "standardPlan");
		steps.pressInDialog("Back to standard");
		steps.see("the standard steps again", () => !plan().isOwn && idle() && names("planCanvas") === "Leasing manager");
		steps.stop();
	});
});

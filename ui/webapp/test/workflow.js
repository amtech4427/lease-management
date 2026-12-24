sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/EnterText", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, EnterText, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */
	const opa = new Opa5();
	const page = () => steps.view("workflow");
	const data = () => page()?.getModel("list").getData() ?? {};
	const canvas = () => page()?.byId("flow--canvas");
	const drawn = () => [...(canvas()?.getDomRef()?.querySelectorAll(".leaseFlowStage") ?? [])].map((stage) => [...stage.querySelectorAll(".leaseFlowName")].map((n) => n.textContent).join(" + ")).join(" > ");
	const seeSteps = (text) => steps.see(`the steps ${text}`, () => !data().busy && drawn() === text);
	const seeStrip = (text) => steps.see(`the finding "${text}"`, () => page().byId("findings").getDomRef()?.innerText.includes(text));
	const press = (id) => opa.waitFor({ viewName: "Workflow", id: `flow--${id}`, actions: new Press(), errorMessage: `Could not press ${id}` });
	const enter = (id, text) => opa.waitFor({ viewName: "Workflow", id: `flow--${id}`, actions: new EnterText({ text }), errorMessage: `Could not enter ${id}` });
	const node = (name, kind = "Step") => [...canvas().getDomRef().querySelectorAll(`.leaseFlow${kind}`)].find((n) => (n.querySelector(".leaseFlowName") ?? n).textContent === name);
	const choose = (name) => steps.then(() => node(name).click());
	const drag = (kind, name, selector) => steps.then(() => {
		const transfer = new DataTransfer();
		const send = (target, type) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
		const source = node(name, kind);
		send(source, "dragstart");
		const target = canvas().getDomRef().querySelector(selector);
		send(target, "dragover");
		Opa5.assert.ok(target.classList.contains("leaseFlowHere"), "the place is marked");
		send(target, "drop");
	});

	QUnit.module("Administrator designing an approval workflow");
	opaTest("changes the active workflow through a draft", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.pressId("App", "configurationButton");
		opa.waitFor({ viewName: "Configuration", controlType: "sap.f.cards.Header", matchers: (h) => h.getTitle() === "Approval workflows", actions: new Press() });
		opa.waitFor({ controlType: "sap.m.ColumnListItem", matchers: (row) => /Standard approval[\s\S]*1000/.test(row.getDomRef()?.innerText ?? ""), success: ([row]) => new Press().executeOn(row), errorMessage: "No standard approval" });
		seeSteps("Leasing manager > Finance");
		steps.then(() => Opa5.assert.notOk(page().byId("saveButton").getVisible(), "the active one cannot be edited"));
		steps.pressId("Workflow", "changeButton");
		steps.see("the draft", () => data().status === "draft" && !data().busy);
		seeSteps("Leasing manager > Finance");
	});

	opaTest("adds and moves steps with the mouse", () => {
		drag("New", "Leasing officer", ".leaseFlowGap[data-stage='1']");
		seeSteps("Leasing manager > Leasing officer > Finance");
		drag("Step", "Leasing officer", ".leaseFlowStage[data-stage='2']");
		seeSteps("Leasing manager > Finance + Leasing officer");
		drag("New", "Finance", ".leaseFlowGap[data-stage='0']");
		seeSteps("Finance > Leasing manager > Finance + Leasing officer");
	});

	opaTest("does the same with buttons", () => {
		press("remove");
		seeSteps("Leasing manager > Finance + Leasing officer");
		choose("Leasing officer");
		press("earlier");
		seeSteps("Leasing manager > Leasing officer > Finance");
		press("earlier");
		seeSteps("Leasing officer > Leasing manager > Finance");
		press("later");
		press("beside");
		seeSteps("Leasing manager + Leasing officer > Finance");
		steps.then(() => Opa5.assert.strictEqual(document.activeElement.id.includes("beside") || document.activeElement !== document.body, true, "the focus is not lost"));
	});

	opaTest("sets up a step and is told what is wrong with it", () => {
		enter("stepName", "Legal review");
		enter("minimumAmount", "abc");
		steps.pressId("Workflow", "saveButton");
		steps.see("the message at the amount", () => page().byId("flow--minimumAmount").getValueState() === "Error" && !data().busy);
		enter("minimumAmount", "2,000,000");
		steps.pressId("Workflow", "saveButton");
		steps.see("saved", () => !steps.component().hasUnsavedChanges?.() && !data().busy);
		seeSteps("Leasing manager + Legal review > Finance");
		steps.then(() => Opa5.assert.ok(node("Legal review").textContent.includes("2,000,000"), "the amount shows"));
	});

	opaTest("tries what is not saved yet, and keeps the amount and the history", () => {
		steps.then(() => { page()._amounts = page().byId("history").getItems().length; });
		choose("Legal review");
		enter("minimumAmount", "3,000,000");
		opa.waitFor({ viewName: "Workflow", id: "tryAmount", actions: new EnterText({ text: "5,000,000" }) });
		steps.pressId("Workflow", "tryButton");
		steps.see("the steps for it", () => data().tried?.steps.length > 0 && !data().busy && data().tryAmount === "5,000,000");
		steps.see("the history with this change", () => page().byId("history").getItems().length === page()._amounts + 1);
	});

	opaTest("tries it with an amount", () => {
		opa.waitFor({ viewName: "Workflow", id: "tryAmount", actions: new EnterText({ text: "100,000" }) });
		steps.pressId("Workflow", "tryButton");
		steps.see("one step for a small amount", () => data().tried?.steps.length === 1 && data().tried.steps[0].people.includes("Sample Leasing Manager"));
		opa.waitFor({ viewName: "Workflow", id: "tryAmount", actions: new EnterText({ text: "90,000,000" }) });
		steps.pressId("Workflow", "tryButton");
		steps.see("all steps for a large one", () => data().tried?.steps.length === 3);
	});

	opaTest("checks and activates it", () => {
		steps.pressId("Workflow", "checkButton");
		steps.see("the check is done", () => data().isChecked && !data().busy);
		steps.pressId("Workflow", "activateButton");
		steps.pressInDialog("Activate");
		opa.waitFor({ check: () => data().status === "active" || document.querySelector(".sapMMessageBoxWarning"), success: () => { if (document.querySelector(".sapMMessageBoxWarning")) steps.pressInDialog("Activate anyway"); } });
		steps.see("it is active, with the old one below", () => data().status === "active" && !data().busy && data().versionRows.length === 2 && data().versionRows[1].info === "Retired");
		steps.then(() => Opa5.assert.ok(page().byId("history").getItems().length >= 2, "the history shows it"));
	});

	opaTest("starts one for a single use and deletes it", () => {
		steps.goTo("#/workflows/new");
		steps.see("the new workflow", () => data().isNew && !data().busy);
		steps.enter("Name", "Large renewals", false);
		steps.choose("Company code", "2000 – Sample Industrial Estates Corp.", false);
		steps.choose("Used for", "Renewals", false);
		steps.pressId("Workflow", "saveButton");
		steps.see("its draft, with the steps of today", () => data().status === "draft" && !data().busy && data().subjectKind === "renewal" && drawn().includes("Leasing manager"));
		steps.pressId("Workflow", "deleteButton");
		steps.pressInDialog("Delete");
		steps.see("the list again", () => steps.view("list")?.getController()._name === "workflows");
		steps.stop();
	});
});

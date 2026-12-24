sap.ui.define(["sap/ui/test/Opa5", "sap/ui/test/actions/Press", "sap/ui/test/opaQunit", "lease/test/steps"], (Opa5, Press, opaTest, steps) => {
	"use strict";
	/* global QUnit */
	const opa = new Opa5();
	const app = () => sap.ui.require("sap/ui/core/Element").getElementById("lease---app");
	const work = (path) => app().getModel("work").getProperty(path);
	const popover = () => app().byId("bellPopover");
	let before;
	const openBell = () => {
		steps.then(() => app().byId("bellButton").firePress());
		steps.see("the bell is open", () => popover()?.isOpen() && !popover().getBusy());
	};
	const page = () => steps.view("offer");
	const lease = (path) => page()?.getModel("lease").getProperty(path);

	QUnit.module("Leasing officer hears of a decision");
	opaTest("sees the open work on the start page", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.see("the work", () => /Add the signed copy \(\d+\)/.test(steps.view("home").byId("workCard").getDomRef().innerText));
		steps.then(() => Opa5.assert.equal(app().byId("bellButton").getBadgeCustomData().getVisible(), work("/unread") > 0, "a number only when there is news"));
		steps.then(() => { before = work("/unread"); });
	});

	opaTest("finds in the bell what a colleague returned", () => {
		// The manager returns an offer this officer submitted.
		steps.then(() => opa.iWaitForPromise((async () => {
			const list = await fetch("/api/data/offers?offerStatus=submitted&top=100").then((r) => r.json());
			const [{ id }] = list.items;
			const act = async (who, action, more) => {
				const { version } = await fetch(`/api/offers/${id}`).then((r) => r.json());
				Opa5.assert.equal(await window.actAs(`${who}@example.test`, "POST", `/api/offers/${id}/${action}`, { version, ...more }), 200, `${who}: ${action}`);
			};
			// The sample offer was submitted by nobody in particular, so this officer first submits it again.
			await act("manager", "return", { comment: "First round" });
			await act("leasing", "revise");
			await act("leasing", "submit");
			await act("manager", "return", { comment: "Please lower the rent" });
			window.returnedOffer = { id };
		})()));
		steps.then(() => { steps.component().getEventBus().publish("reminders", "changed"); });
		steps.see("the number on the bell", () => work("/unread") === before + 1);
		openBell();
		steps.then(() => {
			Opa5.assert.ok(work("/kinds").some((k) => k.kind === "returned"), "the returned offer is work to do");
			popover().getContent()[0].setSelectedKey("news");
		});
		steps.see("the reason", () => popover().getDomRef().innerText.includes("Please lower the rent") && popover().getDomRef().innerText.includes("returned this to you"));
	});

	opaTest("opens the offer from there, which marks it as read", () => {
		steps.then(() => app().byId("newsList").getItems()[0].firePress());
		steps.see("the offer", () => lease("/id") === window.returnedOffer.id && lease("/status") === "returned");
		steps.see("one less to read", () => work("/unread") === before && !popover().isOpen());
	});

	opaTest("opens work from the bell", () => {
		openBell();
		steps.then(() => popover().findAggregatedObjects(true, (c) => c.isA("sap.m.StandardListItem"))[0].firePress());
		steps.see("another page", () => !popover().isOpen() && window.location.hash.length > 2);
		steps.stop();
	});
});

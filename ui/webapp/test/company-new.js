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

	QUnit.module("Company code of a transaction");
	opaTest("shows vacant spaces of one company code", () => {
		steps.start();
		steps.signIn();
		steps.see("the start page", () => page("home").isLoaded && !page("home").busy);
		menu("vacancy");
		steps.showCompanies("2000");
		steps.see("their spaces", () => !page("vacancy").busy && codes(page("vacancy").items) === "2000");
	});

	opaTest("an offer from a vacant space takes its company code", () => {
		steps.then(() => {
			const { id, companyCodeId } = page("vacancy").items[0];
			window.location.hash = `#/offers/new?space=${id}&companyCode=${companyCodeId}`;
		});
		steps.see("the offer", () => {
			const view = steps.view("offer");
			return view && !view.getModel("view").getProperty("/busy") && view.byId("companyCode").getText().startsWith("2000") && view.getModel("lease").getProperty("/terms/spaces").length === 1;
		});
		steps.noDialog();
		steps.then(() => steps.view("offer").getController().watchChanges(null));
	});

	opaTest("a new offer asks for one company code first", () => {
		menu("offers");
		steps.showCompanies("All");
		steps.see("the offers", () => list().heading === "Lease offers" && !list().busy);
		steps.pressId("List", "createButton");
		window_("one to choose", () => titles().length === 3);
		steps.pressInDialog("Cancel");
		steps.noDialog();
		hash("offers");
		steps.pressId("List", "createButton");
		steps.chooseCompany("3000");
		steps.see("the page for it", () => window.location.hash.includes("offers/new/?companyCode=") && steps.view("offer").byId("companyCode").getText().startsWith("3000") && !steps.view("offer").getModel("view").getProperty("/busy"));
		steps.see("its spaces only", () => steps.view("offer").getModel("choices").getProperty("/spaces").length === 6);
		steps.then(() => steps.view("offer").getController().watchChanges(null));
	});

	opaTest("an address without a company code asks, and closing goes back", () => {
		steps.goTo("#/offers");
		steps.see("the list", () => !list().busy);
		steps.goTo("#/posting-runs/new");
		window_("the window");
		steps.pressInDialog("Cancel");
		hash("offers");
		steps.goTo("#/exports/new?companyCode=999");
		window_("the window for one that does not exist");
		steps.chooseCompany("2000");
		steps.see("the export for it", () => page("export").companyCodeIdText?.startsWith("2000") && /exports\/new\/\?companyCode=\d+$/.test(window.location.hash) && !page("export").busy);
		steps.goTo("#/posting-runs/new?companyCode=1");
		steps.see("no question when the address says it", () => page("postingRun").companyCodeIdText?.startsWith("1000"));
		steps.noDialog();
	});

	opaTest("someone authorized for none is told so", () => {
		steps.goTo("#/offers");
		steps.see("the list", () => list().heading?.includes("offers") && !list().busy);
		steps.then(() => {
			const api = sap.ui.require("lease/ui/base/api");
			const { get } = api;
			api.get = (path, ...more) => (path === "api/options/offers/companyCodeId" ? (api.get = get, Promise.resolve({ items: [] })) : get(path, ...more));
		});
		steps.pressId("List", "createButton");
		steps.see("the message", () => document.querySelector(".sapMDialogOpen")?.innerText.includes("not authorized for any company code"));
		steps.pressInDialog("OK");
		steps.noDialog();
		hash("offers");
	});

	QUnit.module("Company codes of reports");
	opaTest("the builder asks with the source and keeps the layout when they change", () => {
		menu("reportBuilder");
		steps.see("the sources", () => page("reportBuilder").sources?.length > 0 && !page("reportBuilder").busy);
		steps.noDialog();
		steps.then(() => {
			const card = steps.view("reportBuilder").byId("sources").getItems().find((c) => c.getBindingContext("list").getProperty("key") === "spaces");
			card.getHeader().firePress();
		});
		steps.showCompanies("1000", "3000");
		steps.then(() => { const c = steps.view("reportBuilder").getController(); c.place({ field: "companyCode" }, "rows"); c.place({ field: "records" }, "values"); });
		const rows = () => page("reportBuilder").content ? steps.view("reportBuilder").getDomRef().innerText : "";
		steps.see("both", () => !page("reportBuilder").isRunning && /1000 –/.test(rows()) && /3000 –/.test(rows()) && !/2000 –/.test(rows()));
		steps.then(() => steps.view("reportBuilder").getController().onChangeCompanies());
		window_("both ticked", () => ticked() === "1000,3000");
		steps.tickCompany("3000");
		steps.pressInDialog("Show");
		steps.see("one, and the layout as it was", () => !page("reportBuilder").isRunning && /1000 –/.test(rows()) && !/3000 –/.test(rows()) && page("reportBuilder").rows.length === 1 && page("reportBuilder").values.length === 1);
		steps.then(() => Opa5.assert.ok(steps.component().hasUnsavedChanges(), "still unsaved"));
		steps.then(() => steps.view("reportBuilder").getController().watchChanges(null));
	});

	opaTest("a saved report asks, and keeps showing what it is filtered by", () => {
		const tenant = {};
		steps.then(() => {
			const { goTo } = steps;
			steps.component().getModel("session").setProperty("/selection", {});
			goTo("#/reports");
		});
		steps.see("the reports", () => list().heading === "Reports" && !list().busy);
		steps.then(() => new Opa5().iWaitForPromise((async () => {
			const api = sap.ui.require("lease/ui/base/api");
			const { items } = await api.get("api/reports/values?source=contracts&field=partner&companyCodeIds=1");
			Object.assign(tenant, items[0]);
			const { id } = await api.post("api/reports", { name: "One tenant", isShared: false, definition: { source: "contracts", rows: [{ field: "contract" }], across: null, values: [{ field: "records", fn: "count" }], filters: [{ field: "partner", op: "in", values: [tenant.key] }], subtotals: false, sort: null } });
			window.location.hash = `#/reports/${id}`;
		})()));
		const token = () => steps.view("report")?.byId("filters").getDomRef()?.innerText.includes(tenant.text);
		window_("the window", () => ticked() === "");
		steps.showCompanies("3000");
		steps.see("no figures, and the tenant in the filter", () => !page("report").isRunning && !page("report").busy && page("report").hasResult === false && token());
		steps.then(() => steps.view("report").getController().onChangeCompanies());
		window_("the window again", () => ticked() === "3000");
		steps.tickCompany("3000");
		steps.showCompanies("1000");
		steps.see("the figures", () => !page("report").isRunning && page("report").hasResult && token());
	});

	QUnit.module("Numbers that count all company codes");
	opaTest("a link behind a number shows all, with its status", () => {
		steps.then(() => steps.view("home").getController().openAll("offers", { offerStatus: "approved" }));
		steps.see("the offers of all company codes with that status", () => list().heading === "Lease offers" && !list().busy && list().filters.offerStatus === "approved" && list().items.every((o) => o.offerStatus === "approved") && line("list").includes("All company codes"));
		steps.noDialog();
	});

	opaTest("setup lists show everything and can be narrowed", () => {
		steps.goTo("#/contract-types");
		steps.see("everything", () => list().heading === "Contract types" && !list().busy && list().items.length > 0 && line("list").includes("All company codes"));
		steps.noDialog();
		steps.then(() => steps.view("list").getModel("list").setProperty("/filters/notExtended", "true"));
		steps.see("no line while the filter asks for none", () => line("list") === "");
		steps.stop();
	});
});

sap.ui.define(["sap/ui/core/IconPool", "sap/ui/test/Opa5", "sap/ui/test/opaQunit", "lease/test/steps"], (IconPool, Opa5, opaTest, steps) => {
	"use strict";

	/** Opens every list and its first record, as the menu offers them. The runner fails on any script error. */
	return (pages) => {
		for (const name of pages) {
			opaTest(`opens ${name}`, () => {
				steps.goTo(`#/${name}`);
				steps.see(`${name} has rows`, () => {
					const model = steps.view("list")?.getModel("list");
					const view = steps.view("list")?.getController();
					return view?._name === name && !model.getProperty("/busy") && model.getProperty("/items").length > 0;
				});
				steps.then(() => {
					const list = steps.view("list");
					const { icon } = steps.component().resources[name];
					Opa5.assert.ok(IconPool.getIconInfo(icon), `icon ${icon} exists`);
					const wide = document.scrollingElement.scrollWidth > window.innerWidth;
					Opa5.assert.notOk(wide, "nothing is wider than the screen");
					window.location.hash = `#/${name}/${list.getModel("list").getProperty("/items/0/id")}`;
				});
				steps.see(`${name} record is complete`, () => {
					const { ownPage } = steps.component().resources[name];
					if (ownPage) {
						const own = steps.view(ownPage);
						if (name === "document-templates") {
							const { title, busy, body, fields } = own?.getModel("list").getData() ?? {};
							return title && !busy && body && fields.length > 5 && own.byId("preview").getDomRef()?.querySelector("iframe")?.contentDocument?.querySelector("main");
						}
						if (name === "roles") {
							const { title, busy, objects } = own?.getModel("list").getData() ?? {};
							return title && !busy && objects.length > 0 && own.byId("activities").getItems().length > 0;
						}
						if (name === "workflows") {
							const { title, busy } = own?.getModel("list").getData() ?? {};
							return title && !busy && own.byId("flow--canvas")?.getDomRef()?.querySelectorAll(".leaseFlowStep").length > 0;
						}
						if (["posting-runs", "journals"].includes(name)) {
							const { code, busy } = own?.getModel("list").getData() ?? {};
							return code && !busy && own.byId(name === "journals" ? "linesTable" : "accountsTable").getItems().length > 1 && own.byId("facts").getDomRef()?.innerText.length > 20;
						}
						const { title, busy } = own?.getModel("view").getData() ?? {};
						return title && !busy && own.getModel("schedule").getProperty("/items").length > 0 && own.byId("terms").getDomRef()?.innerText.length > 5;
					}
					const page = steps.view("record");
					const view = page?.getModel("view").getData();
					return page?.getController()._name === name && view.title && !view.busy && page.byId("readBox").getDomRef()?.innerText.length > 5;
				});
				steps.then(() => Opa5.assert.notOk(document.scrollingElement.scrollWidth > window.innerWidth, "the record is not wider than the screen"));
			});
		}
	};
});

sap.ui.define([
	"sap/m/Button", "sap/m/Dialog", "sap/m/List", "sap/m/SearchField", "sap/m/StandardListItem", "sap/m/Text", "sap/m/VBox", "sap/ui/Device", "sap/ui/model/Filter", "sap/ui/model/json/JSONModel"
], (Button, Dialog, List, SearchField, StandardListItem, Text, VBox, Device, Filter, JSONModel) => {
	"use strict";

	const ALL = "all";
	/** With more entries than this, a search field helps. */
	const MANY = 10;
	/** As many as the server takes; more than that is what "all" is for. */
	const MOST = 500;

	/**
	 * The window that asks for company codes.
	 * @param {object} controller page controller
	 * @param {object[]} options.items the choices: { key, text }
	 * @param {boolean} [options.several] one or more, with "All company codes" on top; otherwise choosing an entry is the answer
	 * @param {"all"|number[]} [options.selected] what is ticked beforehand
	 * @returns {Promise} the key of the entry, or with `several` "all" or a list of keys; null after Cancel; undefined when another page was opened meanwhile
	 */
	return (controller, { items, several = false, selected }) => new Promise((resolve) => {
		const getText = (key) => controller.getText(key);
		const isTicked = (key) => (selected === ALL ? key === ALL : Boolean(selected?.includes(key)));
		const model = new JSONModel({ items: [...(several ? [{ key: ALL, text: getText("allCompanyCodes") }] : []), ...items].map((item) => ({ ...item, selected: isTicked(item.key) })), count: selected?.length ?? 0 });
		model.setSizeLimit(5000);
		let answer;
		const finish = (value) => { answer = value; dialog.close(); };
		const ticked = () => model.getProperty("/items").filter((item) => item.selected).map((item) => item.key);

		const intro = new Text({ text: getText(several ? "chooseCompaniesText" : "chooseCompanyText") }).addStyleClass("sapUiSmallMarginBottom");
		const list = new List({
			ariaLabelledBy: intro,
			mode: several ? "MultiSelect" : "None", includeItemInSelection: several, rememberSelections: false, noDataText: getText("lookupNothing"),
			items: {
				path: "company>/items", templateShareable: false,
				template: new StandardListItem({
					title: "{company>text}", wrapping: true, selected: "{company>selected}", type: several ? "Inactive" : "Active",
					press: (event) => { if (!several) finish(event.getSource().getBindingContext("company").getProperty("key")); }
				})
			},
			// "All" also covers what is added later, so it is not the same as ticking every entry.
			selectionChange: (event) => {
				const key = event.getParameter("listItem").getBindingContext("company").getProperty("key");
				const isOn = event.getParameter("selected");
				model.setProperty("/items", model.getProperty("/items").map((item) => ({ ...item, selected: item.key === key ? isOn : item.selected && !(isOn && (key === ALL || item.key === ALL)) })));
				model.setProperty("/count", ticked().length);
			}
		});
		const search = new SearchField({
			visible: items.length > MANY, ariaLabelledBy: intro, placeholder: getText("searchCompanies"),
			liveChange: (event) => {
				const text = event.getParameter("newValue").trim();
				list.getBinding("items").filter(text ? new Filter({ filters: [new Filter("text", "Contains", text), new Filter("key", "EQ", ALL)], and: false }) : []);
			}
		});
		const cancel = new Button({ text: getText("cancel"), press: () => finish(null) });
		const show = new Button({ text: getText("showCompanies"), type: "Emphasized", enabled: "{= ${company>/count} > 0 && ${company>/count} <= " + MOST + " }", press: () => { const keys = ticked(); finish(keys.includes(ALL) ? ALL : keys); } });
		const dialog = new Dialog({
			title: getText(several ? "field_companyCodes" : "field_companyCodeId"), contentWidth: "28rem", stretch: Device.system.phone, initialFocus: items.length > MANY ? search : list,
			content: new VBox({ items: [intro, search, list] }).addStyleClass("sapUiSmallMargin"),
			buttons: several ? [show, cancel] : [cancel],
			escapeHandler: (promise) => { answer = null; promise.resolve(); },
			afterClose: () => {
				router.detachBeforeRouteMatched(leave);
				dialog.destroy();
				resolve(answer);
			}
		});
		// Two lists share one view, so UI5 would leave the window open between them.
		const router = controller.getRouter();
		const leave = () => dialog.close();
		router.attachBeforeRouteMatched(leave);
		dialog.setModel(model, "company");
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		dialog.open();
	});
});

sap.ui.define([
	"sap/m/Button", "sap/m/Dialog", "sap/m/List", "sap/m/SearchField", "sap/m/StandardListItem", "sap/m/Text", "sap/m/VBox", "sap/ui/Device", "sap/ui/model/Filter", "sap/ui/model/json/JSONModel", "lease/ui/base/api"
], (Button, Dialog, List, SearchField, StandardListItem, Text, VBox, Device, Filter, JSONModel, api) => {
	"use strict";

	/**
	 * Lets a platform administrator choose the client to work in. The page starts again afterwards, with the data and colors of that client.
	 * @param {object} controller page controller
	 * @param {object} options.platform what api/platform/clients answered: { csrfToken, clients: [{ code, name }] }
	 * @param {string} options.current code of the client that is open
	 * @param {function} options.toSystem opens the system page
	 */
	return (controller, { platform, current, toSystem }) => {
		const getText = (key, args) => controller.getText(key, args);
		// Its session is another one than that of the client.
		const send = (path, body) => api.post(path, body, { csrfToken: platform.csrfToken });
		const start = () => {
			controller.watchChanges(null);
			window.history.replaceState(null, "", window.location.pathname);
			window.location.reload();
		};
		const open = (event) => {
			const { code } = event.getSource().getBindingContext("clients").getObject();
			if (code === current) { dialog.close(); return; }
			controller.confirmLeave(() => openClient(code));
		};
		const openClient = async (code) => {
			dialog.setBusy(true);
			try {
				await send("api/platform/open", { code });
				start();
			} catch (error) {
				dialog.setBusy(false);
				controller.showError(error);
			}
		};
		const list = new List({
			noDataText: getText("noClients"),
			items: { path: "clients>/items", template: new StandardListItem({ title: "{clients>name}", description: "{clients>code}", info: { path: "clients>code", formatter: (code) => (code === current ? getText("clientOpen") : "") }, type: "Navigation", press: open }), templateShareable: false }
		});
		const search = new SearchField({
			placeholder: getText("searchClients"),
			liveChange: (event) => {
				const text = event.getParameter("newValue").trim();
				list.getBinding("items").filter(text ? new Filter({ filters: [new Filter("name", "Contains", text), new Filter("code", "Contains", text)], and: false }) : []);
			}
		});
		const dialog = new Dialog({
			title: getText("chooseClient"), contentWidth: "30rem", stretch: Device.system.phone, busyIndicatorDelay: 200, initialFocus: search,
			content: new VBox({ items: [new Text({ text: getText("chooseClientText") }).addStyleClass("sapUiSmallMarginBottom"), search, list] }).addStyleClass("sapUiSmallMargin"),
			beginButton: new Button({ text: getText("systemTitle"), press: () => { dialog.close(); toSystem(); } }),
			endButton: new Button({ text: getText("cancel"), press: () => dialog.close() }),
			afterClose: () => dialog.destroy()
		});
		const model = new JSONModel({ items: platform.clients });
		model.setSizeLimit(2000);
		dialog.setModel(model, "clients");
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		dialog.open();
	};
});

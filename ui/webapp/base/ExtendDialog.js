sap.ui.define([
	"sap/m/Button",
	"sap/m/Dialog",
	"sap/m/Label",
	"sap/m/MessageToast",
	"sap/m/MultiComboBox",
	"sap/m/Text",
	"sap/m/VBox",
	"sap/ui/core/Item",
	"lease/ui/base/api"
], (Button, Dialog, Label, MessageToast, MultiComboBox, Text, VBox, Item, api) => {
	"use strict";

	/**
	 * Asks for company codes and extends records of the client to them.
	 * @param {object} controller page controller
	 * @param {object} options
	 * @param {string} options.resource kind of the records
	 * @param {number[]} [options.ids] the records, or
	 * @param {number} [options.chartOfAccountsId] all GL accounts of this chart
	 * @param {number[]} [options.charts] charts of accounts of these accounts: only company codes that use them can be chosen
	 * @param {string} options.title what is extended, in words
	 * @param {number[]} [options.known] company codes that need no choosing, because the record has them
	 * @param {function} options.onDone called after something was extended
	 */
	return async (controller, { resource, ids, chartOfAccountsId, charts = chartOfAccountsId ? [chartOfAccountsId] : [], title, known = [], onDone }) => {
		let companies;
		try {
			// Asked for again, because an administrator may just have added one.
			companies = (await api.get("api/me")).companyCodes.filter((c) => !known.includes(c.id) && charts.every((chart) => Number(chart) === c.chartOfAccountsId));
		} catch (error) {
			controller.showError(error);
			return;
		}
		if (!companies.length) { MessageToast.show(controller.getText(charts.length ? "extendedChart" : "extendedEverywhere")); return; }
		const choice = new MultiComboBox({
			width: "100%", showSelectAll: true, required: true, selectionChange: () => choice.setValueState("None"),
			items: companies.map((c) => new Item({ key: String(c.id), text: `${c.code} – ${c.name}` }))
		});
		if (companies.length === 1) choice.setSelectedKeys([String(companies[0].id)]);
		const extend = async () => {
			const companyCodeIds = choice.getSelectedKeys().map(Number);
			if (!companyCodeIds.length) {
				choice.setValueState("Error").setValueStateText(controller.getText("requiredField")).focus();
				return;
			}
			dialog.setBusy(true);
			try {
				const { added } = await api.post(`api/data/${resource}/extensions`, { companyCodeIds, ...(chartOfAccountsId ? { chartOfAccountsId } : { ids }) });
				dialog.close();
				MessageToast.show(controller.getText(added ? "extendedCount" : "extendedNothing", [added]));
				onDone();
			} catch (error) {
				dialog.setBusy(false);
				controller.showError(error);
			}
		};
		const dialog = new Dialog({
			title, contentWidth: "28rem", busyIndicatorDelay: 200,
			content: new VBox({ items: [new Text({ text: controller.getText("extendText") }).addStyleClass("sapUiSmallMarginBottom"), new Label({ text: controller.getText("companyCodes"), labelFor: choice }), choice] }).addStyleClass("sapUiContentPadding"),
			beginButton: new Button({ text: controller.getText("extend"), type: "Emphasized", press: extend }),
			endButton: new Button({ text: controller.getText("cancel"), press: () => dialog.close() }),
			afterClose: () => dialog.destroy()
		});
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		dialog.open();
	};
});

sap.ui.define([
	"lease/ui/base/ExtendDialog",
	"lease/ui/base/api",
	"lease/ui/model/formatter",
	"sap/m/Button",
	"sap/m/Column",
	"sap/m/ColumnListItem",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/m/OverflowToolbar",
	"sap/m/Table",
	"sap/m/Text",
	"sap/m/Title",
	"sap/m/ToolbarSpacer",
	"sap/ui/model/json/JSONModel"
], (openExtendDialog, api, formatter, Button, Column, ColumnListItem, MessageBox, MessageToast, OverflowToolbar, Table, Text, Title, ToolbarSpacer, JSONModel) => {
	"use strict";

	/**
	 * The company codes that can use a record of the client. Client administrators extend it to more, or withdraw it.
	 * @param {object} controller page controller
	 * @param {object} options
	 * @param {function} options.record the record shown now: `{ resource, id, title }`
	 * @param {function} options.onChanged called after a change
	 */
	return class ExtensionTable {
		constructor(controller, { record, onChanged }) {
			const text = (key, args) => controller.getText(key, args);
			this.record = record;
			this.controller = controller;
			this.onChanged = onChanged;
			this.model = new JSONModel({ items: [], canExtend: false, isAlways: false });
			this.model.setSizeLimit(1000);

			const withdraw = (event) => {
				const { companyCodeId, code } = event.getSource().getBindingContext("ext").getObject();
				const { resource, id, title } = record();
				const action = text("withdrawExtension");
				MessageBox.confirm(text("withdrawText", [title, code]), {
					actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action,
					onClose: async (chosen) => {
						if (chosen !== action) return;
						try {
							await api.remove(`api/data/${resource}/${id}/extensions/${companyCodeId}`);
							MessageToast.show(text("extensionWithdrawn"));
							onChanged();
						} catch (error) {
							controller.showError(error);
						}
					}
				});
			};
			this.table = new Table(controller.createId("extensionTable"), {
				noDataText: text("notExtendedYet"), popinLayout: "GridSmall", contextualWidth: "Auto", fixedLayout: false,
				headerToolbar: new OverflowToolbar({
					content: [
						new Title({ text: { path: "ext>/items", formatter: (items) => text("listTitle", [text("companyCodes"), items?.length ?? 0]) }, level: "H3" }), new ToolbarSpacer(),
						new Button(controller.createId("extendButton"), { text: text("extend"), icon: "sap-icon://add", type: "Transparent", visible: "{ext>/canExtend}", press: () => this.extend() })
					]
				}),
				infoToolbar: new OverflowToolbar({ visible: "{= ${ext>/canExtend} && ${ext>/isAlways} }", content: [new Text({ text: text("alwaysExtended") })] }),
				columns: [
					new Column({ header: new Text({ text: text("field_companyCodeId") }) }), new Column({ header: new Text({ text: text("extendedOn") }), minScreenWidth: "Tablet", demandPopin: true }),
					new Column({ width: "3rem", header: new Text({ text: "" }) })
				],
				items: {
					path: "ext>/items", templateShareable: false,
					template: new ColumnListItem({
						vAlign: "Middle",
						cells: [
							new Text({ text: "{ext>code} – {ext>name}" }), new Text({ text: { path: "ext>extendedOn", formatter: formatter.date } }),
							new Button({ icon: "sap-icon://delete", type: "Transparent", tooltip: text("withdrawExtension"), press: withdraw, visible: "{= ${ext>/canExtend} && !${ext>/isAlways} }" })
						]
					})
				}
			});
			this.table.setModel(this.model, "ext");
		}

		extend() {
			const { resource, id, title, charts } = this.record();
			openExtendDialog(this.controller, {
				resource, ids: [id], charts, title: this.controller.getText("extendTitle", [title]), known: this.model.getProperty("/items").map((i) => i.companyCodeId), onDone: this.onChanged
			});
		}

		clear() { this.show({ items: [], canExtend: false, isAlways: false }); }
		show(result) { this.model.setData(result); }
	};
});

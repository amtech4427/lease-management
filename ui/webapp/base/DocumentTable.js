sap.ui.define([
	"lease/ui/base/DocumentDialog",
	"lease/ui/base/api",
	"lease/ui/model/formatter",
	"sap/m/Button",
	"sap/m/Column",
	"sap/m/ColumnListItem",
	"sap/m/Link",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/m/OverflowToolbar",
	"sap/m/Table",
	"sap/m/Text",
	"sap/m/Title",
	"sap/m/ToolbarSpacer",
	"sap/m/VBox",
	"sap/ui/model/json/JSONModel"
], (openDocumentDialog, api, formatter, Button, Column, ColumnListItem, Link, MessageBox, MessageToast, OverflowToolbar, Table, Text, Title, ToolbarSpacer, VBox, JSONModel) => {
	"use strict";

	/**
	 * The documents of an offer, contract, building, space or permit: opening, adding and removing files.
	 * @param {object} controller page controller
	 * @param {object} options
	 * @param {function} options.path address of the documents of the record shown now
	 * @param {function} [options.nextType] the type to propose for the next file, or null for no particular one
	 * @param {function} options.onChanged called after a file was added or removed
	 */
	return class DocumentTable {
		constructor(controller, { path, nextType = () => null, onChanged }) {
			const text = (key, args) => controller.getText(key, args);
			const column = (key, more = { minScreenWidth: "Tablet", demandPopin: true }) => new Column({ header: new Text({ text: key ? text(key) : "" }), ...more });
			const entry = (event) => event.getSource().getBindingContext("docs").getObject();
			this.model = new JSONModel({ items: [], types: [], canUpload: false, canOpen: true });

			const add = () => {
				const types = this.model.getProperty("/types");
				const [wanted, other] = [nextType(), types.find(({ key }) => key === "OTHER")];
				openDocumentDialog(controller, { path: path(), types, type: wanted ?? other?.key ?? types[0]?.key, onDone: () => { MessageToast.show(text("documentAdded")); onChanged(); } });
			};
			const open = async (event) => {
				const { id, fileName } = entry(event);
				try {
					await api.download(`${path()}/${id}`, fileName);
				} catch (error) {
					controller.showError(error);
				}
			};
			const remove = (event) => {
				const { id, fileName } = entry(event);
				const [address, action] = [`${path()}/${id}`, text("remove")];
				MessageBox.confirm(text("removeDocumentText", [fileName]), {
					actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action,
					onClose: async (chosen) => {
						if (chosen !== action) return;
						try {
							await api.remove(address);
							onChanged();
						} catch (error) {
							controller.showError(error);
						}
					}
				});
			};

			this.table = new Table(controller.createId("documentsTable"), {
				noDataText: text("noDocuments"), popinLayout: "GridSmall", contextualWidth: "Auto", fixedLayout: false,
				headerToolbar: new OverflowToolbar({
					content: [
						new Title({ text: { path: "docs>/items", formatter: (items) => text("listTitle", [text("sectionDocuments"), items?.length ?? 0]) }, level: "H3" }), new ToolbarSpacer(),
						new Button(controller.createId("addDocument"), {
							text: text("add"), tooltip: text("addDocument"), icon: "sap-icon://add", type: "Transparent", press: add, visible: "{= ${docs>/canUpload} && ${docs>/types}.length > 0 }"
						})
					]
				}),
				columns: [column("field_fileName", {}), column("colDocumentType"), column("colAdded"), column("colAddedBy"), column("", { width: "3rem" })],
				items: {
					path: "docs>/items", templateShareable: false,
					template: new ColumnListItem({
						vAlign: "Middle",
						cells: [
							new VBox({ items: [new Link({ text: "{docs>fileName}", press: open, wrapping: true, enabled: "{docs>/canOpen}" }), new Text({ text: { path: "docs>size", formatter: formatter.fileSize } })] }),
							new Text({ text: { parts: ["docs>documentTypeText", "docs>versionNo", "docs>revisionNo"], formatter: (name, no, revisionNo) => (no > 1 ? text("documentVersion", [name, no]) : revisionNo ? text("documentRevision", [name, revisionNo]) : name) } }),
							new Text({ text: { path: "docs>uploadedAt", formatter: formatter.dateTime } }),
							new Text({ text: { path: "docs>uploadedBy", formatter: formatter.orDash } }),
							new Button({ icon: "sap-icon://delete", type: "Transparent", tooltip: text("remove"), press: remove, visible: "{docs>canRemove}" })
						]
					})
				}
			});
			this.table.setModel(this.model, "docs");
		}

		show({ items, types = [], canUpload, canOpen = true }) { this.model.setData({ items, types, canUpload: Boolean(canUpload), canOpen }); }
	};
});
